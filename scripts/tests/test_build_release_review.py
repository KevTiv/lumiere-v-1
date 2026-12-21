import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
QA02_SCRIPT = ROOT / "scripts/build-release-review.py"
QA01_SCRIPT = ROOT / "scripts/verify-module-acceptance.py"
FIN05_SCRIPT = ROOT / "scripts/rehearse-finance-pilot.py"
COV_MANIFEST_PATH = ROOT / "docs/evidence/cov27-workforce-launch-manifest.json"
REL_MANIFEST_PATH = ROOT / "release-compatibility-manifest.json"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


QA02 = _load("build_release_review", QA02_SCRIPT)
QA01 = _load("verify_module_acceptance_for_qa02", QA01_SCRIPT)
FIN05 = _load("rehearse_finance_pilot_for_qa02", FIN05_SCRIPT)

SHA = "a" * 40
PREV_SHA = "b" * 40


class BuildReleaseReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cov_manifest = json.loads(COV_MANIFEST_PATH.read_text(encoding="utf-8"))
        cls.rel_manifest = json.loads(REL_MANIFEST_PATH.read_text(encoding="utf-8"))
        cls.fin05_pass = FIN05.run_synthetic_rehearsal(candidate_revision=SHA)

    def make_finance_pilot_input(self):
        requested = {
            gid: ("pilot" if gid in QA01.PILOT_GROUP_IDS else "hold")
            for gid in QA01.IN_SCOPE_GROUP_IDS
        }
        return {
            "candidate_revision": SHA,
            "scope_name": "Finance Pilot Release Candidate",
            "accountable_owner": {
                "name": "Release Engineering Lead",
                "role": "Release Owner",
                "contact": "release-owner@lumiere.test",
            },
            "enabled_capabilities": [],
            "capability_checks": {},
            "requested_decisions": requested,
            "module_acceptance_evidence": {
                "candidate_revision": SHA,
                "records": [
                    QA01.make_u5_evidence_record(gid, tested_revision=SHA)
                    for gid in QA01.PILOT_GROUP_IDS
                ],
            },
            "finance_pilot_rehearsal": self.fin05_pass,
            "production_smoke": {
                "revision": SHA,
                "executed_at": "2026-12-20T19:00:00Z",
                "checks": [
                    {"name": "api_ready", "target": "https://api.lumiere.test/health/ready", "http_status": 200, "passed": True},
                    {"name": "web_ready", "target": "https://app.lumiere.test/api/health", "http_status": 200, "passed": True},
                ],
            },
            "rollback_procedure": {
                "previous_compatible_revision": PREV_SHA,
                "non_destructive_guaranteed": True,
                "rel04_rehearsal_passed": True,
                "rel04_candidate_revision": SHA,
                "rto_seconds": 270,
                "command": "bash scripts/railway-stack-release.sh recover-services ...",
            },
        }

    def test_finance_pilot_approved_with_airtel_and_mpesa_disabled_and_unverified(self):
        inp = self.make_finance_pilot_input()
        # Airtel Money and M-Pesa are disabled and have zero evidence; must NOT block Finance Pilot!
        record = QA02.build_release_review(
            inp,
            cov_manifest=self.cov_manifest,
            release_manifest=self.rel_manifest,
        )
        self.assertTrue(record["approved"], record["blocking_reasons"])
        self.assertEqual(record["status"], "approved")
        self.assertEqual(record["decision_counts"], {"pilot": 7, "expand": 0, "hold": 14})
        self.assertEqual(
            record["capability_dependency_checks"]["airtel_money"]["status"],
            "disabled-not-required",
        )
        self.assertEqual(
            record["capability_dependency_checks"]["mpesa"]["status"],
            "disabled-not-required",
        )
        self.assertFalse(record["aggregate_score_promotion_allowed"])
        # Open exclusions visibly recorded
        exclusion_areas = {e["area"] for e in record["open_exclusions"]}
        self.assertTrue({"IoT", "Regulatory Compliance", "RRA / VSDC", "Statutory Filings"}.issubset(exclusion_areas))

    def test_enabling_mpesa_requires_provider_and_field_checks_without_blocking_airtel(self):
        inp = self.make_finance_pilot_input()
        inp["enabled_capabilities"] = ["mpesa"]
        # Missing mpesa checks -> blocks COV-08 and overall review
        blocked = QA02.build_release_review(inp, cov_manifest=self.cov_manifest)
        self.assertFalse(blocked["approved"])
        cov08 = next(g for g in blocked["per_group_decisions"] if g["module_id"] == "COV-08")
        self.assertEqual(cov08["effective_decision"], "hold")
        self.assertEqual(blocked["capability_dependency_checks"]["mpesa"]["status"], "failed")
        self.assertEqual(blocked["capability_dependency_checks"]["airtel_money"]["status"], "disabled-not-required")

        # Supplying passing mpesa checks approves it while Airtel remains disabled
        inp["capability_checks"] = {
            "mpesa": {
                "provider_credentials_verified": True,
                "field_or_sandbox_check_passed": True,
                "callback_idempotency_verified": True,
            }
        }
        approved = QA02.build_release_review(inp, cov_manifest=self.cov_manifest)
        self.assertTrue(approved["approved"], approved["blocking_reasons"])
        self.assertEqual(approved["capability_dependency_checks"]["mpesa"]["status"], "passed")
        self.assertEqual(approved["capability_dependency_checks"]["airtel_money"]["status"], "disabled-not-required")

    def test_explicitly_rejects_aggregate_score_promotion(self):
        # 20 of 21 groups pass U5 (95.2%!), but COV-09 has NOT passed U5 -> cannot promote COV-09!
        inp = self.make_finance_pilot_input()
        passed_20 = [gid for gid in QA01.IN_SCOPE_GROUP_IDS if gid != "COV-09"]
        inp["module_acceptance_evidence"]["records"] = [
            QA01.make_u5_evidence_record(gid, tested_revision=SHA) for gid in passed_20
        ]
        inp["requested_decisions"] = {gid: "expand" for gid in QA01.IN_SCOPE_GROUP_IDS}
        record = QA02.build_release_review(inp, cov_manifest=self.cov_manifest)
        self.assertFalse(record["approved"])
        cov09 = next(g for g in record["per_group_decisions"] if g["module_id"] == "COV-09")
        self.assertEqual(cov09["effective_decision"], "hold")
        self.assertTrue(any("aggregate-score promotion is forbidden" in b for b in record["blocking_reasons"]))

        # Also rejects explicit aggregate-score policy flags
        inp_flag = self.make_finance_pilot_input()
        inp_flag["promote_by_aggregate_score"] = True
        inp_flag["aggregate_score_threshold"] = 0.90
        flagged = QA02.build_release_review(inp_flag, cov_manifest=self.cov_manifest)
        self.assertFalse(flagged["approved"])
        self.assertTrue(any("aggregate-score promotion is forbidden" in b for b in flagged["blocking_reasons"]))
        self.assertTrue(any("aggregate_score_threshold is forbidden" in b for b in flagged["blocking_reasons"]))

    def test_rejects_out_of_scope_capabilities_and_cov16_requests(self):
        for forbidden in ("regulatory_compliance", "rra_vsdc", "statutory_filings", "iot"):
            with self.subTest(capability=forbidden):
                inp = self.make_finance_pilot_input()
                inp["enabled_capabilities"] = [forbidden]
                record = QA02.build_release_review(inp, cov_manifest=self.cov_manifest)
                self.assertFalse(record["approved"])
                self.assertTrue(any("OUT OF SCOPE" in b for b in record["blocking_reasons"]))

        inp_cov16 = self.make_finance_pilot_input()
        inp_cov16["requested_decisions"]["COV-16"] = "pilot"
        record_cov16 = QA02.build_release_review(inp_cov16, cov_manifest=self.cov_manifest)
        self.assertFalse(record_cov16["approved"])
        self.assertTrue(any("COV-16" in b for b in record_cov16["blocking_reasons"]))

    def test_requires_owner_smoke_rollback_and_fin05_for_pilot_promotion(self):
        for label, mutator in (
            ("missing_owner", lambda i: i.pop("accountable_owner")),
            ("failed_smoke", lambda i: i["production_smoke"]["checks"][0].update(passed=False)),
            ("missing_rollback", lambda i: i["rollback_procedure"].update(rel04_rehearsal_passed=False)),
            ("failed_fin05", lambda i: i.update(finance_pilot_rehearsal={"passed": False})),
        ):
            with self.subTest(case=label):
                inp = self.make_finance_pilot_input()
                mutator(inp)
                record = QA02.build_release_review(inp, cov_manifest=self.cov_manifest)
                self.assertFalse(record["approved"])

    def test_cli_generates_json_and_markdown_decision_records(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            inp_path = tmp_dir / "review-input.json"
            out_json = tmp_dir / "review.json"
            out_md = tmp_dir / "review.md"
            inp_path.write_text(json.dumps(self.make_finance_pilot_input()), encoding="utf-8")

            ok = subprocess.run(
                [
                    sys.executable,
                    str(QA02_SCRIPT),
                    "--input",
                    str(inp_path),
                    "--cov-manifest",
                    str(COV_MANIFEST_PATH),
                    "--release-manifest",
                    str(REL_MANIFEST_PATH),
                    "--output-json",
                    str(out_json),
                    "--output-md",
                    str(out_md),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            payload = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertTrue(payload["approved"])
            md = out_md.read_text(encoding="utf-8")
            for required_section in (
                "QA-02 Release Review Decision Record",
                "Per-Group Decision Matrix",
                "Production Smoke Results",
                "Rollback & Recovery Procedure",
                "Open Exclusions (Out of Scope)",
                "Regulatory Compliance",
                "RRA / VSDC",
                "Statutory Filings",
                "COV-16",
            ):
                self.assertIn(required_section, md)

            # Blocked CLI exits 1
            blocked_inp = copy.deepcopy(self.make_finance_pilot_input())
            blocked_inp["requested_decisions"]["COV-09"] = "expand"
            blocked_path = tmp_dir / "blocked.json"
            blocked_path.write_text(json.dumps(blocked_inp), encoding="utf-8")
            fail = subprocess.run(
                [
                    sys.executable,
                    str(QA02_SCRIPT),
                    "--input",
                    str(blocked_path),
                    "--cov-manifest",
                    str(COV_MANIFEST_PATH),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(fail.returncode, 1)
            self.assertIn("BLOCKED", fail.stderr)


if __name__ == "__main__":
    unittest.main()
