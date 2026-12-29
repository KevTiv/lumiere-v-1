import re
import subprocess
import unittest

from circleci_pipeline import CI, ROOT, catalog, command, index, load, text


RELEASE = (CI / "scripts/release-contracts.sh").read_text()


def function(name):
    return RELEASE.split(f"\n{name}() {{\n", 1)[1].split("\n}\n", 1)[0]


class ContractReleaseWorkflowTests(unittest.TestCase):
    def test_prepared_publish_does_not_regenerate_contracts(self):
        result = subprocess.run(
            ["make", "-n", "publish-contracts-prepared", "VERSION=9.9.9"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )

        self.assertIn('bash scripts/publish-contracts.sh "9.9.9"', result.stdout)
        for unexpected in (
            "generate-module-contract.mjs",
            "schema-snapshot.sh",
            "generate-spacetimedb-rust-sdk.sh",
            "generate-spacetimedb-ts-sdk.sh",
            "cargo run -p lumiere-codegen",
        ):
            self.assertNotIn(unexpected, result.stdout)

    def test_release_and_ci_share_the_module_build(self):
        jobs = catalog()
        for consumer in ("contracts-drift", "release-contracts"):
            self.assertEqual(jobs[consumer][1]["requires"], ["contracts-module"])
            self.assertNotIn("cargo build --manifest-path spacetimedb/Cargo.toml", text(consumer))
        shared = (CI / "scripts/contracts-module.sh").read_text()
        self.assertIn("make contracts-module-ci", shared)
        self.assertIn("make contracts-module-production-ci", shared)
        index("contracts-module", "persist_to_workspace")

    def test_release_checks_presentation_schemas_before_skipping_an_unchanged_ir(self):
        decision = function("stop_when_unchanged").split("circleci-agent step halt", 1)[0]
        self.assertIn(
            'diff -rq "$CHECKOUT/manifests/presentation" .contracts-staging/manifests/presentation',
            decision,
        )

    def test_release_uses_prepared_staging_and_cached_candidate_checks(self):
        release = text("release-contracts") + RELEASE
        publisher = (ROOT / "scripts/publish-contracts.sh").read_text()

        self.assertIn('make publish-contracts-prepared VERSION="$VERSION"',
                      command("release-contracts", "Prepare contracts release"))
        self.assertNotIn("make publish-contracts VERSION", release)
        self.assertIn("target/contracts-release/npm-cache", release)
        self.assertIn("cargo check --quiet --all-features", publisher)
        self.assertIn('--cache "$CONTRACTS_NPM_CACHE_DIR"', publisher)

    def test_release_publication_is_manual_serialized_and_lineage_guarded(self):
        publisher = (ROOT / "scripts/publish-contracts.sh").read_text()
        plan = load(CI / "scripts/plan.py")

        self.assertTrue(catalog()["release-contracts"][1]["serial-group"].endswith(
            "/release-contracts-global"))
        for event in ("push", "pull_request"):
            self.assertNotIn("release-contracts", plan.select_automatic(None, event)[0])
        order = [index("release-contracts", name) for name in (
            "Verify published migration lineage", "Commit regenerated sources",
            "Prepare contracts release", "Publish contracts release", "Commit the pin")]
        self.assertEqual(order, sorted(order))
        publish = function("publish_release")
        self.assertLess(publish.index("verify-published-migrations.py"), publish.index("git push --atomic"))
        self.assertIn("verify-published-migrations.py", publisher)
        self.assertNotIn("--prepare-only", RELEASE)
        self.assertNotIn("--prepare-only", publisher)
        self.assertIn('--candidate-tag "v$VERSION"', RELEASE)
        self.assertIn('--candidate-tag "v$VERSION"', publisher)
        self.assertIn("git push --quiet --atomic", publisher)

    def test_every_release_step_exists_and_is_used(self):
        used = re.findall(r"release-contracts\.sh ([a-z-]+)", text("release-contracts"))
        defined = re.findall(r"^([a-z_]+)\(\) \{$", RELEASE, re.M)
        self.assertEqual(used, [name.replace("_", "-") for name in defined])

    def test_release_refreshes_the_vendored_rust_package_without_rewriting_cargo(self):
        packager = (ROOT / "scripts/package-contracts-rust.sh").read_text()

        self.assertIn("bash scripts/package-contracts-rust.sh", RELEASE)
        self.assertIn("bash scripts/prepare-vendored-contracts-rust.sh", RELEASE)
        self.assertNotIn('sed -i "s/tag =', RELEASE)
        self.assertIn("--sort=name --mtime='UTC 1970-01-01'", packager)
        self.assertIn('sha256sum "$ARCHIVE"', packager)

    def test_release_refreshes_browser_operations_after_installing_the_new_pin(self):
        pin = function("pin_release")
        install = pin.index("pnpm --dir frontend install --frozen-lockfile")
        regenerate = pin.index("pnpm --dir frontend contracts:generate-browser-operations")
        self.assertLess(install, regenerate)
        self.assertIn("frontend/packages/stdb/src/generated/browser-operation-ids.ts",
                      function("commit_pin"))


if __name__ == "__main__":
    unittest.main()
