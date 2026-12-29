import os
import subprocess
import sys
import unittest

from circleci_pipeline import ROOT, catalog, load


SCRIPT = ROOT / "scripts/verify-release-gates.py"
gates = load(SCRIPT)
SHA = "a" * 40
STALE_SHA = "b" * 40


class CircleCI:
    """Fixture pipelines: (sha, branch, [(workflow, status, created, {job: status})])."""

    def __init__(self, *pipelines):
        self.responses = {"/project/gh/o/r/pipeline?branch=main": [
            {"id": f"p{index}", "vcs": {"revision": sha, "branch": branch}}
            for index, (sha, branch, _) in enumerate(pipelines)]}
        for index, (_, _, workflows) in enumerate(pipelines):
            self.responses[f"/pipeline/p{index}/workflow"] = [
                {"id": f"w{index}-{number}", "name": name, "status": status, "created_at": created}
                for number, (name, status, created, _) in enumerate(workflows)]
            for number, (*_, jobs) in enumerate(workflows):
                self.responses[f"/workflow/w{index}-{number}/job"] = [
                    {"name": name, "status": status} for name, status in jobs.items()]

    def __call__(self, path):
        return {"items": self.responses[path], "next_page_token": None}


def validate(ci="success", e2e="success", status="success", created="2026-12-20T17:00:00Z"):
    return ("validate", status, created, {"ci-gate": ci, "e2e-gate": e2e})


def evaluate(*pipelines):
    return gates.evaluate_gates(CircleCI(*pipelines), project="gh/o/r", sha=SHA, branch="main")


class VerifyReleaseGatesTests(unittest.TestCase):
    def test_both_gates_on_the_exact_commit_are_ready(self):
        self.assertTrue(evaluate((SHA, "main", [validate()]))["ready"])

    def test_a_failed_release_after_passing_gates_can_be_retried_by_hand(self):
        self.assertTrue(evaluate((SHA, "main", [validate(status="failed")]))["ready"])

    def test_gate_that_never_ran_in_a_finished_workflow_is_blocked(self):
        for status in ("blocked", "failed", "canceled", "not_run", "unknown"):
            with self.subTest(status=status):
                result = evaluate((SHA, "main", [validate(e2e=status, status="failed")]))
                self.assertEqual(result["state"], "blocked")
                self.assertIn(f"e2e-gate is {status}", result["summary"])

    def test_missing_gate_job_is_blocked(self):
        result = evaluate((SHA, "main", [("validate", "success", "1", {"ci-gate": "success"})]))
        self.assertEqual(result["state"], "blocked")

    def test_running_gates_wait(self):
        for jobs in ({"e2e": "running"}, {"ci": "blocked"}):
            with self.subTest(jobs=jobs):
                result = evaluate((SHA, "main", [validate(status="running", **jobs)]))
                self.assertEqual(result["state"], "waiting")
                self.assertFalse(result["ready"])

    def test_other_commits_branches_and_workflows_do_not_count(self):
        for pipeline in ((STALE_SHA, "main", [validate()]), (SHA, "feature", [validate()]),
                         (SHA, "main", [("e2e", "success", "1", {"ci-gate": "success", "e2e-gate": "success"})])):
            with self.subTest(pipeline=pipeline):
                self.assertFalse(evaluate(pipeline)["ready"])

    def test_latest_validation_wins(self):
        failed, passed = (validate(e2e="failed", status="failed", created="2026-12-20T16:00:00Z"),
                          validate(created="2026-12-20T17:00:00Z"))
        self.assertTrue(evaluate((SHA, "main", [passed, failed]))["ready"])
        regressed = (*validate(e2e="failed", status="failed")[:2], "2026-12-20T18:00:00Z",
                     {"ci-gate": "success", "e2e-gate": "failed"})
        self.assertFalse(evaluate((SHA, "main", [passed, regressed]))["ready"])
        # Newest pipeline first; a release pipeline in front does not hide it.
        self.assertFalse(evaluate((SHA, "main", [failed]), (SHA, "main", [passed]))["ready"])
        self.assertTrue(evaluate((SHA, "main", [("release-stack", "running", "9", {})]),
                                 (SHA, "main", [passed]))["ready"])

    def test_pages_until_the_commit_is_found(self):
        source = CircleCI((SHA, "main", [validate()]))
        path = "/project/gh/o/r/pipeline?branch=main"
        found = source.responses[path]

        def fetch(requested):
            if requested == path:
                return {"items": [], "next_page_token": "next"}
            if requested == f"{path}&page-token=next":
                return {"items": found}
            return source(requested)

        self.assertTrue(gates.evaluate_gates(
            fetch, project="gh/o/r", sha=SHA, branch="main")["ready"])

    def test_missing_credentials_fail_closed(self):
        env = {key: value for key, value in os.environ.items()
               if key not in {"CIRCLECI_API_TOKEN", "CIRCLE_PROJECT_SLUG"}}
        for arguments in (["--sha", SHA], ["--sha", "main", "--project", "gh/o/r"]):
            result = subprocess.run([sys.executable, str(SCRIPT), *arguments], env=env,
                                    capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 2)

    def test_the_pipeline_defines_both_gates(self):
        for gate in gates.GATES:
            self.assertIn(gate, catalog())


if __name__ == "__main__":
    unittest.main()
