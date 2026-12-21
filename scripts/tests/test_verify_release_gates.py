import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/verify-release-gates.py"

SPEC = importlib.util.spec_from_file_location("verify_release_gates", SCRIPT)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)

SHA = "a" * 40
STALE_SHA = "b" * 40
REPO = "KevTiv/lumiere-v-1"


def make_run(
    *,
    run_id: int = 100,
    run_number: int = 1,
    sha: str = SHA,
    branch: str = "main",
    event: str = "push",
    status: str = "completed",
    conclusion: str | None = "success",
    repo: str = REPO,
    created_at: str = "2026-12-20T17:00:00Z",
):
    return {
        "id": run_id,
        "run_number": run_number,
        "head_sha": sha,
        "head_branch": branch,
        "event": event,
        "status": status,
        "conclusion": conclusion,
        "created_at": created_at,
        "html_url": f"https://github.com/{repo}/actions/runs/{run_id}",
        "head_repository": {"full_name": repo},
    }


class VerifyReleaseGatesTests(unittest.TestCase):
    def test_both_ci_and_e2e_success_on_exact_sha_is_ready(self):
        result = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, status="completed", conclusion="success")],
                "e2e-smoke.yml": [make_run(run_id=2, status="completed", conclusion="success")],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(result["state"], "ready")
        self.assertTrue(result["ready"])

    def test_passing_ci_with_failed_e2e_is_blocked(self):
        result = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, status="completed", conclusion="success")],
                "e2e-smoke.yml": [make_run(run_id=2, status="completed", conclusion="failure")],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(result["state"], "blocked")
        self.assertFalse(result["ready"])
        self.assertIn("e2e-smoke.yml concluded failure", result["summary"])

    def test_passing_ci_with_missing_e2e_cannot_deploy(self):
        result = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, status="completed", conclusion="success")],
                "e2e-smoke.yml": [],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(result["state"], "waiting")
        self.assertFalse(result["ready"])

    def test_passing_ci_with_stale_sha_e2e_cannot_deploy(self):
        result = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, sha=SHA, status="completed", conclusion="success")],
                "e2e-smoke.yml": [make_run(run_id=2, sha=STALE_SHA, status="completed", conclusion="success")],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(result["state"], "waiting")
        self.assertFalse(result["ready"])

    def test_pr_or_dispatch_e2e_run_does_not_satisfy_push_main_gate(self):
        result = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, event="push", status="completed", conclusion="success")],
                "e2e-smoke.yml": [
                    make_run(run_id=2, event="pull_request", status="completed", conclusion="success"),
                    make_run(run_id=3, event="workflow_dispatch", status="completed", conclusion="success"),
                ],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertFalse(result["ready"])

    def test_ci_finishes_first_or_e2e_finishes_first_both_wait_cleanly(self):
        ci_first = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, status="completed", conclusion="success")],
                "e2e-smoke.yml": [make_run(run_id=2, status="in_progress", conclusion=None)],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        e2e_first = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, status="in_progress", conclusion=None)],
                "e2e-smoke.yml": [make_run(run_id=2, status="completed", conclusion="success")],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(ci_first["state"], "waiting")
        self.assertEqual(e2e_first["state"], "waiting")

    def test_latest_run_wins_when_earlier_run_passed_or_failed(self):
        # Earlier failure followed by successful rerun -> ready
        recovered = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, run_number=1, conclusion="success")],
                "e2e-smoke.yml": [
                    make_run(run_id=2, run_number=1, conclusion="failure", created_at="2026-12-20T16:00:00Z"),
                    make_run(run_id=3, run_number=2, conclusion="success", created_at="2026-12-20T17:00:00Z"),
                ],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertTrue(recovered["ready"])

        # Earlier success followed by failed rerun -> blocked
        regressed = MOD.evaluate_gates(
            {
                "ci.yml": [make_run(run_id=1, run_number=1, conclusion="success")],
                "e2e-smoke.yml": [
                    make_run(run_id=2, run_number=1, conclusion="success", created_at="2026-12-20T16:00:00Z"),
                    make_run(run_id=3, run_number=2, conclusion="failure", created_at="2026-12-20T17:00:00Z"),
                ],
            },
            repo=REPO,
            sha=SHA,
            branch="main",
        )
        self.assertEqual(regressed["state"], "blocked")
        self.assertFalse(regressed["ready"])

    def test_cli_enforce_vs_wait_ready_modes(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "runs.json"
            output = Path(directory) / "github_output"
            summary = Path(directory) / "summary.md"
            fixture.write_text(
                json.dumps(
                    {
                        "ci.yml": [make_run(run_id=1, conclusion="success")],
                        "e2e-smoke.yml": [make_run(run_id=2, conclusion="failure")],
                    }
                ),
                encoding="utf-8",
            )
            wait_proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--repo",
                    REPO,
                    "--sha",
                    SHA,
                    "--mode",
                    "wait-ready",
                    "--fixture-json",
                    str(fixture),
                    "--github-output",
                    str(output),
                    "--github-step-summary",
                    str(summary),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(wait_proc.returncode, 0, wait_proc.stderr)
            self.assertIn("ready=false", output.read_text())
            self.assertIn("state=blocked", output.read_text())
            self.assertIn("e2e-smoke.yml", summary.read_text())

            enforce_proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--repo",
                    REPO,
                    "--sha",
                    SHA,
                    "--mode",
                    "enforce",
                    "--fixture-json",
                    str(fixture),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(enforce_proc.returncode, 1)
            self.assertIn("Release gate blocked", enforce_proc.stderr)


if __name__ == "__main__":
    unittest.main()
