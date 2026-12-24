#!/usr/bin/env python3
"""Check an offline evidence pack. This command never contacts or changes a tenant."""
from __future__ import annotations

import argparse
from datetime import date
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import sys


class Rejected(ValueError):
    """Only fixed diagnostic codes may leave the verifier."""


def require(condition, code):
    if not condition:
        raise Rejected(code)


def object_once(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate_key")
        result[key] = value
    return result


def no_float(_):
    raise Rejected("use_decimal_strings")


def no_boolean_counts(value):
    # JSON false compares equal to zero in Python. Never accept it as evidence
    # for a zero-effect check. Owner facts can have their own boolean fields.
    if isinstance(value, dict):
        for field, child in value.items():
            if field != "facts":
                no_boolean_counts(child)
    elif isinstance(value, list):
        for child in value:
            no_boolean_counts(child)
    else:
        require(type(value) is not bool, "boolean_counter")


def checksum(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def hex_id(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def identifier(value):
    return isinstance(value, str) and re.fullmatch("[1-9][0-9]{0,19}", value) and int(value) < 2**64


def count(value):
    return type(value) is int and value >= 0


def money(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,6})?", value),
            "invalid_decimal")
    return Decimal(value)


def tenant_controls(c):
    """Refresh against the December audit. A drift needs a separately reviewed baseline."""
    require(c["documentId"] == "4101" and c["retainedDatasets"] == [24, 26, 27, 28, 29]
            and c["destructiveMigrations"] == 0 and c["successors"] == 5, "T01_originals")
    require(c["uniqueRows"] == 1368 and c["shopRows"] == [699, 513, 156]
            and c["dailyRows"] == 217 and c["periodRows"] == 1151
            and c["unverifiedCohortMerges"] == 0, "T02_coverage")
    require(c["labels"] == 20 and c["inactiveHits"] == 1244 and c["unmatchedByLabel"] == [119, 5]
            and c["repeatedLabels"] == [213, 122, 133] and c["generatedHistCodes"] == 0, "T03_identity")
    require(c["sections"] == 37 and c["dates"] == 36 and c["dailyRwf"] == 2961469
            and c["postedEqualLowHighMissing"] == [20, 6, 4, 2, 4]
            and c["unverifiedHeading"] == "2024-05-07", "T04_controls")
    require(c["duplicateControls"] == [[4760, 84280], [4802, 84280]]
            and c["duplicateDecisions"] in (0, 1) and c["duplicateEffects"] == 0, "T05_duplicates")
    require(c["unresolvedProductRows"] == [5067, 5149] and c["guessedProducts"] == 0, "T07_product")
    require(c["draftShortfallRwf"] == {"2024-04-28": 26303, "2024-05-11": 5611,
                                         "2024-05-12": 156877, "2024-05-13": 21750}
            and c["grossShortfallRwf"] == sum(c["draftShortfallRwf"].values()), "T08_drafts")
    require(c["draftOverageRwf"] == [1, 1] and c["lineOverageRwf"] == 1
            and c["silentAdjustments"] == 0, "T09_rounding")
    require(c["unmatchedDates"] == ["2024-04-17", "2024-04-27", "2024-05-14", "2024-05-15"]
            and c["unmatchedRwf"] == 309084 and c["autoCreatedJournals"] == 0, "T10_missing")
    rows = c["electricity"]
    require(len(rows) == 28 and len({r["row"] for r in rows}) == 28
            and {4271, 5175} <= {r["row"] for r in rows} and c["expenseDataset"] == 30
            and all(count(r["row"]) and r["row"] > 0 and count(r["rwf"]) and r["rwf"] > 0 for r in rows)
            and sum(r["rwf"] for r in rows) == 86260 and c["expensePostingsAdded"] == 0, "T11_electricity")
    linked = [r for r in rows if r["status"] == "verified"]
    require(len({r["journalId"] for r in linked}) == len(linked)
            and all(identifier(r["journalId"]) and hex_id(r["readback"]) for r in linked)
            and all(r["status"] in ("held", "verified") for r in rows), "T11_evidence")
    require(c["customerSummaries"] == 6 and money(c["customerKg"]) == Decimal("2469.25")
            and c["customerRwf"] == 9356375 and c["unlocatedCounts"] == 4
            and c["inferredPayments"] == c["stockApplied"] == 0, "T12_separation")


def check_roles(probes, scope):
    # These are role fixtures. Projection is set by actual grants. An employee
    # without accounting permissions must receive no totals.
    allowed = {"owner": {"evidence"}, "finance": {"summary", "evidence", "denied"},
               "sales": {"summary", "denied"}, "importer": {"summary", "denied"},
               "restricted": {"denied"}}
    require(set(probes) == set(allowed), "T14_missing_role")
    for role, modes in allowed.items():
        probe = probes[role]
        require(set(probe) == {"scope", "projection", "screens", "payload"}
                and probe["scope"] == scope and probe["projection"] in modes, "T14_role_scope")
        screens = probe["screens"]
        require(set(screens) == {"sales", "products", "accounting", "warehouse", "reports", "harness"}
                and all(hex_id(value) for value in screens.values()), "T14_screens")
        data = probe["payload"]
        if probe["projection"] == "denied":
            require(data == {}, "T14_denied_disclosure")
        else:
            require(set(data) == ({"totals", "details"} if probe["projection"] == "evidence" else {"totals"})
                    and data["totals"] == probes["owner"]["payload"]["totals"], "T14_totals")
            if probe["projection"] == "evidence":
                require(data == probes["owner"]["payload"], "T14_evidence")


COUNTERS = {"historicalRows", "links", "postings", "orders", "payments", "stockMoves",
            "products", "receipts", "draftWrites"}


def snapshot(view, scope):
    require(view["scope"] == scope and set(view["counts"]) == COUNTERS
            and all(count(n) for n in view["counts"].values()), "snapshot_scope_or_counts")
    for key in ("posted", "draft"):
        entry = view[key]
        require(identifier(entry["id"]) and entry["state"] == key and entry["currency"] == "RWF"
                and money(entry["amount"]) > 0 and hex_id(entry["revision"])
                and date.fromisoformat(entry["date"]).isoformat() == entry["date"], "journal_snapshot")
    require(view["posted"]["id"] != view["draft"]["id"], "target_collision")


def readback(rows, journal, proof):
    # Match Rust CoverageRow declaration order. The facts are taken verbatim
    # from the owner export, never reconstructed from UI labels.
    ordered = []
    for row in rows:
        facts = row["facts"]
        require(all(count(row[k]) and row[k] > 0 for k in ("record", "batch", "item", "revision"))
                and identifier(row["product"]) and facts["productId"] == row["product"]
                and facts["kind"] == "shop_sale" and facts["unit"] == "kg"
                and facts["shop"].strip() and facts["canonicalProductName"].strip()
                and money(facts["quantity"]) > 0
                and facts["sku"].strip() and not facts["sku"].strip().upper().startswith("HIST")
                and facts["currency"] == journal["currency"] and row["day"] == journal["date"]
                and money(facts["quantity"]) * money(facts["unitPrice"]) == money(facts["amount"]),
                "T06_bad_detail")
        ordered.append({k: row[k] for k in ("record", "batch", "item", "revision", "product", "day", "facts")})
    require(len({row["record"] for row in rows}) == len(rows) == 2
            and len({(row["batch"], row["item"]) for row in rows}) == 2
            and len({row["facts"]["shop"] for row in rows}) == 1
            and sum(money(row["facts"]["amount"]) for row in rows) == money(journal["amount"]),
            "T06_coverage")
    require(checksum(["shop-sales-readback-v1", journal["id"], sorted(ordered, key=lambda x: x["record"])])
            == proof["readback"], "T06_readback")


def check_link(pack, scope, group, company):
    before, after = pack["before"], pack["after"]
    journal = before["posted"]
    approval, receipt = pack["approval"], pack["receipt"]
    require(approval["scope"] == receipt["scope"] == scope
            and hex_id(approval["actorDigest"]) and approval["role"] in ("owner", "finance")
            and count(approval["grant"]) and approval["grant"] > 0
            and approval["groupIds"] == [group["id"]] and approval["selection"] == group["selection"]
            and approval["revision"] == group["revision"]
            and receipt["selection"] == approval["selection"] and receipt["grant"] == approval["grant"]
            and receipt["executorDigest"] == approval["actorDigest"], "approval_mismatch")
    require(receipt["status"] == "verified" and receipt["groupId"] == group["id"]
            and receipt["journalId"] == journal["id"] and receipt["operationType"] == "journal"
            and receipt["operationId"] == checksum(["posted-shop-sale", scope["organizationId"], company, journal["id"]])
            and hex_id(receipt["readback"]), "T06_receipt")
    rows = pack["coverageRows"]
    readback(rows, journal, receipt)
    ids = {str(r["record"]) for r in rows}
    require(len(receipt["recordIds"]) == 2 and ids == set(receipt["recordIds"]), "T06_ids")
    require(len(pack["sourceLinks"]) == 2 and {s["recordId"] for s in pack["sourceLinks"]} == ids
            and all(s["groupId"] == group["id"] and s["scope"] == scope
                    and s["journalId"] == journal["id"] for s in pack["sourceLinks"]), "T06_lineage")
    if company == "4097":
        expected = {4902: Decimal("41496"), 4923: Decimal("3395")}
        actual = {str(r["record"]): money(r["facts"]["amount"]) for r in rows}
        require(len({r["product"] for r in rows}) == 2
                and all(money(r["facts"]["unitPrice"]) == 3500 for r in rows)
                and {s["row"]: actual[s["recordId"]] for s in pack["sourceLinks"]} == expected,
                "T06_source_rows")
    require(after["posted"] == journal and after["draft"] == before["draft"], "journal_mutated")
    changes = {key: after["counts"][key] - before["counts"][key] for key in COUNTERS}
    require(changes == dict.fromkeys(COUNTERS, 0) | {"links": 1, "historicalRows": 2, "receipts": 1},
            "unexpected_effect")
    replay = pack["replay"]
    require(replay["snapshot"] == after and replay["receipt"] == receipt
            and replay["rowPrompts"] == replay["newEffects"] == 0
            and {receipt["producer"], replay["producer"]} == {"erp", "harness"}, "T13_replay")
    owner = pack["roles"]["owner"]["payload"]
    require(owner["totals"] == [{"currency": "RWF", "amount": journal["amount"], "lines": 2,
                                 "journals": 1, "from": journal["date"], "through": journal["date"]}]
            and len(owner["details"]) == 2 and {r["recordId"] for r in owner["details"]} == ids
            and all(r["journalId"] == journal["id"] for r in owner["details"]), "T14_coverage")


def rehearsal(pack, scope, first):
    require(pack["environment"] == "disposable", "rehearsal_environment")
    denials = pack["denials"]
    require(set(denials) == {"revoked", "otherCompany", "staleAlias", "changedPrice", "secondReviewer",
                             "offlineApproval", "staleDraft", "writesPaused"}
            and all(d == {"result": "blocked", "effects": 0, "disclosed": 0} for d in denials.values()),
            "T13_denial")
    repair = pack["repair"]
    previous, current = repair["before"], repair["after"]
    require(repair["scope"] == scope and repair["status"] == "verified" and repair["role"] == "finance"
            and repair["selection"] != first["selection"] and hex_id(repair["selection"])
            and hex_id(repair["readback"]) and repair["recoveredReadback"] == repair["readback"]
            and repair["postingsAdded"] == 0 and repair["writes"] == 1, "T13_correction_receipt")
    require(previous["id"] == current["id"] == pack["before"]["draft"]["id"]
            and previous["revision"] != pack["before"]["draft"]["revision"]
            and previous["revision"] != current["revision"] and hex_id(previous["revision"])
            and hex_id(current["revision"]) and previous["state"] == current["state"] == "draft"
            and previous["accounts"] == current["accounts"] and len(set(current["accounts"])) == 2
            and all(identifier(account) for account in current["accounts"])
            and previous["debit"] == previous["credit"] == pack["before"]["draft"]["amount"]
            and current["debit"] == current["credit"] == first["proposedDraftAmount"],
            "T08_draft_readback")


def compare_export(pack, scope):
    """Cross-check a saved task response against the independently collected rehearsal."""
    export = pack["serverExport"]
    require(export["version"] == 1
            and export["scope"] == {k: scope[k] for k in ("organizationId", "companyId", "taskId")},
            "export_scope")
    approvals = export["approvals"]
    receipts = export["receipts"]
    require(isinstance(approvals, list) and isinstance(receipts, list), "export_shape")
    if pack["phase"] == "preview":
        return
    expected = pack["receipt"]
    matches = [r for r in receipts if r["operationId"] == expected["operationId"]]
    require(len(matches) == 1, "export_operation")
    saved = matches[0]
    require(all(saved[k] == expected[k] for k in ("executorDigest", "grant", "selection", "status",
            "operationType", "groupId", "journalId", "readback"))
            and saved["targetId"] == expected["journalId"] and sorted(saved["recordIds"]) == sorted(expected["recordIds"]),
            "export_receipt")
    require(sum(all(a[k] == pack["approval"][k] for k in ("actorDigest", "grant", "selection", "revision", "groupIds"))
                for a in approvals) == 1, "export_approval")
    links = {s["recordId"]: s["row"] for s in pack["sourceLinks"]}
    refs = [{"recordId": str(row["record"]), "batchId": str(row["batch"]), "itemId": str(row["item"]),
             "revision": row["revision"], "productId": row["product"], "row": links[str(row["record"])],
             "sourceSha256": scope["sourceSha256"], "factsDigest": checksum(row["facts"])}
            for row in sorted(pack["coverageRows"], key=lambda r: r["record"])]
    require(saved["coverageReferences"] == refs, "export_lineage")


def verify(pack, *, organization_id, company_id, build, contract, source_sha256, phase):
    no_boolean_counts(pack)
    scope = pack["scope"]
    require(pack["version"] == 1 and phase in ("preview", "link", "rehearsal")
            and pack["phase"] == phase and pack["environment"] in ("disposable", "pilot")
            and identifier(organization_id) and identifier(company_id) and hex_id(source_sha256)
            and re.fullmatch("[0-9a-f]{40}|[0-9a-f]{64}", build) and contract.strip()
            and re.fullmatch("[0-9a-f]{32}", scope["taskId"])
            and scope == {"organizationId": organization_id, "companyId": company_id,
                          "build": build, "contract": contract, "sourceSha256": source_sha256,
                          "taskId": scope["taskId"]}, "scope_or_pin")
    snapshot(pack["before"], scope)
    snapshot(pack["after"], scope)
    group = pack["comparison"]
    require(group == pack["harnessComparison"] and group["scope"] == scope
            and all(hex_id(group[k]) for k in ("revision", "id", "heldId"))
            and group["id"] != group["heldId"] and group["targetId"] == pack["before"]["posted"]["id"]
            and group["draftId"] == pack["before"]["draft"]["id"]
            and group["postedDelta"] == group["stockDelta"] == group["paymentDelta"] == 0
            and money(group["proposedDraftAmount"]) != money(pack["before"]["draft"]["amount"]),
            "cross_surface_comparison")
    check_roles(pack["roles"], scope)
    if company_id == "4097":
        tenant_controls(pack["controls"])
        posted, draft = pack["before"]["posted"], pack["before"]["draft"]
        require((posted["date"], posted["amount"], draft["date"], draft["amount"], group["proposedDraftAmount"])
                == ("2024-04-24", "44891", "2024-05-12", "5580", "162457")
                and group["postedRows"] == [4902, 4923, 4926]
                and group["draftRows"] == [5599, 5604, 5609, 5623], "T06_T08_baseline")
    if phase == "preview":
        require(pack["before"] == pack["after"] and group["selection"] is None
                and not (set(pack) & {"approval", "receipt", "repair", "replay"}), "preview_wrote")
    else:
        require(hex_id(group["selection"]), "selection_missing")
        check_link(pack, scope, group, company_id)
        if phase == "rehearsal":
            rehearsal(pack, scope, group)
        else:
            require("repair" not in pack and "denials" not in pack, "unexpected_rehearsal")
    if "serverExport" in pack:
        compare_export(pack, scope)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    for name in ("organization-id", "company-id", "build", "contract", "source-sha256"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--phase", choices=("preview", "link", "rehearsal"), required=True)
    args = vars(parser.parse_args())
    try:
        with args.pop("pack").open("rb") as f:
            raw = f.read(8_388_609)
        require(len(raw) <= 8_388_608, "size_limit")
        verify(json.loads(raw, object_pairs_hook=object_once, parse_float=no_float, parse_constant=no_float), **args)
    except Rejected as exc:
        print(json.dumps({"result": "rejected", "check": str(exc)}))
        return 1
    except (OSError, KeyError, TypeError, ValueError, AttributeError, ArithmeticError, RecursionError):
        print('{"result":"rejected","check":"invalid_export"}')
        return 1
    print(json.dumps({"result": "consistent", "phase": args["phase"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
