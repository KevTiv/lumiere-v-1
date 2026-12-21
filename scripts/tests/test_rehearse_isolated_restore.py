import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/rehearse-isolated-restore.py"
MANIFEST_PATH = ROOT / "release-compatibility-manifest.json"

SPEC = importlib.util.spec_from_file_location("rehearse_isolated_restore", SCRIPT)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MOD
SPEC.loader.exec_module(MOD)


class RehearseIsolatedRestoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

    def make_bundle(self, **kwargs):
        return MOD.build_reference_bundle(self.manifest, **kwargs)

    def test_valid_reference_bundle_passes_against_checked_in_manifest(self):
        bundle = self.make_bundle()
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertTrue(report["passed"], report["failures"])
        self.assertEqual(report["status"], "passed")
        self.assertEqual(report["failures"], [])
        self.assertEqual(report["rto_seconds"], 270.0)

    def test_valid_bundle_with_optional_workers_enabled_passes(self):
        bundle = self.make_bundle(
            enable_ai=True,
            enable_owner_reports=True,
            enable_integrations=True,
        )
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertTrue(report["passed"], report["failures"])
        self.assertIn("owner-report-worker", report["checks"]["enabled_workers_alignment"]["details"]["observed_workers"])
        self.assertIn("expense-integration-worker", report["checks"]["enabled_workers_alignment"]["details"]["observed_workers"])

    def test_rejects_production_or_non_isolated_environment(self):
        for mutator, needle in (
            (lambda b: b.update(environment="production"), "non-production"),
            (lambda b: b.update(isolated=False), "isolated must be true"),
            (lambda b: b.update(network_isolated=False), "network_isolated must be true"),
        ):
            with self.subTest(needle=needle):
                bundle = self.make_bundle()
                mutator(bundle)
                report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
                self.assertFalse(report["passed"])
                self.assertTrue(any(needle in f for f in report["failures"]), report["failures"])

    def test_rejects_stdb_and_postgres_version_or_checksum_mismatches(self):
        bundle = self.make_bundle()
        bundle["stdb_module"]["revision"] = "f" * 40
        bundle["stdb_module"]["delete_data"] = True
        bundle["postgres_migrations"]["checksum"] = "sha256:" + "0" * 64
        bundle["postgres_migrations"]["served_catalog_version"] = 999
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertFalse(report["checks"]["stdb_module_alignment"]["passed"])
        self.assertFalse(report["checks"]["postgres_migration_alignment"]["passed"])

    def test_rejects_mutable_image_tag_or_web_gateway_revision_skew(self):
        bundle = self.make_bundle()
        bundle["services"]["web"]["image"] = "ghcr.io/kevtiv/lumiere-v-1-web:latest"
        bundle["services"]["api_gateway"]["revision"] = "9" * 40
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertFalse(report["checks"]["service_revision_alignment"]["passed"])

    def test_rejects_missing_or_unexpected_enabled_worker(self):
        bundle = self.make_bundle(enable_ai=True, enable_owner_reports=True)
        bundle["enabled_workers"] = [
            w for w in bundle["enabled_workers"] if w["name"] != "owner-report-worker"
        ]
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertTrue(any("missing enabled workers" in f for f in report["failures"]))

    def test_rejects_out_of_order_release_phases(self):
        bundle = self.make_bundle()
        bundle["release_phases"][1], bundle["release_phases"][2] = (
            bundle["release_phases"][2],
            bundle["release_phases"][1],
        )
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertFalse(report["checks"]["ordered_release_phases"]["passed"])

    def test_rejects_unexplained_balance_drift_and_record_tampering(self):
        bundle = self.make_bundle()
        bundle["balance_receipt_checks"][2]["after"] = "1658.01"
        bundle["reopened_records"][0]["after_sha256"] = "1" * 64
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertTrue(any("unexplained balance/receipt drift" in f for f in report["failures"]))
        self.assertTrue(any("content checksum changed" in f for f in report["failures"]))

    def test_rejects_missing_scheduled_task_receipt_or_duplicate_execution(self):
        bundle = self.make_bundle()
        bundle["scheduled_task_receipt"]["duplicate_executions"] = 1
        bundle["scheduled_task_receipt"]["completed_at"] = "2026-12-20T17:59:00Z"
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertFalse(report["checks"]["scheduled_task_receipt"]["passed"])

        missing = self.make_bundle()
        missing.pop("scheduled_task_receipt")
        report_missing = MOD.verify_rehearsal_bundle(missing, self.manifest)
        self.assertFalse(report_missing["passed"])

    def test_rejects_missing_rollback_proof_or_rto_violation_or_db_rollback(self):
        bundle = self.make_bundle()
        bundle["restore"]["rto_seconds"] = 1200
        bundle["rollback_evidence"]["rehearsed"] = False
        bundle["rollback_evidence"]["restored_services"].append(
            {
                "service": "spacetimedb",
                "image": "ghcr.io/kevtiv/lumiere-v-1-stdb@sha256:" + "5" * 64,
                "verified": True,
            }
        )
        report = MOD.verify_rehearsal_bundle(bundle, self.manifest)
        self.assertFalse(report["passed"])
        self.assertFalse(report["checks"]["restore_and_rto"]["passed"])
        self.assertFalse(report["checks"]["rollback_evidence"]["passed"])
        self.assertTrue(any("must not run recover-services against DB service" in f for f in report["failures"]))

    def test_cli_pass_and_fail_outputs_json_and_markdown(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            sample_path = tmp_dir / "bundle.json"
            out_json = tmp_dir / "report.json"
            out_md = tmp_dir / "report.md"

            emit = subprocess.run(
                [sys.executable, str(SCRIPT), "--manifest", str(MANIFEST_PATH), "--emit-sample-bundle", str(sample_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(emit.returncode, 0, emit.stderr)

            ok = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--manifest",
                    str(MANIFEST_PATH),
                    "--bundle",
                    str(sample_path),
                    "--output-json",
                    str(out_json),
                    "--output-md",
                    str(out_md),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            self.assertTrue(json.loads(out_json.read_text(encoding="utf-8"))["passed"])
            self.assertIn("REL-04 Isolated Restore", out_md.read_text(encoding="utf-8"))

            broken = copy.deepcopy(json.loads(sample_path.read_text(encoding="utf-8")))
            broken.pop("rollback_evidence")
            broken_path = tmp_dir / "broken.json"
            broken_path.write_text(json.dumps(broken), encoding="utf-8")
            fail = subprocess.run(
                [sys.executable, str(SCRIPT), "--manifest", str(MANIFEST_PATH), "--bundle", str(broken_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(fail.returncode, 1)
            self.assertIn("rollback_evidence", fail.stderr)


if __name__ == "__main__":
    unittest.main()
