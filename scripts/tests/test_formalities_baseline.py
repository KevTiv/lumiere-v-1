from datetime import date, timedelta
import json
import re
from pathlib import Path
import unittest

from scripts.formalities_baseline import summarize

FIXTURES = Path(__file__).parent / "fixtures" / "formalities"


class FixtureProvider:
    """Offline delivery simulator with a lost reply after acceptance."""

    def __init__(self):
        self.receipts = {}

    def send(self, key, digest, *, lose_reply=False):
        if not key or not digest:
            raise ValueError("missing attempt identity")
        if key in self.receipts and self.receipts[key]["digest"] != digest:
            raise ValueError("attempt changed")
        receipt = self.receipts.setdefault(key, {"ref": f"fixture-{key}", "digest": digest})
        if lose_reply:
            raise TimeoutError
        return receipt


class BaselineTests(unittest.TestCase):
    def setUp(self):
        self.export = json.loads((FIXTURES / "baseline.json").read_text())

    def test_inventory(self):
        report = summarize(self.export)
        expected = json.loads((FIXTURES / "expected.json").read_text())
        for key in ("unassigned_deadlines", "periods_needing_duplicate_review"):
            self.assertEqual(report[key], expected[key])
        self.assertEqual(report["tables"]["document_publication"]["states"], {"withdrawn": 1})
        self.assertNotIn("preparer", json.dumps(report))
        self.export["tax_deadline"].reverse()
        self.assertEqual(report, summarize(self.export))
        self.export["tax_deadline"][0]["status"] = "Completed"
        self.assertNotEqual(report, summarize(self.export))

    def test_authority_and_agreement_fixtures_match_reviewed_facts(self):
        expected = json.loads((FIXTURES / "expected.json").read_text())
        self.assertIn('href="return.html"', (FIXTURES / "authority.html").read_text())
        form = (FIXTURES / "return.html").read_text()
        self.assertIn(f"edition {expected['edition']}", form)
        self.assertEqual(re.findall(r'name="([a-z]+)"', form), expected["fields"])
        agreement = (FIXTURES / "agreement.txt").read_text()
        amendment = (FIXTURES / "amendment.txt").read_text()
        self.assertIn("December 31, 2028", agreement)
        for label, days in [("original", 60), ("revised", 90)]:
            self.assertIn(f"{days} calendar days", agreement if label == "original" else amendment)
            self.assertEqual(
                (date(2028, 12, 31) - timedelta(days=days)).isoformat(),
                expected[f"{label}_notice_due"],
            )

    def test_incomplete_or_foreign_exports_fail_closed(self):
        self.export["role"][0]["organization_id"] = 42
        with self.assertRaises(ValueError):
            summarize(self.export)
        del self.export["role"]
        with self.assertRaises(KeyError):
            summarize(self.export)

    def test_recover_lost_delivery(self):
        provider = FixtureProvider()
        with self.assertRaises(TimeoutError):
            provider.send("A", "v1", lose_reply=True)
        self.assertEqual(provider.receipts["A"], provider.send("A", "v1"))
        with self.assertRaises(ValueError):
            provider.send("A", "v2")
        self.assertEqual(len(provider.receipts), 1)
