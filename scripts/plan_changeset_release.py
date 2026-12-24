#!/usr/bin/env python3
"""Preview a single changeset release tuple offline. Never read or change the deployment."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys


# Pinned to Release::parse in effects.rs by test_plan_changeset_release.py.
SETTING = "LUMIERE_CHANGESET_WRITES"
PRODUCERS = ("erp", "harness")
ADAPTERS = ("journal", "period_sale", "customer_summary", "physical_count",
            "sku", "draft_amendment", "expense_link")


def native_id(value: str) -> str:
    if not re.fullmatch(r"[1-9][0-9]{0,19}", value) or int(value) >= 2**64:
        raise ValueError("Invalid native ID")
    return value


def scope(organization: str, company: str, producer: str, adapter: str) -> str:
    if producer not in PRODUCERS or adapter not in ADAPTERS:
        raise ValueError("Invalid producer or adapter")
    return "/".join((native_id(organization), native_id(company), producer, adapter))


def entries(current: str) -> set[str]:
    """Fail closed on unrecognised entries rather than discarding other pilots."""
    result = set()
    for entry in current.split(",") if current else ():
        parts = entry.strip(" \t\r\n").split("/")
        if len(parts) != 4:
            raise ValueError("Invalid entry")
        result.add(scope(*parts))
    return result


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate comparison key")
        result[key] = value
    return result


def access_snapshot(comparison: str, organization: str, company: str) -> set[str]:
    data = json.loads(comparison, object_pairs_hook=unique_object)
    if not isinstance(data, dict) or (data.get("organizationId"), data.get("companyId")) != (organization, company):
        raise ValueError("Comparison scope mismatch")
    access = data.get("writeAccess")
    if not isinstance(access, dict):
        raise ValueError("Missing server access")
    result = set()
    for producer, adapters in access.items():
        if producer not in PRODUCERS or not isinstance(adapters, list):
            raise ValueError("Invalid server access")
        for adapter in adapters:
            result.add(scope(organization, company, producer, adapter))
    return result


def preview(organization: str, company: str, producer: str, adapter: str,
            current: str | None, comparison: str | None) -> dict:
    target = scope(organization, company, producer, adapter)
    blockers = []
    result = {"mode": "preview", "setting": SETTING, "scope": target,
              "currentBlockers": blockers, "plan": None, "acceptance": "scripts/verify_import_changeset.md"}
    observed = None
    if comparison is None:
        blockers.append("server_access_unverified")
    else:
        try:
            observed = access_snapshot(comparison, organization, company)
        except (ValueError, RecursionError):
            blockers.append("invalid_or_unavailable_server_access")
        else:
            if target not in observed:
                blockers.append("producer_adapter_disabled")

    if current is None:
        blockers.append("current_settings_unavailable")
        return result
    try:
        existing = entries(current)
    except ValueError:
        blockers.append("invalid_current_settings")
        return result
    if comparison is not None and observed is None:
        return result
    if observed is not None:
        prefix = f"{organization}/{company}/"
        if {entry for entry in existing if entry.startswith(prefix)} != observed:
            blockers.append("settings_disagree_with_server")
            return result
    elif target not in existing:
        blockers.append("producer_adapter_disabled")

    # Preserve the complete original bytes, including entry order and spacing.
    added = target not in existing
    after = current + ("," if current else "") + target if added else current
    result["plan"] = {"action": "append" if added else "unchanged",
                      "expectedCurrent": current, "proposed": after, "rollback": current}
    return result


def read_local(path: Path, limit: int) -> str | None:
    try:
        if path.is_file():
            with path.open("rb") as file:
                data = file.read(limit + 1)
            if 0 < len(data) <= limit:
                return data.decode("utf-8")
    except (OSError, UnicodeError):
        pass
    return None


class Once(argparse.Action):
    """Reject ambiguous scopes or baselines instead of accepting the last flag."""

    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest) is not None:
            parser.error(f"Specify {option_string} exactly once")
        setattr(namespace, self.dest, values)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--organization-id", action=Once, type=native_id, required=True)
    parser.add_argument("--company-id", action=Once, type=native_id, required=True)
    parser.add_argument("--producer", action=Once, choices=PRODUCERS, required=True)
    parser.add_argument("--adapter", action=Once, choices=ADAPTERS, required=True)
    existing = parser.add_mutually_exclusive_group()
    existing.add_argument("--current-file", action=Once, type=Path, help=f"Complete raw value of {SETTING}")
    existing.add_argument("--confirmed-empty", action="store_true", help="Current setting is known to be empty")
    parser.add_argument("--comparison-file", action=Once, type=Path, help="Local same-company changeset comparison JSON")
    args = parser.parse_args()
    current = read_local(args.current_file, 1024 * 1024) if args.current_file else None
    if args.confirmed_empty:
        current = ""
    comparison = None
    if args.comparison_file:
        # A supplied but unreadable comparison must not bypass the cross-check.
        comparison = read_local(args.comparison_file, 32 * 1024 * 1024) or ""
    result = preview(args.organization_id, args.company_id, args.producer, args.adapter, current, comparison)
    print(json.dumps(result, indent=2))
    return 0 if result["plan"] is not None else 1


if __name__ == "__main__":
    sys.exit(main())
