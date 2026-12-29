import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from circleci_pipeline import CI, catalog, command, index, load, text


ROOT = Path(__file__).resolve().parents[2]
SHA = "1" * 40
DIGEST = "sha256:" + "a" * 64


class ReleaseImagesTests(unittest.TestCase):
    def run_resolver(self, **overrides):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            docker = path / "docker"
            docker.write_text("""#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ['TEST_DOCKER_LOG'], 'a') as log:
    log.write(json.dumps(args) + '\\n')
if args[:3] == ['buildx', 'imagetools', 'inspect']:
    print(json.dumps({'digest': 'sha256:' + 'a' * 64}))
elif args[:2] == ['pull', '--quiet']:
    assert os.environ.get('DOCKER_CONFIG')
    if os.environ.get('TEST_PRIVATE') and '-web@' in args[-1]:
        sys.exit(1)
elif args[:2] == ['image', 'inspect']:
    revision = os.environ['RELEASE_SHA']
    if os.environ.get('TEST_WRONG_REVISION') and '-api-gateway@' in args[-1]:
        revision = '2' * 40
    print(revision)
else:
    sys.exit(90)
""")
            docker.chmod(0o755)
            env_file = path / "github-env"
            env_file.touch()
            log_file = path / "docker-log"
            env = dict(os.environ, PATH=f"{path}:{os.environ['PATH']}",
                       RELEASE_SHA=SHA, GITHUB_REPOSITORY="KevTiv/lumiere-v-1",
                       GITHUB_ENV=str(env_file), TEST_DOCKER_LOG=str(log_file))
            for name in ("RUST_RUNTIME_IMAGE", "STDB_PUBLISHER_IMAGE", "CHROMIUM_IMAGE", "WEB_IMAGE", "API_GATEWAY_IMAGE"):
                env.pop(name, None)
            env.update(overrides)
            result = subprocess.run(["bash", str(ROOT / "scripts/railway-release-images.sh")],
                                    env=env, capture_output=True, text=True)
            calls = [json.loads(line) for line in log_file.read_text().splitlines()] if log_file.exists() else []
            return result, env_file.read_text(), calls

    def test_resolves_all_images_at_the_same_revision(self):
        result, exported, calls = self.run_resolver()
        self.assertEqual(result.returncode, 0, result.stderr)
        coordinates = dict(line.split("=", 1) for line in exported.splitlines())
        self.assertEqual(set(coordinates), {"RUST_RUNTIME_IMAGE", "STDB_PUBLISHER_IMAGE", "CHROMIUM_IMAGE", "WEB_IMAGE", "API_GATEWAY_IMAGE"})
        self.assertTrue(all(image.endswith("@" + DIGEST) for image in coordinates.values()))
        lookups = [args[3] for args in calls if args[:3] == ["buildx", "imagetools", "inspect"]]
        self.assertEqual(len(lookups), 5)
        self.assertTrue(all(tag.endswith(":" + SHA) for tag in lookups))

    def test_rejects_mismatched_revision_without_exporting_partial_release(self):
        result, exported, _ = self.run_resolver(TEST_WRONG_REVISION="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(exported, "")
        self.assertIn("does not match release", result.stderr)

    def test_rejects_images_railway_cannot_pull_anonymously(self):
        result, exported, _ = self.run_resolver(TEST_PRIVATE="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(exported, "")

    def test_accepts_pinned_runtime_but_still_verifies_revision(self):
        image = "ghcr.io/kevtiv/lumiere-v-1-rust-runtime@" + DIGEST
        result, exported, calls = self.run_resolver(RUST_RUNTIME_IMAGE=image)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("RUST_RUNTIME_IMAGE=" + image, exported)
        self.assertEqual(sum(args[:3] == ["buildx", "imagetools", "inspect"] for args in calls), 4)
        self.assertEqual(sum(args[:2] == ["image", "inspect"] for args in calls), 5)

    def test_rejects_mutable_override_and_invalid_release_sha(self):
        for override in ({"RUST_RUNTIME_IMAGE": "ghcr.io/kevtiv/lumiere-v-1-rust-runtime:latest"}, {"RELEASE_SHA": "main"}):
            with self.subTest(override=override):
                result, exported, calls = self.run_resolver(**override)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(exported, "")
                self.assertEqual(calls, [])


class MainReleaseWorkflowTests(unittest.TestCase):
    def test_ci_and_all_builds_gate_the_release(self):
        jobs = catalog()
        gates = ["ci-gate", "e2e-gate"]
        images = {"release-image-rust-runtime", "release-image-stdb-publisher", "release-image-web",
                  "release-image-api-gateway", "release-image-chromium-worker"}
        self.assertEqual(set(jobs["release-main"][1]["requires"]), images)
        self.assertEqual(jobs["release-image-stdb-publisher"][1]["requires"], ["release-production-module"])
        for name in {*images, "release-production-module"} - {"release-image-stdb-publisher"}:
            self.assertEqual(jobs[name][1]["requires"], gates, name)
        for name in {*images, "release-production-module"}:
            self.assertTrue(jobs[name][1]["automatic-release"], name)
        for name in images:
            index(jobs[name][0], "stop-if-superseded")
        automatic = command("release-stack", "Resolve automatic release inputs")
        self.assertTrue(jobs["release-main"][1]["automatic"])
        self.assertIn("REQUIRE_CURRENT_MAIN=true", automatic)
        self.assertIn("RAILWAY_ENABLE_AI=true", automatic)

    def test_only_main_releases_automatically(self):
        plan = load(CI / "scripts/plan.py")
        releases = {name for name in catalog() if "release" in name}
        automatic, _ = plan.select_automatic(["docs/a.md"], "push")
        self.assertEqual(releases & automatic, plan.RELEASE_JOBS)
        self.assertFalse(releases & plan.select_automatic(None, "pull_request")[0])

    def test_release_paths_share_production_lock_and_optional_worker_gates(self):
        jobs = catalog()
        locks = {jobs[name][1]["serial-group"] for name in ("release-main", "release-stack", "release-web")}
        self.assertEqual(locks, {"<< pipeline.project.slug >>/railway-stack-production"})
        self.assertIn('"$RAILWAY_ENABLE_OWNER_REPORTS" == true',
                      command("release-stack", "Phase 8 — deploy provisioned owner-report worker"))
        manifest = json.loads((ROOT / "infra/railway/production-eu-services.json").read_text())
        owner = next(s for s in manifest["services"] if s["name"] == "owner-report-worker")
        self.assertFalse(owner["required"])
        self.assertEqual(owner["featureGate"], "RAILWAY_ENABLE_OWNER_REPORTS")

    def test_grounded_chat_acceptance_runs_independently_with_registry_fixtures(self):
        workflows = ROOT / ".github/workflows"
        for name in ("release-stack", "release-web"):
            with self.subTest(job=name):
                release = text(name)
                self.assertNotIn("verify-grounded-chat", release)
                self.assertNotIn("AI_CHAT_ACCEPTANCE", release)
                self.assertNotIn("grounded-chat-nightly.yml", release)

        acceptance = (workflows / "grounded-chat-nightly.yml").read_text()
        for setting in ("workflow_dispatch:", "schedule:", "release_sha:",
                        "id-token: write", "name: production", "AI_CHAT_ACCEPTANCE_SOURCE: registry",
                        "if: github.ref == 'refs/heads/main'", "if: '!inputs.release_sha'",
                        "if: inputs.release_sha", "RELEASE_SHA: ${{ inputs.release_sha }}",
                        "node scripts/verify-grounded-chat.mjs\n", "node scripts/verify-grounded-chat.mjs --nightly"):
            self.assertIn(setting, acceptance)
        self.assertNotIn("AI_CHAT_ACCEPTANCE_JSON", acceptance)
        self.assertNotIn("continue-on-error", acceptance)


if __name__ == "__main__":
    unittest.main()
