"""Persistent root enrollment must remain private and deployment-bound."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from circleci_pipeline import CI, catalog


ROOT = Path(__file__).resolve().parents[2]


class PlatformOperatorBuildPolicyTests(unittest.TestCase):
    def module_key(self, flavour, **policy):
        with tempfile.TemporaryDirectory() as directory:
            env = {key: value for key, value in os.environ.items() if not key.startswith("LUMIERE_")}
            (Path(directory) / "rustc").write_text("#!/bin/sh\necho rustc test\n")
            (Path(directory) / "rustc").chmod(0o755)
            env |= {"RUNNER_TEMP": directory, "PATH": f"{directory}:{os.environ['PATH']}", **policy}
            subprocess.run(["bash", str(CI / "scripts/contracts-module.sh"), "key", flavour],
                           cwd=ROOT, env=env, check=True, timeout=30)
            return (Path(directory) / "cache-keys/contracts-module").read_text()

    def test_policy_is_default_off_and_part_of_compiled_module_cache(self):
        unset = self.module_key("production")
        self.assertEqual(unset, self.module_key("production", LUMIERE_PERSISTENT_PLATFORM_OPERATOR=""))
        for name in ("LUMIERE_PERSISTENT_PLATFORM_OPERATOR", "LUMIERE_ALPHA_FOUNDER_IDENTITIES",
                     "LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL"):
            with self.subTest(name=name):
                approved = self.module_key("production", **{name: "approved-policy"})
                self.assertNotEqual(unset, approved)
                self.assertNotIn("approved-policy", approved)

    def test_only_production_publisher_receives_the_approved_repository_policy(self):
        self.assertEqual(
            self.module_key("development"),
            self.module_key("development", LUMIERE_PERSISTENT_PLATFORM_OPERATOR="approved-policy"))
        flavours = {name: options["flavour"] for name, (job, options) in catalog().items()
                    if job == "contracts-module"}
        self.assertEqual(flavours, {
            "contracts-module": "development", "check-production-module": "production",
            "release-production-module": "production"})
        verify = (CI / "scripts/verify-publisher-image.sh").read_text()
        self.assertIn('"$1" .ci/contracts-module.wasm "$GITHUB_SHA"', verify)

    def test_enrollment_is_not_a_tenant_dispatch_operation(self):
        exposure = json.loads((ROOT / "lumiere-codegen/reducer-exposure.json").read_text())
        entries = [
            row for row in exposure["reducers"]
            if row["name"] == "enroll_persistent_platform_operator"
        ]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["exposure"], "denied")
        self.assertIn("deployment", entries[0]["unscoped_reason"])
        contract = json.loads(
            (ROOT / "lumiere-codegen/operation-contracts/people-platform.json").read_text()
        )
        entry = contract["operations"]["enroll_persistent_platform_operator"]
        self.assertEqual(entry["semantic_kind"], "internal")
        self.assertFalse(entry["client_facing"])


if __name__ == "__main__":
    unittest.main()
