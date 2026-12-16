"""Shared definitions for operator evidence and product exposure.

A recorded example, a passing browser run and release admission are separate facts.
"""
from __future__ import annotations

import re
from typing import Any

EXPECTED_IDS = {f"COV-{index:02d}" for index in range(3, 25)}
DIMENSIONS = ("D", "A", "O", "E")
OPERATOR_ROLE = "principal-operator-transition"
E2E_ROOT = "frontend/web/tests/e2e/"


def catalog_entry(surface_id: str, catalog: str) -> tuple[str, str] | None:
    """Reject ambiguous entries and avoid borrowing the next route's exposure."""
    key = re.escape(surface_id)
    matches = [
        (helper, exposure)
        for helper, exposure in (("pendingU5", "review"), ("alphaFinanceSurface", "enabled"))
        for _ in re.finditer(rf'^\s*{helper}\(\s*"{key}"\s*,', catalog, re.M)
    ]
    for body in re.findall(rf'\{{\s*id:\s*"{key}"\s*,([^{{}}]*)\}}', catalog):
        exposure = re.findall(r'firstOrgExposure:\s*"(enabled|admin-only|hidden|review)"', body)
        matches.extend(("explicit", value) for value in exposure)
    return matches[0] if len(matches) == 1 else None


def catalog_exposure(surface_id: str, catalog: str) -> str | None:
    entry = catalog_entry(surface_id, catalog)
    return entry[1] if entry else None


def principal_specs(row: dict[str, Any]) -> set[str]:
    return {
        item["path"]
        for item in row.get("dimensions", {}).get("O", {}).get("evidence", [])
        if isinstance(item, dict) and item.get("role") == OPERATOR_ROLE
        and isinstance(item.get("path"), str)
        and item["path"].startswith(E2E_ROOT) and item["path"].endswith(".spec.ts")
    }


def recorded(row: dict[str, Any]) -> bool:
    dimensions = row.get("dimensions", {})
    return (
        row.get("operator_evidence_mode") == "ui-primary"
        and bool(principal_specs(row))
        and all(
            dimensions.get(key, {}).get("status") == "proven"
            and dimensions[key].get("evidence")
            for key in DIMENSIONS
        )
    )


def operator_run(rows: list[dict], reports: list[dict], commit: str, partitions: int) -> dict:
    """Match operator examples against one complete CI run, never an old or targeted run."""
    from pathlib import Path
    from runpy import run_path

    # Reuse the timing validator's full-suite, partition, identity and duplicate checks.
    combine = run_path(str(Path(__file__).with_name("update-playwright-durations.py")))["combine"]
    if len(reports) != partitions or combine(reports)["source"]["commit"] != commit:
        raise ValueError("timings do not match the tested commit and planned shard count")
    if len(rows) != len(EXPECTED_IDS) or {row["id"] for row in rows} != EXPECTED_IDS:
        raise ValueError("expected every lifecycle owner exactly once")

    by_file: dict[str, list[dict]] = {}
    for report in reports:
        for test in report["tests"]:
            if test["project"] != "setup":
                by_file.setdefault("frontend/web/" + test["file"], []).append(test)
    modules = []
    for row in rows:
        specs = []
        for path in sorted(principal_specs(row)):
            results = by_file.get(path, [])
            passed = sum(
                test.get("outcome") == "expected" and test.get("passed") is True
                for test in results
            )
            specs.append({"path": path, "ran": len(results), "passed": passed})
        verified = recorded(row) and all(0 < spec["ran"] == spec["passed"] for spec in specs)
        modules.append({"id": row["id"], "operator_verified": verified, "specs": specs})
    return {"source_commit": commit, "partitions": partitions, "modules": modules}


def main() -> int:
    import argparse
    import json
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Verify lifecycle operator evidence for a full run")
    parser.add_argument("--commit", required=True)
    parser.add_argument("--partitions", type=int, required=True)
    parser.add_argument("--reports", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    matrix = json.loads((root / "docs/evidence/cov-00d-lifecycle-evidence.json").read_text())
    reports = [json.loads(p.read_text()) for p in args.reports.rglob("playwright-timings.json")]
    result = operator_run(matrix["rows"], reports, args.commit, args.partitions)
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    missing = [row["id"] for row in result["modules"] if not row["operator_verified"]]
    if missing:
        print("Unverified operator transitions for " + ", ".join(missing))
        return 1
    print(f"Verified operator examples for {len(result['modules'])} modules on {args.commit}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
