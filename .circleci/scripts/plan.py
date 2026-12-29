#!/usr/bin/env python3
"""Plan a CircleCI pipeline: select jobs from pipeline.yml and continue with them.

    plan.py --output DIR     write the pruned configuration and its parameters
    plan.py --continue DIR   submit them as this pipeline's continuation

Selection is conservative. Whatever cannot be determined (no base commit, a
failed diff) selects everything; only recognized independent edits skip jobs.
"""

from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / ".circleci/pipeline.yml"
REPOSITORY = "KevTiv/lumiere-v-1"
SHA = re.compile(r"[0-9a-f]{40}")
PRETENANT_BRANCH = "codex/base05-pretenant-integrated-certification"

ALWAYS = {"scope-checks", "sandbox-controller", "ci-gate", "e2e-gate"}
DOMAIN_JOBS = {
    "run_contracts": {"stdb-check", "contracts-module", "contracts-drift"},
    "run_rust": {"rust"},
    "run_frontend": {"frontend", "frontend-browser", "frontend-typecheck"},
    "run_pdf": {"owner-report-pdf"},
}
E2E_JOBS = {"e2e-module", "e2e-api", "e2e-build", "e2e-smoke"}
LIFECYCLE_JOBS = {"guide-lifecycle", "assistant-history"}
RELEASE_JOBS = {
    "release-production-module", "release-image-stdb-publisher", "release-image-rust-runtime",
    "release-image-web", "release-image-api-gateway", "release-image-chromium-worker",
    "release-main",
}

CI = ".circleci/**"
SEMANTIC_INDEX = (
    CI, "ai-gateway/**", "Cargo.toml", "Cargo.lock",
    "frontend/packages/erp-shared/src/ai-skill-harness-schemas.ts",
    "frontend/web/app/api/ai/_lib/indexing-gates*",
    "frontend/web/app/api/ai/context/document/**",
    "frontend/web/app/api/ai/context/ingest/**",
    "frontend/web/app/api/ai/context/search/**",
    "frontend/packages/query-hooks/src/hooks/ai-memory.ts",
    "frontend/packages/ui/src/settings/ai-settings.tsx",
    "frontend/web/package.json", "frontend/pnpm-lock.yaml",
)
EDGE_IMAGES = (
    CI, "frontend/**", "infra/kong/**", "scripts/tests/test_kong*.py", "docker-compose.yml",
    "chromium-worker/**", ".dockerignore",
)
PUBLISHER_IMAGE = (
    CI, "spacetimedb/**", "crates/presentation-core/**", "crates/policy-core/**",
    "crates/file-inspection/**", "crates/report-schedule/**",
    "lumiere-codegen/storage-policy-manifest.json", "crates/stdb-auth/assets/resource_registry.json",
    "scripts/railway-publish-spacetimedb.sh", "scripts/verify-stdb-publisher-image.sh",
    "scripts/test-stdb-production-upgrade.py", "scripts/tests/fixtures/stdb-production-upgrade/**",
    "Dockerfile.spacetimedb-publisher-artifact",
)
# Independent checks, run when a matching path changes.
PATH_JOBS = {
    "frontend-i18n": (CI, "frontend/**"),
    "params-cohesion": (
        CI, "spacetimedb/src/**", "crates/stdb-auth/assets/resource_registry.json",
        "lumiere-codegen/**", "frontend/web/lib/**", "frontend/packages/erp-shared/src/**",
        "frontend/packages/stdb/src/generated/query-registry.ts",
        "scripts/check-params-mapper-coverage.ts",
    ),
    "semantic-index-q0": SEMANTIC_INDEX,
    "semantic-index-frontend": SEMANTIC_INDEX,
}
# The same, before merging only: main builds and publishes the images instead.
PULL_REQUEST_PATH_JOBS = {
    "storage-operator": (CI, "scripts/p7/**", "api-server/src/cold_tier/**"),
    "stdb-recovery-drill": (
        CI, "Dockerfile.spacetimedb-recovery", "infra/spacetimedb/**", "scripts/railway-stdb-*",
        "scripts/tests/*stdb*recovery*", "scripts/tests/*stdb*restore*",
        "scripts/tests/*stdb*supervisor*", "scripts/tests/fixtures/stdb-production-upgrade/**",
    ),
    "check-image-web": EDGE_IMAGES,
    "check-image-api-gateway": EDGE_IMAGES,
    "check-image-chromium-worker": EDGE_IMAGES,
    "check-production-module": PUBLISHER_IMAGE,
    "check-image-stdb-publisher": PUBLISHER_IMAGE,
    "check-image-rust-runtime": (
        CI, "Cargo.lock", "Cargo.toml", "api-server/**", "ai-gateway/**", "erp-skills/**",
        "crates/**", "scripts/prepare-vendored-contracts-rust.sh", "scripts/sync-directory.py",
        "scripts/lumiere-runtime-entrypoint.sh", "scripts/workbook-extract.py",
        "scripts/workbook-writeback.py", "scripts/tests/test_workbook_extract.py",
        "scripts/tests/test_workbook_writeback.py", "scripts/tests/lumiere-runtime-entrypoint.test.sh",
        "scripts/tests/rust-runtime-image-contract.test.sh", "Makefile",
        "release-compatibility-manifest.json", "lumiere-codegen/**", "iot-gateway/**", "vendor/**",
        ".dockerignore", "Dockerfile.rust-runtime",
    ),
}
MANUAL_JOBS = {
    "e2e": {"e2e-gate", *E2E_JOBS, *LIFECYCLE_JOBS},
    "publish-recovery-image": {"stdb-recovery-drill", "image-spacetimedb-recovery"},
    "release-contracts": {"contracts-module", "release-contracts"},
    "release-stack": {"release-stack"},
    "release-web": {"release-web"},
}


def script(name: str):
    """Load a hyphenated module from scripts/."""
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / f"scripts/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def matches(patterns: tuple[str, ...], paths: list[str]) -> bool:
    """`**` crosses directories, `*` does not."""
    expressions = [
        re.compile(re.escape(pattern).replace(r"\*\*", ".*").replace(r"\*", "[^/]*"))
        for pattern in patterns
    ]
    return any(expression.fullmatch(path) for expression in expressions for path in paths)


# --- Change detection -------------------------------------------------------

def find_pull_request(branch: str) -> dict:
    """The open pull request for this branch, or {} when there is none."""
    query = urllib.parse.urlencode({"state": "open", "head": f"{REPOSITORY.split('/')[0]}:{branch}"})
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "lumiere-ci-plan"}
    token = os.environ.get("PLAN_GITHUB_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(
        f"https://api.github.com/repos/{REPOSITORY}/pulls?{query}", headers=headers)
    with urllib.request.urlopen(request, timeout=30) as response:
        pulls = json.load(response)
    return pulls[0] if pulls else {}


def pull_request_context(branch: str, head: str) -> dict:
    base, labels = "", []
    try:
        pull = find_pull_request(branch)
        if pull:
            base, labels = pull["base"]["sha"], [label["name"] for label in pull["labels"]]
        else:
            print(f"No open pull request for {branch}; comparing with main.")
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"WARNING: cannot read the pull request ({error}); comparing with main "
              "and ignoring e2e:* labels.", file=sys.stderr)
    try:
        if base:
            try:
                git("cat-file", "-e", f"{base}^{{commit}}")
            except subprocess.CalledProcessError:
                git("fetch", "--no-tags", "origin", base)
        else:
            base = git("rev-parse", "origin/main")
        merge_base = git("merge-base", base, head)
    except subprocess.CalledProcessError:
        base, merge_base = git("rev-parse", "origin/main"), ""
    return {"event": "pull_request", "base": base, "diff_base": merge_base, "labels": labels}


def push_context(previous: str, head: str) -> dict:
    usable = bool(SHA.fullmatch(previous)) and previous != head and subprocess.run(
        ["git", "merge-base", "--is-ancestor", previous, head],
        cwd=ROOT, stderr=subprocess.DEVNULL).returncode == 0
    # Without the previous main commit, validate everything.
    return {"event": "push", "base": previous if usable else git("rev-parse", f"{head}^1"),
            "diff_base": previous if usable else "", "labels": []}


def changed_paths(diff_base: str, head: str) -> list[str] | None:
    """Changed paths, or None when unknown."""
    if not diff_base:
        return None
    output = git("diff", "--name-only", "-z", "--no-renames", diff_base, head)
    return [path for path in output.split("\0") if path]


# --- Selection --------------------------------------------------------------

def select_automatic(changed: list[str] | None, event: str) -> tuple[set[str], dict[str, str]]:
    scoper = script("ci-change-scope")
    scope = (scoper.scope(scoper.DOMAINS, "unknown base; full validation")
             if changed is None else scoper.classify_paths(changed))
    jobs = set(ALWAYS)
    for domain, names in DOMAIN_JOBS.items():
        if scope[domain] == "true":
            jobs |= names

    if changed is None or script("guide-lifecycle-scope").guide_relevant(changed):
        jobs.add("guide-lifecycle")
    if changed is None or script("assistant-history-scope").history_relevant(changed):
        jobs.add("assistant-history")
    # Both lifecycle jobs consume the E2E build.
    if scope["run_e2e"] == "true" or jobs & LIFECYCLE_JOBS:
        jobs |= E2E_JOBS

    path_jobs = dict(PATH_JOBS)
    if event == "pull_request":
        path_jobs |= PULL_REQUEST_PATH_JOBS
    jobs |= {name for name, patterns in path_jobs.items()
             if changed is None or matches(patterns, changed)}
    if event == "push":
        jobs |= {"params-cohesion", *RELEASE_JOBS}
    return jobs, scope


def shards(suite: str, clear_db: str) -> list[dict]:
    # The complete suite needs more partitions than the bounded P0 lane so
    # long serial lifecycles cannot starve later test files.
    count = 6 if suite == "full" else 3
    return [{"suite": suite, "clear_db": clear_db, "shard": f"{index}/{count}", "slot": str(index)}
            for index in range(1, count + 1)]


def e2e_configs(event: str, *, branch: str = "", labels: list[str] = (), targets: dict | None = None,
                suite: str = "p0", specs: str = "", clear_db: bool = False) -> list[dict]:
    """Browser lanes for this event. Each gets its own database, API and seed data.

    Pull requests run only the specs they add or edit, plus specs importing an
    edited helper. Those labelled e2e:full, and those that select no spec, run
    the complete P0 suite. Release candidates labelled e2e:release and pushes
    to main run every test.
    """
    if event == "push":
        return shards("full", "1")
    if event == "pull_request":
        if "e2e:release" in labels:
            return shards("full", "1")
        if branch == PRETENANT_BRANCH:
            return [*shards("p0", "0"), {"suite": "pretenant", "clear_db": "1"}]
        targets = {} if "e2e:full" in labels else targets or {}
        if targets.get("specs"):
            return [{"suite": "targeted", "clear_db": "0", "specs": targets["specs"]}]
        # Broad helper changes retain P0 plus explicitly changed fixtures.
        return [*shards("p0", "0"), *targets.get("fallback_configs", [])]
    if event == "workflow_dispatch":
        database = "1" if clear_db else "0"
        if suite != "targeted":
            return shards(suite, database)
        if not specs.strip():
            raise SystemExit("e2e-suite=targeted requires e2e-specs")
        return [{"suite": suite, "clear_db": database, "specs": specs}]
    raise SystemExit(f"Unsupported event: {event}")


def balance(configs: list[dict]) -> list[dict]:
    balancer = script("ci-playwright-shards")
    baseline = json.loads((ROOT / "scripts/playwright-test-durations.json").read_text(encoding="utf-8"))
    if baseline.get("version") != 1:
        raise SystemExit("unsupported duration baseline")
    return balancer.balance(configs, balancer.discover(ROOT), baseline["files"])


def check_manual(action: str, branch: str, release_sha: str, environment: str) -> None:
    """Refuse a release this pipeline must not perform. Contexts enforce it again."""
    production = action in {"release-web", "publish-recovery-image"} or (
        action == "release-stack" and environment == "production")
    if production and branch != "main":
        raise SystemExit(f"{action} for production must be triggered on main, not {branch!r}")
    if action in {"release-stack", "release-web"} and not SHA.fullmatch(release_sha):
        raise SystemExit("release-sha must be a lowercase full 40-character commit SHA")


# --- Rendering --------------------------------------------------------------

def entry(item: str | dict) -> tuple[str, str, dict]:
    """(workflow job name, job definition, options) of one workflow entry."""
    if isinstance(item, str):
        return item, item, {}
    ((job, options),) = item.items()
    return options.get("name", job), job, options


def render(catalog: dict, selected: set[str], *, workflow: str, lanes: list[dict] = (),
           environment: str = "production") -> dict:
    items = catalog["workflows"]["catalog"]["jobs"]
    known = {entry(item)[0] for item in items}
    if selected - known:
        raise SystemExit(f"unknown jobs selected: {sorted(selected - known)}")

    kept, definitions = [], set()
    for item in items:
        name, job, options = entry(item)
        if name not in selected:
            continue
        options = dict(options)
        requires = [required for required in options.pop("requires", []) if required in selected]
        if requires:
            options["requires"] = requires
        if name == "release-stack":
            options["context"] = f"railway-{environment}"
            options["serial-group"] = (
                f"<< pipeline.project.slug >>/railway-stack-{environment}")
        kept.append({job: options} if options else job)
        definitions.add(job)

    jobs = {name: job for name, job in catalog["jobs"].items() if name in definitions}
    if "e2e-smoke" in jobs:
        encoded = base64.b64encode(json.dumps(lanes, separators=(",", ":")).encode()).decode()
        smoke = jobs["e2e-smoke"]
        jobs["e2e-smoke"] = {**smoke, "parallelism": len(lanes), "environment": {
            **smoke["environment"], "E2E_CONFIGS_BASE64": encoded}}
    if "e2e-evidence" in jobs:
        jobs["e2e-evidence"] = {**jobs["e2e-evidence"], "environment": {
            "E2E_FULL_PARTITIONS": str(full_partitions(lanes))}}
    return {**catalog, "jobs": jobs, "workflows": {workflow: {"jobs": kept}}}


def full_partitions(lanes: list[dict]) -> int:
    return sum(lane["suite"] == "full" for lane in lanes)


class Dumper(yaml.SafeDumper):
    def ignore_aliases(self, data):
        return True


Dumper.add_representer(str, lambda dumper, value: dumper.represent_scalar(
    "tag:yaml.org,2002:str", value, style="|" if "\n" in value else None))


def dump(config: dict) -> str:
    return yaml.dump(config, Dumper=Dumper, sort_keys=False, width=10**6, allow_unicode=True)


# --- Commands ---------------------------------------------------------------

def plan(environ: dict[str, str], output: Path) -> None:
    head = git("rev-parse", "HEAD")
    branch = environ.get("CIRCLE_BRANCH", "")
    action = environ.get("CI_ACTION") or "auto"
    release_environment = environ.get("CI_RELEASE_ENVIRONMENT") or "production"
    scope, changed, targets = {}, None, None

    if action == "auto":
        context = (push_context(environ.get("CI_BASE_REVISION", ""), head)
                   if branch == "main" else pull_request_context(branch, head))
        changed = changed_paths(context["diff_base"], head)
        selected, scope = select_automatic(changed, context["event"])
        if context["event"] == "pull_request" and changed is not None:
            selector = script("ci-e2e-targets")
            targets = selector.plan_targets(changed, selector.e2e_sources(ROOT))
    else:
        context = {"event": "workflow_dispatch", "base": "", "labels": []}
        check_manual(action, branch, environ.get("CI_RELEASE_SHA", ""), release_environment)
        selected = set(MANUAL_JOBS[action])

    lanes = []
    if "e2e-smoke" in selected:
        lanes = balance(e2e_configs(
            context["event"], branch=branch, labels=context["labels"], targets=targets,
            suite=environ.get("CI_E2E_SUITE") or "p0", specs=environ.get("CI_E2E_SPECS", ""),
            clear_db=environ.get("CI_E2E_CLEAR_DB") == "true"))
        if full_partitions(lanes):
            selected.add("e2e-evidence")

    catalog = yaml.safe_load(CATALOG.read_text(encoding="utf-8"))
    config = render(catalog, selected, workflow="validate" if action == "auto" else action,
                    lanes=lanes, environment=release_environment)
    summary = {
        "action": action, "event": context["event"], "head": head, "base": context["base"],
        "labels": context["labels"], "scope": scope,
        "changed": "unknown" if changed is None else len(changed),
        "jobs": sorted(selected), "e2e_lanes": lanes,
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / "config.yml").write_text(dump(config), encoding="utf-8")
    (output / "parameters.json").write_text(json.dumps(
        {"event-name": context["event"], "base-sha": context["base"]}), encoding="utf-8")
    (output / "plan.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in summary.items() if key != "e2e_lanes"}, indent=2))
    for lane in lanes:
        print(f"{lane['suite']} {lane.get('shard', '')}: {lane.get('file_count', 'selected')} files, "
              f"{lane.get('estimated_ms', 0) / 60_000:.1f} estimated minutes")


def continue_pipeline(directory: Path) -> None:
    body = json.dumps({
        "continuation-key": os.environ["CIRCLE_CONTINUATION_KEY"],
        "configuration": (directory / "config.yml").read_text(encoding="utf-8"),
        "parameters": json.loads((directory / "parameters.json").read_text(encoding="utf-8")),
    }).encode()
    request = urllib.request.Request(
        "https://circleci.com/api/v2/pipeline/continue", data=body, method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json",
                 "User-Agent": "lumiere-ci-plan"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            print(response.read().decode())
    except urllib.error.HTTPError as error:
        raise SystemExit(f"CircleCI rejected the continuation: {error.code} {error.read().decode()}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--output", type=Path)
    command.add_argument("--continue", dest="directory", type=Path)
    args = parser.parse_args()
    if args.output:
        plan(dict(os.environ), args.output)
    else:
        continue_pipeline(args.directory)


if __name__ == "__main__":
    main()
