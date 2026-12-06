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
        headers = ["shop", "sale_date", "product_label", "sold_quantity", "sale_unit_price",
                   "sale_amount", "currency_code", "sale_line_issuer", "sale_line_reference"]
        first_sale = ["KIMIRONKO", "2024-04-12", "Inkoko", "2", "10", "20", "RWF", "register-1", "0001"]
        second_sale = ["KIMIRONKO", "2024-04-12", "Œufs", "3", "15", "45", "RWF", "register-1", "0002"]
        same_price = [*first_sale[:-1], "0003"]
        subtotal = ["", "", "TOTAL", "", "", "85", "RWF"]
        another_shop = ["ZINIA", "2024-04-13", "Brochette", "1", "12.50", "12.50", "RWF", "register-1", "0004"]
        data = shop_workbook(worksheet([(2, headers), (5, first_sale), (6, second_sale), (8, same_price), (10, subtotal)]),
                             worksheet([(1, headers), (3, another_shop)]))
        revised_sale = ["KIMIRONKO", "2024-04-12", "Œufs", "3", "16", "48", "RWF", "register-1", "0002"]
        ambiguous_date = ["KIMIRONKO", "04/05/2024", "Œufs", "1", "15", "15", "RWF", "register-1", "0005"]
        csv_export = io.StringIO(newline="")
        csv.writer(csv_export).writerows([headers, first_sale, revised_sale, ambiguous_date])
        csv_bytes = csv_export.getvalue().encode()
        csv_name = "Shop sales revised.csv"
        payload = {
            "files": [source_file(FILENAME, data), source_file(csv_name, csv_bytes)],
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


if __name__ == "__main__":
    unittest.main()
