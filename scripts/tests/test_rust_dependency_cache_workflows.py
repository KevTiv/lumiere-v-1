"""Keep dependency snapshots tied to successful compilation of their target."""

import unittest

from circleci_pipeline import CI, PIPELINE, command, index, step, steps


def caches(kind):
    """{(cache, workspace): [jobs]} for restore-rust-cache or save-rust-cache."""
    found = {}
    for job in PIPELINE["jobs"]:
        for item in steps(job):
            if isinstance(item, dict) and kind in item:
                key = (item[kind]["cache"], item[kind].get("workspace", "."))
                found.setdefault(key, []).append(job)
    return found


class RustDependencyCacheWorkflows(unittest.TestCase):
    def test_each_snapshot_has_one_publisher_and_one_workspace(self):
        saved = caches("save-rust-cache")
        for key, jobs in saved.items():
            self.assertEqual(len(jobs), 1, key)
        names = [name for name, _ in saved]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(set(caches("restore-rust-cache")), set(saved))

    def test_lifecycle_jobs_reuse_native_dependencies_of_the_rust_job(self):
        restored = caches("restore-rust-cache")[("native-dev", ".")]
        self.assertEqual(restored, ["rust", "guide-lifecycle", "assistant-history"])
        self.assertEqual(caches("save-rust-cache")[("native-dev", ".")], ["rust"])

    def test_snapshot_identity_includes_toolchain_machine_and_lockfile(self):
        script = (CI / "scripts/rust-cache-key.sh").read_text()
        for part in ("rustc --version --verbose", "${ImageOS:?}", "${ImageVersion:?}",
                     "CARGO_(PROFILE|BUILD|INCREMENTAL)", "RUSTFLAGS", "Cargo.lock"):
            self.assertIn(part, script)

    def test_failed_jobs_cannot_publish_dependency_snapshots(self):
        # Steps after a failure are skipped unless they declare `when`.
        for item in PIPELINE["commands"]["save-rust-cache"]["steps"]:
            self.assertNotIn("when", next(iter(item.values())))
        for jobs in caches("save-rust-cache").values():
            job = jobs[0]
            after = steps(job)[index(job, "save-rust-cache") + 1:]
            self.assertFalse([item for item in after if "cargo" in str(item)], job)

    def test_artifact_hits_never_initialize_an_empty_dependency_snapshot(self):
        for job, lookup, compile_name in (
            ("e2e-module", "Restore compiled E2E module", "Compile and validate E2E module"),
            ("e2e-api", "Restore compiled E2E API binaries", "Compile and validate E2E API binaries"),
            ("contracts-module", "Restore compiled contracts module", "Compile contracts module"),
        ):
            with self.subTest(job=job):
                order = [index(job, name) for name in (lookup, compile_name, "stop-unless-compiled",
                                                       "save-rust-cache")]
                self.assertEqual(order, sorted(order))
                self.assertEqual(order[-1], order[-2] + 1)

    def test_executables_are_reused_only_for_exact_inputs(self):
        for job, lookup in (("e2e-module", "Restore compiled E2E module"),
                            ("e2e-api", "Restore compiled E2E API binaries"),
                            ("contracts-module", "Restore compiled contracts module")):
            self.assertNotIn("keys", step(job, lookup))
            self.assertIn("checksum", step(job, lookup)["key"])
        api = command("e2e-api", "Compile and validate E2E API binaries")
        self.assertIn('python3 scripts/e2e-api-cache.py verify "$expected"', api)
        self.assertIn('python3 scripts/e2e-api-cache.py stage "$expected"', api)


if __name__ == "__main__":
    unittest.main()
