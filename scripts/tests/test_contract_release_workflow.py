import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).parents[2]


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

    def test_release_and_ci_share_the_module_build_workflow(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        ci = (ROOT / ".github/workflows/ci.yml").read_text()
        shared = (ROOT / ".github/workflows/build-contracts-module.yml").read_text()

        workflow_call = "uses: ./.github/workflows/build-contracts-module.yml"
        self.assertIn(workflow_call, release)
        self.assertIn(workflow_call, ci)
        self.assertNotIn("cargo build --manifest-path spacetimedb/Cargo.toml", release)
        self.assertNotIn("cargo build --manifest-path spacetimedb/Cargo.toml", ci)
        self.assertIn("make contracts-module-ci", shared)
        self.assertIn("make contracts-module-production-ci", shared)
        self.assertIn("actions/upload-artifact@v4", shared)
        # The drift consumer validates the merge commit. Publishing callers
        # retain their branch-head default rather than mixing the two schemas.
        ci_module = ci.split("  contracts-module:\n", 1)[1].split("\n  contracts-drift:", 1)[0]
        self.assertIn("source_ref: ${{ github.sha }}", ci_module)
        self.assertIn("ref: ${{ inputs.source_ref || github.event.pull_request.head.sha || github.sha }}", shared)
        self.assertNotIn("source_ref:", release)

    def test_release_checks_presentation_schemas_before_skipping_an_unchanged_ir(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        decision = release.split("        id: changes\n", 1)[1].split('echo "release=false"', 1)[0]
        self.assertIn(
            'diff -rq "$CHECKOUT/manifests/presentation" .contracts-staging/manifests/presentation',
            decision,
        )

    def test_release_uses_prepared_staging_and_cached_candidate_checks(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        publisher = (ROOT / "scripts/publish-contracts.sh").read_text()

        self.assertIn('make publish-contracts-prepared VERSION="$VERSION"', release)
        self.assertNotIn('make publish-contracts VERSION="$VERSION"', release)
        self.assertIn("target/contracts-release/npm-cache", release)
        self.assertIn("cargo check --quiet --all-features", publisher)
        self.assertIn('--cache "$CONTRACTS_NPM_CACHE_DIR"', publisher)

    def test_release_publication_is_manual_serialized_and_lineage_guarded(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        publisher = (ROOT / "scripts/publish-contracts.sh").read_text()

        self.assertIn("group: release-contracts-global", release)
        self.assertEqual(release.count("if: github.event_name == 'workflow_dispatch'"), 2)
        guard = release.index("name: Verify published migration lineage")
        commit = release.index("name: Commit regenerated sources")
        self.assertLess(guard, commit)
        publish = release.split("name: Publish contracts release", 1)[1]
        self.assertLess(publish.index("verify-published-migrations.py"), publish.index("git push --atomic"))
        self.assertIn("verify-published-migrations.py", publisher)
        self.assertNotIn("--prepare-only", release)
        self.assertNotIn("--prepare-only", publisher)
        self.assertIn('--candidate-tag "v$VERSION"', release)
        self.assertIn('--candidate-tag "v$VERSION"', publisher)
        self.assertIn("git push --quiet --atomic", publisher)

    def test_release_refreshes_the_vendored_rust_package_without_rewriting_cargo(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        packager = (ROOT / "scripts/package-contracts-rust.sh").read_text()

        self.assertIn("bash scripts/package-contracts-rust.sh", release)
        self.assertIn("bash scripts/prepare-vendored-contracts-rust.sh", release)
        self.assertNotIn('sed -i "s/tag =', release)
        self.assertIn("--sort=name --mtime='UTC 1970-01-01'", packager)
        self.assertIn('sha256sum "$ARCHIVE"', packager)

    def test_release_refreshes_browser_operations_after_installing_the_new_pin(self):
        release = (ROOT / ".github/workflows/release-contracts.yml").read_text()
        pin = release.split("      - name: Pin the release\n", 1)[1]
        install = pin.index("pnpm --dir frontend install --frozen-lockfile")
        regenerate = pin.index("pnpm --dir frontend contracts:generate-browser-operations")
        self.assertLess(install, regenerate)
        commit = release.split("      - name: Commit the pin\n", 1)[1]
        self.assertIn("frontend/packages/stdb/src/generated/browser-operation-ids.ts", commit)


if __name__ == "__main__":
    unittest.main()
