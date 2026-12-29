#!/usr/bin/env python3
"""Select this container's lane from the E2E matrix the setup job planned.

Writes LANE_* exports to $BASH_ENV. Each parallel container runs one lane.
"""

import base64
import json
import os
import shlex

# Branches that carry one bounded run of the heavyweight aggregate reducers.
AGGREGATE_BRANCHES = {
    "E2E_RUN_INVENTORY_AGGREGATE": "claude/cov06n-scheduler-readback",
    "E2E_RUN_DOMAIN_AGGREGATES": "codex/fix-org-scoped-currency-fixtures",
}


def lane_environment(lane, event, branch):
    pull_request = event == "pull_request"
    first = lane["suite"] == "targeted" or lane.get("slot") == "1"
    balanced = lane.get("balanced") is True
    values = {
        "LANE_SUITE": lane["suite"],
        "LANE_NAME": f"{lane['suite']}-{lane.get('slot', '1')}",
        "LANE_FIRST": "1" if first else "0",
        "LANE_BALANCED": "1" if balanced else "0",
        "LANE_CLEAR_DB": lane["clear_db"],
        "LANE_SPECS": lane.get("specs", ""),
        # Balanced lanes list their files; Playwright must not shard them again.
        "LANE_SHARD": "" if balanced else lane.get("shard", ""),
        "LANE_PARTITION": lane.get("shard", "1/1"),
        "LANE_FIRST_SALE_FIXTURE": "1" if pull_request else "0",
    }
    for name, selected in AGGREGATE_BRANCHES.items():
        values[name] = "1" if pull_request and branch == selected and first else "0"
    return values


def main():
    lanes = json.loads(base64.b64decode(os.environ["E2E_CONFIGS_BASE64"]))
    total = int(os.environ.get("CIRCLE_NODE_TOTAL", "1"))
    if len(lanes) != total:
        raise SystemExit(f"planned {len(lanes)} lanes but {total} containers are running")
    lane = lanes[int(os.environ.get("CIRCLE_NODE_INDEX", "0"))]
    values = lane_environment(lane, os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF_NAME"])
    values["MATRIX_CONFIGS"] = json.dumps(lanes, separators=(",", ":"))
    with open(os.environ["BASH_ENV"], "a", encoding="utf-8") as output:
        for name, value in values.items():
            output.write(f"export {name}={shlex.quote(value)}\n")
    print(json.dumps(lane, indent=2))


if __name__ == "__main__":
    main()
