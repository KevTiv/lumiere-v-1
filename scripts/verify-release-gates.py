#!/usr/bin/env python3
"""Verify that all required GitHub Actions workflows succeeded for an exact revision.

Used by Release main to Railway (wait-ready mode) and Release Railway stack
(enforce mode, right before production writes) so a passing CI build with a
failed, missing, in-progress, or stale-SHA browser E2E run can never deploy.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_WORKFLOWS = ("ci.yml", "e2e-smoke.yml")
IN_PROGRESS_STATUSES = {
    "queued",
    "in_progress",
    "waiting",
    "requested",
    "pending",
}
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def fetch_workflow_runs(
    repo: str,
    workflow: str,
    sha: str,
    branch: str,
    token: str,
    api_base: str = "https://api.github.com",
) -> list[dict[str, Any]]:
    query = urllib.parse.urlencode(
        {
            "head_sha": sha,
            "branch": branch,
            "event": "push",
            "per_page": "50",
        }
    )
    url = (
        f"{api_base.rstrip('/')}/repos/{repo}/actions/workflows/"
        f"{urllib.parse.quote(workflow, safe='')}/runs?{query}"
    )
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "lumiere-release-gate",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        payload = json.loads(response.read().decode("utf-8"))
    runs = payload.get("workflow_runs")
    if not isinstance(runs, list):
        raise ValueError(f"Unexpected GitHub Actions response for {workflow}")
    return runs


def select_latest_matching_run(
    runs: list[dict[str, Any]],
    *,
    repo: str,
    sha: str,
    branch: str,
    event: str = "push",
) -> dict[str, Any] | None:
    """Filter strictly to the exact commit, branch, event, and repository."""
    matched: list[dict[str, Any]] = []
    for run in runs:
        if not isinstance(run, dict):
            continue
        if run.get("head_sha") != sha:
            continue
        if run.get("head_branch") != branch:
            continue
        if run.get("event") != event:
            continue
        head_repo = run.get("head_repository")
        if isinstance(head_repo, dict):
            full_name = head_repo.get("full_name")
            if full_name and full_name != repo:
                continue
        matched.append(run)
    if not matched:
        return None
    matched.sort(
        key=lambda r: (
            int(r.get("run_number") or 0),
            str(r.get("created_at") or ""),
            int(r.get("id") or 0),
        ),
        reverse=True,
    )
    return matched[0]


def evaluate_gates(
    runs_by_workflow: dict[str, list[dict[str, Any]]],
    *,
    repo: str,
    sha: str,
    branch: str,
    workflows: tuple[str, ...] = DEFAULT_WORKFLOWS,
) -> dict[str, Any]:
    """Evaluate exact-revision workflow gate readiness.

    Returns:
      {
        "state": "ready" | "waiting" | "blocked",
        "ready": bool,
        "sha": str,
        "branch": str,
        "workflows": [
          {"workflow": str, "state": "passed" | "waiting" | "blocked", ...}
        ],
        "summary": str,
      }
    """
    results: list[dict[str, Any]] = []
    any_blocked = False
    any_waiting = False

    for workflow in workflows:
        runs = runs_by_workflow.get(workflow, [])
        latest = select_latest_matching_run(
            runs, repo=repo, sha=sha, branch=branch
        )
        if latest is None:
            any_waiting = True
            results.append(
                {
                    "workflow": workflow,
                    "state": "missing",
                    "status": "missing",
                    "conclusion": None,
                    "run_id": None,
                    "html_url": None,
                    "reason": f"{workflow} has no push run on {branch} for {sha}",
                }
            )
            continue

        status = str(latest.get("status") or "")
        conclusion = latest.get("conclusion")
        run_id = latest.get("id")
        html_url = latest.get("html_url")

        if status == "completed" and conclusion == "success":
            results.append(
                {
                    "workflow": workflow,
                    "state": "passed",
                    "status": status,
                    "conclusion": conclusion,
                    "run_id": run_id,
                    "html_url": html_url,
                    "reason": f"{workflow} succeeded on {sha}",
                }
            )
        elif status in IN_PROGRESS_STATUSES or (status != "completed" and conclusion is None):
            any_waiting = True
            results.append(
                {
                    "workflow": workflow,
                    "state": "waiting",
                    "status": status,
                    "conclusion": conclusion,
                    "run_id": run_id,
                    "html_url": html_url,
                    "reason": f"{workflow} is {status or 'pending'} on {sha}",
                }
            )
        else:
            any_blocked = True
            results.append(
                {
                    "workflow": workflow,
                    "state": "blocked",
                    "status": status,
                    "conclusion": conclusion,
                    "run_id": run_id,
                    "html_url": html_url,
                    "reason": f"{workflow} concluded {conclusion or status} on {sha}",
                }
            )

    if any_blocked:
        state = "blocked"
    elif any_waiting:
        state = "waiting"
    else:
        state = "ready"

    reasons = [item["reason"] for item in results if item["state"] != "passed"]
    summary = (
        f"All required release gates ({', '.join(workflows)}) succeeded for {sha}."
        if state == "ready"
        else "; ".join(reasons)
    )
    return {
        "state": state,
        "ready": state == "ready",
        "sha": sha,
        "branch": branch,
        "workflows": results,
        "summary": summary,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify exact-commit CI and E2E release gates before deployment."
    )
    parser.add_argument("--repo", required=True, help="owner/name repository")
    parser.add_argument("--sha", required=True, help="40-character lowercase commit SHA")
    parser.add_argument("--branch", default="main", help="required branch (default: main)")
    parser.add_argument(
        "--workflow",
        action="append",
        dest="workflows",
        help="workflow filename to require (repeatable; defaults to ci.yml and e2e-smoke.yml)",
    )
    parser.add_argument(
        "--mode",
        choices=("wait-ready", "enforce"),
        default="enforce",
        help="wait-ready exits 0 with ready=false when waiting/blocked; enforce exits 1 unless ready",
    )
    parser.add_argument("--api-base", default=os.environ.get("GITHUB_API_URL", "https://api.github.com"))
    parser.add_argument(
        "--fixture-json",
        type=Path,
        help="optional JSON file mapping workflow filename -> list of workflow_run objects (for tests)",
    )
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--github-step-summary", type=Path)
    args = parser.parse_args(argv)

    if not SHA_RE.match(args.sha):
        print(f"Invalid release SHA: {args.sha}", file=sys.stderr)
        return 2

    workflows = tuple(args.workflows) if args.workflows else DEFAULT_WORKFLOWS

    if args.fixture_json:
        raw = json.loads(args.fixture_json.read_text(encoding="utf-8"))
        runs_by_workflow = {wf: raw.get(wf, []) for wf in workflows}
    else:
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
        if not token:
            print("GH_TOKEN or GITHUB_TOKEN is required to query workflow runs", file=sys.stderr)
            return 2
        runs_by_workflow = {}
        try:
            for wf in workflows:
                runs_by_workflow[wf] = fetch_workflow_runs(
                    args.repo, wf, args.sha, args.branch, token, args.api_base
                )
        except (urllib.error.URLError, ValueError) as exc:
            print(f"Failed to query GitHub Actions gates: {exc}", file=sys.stderr)
            return 1

    evaluation = evaluate_gates(
        runs_by_workflow,
        repo=args.repo,
        sha=args.sha,
        branch=args.branch,
        workflows=workflows,
    )

    print(json.dumps(evaluation, indent=2))

    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as out:
            out.write(f"ready={'true' if evaluation['ready'] else 'false'}\n")
            out.write(f"state={evaluation['state']}\n")

    if args.github_step_summary:
        lines = [
            f"### Release gate check for `{args.sha}` (`{args.branch}`)",
            "",
            f"**Result:** `{evaluation['state']}` — {evaluation['summary']}",
            "",
            "| Workflow | State | Status | Conclusion | Run |",
            "| --- | --- | --- | --- | --- |",
        ]
        for item in evaluation["workflows"]:
            run_cell = f"[{item['run_id']}]({item['html_url']})" if item["run_id"] and item["html_url"] else "—"
            lines.append(
                f"| `{item['workflow']}` | `{item['state']}` | `{item['status']}` | `{item['conclusion'] or '—'}` | {run_cell} |"
            )
        lines.append("")
        with args.github_step_summary.open("a", encoding="utf-8") as summary:
            summary.write("\n".join(lines) + "\n")

    if args.mode == "enforce" and not evaluation["ready"]:
        print(f"Release gate blocked: {evaluation['summary']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
