"""Exercise selected worksheets through the saved import preparation CLI."""

import base64
import csv
from decimal import Decimal
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
from xml.sax.saxutils import escape

from test_workbook_extract import NS, PKG, RID, workbook


SCRIPT = Path(__file__).resolve().parents[1] / "import-task-prepare.py"
SHEETS = ("Ventes Kimironko", "Ibyagurishijwe Zinia")
FILENAME = "Shop sales — avril 2024.xlsx"
SALE_HEADERS = ["shop", "sale_date", "product_label", "sold_quantity", "sale_unit_price",
                "sale_amount", "currency_code", "sale_line_issuer", "sale_line_reference"]
PRODUCT_HEADERS = [*SALE_HEADERS, "source_unit", "internal_reference", "barcode"]


def worksheet(rows):
    xml = []
    for number, values in rows:
        cells = [f'<c r="{chr(ord("A") + index)}{number}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                 for index, value in enumerate(values) if value]
        xml.append(f'<row r="{number}">{"".join(cells)}</row>')
    return f'<worksheet xmlns="{NS}"><sheetData>{"".join(xml)}</sheetData></worksheet>'


def audit_sheet(shop, day, sale_headers, lines, subtotal):
    rows = [
        (2, [f"AUDIT {shop} {day}/4/2024 Frw"]),
        (6, ["N/S", "Description", "S I", "ENTRÉE", "TOTAL", "SF",
             "QTES S", "PU", "TOTAL", *sale_headers]),
        (11, ["1", lines[0][0], "", "", "", "", "", "", "", *lines[0][1:]]),
        (13, ["2", lines[1][0], "", "", "", "", "", "", "", *lines[1][1:]]),
        (16, ["", "TOTAL", "", "", "", "", "", "", "", "", "", subtotal]),
        (20, ["", "DÉPENSES"]),
        (21, ["", "Ubukode", "2 000"]),
    ]
    return worksheet(rows)


def shop_workbook(kimironko, zinia):
    sheets = "".join(f'<sheet name="{name}" sheetId="{index}" r:id="rId{index}"/>'
                     for index, name in enumerate(SHEETS, 1))
    relationships = "".join(f'<Relationship Id="rId{i}" Type="{RID}/worksheet" Target="worksheets/sheet{i}.xml"/>'
                            for i in range(1, len(SHEETS) + 1))
    return workbook(kimironko, workbook_xml=f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets>{sheets}</sheets></workbook>',
                    extra={"xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{PKG}">{relationships}</Relationships>',
                           "xl/worksheets/sheet2.xml": zinia})


def source_file(name, data):
    return {"fileName": name, "contentBase64": base64.b64encode(data).decode()}


def csv_source(name, headers, rows):
    output = io.StringIO(newline="")
    csv.writer(output).writerows([headers, *rows])
    return source_file(name, output.getvalue().encode())


def product_sale(reference, label, *, sku="", barcode="", unit="piece", price="10", amount="20"):
    return ["KIMIRONKO", "2024-04-12", label, "2", price, amount, "RWF",
            "register-1", reference, unit, sku, barcode]


@unittest.skipUnless(sys.platform == "linux", "Linux workbook worker")
class ShopSalesWorkbookAcceptanceTests(unittest.TestCase):
    def prepare(self, payload, mode="prepare_import"):
        process = subprocess.run([sys.executable, "-B", str(SCRIPT)],
                                 input=json.dumps({**payload, "mode": mode}),
                                 capture_output=True, text=True, timeout=15, check=False)
        self.assertEqual(process.returncode, 0, process.stdout or process.stderr)
        return json.loads(process.stdout)

    def test_selected_sheets_reconcile_exact_amounts_and_keep_holds(self):
        kimironko = audit_sheet("KIMIRONKO", 12, ("Ingano yagurishijwe", "Prix unitaire", "Amafaranga yose"),
                                [("INKOKO", "8,125", "4 000", "32 500"),
                                 ("Œufs", "2,5", "1 200,02", "3 000,05")], "35 500,06")
        zinia = audit_sheet("ZINIA", 13, ("Sold quantity", "Prix unitaire", "Montant"),
                            [("Brochette d’inkoko", "1,25", "8 000,36", "10 000,45"),
                             ("Amagi", "3", "1 000", "2 999,50")], "12 999,95")
        data = shop_workbook(kimironko, zinia)
        checksum = hashlib.sha256(data).hexdigest()
        payload = {"files": [source_file(FILENAME, data)]}
        scan = self.prepare(payload)
        self.assertEqual(scan["datasets"], [])
        selection, = scan["coverage"]["files"]
        self.assertEqual((selection["status"], selection["availableWorksheets"]), ("held", list(SHEETS)))
        payload["preparation"] = {"version": 1, "files": [{
            "fileName": FILENAME, "sourceSha256": checksum, "worksheetNames": list(SHEETS),
            "decimalSeparator": ",", "groupingSeparator": " ", "dateOrder": "dmy",
        }]}

        prepared = self.prepare(payload)
        self.assertEqual({batch["targetEntity"] for batch in prepared["datasets"]}, {"source_observation"})
        self.assertEqual({file["worksheet"]: [record["rowStart"] for record in file["records"]]
                          for file in prepared["coverage"]["files"]},
                         {sheet: [2, 6, 11, 13, 16, 20, 21] for sheet in SHEETS})
        items = [item for batch in prepared["datasets"] for item in batch["items"]]
        by_source = {(item["source"]["sheet"], item["source"]["row"]): item for item in items}
        eligible = {source: item for source, item in by_source.items()
                    if item["proposed"].get("observation_kind") == "historical_shop_sale"}
        self.assertEqual(set(eligible), {(SHEETS[0], 11), (SHEETS[0], 13), (SHEETS[1], 11)})
        amount = Decimal(0)
        expected = {
            (SHEETS[0], 11): ("KIMIRONKO", "2024-04-12", "INKOKO", "8.125", "4000", "32500", "32 500"),
            (SHEETS[0], 13): ("KIMIRONKO", "2024-04-12", "Œufs", "2.5", "1200.02", "3000.05", "3 000,05"),
            (SHEETS[1], 11): ("ZINIA", "2024-04-13", "Brochette d’inkoko", "1.25", "8000.36", "10000.45", "10 000,45"),
        }
        for source, (shop, day, product, quantity, price, total, raw_total) in expected.items():
            with self.subTest(source=source):
                item = eligible[source]
                self.assertEqual(item["source"]["sha256"], checksum)
                self.assertTrue(item["source"]["multiWorksheet"])
                self.assertEqual(item["businessDate"]["from"], day)
                facts = item["proposed"]
                self.assertEqual((facts["shop"], facts["sale_date"], facts["product_label"],
                                  facts["sold_quantity"], facts["sale_unit_price"], facts["sale_amount"],
                                  facts["currency_code"], facts["source_unit"]),
                                 (shop, day, product, quantity, price, total, "RWF", None))
                original_total = next(field for field in item["fields"] if field["key"] == "sale_amount")
                self.assertEqual((original_total["sourceColumn"], original_total["sourceValue"]), (12, raw_total))
                amount += Decimal(facts["sale_amount"])

        self.assertEqual(amount, Decimal("45500.50"))
        held = by_source[(SHEETS[1], 13)]
        self.assertIn("does not equal the recorded sale amount", held["issue"])
        subtotal = by_source[(SHEETS[0], 16)]
        self.assertEqual(Decimal(subtotal["proposed"]["reported_sales_subtotal"]), Decimal("35500.06"))
        self.assertEqual(Decimal(subtotal["proposed"]["source_sales_line_sum"]), Decimal("35500.05"))
        self.assertEqual(Decimal(subtotal["proposed"]["sales_subtotal_difference"]), Decimal("0.01"))

        replay = self.prepare(payload)
        self.assertEqual(prepared, replay)
        inspected = self.prepare(payload, mode="inspect_only")
        self.assertFalse(any(item["proposed"].get("observation_kind") == "historical_shop_sale"
                             for batch in inspected["datasets"] for item in batch["items"]))

    def test_overlapping_workbook_and_csv_reconcile_stable_sale_references(self):
        headers = SALE_HEADERS
        first_sale = ["KIMIRONKO", "2024-04-12", "Inkoko", "2", "10", "20", "RWF", "register-1", "0001"]
        second_sale = ["KIMIRONKO", "2024-04-12", "Œufs", "3", "15", "45", "RWF", "register-1", "0002"]
        same_price = [*first_sale[:-1], "0003"]
        subtotal = ["", "", "TOTAL", "", "", "85", "RWF"]
        another_shop = ["ZINIA", "2024-04-13", "Brochette", "1", "12.50", "12.50", "RWF", "register-1", "0004"]
        data = shop_workbook(worksheet([(2, headers), (5, first_sale), (6, second_sale), (8, same_price), (10, subtotal)]),
                             worksheet([(1, headers), (3, another_shop)]))
        revised_sale = ["KIMIRONKO", "2024-04-12", "Œufs", "3", "16", "48", "RWF", "register-1", "0002"]
        ambiguous_date = ["KIMIRONKO", "04/05/2024", "Œufs", "1", "15", "15", "RWF", "register-1", "0005"]
        csv_name = "Shop sales revised.csv"
        payload = {
            "files": [source_file(FILENAME, data), csv_source(csv_name, headers, [first_sale, revised_sale, ambiguous_date])],
            "autoSelectWorksheets": True,
        }

        prepared = self.prepare(payload)
        coverage = prepared["coverage"]
        self.assertTrue(coverage["complete"])
        total, = coverage["shopSalesTotals"]
        self.assertEqual((total["currency"], total["rows"], Decimal(total["amount"])), ("RWF", 3, Decimal("52.50")))
        self.assertEqual({(file["fileName"], file["worksheet"]): file["recordCount"] for file in coverage["files"]},
                         {(FILENAME, SHEETS[0]): 5, (FILENAME, SHEETS[1]): 2, (csv_name, None): 4})
        outcomes = {decision["status"]: decision for decision in coverage["reconciliation"]}
        self.assertEqual(set(outcomes), {"same_record", "conflicting_version"})
        retained = outcomes["same_record"]["retainedSource"]
        self.assertEqual((retained["fileName"], retained["worksheet"], retained["rowStart"]), (FILENAME, SHEETS[0], 5))
        for status, workbook_row, csv_row in [("same_record", 5, 2), ("conflicting_version", 6, 3)]:
            with self.subTest(status=status):
                points = {(source["fileName"], source.get("worksheet"), source["rowStart"])
                          for source in outcomes[status]["sources"]}
                self.assertEqual(points, {(FILENAME, SHEETS[0], workbook_row), (csv_name, None, csv_row)})

        items = [item for batch in prepared["datasets"] for item in batch["items"]]
        ready = [item for item in items if item["proposed"].get("observation_kind") == "historical_shop_sale"
                 and item["proposed"].get("sale_date") is not None]
        self.assertCountEqual([item["proposed"]["sale_line_reference"] for item in ready], ["0001", "0003", "0004"])
        self.assertEqual(sum(Decimal(item["proposed"]["sale_amount"]) for item in ready), Decimal("52.50"))
        self.assertTrue(all(item["proposed"]["currency_code"] == "RWF" for item in ready))
        ambiguous, = [item for item in items if item["proposed"].get("sale_line_reference") == "0005"]
        self.assertIsNone(ambiguous["proposed"]["sale_date"])
        self.assertIn("Confirm the exact supported sale date", ambiguous["issue"])
        self.assertEqual(self.prepare(payload), prepared)

        selected = self.prepare({"files": payload["files"], "preparation": {"version": 1, "files": [{
            "fileName": FILENAME, "sourceSha256": hashlib.sha256(data).hexdigest(),
            "worksheetNames": list(SHEETS),
        }]}})
        self.assertEqual(selected["datasets"], prepared["datasets"])
        self.assertEqual(selected["coverage"]["reconciliation"], coverage["reconciliation"])

    def test_renamed_copy_cannot_hide_a_conflict_with_a_revised_export(self):
        sales = [
            product_sale("0001", "Tea"),
            product_sale("0002", "Coffee"),
            product_sale("0003", "Tea"),
            product_sale("", "Unreferenced"),
        ]
        original = csv_source("register.csv", PRODUCT_HEADERS, sales)
        copy = {**original, "fileName": "register copy.csv"}
        revised = csv_source("revision.csv", PRODUCT_HEADERS, [
            sales[0], product_sale("0002", "Coffee", price="11", amount="22"),
            product_sale("0004", "Eggs"),
        ])
        files = [original, copy, revised]
        payload = {"files": files, "autoSelectWorksheets": True}
        prepared = self.prepare(payload)
        coverage = prepared["coverage"]
        self.assertTrue(coverage["complete"])
        self.assertEqual([entry["recordCount"] for entry in coverage["files"]], [5, 5, 4])
        self.assertEqual(coverage["files"][0]["sourceSha256"], coverage["files"][1]["sourceSha256"])
        groups = coverage["reconciliation"]
        self.assertCountEqual([group["status"] for group in groups],
                              ["same_record", "same_record", "conflicting_version"])
        conflict, = [group for group in groups if group["status"] == "conflicting_version"]
        self.assertNotIn("retainedSource", conflict)
        self.assertCountEqual([(point["fileName"], point["rowStart"]) for point in conflict["sources"]],
                              [(file["fileName"], 3) for file in files])
        items = [item for batch in prepared["datasets"] for item in batch["items"]]
        ready = [item["proposed"]["sale_line_reference"] for item in items
                 if item["proposed"].get("observation_kind") == "historical_shop_sale"]
        self.assertCountEqual(ready, ["0001", "0003", "0004"])
        self.assertEqual(coverage["shopSalesTotals"], [{"currency": "RWF", "rows": 3, "amount": "60"}])
        held_amounts = [json.loads(item["proposed"]["source_cells"])[5] for item in items
                        if item["proposed"].get("sale_line_reference") == "0002"]
        self.assertCountEqual(held_amounts, ["20", "20", "22"])
        unreferenced = [item for item in items if json.loads(item["proposed"]["source_cells"])[2] == "Unreferenced"]
        self.assertEqual(len(unreferenced), 2)
        self.assertTrue(all("observation_kind" not in item["proposed"] for item in unreferenced))
        self.assertEqual(self.prepare(payload), prepared)
        inspected = self.prepare({"files": files}, mode="inspect_only")
        self.assertEqual(inspected["coverage"]["reconciliation"], [])
        self.assertNotIn("shopSalesTotals", inspected["coverage"])

    def test_product_wording_reconciles_using_source_codes_and_keeps_conflicting_facts(self):
        english = [
            product_sale("0001", "Whole chicken", sku="000042"),
            product_sale("0002", "Chicken breast", barcode="4006381333931"),
            product_sale("0003", "Whole chicken"),
            product_sale("0004", "Whole chicken 1 kg", sku="PACK"),
            product_sale("0005", "Whole chicken", sku="UNIT"),
            product_sale("0006", "Whole chicken", sku="PRICE"),
            product_sale("0007", "Whole chicken", sku="CHICKEN-A", barcode="4006381333931"),
            product_sale("0008", "Whole chicken", sku="BARCODE", barcode="4006381333931"),
            product_sale("0009", "Whole chicken", sku="000042"),
            product_sale("0011", "Whole chicken", sku="CONTRADICTORY"),
        ]
        french_headers = ["Boutique", "Date de vente", "Produit", "Quantité vendue", "Prix unitaire",
                          "Montant total", "Devise", "Système émetteur", "Ligne POS",
                          "Unité", "Code article", "Code-barres"]
        french = [
            product_sale("0001", "Poulet entier", sku="000042"),
            product_sale("0002", "Poitrine de poulet", barcode="4006381333931"),
            product_sale("0003", "Whole chikcen"),
            product_sale("0004", "Poulet entier 2 kg", sku="PACK"),
            product_sale("0005", "Poulet entier", sku="UNIT", unit="kg"),
            product_sale("0006", "Poulet entier", sku="PRICE", price="11", amount="22"),
            product_sale("0007", "Poulet entier", sku="CHICKEN-B", barcode="4006381333931"),
            product_sale("0008", "Poulet entier", sku="BARCODE", barcode="5012345678900"),
            product_sale("0011", "Œufs", sku="CONTRADICTORY"),
        ]
        kinyarwanda = [
            product_sale("0001", "Inkoko yose", sku="000042"),
            product_sale("0010", "Inkoko yose", sku="000042"),
        ]
        data = shop_workbook(
            worksheet(list(enumerate([PRODUCT_HEADERS, *english], 1))),
            worksheet(list(enumerate([PRODUCT_HEADERS, *kinyarwanda], 1))),
        )
        csv_name = "Ventes.csv"
        payload = {
            "files": [source_file(FILENAME, data), csv_source(csv_name, french_headers, french)],
            "autoSelectWorksheets": True,
        }
        prepared = self.prepare(payload)
        coverage = prepared["coverage"]
        self.assertTrue(coverage["complete"])
        items = [item for batch in prepared["datasets"] for item in batch["items"]]
        source_items = {(item["source"]["file"], item["source"].get("sheet"), item["source"]["row"]): item
                        for item in items}

        def origins(group):
            return [source_items[(source["fileName"], source.get("worksheet"), source["rowStart"])]
                    for source in group["sources"]]

        groups = {}
        for group in coverage["reconciliation"]:
            group_items = origins(group)
            references = {item["proposed"]["sale_line_reference"] for item in group_items}
            reference, = references
            groups[reference] = group
        self.assertEqual(set(groups), {"0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0011"})
        for reference, kind, value, labels in [
            ("0001", "source_sku", "000042", ["Whole chicken", "Poulet entier", "Inkoko yose"]),
            ("0002", "source_barcode", "4006381333931", ["Chicken breast", "Poitrine de poulet"]),
        ]:
            with self.subTest(reference=reference):
                group = groups[reference]
                self.assertEqual(group["status"], "same_record")
                self.assertEqual(group["retainedSource"]["worksheet"], SHEETS[0])
                self.assertEqual(group["productEvidence"]["kind"], kind)
                self.assertEqual(group["productEvidence"]["value"], value)
                self.assertCountEqual(group["productEvidence"]["labels"], labels)
                self.assertCountEqual(
                    [json.loads(item["proposed"]["source_cells"])[2] for item in origins(group)], labels,
                )
        for reference in ("0003", "0004", "0005", "0006", "0007", "0008", "0011"):
            with self.subTest(reference=reference):
                group = groups[reference]
                self.assertEqual(group["status"], "conflicting_version")
                self.assertNotIn("retainedSource", group)
                self.assertNotIn("productEvidence", group)
                self.assertTrue(all("observation_kind" not in item["proposed"] for item in origins(group)))
        for reference, kind in [
            ("0003", "unconfirmed_label"), ("0004", "conflicting_variant"),
            ("0007", "conflicting_identifiers"), ("0008", "conflicting_identifiers"),
            ("0011", "unconfirmed_label"),
        ]:
            with self.subTest(reference=reference):
                group = groups[reference]
                self.assertEqual(group["productConflict"]["kind"], kind)
                self.assertCountEqual(
                    group["productConflict"]["labels"],
                    [json.loads(item["proposed"]["source_cells"])[2] for item in origins(group)],
                )

        candidates = [item["proposed"] for item in items
                      if item["proposed"].get("observation_kind") == "historical_shop_sale"]
        self.assertCountEqual([row["sale_line_reference"] for row in candidates], ["0001", "0002", "0009", "0010"])
        total, = coverage["shopSalesTotals"]
        self.assertEqual((total["currency"], total["rows"], Decimal(total["amount"])), ("RWF", 4, Decimal("80")))
        self.assertEqual(self.prepare(payload), prepared)

    def test_explicit_alias_applies_to_one_reviewed_source_section(self):
        english = csv_source("register.csv", PRODUCT_HEADERS, [
            product_sale("0001", "Whole chicken"),
            product_sale("0002", "Whole chicken"),
        ])
        french = csv_source("export.csv", PRODUCT_HEADERS, [product_sale("0001", "Poulet entier")])
        unreviewed = csv_source("another-export.csv", PRODUCT_HEADERS, [product_sale("0002", "Poulet entier")])
        payload = {"files": [english, french, unreviewed]}
        before = self.prepare(payload)["coverage"]["reconciliation"]
        self.assertCountEqual([group["status"] for group in before], ["conflicting_version", "conflicting_version"])
        payload["preparation"] = {"version": 1, "files": [{
            "fileName": french["fileName"],
            "sourceSha256": hashlib.sha256(base64.b64decode(french["contentBase64"])).hexdigest(),
            "sections": [{
                "key": "sales", "headerRecord": 1, "firstRecord": 2, "lastRecord": 2,
                "targetEntity": "source_observation", "expectedHeaders": PRODUCT_HEADERS,
                "aliases": [{"field": "product_label", "from": "Poulet entier", "to": "Whole chicken"}],
            }],
        }]}
        prepared = self.prepare(payload)
        groups = {group["status"]: group for group in prepared["coverage"]["reconciliation"]}
        self.assertEqual(set(groups), {"same_record", "conflicting_version"})
        match = groups["same_record"]
        self.assertEqual(match["retainedSource"]["fileName"], english["fileName"])
        self.assertEqual(match["productEvidence"]["kind"], "reviewed_alias")
        self.assertEqual(match["productEvidence"]["value"], "Whole chicken")
        self.assertCountEqual(match["productEvidence"]["labels"], ["Whole chicken", "Poulet entier"])
        self.assertEqual({source["fileName"] for source in groups["conflicting_version"]["sources"]},
                         {english["fileName"], unreviewed["fileName"]})
        self.assertEqual(self.prepare(payload, mode="inspect_only")["coverage"]["reconciliation"], [])


if __name__ == "__main__":
    unittest.main()
