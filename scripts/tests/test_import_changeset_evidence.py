"""Synthetic source items only. These tests never read tenant documents."""
from collections import Counter
import copy
from datetime import date, timedelta
from decimal import Decimal
import hashlib
import importlib.util
from pathlib import Path
import sys
import unittest

from test_import_changeset import journal, payload, preview, target
from test_import_task_prepare import csv_source, daily_shop_report, module as prepare
from test_shop_sales_workbook_acceptance import SHEETS, audit_sheet, shop_workbook, source_file


script = Path(__file__).parents[1] / "import_changeset_evidence.py"
spec = importlib.util.spec_from_file_location("import_changeset_evidence", script)
evidence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evidence)
normalize_item = evidence.normalize_item


def saved(**overrides):
    proposed = {
        "business_location": "Shop A", "original_product_label": "Product A",
        "quantity_kg": "2.50", "unit_price_rwf": "4000", "sales_total_rwf": "10000",
        "period_start": "2024-02-29", "period_end": "2024-02-29",
        **overrides,
    }
    return {
        "itemId": "1001", "batchId": "24", "revision": 3,
        "source": {"file": "synthetic.csv", "sha256": "a" * 64, "row": 2, "rowBasis": "source_line"},
        "fields": [{"key": key, "sourceValue": value, "sourceColumn": column}
                   for column, (key, value) in enumerate(proposed.items(), 1)],
        "proposed": proposed,
    }


def legacy_report(*, generated=False, end="2024-02-29"):
    labels = {
        "location": "Business location", "product": "Original product label",
        "quantity": "Recorded sold quantity (kg)", "unit_price": "Recorded sales unit price (RWF/kg)",
        "amount": "Recorded sales amount (RWF)", "period_start": "Report period start",
        "period_end": "Report period end",
    }
    item = saved(period_end=end)
    for index, (field, (key, label)) in enumerate(zip(item["fields"], labels.items())):
        field.update(key=f"field_{index}" if generated else key, label=label)
    values = {field["key"]: field["sourceValue"] for field in item["fields"]}
    return {**item, "companyId": "11", "proposed": values, "state": "confirmed"}


def cohort():
    """Frozen dataset sizes and date mix. All labels, amounts and dates are synthetic."""
    index = 0
    for dataset, count, daily in (("24", 133, 14), ("26", 600, 85), ("27", 600, 86), ("28", 3, 0), ("29", 32, 32)):
        filename = f"synthetic-{dataset}.csv"
        for offset in range(count):
            shop = "Shop A" if index < 699 else ("Shop C" if index < 855 else "Shop B")
            start = date(2020, 1, 1) + timedelta(days=index)
            stop = start + timedelta(days=0 if offset < daily else 6)
            item = saved(business_location=shop, period_start=start.isoformat(), period_end=stop.isoformat())
            item.update(batchId=dataset, itemId=str(index + 1))
            item["source"].update(file=filename, sha256=hashlib.sha256(filename.encode()).hexdigest(), row=offset + 2)
            yield item
            index += 1


def prepare_reports(*files):
    result = prepare.prepare({"mode": "prepare_import", "files": list(files)})
    return [fact for batch in result["datasets"] for item in batch["items"] if (fact := normalize_item(item))]


class SavedEvidenceTests(unittest.TestCase):
    def test_synthetic_pilot_partitions_the_same_1368_sources_on_replay(self):
        facts = [normalize_item(item) for item in cohort()]
        self.assertEqual(facts, [normalize_item(item) for item in cohort()])
        self.assertEqual(len({(f["source"]["file"], f["source"]["row"]) for f in facts}), 1368)
        self.assertEqual(Counter(f["precision"] for f in facts), {"day": 217, "period": 1151})
        self.assertEqual(Counter(f["shop"] for f in facts), {"Shop A": 699, "Shop B": 513, "Shop C": 156})
        self.assertEqual(Counter(f["batchId"] for f in facts), {"24": 133, "26": 600, "27": 600, "28": 3, "29": 32})
        self.assertTrue(all(f["kind"] == "sale" and not f["holds"] for f in facts))

    def test_saved_revision_keeps_raw_cells_and_exclusive_end(self):
        item = saved(period_end="2024-03-02", sale_line_issuer="Register A", sale_line_reference="0004")
        item["businessDate"] = {"precision": "interval", "from": "2024-02-29", "toExclusive": "2024-03-03"}
        item["proposed"]["original_product_label"] = "Reviewed A"
        snapshot = copy.deepcopy(item)
        fact = normalize_item(item)
        self.assertEqual(snapshot, item)
        self.assertEqual((fact["start"], fact["endExclusive"], fact["precision"]), ("2024-02-29", "2024-03-03", "period"))
        self.assertEqual((fact["itemId"], fact["batchId"], fact["revision"]), ("1001", "24", 3))
        self.assertEqual((fact["unit"], fact["currency"], fact["product"]), ("kg", "RWF", "Reviewed A"))
        self.assertEqual((fact["issuer"], fact["reference"]), ("Register A", "0004"))
        self.assertEqual(fact["fieldSources"]["original_product_label"], {"sourceColumn": 2, "sourceValue": "Product A"})
        self.assertEqual(fact["fieldSources"]["quantity_kg"]["sourceValue"], "2.50")
        self.assertEqual(fact["holds"], [])

    def test_only_confirmed_legacy_labels_map_generated_keys(self):
        labels = ["Business location", "Original product label", "Quantity (kg)",
                  "Unit price (RWF)", "Recorded sales total (RWF)", "Period start", "Period end"]
        item = saved()
        item["proposed"] = {}
        for index, (field, label) in enumerate(zip(item["fields"], labels)):
            field.update(key=f"field_{index}", label=label)
            item["proposed"][field["key"]] = field["sourceValue"]
        self.assertIsNone(normalize_item(item))
        item["state"] = "confirmed"
        fact = normalize_item(item)
        self.assertEqual((fact["shop"], fact["unit"], fact["currency"]), ("Shop A", "kg", "RWF"))
        self.assertEqual(fact["holds"], [])
        self.assertEqual(set(fact["fieldSources"]), set(item["proposed"]))
        item["fields"][0]["label"] = "Original product label"
        item["proposed"]["sold_quantity"] = "2.5"
        self.assertIn("unverified_layout", normalize_item(item)["holds"])

    def test_confirmed_legacy_shop_reports_keep_reviewed_dates_units_and_lineage(self):
        for generated, end, stop, precision in [
            (False, "2024-02-29", "2024-03-01", "day"),
            (True, "2024-03-02", "2024-03-03", "period"),
        ]:
            with self.subTest(generated=generated):
                item = legacy_report(generated=generated, end=end)
                values = item["proposed"]
                item["state"] = "needs_review"
                if generated:
                    self.assertIsNone(normalize_item(item))
                else:
                    self.assertEqual(normalize_item(item)["holds"], ["missing_currency", "missing_unit"])
                item["state"] = "confirmed"
                fact = normalize_item(item)
                self.assertEqual((fact["start"], fact["endExclusive"], fact["precision"]),
                                 ("2024-02-29", stop, precision))
                self.assertEqual((fact["unit"], fact["currency"]), ("kg", "RWF"))
                self.assertEqual(set(fact["fieldSources"]), set(values))
                self.assertEqual(fact["holds"], [])
                values.update(source_unit="piece", currency_code="USD")
                self.assertEqual(normalize_item(item)["holds"], ["conflicting_currency", "conflicting_unit"])

    def test_legacy_daily_report_needs_a_matching_journal_and_periods_stay_separate(self):
        day = legacy_report()
        day["source"]["sheet"] = "A"
        entry = journal(amount="10000", day="2024-02-29")
        sale, link = preview(payload([day], journals=[entry]))["groups"]
        self.assertEqual((sale["kind"], link["kind"], link["reason"]), ("add", "link", "journal_match"))
        period = legacy_report(generated=True, end="2024-03-02")
        period["itemId"] = "1002"
        period["source"].update(row=3, sheet="A")
        daily, aggregate, *blocked = preview(payload([day, period], journals=[entry]))["groups"]
        self.assertEqual([g["reason"] for g in (daily, aggregate)], ["period_overlap"] * 2)
        self.assertEqual([g["kind"] for g in blocked], ["held", "held"])
        duplicate = copy.deepcopy(day)
        duplicate["itemId"] = "1003"
        duplicate["source"]["row"] = 3
        sale, blocked = preview(payload([day, duplicate], journals=[entry]))["groups"]
        self.assertEqual((sale["reason"], blocked["kind"]), ("possible_duplicate", "held"))

    def test_legacy_baseline_uses_the_confirmed_decision_without_changing_the_input(self):
        original = legacy_report(generated=True)
        changed = copy.deepcopy(original)
        changed["proposed"].update(field_2="3", field_4="12000")
        changed["revision"] += 1
        record = dict(target(original), readback=None, acceptedHistory=True)
        del record["baseline"]["state"]
        request = payload([changed], records=[record])
        before = copy.deepcopy(request)
        change, = preview(request)["groups"]
        self.assertEqual(request, before)
        self.assertEqual((change["kind"], change["reason"]), ("update", "source_changed"))
        record["acceptedHistory"] = False
        self.assertEqual(preview(request)["groups"][0]["reason"], "missing_baseline")
        record["acceptedHistory"] = True
        record["baseline"]["state"] = "needs_review"
        self.assertEqual(preview(request)["groups"][0]["reason"], "missing_baseline")

    def test_invalid_or_disagreeing_date_never_becomes_a_sale_day(self):
        for item, reason in [
            (saved(period_end="2024-02-28"), "invalid_date"),
            (saved(period_end="9999-12-31"), "invalid_date"),
            (saved(period_start="03/04/2024"), "invalid_date"),
            (saved(sale_date="2024-03-01"), "conflicting_date"),
            ({**saved(), "businessDate": {"precision": "invalid"}}, "invalid_date"),
            ({**saved(), "businessDate": {"precision": "day", "from": "2024-02-29", "toExclusive": "2024-03-02"}},
             "invalid_date"),
        ]:
            with self.subTest(reason=reason):
                fact = normalize_item(item)
                self.assertIn(reason, fact["holds"])
                self.assertIsNone(fact["start"])
                self.assertIsNone(fact["endExclusive"])

    def test_canonical_calendar_precision_and_unrelated_activities(self):
        item = saved(observation_kind="historical_shop_sale", period_start=None, period_end=None)
        for precision, stop in (("month", "2024-02-01"), ("year", "2025-01-01")):
            item["businessDate"] = {"precision": precision, "from": "2024-01-01", "toExclusive": stop}
            fact = normalize_item(item)
            self.assertEqual((fact["precision"], fact["endExclusive"]), ("period", stop))
        for proposed in [
            {"source_cells": '["Description","Total"]'},
            {"observation_kind": "historical_customer_sales_summary", "sales_total": "400", "quantity": "10"},
            {"reported_method": "MoMo", "amount": "400"},
            {"opening_quantity": "1", "sold_quantity": None, "sale_amount": None},
        ]:
            self.assertIsNone(normalize_item({"proposed": proposed}))

    def test_conflicts_and_unresolved_values_name_the_field(self):
        cases = [
            ({"shop": "Shop B"}, "conflicting_shop"), ({"source_unit": "piece"}, "conflicting_unit"),
            ({"currency_code": "USD"}, "conflicting_currency"), ({"sold_quantity": "2.51"}, "conflicting_quantity"),
            ({"sales_total_rwf": "1e4"}, "invalid_amount"), ({"quantity_kg": "1.0000001"}, "invalid_quantity"),
            ({"unit_price_rwf": "3,500"}, "invalid_unit_price"), ({"unit_price_rwf": "=A2*3"}, "formula_unit_price"),
            ({"sale_line_reference": "0003"}, "incomplete_reference"), ({"original_product_label": ""}, "unverified_product"),
        ]
        for proposal, reason in cases:
            with self.subTest(reason=reason):
                self.assertIn(reason, normalize_item(saved(**proposal))["holds"])
        item = saved()
        item["proposed"]["quantity_kg"] = None
        self.assertIn("invalid_quantity", normalize_item(item)["holds"])

    def test_rounding_is_a_candidate_and_cannot_clear_a_hold(self):
        item = saved(quantity_kg="7.515", unit_price_rwf="3500", sales_total_rwf="26303")
        fact = normalize_item(item)
        self.assertEqual(Decimal(fact["computedAmount"]), Decimal("26302.50"))
        self.assertEqual(Decimal(fact["difference"]), Decimal("0.50"))
        self.assertEqual(fact["amount"], "26303")
        self.assertEqual(fact["holds"], ["rounding_policy_required"])
        self.assertIn("amount_mismatch", normalize_item(saved(sales_total_rwf="10001"))["holds"])

    def test_a_proposal_cannot_create_or_replace_an_event_identity(self):
        source = saved(sale_line_issuer="Register A", sale_line_reference="0004")
        for item, change in [
            (saved(), {"sale_line_issuer": "Register A", "sale_line_reference": "0004"}),
            (source, {"sale_line_reference": "0005"}),
            (source, {"sale_line_issuer": "Register B"}),
            (source, {"sale_line_reference": None, "sale_line_issuer": None}),
        ]:
            with self.subTest(change=change):
                proposed = {**item["proposed"], **change}
                fact = normalize_item({**item, "proposed": proposed})
                self.assertEqual((fact["issuer"], fact["reference"]), (None, None))
                self.assertIn("unverified_reference", fact["holds"])


class WorkbookEvidenceTests(unittest.TestCase):
    def test_daily_and_period_subtotals_remain_controls(self):
        rows = daily_shop_report("AUDIT KIMIRONKO 12/4/2024-15/4/2024 Frw")
        line, subtotal = prepare_reports(csv_source("test.csv", rows))
        self.assertEqual((line["shop"], line["currency"], line["precision"]), ("KIMIRONKO", "RWF", "period"))
        self.assertEqual((line["start"], line["endExclusive"]), ("2024-04-12", "2024-04-16"))
        self.assertIn("missing_unit", line["holds"])
        self.assertEqual((subtotal["kind"], subtotal["amount"], subtotal["difference"]), ("control", "32500.01", "0.01"))
        self.assertIn("subtotal_mismatch", subtotal["holds"])
        self.assertEqual(subtotal["reportRow"], line["reportRow"])
        self.assertEqual(subtotal["endExclusive"], line["endExclusive"])

    def test_unknown_shop_changed_headers_and_product_carry_require_review(self):
        rows = daily_shop_report("AUDIT 12/4/2024 Frw", subtotal="65000")
        rows.insert(3, rows[2].copy())
        rows[3][1] = ""
        first, second, _ = prepare_reports(csv_source("KIMIRONKO.csv", rows))
        self.assertIn("unverified_heading", first["holds"])
        self.assertIsNone(first["shop"])
        self.assertIsNone(second["product"])
        self.assertIn("unverified_product", second["holds"])
        rows[2][1] = ""
        first, *_ = prepare_reports(csv_source("KIMIRONKO.csv", rows))
        self.assertIn("unverified_product", first["holds"])
        rows[1][10] = "Unreviewed price heading"
        first, *_ = prepare_reports(csv_source("KIMIRONKO.csv", rows))
        self.assertIn("unverified_layout", first["holds"])

    def test_shared_boundary_copy_and_different_supplementary_evidence(self):
        def report(name, dates, tail=()):
            rows = daily_shop_report(f"AUDIT KIMIRONKO {dates} RWF", subtotal="32500")
            return csv_source(name, [*rows, *tail])

        first = report("one.csv", "1/4/2024-7/4/2024")
        for other, reason in [
            (report("two.csv", "7/4/2024"), "overlapping_reports"),
            (report("two.csv", "1/4/2024-7/4/2024"), "duplicate_report"),
            (report("two.csv", "1/4/2024-7/4/2024", [["MoMo", "50"]]), "conflicting_report"),
        ]:
            with self.subTest(reason=reason):
                facts = prepare_reports(first, other)
                self.assertEqual(len(facts), 4)
                self.assertTrue(all(reason in fact["holds"] for fact in facts))
        facts = prepare_reports(first, report("two.csv", "8/4/2024"))
        self.assertTrue(all("overlapping_reports" not in fact["holds"] for fact in facts))

    @unittest.skipUnless(sys.platform == "linux", "Linux workbook worker")
    def test_sparse_worksheet_lineage_and_control_replay(self):
        sheets = [audit_sheet(shop, day, ("Sold quantity", "Prix unitaire", "Montant"),
                              [("A", "1.25", "8000", "10000"), ("B", "3", "1000", "3000")], "13000")
                  for shop, day in (("KIMIRONKO", 12), ("ZINIA", 13))]
        data = shop_workbook(*sheets)
        digest = hashlib.sha256(data).hexdigest()
        result = prepare.prepare({
            "mode": "prepare_import", "files": [source_file("test.xlsx", data)],
            "preparation": {"version": 1, "files": [{
                "fileName": "test.xlsx", "sourceSha256": digest, "worksheetNames": list(SHEETS),
            }]},
        })
        facts = [fact for batch in result["datasets"] for item in batch["items"] if (fact := normalize_item(item))]
        self.assertEqual(len(facts), 6)
        for sheet in SHEETS:
            line, _, control = [fact for fact in facts if fact["source"]["sheet"] == sheet]
            self.assertEqual((line["reportRow"], line["headerRow"], line["source"]["row"]), (2, 6, 11))
            self.assertEqual(line["fieldSources"]["sale_amount"]["sourceColumn"], 12)
            self.assertEqual((control["reportRow"], control["source"]["row"]), (2, 16))
            self.assertEqual((control["source"]["sha256"], control["holds"]), (digest, []))


if __name__ == "__main__":
    unittest.main()
