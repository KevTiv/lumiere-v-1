import base64
import csv
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest import mock
import zipfile
from xml.sax.saxutils import escape

from test_workbook_extract import NS, PKG, RID, run_worker, workbook as workbook_package


SCRIPT = Path(__file__).parents[1] / "import-task-prepare.py"
spec = importlib.util.spec_from_file_location("import_task_prepare", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def source(name, contents):
    data = contents.encode() if isinstance(contents, str) else contents
    return {"fileName": name, "contentBase64": base64.b64encode(data).decode()}


def csv_source(name, rows):
    output = io.StringIO(newline="")
    csv.writer(output).writerows(rows)
    return source(name, output.getvalue())


def workbook(rows_xml, *, sheet_count=1, shared_strings=None, styles=None, dates1904=False):
    numbers = range(1, sheet_count + 1)
    sheets = "".join(f'<sheet name="Sheet {number}" sheetId="{number}" r:id="rId{number}"/>'
                     for number in numbers)
    relationships = "".join(
        f'<Relationship Id="rId{number}" Type="{RID}/worksheet" Target="worksheets/sheet{number}.xml"/>'
        for number in numbers
    )
    properties = '<workbookPr date1904="1"/>' if dates1904 else ""
    extra = {"xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{PKG}">{relationships}</Relationships>'}
    for number in range(2, sheet_count + 1):
        extra[f"xl/worksheets/sheet{number}.xml"] = f'<worksheet xmlns="{NS}"><sheetData/></worksheet>'
    if shared_strings:
        extra["xl/sharedStrings.xml"] = shared_strings
    if styles:
        extra["xl/styles.xml"] = styles
    return workbook_package(
        f'<worksheet xmlns="{NS}"><sheetData>{rows_xml}</sheetData></worksheet>',
        extra=extra,
        workbook_xml=f'<workbook xmlns="{NS}" xmlns:r="{RID}">{properties}<sheets>{sheets}</sheets></workbook>',
    )


def daily_shop_report(title="AUDIT KIMIRONKO 12/4/2024 Frw", *, amount="32,500", subtotal="32500.01"):
    return [
        [title],
        ["N/S", "Description", "S I", "ENTRÉE", "TOTAL", "SF", "QTES S", "PU", "TOTAL", "Qtés s", "Prix unitaire", "Montant"],
        ["1", "INKOKO", "", "", "", "", "", "", "", "8.125", "4,000", amount],
        ["", "TOTAL", "", "", "", "", "", "", "", "", "", subtotal],
    ]


class PreparationTests(unittest.TestCase):
    def prepare(self, *files):
        return module.prepare({"mode": "prepare_import", "files": list(files)})

    def test_farm_event_import_preserves_identity_coordinates_and_locale(self):
        contents = ("Référence du lot;Référence de l’événement;Type d’événement;Date;Nombre;Espèce;Emplacement;Poids total kg;Nombre pesé\n"
                    "LOT-05;E-100;arrivée;08/11/2026;100;Poule;Maison A;;\n"
                    "LOT-05;E-101;gupima;10/11/2026;;;;6,75;10\n"
                    "LOT-05;E-102;impfu;11/11/2026;;;;;\n")
        result = module.prepare({
            "mode": "prepare_import",
            "files": [source("flock.csv", contents)],
            "preparation": {"version": 1, "files": [{
                "fileName": "flock.csv", "sourceSha256": hashlib.sha256(contents.encode()).hexdigest(),
                "delimiter": ";", "decimalSeparator": ",", "dateOrder": "dmy",
            }]},
        })
        batch = result["datasets"][0]
        self.assertEqual(batch["targetEntity"], "farm_event")
        intake, weight, mortality = batch["items"]
        self.assertEqual(intake["proposed"]["event_kind"], "intake")
        self.assertEqual(intake["source"]["row"], 2)
        self.assertEqual(intake["proposed"]["business_date"], "2026-11-08")
        self.assertEqual(intake["proposed"]["event_reference"], "E-100")
        self.assertEqual(weight["proposed"]["event_kind"], "weighIn")
        self.assertEqual(weight["proposed"]["total_weight_kg"], "6.75")
        self.assertEqual(weight["fields"][7]["sourceColumn"], 8)
        self.assertEqual(weight["fields"][7]["sourceValue"], "6,75")
        self.assertEqual(mortality["proposed"]["event_kind"], "mortality")
        self.assertIn("count", mortality["issue"])

    def test_farm_inspection_held_rows_are_evidence_only(self):
        upload = source("flock.csv", "flock_reference,event_reference,event_kind,business_date,count\nLOT-05,E-102,mortality,2026-11-11,4\n")
        result = module.prepare({"mode": "inspect_only", "files": [upload]})
        self.assertTrue(result["datasets"])
        self.assertTrue(all(batch["targetEntity"] == "source_observation" for batch in result["datasets"]))

    def test_farm_cost_import_keeps_exact_posted_ids_and_allocation_basis(self):
        upload = source("costs.csv", "flock_reference,event_reference,event_kind,business_date,journal_line_id,cost_kind,expense_report_id,allocation_basis\nLOT-05,GL-41,costLink,2026-11-11,9007199254740993,note de frais,4001,Feed for this flock only\n")
        batch = self.prepare(upload)["datasets"][0]
        self.assertEqual(batch["targetEntity"], "farm_event")
        result = batch["items"][0]["proposed"]
        self.assertEqual(result["journal_line_id"], "9007199254740993")
        self.assertEqual(result["cost_kind"], "expense_report")
        self.assertEqual(result["expense_report_id"], "4001")
        self.assertEqual(result["allocation_basis"], "Feed for this flock only")

    def test_inspection_mode_never_emits_business_import_proposals(self):
        contents = "name,sale_price,cost_price\nSausage,4800,3000\n"
        result = module.prepare({"mode": "inspect_only", "files": [source("products.csv", contents)]})
        self.assertTrue(result["datasets"])
        for dataset in result["datasets"]:
            self.assertEqual(dataset["targetEntity"], "source_observation")
            for item in dataset["items"]:
                self.assertTrue(all(not value["export"] for value in item["fields"]))
                self.assertIn("no business-record import was approved", item["issue"])
                self.assertEqual(item["source"]["sha256"], hashlib.sha256(contents.encode()).hexdigest())

    def test_preparation_rejects_unknown_and_freeform_modes(self):
        for mode in ["other", "import everything now", "", None, 7]:
            with self.subTest(mode=mode):
                with self.assertRaises(module.PreparationError):
                    module.prepare({"mode": mode, "files": [source("products.csv", "name\nSausage\n")]})
        with self.assertRaises(module.PreparationError):
            module.prepare({"files": [source("products.csv", "name\nSausage\n")]})

    def test_csv_preserves_original_hash_and_physical_starting_line(self):
        contents = '\ufeffname,email\r\n"Alice\nExample",alice@example.test\r\nBob,bob@example.test\r\n'
        result = self.prepare(source("contacts.csv", contents))
        batch = result["datasets"][0]
        self.assertEqual(batch["targetEntity"], "contact")
        self.assertEqual([item["source"]["row"] for item in batch["items"]], [2, 4])
        self.assertEqual(batch["items"][0]["source"]["sha256"], hashlib.sha256(contents.encode()).hexdigest())
        self.assertEqual(batch["items"][0]["source"]["rowBasis"], "source_line")
        self.assertEqual(batch["items"][0]["fields"][0]["sourceValue"], "Alice\nExample")
        self.assertIsNone(batch["items"][0]["proposed"]["name"])
        self.assertTrue(batch["items"][0]["fields"][0]["required"])
        self.assertIn("Multiline source text needs a single-line correction", batch["items"][0]["issue"])

    def test_multiline_optional_exported_text_requires_explicit_correction(self):
        original = 'name,email,notes,unmapped\r\nAlice,alice@example.test,"Original\r\nnotes","Original\r\nevidence"\r\nBob,bob@example.test,ordinary,text\r\n'
        batch = self.prepare(source("contacts.csv", original))["datasets"][0]
        first, second = batch["items"]
        self.assertEqual(first["source"]["sha256"], hashlib.sha256(original.encode()).hexdigest())
        self.assertEqual(second["source"]["row"], 5)
        note = next(field for field in first["fields"] if field["key"] == "notes")
        self.assertEqual(note["sourceValue"], "Original\r\nnotes")
        self.assertTrue(note["required"])
        self.assertIsNone(first["proposed"]["notes"])
        self.assertEqual(first["proposed"]["source_column_4"], "Original\r\nevidence")
        self.assertEqual(second["proposed"]["notes"], "ordinary")

    def test_product_mapping_keeps_unknown_prices_and_missing_references(self):
        result = self.prepare(source("products.csv", "name,sale_price,cost_price\nSausage,4800,\n"))
        item = result["datasets"][0]["items"][0]
        self.assertEqual(result["datasets"][0]["targetEntity"], "product")
        self.assertEqual(item["proposed"]["sale_price"], "4800")
        for key in ["cost_price", "uom_id", "uom_po_id", "category_id"]:
            self.assertIsNone(item["proposed"][key])
            self.assertTrue(next(field for field in item["fields"] if field["key"] == key)["required"])

    def test_invalid_decimal_stays_in_source_and_proposal_is_unknown(self):
        item = self.prepare(source("products.csv", "name,sale_price,cost_price\nSausage,NaN,1e3\n"))["datasets"][0]["items"][0]
        self.assertIsNone(item["proposed"]["sale_price"])
        self.assertIsNone(item["proposed"]["cost_price"])
        self.assertEqual(item["fields"][1]["sourceValue"], "NaN")

    def test_location_mapping_and_unknown_columns_are_retained_without_export(self):
        item = self.prepare(source("locations.csv", "name,usage,local comment\nShop,internal,Reviewed\n"))["datasets"][0]
        self.assertEqual(item["targetEntity"], "stock_location")
        unknown = item["items"][0]["fields"][2]
        self.assertEqual(unknown["sourceValue"], "Reviewed")
        self.assertFalse(unknown["export"])

    def test_prepared_location_required_choices_and_linked_source_handling(self):
        batch = self.prepare(source("locations.csv", "name,usage,active,is_scrap\nShop,internal,true,false\n"))["datasets"][0]
        item = batch["items"][0]
        self.assertEqual(batch["targetEntity"], "stock_location")
        self.assertEqual({field["key"] for field in item["fields"] if field["export"]}, {"name", "usage", "active", "is_scrap"})
        self.assertEqual(item["proposed"]["active"], "true")
        unresolved = self.prepare(source("locations.csv", "name,usage\nShop,view\n"))["datasets"][0]["items"][0]
        for key in ["usage", "active", "is_scrap"]:
            self.assertIsNone(unresolved["proposed"][key])
            field = next(field for field in unresolved["fields"] if field["key"] == key)
            self.assertTrue(field["required"])
            self.assertEqual(field["kind"], "choice")
        linked = self.prepare(source("locations.csv", "name,usage,parent_id\nShop,internal,42\n"))
        self.assertEqual(linked["datasets"][0]["targetEntity"], "source_observation")
        self.assertIn("42", linked["datasets"][0]["items"][1]["proposed"]["source_cells"])
        self.assertTrue(linked["warnings"])

    def test_prepared_product_active_and_operating_flags_are_explicit(self):
        item = self.prepare(source("products.csv", "name,sale_price,cost_price\nSausage,4800,100\n"))["datasets"][0]["items"][0]
        for key in ["active", "can_be_sold", "can_be_purchased"]:
            field = next(field for field in item["fields"] if field["key"] == key)
            self.assertEqual(field["kind"], "choice")
            self.assertEqual(field["options"], ["true", "false"])
            self.assertTrue(field["required"])
            self.assertIsNone(item["proposed"][key])

    def test_prepared_contact_roles_are_explicit_and_parent_links_retained(self):
        item = self.prepare(source("contacts.csv", "name,email\nAlice,alice@example.test\n"))["datasets"][0]["items"][0]
        for key in ["type_", "is_customer", "is_vendor", "is_employee", "is_prospect", "is_partner"]:
            field = next(field for field in item["fields"] if field["key"] == key)
            self.assertTrue(field["required"])
            self.assertEqual(field["kind"], "choice")
            self.assertIsNone(item["proposed"][key])
        linked = self.prepare(source("contacts.csv", "name,email,parent_id\nAlice,alice@example.test,42\n"))
        self.assertEqual(linked["datasets"][0]["targetEntity"], "source_observation")
        self.assertTrue(linked["warnings"])

    def test_historical_customer_sales_and_inventory_do_not_become_live_records(self):
        result = self.prepare(source("contacts.csv", "name,email,amount\nAlice,alice@example.test,600\n"),
                              source("products.csv", "name,kilograms,as_of\nChicken,4,2022-10-05\n"))
        self.assertEqual([batch["targetEntity"] for batch in result["datasets"]], ["source_observation"] * 2)
        self.assertIn("600", result["datasets"][0]["items"][1]["proposed"]["source_cells"])

    def test_generic_historical_dates_have_explicit_precision_and_unknowns(self):
        for header in ["date", "as_of", "invoice_date", "business_date"]:
            with self.subTest(header=header):
                batch = self.prepare(source("history.csv", f"name,{header},amount\nAlice,2022-10-05,400\nBob,2022-02-29,100\nCarol,,200\nDavid,05/10/2022,300\n"))["datasets"][0]
                items = batch["items"]
                self.assertEqual(batch["targetEntity"], "source_observation")
                self.assertEqual(items[1]["businessDate"], {"precision": "day", "from": "2022-10-05", "toExclusive": "2022-10-06", "raw": "2022-10-05"})
                self.assertEqual(items[2]["businessDate"], {"precision": "invalid", "raw": "2022-02-29"})
                self.assertEqual(items[3]["businessDate"], {"precision": "undated", "raw": ""})
                self.assertEqual(items[4]["businessDate"], {"precision": "invalid", "raw": "05/10/2022"})
                self.assertNotIn("businessDate", items[0])

    def test_conflicting_date_columns_do_not_choose_an_arbitrary_date(self):
        item = self.prepare(source("history.csv", "name,date,as_of\nAlice,2022-10-05,2023-01-14\n"))["datasets"][0]["items"][1]
        self.assertEqual(item["businessDate"]["precision"], "invalid")
        self.assertNotIn("from", item["businessDate"])

    def test_farm_inventory_date_requires_verified_layout_and_source_heading(self):
        rows = [[""] for _ in range(15)]
        rows[6] = ["INVENTORY COUNT", "05/10/2022"]
        rows[9] = ["", "", "DESCRIPTION", "PCS", "KGS"]
        rows[10] = ["", "", "CHICKEN", "8", "4"]
        batch = self.prepare(csv_source("Sheet5-Table 1.csv", rows))["datasets"][0]
        item = next(item for item in batch["items"] if item["source"]["row"] == 11)
        self.assertEqual(item["businessDate"], {"precision": "day", "from": "2022-10-05", "toExclusive": "2022-10-06", "raw": "05/10/2022"})
        self.assertEqual(item["proposed"]["observation_kind"], "historical_inventory_count")
        self.assertEqual(batch["targetEntity"], "source_observation")
        rows[9] = ["", "", "DESCRIPTION", "UNKNOWN", "UNKNOWN"]
        item = next(item for item in self.prepare(csv_source("Sheet5-Table 1.csv", rows))["datasets"][0]["items"] if item["source"]["row"] == 11)
        self.assertNotIn("businessDate", item)

    def test_farm_balance_date_is_read_from_heading_and_not_filename(self):
        rows = [[""] for _ in range(40)]
        rows[5] = ["DEBTS AS AT", "14/01/2023"]
        rows[7] = ["", "", "Alice", "400"]
        item = next(item for item in self.prepare(csv_source("Sheet2-Table 1.csv", rows))["datasets"][0]["items"] if item["source"]["row"] == 8)
        self.assertEqual(item["businessDate"]["from"], "2023-01-14")
        self.assertEqual(item["proposed"]["observation_kind"], "historical_balance_snapshot")
        rows[5] = ["DEBTS AS AT", "31/02/2023"]
        item = next(item for item in self.prepare(csv_source("Sheet2-Table 1.csv", rows))["datasets"][0]["items"] if item["source"]["row"] == 8)
        self.assertEqual(item["businessDate"]["precision"], "invalid")
        rows[5] = ["DEBTS AS AT"]
        item = next(item for item in self.prepare(csv_source("Sheet2-Table 1.csv", rows))["datasets"][0]["items"] if item["source"]["row"] == 8)
        self.assertNotIn("businessDate", item)

    def test_farm_sales_summary_keeps_period_instead_of_an_invoice_date(self):
        rows = [[""] for _ in range(16)]
        rows[6] = ["CUSTOMER SALES", "13/06/2022", "18/06/2022"]
        rows[9] = ["", "", "Alice", "8", "600", "4800", "not settled"]
        batch = self.prepare(csv_source("Sheet1-Table 1.csv", rows))["datasets"][0]
        item = next(item for item in batch["items"] if item["source"]["row"] == 10)
        self.assertEqual(item["businessDate"]["precision"], "interval")
        self.assertEqual(item["businessDate"]["from"], "2022-06-13")
        self.assertEqual(item["businessDate"]["toExclusive"], "2022-06-19")
        self.assertEqual(item["proposed"]["observation_kind"], "historical_customer_sales_summary")
        self.assertEqual(batch["targetEntity"], "source_observation")

    def test_farm_audit_dates_quantities_and_raw_cells_are_preserved(self):
        rows = [["AUDIT ZINIA 1/1/2022-7/1/2022"],
                ["N/S", "DESCRIPTION", "S I", "ENTRE", "TOTAL", "SF", "QTES S", "PU", "TOTAL", "QTES S", "PU", "TOTAL"],
                ["1", "SAUSAGE", "10", "2", "12", "4", "8", "", "", "8", "600", "4800"],
                ["", "TOTAL", "", "", "", "", "", "", "", "", "", "4800"]]
        result = self.prepare(csv_source("ZINIA.csv", rows))
        item = result["datasets"][0]["items"][2]
        self.assertEqual(item["businessDate"], {"precision": "interval", "from": "2022-01-01", "toExclusive": "2022-01-08", "raw": rows[0][0]})
        self.assertEqual(item["proposed"]["sold_quantity"], "8")
        self.assertEqual(item["proposed"]["sale_unit_price"], "600")
        self.assertIsNone(item["proposed"]["unit"])
        self.assertIsNone(item["proposed"]["cost_unit_price"])
        self.assertEqual(json.loads(item["proposed"]["source_cells"]), rows[2])

    def test_dated_shop_sale_keeps_native_fields_and_control_total_evidence(self):
        rows = daily_shop_report()
        selected = csv_source("KIMIRONKO.csv", rows)
        result = self.prepare(selected)
        batch = result["datasets"][0]
        _, _, line, subtotal = batch["items"]
        self.assertEqual(batch["targetEntity"], "source_observation")
        self.assertEqual(line["source"], {"file": "KIMIRONKO.csv", "row": 3,
                                          "sha256": hashlib.sha256(base64.b64decode(selected["contentBase64"])).hexdigest(),
                                          "rowBasis": "source_line"})
        self.assertEqual(line["businessDate"], {"precision": "day", "from": "2024-04-12", "toExclusive": "2024-04-13", "raw": rows[0][0]})
        expected = {"observation_kind": "historical_shop_sale", "shop": "KIMIRONKO", "sale_date": "2024-04-12",
                    "product_label": "INKOKO", "sold_quantity": "8.125", "sale_unit_price": "4000",
                    "sale_amount": "32500", "currency_code": "RWF", "source_unit": None}
        self.assertEqual({key: line["proposed"][key] for key in expected}, expected)
        fields = {field["key"]: field for field in line["fields"]}
        self.assertEqual(fields["currency_code"]["sourceValue"], "Frw")
        self.assertEqual(fields["sale_amount"]["sourceValue"], "32,500")
        self.assertEqual(fields["sale_amount"]["sourceColumn"], 12)
        self.assertFalse(fields["source_unit"]["required"])
        self.assertTrue(all(not field["export"] for field in fields.values()))
        self.assertIn("reported sales subtotal differs", line["issue"])
        self.assertNotIn("observation_kind", subtotal["proposed"])
        self.assertEqual(json.loads(subtotal["proposed"]["source_cells"]), rows[-1])
        self.assertEqual(subtotal["proposed"]["sales_subtotal_difference"], "0.01")
        self.assertEqual(result["coverage"]["files"][0]["controls"], [{
            "sectionKey": "table-1", "label": "Reported shop sales subtotal", "row": 4, "reportRow": 1,
            "reported": "32500.01", "computed": "32500", "difference": "0.01",
            "currency": "RWF", "missingLineValues": 0,
        }])
        self.assertEqual(result, self.prepare(selected))

    def test_mixed_language_report_keeps_localized_headers_and_totals_as_source_evidence(self):
        rows = daily_shop_report()
        rows[1][1:3] = ["Igicuruzwa", "Stock initial"]
        rows[1][9:12] = ["Ingano yagurishijwe", "Prix unitaire", "Amafaranga yose"]
        rows[2][1] = "INKOKO   WHOLE"
        rows[3][1] = "Igiteranyo"
        result = self.prepare(csv_source("KIMIRONKO.csv", rows))
        _, _, line, control = result["datasets"][0]["items"]
        self.assertEqual(line["proposed"]["observation_kind"], "historical_shop_sale")
        self.assertEqual(line["proposed"]["product_label"], "INKOKO WHOLE")
        product = next(value for value in line["fields"] if value["key"] == "product_label")
        self.assertEqual(product["sourceValue"], "INKOKO   WHOLE")
        self.assertEqual(product["sourceColumn"], 2)
        self.assertEqual(control["proposed"]["reported_sales_subtotal"], "32500.01")
        self.assertNotIn("sale_amount", control["proposed"])

    def test_duplicate_sales_columns_and_conflicting_currency_do_not_propose_sales(self):
        cases = (("duplicate", "ambiguous or duplicated"), ("currency", "conflicting currency"))
        for ambiguous, explanation in cases:
            with self.subTest(ambiguous=ambiguous):
                rows = daily_shop_report()
                if ambiguous == "duplicate":
                    rows[1].append("Sale amount")
                    rows[2].append("32500")
                else:
                    rows[1][-1] = "Montant USD"
                result = self.prepare(csv_source("KIMIRONKO.csv", rows))
                line = result["datasets"][0]["items"][2]
                self.assertNotIn("observation_kind", line["proposed"])
                self.assertIn(explanation, line["issue"])
                self.assertNotIn("controls", result["coverage"]["files"][0])

    def test_reviewed_sales_section_uses_exact_locale_and_preserves_stable_reference(self):
        headers = ["Boutique", "Itariki", "Produit", "Ingano yagurishijwe", "Prix unitaire",
                   "Amafaranga yose", "Devise", "Issuer", "Ligne POS", "Source article"]
        rows = [
            headers,
            ["Kimironko", "12/4/2024", "INKOKO", "2", "1 000,25", "2 000,50", "Frw", "caisse-a", "00007", "00001-R"],
            ["Kimironko", "12/4/2024", "CHICKEN", "2", "1", "3", "RWF", "caisse-a", "00008", ""],
            ["Igiteranyo", "", "", "", "", "2 010", "", "", "", ""],
        ]
        upload = csv_source("mixed.csv", rows)
        digest = hashlib.sha256(base64.b64decode(upload["contentBase64"])).hexdigest()
        options = {"fileName": "mixed.csv", "sourceSha256": digest, "dateOrder": "dmy",
                   "decimalSeparator": ",", "groupingSeparator": " ", "sections": [{
                       "key": "sales", "targetEntity": "source_observation",
                       "headerRecord": 1, "firstRecord": 2, "lastRecord": 4,
                       "expectedHeaders": headers,
                       "headerMap": dict(zip(headers, ["shop", "sale_date", "product_label", "sold_quantity",
                                                       "sale_unit_price", "sale_amount", "currency_code",
                                                       "sale_line_issuer", "sale_line_reference", "internal_reference"])),
                   }]}
        result = module.prepare({"mode": "prepare_import", "files": [upload],
                                 "preparation": {"version": 1, "files": [options]}})
        first, conflicting = result["datasets"][0]["items"]
        self.assertEqual(first["businessDate"]["from"], "2024-04-12")
        self.assertEqual(first["proposed"]["currency_code"], "RWF")
        self.assertEqual(first["proposed"]["sale_amount"], "2000.5")
        self.assertEqual(first["proposed"]["sale_line_reference"], "00007")
        self.assertEqual(first["proposed"]["internal_reference"], "00001-R")
        self.assertIsNone(conflicting["proposed"]["internal_reference"])
        reference = next(field for field in first["fields"] if field["key"] == "sale_line_reference")
        self.assertEqual(reference["sourceValue"], "00007")
        self.assertEqual(reference["sourceColumn"], 9)
        self.assertIsNone(conflicting["proposed"]["sale_amount"])
        self.assertIn("Reconcile positive quantity", conflicting["issue"])
        self.assertEqual(result["coverage"]["files"][0]["controls"], [{
            "sectionKey": "sales", "label": "Reported shop sales subtotal", "row": 4,
            "reported": "2010", "computed": "2003.5", "difference": "6.5",
            "currency": "RWF", "missingLineValues": 0,
        }])
        control = result["datasets"][1]["items"][0]
        self.assertNotIn("sale_amount", control["proposed"])
        self.assertEqual(control["proposed"]["reported_sales_subtotal"], "2010")

    def test_classified_multilingual_sales_use_reviewed_locale_and_source_identifiers(self):
        headers = ["Boutique", "Itariki", "Produit", "Ingano yagurishijwe", "Prix unitaier",
                   "Amafaranga yose", "Devise", "SKU", "Code-barres"]
        cells = ["Kimironko", "12/4/2024", "Inkóko", "8,125", "4 000", "32 500", "Frw", "00007-A", "00031002"]
        control = ["Igiteranyo", "", "", "", "", "32 500"]
        upload = csv_source("journal.csv", [headers, cells, headers, control])
        digest = hashlib.sha256(base64.b64decode(upload["contentBase64"])).hexdigest()
        result = module.prepare({
            "mode": "prepare_import", "files": [upload],
            "preparation": {"version": 1, "files": [{"fileName": "journal.csv", "sourceSha256": digest,
                "dateOrder": "dmy", "decimalSeparator": ",", "groupingSeparator": " "}]},
        })
        batch, controls = result["datasets"]
        self.assertEqual(batch["targetEntity"], "source_observation")
        sale, = batch["items"]
        self.assertEqual(sale["source"], {"file": "journal.csv", "row": 2, "sha256": digest, "rowBasis": "source_line"})
        self.assertEqual(sale["businessDate"], {"precision": "day", "from": "2024-04-12", "toExclusive": "2024-04-13", "raw": "12/4/2024"})
        proposed = sale["proposed"]
        self.assertEqual(proposed["observation_kind"], "historical_shop_sale")
        self.assertEqual([proposed[key] for key in ["product_label", "sold_quantity", "sale_unit_price", "sale_amount", "currency_code", "internal_reference", "barcode"]],
                         ["Inkóko", "8.125", "4000", "32500", "RWF", "00007-A", "00031002"])
        self.assertEqual(json.loads(proposed["source_cells"]), cells)
        self.assertEqual(next(value for value in sale["fields"] if value["key"] == "sale_unit_price"), {
            "key": "sale_unit_price", "label": "Prix unitaier", "kind": "decimal", "sourceValue": "4 000",
            "required": True, "export": False, "sourceColumn": 5,
        })
        self.assertTrue(all(not value["export"] for value in sale["fields"]))
        self.assertEqual(controls["items"][0]["source"]["row"], 4)
        self.assertNotIn("sale_amount", controls["items"][0]["proposed"])
        coverage = result["coverage"]["files"][0]
        self.assertEqual(coverage["sections"][0]["headerSha256"], module.rules.fingerprint(headers))
        self.assertEqual(coverage["controls"][0]["difference"], "0")

    def test_classified_xlsx_uses_original_sheet_row_and_requires_exact_sale_amount(self):
        headers = ["Shop", "Sale Date", "Sold Product", "Sold Quantity", "Unit Price", "Sales Total", "Currency"]
        data = ["Kimironko", "2024-04-12", "INKOKO", "8.125", "4000", "32500.01", "RWF"]
        xml = "".join(
            f'<row r="{row}">' + "".join(
                f'<c r="{chr(65 + column)}{row}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                for column, value in enumerate(cells)
            ) + "</row>" for row, cells in [(5, headers), (12, data)]
        )
        result = self.prepare(source("report.xlsx", workbook(xml)))
        sale, = result["datasets"][0]["items"]
        self.assertEqual(sale["source"]["sheet"], "Sheet 1")
        self.assertEqual(sale["source"]["row"], 12)
        self.assertEqual(sale["businessDate"]["from"], "2024-04-12")
        self.assertIsNone(sale["proposed"]["sale_amount"])
        self.assertNotIn("internal_reference", sale["proposed"])
        total = next(value for value in sale["fields"] if value["key"] == "sale_amount")
        self.assertEqual(total["sourceValue"], "32500.01")

    def test_classifier_abstains_on_competing_headers_and_mixed_sections(self):
        header = ["Boutique", "Itariki", "Produit", "Ingano yagurishijwe", "Prix unitaire", "Montant total", "Devise"]
        data = ["Kimironko", "2024-04-12", "INKOKO", "2", "4000", "8000", "RWF"]
        for rows in [
            [header + ["Sale Amount"], data + ["9000"]],
            [header + ["Prix unitaier"], data + ["3000"]],
            [header[:4] + ["Prix unitaier", *header[5:], "Prix unitare"], data + ["3000"]],
            [header[:3] + ["Quantité", *header[4:]], data],
            [header, data, ["name", "email"], ["Alice", "alice@example.test"]],
        ]:
            with self.subTest(headers=rows[0]):
                batch = self.prepare(csv_source("products.csv", rows))["datasets"][0]
                self.assertEqual(batch["targetEntity"], "source_observation")
                self.assertTrue(all("observation_kind" not in item["proposed"] for item in batch["items"]))
                self.assertEqual(json.loads(batch["items"][1]["proposed"]["source_cells"]), rows[1])

    def test_price_effective_date_stays_with_historical_price_evidence(self):
        batch = self.prepare(source("products.csv", "name,sale_price,Date d’effet\nINKOKO,4000,2024-04-12\n"))["datasets"][0]
        self.assertEqual(batch["targetEntity"], "source_observation")
        price = batch["items"][1]
        self.assertEqual(price["businessDate"]["from"], "2024-04-12")
        self.assertEqual(json.loads(price["proposed"]["source_cells"]), ["INKOKO", "4000", "2024-04-12"])
        ambiguous = self.prepare(source("products.csv", "name,sale_price,Date d’éfet\nINKOKO,4000,2024-04-12\n"))["datasets"][0]
        self.assertEqual(ambiguous["targetEntity"], "source_observation")
        self.assertNotIn("businessDate", ambiguous["items"][1])

    def test_classified_sales_leave_ambiguous_dates_and_localized_numbers_unresolved(self):
        result = self.prepare(csv_source("journal.csv", [
            ["Boutique", "Itariki", "Produit", "Ingano yagurishijwe", "Prix unitaire", "Montant total", "Devise"],
            ["Kimironko", "12/4/2024", "INKOKO", "8,125", "4 000", "32 500", "RWF"],
        ]))
        sale, = result["datasets"][0]["items"]
        self.assertEqual(sale["businessDate"], {"precision": "invalid", "raw": "12/4/2024"})
        self.assertTrue(all(sale["proposed"][key] is None for key in (*module.rules.SHOP_SALE_AMOUNTS, "sale_date")))

    def test_managed_selection_preserves_actual_workbook_scope_in_source_reference(self):
        cells = '<row r="7"><c r="B7" t="inlineStr"><is><t>Evidence</t></is></c></row>'
        for count in (1, 2):
            with self.subTest(count=count):
                data = workbook(cells, sheet_count=count)
                upload = source("qualified.xlsx", data)
                digest = hashlib.sha256(data).hexdigest()
                options = {"fileName": "qualified.xlsx", "sourceSha256": digest, "managedSelection": {
                    "documentId": "3", "versionId": "4", "current": False, "sheetName": "Sheet 1",
                    "firstRow": 7, "lastRow": 7, "firstColumn": 2, "lastColumn": 2,
                }}
                result = module.prepare({"mode": "inspect_only", "files": [upload],
                                         "preparation": {"version": 1, "files": [options]}})
                reference = result["datasets"][0]["items"][0]["source"]
                self.assertEqual(reference["sha256"], digest)
                self.assertEqual(reference["sheet"], "Sheet 1")
                self.assertEqual(reference["row"], 7)
                self.assertEqual(reference.get("multiWorksheet", False), count > 1)

    def test_shop_sale_holds_missing_currency_for_review(self):
        rows = daily_shop_report("AUDIT KIMIRONKO 12/4/2024")
        line = self.prepare(csv_source("sales.csv", rows))["datasets"][0]["items"][2]
        self.assertEqual(line["proposed"]["observation_kind"], "historical_shop_sale")
        self.assertIsNone(line["proposed"]["currency_code"])
        self.assertTrue(next(field for field in line["fields"] if field["key"] == "currency_code")["required"])
        self.assertIn("Confirm the sales currency", line["issue"])

    def test_incomplete_conflicting_and_inspection_rows_stay_source_evidence(self):
        ranges = daily_shop_report("AUDIT KIMIRONKO 12/4/2024-13/4/2024 RWF")
        unknown_product = daily_shop_report()
        unknown_product[2][1] = ""
        reversed_headers = daily_shop_report()
        reversed_headers[1][10], reversed_headers[1][11] = reversed_headers[1][11], reversed_headers[1][10]
        cases = [("KIMIRONKO.csv", ranges), ("KIMIRONKO.csv", unknown_product),
                 ("KIMIRONKO.csv", reversed_headers), ("KICUKIRO.csv", daily_shop_report()),
                 ("KIMIRONKO.csv", daily_shop_report(amount="32500.01")),
                 ("KIMIRONKO.csv", daily_shop_report(amount="325_00"))]
        for name, rows in cases:
            with self.subTest(name=name, rows=rows):
                items = self.prepare(csv_source(name, rows))["datasets"][0]["items"]
                self.assertTrue(all("observation_kind" not in item["proposed"] for item in items))
        rows = daily_shop_report()
        inspect = module.prepare({"mode": "inspect_only", "files": [csv_source("KIMIRONKO.csv", rows)]})
        repeated = self.prepare(csv_source("KIMIRONKO.csv", rows), csv_source("KIMIRONKO copy.csv", rows))
        for result in (inspect, repeated):
            self.assertTrue(all("observation_kind" not in item["proposed"]
                                for batch in result["datasets"] for item in batch["items"]))

    def test_approved_decimal_convention_applies_to_daily_report(self):
        rows = daily_shop_report(amount="32 500,00", subtotal="32 500,00")
        rows[2][9:11] = ["8,125", "4 000"]
        selected = csv_source("KIMIRONKO.csv", rows)
        rule = {"fileName": selected["fileName"], "sourceSha256": hashlib.sha256(base64.b64decode(selected["contentBase64"])).hexdigest(),
                "delimiter": ",", "decimalSeparator": ",", "groupingSeparator": " "}
        result = module.prepare({"mode": "prepare_import", "files": [selected], "preparation": {"version": 1, "files": [rule]}})
        line = result["datasets"][0]["items"][2]
        self.assertEqual(line["proposed"]["observation_kind"], "historical_shop_sale")
        self.assertEqual(line["proposed"]["sold_quantity"], "8.125")
        self.assertEqual(line["proposed"]["sale_amount"], "32500")

    def test_dated_shop_sale_keeps_sparse_workbook_coordinates(self):
        xml = []
        for number, cells in zip([2, 6, 11, 16], daily_shop_report()):
            values = [f'<c r="{chr(65 + column)}{number}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                      for column, value in enumerate(cells) if value]
            xml.append(f'<row r="{number}">{"".join(values)}</row>')
        result = self.prepare(source("shop report.xlsx", workbook("".join(xml))))
        line = result["datasets"][0]["items"][2]
        self.assertEqual(line["proposed"]["observation_kind"], "historical_shop_sale")
        self.assertEqual(line["source"]["row"], 11)
        self.assertEqual(line["proposed"]["source_worksheet"], "Sheet 1")
        self.assertEqual(result["coverage"]["files"][0]["worksheet"], "Sheet 1")
        self.assertEqual(line["source"]["rowBasis"], "import_row")

    def test_farm_tail_notes_are_reviewable_in_live_preparation_and_isolated_cli(self):
        rows = [["AUDIT ZINIA 1/1/2023-7/1/2023"],
                ["DESCRIPTION", "SI", "ENTRE", "TOTAL", "SF", "QTES S", "PU", "TOTAL", "QTES S", "PU", "TOTAL"],
                ["CHICKEN", "10", "2", "12", "4", "8", "100", "800", "8", "150", "1200"],
                ["TOTAL", "", "", "", "", "", "", "800", "", "", "1200"],
                ["DÉPENSES"], ["Ubukode", "500"], ["MOMO HQ", "1000"], ["local note", "2", "300"]]
        selected = csv_source("ZINIA.csv", rows)
        payload = {"mode": "prepare_import", "files": [selected]}
        result = subprocess.run([sys.executable, "-B", "-I", str(SCRIPT)], input=json.dumps(payload),
                                text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        batch = json.loads(result.stdout)["datasets"][0]
        self.assertEqual(batch["targetEntity"], "source_observation")
        self.assertEqual(len(batch["items"]), len(rows))
        rent, momo, unknown = batch["items"][-3:]
        self.assertEqual(rent["proposed"]["category"], "rent")
        self.assertEqual(rent["proposed"]["amount"], "500")
        self.assertEqual(momo["proposed"]["reported_method"], "mobile_money")
        self.assertEqual(momo["proposed"]["reported_destination"], "HQ")
        self.assertIsNone(unknown["proposed"]["amount"])
        for item in [rent, momo, unknown]:
            self.assertTrue(all(not value["export"] for value in item["fields"]))
            self.assertNotIn("payment_verified", item["proposed"])
            self.assertEqual(json.loads(item["proposed"]["source_cells"]), rows[item["source"]["row"] - 1])
            self.assertEqual(item["businessDate"]["from"], "2023-01-01")
        inspection = module.prepare({**payload, "mode": "inspect_only"})
        self.assertTrue(all("reported_method" not in item["proposed"] for item in inspection["datasets"][0]["items"]))

    def test_duplicate_conflicting_and_overlapping_farm_files_remain_visible(self):
        header = ["DESCRIPTION", "SI", "ENTRE", "TOTAL", "SF", "QTES S", "PU", "TOTAL", "QTES S", "PU", "TOTAL"]
        row = ["CHICKEN", "10", "2", "12", "4", "8", "100", "800", "8", "150", "1200"]
        rows = [["AUDIT ZINIA 1/1/2022-7/1/2022"], header, row]
        conflict = [*row[:-1], "1300"]
        result = self.prepare(csv_source("ZINIA.csv", rows), csv_source("ZINIA-copy.csv", rows),
                              csv_source("ZINIA-conflict.csv", [rows[0], header, conflict]),
                              csv_source("ZINIA-overlap.csv", [["AUDIT ZINIA 7/1/2022-10/1/2022"], header, row]))
        self.assertEqual(len(result["datasets"]), 4)
        for key in ["conflicting_same_title_audits", "duplicate_audit_dataset", "overlapping_shop_periods"]:
            self.assertIn(module.AUDIT_ISSUES[key], result["warnings"])

    def test_xlsx_preserves_sparse_worksheet_rows_and_shared_strings(self):
        data = workbook('<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="inlineStr"><is><t>email</t></is></c></row>'
                        '<row r="9"><c r="A9" t="inlineStr"><is><t>Alice</t></is></c><c r="B9" t="inlineStr"><is><t>alice@example.test</t></is></c></row>',
                        shared_strings=f'<sst xmlns="{NS}"><si><t>name</t></si></sst>')
        item = self.prepare(source("contacts.xlsx", data))["datasets"][0]["items"][0]
        self.assertEqual(item["source"]["row"], 9)
        self.assertEqual(item["source"]["rowBasis"], "import_row")
        self.assertEqual(item["proposed"]["source_worksheet"], "Sheet 1")
        self.assertEqual(item["source"]["sha256"], hashlib.sha256(data).hexdigest())

    def test_xlsx_formulas_and_entity_declarations_are_rejected(self):
        with self.assertRaisesRegex(module.PreparationError, "values-only"):
            self.prepare(source("source.xlsx", workbook('<row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row>')))
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("xl/workbook.xml", '<!DOCTYPE x [<!ENTITY data "secret">]><workbook>&data;</workbook>')
        with self.assertRaises(module.PreparationError):
            self.prepare(source("source.xlsx", data.getvalue()))

    def test_excel_cells_agree_across_default_worksheet_and_document_selections(self):
        styles = (
            f'<styleSheet xmlns="{NS}"><numFmts><numFmt numFmtId="164" formatCode="000000"/></numFmts>'
            '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>'
        )
        rows = ('<row r="7"><c r="A7" s="1"><v>46000</v></c><c r="B7" s="2"><v>12</v></c>'
                '<c r="C7"><v>0</v></c><c r="E7" t="inlineStr"><is><t>0089</t></is></c></row>')
        selection = {"documentId": "3", "versionId": "4", "current": False, "sheetName": "Sheet 1",
                     "firstRow": 7, "lastRow": 7, "firstColumn": 1, "lastColumn": 5}
        for dates1904, date in ((False, "2025-12-09"), (True, "2029-12-10")):
            data = workbook(rows, styles=styles, dates1904=dates1904)
            status, admitted = run_worker(data)
            self.assertEqual(status, 0)
            expected = [date, "000012", "0", "", "0089"]
            self.assertEqual(list(csv.reader(io.StringIO(admitted["csvText"]))), [expected])
            file = source("ledger.xlsx", data)
            digest = hashlib.sha256(data).hexdigest()
            for options in ({}, {"worksheetNames": ["Sheet 1"]}, {"managedSelection": selection}):
                with self.subTest(date=date, options=options):
                    result = module.prepare({
                        "mode": "inspect_only", "files": [file], "preparation": {"version": 1, "files": [{
                            "fileName": file["fileName"], "sourceSha256": digest, **options,
                        }]},
                    })
                    batch, = result["datasets"]
                    item, = batch["items"]
                    self.assertEqual(json.loads(item["proposed"]["source_cells"]), expected)
                    self.assertEqual((item["source"]["sheet"], item["source"]["row"]), ("Sheet 1", 7))

    def test_csv_semicolon_and_blank_leading_rows(self):
        batch = self.prepare(source("contacts.csv", "\nname;email\nAlice;alice@example.test\n"))["datasets"][0]
        self.assertEqual(batch["targetEntity"], "contact")
        self.assertEqual(batch["items"][0]["source"]["row"], 3)

    def test_csv_utf16_pipe_keeps_original_bytes_and_unresolved_decimal_locale(self):
        contents = "name|sale_price\r\nCafé|1,250\r\n".encode("utf-16")
        batch = self.prepare(source("products.csv", contents))["datasets"][0]
        item = batch["items"][0]
        self.assertEqual(item["source"]["sha256"], hashlib.sha256(contents).hexdigest())
        self.assertEqual(item["proposed"]["name"], "Café")
        self.assertIsNone(item["proposed"]["sale_price"])
        self.assertEqual(item["fields"][1]["sourceValue"], "1,250")

    def test_malformed_file_is_held_without_discarding_a_ready_file(self):
        result = self.prepare(
            source("broken.csv", 'name,email\n"unfinished\n'),
            source("contacts.csv", "name,email\nAlice,alice@example.test\n"),
        )
        self.assertEqual([batch["sourceFile"] for batch in result["datasets"]], ["contacts.csv"])
        self.assertTrue(any("broken.csv — held" in line and "line 2" in line for line in result["warnings"]))
        self.assertIn("contacts.csv — 2 source records: 1 for review, 0 blank, 1 headers.", result["warnings"])

    def test_repeated_headers_are_counted_and_never_become_contacts(self):
        result = self.prepare(source("contacts.csv", "\nname,email\nAlice,a@example.test\nname,email\nBob,b@example.test\n"))
        items = result["datasets"][0]["items"]
        self.assertEqual([item["source"]["row"] for item in items], [3, 5])
        self.assertIn("contacts.csv — 5 source records: 2 for review, 1 blank, 2 headers.", result["warnings"])

    def test_single_column_value_equal_to_header_stays_in_review(self):
        result = self.prepare(source("products.csv", "name\nname\nTea\n"))
        self.assertEqual([item["label"] for item in result["datasets"][0]["items"]], ["name", "Tea"])

    def test_ragged_semicolon_file_retains_decimal_cells_and_missing_values(self):
        result = self.prepare(source("products.csv", "name;sale_price;cost_price\nTea;1,23;2,34\nTea 2;3,12\n"))
        tea, second = result["datasets"][0]["items"]
        self.assertEqual(tea["fields"][1]["sourceValue"], "1,23")
        self.assertIsNone(tea["proposed"]["sale_price"])
        self.assertEqual(second["fields"][1]["sourceValue"], "3,12")
        self.assertIsNone(second["proposed"]["cost_price"])

    def test_recognized_sequential_tables_keep_separate_targets_and_source_rows(self):
        result = self.prepare(source("mixed.csv", "name,email\nAlice,a@example.test\n\nname,usage\nMain,internal\n"))
        self.assertEqual([batch["targetEntity"] for batch in result["datasets"]], ["contact", "stock_location"])
        self.assertEqual([batch["items"][0]["source"]["row"] for batch in result["datasets"]], [2, 5])
        self.assertIn("mixed.csv — 5 source records: 2 for review, 1 blank, 2 headers.", result["warnings"])

    def test_different_sections_and_exact_copies_stay_as_evidence(self):
        contents = "name,email\nAlice,a@example.test\n"
        result = self.prepare(source("contacts.csv", contents), source("contacts-copy.csv", contents),
                              source("other-contacts.csv", contents + "SALES SUMMARY\nGrand total,100\n"))
        self.assertEqual([batch["targetEntity"] for batch in result["datasets"]], ["source_observation"] * 3)
        self.assertTrue(any("same bytes" in line for line in result["warnings"]))
        self.assertTrue(any("Line 3" in line for line in result["warnings"]))

    def test_datasets_are_chunked_without_losing_rows(self):
        batch = self.prepare(source("contacts.csv", "name,email\n" + "Alice,alice@example.test\n" * 1001))["datasets"]
        self.assertEqual([len(value["items"]) for value in batch], [1000, 1])
        self.assertEqual(batch[1]["items"][0]["source"]["row"], 1002)

    def test_preparation_is_deterministic(self):
        files = [source("products.csv", "name,sale_price\nEgg,100\n"), source("history.csv", "OLD BALANCES\nAlice,400\n")]
        self.assertEqual(self.prepare(*files), self.prepare(*files))

    def test_file_name_encoding_and_selection_validation(self):
        for file in [source("../source.csv", "a"), source("source.pdf", "a"), source("source.csv", b"\xff"),
                     {"fileName": "source.csv", "contentBase64": "!not-base64!"}, source("source.csv", "")]:
            with self.subTest(name=file["fileName"]), self.assertRaises(module.PreparationError):
                self.prepare(file)
        file = source("source.csv", "a")
        with self.assertRaises(module.PreparationError):
            self.prepare(file, file)
        with self.assertRaises(module.PreparationError):
            self.prepare(*[source(f"source-{i}.csv", "a") for i in range(21)])

    def test_cell_row_expansion_and_output_limits_fail_before_partial_results(self):
        cases = [source("source.csv", "x" * 2001), source("source.csv", '"unterminated'),
                 source("source.csv", "\x00")]
        for file in cases:
            with self.subTest(length=len(file["contentBase64"])), self.assertRaises(module.PreparationError):
                self.prepare(file)
        with mock.patch.object(module, "MAX_OUTPUT_BYTES", 20), self.assertRaises(module.PreparationError):
            self.prepare(source("source.csv", "one,two\n"))
        with mock.patch.object(module, "MAX_ROWS", 2), self.assertRaises(module.PreparationError):
            self.prepare(source("source.csv", "one\ntwo\nthree\n"))
        with mock.patch.object(module, "MAX_FILE_BYTES", 2), self.assertRaises(module.PreparationError):
            self.prepare(source("source.csv", "three"))
        with mock.patch.object(module, "MAX_TOTAL_BYTES", 4), self.assertRaises(module.PreparationError):
            self.prepare(source("a.csv", "one"), source("b.csv", "two"))

    def test_cli_protocol_returns_json_and_never_echoes_invalid_source(self):
        result = subprocess.run([sys.executable, "-B", "-I", str(SCRIPT)], input=json.dumps({"mode": "prepare_import", "files": [source("contacts.csv", "name,email\nAlice,alice@example.test\n")]}),
                                text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)["datasets"][0]["targetEntity"], "contact")
        invalid = subprocess.run([sys.executable, str(SCRIPT)], input="private source data", text=True, capture_output=True, check=False)
        self.assertEqual(invalid.returncode, 1)
        self.assertEqual(invalid.stderr, "")
        self.assertEqual(json.loads(invalid.stdout), {"error": "The preparation request is not valid JSON."})


if __name__ == "__main__":
    unittest.main()
