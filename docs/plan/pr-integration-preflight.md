# Local PR integration preflight

Run from the repository root with Python 3.10+ and Git 2.43+. The script operates on committed Git objects. It uses a temporary object directory for the cumulative merge, disables lazy fetches and leaves the working tree, index, refs and original object database untouched.

## Before publishing

Refresh local main and every open head, including drafts, using the normal repository fetch process. Supply the dependency plan JSON or refresh the inventory with GitHub CLI. Check the export covers every open PR. For a fork, ensure the PR commit is already available locally.

```sh
gh pr list --state open --limit 1000 \
  --json number,headRefName,headRefOid,baseRefName,baseRefOid,isDraft > /tmp/open-prs.json
base=$(git rev-parse origin/main)
python3 -B scripts/pr-integration-preflight.py --base origin/main \
  --snapshot /tmp/open-prs.json --expect-base "$base" HEAD
```

Replace `HEAD` with ordered local revisions or quoted PR numbers such as `'#139' '#141'` to rehearse siblings. Only the listed tips enter the merge. After resolving a conflict locally, pass the committed integration tip. Check `included` on each intended predecessor and confirm any deliberately ported patches separately. Refresh the inventory and rerun against the same expected base immediately before publishing. The dependency manifest supplies its own `baseline.sha` unless overridden. Without `--snapshot`, only the selected Git tips are checked.

## Reading the JSON

- Review `overlap`, each PR's actual target, merge base and changed paths. Assign one owner per shared file. Overlap alone is advisory, including for unrelated drafts.
- The first conflict stops the cumulative merge. Remaining tips still appear in the path report. A successful rehearsal returns the proposed `tree` hash. Compare it with the tree tested by CI and repeat whenever an input changes.
- The checks cover stale expected bases, generated version pins, append-only migration IDs and lost explicit web test registrations. Added literal Axum routes and frontend dependencies are review hints. Continue to run the canonical release, schema, build and test suites.
- Exit codes are `0` for no blocking finding, `1` for a detected integration issue and `2` for unavailable or invalid input. Missing objects require a refreshed local checkout.

Run isolated regression tests with `python3 -B -m unittest scripts/tests/test_pr_integration_preflight.py`.
