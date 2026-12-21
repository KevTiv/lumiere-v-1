"""Read-only, organization-admin preview of legacy tax deadlines.

Input is the same normalized snapshot as formalities_baseline.py, plus the
company inventory, due dates and explicit nullable tax_obligation_id values.
The output is private. It contains IDs and dates but no title or file content.
"""
import argparse
from collections import Counter
from datetime import datetime
import json
from pathlib import Path

if __package__:
    from .formalities_baseline import period_key, summarize
else:
    from formalities_baseline import period_key, summarize


def positive_id(value):
    return type(value) is int and 0 < value < 2**64


def preview(export, organization_id):
    if not positive_id(organization_id) or export["organization_id"] != organization_id:
        raise ValueError("organization mismatch")
    baseline = summarize(export)
    companies = set()
    seen = set()
    for company in export["company"]:
        if (not positive_id(company["organization_id"])
                or company["organization_id"] != organization_id
                or not positive_id(company["id"])
                or company["id"] in seen):
            raise ValueError("invalid company inventory")
        seen.add(company["id"])
        if company["deleted_at"] is None:
            companies.add(company["id"])
    deadlines = export["tax_deadline"]
    ids = {row["id"] for row in deadlines}
    if not all(map(positive_id, ids)) or len(ids) != len(deadlines):
        raise ValueError("invalid or duplicate deadline identity")
    periods = Counter(period_key(row) for row in deadlines if row["deleted_at"] is None)
    decisions = []
    for row in sorted(deadlines, key=lambda row: row["id"]):
        company = row["company_id"]
        link = row["tax_obligation_id"]
        due = datetime.fromisoformat(row["due_date"])
        if due.tzinfo is None:
            raise ValueError("a deadline must include its UTC offset")
        reasons = []
        if not positive_id(company) or company not in companies:
            reasons.append("unknown_company")
        period = period_key(row)
        if row.get("fiscal_period_start") is None or row.get("fiscal_period_end") is None:
            reasons.append("missing_period")
        else:
            start = datetime.fromisoformat(row["fiscal_period_start"])
            end = datetime.fromisoformat(row["fiscal_period_end"])
            if (start.tzinfo is None) != (end.tzinfo is None) or start > end:
                reasons.append("invalid_period")
            if period is not None and periods[period] > 1:
                reasons.append("duplicate_period")
        if row["deadline_type"] not in ("Filing", "Payment", "Report", "Renewal", "Registration"):
            reasons.append("unknown_type")
        if row["status"] in ("Completed", "Waived"):
            reasons.append("historical_outcome_requires_evidence")
        elif row["status"] not in ("Upcoming", "DueSoon", "Overdue"):
            reasons.append("unknown_status")
        if row["deleted_at"] is not None:
            disposition = "skip_deleted"
        elif link is not None:
            if not positive_id(link):
                raise ValueError("invalid existing link")
            disposition = "skip_linked"
        else:
            disposition = "needs_review" if reasons else "candidate"
        decisions.append({
            "deadline_id": row["id"],
            "company_id": company,
            "due_date": row["due_date"],
            "legacy_status": row["status"],
            "existing_obligation_id": link,
            "disposition": disposition,
            "reasons": reasons,
        })
    return {
        "organization_id": organization_id,
        "checkpoint": baseline["checkpoint"],
        "deadlines_sha256": baseline["tables"]["tax_deadline"]["sha256"],
        "decisions": decisions,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--organization", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(preview(json.loads(args.export.read_text()), args.organization), indent=2))
