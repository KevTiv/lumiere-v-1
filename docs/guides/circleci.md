# CircleCI setup and operation

CircleCI runs CI, browser tests, image builds and Railway releases. One job
stays on GitHub Actions: the nightly grounded-chat acceptance
(`.github/workflows/grounded-chat-nightly.yml`), because the production API only
accepts GitHub identity tokens issued to exactly that workflow.

## How a pipeline runs

1. `.circleci/config.yml` starts one small `plan` job.
2. `.circleci/scripts/plan.py` compares the commit with the pull request base
   (or the previous `main` commit) and selects jobs. It runs everything when
   it cannot determine what changed.
3. It continues with `.circleci/pipeline.yml` reduced to those jobs. The plan,
   including the final configuration, is an artifact of the `plan` job.

`ci-gate` and `e2e-gate` start only after every selected job they cover has
passed. Require `ci/circleci: ci-gate` and `ci/circleci: e2e-gate` in branch
protection. Pull requests test the head commit; `scope-checks` separately
rehearses the merge into the base branch.

Labels `e2e:full` and `e2e:release` choose the browser suite. Changing a label
does not start a pipeline; rerun the workflow **from the start of the `setup`
workflow** or push again.

On `main`, the same pipeline continues with the release after both gates pass:
production module and images, then the ordered Railway release. A newer `main`
commit makes an older release stop before it writes to production.

## One-time project setup

Until these exist, checks run but releases fail before changing anything.

**Project settings**

- Advanced: enable dynamic configuration (setup workflows) and auto-cancel
  redundant workflows. CircleCI never auto-cancels the default branch.
- Advanced: "Only build pull requests" avoids running branches without one.
- Keep "Pass secrets to builds from forked pull requests" off.
- Release and long test jobs need a plan whose job limit is above one hour.

**Project environment variables**

| Name | Purpose |
| --- | --- |
| `LUMIERE_ALPHA_FOUNDER_IDENTITIES` | Production admission policy; required for releases |
| `LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL` | Optional; unset denies |
| `LUMIERE_PERSISTENT_PLATFORM_OPERATOR` | Optional; unset denies |
| `PLAN_GITHUB_TOKEN` | Optional read-only token, raises the GitHub API limit for pull request lookups |

**Contexts.** Restrict the first three to `main` with an expression restriction
such as `pipeline.git.branch == "main"`.

| Context | Variables |
| --- | --- |
| `ghcr-publish` | `GHCR_USERNAME`, `GHCR_TOKEN` (`write:packages`) |
| `railway-production` | `RAILWAY_TOKEN`, `RAILWAY_API_READINESS_URL`, the other `RAILWAY_*_READINESS_URL` values, `RAILWAY_ENABLE_INTEGRATIONS`, `RAILWAY_ENABLE_OWNER_REPORTS`, `CIRCLECI_API_TOKEN` |
| `contracts-release` | `LUMIERE_CONTRACTS_PUBLISH_KEY` (base64-encoded private deploy key with write access to `lumiere-contracts`), `GITHUB_TOKEN` (contents write on this repository) |
| `railway-dev` | Same as `railway-production`; only for `release-environment: dev` |

`CIRCLECI_API_TOKEN` lets a manual release verify that both gates passed for the
exact commit. Images must stay publicly readable: Railway pulls them anonymously.

**Schedule.** Add a schedule trigger on `main` for Monday 08:00 UTC with
`action=e2e` and `e2e-suite=full`.

## Running something by hand

Use **Trigger Pipeline** with these parameters. Production actions are refused
on any branch other than `main`.

| `action` | Other parameters |
| --- | --- |
| `e2e` | `e2e-suite`, `e2e-specs` (for `targeted`), `e2e-clear-db` |
| `release-stack` | `release-sha`, `edge-readiness-url`; optional `release-environment`, `expected-region`, `rust-runtime-image`, `enable-ai`, `enable-integrations`, `enable-owner-reports`, `require-release-gates` |
| `release-web` | `release-sha` |
| `release-contracts` | optional `contracts-version`, `contracts-reason`; releases the head of the chosen branch |
| `publish-recovery-image` | none |

AI, integrations and owner reports are off by default in a manual stack release.
Set the ones production uses.

## Changing the pipeline

- Add a job to `pipeline.yml`, list it in the `catalog` workflow, and select it
  in `plan.py`. Trigger parameters are declared identically in both YAML files.
- Put shell code containing `<<` in `.circleci/scripts/`; CircleCI reads it as
  a parameter in YAML.
- `python3 -B -m unittest discover -s scripts/tests` checks the structure and
  the planner. To inspect a plan locally:

```sh
CIRCLE_BRANCH="$(git branch --show-current)" python3 .circleci/scripts/plan.py --output /tmp/plan
```
