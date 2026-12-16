"""Nested implementation paths must retain their canonical owner."""

import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "generate-operation-census.py"
spec = importlib.util.spec_from_file_location("operation_census", SCRIPT)
census = importlib.util.module_from_spec(spec)
spec.loader.exec_module(census)


class OperationOwners(unittest.TestCase):
    def test_nested_rust_submodules_keep_their_source_domain(self):
        for source, expected in (
            ("workflow/definitions/builder.rs", "COV-21"),
            ("inventory/cycle_count/rotation.rs", "COV-06"),
            ("inventory/catalog/field_v2/recalculate.rs", "COV-06"),
        ):
            for prefix in ("", "spacetimedb/src/"):
                with self.subTest(source=source, prefix=prefix):
                    evidence = f"{prefix}{source}: scope checks"
                    contract = {"client_facing": True, "evidence": evidence}
                    self.assertEqual(census.source_path(evidence), source)
                    self.assertEqual(census.owner_for("example", contract)[0], expected)

    def test_inner_directory_cannot_grant_unknown_domain_an_owner(self):
        contract = {"client_facing": True, "evidence": "unknown/workflow/example.rs"}
        self.assertEqual(census.owner_for("example", contract)[0], "REVIEW")


if __name__ == "__main__":
    unittest.main()
