"""Structure of the CircleCI configuration and behaviour of its planner."""

import base64
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest import mock

import yaml

from circleci_pipeline import CI, PIPELINE, ROOT, SETUP, catalog, flatten, load


plan = load(CI / "scripts/plan.py")
lane = load(CI / "scripts/e2e-lane.py")
PLANNED = {"event-name", "base-sha"}
BUILT_IN = {"checkout", "run", "restore_cache", "save_cache", "store_artifacts",
            "persist_to_workspace", "attach_workspace"}


def references(value):
    return set(re.findall(r"<<\s*([\w.-]+)\s*>>", json.dumps(value)))


def render(jobs, **options):
    options = {"workflow": "validate", "lanes": [{"suite": "p0", "clear_db": "0"}], **options}
    return plan.render(PIPELINE, set(jobs), **options)


def workflow(config):
    ((name, body),) = config["workflows"].items()
    return name, {entry[0]: entry[2] for entry in map(plan.entry, body["jobs"])}


class ConfigurationTests(unittest.TestCase):
    def test_trigger_parameters_match_the_setup_configuration(self):
        # CircleCI passes trigger parameters to both configurations and rejects
        # a planner-computed one that the setup configuration also declares.
        declared = {key: value for key, value in PIPELINE["parameters"].items() if key not in PLANNED}
        self.assertEqual(declared, SETUP["parameters"])
        self.assertTrue(PLANNED <= set(PIPELINE["parameters"]))

    def test_double_less_than_only_appears_in_parameter_references(self):
        for path in (CI / "config.yml", CI / "pipeline.yml"):
            source = re.sub(r"^\s*<<: \*[\w-]+$", "", path.read_text(), flags=re.M)
            stray = re.sub(r"<< [a-z][\w.-]* >>", "", source)
            self.assertNotIn("<<", stray, path)

    def test_every_reference_resolves(self):
        parameters = set(PIPELINE["parameters"])
        for kind in ("jobs", "commands"):
            for name, body in PIPELINE[kind].items():
                for reference in references(body):
                    scope, _, key = reference.rpartition(".")
                    if scope == "parameters":
                        self.assertIn(key, body.get("parameters", {}), name)
                    elif scope == "pipeline.parameters":
                        self.assertIn(key, parameters, name)

    def test_parameters_avoid_reserved_names(self):
        for kind in ("jobs", "commands"):
            for name, body in PIPELINE[kind].items():
                self.assertNotIn("name", body.get("parameters", {}), name)

    def test_steps_use_defined_commands_with_their_parameters(self):
        for kind in ("jobs", "commands"):
            for name, body in PIPELINE[kind].items():
                for step in flatten(body["steps"]):
                    command, options = (step, {}) if isinstance(step, str) else next(iter(step.items()))
                    if command in BUILT_IN:
                        continue
                    declared = PIPELINE["commands"][command].get("parameters", {})
                    self.assertLessEqual(set(options), set(declared), (name, command))
                    required = {key for key, value in declared.items() if "default" not in value}
                    self.assertLessEqual(required, set(options), (name, command))

    def test_workflow_entries_use_defined_jobs_and_parameters(self):
        standard = {"name", "requires", "context", "serial-group", "matrix"}
        jobs = catalog()
        for name, (job, options) in jobs.items():
            declared = PIPELINE["jobs"][job].get("parameters", {})
            given = set(options) - standard | set(options.get("matrix", {}).get("parameters", {}))
            self.assertLessEqual(given, set(declared), name)
            self.assertLessEqual({key for key, value in declared.items() if "default" not in value}, given, name)
            self.assertLessEqual(set(options.get("requires", [])), set(jobs), name)
        self.assertEqual({job for job, _ in jobs.values()}, set(PIPELINE["jobs"]))

    def test_referenced_pipeline_scripts_exist(self):
        sources = (CI / "pipeline.yml").read_text() + "".join(
            path.read_text() for path in (CI / "scripts").glob("*.sh"))
        for name in re.findall(r"(?:\.circleci|\$CI_DIR)/scripts/([\w-]+\.(?:sh|py))", sources):
            path = CI / "scripts" / name
            self.assertTrue(path.is_file() or name == "verify-release-gates.py", name)

    def test_credentials_are_limited_to_release_jobs(self):
        contexts = {name: options["context"] for name, (_, options) in catalog().items()
                    if "context" in options}
        for name, context in contexts.items():
            self.assertRegex(name, r"^(release-|image-spacetimedb-recovery$)")
            self.assertIn(context, {"ghcr-publish", "railway-production", "contracts-release"})


class SelectionTests(unittest.TestCase):
    def test_documentation_change_runs_only_policy_checks(self):
        jobs, _ = plan.select_automatic(["docs/a.md"], "pull_request")
        self.assertEqual(jobs, plan.ALWAYS)
        _, entries = workflow(render(jobs))
        self.assertEqual(entries["ci-gate"]["requires"], ["scope-checks", "sandbox-controller"])
        self.assertEqual(entries["e2e-gate"]["requires"], ["scope-checks"])

    def test_frontend_change_skips_service_builds(self):
        jobs, _ = plan.select_automatic(["frontend/web/lib/a.ts"], "pull_request")
        self.assertLessEqual({"frontend", "e2e-smoke", "frontend-i18n", "params-cohesion",
                              "check-image-web"}, jobs)
        self.assertFalse({"rust", "contracts-drift", "check-image-rust-runtime"} & jobs)

    def test_unknown_changes_select_everything(self):
        jobs, _ = plan.select_automatic(None, "pull_request")
        release = {name for name in catalog() if "release" in name} | {"image-spacetimedb-recovery"}
        self.assertEqual(jobs, set(catalog()) - release - {"e2e-evidence"})
        self.assertEqual(plan.select_automatic([".circleci/config.yml"], "pull_request")[0]
                         | plan.LIFECYCLE_JOBS, jobs)

    def test_main_builds_release_images_once(self):
        jobs, _ = plan.select_automatic(None, "push")
        self.assertFalse({name for name in jobs if name.startswith("check-")})
        self.assertLessEqual(plan.RELEASE_JOBS, jobs)

    def test_gates_require_every_selected_job_they_cover(self):
        for changed in (["docs/a.md"], ["api-server/src/a.rs"], ["frontend/a.ts"], None):
            jobs, _ = plan.select_automatic(changed, "push")
            _, entries = workflow(render(jobs))
            for gate in ("ci-gate", "e2e-gate"):
                covered = set(catalog()[gate][1]["requires"]) & jobs
                self.assertEqual(set(entries[gate]["requires"]), covered)

    def test_path_patterns(self):
        for pattern, path, expected in (
            ("frontend/**", "frontend/web/a.ts", True), ("frontend/**", "frontendx/a.ts", False),
            ("scripts/railway-stdb-*", "scripts/railway-stdb-a.sh", True),
            ("scripts/railway-stdb-*", "scripts/railway-stdb-a/b.sh", False),
            ("Cargo.toml", "api-server/Cargo.toml", False), ("Cargo.toml", "CargoXtoml", False),
        ):
            self.assertEqual(plan.matches((pattern,), [path]), expected, (pattern, path))

    def test_path_job_patterns_name_existing_files(self):
        tracked = subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True).splitlines()
        for name, patterns in (plan.PATH_JOBS | plan.PULL_REQUEST_PATH_JOBS).items():
            for pattern in patterns:
                self.assertTrue(plan.matches((pattern,), tracked), (name, pattern))


class ManualActionTests(unittest.TestCase):
    def test_every_action_has_known_jobs(self):
        actions = set(PIPELINE["parameters"]["action"]["enum"])
        self.assertEqual(actions, {"auto", *plan.MANUAL_JOBS})
        for action, jobs in plan.MANUAL_JOBS.items():
            name, entries = workflow(render(jobs, workflow=action))
            self.assertEqual((name, set(entries)), (action, jobs))

    def test_production_actions_are_refused_off_main(self):
        sha = "a" * 40
        for action in ("release-stack", "release-web", "publish-recovery-image"):
            with self.subTest(action=action), self.assertRaises(SystemExit):
                plan.check_manual(action, "feature", sha, "production")
            plan.check_manual(action, "main", sha, "production")
        plan.check_manual("release-stack", "feature", sha, "dev")
        for invalid in ("", "main", sha[:12], sha.upper()):
            with self.assertRaises(SystemExit):
                plan.check_manual("release-stack", "main", invalid, "production")

    def test_release_environment_selects_its_context_and_lock(self):
        for environment in ("dev", "production"):
            _, entries = workflow(render({"release-stack"}, environment=environment))
            self.assertEqual(entries["release-stack"]["context"], f"railway-{environment}")
            self.assertTrue(entries["release-stack"]["serial-group"].endswith(
                f"/railway-stack-{environment}"))


class PlanTests(unittest.TestCase):
    def run_plan(self, context, **environ):
        with tempfile.TemporaryDirectory() as directory, \
                mock.patch.object(plan, "pull_request_context", return_value=context), \
                mock.patch.object(plan, "push_context", return_value=context), \
                mock.patch.object(plan, "changed_paths", return_value=None), mock.patch("builtins.print"):
            plan.plan(environ, Path(directory))
            return (yaml.safe_load((Path(directory) / "config.yml").read_text()),
                    json.loads((Path(directory) / "parameters.json").read_text()))

    def test_continuation_round_trips_and_carries_the_lanes(self):
        context = {"event": "push", "base": "b" * 40, "diff_base": "", "labels": []}
        config, parameters = self.run_plan(context, CIRCLE_BRANCH="main")
        self.assertEqual(parameters, {"event-name": "push", "base-sha": "b" * 40})
        smoke = config["jobs"]["e2e-smoke"]
        lanes = json.loads(base64.b64decode(smoke["environment"]["E2E_CONFIGS_BASE64"]))
        self.assertEqual((smoke["parallelism"], len(lanes)), (6, 6))
        self.assertTrue(all(entry["balanced"] for entry in lanes))
        self.assertEqual(config["jobs"]["e2e-evidence"]["environment"]["E2E_FULL_PARTITIONS"], "6")
        for name, job in PIPELINE["jobs"].items():
            if name in config["jobs"] and name not in {"e2e-smoke", "e2e-evidence"}:
                self.assertEqual(config["jobs"][name], job)

    def test_partial_browser_runs_do_not_claim_operator_evidence(self):
        context = {"event": "pull_request", "base": "b" * 40, "diff_base": "", "labels": []}
        config, _ = self.run_plan(context, CIRCLE_BRANCH="feature")
        self.assertNotIn("e2e-evidence", config["jobs"])
        context["labels"] = ["e2e:release"]
        config, _ = self.run_plan(context, CIRCLE_BRANCH="feature")
        self.assertIn("e2e-evidence", config["jobs"])

    def test_unreachable_github_api_falls_back_to_main_without_labels(self):
        with mock.patch.object(plan, "find_pull_request", side_effect=OSError("offline")), \
                mock.patch.object(plan, "git", side_effect=lambda *args: " ".join(args)), \
                mock.patch("builtins.print"):
            context = plan.pull_request_context("feature", "HEAD")
        self.assertEqual(context, {"event": "pull_request", "base": "rev-parse origin/main",
                                   "diff_base": "merge-base rev-parse origin/main HEAD", "labels": []})

    def test_unknown_previous_main_commit_forces_full_validation(self):
        with mock.patch.object(plan, "git", return_value="parent"):
            for previous in ("", "0" * 40, "not-a-sha"):
                context = plan.push_context(previous, "HEAD")
                self.assertEqual((context["diff_base"], context["base"]), ("", "parent"))
        self.assertIsNone(plan.changed_paths("", "HEAD"))


class LaneTests(unittest.TestCase):
    def test_balanced_lane_lists_files_instead_of_sharding(self):
        values = lane.lane_environment(
            {"suite": "p0", "clear_db": "0", "shard": "2/3", "slot": "2", "balanced": True, "specs": "a$"},
            "pull_request", "feature")
        self.assertEqual((values["LANE_SHARD"], values["LANE_PARTITION"], values["LANE_SPECS"]),
                         ("", "2/3", "a$"))
        self.assertEqual((values["LANE_FIRST"], values["LANE_NAME"]), ("0", "p0-2"))

    def test_aggregates_run_once_on_their_branch_only(self):
        for branch, slot, expected in (("codex/fix-org-scoped-currency-fixtures", "1", "1"),
                                       ("codex/fix-org-scoped-currency-fixtures", "2", "0"),
                                       ("feature", "1", "0")):
            values = lane.lane_environment({"suite": "p0", "clear_db": "0", "slot": slot},
                                           "pull_request", branch)
            self.assertEqual(values["E2E_RUN_DOMAIN_AGGREGATES"], expected)


if __name__ == "__main__":
    unittest.main()
