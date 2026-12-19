#!/usr/bin/env python3
from __future__ import annotations

import copy
import importlib.util
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "cov27_validator", ROOT / "scripts/validate-cov27-launch-manifest.py"
)
assert SPEC and SPEC.loader
validator = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(validator)


class Cov27LaunchManifestTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.manifest = validator.json.loads(validator.MANIFEST_PATH.read_text())
        cls.lifecycle = validator.json.loads(validator.LIFECYCLE_PATH.read_text())
        cls.operations = validator.json.loads(validator.OPERATIONS_PATH.read_text())
        cls.catalog = validator.CATALOG_PATH.read_text()

    def validate(self, manifest=None, lifecycle=None, operations=None):
        return validator.validate(
            manifest or copy.deepcopy(self.manifest),
            lifecycle or copy.deepcopy(self.lifecycle),
            operations or copy.deepcopy(self.operations),
            self.catalog,
        )

    def test_current_blocked_manifest_is_consistent(self) -> None:
        self.assertEqual(self.validate(), [])

    def test_pilot_catalog_is_explicit_and_never_grants_full_launch(self) -> None:
        manifest = copy.deepcopy(self.manifest)
        pilots = [row for row in manifest["modules"] if row["launch_gate"] == "finance-alpha-only"]
        self.assertEqual({row["surface_ids"][0] for row in pilots},
                         {"accounting", "sales", "crm", "purchasing", "expenses", "subscriptions", "reports"})
        manifest["status"] = "launch-ready"
        self.assertTrue(any("launch-ready" in err for err in self.validate(manifest=manifest)))

    def test_pilot_requires_the_catalog_helper_and_actual_evidence(self) -> None:
        lifecycle = copy.deepcopy(self.lifecycle)
        lifecycle["rows"][0]["dimensions"]["E"]["status"] = "partial"
        self.assertTrue(any("finance-alpha-only" in err for err in self.validate(lifecycle=lifecycle)))
        manifest = copy.deepcopy(self.manifest)
        next(row for row in manifest["modules"] if row["id"] == "COV-06")["launch_gate"] = "finance-alpha-only"
        self.assertTrue(any("finance-alpha-only" in err for err in self.validate(manifest=manifest)))

    def test_catalog_reader_rejects_ambiguous_or_missing_exposures(self) -> None:
        entry = validator.catalog_entry
        self.assertIsNone(entry("sales", 'pendingU5("sales", "x")\nalphaFinanceSurface("sales", "y")'))
        self.assertIsNone(entry("x", '{ id: "x", }, { id: "y", firstOrgExposure: "enabled" },'))
        self.assertEqual(entry("crm", self.catalog), ("alphaFinanceSurface", "enabled"))
        self.assertEqual(entry("hr", self.catalog), ("pendingU5", "review"))
        self.assertEqual(entry("settings", self.catalog), ("explicit", "review"))

    def test_review_pending_requires_evidence_and_unexposed_catalog(self) -> None:
        lifecycle = copy.deepcopy(self.lifecycle)
        inventory = next(row for row in lifecycle["rows"] if row["id"] == "COV-06")
        inventory["dimensions"]["O"]["status"] = "partial"
        self.assertTrue(any("review-pending" in err for err in self.validate(lifecycle=lifecycle)))
        manifest = copy.deepcopy(self.manifest)
        manifest["modules"][0]["launch_gate"] = "review-pending"
        self.assertTrue(any("review-pending" in err for err in self.validate(manifest=manifest)))

    def test_missing_target_module_fails_closed(self) -> None:
        manifest = copy.deepcopy(self.manifest)
        manifest["modules"].pop()
        self.assertTrue(any("exactly match" in item for item in self.validate(manifest=manifest)))

    def test_non_u5_module_cannot_be_admitted_or_runtime_pending(self) -> None:
        for gate in ("admitted", "runtime-pending"):
            manifest = copy.deepcopy(self.manifest)
            manifest["modules"][0]["launch_gate"] = gate
            failures = self.validate(manifest=manifest)
            self.assertTrue(any("U5" in item for item in failures), failures)

    def test_unclassified_enabled_operation_fails_closed(self) -> None:
        operations = copy.deepcopy(self.operations)
        row = next(
            item
            for item in operations["operations"]
            if item["client_facing"] and item["coverage_status"] == "reachable-ui"
        )
        row["owner"] = "REVIEW"
        operations["summary"]["unowned_client_facing"] = 1
        failures = self.validate(operations=operations)
        self.assertTrue(any("unclassified client-facing" in item for item in failures), failures)

    def test_visible_stub_must_remain_explicitly_blocked(self) -> None:
        with TemporaryDirectory() as root:
            routes = Path(root) / "frontend/web/app/(modules)"
            for module in self.manifest["modules"]:
                for surface in module["surface_ids"]:
                    (routes / surface).mkdir(parents=True, exist_ok=True)
                    (routes / surface / "page.tsx").touch()
            (routes / "hr/hr-client.tsx").write_text('label: "STP unavailable"')
            failures = validator.validate(
                self.manifest, self.lifecycle, self.operations, self.catalog, repo_root=Path(root)
            )
        self.assertTrue(any("COV-09: unclassified visible stub" in item for item in failures), failures)


if __name__ == "__main__":
    unittest.main()
