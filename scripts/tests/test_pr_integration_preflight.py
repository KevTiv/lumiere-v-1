"""Integration tests in isolated Git repositories, never the active checkout."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "pr-integration-preflight.py"
WEB = "frontend/web/package.json"
LEDGER = "lumiere-codegen/pg-migration-ledger/"


def package(*tests):
    return json.dumps({"scripts": {"test:unit": "node --test " + " ".join(tests)}})


def pin(version):
    files = {
        "release-compatibility-manifest.json": json.dumps({
            "lumiere_contracts": {"version": version, "tag": "v" + version},
            "minimum_client_contract": {"generated_contract_release": version},
        }),
        "Cargo.lock": f'name = "lumiere-contracts"\nversion = "{version}"\n',
        "frontend/pnpm-lock.yaml": f"file:vendor/lumiere-contracts-{version}.tgz",
    }
    for pkg in ("presentation-core", "query-hooks", "stdb"):
        files[f"frontend/packages/{pkg}/package.json"] = json.dumps({
            "dependencies": {"@lumiere/contracts": f"file:../../vendor/lumiere-contracts-{version}.tgz"}
        })
    return files


class PreflightTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.git("init", "-q", "-b", "main")
        self.base = self.change(None, {"shared": "original", WEB: package("a.test.ts")})

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
             "-c", "commit.gpgsign=false", *args], cwd=self.root, env=self.env, text=True,
        ).strip()

    def change(self, parent, files):
        if parent:
            self.git("checkout", "-q", "--detach", parent)
        for path, content in files.items():
            dest = self.root / path
            if content is None:
                dest.unlink(missing_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(content)
        self.git("add", ".")
        self.git("commit", "-q", "-m", "fixture")
        return self.git("rev-parse", "HEAD")

    def check(self, *tips, status=0, snapshot=None):
        args = [sys.executable, "-B", str(SCRIPT), "--base", self.base]
        if snapshot is not None:
            (self.root / "prs.json").write_text(json.dumps(snapshot))
            args.extend(["--snapshot", "prs.json"])
        result = subprocess.run([*args, *tips], cwd=self.root, env=self.env, capture_output=True,
                                text=True, timeout=15)
        self.assertEqual(result.returncode, status, result.stderr + result.stdout)
        return json.loads(result.stdout) if status != 2 else result.stderr

    def test_accumulated_merge_catches_conflicts_that_individually_pass(self):
        left = self.change(self.base, {"shared": "reader"})
        right = self.change(self.base, {"shared": "messaging"})
        self.check(left)
        self.check(right)
        result = self.check(left, right, status=1)
        self.assertEqual(result["overlap"], {"shared": [left, right]})
        self.assertEqual(result["candidates"][1]["conflicts"], ["shared"])
        self.assertNotIn("tree", result)

    def test_stacked_tips_and_overlapping_draft_preserve_checkout_and_git_objects(self):
        left = self.change(self.base, {"shared": "reader"})
        next_tip = self.change(left, {"shared": "reader v2"})
        sibling = self.change(self.base, {"other": "sibling"})
        draft = self.change(self.base, {"shared": "unrelated draft"})
        open_prs = [
            {"number": n, "headRefName": name, "headRefOid": head, "baseRefName": target,
             "baseRefOid": self.base, "isDraft": n == 4}
            for n, name, head, target in [
                (1, "reader", left, "main"), (2, "app", next_tip, "reader"),
                (3, "sibling", sibling, "main"), (4, "draft", draft, "main")]
        ]
        (self.root / "shared").write_text("dirty")
        self.git("add", "shared")
        before = self.git("count-objects", "-v"), self.git("rev-parse", "HEAD"), self.git("diff", "--cached")
        result = self.check("#1", "#3", "#2", snapshot=open_prs)
        self.assertEqual(result["open_prs"]["2"]["merge_base"], left)
        self.assertEqual(result["open_prs"]["4"]["overlap"], ["shared"])
        self.assertEqual(result["open_prs"]["3"]["overlap"], [])
        self.assertTrue(result["open_prs"]["4"]["draft"])
        self.assertEqual(result["overlap"], {"shared": ["#1", "#2", "#4"]})
        self.assertIn("tree", result)
        self.assertEqual(before, (self.git("count-objects", "-v"), self.git("rev-parse", "HEAD"),
                                  self.git("diff", "--cached")))
        self.assertEqual((self.root / "shared").read_text(), "dirty")

    def test_stale_plan_and_missing_objects_fail_explicitly(self):
        tip = self.change(self.base, {"other": "sibling"})
        snapshot = {"baseline": {"sha": tip}, "open_prs": [{
            "number": 17, "head": "feature", "sha": tip, "target": "main", "base_sha_at_pr": self.base
        }]}
        result = self.check("#17", status=1, snapshot=snapshot)
        self.assertIn("base moved", result["errors"][0])
        self.assertIn("rev-parse", self.check("no-such-head", status=2))

    def test_clean_merge_cannot_mix_generated_contracts_or_roll_back_a_pin(self):
        self.base = self.change(self.base, pin("0.3.196"))
        self.check(self.base)
        partial = self.change(self.base, {"Cargo.lock": pin("0.3.195")["Cargo.lock"]})
        result = self.check(partial, status=1)
        self.assertIn("Cargo.lock", result["errors"][0])
        rollback = self.change(self.base, pin("0.3.195"))
        self.assertIn("downgrade", self.check(rollback, status=1)["errors"][0])

    def test_disjoint_sql_files_cannot_reuse_one_migration_id(self):
        left = self.change(self.base, {LEDGER + "0064_reader.sql": "select 1"})
        right = self.change(self.base, {LEDGER + "0064_sender.sql": "select 2"})
        self.check(left)
        self.check(right)
        self.assertIn("duplicate migration ID", self.check(left, right, status=1)["errors"][0])

    def test_private_and_shared_migration_ids_are_independent(self):
        cold = "api-server/src/cold_tier/migrate.rs"
        private = "api-server/src/routes/whatsapp_meta/store.rs"
        migration = 'Migration { version: 1, name: "start" },'
        catalog = 'pub const MIGRATIONS: &[Migration] = &[{}];'
        self.base = self.change(self.base, {
            cold: catalog.format(migration),
            private: 'const MIGRATIONS: &[(i32, &str)] = &[(1, include_str!("schema.sql"))];',
        })
        self.check(self.base)
        tip = self.change(self.base, {cold: catalog.format(migration * 2)})
        self.assertIn(cold, self.check(tip, status=1)["errors"][0])

    def test_one_resolved_tip_preserves_source_registrations_and_exposes_routes(self):
        tests = self.change(self.base, {WEB: package("a.test.ts", "added.test.ts")})
        files = {
            WEB: package("a.test.ts"),
            "api-server/src/routes/pull.rs": '.route("/pull", get(pull))',
            "frontend/packages/reader/package.json": '{"dependencies":{"sqlite":"1.0.0"}}',
        }
        merged = self.change(tests, files)
        snapshot = [{"number": 7, "head": "reader", "sha": tests, "target": "main",
                     "base_sha_at_pr": self.base}]
        result = self.check(merged, snapshot=snapshot, status=1)
        self.assertTrue(result["open_prs"]["7"]["included"])
        self.assertIn("lost web test registration: added.test.ts", result["errors"])
        self.assertEqual(set(result["added_routes_and_dependencies"]), {"GET /pull", "sqlite@1.0.0"})

    def test_clean_descendant_cannot_silently_drop_a_sibling_test(self):
        tests = self.change(self.base, {WEB: package("a.test.ts", "'app/(modules)/b.test.ts'")})
        resolved = self.change(tests, {WEB: package("a.test.ts", "c.test.ts")})
        result = self.check(tests, resolved, status=1)
        self.assertIn("lost web test registration: app/(modules)/b.test.ts", result["errors"])

    def test_deleting_base_test_file_allows_removing_its_registration(self):
        self.base = self.change(
            self.base,
            {
                WEB: package("a.test.ts", "retired.test.ts"),
                "frontend/web/retired.test.ts": "// retired test\n",
            },
        )
        tip = self.change(self.base, {WEB: package("a.test.ts"), "frontend/web/retired.test.ts": None})
        self.check(tip)


if __name__ == "__main__":
    unittest.main()
