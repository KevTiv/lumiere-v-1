from copy import deepcopy
import json
from pathlib import Path
import unittest

from scripts.formalities_migration_preview import preview


class PreviewTests(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).parent / "fixtures" / "formalities" / "baseline.json"
        self.export = json.loads(path.read_text())

    def test_duplicates_require_review_and_company_boundaries_are_preserved(self):
        original = deepcopy(self.export)
        first = preview(self.export, 41)
        rows = first["decisions"]
        self.assertIn("duplicate_period", rows[0]["reasons"])
        self.assertIn("historical_outcome_requires_evidence", rows[1]["reasons"])
        self.assertEqual(rows[2]["disposition"], "candidate")
        self.assertIn("unknown_company", rows[3]["reasons"])
        self.assertEqual(self.export, original)
        self.export["tax_deadline"].reverse()
        self.assertEqual(first, preview(self.export, 41))

    def test_existing_links_and_deletions_are_excluded(self):
        self.export["tax_deadline"][0]["deleted_at"] = "2028-02-10T00:00:00Z"
        self.export["tax_deadline"][2]["tax_obligation_id"] = 122
        rows = preview(self.export, 41)["decisions"]
        self.assertEqual(rows[0]["disposition"], "skip_deleted")
        self.assertEqual(rows[1]["reasons"], ["historical_outcome_requires_evidence"])
        self.assertEqual(rows[2]["disposition"], "skip_linked")
        self.assertEqual(rows[2]["deadline_id"], 103)
        self.assertEqual(rows[2]["existing_obligation_id"], 122)
        self.assertEqual(rows[2]["due_date"], self.export["tax_deadline"][2]["due_date"])

    def test_invalid_period_or_missing_scope_never_qualifies(self):
        row = self.export["tax_deadline"][2]
        row["fiscal_period_end"] = "2027-01-31"
        self.assertIn("invalid_period", preview(self.export, 41)["decisions"][2]["reasons"])
        row["company_id"] = 999
        self.assertIn("unknown_company", preview(self.export, 41)["decisions"][2]["reasons"])
        row["due_date"] = "2028-01-10"
        with self.assertRaises(ValueError):
            preview(self.export, 41)

    def test_invalid_export_is_rejected(self):
        with self.assertRaises(ValueError):
            preview(self.export, 42)
        self.export["company"][0]["organization_id"] = 42
        with self.assertRaises(ValueError):
            preview(self.export, 41)
        self.export["company"][0]["organization_id"] = 41
        self.export["tax_deadline"].append(self.export["tax_deadline"][0])
        with self.assertRaises(ValueError):
            preview(self.export, 41)
