#!/usr/bin/env python3
"""REL-04: Isolated restore & ordered release rehearsal verifier.

Validates an isolated restore and ordered release rehearsal bundle against
``release-compatibility-manifest.json``. Fails closed on any version or
checksum mismatch, missing rollback proof, unexplained balance drift,
cross-tenant leakage, non-isolated environment, or missing scheduled task
completion receipt.
"""

from __future__ import annotations

import argparse
from datetime import datetime
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
import sys
from typing import Any


SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
SHA256_PREFIX_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
IMMUTABLE_IMAGE_RE = re.compile(r"^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$")

STDB_PUBLISH_MARKER = "SpacetimeDB publish and schema verification passed"
PG_MIGRATE_MARKER = "PostgreSQL storage migrations applied and verified successfully"

CORE_WORKERS = ("projection-worker", "workflow-worker")
AI_WORKERS = ("ai-gateway",)
OWNER_REPORT_WORKERS = ("owner-report-worker",)
INTEGRATION_WORKERS = (
    "expense-integration-worker",
    "hr-integration-worker",
    "project-integration-worker",
)
FORBIDDEN_ROLLBACK_DB_SERVICES = (
    "spacetimedb",
    "spacetimedb-publisher",
    "storage-migrate",
)
MANDATORY_BASE_PHASES = (
    "infrastructure_gate",
    "spacetimedb_publish",
    "storage_migrate",
    "core_workers",
    "web",
    "api_gateway",
)
FULL_PHASE_ORDER = (
    "infrastructure_gate",
    "spacetimedb_publish",
    "storage_migrate",
    "core_workers",
    "optional_workers",
    "web",
    "api_gateway",
)
FORBIDDEN_ENVIRONMENTS = frozenset({"production", "prod", "live"})


def _parse_iso_timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return None
    return dt


def _parse_decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    if not isinstance(value, (int, float, str, Decimal)):
        return None
    try:
        dec = Decimal(str(value))
    except InvalidOperation:
        return None
    if not dec.is_finite():
        return None
    return dec


def _is_non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return value > 0


def expected_enabled_workers(feature_flags: dict[str, Any]) -> list[str]:
    workers = list(CORE_WORKERS)
    if feature_flags.get("enable_ai") is True:
        workers.extend(AI_WORKERS)
    if feature_flags.get("enable_owner_reports") is True:
        workers.extend(OWNER_REPORT_WORKERS)
    if feature_flags.get("enable_integrations") is True:
        workers.extend(INTEGRATION_WORKERS)
    return sorted(workers)


def verify_rehearsal_bundle(
    bundle: dict[str, Any],
    manifest: dict[str, Any],
) -> dict[str, Any]:
    """Verify an isolated restore & ordered release rehearsal bundle.

    Returns a structured verdict dictionary. Never silently ignores missing
    fields, version skew, balance drift, or missing rollback/task proofs.
    """
    failures: list[str] = []
    checks: dict[str, dict[str, Any]] = {}

    def record_check(name: str, check_failures: list[str], details: dict[str, Any] | None = None) -> None:
        failures.extend(check_failures)
        checks[name] = {
            "passed": not check_failures,
            "failures": list(check_failures),
            "details": details or {},
        }

    if not isinstance(bundle, dict):
        return {
            "schema_version": 1,
            "status": "failed",
            "passed": False,
            "candidate_revision": None,
            "rto_seconds": None,
            "checks": {},
            "failures": ["rehearsal bundle must be a JSON object"],
            "summary": "Isolated restore rehearsal failed: bundle is not a JSON object.",
        }

    if not isinstance(manifest, dict) or manifest.get("schema_version") != 1:
        return {
            "schema_version": 1,
            "status": "failed",
            "passed": False,
            "candidate_revision": bundle.get("candidate_revision"),
            "rto_seconds": None,
            "checks": {},
            "failures": ["release compatibility manifest must be a valid schema_version 1 object"],
            "summary": "Isolated restore rehearsal failed: invalid compatibility manifest.",
        }

    # 1. Isolation & candidate identity
    iso_failures: list[str] = []
    candidate_revision = bundle.get("candidate_revision")
    if not isinstance(candidate_revision, str) or not SHA40_RE.fullmatch(candidate_revision):
        iso_failures.append("candidate_revision must be a 40-character lowercase Git SHA")
        candidate_revision = ""

    environment = bundle.get("environment")
    if not _is_non_empty_str(environment):
        iso_failures.append("environment must be a non-empty string")
    else:
        env_tokens = set(re.split(r"[^a-z0-9]+", environment.strip().lower()))
        if env_tokens & FORBIDDEN_ENVIRONMENTS:
            iso_failures.append(
                f"rehearsal environment {environment!r} must be isolated and non-production"
            )

    if bundle.get("isolated") is not True:
        iso_failures.append("isolated must be true for restore rehearsal")
    if bundle.get("network_isolated") is not True:
        iso_failures.append("network_isolated must be true to prevent live egress during restore")
    record_check(
        "isolation_and_candidate",
        iso_failures,
        {
            "environment": environment,
            "candidate_revision": candidate_revision,
            "isolated": bundle.get("isolated") is True,
            "network_isolated": bundle.get("network_isolated") is True,
        },
    )

    # 2. Backup capture & RTO timing
    rto_failures: list[str] = []
    restore_info = bundle.get("restore")
    rto_seconds: float | None = None
    restore_completed_dt: datetime | None = None
    if not isinstance(restore_info, dict):
        rto_failures.append("restore section is missing or not an object")
    else:
        if not _is_non_empty_str(restore_info.get("backup_id")):
            rto_failures.append("restore.backup_id is required")
        backup_sha = restore_info.get("backup_manifest_sha256")
        if not isinstance(backup_sha, str) or not HEX64_RE.fullmatch(backup_sha):
            rto_failures.append("restore.backup_manifest_sha256 must be a 64-character lowercase hex SHA-256")
        started_dt = _parse_iso_timestamp(restore_info.get("restore_started_at"))
        restore_completed_dt = _parse_iso_timestamp(restore_info.get("restore_completed_at"))
        if started_dt is None:
            rto_failures.append("restore.restore_started_at must be a timezone-aware ISO-8601 timestamp")
        if restore_completed_dt is None:
            rto_failures.append("restore.restore_completed_at must be a timezone-aware ISO-8601 timestamp")
        if started_dt and restore_completed_dt and restore_completed_dt < started_dt:
            rto_failures.append("restore.restore_completed_at precedes restore.restore_started_at")

        raw_rto = restore_info.get("rto_seconds")
        raw_target = restore_info.get("rto_target_seconds")
        if not _is_positive_number(raw_rto):
            rto_failures.append("restore.rto_seconds must be a positive number")
        else:
            rto_seconds = float(raw_rto)
        if not _is_positive_number(raw_target):
            rto_failures.append("restore.rto_target_seconds must be a positive number")
        elif rto_seconds is not None and rto_seconds > float(raw_target):
            rto_failures.append(
                f"restore.rto_seconds ({rto_seconds}s) exceeds restore.rto_target_seconds ({raw_target}s)"
            )
        if started_dt and restore_completed_dt and rto_seconds is not None:
            measured = (restore_completed_dt - started_dt).total_seconds()
            if measured > 0 and rto_seconds < measured - 1.0:
                rto_failures.append(
                    f"restore.rto_seconds ({rto_seconds}s) is smaller than elapsed timestamp window ({measured}s)"
                )
    record_check(
        "restore_and_rto",
        rto_failures,
        {
            "backup_id": restore_info.get("backup_id") if isinstance(restore_info, dict) else None,
            "rto_seconds": rto_seconds,
            "rto_target_seconds": restore_info.get("rto_target_seconds") if isinstance(restore_info, dict) else None,
        },
    )

    # 3. SpacetimeDB module revision & contract alignment
    stdb_failures: list[str] = []
    expected_stdb = manifest.get("stdb_module", {})
    observed_stdb = bundle.get("stdb_module")
    if not isinstance(observed_stdb, dict):
        stdb_failures.append("stdb_module section is missing or not an object")
    else:
        for field in ("name", "version", "contract_version"):
            if observed_stdb.get(field) != expected_stdb.get(field):
                stdb_failures.append(
                    f"stdb_module.{field} mismatch: observed {observed_stdb.get(field)!r}, "
                    f"expected {expected_stdb.get(field)!r}"
                )
        if observed_stdb.get("revision") != candidate_revision or not candidate_revision:
            stdb_failures.append(
                f"stdb_module.revision ({observed_stdb.get('revision')!r}) does not match candidate_revision"
            )
        pub_img = observed_stdb.get("publisher_image")
        if not isinstance(pub_img, str) or not IMMUTABLE_IMAGE_RE.fullmatch(pub_img):
            stdb_failures.append("stdb_module.publisher_image must be an immutable GHCR @sha256 digest")
        if observed_stdb.get("delete_data") is not False:
            stdb_failures.append("stdb_module.delete_data must be false during publish")
        if observed_stdb.get("completion_marker") != STDB_PUBLISH_MARKER:
            stdb_failures.append("stdb_module.completion_marker is missing or does not match publisher success marker")
    record_check("stdb_module_alignment", stdb_failures)

    # 4. PostgreSQL migration checksums & catalog alignment
    pg_failures: list[str] = []
    expected_pg = manifest.get("durable_postgres", {})
    observed_pg = bundle.get("postgres_migrations")
    if not isinstance(observed_pg, dict):
        pg_failures.append("postgres_migrations section is missing or not an object")
    else:
        for field in (
            "migration_version",
            "migration_name",
            "checksum",
            "application_catalog_version",
            "application_catalog_checksum",
        ):
            if observed_pg.get(field) != expected_pg.get(field):
                pg_failures.append(
                    f"postgres_migrations.{field} mismatch: observed {observed_pg.get(field)!r}, "
                    f"expected {expected_pg.get(field)!r}"
                )
        if not isinstance(observed_pg.get("checksum"), str) or not SHA256_PREFIX_RE.fullmatch(
            observed_pg.get("checksum", "")
        ):
            pg_failures.append("postgres_migrations.checksum must be sha256:<64 hex>")
        if not isinstance(
            observed_pg.get("application_catalog_checksum"), str
        ) or not SHA256_PREFIX_RE.fullmatch(observed_pg.get("application_catalog_checksum", "")):
            pg_failures.append("postgres_migrations.application_catalog_checksum must be sha256:<64 hex>")
        if observed_pg.get("served_catalog_version") != expected_pg.get("application_catalog_version"):
            pg_failures.append(
                f"postgres_migrations.served_catalog_version ({observed_pg.get('served_catalog_version')!r}) "
                f"does not match manifest catalog version ({expected_pg.get('application_catalog_version')!r})"
            )
        if observed_pg.get("completion_marker") != PG_MIGRATE_MARKER:
            pg_failures.append(
                "postgres_migrations.completion_marker is missing or does not match storage-migrate success marker"
            )
    record_check("postgres_migration_alignment", pg_failures)

    # 5. Rust runtime, web, api-gateway, and api-server revisions
    svc_failures: list[str] = []
    services = bundle.get("services")
    rust_runtime_image = ""
    if not isinstance(services, dict):
        svc_failures.append("services section is missing or not an object")
    else:
        runtime = services.get("rust_runtime")
        if not isinstance(runtime, dict):
            svc_failures.append("services.rust_runtime is missing")
        else:
            img = runtime.get("image")
            if not isinstance(img, str) or not IMMUTABLE_IMAGE_RE.fullmatch(img):
                svc_failures.append("services.rust_runtime.image must be an immutable GHCR @sha256 digest")
            else:
                rust_runtime_image = img
            if runtime.get("revision") != candidate_revision or not candidate_revision:
                svc_failures.append("services.rust_runtime.revision does not match candidate_revision")

        expected_services = manifest.get("services", {})
        api_srv = services.get("api_server")
        if not isinstance(api_srv, dict):
            svc_failures.append("services.api_server is missing")
        else:
            if api_srv.get("version") != expected_services.get("api_server", {}).get("version"):
                svc_failures.append("services.api_server.version does not match release manifest")
            if not rust_runtime_image or api_srv.get("image") != rust_runtime_image:
                svc_failures.append("services.api_server.image does not match services.rust_runtime.image")
            if api_srv.get("revision") != candidate_revision or not candidate_revision:
                svc_failures.append("services.api_server.revision does not match candidate_revision")
            if api_srv.get("status") != "ready":
                svc_failures.append("services.api_server.status must be 'ready'")

        web = services.get("web")
        if not isinstance(web, dict):
            svc_failures.append("services.web is missing")
        else:
            if web.get("version") != expected_services.get("web", {}).get("version"):
                svc_failures.append("services.web.version does not match release manifest")
            if not isinstance(web.get("image"), str) or not IMMUTABLE_IMAGE_RE.fullmatch(web.get("image", "")):
                svc_failures.append("services.web.image must be an immutable GHCR @sha256 digest")
            if web.get("revision") != candidate_revision or not candidate_revision:
                svc_failures.append("services.web.revision does not match candidate_revision")
            if web.get("status") != "ready":
                svc_failures.append("services.web.status must be 'ready'")

        gateway = services.get("api_gateway")
        if not isinstance(gateway, dict):
            svc_failures.append("services.api_gateway is missing")
        else:
            if not isinstance(gateway.get("image"), str) or not IMMUTABLE_IMAGE_RE.fullmatch(
                gateway.get("image", "")
            ):
                svc_failures.append("services.api_gateway.image must be an immutable GHCR @sha256 digest")
            if gateway.get("revision") != candidate_revision or not candidate_revision:
                svc_failures.append("services.api_gateway.revision does not match candidate_revision")
            if gateway.get("status") != "ready":
                svc_failures.append("services.api_gateway.status must be 'ready'")

        if "chromium_worker" in services:
            chromium = services["chromium_worker"]
            if not isinstance(chromium, dict):
                svc_failures.append("services.chromium_worker must be an object when present")
            else:
                if not isinstance(chromium.get("image"), str) or not IMMUTABLE_IMAGE_RE.fullmatch(
                    chromium.get("image", "")
                ):
                    svc_failures.append("services.chromium_worker.image must be an immutable GHCR @sha256 digest")
                if chromium.get("revision") != candidate_revision or not candidate_revision:
                    svc_failures.append("services.chromium_worker.revision does not match candidate_revision")
                if chromium.get("status") != "ready":
                    svc_failures.append("services.chromium_worker.status must be 'ready'")
    record_check("service_revision_alignment", svc_failures)

    # 6. Enabled workers alignment
    worker_failures: list[str] = []
    feature_flags = bundle.get("feature_flags")
    verified_worker_names: set[str] = set()
    if not isinstance(feature_flags, dict):
        worker_failures.append("feature_flags section is required (enable_ai, enable_owner_reports, enable_integrations)")
        expected_workers: list[str] = []
    else:
        for flag in ("enable_ai", "enable_owner_reports", "enable_integrations"):
            if type(feature_flags.get(flag)) is not bool:
                worker_failures.append(f"feature_flags.{flag} must be a boolean")
        expected_workers = expected_enabled_workers(feature_flags)

    observed_workers = bundle.get("enabled_workers")
    if not isinstance(observed_workers, list) or not observed_workers:
        worker_failures.append("enabled_workers must be a non-empty list")
    else:
        seen: list[str] = []
        for entry in observed_workers:
            if not isinstance(entry, dict) or not _is_non_empty_str(entry.get("name")):
                worker_failures.append("each enabled_workers entry must be an object with a non-empty name")
                continue
            name = entry["name"]
            seen.append(name)
            if not rust_runtime_image or entry.get("image") != rust_runtime_image:
                worker_failures.append(f"worker {name!r} image does not match rust_runtime image")
            if entry.get("revision") != candidate_revision or not candidate_revision:
                worker_failures.append(f"worker {name!r} revision does not match candidate_revision")
            if entry.get("status") != "ready":
                worker_failures.append(f"worker {name!r} status must be 'ready'")
        if len(seen) != len(set(seen)):
            worker_failures.append("enabled_workers contains duplicate worker names")
        if expected_workers:
            missing = sorted(set(expected_workers) - set(seen))
            unexpected = sorted(set(seen) - set(expected_workers))
            if missing:
                worker_failures.append(f"missing enabled workers: {', '.join(missing)}")
            if unexpected:
                worker_failures.append(f"unexpected workers not permitted by feature_flags: {', '.join(unexpected)}")
        verified_worker_names = set(seen)
    record_check(
        "enabled_workers_alignment",
        worker_failures,
        {"expected_workers": expected_workers, "observed_workers": sorted(verified_worker_names)},
    )

    # 7. Ordered release phases
    phase_failures: list[str] = []
    phases = bundle.get("release_phases")
    optional_workers_enabled = isinstance(feature_flags, dict) and (
        feature_flags.get("enable_owner_reports") is True
        or feature_flags.get("enable_integrations") is True
    )
    if not isinstance(phases, list) or not phases:
        phase_failures.append("release_phases must be a non-empty list")
    else:
        phase_names: list[str] = []
        prev_ts: datetime | None = None
        for phase in phases:
            if not isinstance(phase, dict) or not _is_non_empty_str(phase.get("phase")):
                phase_failures.append("each release_phases entry must be an object with a phase name")
                continue
            p_name = phase["phase"]
            phase_names.append(p_name)
            if p_name not in FULL_PHASE_ORDER:
                phase_failures.append(f"unknown release phase {p_name!r}")
            if phase.get("status") != "succeeded":
                phase_failures.append(f"release phase {p_name!r} did not succeed (status={phase.get('status')!r})")
            ts = _parse_iso_timestamp(phase.get("completed_at"))
            if ts is None:
                phase_failures.append(f"release phase {p_name!r} has invalid completed_at timestamp")
            elif prev_ts is not None and ts < prev_ts:
                phase_failures.append(f"release phase {p_name!r} completed out of chronological order")
            if ts is not None:
                prev_ts = ts

        expected_phases = [
            p for p in FULL_PHASE_ORDER if p != "optional_workers" or optional_workers_enabled
        ]
        # Allow optional_workers even when optional_workers_enabled is False only if explicitly listed in order
        if phase_names != expected_phases and phase_names != list(FULL_PHASE_ORDER):
            phase_failures.append(
                f"release_phases order mismatch: observed {phase_names}, expected {expected_phases}"
            )
    if bundle.get("imports_paused_during_migration") is not True:
        phase_failures.append("imports_paused_during_migration must be true")
    if bundle.get("imports_resumed_after_catalog_verify") is not True:
        phase_failures.append("imports_resumed_after_catalog_verify must be true")
    record_check("ordered_release_phases", phase_failures)

    # 8. Reopened known records & cross-tenant isolation
    record_failures: list[str] = []
    reopened = bundle.get("reopened_records")
    if not isinstance(reopened, list) or not reopened:
        record_failures.append("reopened_records must be a non-empty list of known pre-backup records")
    else:
        for idx, rec in enumerate(reopened):
            if not isinstance(rec, dict):
                record_failures.append(f"reopened_records[{idx}] must be an object")
                continue
            label = f"{rec.get('entity', 'record')}#{rec.get('id', idx)}"
            for req_field in ("entity", "id", "company_id"):
                if not _is_non_empty_str(rec.get(req_field)):
                    record_failures.append(f"reopened_records[{idx}] missing {req_field}")
            b_sha = rec.get("before_sha256")
            a_sha = rec.get("after_sha256")
            if not isinstance(b_sha, str) or not HEX64_RE.fullmatch(b_sha):
                record_failures.append(f"{label}: invalid before_sha256")
            if not isinstance(a_sha, str) or not HEX64_RE.fullmatch(a_sha):
                record_failures.append(f"{label}: invalid after_sha256")
            if b_sha != a_sha:
                record_failures.append(f"{label}: content checksum changed across restore")
            if rec.get("before_status") != rec.get("after_status") or not _is_non_empty_str(
                rec.get("after_status")
            ):
                record_failures.append(f"{label}: status changed or missing across restore")
            if rec.get("readable_after_restore") is not True:
                record_failures.append(f"{label}: record not readable after restore")

    cross_tenant = bundle.get("cross_tenant_probe")
    if not isinstance(cross_tenant, dict):
        record_failures.append("cross_tenant_probe is required to prove restored tenant isolation")
    else:
        if cross_tenant.get("denied") is not True:
            record_failures.append("cross_tenant_probe.denied must be true")
        if cross_tenant.get("http_status") not in (403, 404):
            record_failures.append("cross_tenant_probe.http_status must be 403 or 404")
        if cross_tenant.get("returned_rows") != 0:
            record_failures.append("cross_tenant_probe.returned_rows must be 0")
    record_check("reopened_known_records", record_failures)

    # 9. Balance & receipt equality before vs after restore
    balance_failures: list[str] = []
    balances = bundle.get("balance_receipt_checks")
    tb_before: dict[str, Decimal] = {}
    tb_after: dict[str, Decimal] = {}
    saw_receipt_check = False
    if not isinstance(balances, list) or not balances:
        balance_failures.append("balance_receipt_checks must be a non-empty list")
    else:
        seen_names: set[str] = set()
        for idx, item in enumerate(balances):
            if not isinstance(item, dict) or not _is_non_empty_str(item.get("name")):
                balance_failures.append(f"balance_receipt_checks[{idx}] must have a non-empty name")
                continue
            name = item["name"].strip()
            if name in seen_names:
                balance_failures.append(f"duplicate balance_receipt_checks entry {name!r}")
            seen_names.add(name)
            before = _parse_decimal(item.get("before"))
            after = _parse_decimal(item.get("after"))
            if before is None or after is None:
                balance_failures.append(f"balance check {name!r} must have valid numeric before and after values")
                continue
            diff = after - before
            if diff != Decimal("0"):
                balance_failures.append(
                    f"unexplained balance/receipt drift in {name!r}: before={before}, after={after}, diff={diff}"
                )
            if name in ("trial_balance_debits", "trial_balance_credits"):
                tb_before[name] = before
                tb_after[name] = after
            if "receipt" in name.lower():
                saw_receipt_check = True

        if "trial_balance_debits" not in tb_before or "trial_balance_credits" not in tb_before:
            balance_failures.append(
                "balance_receipt_checks must include both 'trial_balance_debits' and 'trial_balance_credits'"
            )
        else:
            if tb_before["trial_balance_debits"] != tb_before["trial_balance_credits"]:
                balance_failures.append("pre-restore trial balance debits and credits do not match")
            if tb_after["trial_balance_debits"] != tb_after["trial_balance_credits"]:
                balance_failures.append("post-restore trial balance debits and credits do not match")
        if not saw_receipt_check:
            balance_failures.append("balance_receipt_checks must include at least one receipt equality check")
    record_check("balance_and_receipt_equality", balance_failures)

    # 10. Scheduled task completion receipt
    task_failures: list[str] = []
    task_receipt = bundle.get("scheduled_task_receipt")
    if not isinstance(task_receipt, dict):
        task_failures.append("scheduled_task_receipt is missing or not an object")
    else:
        if not _is_non_empty_str(task_receipt.get("task_id")):
            task_failures.append("scheduled_task_receipt.task_id is required")
        if not _is_non_empty_str(task_receipt.get("task_name")):
            task_failures.append("scheduled_task_receipt.task_name is required")
        worker = task_receipt.get("worker")
        if not _is_non_empty_str(worker) or (
            verified_worker_names and worker not in verified_worker_names
        ):
            task_failures.append(
                f"scheduled_task_receipt.worker ({worker!r}) must be one of the verified enabled workers"
            )
        if task_receipt.get("status") != "completed":
            task_failures.append(
                f"scheduled_task_receipt.status must be 'completed' (got {task_receipt.get('status')!r})"
            )
        task_dt = _parse_iso_timestamp(task_receipt.get("completed_at"))
        if task_dt is None:
            task_failures.append("scheduled_task_receipt.completed_at must be a timezone-aware ISO-8601 timestamp")
        elif restore_completed_dt is not None and task_dt < restore_completed_dt:
            task_failures.append("scheduled_task_receipt.completed_at precedes restore completion")
        receipt_sha = task_receipt.get("receipt_sha256")
        if not isinstance(receipt_sha, str) or not HEX64_RE.fullmatch(receipt_sha):
            task_failures.append("scheduled_task_receipt.receipt_sha256 must be a 64-character lowercase hex SHA-256")
        if task_receipt.get("duplicate_executions") != 0:
            task_failures.append("scheduled_task_receipt.duplicate_executions must be 0")
    record_check("scheduled_task_receipt", task_failures)

    # 11. Rollback / partial-rollout recovery evidence
    rollback_failures: list[str] = []
    rollback = bundle.get("rollback_evidence")
    if not isinstance(rollback, dict):
        rollback_failures.append("rollback_evidence is missing or not an object")
    else:
        if rollback.get("rehearsed") is not True:
            rollback_failures.append("rollback_evidence.rehearsed must be true")
        prev_rev = rollback.get("previous_compatible_revision")
        if not isinstance(prev_rev, str) or not SHA40_RE.fullmatch(prev_rev):
            rollback_failures.append("rollback_evidence.previous_compatible_revision must be a 40-char Git SHA")
        if rollback.get("destructive_db_writes") is not False:
            rollback_failures.append("rollback_evidence.destructive_db_writes must be false")
        if rollback.get("schema_downgrade_attempted") is not False:
            rollback_failures.append("rollback_evidence.schema_downgrade_attempted must be false")
        excluded = rollback.get("excluded_db_services")
        if not isinstance(excluded, list) or not set(FORBIDDEN_ROLLBACK_DB_SERVICES).issubset(set(excluded)):
            rollback_failures.append(
                "rollback_evidence.excluded_db_services must exclude spacetimedb, spacetimedb-publisher, and storage-migrate"
            )
        restored = rollback.get("restored_services")
        if not isinstance(restored, list) or not restored:
            rollback_failures.append("rollback_evidence.restored_services must be a non-empty list")
        else:
            for idx, svc in enumerate(restored):
                if not isinstance(svc, dict) or not _is_non_empty_str(svc.get("service")):
                    rollback_failures.append(f"rollback_evidence.restored_services[{idx}] is invalid")
                    continue
                if svc["service"] in FORBIDDEN_ROLLBACK_DB_SERVICES:
                    rollback_failures.append(
                        f"rollback_evidence must not run recover-services against DB service {svc['service']!r}"
                    )
                if not isinstance(svc.get("image"), str) or not IMMUTABLE_IMAGE_RE.fullmatch(svc.get("image", "")):
                    rollback_failures.append(
                        f"rollback_evidence.restored_services[{idx}] image must be an immutable GHCR @sha256 digest"
                    )
                if svc.get("verified") is not True:
                    rollback_failures.append(
                        f"rollback_evidence.restored_services[{idx}] ({svc['service']}) must be verified=true"
                    )
        if rollback.get("post_recovery_readiness") != "ready":
            rollback_failures.append("rollback_evidence.post_recovery_readiness must be 'ready'")
        if rollback.get("catalog_version_verified") != expected_pg.get("application_catalog_version"):
            rollback_failures.append(
                "rollback_evidence.catalog_version_verified does not match manifest application_catalog_version"
            )
        cmd = rollback.get("recovery_command")
        if not isinstance(cmd, str) or "recover-services" not in cmd:
            rollback_failures.append("rollback_evidence.recovery_command must reference recover-services")
        ev_sha = rollback.get("evidence_sha256")
        if not isinstance(ev_sha, str) or not HEX64_RE.fullmatch(ev_sha):
            rollback_failures.append("rollback_evidence.evidence_sha256 must be a 64-character lowercase hex SHA-256")
    record_check("rollback_evidence", rollback_failures)

    passed = not failures
    summary = (
        f"Isolated restore and ordered release rehearsal PASSED for {candidate_revision} "
        f"(RTO={rto_seconds}s, {len(checks)} checks passed)."
        if passed
        else f"Isolated restore and ordered release rehearsal FAILED with {len(failures)} error(s)."
    )
    return {
        "schema_version": 1,
        "status": "passed" if passed else "failed",
        "passed": passed,
        "candidate_revision": candidate_revision or None,
        "environment": environment,
        "rto_seconds": rto_seconds,
        "checks": checks,
        "failures": failures,
        "summary": summary,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        f"# REL-04 Isolated Restore & Ordered Release Rehearsal Report",
        "",
        f"- **Status:** `{report['status']}`",
        f"- **Candidate Revision:** `{report.get('candidate_revision') or 'unknown'}`",
        f"- **Environment:** `{report.get('environment') or 'unknown'}`",
        f"- **Measured RTO:** `{report.get('rto_seconds')}s`",
        "",
        "## Verification Checks",
        "",
        "| Check | Result | Failures |",
        "| --- | --- | ---: |",
    ]
    for name, check in report.get("checks", {}).items():
        status = "PASS" if check.get("passed") else "FAIL"
        lines.append(f"| `{name}` | **{status}** | {len(check.get('failures', []))} |")
    if report.get("failures"):
        lines.extend(["", "## Failures", ""])
        for failure in report["failures"]:
            lines.append(f"- {failure}")
    lines.append("")
    return "\n".join(lines)


def build_reference_bundle(
    manifest: dict[str, Any],
    *,
    candidate_revision: str = "a" * 40,
    previous_revision: str = "b" * 40,
    environment: str = "recovery",
    enable_ai: bool = True,
    enable_owner_reports: bool = False,
    enable_integrations: bool = False,
) -> dict[str, Any]:
    """Construct a valid reference rehearsal bundle aligned to ``manifest``."""
    runtime_image = "ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:" + "1" * 64
    publisher_image = "ghcr.io/kevtiv/lumiere-v-1-stdb-publisher@sha256:" + "2" * 64
    web_image = "ghcr.io/kevtiv/lumiere-v-1-web@sha256:" + "3" * 64
    gateway_image = "ghcr.io/kevtiv/lumiere-v-1-api-gateway@sha256:" + "4" * 64
    chromium_image = "ghcr.io/kevtiv/lumiere-v-1-chromium-worker@sha256:" + "5" * 64
    prev_runtime_image = "ghcr.io/kevtiv/lumiere-v-1-rust-runtime@sha256:" + "9" * 64
    prev_web_image = "ghcr.io/kevtiv/lumiere-v-1-web@sha256:" + "8" * 64
    prev_gateway_image = "ghcr.io/kevtiv/lumiere-v-1-api-gateway@sha256:" + "7" * 64

    flags = {
        "enable_ai": enable_ai,
        "enable_owner_reports": enable_owner_reports,
        "enable_integrations": enable_integrations,
    }
    workers = [
        {
            "name": name,
            "image": runtime_image,
            "revision": candidate_revision,
            "status": "ready",
        }
        for name in expected_enabled_workers(flags)
    ]
    phases = [
        {"phase": "infrastructure_gate", "status": "succeeded", "completed_at": "2026-12-20T18:05:00Z"},
        {"phase": "spacetimedb_publish", "status": "succeeded", "completed_at": "2026-12-20T18:06:00Z"},
        {"phase": "storage_migrate", "status": "succeeded", "completed_at": "2026-12-20T18:07:00Z"},
        {"phase": "core_workers", "status": "succeeded", "completed_at": "2026-12-20T18:08:00Z"},
    ]
    if enable_owner_reports or enable_integrations:
        phases.append(
            {"phase": "optional_workers", "status": "succeeded", "completed_at": "2026-12-20T18:09:00Z"}
        )
    phases.extend(
        [
            {"phase": "web", "status": "succeeded", "completed_at": "2026-12-20T18:10:00Z"},
            {"phase": "api_gateway", "status": "succeeded", "completed_at": "2026-12-20T18:11:00Z"},
        ]
    )

    stdb = manifest["stdb_module"]
    pg = manifest["durable_postgres"]
    services = manifest["services"]

    return {
        "schema_version": 1,
        "candidate_revision": candidate_revision,
        "environment": environment,
        "isolated": True,
        "network_isolated": True,
        "restore": {
            "backup_id": "backup-20261220-180000Z",
            "backup_manifest_sha256": "c" * 64,
            "restore_started_at": "2026-12-20T18:00:00Z",
            "restore_completed_at": "2026-12-20T18:04:30Z",
            "rto_seconds": 270,
            "rto_target_seconds": 900,
        },
        "stdb_module": {
            "name": stdb["name"],
            "version": stdb["version"],
            "contract_version": stdb["contract_version"],
            "revision": candidate_revision,
            "publisher_image": publisher_image,
            "delete_data": False,
            "completion_marker": STDB_PUBLISH_MARKER,
        },
        "postgres_migrations": {
            "migration_version": pg["migration_version"],
            "migration_name": pg["migration_name"],
            "checksum": pg["checksum"],
            "application_catalog_version": pg["application_catalog_version"],
            "application_catalog_checksum": pg["application_catalog_checksum"],
            "served_catalog_version": pg["application_catalog_version"],
            "completion_marker": PG_MIGRATE_MARKER,
        },
        "services": {
            "rust_runtime": {
                "image": runtime_image,
                "revision": candidate_revision,
            },
            "api_server": {
                "version": services["api_server"]["version"],
                "image": runtime_image,
                "revision": candidate_revision,
                "status": "ready",
            },
            "web": {
                "version": services["web"]["version"],
                "image": web_image,
                "revision": candidate_revision,
                "status": "ready",
            },
            "api_gateway": {
                "image": gateway_image,
                "revision": candidate_revision,
                "status": "ready",
            },
            "chromium_worker": {
                "image": chromium_image,
                "revision": candidate_revision,
                "status": "ready",
            },
        },
        "feature_flags": flags,
        "enabled_workers": workers,
        "release_phases": phases,
        "imports_paused_during_migration": True,
        "imports_resumed_after_catalog_verify": True,
        "reopened_records": [
            {
                "entity": "account_move",
                "id": "INV-2026-0001",
                "company_id": "co-rehearsal-a",
                "before_sha256": "d" * 64,
                "after_sha256": "d" * 64,
                "before_status": "posted",
                "after_status": "posted",
                "readable_after_restore": True,
            },
            {
                "entity": "stock_picking",
                "id": "WH/OUT/0001",
                "company_id": "co-rehearsal-a",
                "before_sha256": "e" * 64,
                "after_sha256": "e" * 64,
                "before_status": "done",
                "after_status": "done",
                "readable_after_restore": True,
            },
        ],
        "cross_tenant_probe": {
            "source_company_id": "co-rehearsal-a",
            "target_company_id": "co-rehearsal-b",
            "denied": True,
            "http_status": 403,
            "returned_rows": 0,
        },
        "balance_receipt_checks": [
            {"name": "trial_balance_debits", "before": "2317.00", "after": "2317.00", "currency": "RWF"},
            {"name": "trial_balance_credits", "before": "2317.00", "after": "2317.00", "currency": "RWF"},
            {"name": "cash_balance", "before": "1658.00", "after": "1658.00", "currency": "RWF"},
            {"name": "customer_receipt_total", "before": "488.00", "after": "488.00", "currency": "RWF"},
            {"name": "customer_receipt_count", "before": 6, "after": 6, "currency": "COUNT"},
        ],
        "scheduled_task_receipt": {
            "task_id": "sched-20261220-001",
            "task_name": "projection_checkpoint_reconcile",
            "worker": "workflow-worker",
            "status": "completed",
            "completed_at": "2026-12-20T18:12:00Z",
            "receipt_sha256": "f" * 64,
            "duplicate_executions": 0,
        },
        "rollback_evidence": {
            "rehearsed": True,
            "previous_compatible_revision": previous_revision,
            "destructive_db_writes": False,
            "schema_downgrade_attempted": False,
            "excluded_db_services": list(FORBIDDEN_ROLLBACK_DB_SERVICES),
            "restored_services": [
                {"service": "api-gateway", "image": prev_gateway_image, "verified": True},
                {"service": "web", "image": prev_web_image, "verified": True},
                {"service": "workflow-worker", "image": prev_runtime_image, "verified": True},
                {"service": "projection-worker", "image": prev_runtime_image, "verified": True},
                {"service": "api-server", "image": prev_runtime_image, "verified": True},
            ],
            "post_recovery_readiness": "ready",
            "catalog_version_verified": pg["application_catalog_version"],
            "recovery_command": "bash scripts/railway-stack-release.sh recover-services ...",
            "evidence_sha256": "0" * 64,
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bundle",
        type=Path,
        help="Path to the isolated restore & release rehearsal JSON bundle.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "release-compatibility-manifest.json",
        help="Path to release-compatibility-manifest.json.",
    )
    parser.add_argument("--output-json", type=Path, help="Write structured JSON report to this path.")
    parser.add_argument("--output-md", type=Path, help="Write Markdown report to this path.")
    parser.add_argument(
        "--emit-sample-bundle",
        type=Path,
        help="Write a reference rehearsal bundle matching the manifest and exit.",
    )
    args = parser.parse_args(argv)

    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"rehearse-isolated-restore: failed to read manifest: {exc}", file=sys.stderr)
        return 2

    if args.emit_sample_bundle:
        sample = build_reference_bundle(manifest)
        args.emit_sample_bundle.parent.mkdir(parents=True, exist_ok=True)
        args.emit_sample_bundle.write_text(json.dumps(sample, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote sample rehearsal bundle to {args.emit_sample_bundle}")
        return 0

    if not args.bundle:
        parser.error("--bundle is required unless --emit-sample-bundle is specified")

    try:
        bundle = json.loads(args.bundle.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"rehearse-isolated-restore: failed to read bundle: {exc}", file=sys.stderr)
        return 2

    report = verify_rehearsal_bundle(bundle, manifest)
    rendered_json = json.dumps(report, indent=2) + "\n"
    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(rendered_json, encoding="utf-8")
    if args.output_md:
        args.output_md.parent.mkdir(parents=True, exist_ok=True)
        args.output_md.write_text(render_markdown(report), encoding="utf-8")

    print(rendered_json, end="")
    if not report["passed"]:
        print(f"rehearse-isolated-restore: FAILED ({len(report['failures'])} error(s))", file=sys.stderr)
        for failure in report["failures"]:
            print(f"  - {failure}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
