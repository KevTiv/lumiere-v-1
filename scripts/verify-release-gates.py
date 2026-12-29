#!/usr/bin/env python3
"""Verify that the required CircleCI gate jobs passed for an exact main revision.

Used by manual production releases right before production writes, so a revision
with a failed, missing, running, or partial validation can never deploy.
Automatic releases run in the validating pipeline and require the gates there.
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
from typing import Any, Callable, Iterator

GATES = ("ci-gate", "e2e-gate")
WORKFLOW = "validate"
MAX_PIPELINE_PAGES = 50
WAITING = {"blocked", "not_running", "on_hold", "queued", "running", "retried"}
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
Fetch = Callable[[str], dict[str, Any]]


def circleci(token: str, api_base: str = "https://circleci.com/api/v2") -> Fetch:
    def fetch(path: str) -> dict[str, Any]:
        request = urllib.request.Request(
            api_base + path,
            headers={"Accept": "application/json", "Circle-Token": token,
                     "User-Agent": "lumiere-release-gate"})
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
        if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
            raise ValueError(f"Unexpected CircleCI response for {path}")
        return payload
    return fetch


def items(fetch: Fetch, path: str, max_pages: int = MAX_PIPELINE_PAGES) -> Iterator[dict[str, Any]]:
    token = None
    for _ in range(max_pages):
        separator = "&" if "?" in path else "?"
        page = fetch(path + (f"{separator}page-token={urllib.parse.quote(token)}" if token else ""))
        yield from page["items"]
        token = page.get("next_page_token")
        if not token:
            return


def find_workflow(fetch: Fetch, project: str, sha: str, branch: str) -> dict[str, Any] | None:
    """The newest validation of exactly this commit on this branch."""
    path = f"/project/{project}/pipeline?branch={urllib.parse.quote(branch, safe='')}"
    for pipeline in items(fetch, path):
        vcs = pipeline.get("vcs") or {}
        if vcs.get("revision") != sha or vcs.get("branch") != branch:
            continue
        workflows = [workflow for workflow in items(fetch, f"/pipeline/{pipeline['id']}/workflow")
                     if workflow.get("name") == WORKFLOW]
        # Pipelines are listed newest first. A rerun adds a workflow to its
        # pipeline. Release and E2E-only pipelines have no such workflow.
        if workflows:
            return max(workflows, key=lambda workflow: str(workflow.get("created_at") or ""))
    return None


def evaluate_gates(fetch: Fetch, *, project: str, sha: str, branch: str) -> dict[str, Any]:
    """Return {"state": ready|waiting|blocked, "ready", "gates", "summary", ...}."""
    workflow = find_workflow(fetch, project, sha, branch)
    jobs = {} if workflow is None else {
        job["name"]: job for job in items(fetch, f"/workflow/{workflow['id']}/job")}
    gates = []
    for name in GATES:
        status = str((jobs.get(name) or {}).get("status") or "missing")
        if status == "success":
            state, reason = "passed", f"{name} succeeded on {sha}"
        elif workflow is None:
            state, reason = "waiting", f"{name} has no {WORKFLOW} run on {branch} for {sha}"
        elif status in WAITING and workflow.get("status") in {"running", "on_hold"}:
            state, reason = "waiting", f"{name} is {status} on {sha}"
        else:
            # A gate stays blocked when a job it requires has failed.
            state, reason = "blocked", f"{name} is {status} in a {workflow.get('status')} workflow on {sha}"
        gates.append({"gate": name, "state": state, "status": status, "reason": reason})

    states = {gate["state"] for gate in gates}
    state = "blocked" if "blocked" in states else "waiting" if "waiting" in states else "ready"
    summary = (f"All required release gates ({', '.join(GATES)}) succeeded for {sha}."
               if state == "ready"
               else "; ".join(gate["reason"] for gate in gates if gate["state"] != "passed"))
    return {"state": state, "ready": state == "ready", "sha": sha, "branch": branch,
            "workflow": workflow and workflow["id"], "gates": gates, "summary": summary}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default=os.environ.get("CIRCLE_PROJECT_SLUG"),
                        help="CircleCI project slug (default: CIRCLE_PROJECT_SLUG)")
    parser.add_argument("--sha", required=True, help="40-character lowercase commit SHA")
    parser.add_argument("--branch", default="main")
    parser.add_argument("--summary", type=Path, help="append a Markdown summary to this file")
    args = parser.parse_args(argv)

    if not SHA_RE.match(args.sha):
        print(f"Invalid release SHA: {args.sha}", file=sys.stderr)
        return 2
    token = os.environ.get("CIRCLECI_API_TOKEN")
    if not args.project or not token:
        print("CIRCLE_PROJECT_SLUG and CIRCLECI_API_TOKEN are required to verify release gates",
              file=sys.stderr)
        return 2
    try:
        evaluation = evaluate_gates(circleci(token), project=args.project, sha=args.sha,
                                    branch=args.branch)
    except (urllib.error.URLError, ValueError, KeyError) as error:
        print(f"Failed to query CircleCI gates: {error}", file=sys.stderr)
        return 1

    print(json.dumps(evaluation, indent=2))
    if args.summary:
        lines = [f"### Release gate check for `{args.sha}` (`{args.branch}`)", "",
                 f"**Result:** `{evaluation['state']}` — {evaluation['summary']}", ""]
        with args.summary.open("a", encoding="utf-8") as summary:
            summary.write("\n".join(lines) + "\n")
    if not evaluation["ready"]:
        print(f"Release gate blocked: {evaluation['summary']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
