"""Offline and synthetic only. No deployment configuration is required."""
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import plan_changeset_release as planner


def comparison(organization="7", company="4097", **access):
    return json.dumps({"organizationId": organization, "companyId": company, "writeAccess": access})


def journal(current, snapshot=None):
    return planner.preview("7", "4097", "erp", "journal", current, snapshot)


class TestReleasePlan(unittest.TestCase):
    def test_exact_server_contract(self):
        path = SCRIPTS.parent / "api-server/src/routes/import_reviews/workflow/changeset/effects.rs"
        source = path.read_text(encoding="utf-8")
        adapters = re.search(r"const ADAPTERS: .*?=\s*\[(.*?)\];", source, re.S).group(1)
        producers = re.search(r"matches!\(producer,\s*([^)]+)\)", source).group(1)
        self.assertEqual(set(planner.ADAPTERS), set(re.findall(r'"([^"]+)"', adapters)))
        self.assertEqual(set(planner.PRODUCERS), set(re.findall(r'"([^"]+)"', producers)))
        self.assertIn(f'std::env::var("{planner.SETTING}")', source)
        self.assertIn("settings.split(',')", source)
        self.assertIn('format!("{}/{}/", viewer.organization, viewer.company)', source)
        self.assertIn("split_once('/')", source)

    def test_append_one_exact_tuple_preserving_other_scopes_and_rollback(self):
        before = "7/4098/erp/journal, 8/4097/erp/journal,7/4097/harness/journal, 7/4097/erp/sku "
        snapshot = comparison(erp=["sku"], harness=["journal"])
        result = journal(before, snapshot)
        self.assertEqual(result["scope"], "7/4097/erp/journal")
        self.assertEqual(result["currentBlockers"], ["producer_adapter_disabled"])
        self.assertEqual(result["plan"], {"action": "append", "expectedCurrent": before,
                                          "proposed": before + ",7/4097/erp/journal", "rollback": before})
        self.assertEqual(planner.entries(result["plan"]["proposed"]) - planner.entries(before),
                         {"7/4097/erp/journal"})

    def test_existing_tuple_is_idempotent(self):
        current = "7/4097/erp/journal, 7/4097/erp/journal,9/1/harness/sku"
        result = journal(current, comparison(erp=["journal"]))
        self.assertEqual(result["currentBlockers"], [])
        self.assertEqual(result["plan"]["action"], "unchanged")
        self.assertEqual(result["plan"]["proposed"], current)
        self.assertEqual(result["plan"]["rollback"], current)

    def test_missing_current_setting_never_defaults_to_empty_or_company_only(self):
        missing = journal(None, comparison(harness=["journal"]))
        self.assertIsNone(missing["plan"])
        self.assertEqual(missing["currentBlockers"], ["producer_adapter_disabled", "current_settings_unavailable"])
        empty = journal("")
        self.assertEqual(empty["plan"]["proposed"], "7/4097/erp/journal")
        self.assertIn("server_access_unverified", empty["currentBlockers"])
        self.assertEqual(empty["plan"]["rollback"], "")

    def test_invalid_baseline_cannot_erase_or_disclose_an_unrecognized_entry(self):
        for bad in ("*", "7/4097/*/journal", "7/4097/erp/*", "7/4097/erp/journal,",
                    "7/4097/erp/unknown", "7/4097/erp/journal/other", "0/1/erp/sku", "secret-value"):
            with self.subTest(bad=bad):
                result = journal(bad)
                self.assertIsNone(result["plan"])
                self.assertIn("invalid_current_settings", result["currentBlockers"])
                self.assertNotIn("secret-value", json.dumps(result))

    def test_scope_and_server_disagreement_block_even_unrelated_adapter_drift(self):
        for bad in (comparison(company="4098"), comparison(organization="8"), comparison(erp=["*"]),
                    comparison(erp="journal"), comparison(erp=[None]), comparison(another=[]),
                    '{"organizationId":"7","companyId":"4097","writeAccess":{},"writeAccess":{}}',
                    '{"organizationId":"7","companyId":"4097"}', "invalid"):
            with self.subTest(bad=bad):
                result = journal("", bad)
                self.assertIsNone(result["plan"])
                self.assertIn("invalid_or_unavailable_server_access", result["currentBlockers"])
        drift = journal("7/4097/erp/sku", comparison(erp=["period_sale"]))
        self.assertIsNone(drift["plan"])
        self.assertIn("settings_disagree_with_server", drift["currentBlockers"])

    def test_no_wildcards_broad_presets_or_noncanonical_ids(self):
        for index, value in ((0, "0"), (0, "01"), (1, "-1"), (1, str(2**64)), (1, "４"),
                             (2, "*"), (2, "both"), (3, "all"), (3, "journal,sku"), (3, "journal/sku")):
            args = ["7", "4097", "erp", "journal"]
            args[index] = value
            with self.subTest(args=args), self.assertRaises(ValueError):
                planner.preview(*args, "", None)

    def test_isolated_cli_never_reads_environment_or_changes_files(self):
        command = [sys.executable, "-I", "-B", str(SCRIPTS / "plan_changeset_release.py"),
                   "--organization-id", "7", "--company-id", "4097", "--producer", "harness",
                   "--adapter", "physical_count"]

        def run(*extra):
            return subprocess.run([*command, *extra], capture_output=True, text=True,
                                  env={planner.SETTING: "7/4097/erp/sku"}, check=False)

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings"
            path.write_bytes(b"")
            missing = run("--current-file", str(path))
            self.assertEqual(missing.returncode, 1)
            self.assertIsNone(json.loads(missing.stdout)["plan"])
            self.assertNotIn("sku", missing.stdout)
            self.assertEqual(run("--confirmed-empty", "--comparison-file", str(path)).returncode, 1)
            self.assertEqual(run("--confirmed-empty", "--adapter", "sku").returncode, 2)
            self.assertEqual(run("--current-file", str(path), "--current-file", str(path)).returncode, 2)
            before = b"11/13/erp/journal"
            path.write_bytes(before)
            complete = run("--current-file", str(path))
            self.assertEqual(complete.returncode, 0)
            self.assertEqual(json.loads(complete.stdout)["plan"]["proposed"],
                             "11/13/erp/journal,7/4097/harness/physical_count")
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(list(path.parent.iterdir()), [path])


if __name__ == "__main__":
    unittest.main()
