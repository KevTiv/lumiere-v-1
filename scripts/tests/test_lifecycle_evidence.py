import copy
import unittest

from scripts.lifecycle_evidence import EXPECTED_IDS, operator_run, recorded


def owner(key):
    path = f"frontend/web/tests/e2e/{key}.spec.ts"
    evidence = {"path": path, "role": "principal-operator-transition", "claim": "operator flow"}
    return {
        "id": key,
        "operator_evidence_mode": "ui-primary",
        "dimensions": {k: {"status": "proven", "evidence": [dict(evidence)]} for k in "DAOE"},
    }


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        self.rows = [owner(key) for key in sorted(EXPECTED_IDS)]
        self.report = {
            "version": 1, "suite": "full", "status": "passed",
            "source_commit": "head", "partition": "1/1",
            "tests": [
                {"id": key, "file": f"tests/e2e/{key}.spec.ts", "project": "authenticated",
                 "passed": True, "outcome": "expected", "duration_ms": 42, "tags": []}
                for key in sorted(EXPECTED_IDS)
            ],
        }

    def run_proof(self):
        return operator_run(self.rows, [self.report], "head", 1)["modules"]

    def test_records_are_distinct_from_runtime_checks(self):
        self.assertEqual(sum(m["operator_verified"] for m in self.run_proof()), 22)
        self.report["tests"].pop()
        self.assertTrue(recorded(self.rows[-1]))
        self.assertFalse(self.run_proof()[-1]["operator_verified"])

    def test_missing_skipped_flaky_or_expected_failure_cannot_pass(self):
        for change in ({"outcome": "skipped"}, {"outcome": "flaky"}, {"passed": False},
                       {"outcome": "unexpected"}, {"passed": None}):
            with self.subTest(change=change):
                test = self.report["tests"][0]
                self.report["tests"][0] = {**test, **change}
                self.assertFalse(self.run_proof()[0]["operator_verified"])
                self.report["tests"][0] = test

    def test_a_second_missing_principal_spec_blocks_the_row(self):
        evidence = self.rows[0]["dimensions"]["O"]["evidence"]
        evidence.append({**evidence[0], "path": "frontend/web/tests/e2e/another.spec.ts"})
        self.assertFalse(self.run_proof()[0]["operator_verified"])

    def test_rejects_mixed_incomplete_or_stale_artifacts(self):
        with self.assertRaises(ValueError):
            operator_run(self.rows, [self.report], "another", 1)
        with self.assertRaises(ValueError):
            operator_run(self.rows, [self.report], "head", 6)
        for change in ({"suite": "targeted"}, {"partition": "1/2"}, {"status": "failed"}):
            with self.assertRaises(ValueError):
                operator_run(self.rows, [{**self.report, **change}], "head", 1)
        with self.assertRaises(ValueError):
            operator_run(self.rows[:-1], [self.report], "head", 1)

    def test_missing_dimensions_and_api_only_cannot_be_promoted(self):
        for status in ("partial", "absent", "not-applicable"):
            row = copy.deepcopy(self.rows[0])
            row["dimensions"]["E"]["status"] = status
            self.assertFalse(recorded(row))
        self.rows[0]["operator_evidence_mode"] = "api-driven"
        self.assertFalse(self.run_proof()[0]["operator_verified"])
