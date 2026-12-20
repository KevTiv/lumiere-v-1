#!/usr/bin/env python3
"""QA-01: 21-group COV module acceptance checklist & U5 evidence validator.

Loads ``docs/evidence/cov27-workforce-launch-manifest.json`` and enforces the
21-group module acceptance checklist (COV-03 through COV-24 excluding
out-of-scope COV-16 IoT and regulatory/statutory capabilities), distinguishing
the 7 finance-pilot groups (COV-03, 04, 05, 08, 11, 12, 20) from the 14 review
groups against U5 criteria.

Unverified or incomplete capabilities remain explicitly ``hold``.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
from typing import Any


SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SECRET_PATTERNS = (
    re.compile(r"Bearer\s+[A-Za-z0-9._-]{8,}", re.IGNORECASE),
    re.compile(r"password\s*=", re.IGNORECASE),
    re.compile(r"token\s*=", re.IGNORECASE),
    re.compile(r"\bsk_(live|test)_[A-Za-z0-9]+"),
    re.compile(r"\bghp_[A-Za-z0-9]{10,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
)

PILOT_GROUP_IDS = (
    "COV-03",
    "COV-04",
    "COV-05",
    "COV-08",
    "COV-11",
    "COV-12",
    "COV-20",
)
REVIEW_GROUP_IDS = (
    "COV-06",
    "COV-07",
    "COV-09",
    "COV-10",
    "COV-13",
    "COV-14",
    "COV-15",
    "COV-17",
    "COV-18",
    "COV-19",
    "COV-21",
    "COV-22",
    "COV-23",
    "COV-24",
)
IN_SCOPE_GROUP_IDS = tuple(sorted(PILOT_GROUP_IDS + REVIEW_GROUP_IDS))
OUT_OF_SCOPE_GROUP_IDS = ("COV-16",)

OPEN_EXCLUSIONS = (
    {
        "id": "COV-16",
        "area": "IoT",
        "status": "out-of-scope",
        "reason": "Physical gateway delivery, hardware telemetry, and IoT device actions remain out of scope.",
    },
    {
        "id": "EXCL-REG",
        "area": "Regulatory Compliance",
        "status": "out-of-scope",
        "reason": "Statutory regulatory compliance packs remain out of scope for operational pilot/expansion.",
    },
    {
        "id": "EXCL-RRA-VSDC",
        "area": "RRA / VSDC",
        "status": "out-of-scope",
        "reason": "Rwanda RRA/VSDC statutory invoicing certification is tracked separately and excluded.",
    },
    {
        "id": "EXCL-STATUTORY-FILINGS",
        "area": "Statutory Filings",
        "status": "out-of-scope",
        "reason": "Automated tax and payroll statutory filings (including STP) remain excluded.",
    },
)

VALID_RESULTS = frozenset({"pass", "fail", "hold", "not_tested"})
FORBIDDEN_COMPANY_TOKENS = frozenset({"production", "prod", "live", "shared"})


def _non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _contains_unredacted_secret(text: str) -> bool:
    return any(pattern.search(text) for pattern in SECRET_PATTERNS)


def load_manifest_groups(manifest: dict[str, Any]) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """Load and validate the 21 in-scope COV groups + COV-16 exclusion from the manifest."""
    errors: list[str] = []
    if not isinstance(manifest, dict) or manifest.get("schema_version") != 2:
        return {}, ["COV-27 launch manifest must be a JSON object with schema_version=2"]
    modules = manifest.get("modules")
    if not isinstance(modules, list):
        return {}, ["COV-27 launch manifest modules must be a list"]

    by_id: dict[str, dict[str, Any]] = {}
    for mod in modules:
        if not isinstance(mod, dict) or not _non_empty_str(mod.get("id")):
            errors.append("manifest contains malformed module entry")
            continue
        mod_id = mod["id"]
        if mod_id in by_id:
            errors.append(f"manifest contains duplicate module id {mod_id}")
            continue
        by_id[mod_id] = mod

    expected_all = set(IN_SCOPE_GROUP_IDS) | set(OUT_OF_SCOPE_GROUP_IDS)
    missing = sorted(expected_all - set(by_id))
    if missing:
        errors.append(f"manifest is missing expected COV modules: {', '.join(missing)}")

    for pid in PILOT_GROUP_IDS:
        mod = by_id.get(pid)
        if mod and mod.get("launch_gate") not in ("finance-alpha-only", "admitted"):
            errors.append(
                f"pilot group {pid} has unexpected manifest launch_gate {mod.get('launch_gate')!r}"
            )
    for rid in REVIEW_GROUP_IDS:
        mod = by_id.get(rid)
        if mod and mod.get("launch_gate") not in ("review-pending", "admitted"):
            errors.append(
                f"review group {rid} has unexpected manifest launch_gate {mod.get('launch_gate')!r}"
            )

    in_scope: dict[str, dict[str, Any]] = {}
    for gid in IN_SCOPE_GROUP_IDS:
        mod = by_id.get(gid)
        if not mod:
            continue
        in_scope[gid] = {
            "id": gid,
            "surface": mod.get("surface", gid),
            "surface_ids": list(mod.get("surface_ids", [])),
            "tier": "pilot" if gid in PILOT_GROUP_IDS else "review",
            "manifest_launch_gate": mod.get("launch_gate"),
            "manifest_blockers": list(mod.get("blockers", [])),
        }
    return in_scope, errors


def _validate_single_record(
    record: dict[str, Any],
    *,
    expected_revision: str,
    group_meta: dict[str, Any],
) -> dict[str, Any]:
    """Validate one candidate module evidence record against all U5 criteria."""
    gid = group_meta["id"]
    issues: list[str] = []
    integrity_violations: list[str] = []

    result = record.get("result")
    if result not in VALID_RESULTS:
        integrity_violations.append(f"{gid}: result must be one of {sorted(VALID_RESULTS)}")
        result = "hold"

    # 1. tested_revision
    tested_rev = record.get("tested_revision")
    if not isinstance(tested_rev, str) or not SHA40_RE.fullmatch(tested_rev):
        issues.append("tested_revision must be a 40-character lowercase Git SHA")
    elif expected_revision and tested_rev != expected_revision:
        issues.append(
            f"tested_revision ({tested_rev}) does not match candidate_revision ({expected_revision})"
        )

    # 2. role
    if not _non_empty_str(record.get("role")):
        issues.append("role must be a non-empty operator role")

    # 3. isolated_company
    company = record.get("isolated_company")
    if not _non_empty_str(company):
        issues.append("isolated_company must be a non-empty isolated company identifier")
    else:
        tokens = set(re.split(r"[^a-z0-9]+", company.strip().lower()))
        if tokens & FORBIDDEN_COMPANY_TOKENS:
            issues.append(f"isolated_company ({company!r}) must not reference production or shared live data")

    # 4. executor & independent_reviewer (distinct!)
    executor = record.get("executor")
    reviewer = record.get("independent_reviewer")
    if not _non_empty_str(executor):
        issues.append("executor must be a non-empty identity")
    if not _non_empty_str(reviewer):
        issues.append("independent_reviewer must be a non-empty identity")
    if (
        _non_empty_str(executor)
        and _non_empty_str(reviewer)
        and executor.strip().lower() == reviewer.strip().lower()
    ):
        issues.append("independent_reviewer must be distinct from executor (self-review forbidden)")

    # 5. accessibility_check (keyboard + narrow screen)
    a11y = record.get("accessibility_check")
    if not isinstance(a11y, dict):
        issues.append("accessibility_check must be an object with keyboard_passed and narrow_screen_passed")
    else:
        if a11y.get("keyboard_passed") is not True:
            issues.append("accessibility_check.keyboard_passed must be true")
        if a11y.get("narrow_screen_passed") is not True:
            issues.append("accessibility_check.narrow_screen_passed must be true")
        if not _non_empty_str(a11y.get("notes")):
            issues.append("accessibility_check.notes must document keyboard and narrow-screen observations")

    # 6. permission_loss_check
    perm = record.get("permission_loss_check")
    if not isinstance(perm, dict):
        issues.append("permission_loss_check must be an object proving denial on permission loss")
    else:
        if perm.get("passed") is not True:
            issues.append("permission_loss_check.passed must be true")
        if perm.get("http_status") not in (403, 404):
            issues.append("permission_loss_check.http_status must be 403 or 404")
        if perm.get("side_effects") != 0:
            issues.append("permission_loss_check.side_effects must be 0")

    # 7. exact_saved_effects
    effects = record.get("exact_saved_effects")
    if not isinstance(effects, list) or not effects:
        issues.append("exact_saved_effects must be a non-empty list of exact persisted record assertions")
    else:
        for idx, eff in enumerate(effects):
            if not isinstance(eff, dict):
                issues.append(f"exact_saved_effects[{idx}] must be an object")
                continue
            if not _non_empty_str(eff.get("entity")):
                issues.append(f"exact_saved_effects[{idx}].entity is required")
            if not _non_empty_str(eff.get("record_id")):
                issues.append(f"exact_saved_effects[{idx}].record_id is required")
            if eff.get("readback_verified") is not True:
                issues.append(f"exact_saved_effects[{idx}].readback_verified must be true")

    # 8. module_specific_key_check
    key_check = record.get("module_specific_key_check")
    if not isinstance(key_check, dict):
        issues.append("module_specific_key_check must be an object")
    else:
        if not _non_empty_str(key_check.get("check_name")):
            issues.append("module_specific_key_check.check_name is required")
        if key_check.get("passed") is not True:
            issues.append("module_specific_key_check.passed must be true")
        if not _non_empty_str(key_check.get("detail")):
            issues.append("module_specific_key_check.detail is required")

    # 9. redacted_evidence_link
    link = record.get("redacted_evidence_link")
    if not _non_empty_str(link):
        issues.append("redacted_evidence_link must be a non-empty path or URI")
    else:
        if _contains_unredacted_secret(link):
            integrity_violations.append(f"{gid}: redacted_evidence_link contains unredacted secret material")
            issues.append("redacted_evidence_link contains unredacted secret material")
    if record.get("evidence_redacted") is not True:
        issues.append("evidence_redacted must be true")

    # Also scan string fields for accidental secrets
    for scan_field in ("notes",):
        val = record.get(scan_field)
        if isinstance(val, str) and _contains_unredacted_secret(val):
            integrity_violations.append(f"{gid}: {scan_field} contains unredacted secret material")
            issues.append(f"{scan_field} contains unredacted secret material")

    if result == "pass" and issues:
        integrity_violations.append(
            f"{gid}: claimed result='pass' despite failing U5 criteria: {'; '.join(issues)}"
        )

    u5_passed = result == "pass" and not issues and not integrity_violations
    if u5_passed:
        recommended_decision = "pilot" if group_meta["tier"] == "pilot" else "expand"
    else:
        recommended_decision = "hold"

    return {
        "module_id": gid,
        "surface": group_meta["surface"],
        "tier": group_meta["tier"],
        "manifest_launch_gate": group_meta["manifest_launch_gate"],
        "present_in_evidence": True,
        "tested_revision": tested_rev,
        "role": record.get("role"),
        "isolated_company": company,
        "executor": executor,
        "independent_reviewer": reviewer,
        "claimed_result": result,
        "u5_passed": u5_passed,
        "recommended_decision": recommended_decision,
        "redacted_evidence_link": link,
        "issues": issues,
        "integrity_violations": integrity_violations,
    }


def validate_module_acceptance(
    manifest: dict[str, Any],
    evidence_bundle: dict[str, Any],
    *,
    candidate_revision: str | None = None,
) -> dict[str, Any]:
    """Validate candidate module acceptance evidence against the 21-group U5 checklist."""
    in_scope, manifest_errors = load_manifest_groups(manifest)
    integrity_violations: list[str] = list(manifest_errors)

    if not isinstance(evidence_bundle, dict):
        return {
            "schema_version": 1,
            "status": "invalid",
            "valid": False,
            "candidate_revision": candidate_revision,
            "groups_total": len(IN_SCOPE_GROUP_IDS),
            "pilot_groups_total": len(PILOT_GROUP_IDS),
            "review_groups_total": len(REVIEW_GROUP_IDS),
            "groups": [],
            "open_exclusions": list(OPEN_EXCLUSIONS),
            "integrity_violations": integrity_violations + ["evidence bundle must be a JSON object"],
        }

    resolved_revision = candidate_revision or evidence_bundle.get("candidate_revision") or ""
    if not isinstance(resolved_revision, str) or not SHA40_RE.fullmatch(resolved_revision):
        integrity_violations.append("candidate_revision must be a 40-character lowercase Git SHA")
        resolved_revision = ""

    raw_records = evidence_bundle.get("records")
    if not isinstance(raw_records, list):
        integrity_violations.append("evidence bundle must contain a 'records' list")
        raw_records = []

    records_by_id: dict[str, dict[str, Any]] = {}
    for idx, rec in enumerate(raw_records):
        if not isinstance(rec, dict) or not _non_empty_str(rec.get("module_id")):
            integrity_violations.append(f"records[{idx}] must be an object with a non-empty module_id")
            continue
        mod_id = rec["module_id"].strip()
        if mod_id in OUT_OF_SCOPE_GROUP_IDS:
            integrity_violations.append(
                f"{mod_id} (IoT) is strictly out of scope and cannot be promoted or included in acceptance scope"
            )
            continue
        if mod_id not in in_scope:
            integrity_violations.append(f"unknown or out-of-scope module_id {mod_id!r} in evidence records")
            continue
        if mod_id in records_by_id:
            integrity_violations.append(f"duplicate evidence record for {mod_id}")
            continue
        records_by_id[mod_id] = rec

    evaluations: list[dict[str, Any]] = []
    for gid in IN_SCOPE_GROUP_IDS:
        meta = in_scope.get(gid)
        if not meta:
            continue
        rec = records_by_id.get(gid)
        if rec is None:
            evaluations.append(
                {
                    "module_id": gid,
                    "surface": meta["surface"],
                    "tier": meta["tier"],
                    "manifest_launch_gate": meta["manifest_launch_gate"],
                    "present_in_evidence": False,
                    "tested_revision": None,
                    "role": None,
                    "isolated_company": None,
                    "executor": None,
                    "independent_reviewer": None,
                    "claimed_result": "not_tested",
                    "u5_passed": False,
                    "recommended_decision": "hold",
                    "redacted_evidence_link": None,
                    "issues": ["no candidate U5 evidence record provided; explicitly held"],
                    "integrity_violations": [],
                }
            )
            continue
        evaluated = _validate_single_record(rec, expected_revision=resolved_revision, group_meta=meta)
        integrity_violations.extend(evaluated["integrity_violations"])
        evaluations.append(evaluated)

    pilot_passed = [g["module_id"] for g in evaluations if g["tier"] == "pilot" and g["u5_passed"]]
    pilot_held = [g["module_id"] for g in evaluations if g["tier"] == "pilot" and not g["u5_passed"]]
    review_passed = [g["module_id"] for g in evaluations if g["tier"] == "review" and g["u5_passed"]]
    review_held = [g["module_id"] for g in evaluations if g["tier"] == "review" and not g["u5_passed"]]

    valid = not integrity_violations
    return {
        "schema_version": 1,
        "status": "valid" if valid else "invalid",
        "valid": valid,
        "candidate_revision": resolved_revision or None,
        "groups_total": len(IN_SCOPE_GROUP_IDS),
        "pilot_groups_total": len(PILOT_GROUP_IDS),
        "review_groups_total": len(REVIEW_GROUP_IDS),
        "pilot_passed": pilot_passed,
        "pilot_held": pilot_held,
        "review_passed": review_passed,
        "review_held": review_held,
        "all_pilot_u5_passed": len(pilot_passed) == len(PILOT_GROUP_IDS),
        "all_21_u5_passed": len(pilot_passed) + len(review_passed) == len(IN_SCOPE_GROUP_IDS),
        "groups": evaluations,
        "open_exclusions": list(OPEN_EXCLUSIONS),
        "integrity_violations": integrity_violations,
        "summary": (
            f"QA-01 checklist validated for {resolved_revision or '<invalid>'}: "
            f"pilot {len(pilot_passed)}/{len(PILOT_GROUP_IDS)} U5-passed, "
            f"review {len(review_passed)}/{len(REVIEW_GROUP_IDS)} U5-passed, "
            f"held {len(pilot_held) + len(review_held)}/21, "
            f"integrity_violations={len(integrity_violations)}."
        ),
    }


def make_u5_evidence_record(
    module_id: str,
    *,
    tested_revision: str,
    role: str = "module_operator",
    isolated_company: str = "co-u5-rehearsal-a",
    executor: str = "op-executor",
    independent_reviewer: str = "op-reviewer",
    check_name: str = "canonical_lifecycle_invariant",
    check_detail: str = "Exact persisted state verified across replay and reload",
    entity: str = "canonical_record",
    record_id: str = "REC-001",
    redacted_evidence_link: str = "evidence/redacted/u5-run.json",
    result: str = "pass",
) -> dict[str, Any]:
    """Helper to construct a complete U5 evidence record (for templates and tests)."""
    return {
        "module_id": module_id,
        "tested_revision": tested_revision,
        "role": role,
        "isolated_company": isolated_company,
        "executor": executor,
        "independent_reviewer": independent_reviewer,
        "accessibility_check": {
            "keyboard_passed": True,
            "narrow_screen_passed": True,
            "notes": "Tab order, focus visibility, and 375px narrow viewport verified.",
        },
        "permission_loss_check": {
            "passed": True,
            "http_status": 403,
            "side_effects": 0,
        },
        "exact_saved_effects": [
            {
                "entity": entity,
                "record_id": record_id,
                "readback_verified": True,
            }
        ],
        "module_specific_key_check": {
            "check_name": check_name,
            "passed": True,
            "detail": check_detail,
        },
        "result": result,
        "redacted_evidence_link": redacted_evidence_link,
        "evidence_redacted": True,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# QA-01 21-Group COV Module Acceptance Checklist",
        "",
        f"- **Validation Status:** `{report['status']}`",
        f"- **Candidate Revision:** `{report.get('candidate_revision') or 'unknown'}`",
        f"- **Pilot Groups U5 Passed:** `{len(report.get('pilot_passed', []))}/{report['pilot_groups_total']}`",
        f"- **Review Groups U5 Passed:** `{len(report.get('review_passed', []))}/{report['review_groups_total']}`",
        "",
        "## Per-Group U5 Acceptance Matrix (21 In-Scope Groups)",
        "",
        "| Module | Surface | Tier | Claimed | U5 Passed | Decision | Issues |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for group in report.get("groups", []):
        issue_text = "; ".join(group["issues"]) if group["issues"] else "—"
        lines.append(
            f"| `{group['module_id']}` | {group['surface']} | `{group['tier']}` | "
            f"`{group['claimed_result']}` | `{group['u5_passed']}` | "
            f"**`{group['recommended_decision']}`** | {issue_text} |"
        )
    lines.extend(["", "## Open Exclusions (Out of Scope)", ""])
    for excl in report.get("open_exclusions", []):
        lines.append(f"- **{excl['id']} — {excl['area']}** (`{excl['status']}`): {excl['reason']}")
    if report.get("integrity_violations"):
        lines.extend(["", "## Integrity Violations", ""])
        for violation in report["integrity_violations"]:
            lines.append(f"- {violation}")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "docs/evidence/cov27-workforce-launch-manifest.json",
        help="Path to docs/evidence/cov27-workforce-launch-manifest.json.",
    )
    parser.add_argument("--evidence", type=Path, required=True, help="Path to U5 module evidence JSON.")
    parser.add_argument("--candidate-sha", help="Override expected 40-char candidate revision SHA.")
    parser.add_argument(
        "--require-all-pilot",
        action="store_true",
        help="Exit non-zero unless all 7 pilot groups pass U5 acceptance.",
    )
    parser.add_argument(
        "--require-all-21",
        action="store_true",
        help="Exit non-zero unless all 21 in-scope groups pass U5 acceptance.",
    )
    parser.add_argument("--output-json", type=Path, help="Write structured JSON result to path.")
    parser.add_argument("--output-md", type=Path, help="Write Markdown checklist to path.")
    args = parser.parse_args(argv)

    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        evidence = json.loads(args.evidence.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"verify-module-acceptance: failed to load input JSON: {exc}", file=sys.stderr)
        return 2

    report = validate_module_acceptance(
        manifest,
        evidence,
        candidate_revision=args.candidate_sha,
    )
    rendered = json.dumps(report, indent=2) + "\n"
    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(rendered, encoding="utf-8")
    if args.output_md:
        args.output_md.parent.mkdir(parents=True, exist_ok=True)
        args.output_md.write_text(render_markdown(report), encoding="utf-8")

    print(rendered, end="")

    blocked = not report["valid"]
    if args.require_all_pilot and not report["all_pilot_u5_passed"]:
        blocked = True
        print(
            f"verify-module-acceptance: pilot groups still held: {', '.join(report['pilot_held'])}",
            file=sys.stderr,
        )
    if args.require_all_21 and not report["all_21_u5_passed"]:
        blocked = True
        held = report["pilot_held"] + report["review_held"]
        print(
            f"verify-module-acceptance: in-scope groups still held: {', '.join(held)}",
            file=sys.stderr,
        )
    if not report["valid"]:
        print("verify-module-acceptance: integrity violations detected:", file=sys.stderr)
        for violation in report["integrity_violations"]:
            print(f"  - {violation}", file=sys.stderr)
    return 1 if blocked else 0


if __name__ == "__main__":
    raise SystemExit(main())
