"""Release-lineage guard tests use real local Git tags and SQL byte digests."""

import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).parents[2]
SPEC = importlib.util.spec_from_file_location(
    "published_migrations", ROOT / "scripts/verify-published-migrations.py"
)
GUARD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GUARD)


class MigrationLineageTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.repo = self.root / "published"
        self.candidate = self.root / "candidate"
        self.repo.mkdir()
        self.candidate.mkdir()
        self.git("init", "--quiet", "-b", "main")
        self.git("config", "user.name", "test")
        self.git("config", "user.email", "test@example.invalid")
        self.baseline = {1: b"CREATE TABLE base(id bigint);\n", 43: b"-- released 43\n"}
        self.publish(GUARD.BASELINE_TAG, self.baseline)

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args])

    def write(self, root, migrations, *, pending=None, tamper=None):
        directory = root / GUARD.SQL_DIR
        directory.mkdir(parents=True, exist_ok=True)
        for old in directory.glob("*.sql"):
            old.unlink()
        entries = []
        for version, sql in sorted(migrations.items()):
            name = f"{version:04d}_durable_projection_delta"
            filename = directory / f"{name}.sql"
            filename.write_bytes(sql if version != tamper else sql + b"\n")
            entries.append(
                {
                    "version": version,
                    "name": name,
                    "sql_file": f"{GUARD.SQL_DIR}/{name}.sql",
                    "state": "pending" if pending == version else "released",
                    "checksum": "sha256:" + hashlib.sha256(sql).hexdigest(),
                }
            )
        (root / GUARD.MANIFEST).write_text(json.dumps({"migrations": entries}))

    def publish(self, tag, migrations):
        self.write(self.repo, migrations)
        self.git("add", ".")
        self.git("commit", "--quiet", "-m", tag)
        self.git("tag", tag)
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")

    def verify(self, candidate, **kwargs):
        self.write(self.candidate, candidate, **kwargs)
        GUARD.verify(self.candidate, self.repo, GUARD.BASELINE_TAG)

    def test_append_only_history_passes(self):
        extended = self.baseline | {68: b"-- review job\n"}
        self.publish("v0.3.198", extended)
        self.verify(extended | {69: b"-- workflow job\n"})

    def test_same_version_different_published_sql_fails_even_with_higher_candidate(self):
        self.publish("v0.3.198", self.baseline | {68: b"-- review job\n"})
        latest = self.baseline | {68: b"-- workflow job\n"}
        self.publish("v0.3.200", latest)
        with self.assertRaisesRegex(ValueError, "migration 68 differs from v0.3.198"):
            self.verify(latest | {69: b"-- combined\n"})

    def test_old_branch_release_missing_released_migration_fails(self):
        self.publish("v0.3.199", {1: self.baseline[1], 41: b"-- stale branch\n"})
        with self.assertRaisesRegex(ValueError, "removed migration 43"):
            self.verify(self.baseline)

    def test_candidate_cannot_rewrite_released_sql(self):
        with self.assertRaisesRegex(ValueError, "migration 43 differs"):
            self.verify(self.baseline | {43: b"-- edited SQL\n"})

    def test_candidate_cannot_backfill_generated_version_space(self):
        with self.assertRaisesRegex(ValueError, "retrospectively inserted"):
            self.verify(self.baseline | {41: b"-- stale allocation\n"})

    def test_candidate_sql_bytes_must_match_declared_checksum(self):
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            self.verify(self.baseline, tamper=43)

    def test_unpromoted_sql_is_not_publishable(self):
        with self.assertRaisesRegex(ValueError, "not promoted"):
            self.verify(self.baseline | {68: b"-- pending\n"}, pending=68)

    def test_published_main_cannot_differ_from_latest_tag(self):
        self.write(self.repo, self.baseline | {68: b"-- partial release\n"})
        self.git("add", ".")
        self.git("commit", "--quiet", "-m", "untagged")
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        with self.assertRaisesRegex(ValueError, "published main differs"):
            self.verify(self.baseline)

    def test_old_pin_is_not_allowed(self):
        self.git("tag", "v0.3.196")
        self.write(self.candidate, self.baseline)
        with self.assertRaisesRegex(ValueError, "predates migration authority"):
            GUARD.verify(self.candidate, self.repo, "v0.3.196")


class ArchivedIncidentTests(unittest.TestCase):
    def test_historical_sql_bytes_are_preserved(self):
        archive = ROOT / "docs/evidence/contract-migration-forks"
        expected = {
            "v0.3.198/0068_durable_projection_delta.sql": "9fffc9f041df3632f8c4ca450e612fbcf654369dcdc572ece0a22fb1baad8e07",
            "v0.3.199/0041_durable_projection_delta.sql": "6609c570904ced8b314856d45a0217ea4bf290365cc67d01eb444ddc286c3c78",
            "v0.3.200/0068_durable_projection_delta.sql": "045b9a7b64d15f4492ec6a6b909da99e9d9c0357e1e1eb0de7e84a511f7a8946",
            "v0.3.201-v0.3.202/0068_durable_projection_delta.sql": "ab8b499cedf00b95b582c6580bf16310ab4c51348542800056840015f9b213af",
            "v0.3.201-v0.3.202/0069_durable_projection_delta.sql": "4eea8d2b81bd417ab4d8fa2af706a4bba335907512d812ddd285909d2c5ad1a3",
        }
        for path, digest in expected.items():
            with self.subTest(path=path):
                self.assertEqual(hashlib.sha256((archive / path).read_bytes()).hexdigest(), digest)
        ledger = json.loads((ROOT / "lumiere-codegen/pg-migration-ledger/ledger.json").read_text())
        self.assertTrue(all("/" not in entry["file"] for entry in ledger["released"]))


if __name__ == "__main__":
    unittest.main()
