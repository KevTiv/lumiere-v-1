"""Verify the E2E lane planner's suite and changed-spec coverage."""

import unittest

from circleci_pipeline import CI, ROOT, load


plan = load(CI / "scripts/plan.py")
selector = load(ROOT / "scripts/ci-e2e-targets.py")
E2E = "frontend/web/tests/e2e"
PRETENANT = "codex/base05-pretenant-integrated-certification"


class E2eWorkflowPlanTests(unittest.TestCase):
    def plan(self, event="pull_request", **options):
        return plan.e2e_configs(event, **{"branch": "feature", **options})

    def assert_shards(self, matrix, suite, clear_db, count=3):
        self.assertEqual(len(matrix), count)
        self.assertEqual([entry["shard"] for entry in matrix],
                         [f"{index}/{count}" for index in range(1, count + 1)])
        self.assertEqual([entry["slot"] for entry in matrix],
                         [str(index) for index in range(1, count + 1)])
        self.assertTrue(all(entry["suite"] == suite and entry["clear_db"] == clear_db
                            for entry in matrix))

    def plan_changed(self, changed, sources):
        return self.plan(targets=selector.plan_targets(changed, sources))

    def test_release_candidate_runs_complete_fresh_suite(self):
        self.assert_shards(self.plan(labels=["e2e:release"]), "full", "1", count=6)

    def test_release_candidate_cannot_be_narrowed_to_changed_specs(self):
        self.assert_shards(self.plan(labels=["e2e:release"], targets={"specs": "one.spec.ts"}),
                           "full", "1", count=6)

    def test_release_candidate_takes_precedence_over_special_pretenant_branch(self):
        self.assert_shards(self.plan(labels=["e2e:release"], branch=PRETENANT), "full", "1", count=6)

    def test_full_label_ignores_changed_specs(self):
        self.assert_shards(self.plan(labels=["e2e:full"], targets={"specs": "one.spec.ts"}), "p0", "0")

    def test_provider_only_edit_still_runs_all_three_p0_shards(self):
        path = f"{E2E}/gov00-governed-execution.spec.ts"
        self.assert_shards(self.plan_changed([path], {path: '// @ai-live\n'}), "p0", "0")

    def test_ordinary_unselected_pr_retains_p0(self):
        self.assert_shards(self.plan(), "p0", "0")

    def test_changed_spec_pr_retains_targeted_matrix(self):
        specs = "one.spec.ts two.spec.ts"
        self.assertEqual(self.plan(targets={"specs": specs}),
                         [{"suite": "targeted", "clear_db": "0", "specs": specs}])

    def test_broad_helper_plus_explicit_board_specs_keeps_p0_and_fixtures(self):
        helper = f"{E2E}/helpers-legacy.ts"
        fixtures = [f"{E2E}/work-board-{name}.spec.ts"
                    for name in ("concurrency", "delegation", "revocation", "rollback")]
        sources = {
            helper: "export const signIn = () => {}\n",
            f"{E2E}/helpers.ts": 'export * from "./helpers-legacy"\n',
            **{f"{E2E}/p0-{index:02}.spec.ts": 'import { signIn } from "./helpers"\n'
               for index in range(26)},
            **{path: '// @dev-fixture\n' for path in fixtures},
        }
        matrix = self.plan_changed([helper, *fixtures, f"{E2E}/removed.spec.ts"], sources)
        self.assert_shards(matrix[:3], "p0", "0")
        self.assertEqual(matrix[3:], [{
            "suite": "targeted", "clear_db": "0", "slot": "changed-1",
            "specs": " ".join(path.removeprefix("frontend/web/") for path in fixtures),
        }])
        for changed in ([helper], [helper, f"{E2E}/removed.spec.ts"]):
            with self.subTest(changed=changed):
                self.assert_shards(self.plan_changed(changed, sources), "p0", "0")

    def test_batched_explicit_specs_keep_complete_p0_and_unique_targeted_jobs(self):
        specs = [f"{E2E}/fixture-{index:02}.spec.ts" for index in range(52)]
        matrix = self.plan_changed([*specs, specs[0], f"{E2E}/deleted.spec.ts"],
                                   {path: "// @dev-fixture\n" for path in specs})
        self.assert_shards(matrix[:3], "p0", "0")
        batches = matrix[3:]
        self.assertEqual([batch["slot"] for batch in batches], ["changed-1", "changed-2", "changed-3"])
        self.assertEqual([len(batch["specs"].split()) for batch in batches], [25, 25, 2])
        self.assertEqual([path for batch in batches for path in batch["specs"].split()],
                         [path.removeprefix("frontend/web/") for path in specs])
        self.assertTrue(all(batch["suite"] == "targeted" and batch["clear_db"] == "0"
                            and "shard" not in batch for batch in batches))
        identities = [(entry["suite"], entry["slot"]) for entry in matrix]
        self.assertEqual(len(identities), len(set(identities)))

    def test_special_pretenant_branch_retains_additional_lane(self):
        matrix = self.plan(branch=PRETENANT)
        self.assert_shards(matrix[:3], "p0", "0")
        self.assertEqual(matrix[3:], [{"suite": "pretenant", "clear_db": "1"}])

    def test_main_retains_complete_suite(self):
        self.assert_shards(self.plan("push"), "full", "1", count=6)

    def test_explicit_run_retains_selected_suite(self):
        self.assert_shards(self.plan("workflow_dispatch", suite="full", clear_db=True),
                           "full", "1", count=6)
        self.assertEqual(self.plan("workflow_dispatch", suite="targeted", specs="a.spec.ts"),
                         [{"suite": "targeted", "clear_db": "0", "specs": "a.spec.ts"}])
        with self.assertRaises(SystemExit):
            self.plan("workflow_dispatch", suite="targeted")

    def test_supplemental_configs_do_not_override_other_planning_paths(self):
        fallback = [{"suite": "targeted", "clear_db": "0", "slot": "changed-1",
                     "specs": "tests/e2e/fixture.spec.ts"}]
        cases = [
            ("pull_request", {}, "tests/e2e/selected.spec.ts"),
            ("pull_request", {"labels": ["e2e:release"]}, ""),
            ("pull_request", {"branch": PRETENANT}, ""),
            ("push", {}, ""),
            ("workflow_dispatch", {"suite": "p0"}, ""),
            ("workflow_dispatch", {"suite": "full", "clear_db": True}, ""),
        ]
        for event, options, specs in cases:
            with self.subTest(event=event, options=options):
                self.assertEqual(
                    self.plan(event, **options, targets={"specs": specs, "fallback_configs": fallback}),
                    self.plan(event, **options, targets={"specs": specs}))


if __name__ == "__main__":
    unittest.main()
