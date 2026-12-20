#!/usr/bin/env python3
"""QA-02: Candidate scope release-review decision matrix & rollback evidence generator.

Selects candidate release scope, enforces ONLY the dependencies of enabled
capabilities (e.g., Airtel Money / M-Pesa provider and field checks are only
required when enabled and never block unrelated pilots), and emits structured
JSON + Markdown release-review decision records.

Strict governance rules:
  - Every one of the 21 in-scope COV groups requires an explicit per-group
    decision: ``pilot``, ``expand``, or ``hold``.
  - Aggregate-score promotion is explicitly rejected: failing a required check
    in any group prevents promoting that group regardless of scores elsewhere.
  - Regulatory compliance, RRA/VSDC statutory invoicing, statutory filings, and
    IoT (COV-16) remain strictly OUT OF SCOPE and are visibly recorded as open
    exclusions in every generated release-review artifact.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import re
import sys
from typing import Any


SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
VALID_DECISIONS = frozenset({"pilot", "expand", "hold"})


def _load_qa01():
    script_path = Path(__file__).resolve().with_name("verify-module-acceptance.py")
    spec = importlib.util.spec_from_file_location("_lumiere_qa01", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load QA-01 validator from {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


QA01 = _load_qa01()

# Capability dependency registry: ONLY enforced when the capability is enabled
# in the candidate release scope.
CAPABILITY_DEPENDENCIES: dict[str, dict[str, Any]] = {
    "airtel_money": {
        "label": "Airtel Money mobile-money provider",
        "affected_groups": ("COV-08",),
        "required_checks": (
            "provider_credentials_verified",
            "field_or_sandbox_check_passed",
            "callback_idempotency_verified",
        ),
    },
    "mpesa": {
        "label": "M-Pesa mobile-money provider",
        "affected_groups": ("COV-08",),
        "required_checks": (
            "provider_credentials_verified",
            "field_or_sandbox_check_passed",
            "callback_idempotency_verified",
        ),
    },
    "mtn_momo": {
        "label": "MTN MoMo direct API provider",
        "affected_groups": ("COV-08",),
        "required_checks": (
            "provider_credentials_verified",
            "field_or_sandbox_check_passed",
            "callback_idempotency_verified",
        ),
    },
    "reviewed_email": {
        "label": "Reviewed outbound email transport",
        "affected_groups": ("COV-19",),
        "required_checks": (
            "provider_credentials_verified",
            "distinct_tokens_verified",
        ),
    },
    "ai_gateway": {
        "label": "Governed AI gateway",
        "affected_groups": ("COV-20",),
        "required_checks": (
            "provider_credentials_verified",
            "grounded_chat_verified",
        ),
    },
    "owner_reports": {
        "label": "Owner report worker",
        "affected_groups": ("COV-20",),
        "required_checks": (
            "worker_readiness_verified",
            "tenant_enrollment_verified",
        ),
    },
    "integrations": {
        "label": "Tenant integration workers",
        "affected_groups": ("COV-09", "COV-10", "COV-11"),
        "required_checks": (
            "worker_readiness_verified",
            "tenant_enrollment_verified",
        ),
    },
    "pos_hardware": {
        "label": "POS offline receipt & drawer hardware bridge",
        "affected_groups": ("COV-13",),
        "required_checks": (
            "offline_receipt_sync_verified",
            "drawer_reconciliation_verified",
        ),
    },
}

FORBIDDEN_CAPABILITIES = frozenset(
    {
        "regulatory_compliance",
        "rra_vsdc",
        "statutory_filings",
        "payroll_statutory",
        "iot",
        "cov-16",
    }
)


def _non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def build_release_review(
    review_input: dict[str, Any],
    *,
    cov_manifest: dict[str, Any],
    release_manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate candidate scope and generate a fail-closed release-review record."""
    blocking_reasons: list[str] = []

    if not isinstance(review_input, dict):
        return {
            "schema_version": 1,
            "status": "blocked",
            "approved": False,
            "blocking_reasons": ["review_input must be a JSON object"],
            "open_exclusions": list(QA01.OPEN_EXCLUSIONS),
            "per_group_decisions": [],
        }

    # Explicitly reject aggregate-score promotion policies!
    if review_input.get("promote_by_aggregate_score") is True:
        blocking_reasons.append(
            "aggregate-score promotion is forbidden: every module group requires explicit per-group verification"
        )
    if review_input.get("aggregate_score_threshold") is not None:
        blocking_reasons.append(
            "aggregate_score_threshold is forbidden: high scores elsewhere cannot promote an unverified or failing group"
        )

    candidate_revision = review_input.get("candidate_revision") or ""
    if not isinstance(candidate_revision, str) or not SHA40_RE.fullmatch(candidate_revision):
        blocking_reasons.append("candidate_revision must be a 40-character lowercase Git SHA")
        candidate_revision = ""

    scope_name = review_input.get("scope_name")
    if not _non_empty_str(scope_name):
        blocking_reasons.append("scope_name must be a non-empty string")

    # Accountable owner
    owner = review_input.get("accountable_owner")
    if not isinstance(owner, dict) or not all(
        _non_empty_str(owner.get(k)) for k in ("name", "role", "contact")
    ):
        blocking_reasons.append("accountable_owner must specify non-empty name, role, and contact")

    # 1. Validate enabled capabilities (ONLY enforce dependencies of enabled capabilities)
    raw_enabled = review_input.get("enabled_capabilities", [])
    if not isinstance(raw_enabled, list) or not all(isinstance(x, str) for x in raw_enabled):
        blocking_reasons.append("enabled_capabilities must be a list of capability identifiers")
        enabled_caps: list[str] = []
    else:
        enabled_caps = [cap.strip() for cap in raw_enabled if cap.strip()]

    capability_evidence = review_input.get("capability_checks", {})
    if not isinstance(capability_evidence, dict):
        blocking_reasons.append("capability_checks must be a JSON object")
        capability_evidence = {}

    capability_results: dict[str, dict[str, Any]] = {}
    group_dep_failures: dict[str, list[str]] = {}

    for cap in enabled_caps:
        norm = cap.lower()
        if norm in FORBIDDEN_CAPABILITIES:
            blocking_reasons.append(
                f"capability {cap!r} is strictly OUT OF SCOPE and cannot be enabled"
            )
            capability_results[cap] = {
                "enabled": True,
                "status": "forbidden-out-of-scope",
                "passed": False,
                "missing_or_failed_checks": ["out-of-scope capability cannot be enabled"],
            }
            continue
        if cap not in CAPABILITY_DEPENDENCIES:
            blocking_reasons.append(f"unknown enabled capability {cap!r}")
            capability_results[cap] = {
                "enabled": True,
                "status": "unknown",
                "passed": False,
                "missing_or_failed_checks": ["unregistered capability"],
            }

    for cap_id, cap_spec in CAPABILITY_DEPENDENCIES.items():
        if cap_id not in enabled_caps:
            # Disabled capability: explicitly recorded as skipped and NEVER blocks unrelated pilots!
            capability_results[cap_id] = {
                "label": cap_spec["label"],
                "enabled": False,
                "status": "disabled-not-required",
                "passed": True,
                "affected_groups": list(cap_spec["affected_groups"]),
                "missing_or_failed_checks": [],
            }
            continue

        observed = capability_evidence.get(cap_id)
        cap_failures: list[str] = []
        if not isinstance(observed, dict):
            cap_failures.append(f"enabled capability {cap_id!r} is missing provider/field check evidence")
        else:
            for req_check in cap_spec["required_checks"]:
                if observed.get(req_check) is not True:
                    cap_failures.append(f"{cap_id}.{req_check} must be true when {cap_id!r} is enabled")
        cap_passed = not cap_failures
        capability_results[cap_id] = {
            "label": cap_spec["label"],
            "enabled": True,
            "status": "passed" if cap_passed else "failed",
            "passed": cap_passed,
            "affected_groups": list(cap_spec["affected_groups"]),
            "missing_or_failed_checks": cap_failures,
        }
        if not cap_passed:
            for affected_group in cap_spec["affected_groups"]:
                group_dep_failures.setdefault(affected_group, []).extend(cap_failures)

    # 2. Validate QA-01 21-group U5 acceptance evidence
    acceptance_evidence = review_input.get("module_acceptance_evidence")
    if not isinstance(acceptance_evidence, dict):
        blocking_reasons.append("module_acceptance_evidence is required")
        qa01_report = QA01.validate_module_acceptance(
            cov_manifest,
            {"candidate_revision": candidate_revision, "records": []},
            candidate_revision=candidate_revision,
        )
    else:
        qa01_report = QA01.validate_module_acceptance(
            cov_manifest,
            acceptance_evidence,
            candidate_revision=candidate_revision,
        )
        if not qa01_report["valid"]:
            blocking_reasons.extend(
                f"QA-01: {v}" for v in qa01_report["integrity_violations"]
            )

    qa01_by_id = {g["module_id"]: g for g in qa01_report.get("groups", [])}

    # 3. Validate production smoke results
    smoke = review_input.get("production_smoke")
    smoke_failures: list[str] = []
    smoke_checks_out: list[dict[str, Any]] = []
    if not isinstance(smoke, dict):
        smoke_failures.append("production_smoke section is required")
    else:
        if smoke.get("revision") != candidate_revision or not candidate_revision:
            smoke_failures.append("production_smoke.revision does not match candidate_revision")
        if not _non_empty_str(smoke.get("executed_at")):
            smoke_failures.append("production_smoke.executed_at is required")
        raw_checks = smoke.get("checks")
        if not isinstance(raw_checks, list) or not raw_checks:
            smoke_failures.append("production_smoke.checks must be a non-empty list")
        else:
            for idx, chk in enumerate(raw_checks):
                if not isinstance(chk, dict) or not _non_empty_str(chk.get("name")):
                    smoke_failures.append(f"production_smoke.checks[{idx}] is malformed")
                    continue
                passed_chk = chk.get("passed") is True
                if not passed_chk:
                    smoke_failures.append(f"production smoke check {chk['name']!r} failed")
                smoke_checks_out.append(
                    {
                        "name": chk["name"],
                        "target": chk.get("target", ""),
                        "http_status": chk.get("http_status"),
                        "passed": passed_chk,
                    }
                )
    smoke_passed = not smoke_failures
    blocking_reasons.extend(smoke_failures)

    # 4. Validate rollback & recovery procedure (REL-04 linkage)
    rollback = review_input.get("rollback_procedure")
    rollback_failures: list[str] = []
    if not isinstance(rollback, dict):
        rollback_failures.append("rollback_procedure section is required")
    else:
        prev_rev = rollback.get("previous_compatible_revision")
        if not isinstance(prev_rev, str) or not SHA40_RE.fullmatch(prev_rev):
            rollback_failures.append(
                "rollback_procedure.previous_compatible_revision must be a 40-char Git SHA"
            )
        if rollback.get("non_destructive_guaranteed") is not True:
            rollback_failures.append("rollback_procedure.non_destructive_guaranteed must be true")
        cmd = rollback.get("command")
        if not isinstance(cmd, str) or "recover-services" not in cmd:
            rollback_failures.append("rollback_procedure.command must reference recover-services")
        if rollback.get("rel04_rehearsal_passed") is not True:
            rollback_failures.append("rollback_procedure.rel04_rehearsal_passed must be true")
        rel04_rev = rollback.get("rel04_candidate_revision")
        if rel04_rev != candidate_revision or not candidate_revision:
            rollback_failures.append(
                "rollback_procedure.rel04_candidate_revision must match candidate_revision"
            )
    rollback_passed = not rollback_failures
    blocking_reasons.extend(rollback_failures)

    # 5. Validate FIN-05 Finance Pilot rehearsal (required when any pilot group is promoted)
    fin05 = review_input.get("finance_pilot_rehearsal")
    fin05_passed = (
        isinstance(fin05, dict)
        and fin05.get("passed") is True
        and fin05.get("stop_expansion_halted") is False
        and fin05.get("candidate_revision") == candidate_revision
        and isinstance(fin05.get("dual_operator_signoff"), dict)
        and fin05["dual_operator_signoff"].get("distinct_operators_verified") is True
    )

    # 6. Explicit per-group decision evaluation (NO aggregate-score promotion!)
    requested_decisions = review_input.get("requested_decisions")
    if not isinstance(requested_decisions, dict):
        blocking_reasons.append(
            "requested_decisions must be an object mapping each COV group ID to 'pilot', 'expand', or 'hold'"
        )
        requested_decisions = {}

    for bad_id in requested_decisions:
        if bad_id in QA01.OUT_OF_SCOPE_GROUP_IDS or bad_id.lower() in FORBIDDEN_CAPABILITIES:
            blocking_reasons.append(
                f"requested_decisions includes forbidden out-of-scope target {bad_id!r}"
            )
        elif bad_id not in QA01.IN_SCOPE_GROUP_IDS:
            blocking_reasons.append(f"requested_decisions includes unknown module group {bad_id!r}")

    per_group_decisions: list[dict[str, Any]] = []
    for gid in QA01.IN_SCOPE_GROUP_IDS:
        qa_group = qa01_by_id.get(gid)
        if not qa_group:
            blocking_reasons.append(f"missing QA-01 evaluation for {gid}")
            continue

        req = requested_decisions.get(gid)
        group_blockers: list[str] = []
        if req not in VALID_DECISIONS:
            group_blockers.append(
                f"missing or invalid explicit decision {req!r}; must be one of pilot, expand, hold"
            )
            blocking_reasons.append(f"{gid}: explicit per-group decision ('pilot'|'expand'|'hold') is required")
            req_normalized = "hold"
        else:
            req_normalized = req

        dep_errs = group_dep_failures.get(gid, [])
        if dep_errs:
            group_blockers.extend(dep_errs)

        if req_normalized in ("pilot", "expand"):
            if not qa_group["u5_passed"]:
                msg = (
                    f"{gid}: cannot promote to '{req_normalized}' because U5 acceptance did not pass "
                    f"(aggregate-score promotion is forbidden)"
                )
                group_blockers.append(msg)
                blocking_reasons.append(msg)
            if dep_errs:
                msg = f"{gid}: cannot promote to '{req_normalized}' because enabled dependency checks failed"
                blocking_reasons.append(msg)
            if gid in QA01.PILOT_GROUP_IDS and not fin05_passed:
                msg = (
                    f"{gid}: cannot promote finance-pilot group to '{req_normalized}' without passing "
                    f"FIN-05 rehearsal with dual-operator sign-off on {candidate_revision}"
                )
                group_blockers.append(msg)
                blocking_reasons.append(msg)
            if not smoke_passed:
                group_blockers.append("production smoke checks failed")
            if not rollback_passed:
                group_blockers.append("REL-04 rollback & recovery procedure not verified")

            effective = req_normalized if not group_blockers else "hold"
        else:
            effective = "hold"
            if not qa_group["u5_passed"]:
                group_blockers.extend(qa_group["issues"])

        per_group_decisions.append(
            {
                "module_id": gid,
                "surface": qa_group["surface"],
                "tier": qa_group["tier"],
                "requested_decision": req,
                "effective_decision": effective,
                "u5_passed": qa_group["u5_passed"],
                "enabled_dependency_failures": dep_errs,
                "blockers": group_blockers,
            }
        )

    approved = not blocking_reasons
    counts = {
        "pilot": sum(1 for g in per_group_decisions if g["effective_decision"] == "pilot"),
        "expand": sum(1 for g in per_group_decisions if g["effective_decision"] == "expand"),
        "hold": sum(1 for g in per_group_decisions if g["effective_decision"] == "hold"),
    }

    manifest_summary = None
    if isinstance(release_manifest, dict):
        manifest_summary = {
            "contracts_version": release_manifest.get("lumiere_contracts", {}).get("version"),
            "stdb_module_version": release_manifest.get("stdb_module", {}).get("version"),
            "pg_catalog_version": release_manifest.get("durable_postgres", {}).get(
                "application_catalog_version"
            ),
        }

    return {
        "schema_version": 1,
        "review_id": "QA-02",
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": "approved" if approved else "blocked",
        "approved": approved,
        "candidate_revision": candidate_revision or None,
        "scope_name": scope_name,
        "accountable_owner": owner,
        "release_manifest_summary": manifest_summary,
        "aggregate_score_promotion_allowed": False,
        "decision_counts": counts,
        "per_group_decisions": per_group_decisions,
        "enabled_capabilities": enabled_caps,
        "capability_dependency_checks": capability_results,
        "production_smoke": {
            "passed": smoke_passed,
            "revision": smoke.get("revision") if isinstance(smoke, dict) else None,
            "executed_at": smoke.get("executed_at") if isinstance(smoke, dict) else None,
            "checks": smoke_checks_out,
            "failures": smoke_failures,
        },
        "finance_pilot_rehearsal_verified": fin05_passed,
        "rollback_procedure": {
            "passed": rollback_passed,
            "previous_compatible_revision": rollback.get("previous_compatible_revision")
            if isinstance(rollback, dict)
            else None,
            "non_destructive_guaranteed": rollback.get("non_destructive_guaranteed") is True
            if isinstance(rollback, dict)
            else False,
            "rel04_rehearsal_passed": rollback.get("rel04_rehearsal_passed") is True
            if isinstance(rollback, dict)
            else False,
            "rto_seconds": rollback.get("rto_seconds") if isinstance(rollback, dict) else None,
            "command": rollback.get("command") if isinstance(rollback, dict) else None,
            "failures": rollback_failures,
        },
        "open_exclusions": list(QA01.OPEN_EXCLUSIONS),
        "blocking_reasons": blocking_reasons,
        "summary": (
            f"Release review APPROVED for {scope_name} @ {candidate_revision}: "
            f"pilot={counts['pilot']}, expand={counts['expand']}, hold={counts['hold']} "
            f"(open exclusions preserved)."
            if approved
            else f"Release review BLOCKED for {scope_name or '<unnamed>'} with "
            f"{len(blocking_reasons)} blocking reason(s)."
        ),
    }


def render_markdown(record: dict[str, Any]) -> str:
    owner = record.get("accountable_owner") or {}
    counts = record.get("decision_counts") or {}
    lines = [
        f"# QA-02 Release Review Decision Record — {record.get('scope_name') or 'Unnamed Scope'}",
        "",
        f"- **Decision Status:** `{record['status']}`",
        f"- **Candidate Revision:** `{record.get('candidate_revision') or 'unknown'}`",
        f"- **Generated At:** `{record.get('generated_at')}`",
        f"- **Accountable Owner:** {owner.get('name', '—')} ({owner.get('role', '—')}, `{owner.get('contact', '—')}`)",
        f"- **Aggregate-Score Promotion:** `DISALLOWED` (explicit per-group decisions enforced)",
        f"- **Decision Totals (21 In-Scope Groups):** `pilot={counts.get('pilot', 0)}`, `expand={counts.get('expand', 0)}`, `hold={counts.get('hold', 0)}`",
        "",
        "## Per-Group Decision Matrix",
        "",
        "| Module | Surface | Tier | Requested | Effective | U5 Passed | Blockers |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for g in record.get("per_group_decisions", []):
        blockers = "; ".join(g["blockers"]) if g["blockers"] else "—"
        lines.append(
            f"| `{g['module_id']}` | {g['surface']} | `{g['tier']}` | "
            f"`{g['requested_decision']}` | **`{g['effective_decision']}`** | "
            f"`{g['u5_passed']}` | {blockers} |"
        )

    lines.extend(
        [
            "",
            "## Enabled Capabilities & Scoped Dependencies",
            "",
            "| Capability | Enabled | Status | Affected Groups | Notes |",
            "| --- | --- | --- | --- | --- |",
        ]
    )
    for cap_id, info in sorted(record.get("capability_dependency_checks", {}).items()):
        affected = ", ".join(info.get("affected_groups", [])) or "—"
        notes = "; ".join(info.get("missing_or_failed_checks", [])) or "—"
        lines.append(
            f"| `{cap_id}` | `{info.get('enabled')}` | `{info.get('status')}` | {affected} | {notes} |"
        )

    smoke = record.get("production_smoke", {})
    lines.extend(
        [
            "",
            "## Production Smoke Results",
            "",
            f"- **Overall:** `{'PASS' if smoke.get('passed') else 'FAIL'}` (revision `{smoke.get('revision')}`, executed `{smoke.get('executed_at')}`)",
            "",
            "| Check | Target | HTTP Status | Passed |",
            "| --- | --- | ---: | --- |",
        ]
    )
    for chk in smoke.get("checks", []):
        lines.append(
            f"| `{chk['name']}` | `{chk.get('target', '')}` | {chk.get('http_status', '—')} | `{chk['passed']}` |"
        )

    rb = record.get("rollback_procedure", {})
    lines.extend(
        [
            "",
            "## Rollback & Recovery Procedure",
            "",
            f"- **REL-04 Rehearsal Verified:** `{rb.get('rel04_rehearsal_passed')}` (RTO: `{rb.get('rto_seconds')}s`)",
            f"- **Previous Compatible Revision:** `{rb.get('previous_compatible_revision')}`",
            f"- **Non-Destructive Guarantee (Additive Schemas Only):** `{rb.get('non_destructive_guaranteed')}`",
            f"- **Recovery Command:** `{rb.get('command')}`",
            "",
            "## Open Exclusions (Out of Scope)",
            "",
        ]
    )
    for excl in record.get("open_exclusions", []):
        lines.append(f"- **{excl['id']} — {excl['area']}** (`{excl['status']}`): {excl['reason']}")

    if record.get("blocking_reasons"):
        lines.extend(["", "## Blocking Reasons", ""])
        for reason in record["blocking_reasons"]:
            lines.append(f"- {reason}")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="Path to release review input JSON.")
    parser.add_argument(
        "--cov-manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "docs/evidence/cov27-workforce-launch-manifest.json",
        help="Path to docs/evidence/cov27-workforce-launch-manifest.json.",
    )
    parser.add_argument(
        "--release-manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "release-compatibility-manifest.json",
        help="Path to release-compatibility-manifest.json.",
    )
    parser.add_argument("--output-json", type=Path, help="Write structured JSON release review to path.")
    parser.add_argument("--output-md", type=Path, help="Write Markdown release review to path.")
    args = parser.parse_args(argv)

    try:
        review_input = json.loads(args.input.read_text(encoding="utf-8"))
        cov_manifest = json.loads(args.cov_manifest.read_text(encoding="utf-8"))
        release_manifest = (
            json.loads(args.release_manifest.read_text(encoding="utf-8"))
            if args.release_manifest.is_file()
            else None
        )
    except (OSError, json.JSONDecodeError) as exc:
        print(f"build-release-review: failed to load JSON input: {exc}", file=sys.stderr)
        return 2

    record = build_release_review(
        review_input,
        cov_manifest=cov_manifest,
        release_manifest=release_manifest,
    )
    rendered_json = json.dumps(record, indent=2) + "\n"
    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(rendered_json, encoding="utf-8")
    if args.output_md:
        args.output_md.parent.mkdir(parents=True, exist_ok=True)
        args.output_md.write_text(render_markdown(record), encoding="utf-8")

    print(rendered_json, end="")
    if not record["approved"]:
        print(
            f"build-release-review: BLOCKED ({len(record['blocking_reasons'])} blocking reason(s))",
            file=sys.stderr,
        )
        for reason in record["blocking_reasons"]:
            print(f"  - {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
