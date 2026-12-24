"""Reproducible, synthetic acceptance tests. Only server-owned sources enter the worker."""
from copy import deepcopy
from dataclasses import replace
from decimal import Decimal
import json
from pathlib import Path
import subprocess
import sys
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
from import_changeset import preview
from import_changeset_contract import Approval, Revision, validate_operation
from import_changeset_evidence import normalize_item


def sale(row=1, ref="A", day="2024-04-24", product="Whole", quantity="2",
         price="3500", amount="7000", checksum="a"):
    proposed = {"shop": "Shop A", "sale_date": day, "product_label": product,
                "sold_quantity": quantity, "sale_unit_price": price, "sale_amount": amount,
                "source_unit": "kg", "currency_code": "RWF"}
    if ref:
        proposed.update(sale_line_reference=ref, sale_line_issuer="Register A")
    return {"companyId": "11", "batchId": "24", "itemId": str(row), "revision": 3,
            "source": {"file": "restricted.xlsx", "sheet": "A", "row": row, "sha256": checksum * 64},
            "fields": [{"key": k, "sourceValue": v} for k, v in proposed.items()],
            "proposed": proposed}


def target(line, **updates):
    fact = normalize_item(line)
    facts = {k: fact[k] for k in ("shop", "product", "quantity", "unitPrice", "unit", "amount", "currency")}
    facts.update(saleLineIssuer=fact["issuer"], saleLineReference=fact["reference"])
    return {"companyId": "11", "id": "41", "start": fact["start"], "endExclusive": fact["endExclusive"],
            "facts": {**facts, **updates}, "baseline": line, "source": line["source"],
            "readback": {**facts, "start": fact["start"], "endExclusive": fact["endExclusive"]}}


def journal(amount="44891", day="2024-04-24", state="posted"):
    return {"companyId": "11", "id": "57", "date": day, "state": state, "currency": "RWF",
            "amount": amount, "sha256": "a" * 64, "sheet": "A", "first": 1, "last": 3}


def payload(items, records=(), journals=()):
    return {"version": 1, "organizationId": "7", "companyId": "11", "taskId": "b" * 32,
            "items": list(items), "records": list(records), "journals": list(journals)}


class Comparison(unittest.TestCase):
    def compare(self, *args):
        data = payload(*args)
        saved = deepcopy(data)
        result = preview(data)
        self.assertEqual(preview(data), result)
        self.assertEqual(data, saved)
        self.assertEqual(set(result), {"version", "taskId", "companyId", "revision", "groups"})
        self.assertNotIn("restricted.xlsx", json.dumps(result))
        for group in result["groups"]:
            self.assertTrue(group["sources"])
            self.assertNotIn(group["kind"], {"create_order", "post", "move_stock", "assign_sku"})
            self.assertNotIn("HIST-", json.dumps(group))
        return result["groups"]

    def test_repeated_date_compares_each_control_without_assuming_double_revenue(self):
        def report(row, header):
            item = sale(row, None, day="2024-04-21")
            values = {"reported_sales_subtotal": "84280", "source_sales_line_sum": "84280",
                      "report_header_row": str(header)}
            item["proposed"].update(values)
            item["fields"].extend({"key": key, "sourceValue": value} for key, value in values.items())
            return item

        saved = payload([report(4760, 4736), report(4802, 4778)])
        question, = preview(saved)["groups"]
        self.assertEqual(question["reason"], "possible_duplicate")
        self.assertIsNone(next(c["after"] for c in question["changes"] if c["field"] == "amount"))
        self.assertEqual([(r["header"], r["row"], r["amount"]) for r in question["reports"]],
                         [(4736, 4760, "84280"), (4778, 4802, "84280")])
        self.assertEqual(preview(saved), preview(dict(saved, items=saved["items"][::-1])))

    def test_full_workbook_size_includes_last_row_and_cross_date_conflict(self):
        items = [sale(n, str(n)) for n in range(1, 11_415)]
        items.append(sale(11_415, "last", day="2024-04-25"))
        binding = dict(journal(), first=11_414, last=11_415)
        result = preview(payload(items, journals=[binding]))
        groups = result["groups"]
        self.assertEqual(len(groups), 11_417)
        self.assertEqual(groups[-3]["sources"][0]["itemId"], "11415")
        self.assertEqual([g["kind"] for g in groups[-2:]], ["held", "held"])
        self.assertLess(len(json.dumps(result, separators=(",", ":")).encode()), 32 * 1024**2)

    def test_reordering_preserves_group_identity_and_revision(self):
        rows = [sale(), sale(2, "B", product="Wings")]
        original = preview(payload(rows, journals=[journal("14000")]))
        self.assertEqual(preview(payload(rows[::-1], journals=[journal("14000")])), original)
        rows[1]["revision"] += 1
        self.assertNotEqual(preview(payload(rows, journals=[journal("14000")]))["revision"],
                            original["revision"])

    def test_baseline_matches_frozen_operation_inventory(self):
        fixture = json.loads((SCRIPTS / "tests/fixtures/import_changeset_baseline.json").read_text())
        rows = json.loads((SCRIPTS.parent / "frontend/web/lib/alpha-import-coverage.json").read_text())
        states = {op["id"]: [op["module"], op["native"].get("scope"),
                             op["savedTask"]["state"], op["served"]] for op in rows}
        self.assertEqual(len(states), 79)
        self.assertEqual(fixture["operations"], states)

    def test_compatibility_and_stale_grants(self):
        rev = Revision(1, "7", "11", "creator", "b" * 32, "d" * 64)
        approval = Approval(rev, "actor", "e" * 64, 3)
        approval.require(rev, "e" * 64, 3)
        for changed in (replace(rev, version=2), replace(rev, company="12"),
                        replace(rev, revision="a" * 64), replace(rev, organization="9")):
            with self.assertRaises(ValueError):
                approval.require(changed, "e" * 64, 3)
        for selection, grant in (("f" * 64, 3), ("e" * 64, 4)):
            with self.assertRaises(ValueError):
                approval.require(rev, selection, grant)
        for adapter, kind, fields in (("shop_sale", "delete", []), ("journal", "update", []),
                                      ("unsupported", "link", []), ("shop_sale", "add", ["sku"])):
            with self.assertRaises(ValueError):
                validate_operation(adapter, kind, fields)

    def test_no_mixed_company_or_unknown_version(self):
        for key in ("records", "items", "journals"):
            data = payload([sale()], [target(sale())], [journal()])
            data[key][0]["companyId"] = "999"
            with self.assertRaises(ValueError):
                preview(data)
        with self.assertRaises(ValueError):
            preview(dict(payload([]), version=2))

    def test_cli_with_legacy_task_and_unsupported_rows(self):
        legacy = sale()
        other = {"companyId": "11", "proposed": {"note": "Private"}}
        result = subprocess.run([sys.executable, "-B", "-I", str(SCRIPTS / "import_changeset.py")],
                                text=True, input=json.dumps(payload([legacy, other])),
                                check=True, capture_output=True)
        self.assertEqual(json.loads(result.stdout)["groups"], self.compare([legacy]))
        self.assertNotIn("Private", result.stdout)

    def test_replay_and_shifted_row_have_no_new_effect(self):
        original = sale()
        for incoming in (original, sale(7, checksum="b", quantity="2.00")):
            group, = self.compare([incoming], [target(original)])
            self.assertEqual((group["kind"], group["targetId"]), ("unchanged", "41"))
        revised = deepcopy(original)
        revised["revision"] += 1
        self.assertNotEqual(preview(payload([original]))["revision"], preview(payload([revised]))["revision"])

    def test_source_edit_local_edit_convergence_and_conflict(self):
        old = sale()
        changed = sale(2, quantity="3", amount="10500", checksum="b")
        actual = target(old, quantity="4", amount="14000")
        for incoming, record, kind, reason in (
                (changed, target(old), "update", "source_changed"),
                (old, actual, "unchanged", "local_edit"),
                (changed, actual, "conflict", "concurrent_edit"),
                (changed, target(old, quantity="3", amount="10500"), "link", "prior_match"),
                (changed, dict(actual, baseline=None), "conflict", "missing_baseline")):
            group, = self.compare([incoming], [record])
            self.assertEqual((group["kind"], group["reason"]), (kind, reason))
            if reason == "local_edit":
                self.assertIn({"field": "amount", "base": "7000", "before": "14000", "after": "14000"},
                              group["changes"])
            if reason == "concurrent_edit":
                self.assertIn({"field": "amount", "base": "7000", "before": "14000", "after": "10500"},
                              group["changes"])

    def test_legacy_record_only_advances_from_exact_confirmed_snapshot(self):
        original = sale()
        changed = sale(2, quantity="3", amount="10500", checksum="b")
        record = dict(target(original), readback=None, acceptedHistory=True)
        self.assertEqual(self.compare([changed], [record])[0]["kind"], "update")
        record["facts"]["amount"] = "7100"
        self.assertEqual(self.compare([changed], [record])[0]["reason"], "missing_baseline")

    def test_approved_override_keeps_two_distinct_baselines(self):
        original = sale()
        record = target(original, amount="8000", unitPrice="4000")
        record["readback"].update(amount="8000", unitPrice="4000")
        group, = self.compare([original], [record])
        self.assertEqual(group["kind"], "unchanged")

    def test_distinct_references_and_ambiguous_copies(self):
        lines = [sale(1, "A"), sale(2, "B")]
        self.assertEqual([x["kind"] for x in self.compare(lines)], ["add", "add"])
        mixed = self.compare([sale(1, "A"), sale(2, None)])
        self.assertEqual([g["kind"] for g in mixed], ["conflict", "conflict"])
        copies = [sale(i, None, "2024-04-21", price="42140", amount="84280") for i in (1, 2)]
        group, = self.compare(copies)
        self.assertEqual((group["reason"], len(group["sources"])), ("possible_duplicate", 2))
        prior, = self.compare([copies[1]], [target(copies[0])])
        self.assertEqual(prior["kind"], "conflict")

    def test_same_shop_period_overlaps_daily_sale(self):
        interval = sale(2, "B")
        interval["proposed"].pop("sale_date")
        interval["fields"] = [f for f in interval["fields"] if f["key"] != "sale_date"]
        interval["proposed"].update(period_start="2024-04-21", period_end="2024-04-24")
        self.assertEqual([x["reason"] for x in self.compare([sale(), interval])], ["period_overlap"] * 2)

    def test_only_csv_source_lines_can_inherit_the_viewer_sheet(self):
        line = sale()
        del line["source"]["sheet"]
        line["source"]["file"] = "register.CSV"
        posted = dict(journal("7000"), sheet="CSV", last=1)
        self.assertEqual(self.compare([line], [], [posted])[-1]["reason"], "journal_match")
        for changed in ({"file": "register.xlsx"}, {"sheet": "another"}, {"multiWorksheet": True},
                        {"rowBasis": "import_row"}, {"sheet": "CSV", "rowBasis": "import_row"}):
            other = dict(line, source={**line["source"], **changed})
            self.assertEqual(len(self.compare([other], [], [posted])), 1)

    def test_posted_day_exact_match_is_only_a_link(self):
        lines = [sale(quantity="11.856", amount="41496"),
                 sale(2, "B", product="Wings", quantity="0.97", amount="3395")]
        entry = self.compare(lines, [], [journal()])[-1]
        self.assertEqual((entry["kind"], entry["reason"], len(entry["sources"])), ("link", "journal_match", 2))
        self.assertIn({"field": "amount", "before": "44891", "after": "44891", "base": None}, entry["changes"])
        for bad in (dict(journal(), last=1), dict(journal(), currency="EUR")):
            self.assertEqual(self.compare(lines, [], [bad])[-1]["kind"], "held")
        self.assertEqual(len(self.compare(lines, [], [dict(journal(), sha256="d" * 64)])), 2)

    def test_draft_gap_and_unlabeled_rounding(self):
        lines = [sale(i, str(i), "2024-05-12", str(i), "1", amount, amount)
                 for i, amount in enumerate(("5580", "155553", "1324"), 1)]
        entry = self.compare(lines, [], [journal("5580", "2024-05-12", "draft")])[-1]
        self.assertEqual(entry["reason"], "journal_mismatch")
        value = next(x for x in entry["changes"] if x["field"] == "amount")
        self.assertEqual(Decimal(value["after"]) - Decimal(value["before"]), Decimal("156877"))
        held, = self.compare([sale(day="2024-04-28", quantity="7.515", product="", amount="26303")])
        self.assertEqual(held["kind"], "held")
        self.assertIn("rounding_policy_required", held["holds"])
        self.assertIn("unverified_product", held["holds"])


if __name__ == "__main__":
    unittest.main()
