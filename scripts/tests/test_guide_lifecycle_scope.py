import importlib.util
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from circleci_pipeline import CI, PIPELINE, catalog, load

spec = importlib.util.spec_from_file_location(
    "guide_scope", Path(__file__).resolve().parents[1] / "guide-lifecycle-scope.py"
)
scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scope)


class GuideScopeTests(unittest.TestCase):
    def test_real_guide_owners_select_gate(self):
        for path in (
            "api-server/src/routes/knowledge_guides.rs",
            "api-server/src/routes/knowledge_guides/review.rs",
            "ai-gateway/src/routes/guide_retrieval.rs",
            "ai-gateway/src/orchestrator/guide_source_authority.rs",
            "ai-gateway/src/orchestrator/evidence_inspector.rs",
            "spacetimedb/src/ai/runtime_reads.rs",
            "spacetimedb/src/documents/knowledge_guides.rs",
            "frontend/web/app/(modules)/documents/knowledge/[id]/guide-page-client.tsx",
            "frontend/web/components/assistant-guide-host.tsx",
            "frontend/packages/ui/src/ai-chat/assistant-guide-viewer.tsx",
            "frontend/packages/ui/src/ai-chat/guide-verification-actions.tsx",
            "frontend/web/app/(modules)/modules-shell.tsx",
            "frontend/web/lib/erp-ai-context.tsx",
            "scripts/run-guide-lifecycle.mjs",
            ".circleci/pipeline.yml",
        ):
            with self.subTest(path=path):
                self.assertTrue(scope.guide_relevant([path]))

    def test_unrelated_changes_do_not_add_runtime_cost(self):
        self.assertFalse(scope.guide_relevant([
            "docs/PRODUCTION_DEPLOY.md", "scripts/railway-stack-release.sh",
            "frontend/web/app/(modules)/sales/sales-client.tsx",
        ]))
        self.assertFalse(scope.guide_relevant([]))

    def test_actual_git_diff_drives_hosted_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", *args],
                    cwd=root, text=True, stderr=subprocess.DEVNULL,
                ).strip()
            git("init")
            (root / "README.md").write_text("fixture")
            git("add", ".")
            git("commit", "-m", "base")
            base = git("rev-parse", "HEAD")
            for index, path in enumerate(("docs/unrelated.md", "api-server/src/routes/knowledge_guides.rs")):
                target = root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("fixture")
                git("add", ".")
                git("commit", "-m", "change")
                head = git("rev-parse", "HEAD")
                output = root / "output"
                subprocess.run(
                    ["python3", str(Path(scope.__file__)), "--github-output", str(output)],
                    cwd=root, env={**os.environ, "EVENT_NAME": "pull_request", "BASE_SHA": base, "HEAD_SHA": head},
                    check=True, timeout=10,
                )
                self.assertEqual(output.read_text().splitlines()[-1], f"run_guides={'true' if index else 'false'}")

    def test_required_gate_waits_for_the_selected_acceptance(self):
        # CircleCI starts a job only after everything it requires succeeded, so a
        # failed or cancelled acceptance keeps the required gate from passing.
        self.assertIn("guide-lifecycle", catalog()["e2e-gate"][1]["requires"])
        plan = load(CI / "scripts/plan.py")
        for path, selected in (("docs/unrelated.md", False),
                               ("api-server/src/routes/knowledge_guides.rs", True)):
            with self.subTest(path=path):
                jobs, _ = plan.select_automatic([path], "pull_request")
                config = plan.render(PIPELINE, jobs, workflow="validate", lanes=[{"suite": "p0"}])
                (gate,) = [plan.entry(item)[2] for item in config["workflows"]["validate"]["jobs"]
                           if plan.entry(item)[0] == "e2e-gate"]
                self.assertEqual("guide-lifecycle" in gate["requires"], selected)


if __name__ == "__main__":
    unittest.main()
