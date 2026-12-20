import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/verify-module-acceptance.py"
MANIFEST_PATH = ROOT / "docs/evidence/cov27-workforce-launch-manifest.json"

SPEC = importlib.util.spec_from_file_location("verify_module_acceptance", SCRIPT)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MOD
SPEC.loader.exec_module(MOD)

SHA = "a" * 40


class VerifyModuleAcceptanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

    def test_manifest_enforces_21_in_scope_groups_7_pilot_14_review_excluding_iot(self):
        groups, errors = MOD.load_manifest_groups(self.manifest)
        self.assertEqual(errors, [])
        self.assertEqual(len(groups), 21)
        self.assertEqual(
            sorted(gid for gid, g in groups.items() if g["tier"] == "pilot"),
            sorted(MOD.PILOT_GROUP_IDS),
        )
        self.assertEqual(
            sorted(gid for gid, g in groups.items() if g["tier"] == "review"),
            sorted(MOD.REVIEW_GROUP_IDS),
        )
        self.assertNotIn("COV-16", groups)

    def test_pilot_only_u5_evidence_passes_pilot_and_leaves_14_review_explicitly_hold(self):
        evidence = {
            "candidate_revision": SHA,
            "records": [MOD.make_u5_evidence_record(gid, tested_revision=SHA) for gid in MOD.PILOT_GROUP_IDS],
        }
        report = MOD.validate_module_acceptance(self.manifest, evidence)
        self.assertTrue(report["valid"], report["integrity_violations"])
        self.assertTrue(report["all_pilot_u5_passed"])
        self.assertFalse(report["all_21_u5_passed"])
        self.assertEqual(len(report["pilot_passed"]), 7)
        self.assertEqual(len(report["review_held"]), 14)

        by_id = {g["module_id"]: g for g in report["groups"]}
        for pid in MOD.PILOT_GROUP_IDS:
            self.assertEqual(by_id[pid]["recommended_decision"], "pilot")
            self.assertTrue(by_id[pid]["u5_passed"])
        for rid in MOD.REVIEW_GROUP_IDS:
            self.assertEqual(by_id[rid]["recommended_decision"], "hold")
            self.assertFalse(by_id[rid]["u5_passed"])

    def test_all_21_groups_u5_evidence_passes(self):
        evidence = {
            "candidate_revision": SHA,
            "records": [MOD.make_u5_evidence_record(gid, tested_revision=SHA) for gid in MOD.IN_SCOPE_GROUP_IDS],
        }
        report = MOD.validate_module_acceptance(self.manifest, evidence)
        self.assertTrue(report["valid"], report["integrity_violations"])
        self.assertTrue(report["all_pilot_u5_passed"])
        self.assertTrue(report["all_21_u5_passed"])
        self.assertEqual(len(report["open_exclusions"]), 4)

    def test_rejects_self_review_stale_revision_and_missing_u5_fields(self):
        cases = [
            ("self_review", lambda r: r.update(executor="Alice", independent_reviewer="alice"), "distinct from executor"),
            ("stale_revision", lambda r: r.update(tested_revision="b" * 40), "does not match candidate_revision"),
            ("production_company", lambda r: r.update(isolated_company="production-main"), "must not reference production"),
            ("missing_keyboard_a11y", lambda r: r["accessibility_check"].update(keyboard_passed=False), "keyboard_passed"),
            ("missing_narrow_a11y", lambda r: r["accessibility_check"].update(narrow_screen_passed=False), "narrow_screen_passed"),
            ("permission_loss_side_effects", lambda r: r["permission_loss_check"].update(side_effects=1), "side_effects must be 0"),
            ("empty_exact_effects", lambda r: r.update(exact_saved_effects=[]), "exact_saved_effects"),
            ("failed_module_key_check", lambda r: r["module_specific_key_check"].update(passed=False), "module_specific_key_check.passed"),
            ("unredacted_evidence", lambda r: r.update(evidence_redacted=False), "evidence_redacted must be true"),
            ("secret_in_link", lambda r: r.update(redacted_evidence_link="https://ex.test?token=supersecret"), "unredacted secret"),
        ]
        for label, mutator, needle in cases:
            with self.subTest(case=label):
                rec = MOD.make_u5_evidence_record("COV-08", tested_revision=SHA)
                mutator(rec)
                report = MOD.validate_module_acceptance(
                    self.manifest,
                    {"candidate_revision": SHA, "records": [rec]},
                )
                self.assertFalse(report["valid"])
                cov08 = next(g for g in report["groups"] if g["module_id"] == "COV-08")
                self.assertFalse(cov08["u5_passed"])
                self.assertEqual(cov08["recommended_decision"], "hold")
                self.assertTrue(
                    any(needle in issue for issue in cov08["issues"] + report["integrity_violations"]),
                    (cov08["issues"], report["integrity_violations"]),
                )

    def test_rejects_out_of_scope_iot_cov16_and_duplicates(self):
        iot_rec = MOD.make_u5_evidence_record("COV-16", tested_revision=SHA)
        dup1 = MOD.make_u5_evidence_record("COV-03", tested_revision=SHA)
        dup2 = MOD.make_u5_evidence_record("COV-03", tested_revision=SHA)
        report = MOD.validate_module_acceptance(
            self.manifest,
            {"candidate_revision": SHA, "records": [iot_rec, dup1, dup2]},
        )
        self.assertFalse(report["valid"])
        self.assertTrue(any("COV-16 (IoT) is strictly out of scope" in v for v in report["integrity_violations"]))
        self.assertTrue(any("duplicate evidence record for COV-03" in v for v in report["integrity_violations"]))

    def test_cli_require_all_pilot_and_require_all_21(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            ev_path = tmp_dir / "evidence.json"
            out_json = tmp_dir / "qa01.json"
            out_md = tmp_dir / "qa01.md"
            ev_path.write_text(
                json.dumps(
                    {
                        "candidate_revision": SHA,
                        "records": [
                            MOD.make_u5_evidence_record(gid, tested_revision=SHA)
                            for gid in MOD.PILOT_GROUP_IDS
                        ],
                    }
                ),
                encoding="utf-8",
            )
            pilot_ok = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--manifest",
                    str(MANIFEST_PATH),
                    "--evidence",
                    str(ev_path),
                    "--require-all-pilot",
                    "--output-json",
                    str(out_json),
                    "--output-md",
                    str(out_md),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(pilot_ok.returncode, 0, pilot_ok.stderr)
            self.assertIn("COV-16", out_md.read_text(encoding="utf-8"))

            all21_blocked = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--manifest",
                    str(MANIFEST_PATH),
                    "--evidence",
                    str(ev_path),
                    "--require-all-21",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(all21_blocked.returncode, 1)
            self.assertIn("still held", all21_blocked.stderr)


if __name__ == "__main__":
    unittest.main()
