import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/rehearse-finance-pilot.py"
RUNBOOK = ROOT / "docs/plans/finance-pilot-rehearsal-runbook.md"

SPEC = importlib.util.spec_from_file_location("rehearse_finance_pilot", SCRIPT)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MOD
SPEC.loader.exec_module(MOD)


class RehearseFinancePilotTests(unittest.TestCase):
    def test_full_6_step_synthetic_rehearsal_passes_with_exact_balances(self):
        report = MOD.run_synthetic_rehearsal(candidate_revision="a" * 40)
        self.assertTrue(report["passed"], report["failures"])
        self.assertEqual(report["status"], "passed")
        self.assertFalse(report["stop_expansion_halted"])
        self.assertEqual(len(report["steps"]), 6)
        self.assertTrue(all(step["passed"] for step in report["steps"]))
        self.assertEqual(len(report["pre_execution_expectations_sha256"]), 64)

        # Verify Step 3 FIN-03 proportional supplier credit (100+18 -> 50+9)
        s3 = report["steps"][2]["details"]
        self.assertEqual((s3["bill_net"], s3["bill_tax"], s3["bill_total"]), ("100.00", "18.00", "118.00"))
        self.assertEqual((s3["credit_net"], s3["credit_tax"], s3["credit_total"]), ("50.00", "9.00", "59.00"))
        self.assertEqual(s3["ap_residual"], "59.00")

        # Verify Step 4 FIN-04 reload & link verification
        s4 = report["steps"][3]["details"]
        self.assertTrue(s4["links_verified_after_reload"])
        self.assertEqual(s4["expense"]["source_move_id"], "JE-EXP-POST")
        self.assertEqual(s4["expense"]["reimbursement_move_id"], "JE-EXP-REIMB")
        self.assertEqual(s4["subscription"]["invoice_move_id"], "JE-SUB-INV")
        self.assertEqual(s4["subscription"]["payment_move_id"], "JE-SUB-PAY")

        # Verify Step 5 FIN-01 & FIN-02 settlement exceptions and selective unwind
        s5 = report["steps"][4]["details"]
        self.assertEqual(s5["split_60_40_residual"], "0.00")
        self.assertEqual(s5["overpayment_110_100"], {"applied": "100.00", "unapplied": "10.00"})
        unwind = s5["selective_unwind_90"]
        self.assertEqual(unwind["invoice_a_residual"], "0.00")
        self.assertEqual(unwind["invoice_b_residual"], "40.00")
        self.assertEqual(unwind["payment_applied"], "50.00")
        self.assertEqual(unwind["payment_unapplied"], "40.00")
        self.assertTrue(unwind["cash_unchanged"])
        self.assertEqual(unwind["cash_before_unwind"], unwind["cash_after_unwind"])

        # Verify Step 6 TB reconciliation, closed period refusal, reconnect, read-only isolation
        s6 = report["steps"][5]["details"]
        self.assertEqual(s6["trial_balance"], {"debits": "2317.00", "credits": "2317.00", "difference": "0.00"})
        self.assertEqual(s6["backdated_post_status"], 422)
        self.assertTrue(s6["reconnect_records_preserved"])
        self.assertEqual(s6["readonly_post_status"], 403)
        self.assertEqual(s6["readonly_company_b_status"], 403)
        self.assertEqual(s6["readonly_company_b_rows"], 0)

        # Verify dual-operator signoff & open exclusions
        self.assertTrue(report["dual_operator_signoff"]["distinct_operators_verified"])
        self.assertEqual(report["dual_operator_signoff"]["signoff_status"], "approved")
        self.assertTrue(any("Regulatory compliance" in e for e in report["open_exclusions"]))
        self.assertTrue(any("IoT" in e for e in report["open_exclusions"]))

    def test_every_stop_expansion_trigger_halts_fail_closed(self):
        cases = [
            ("unexplained_difference", {"unexplained_balance_drift": "0.01"}),
            ("duplicate_financial_or_inventory_effect", {"allow_duplicate_posting": True}),
            ("duplicate_financial_or_inventory_effect", {"allow_duplicate_import": True}),
            ("unauthorized_cross_company_disclosure", {"leak_company_b": True}),
            ("lost_accepted_record", {"drop_record_on_reconnect": True}),
            ("undisclosed_manual_db_repair", {"manual_db_repairs": 1}),
        ]
        for expected_trigger, faults in cases:
            with self.subTest(trigger=expected_trigger, faults=faults):
                report = MOD.run_synthetic_rehearsal(candidate_revision="a" * 40, faults=faults)
                self.assertFalse(report["passed"])
                self.assertEqual(report["status"], "halted")
                self.assertTrue(report["stop_expansion_halted"])
                self.assertTrue(report["stop_expansion_criteria"][expected_trigger]["triggered"])
                self.assertEqual(report["dual_operator_signoff"]["signoff_status"], "halted")

    def test_rejects_single_operator_self_signoff(self):
        report = MOD.run_synthetic_rehearsal(
            candidate_revision="a" * 40,
            operator_a={"id": "op-same", "name": "Same Operator", "role": "bookkeeper"},
            operator_b={"id": "op-same", "name": "Same Operator", "role": "approver"},
        )
        self.assertFalse(report["passed"])
        self.assertFalse(report["dual_operator_signoff"]["distinct_operators_verified"])
        self.assertTrue(any("distinct" in f for f in report["failures"]))

    def test_cli_writes_json_and_markdown_signoff_and_runbook_exists(self):
        self.assertTrue(RUNBOOK.is_file())
        runbook_text = RUNBOOK.read_text(encoding="utf-8")
        for marker in ("Step 1", "Step 6", "100 + 18 -> 50 + 9", "60 + 40 / 100", "90 -> 50 A + 40 B", "Open Exclusions"):
            self.assertIn(marker, runbook_text)

        with tempfile.TemporaryDirectory() as tmp:
            out_json = Path(tmp) / "fin05.json"
            out_md = Path(tmp) / "fin05.md"
            ok = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--candidate-sha",
                    "b" * 40,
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
            self.assertTrue(payload["passed"])
            md = out_md.read_text(encoding="utf-8")
            self.assertIn("FIN-05 Finance Pilot Rehearsal Sign-Off Report", md)
            self.assertIn("Open Exclusions (Out of Scope)", md)

            bad = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--candidate-sha",
                    "b" * 40,
                    "--operator-a-id",
                    "op-same",
                    "--operator-b-id",
                    "op-same",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(bad.returncode, 1)
            self.assertIn("HALTED", bad.stderr)


if __name__ == "__main__":
    unittest.main()
