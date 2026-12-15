"""Summarize an authorized, normalized organization export without printing row data."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path

# Export the listed relations at the same restore checkpoint. Scope includes
# organization-wide deadlines, which must be reviewed before company assignment.
TABLES = {
    "tax_deadline": "status",
    "tax_deadline_reminder": "status",
    "tax_deadline_status_job": None,
    "workflow_timer": "status",
    "workflow_outbox": "status",
    "queue_job": "status",
    "role": "is_active",
    "user_role_assignment": "is_active",
    "user_organization": "is_active",
    "org_permission": "effect",
    "field_permission": "action",
    "document_publication": "decision",
}


def period_key(row):
    start = row.get("fiscal_period_start")
    end = row.get("fiscal_period_end")
    if row["company_id"] is None or start is None or end is None:
        return None
    return (row["company_id"], row["deadline_type"], start, end)


def summarize(export):
    scope = export["organization_id"]
    if type(scope) is not int or scope < 1:
        raise ValueError("invalid organization")
    if not isinstance(export["checkpoint"], str) or not export["checkpoint"].strip():
        raise ValueError("restore checkpoint required")
    result = {"checkpoint": export["checkpoint"], "organization_id": scope, "tables": {}}
    for table, field in TABLES.items():
        rows = export[table]
        if not isinstance(rows, list) or any(
            type(row["organization_id"]) is not int or row["organization_id"] != scope
            for row in rows
        ):
            raise ValueError(f"{table} must be a single-organization array")
        counts = Counter()
        for row in rows:
            if field:
                value = row[field]
                if table == "document_publication" and row["withdrawn_at"] is not None:
                    value = "withdrawn"
                counts[str(value) if value is not None else "pending"] += 1
        canonical = sorted(json.dumps(row, sort_keys=True, separators=(",", ":")) for row in rows)
        result["tables"][table] = {
            "rows": len(rows),
            "states": dict(counts),
            "sha256": hashlib.sha256("\n".join(canonical).encode()).hexdigest(),
        }

    live = [row for row in export["tax_deadline"] if row["deleted_at"] is None]
    periods = Counter(key for row in live if (key := period_key(row)) is not None)
    result["unassigned_deadlines"] = sum(row["company_id"] is None for row in live)
    result["periods_needing_duplicate_review"] = sum(n > 1 for n in periods.values())
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    args = parser.parse_args()
    export = json.loads(args.export.read_text())
    report = summarize(export)
    manifest = Path(__file__).resolve().parents[1] / "release-compatibility-manifest.json"
    report["migration"] = json.loads(manifest.read_text())["durable_postgres"]
    print(json.dumps(report, indent=2, sort_keys=True))
