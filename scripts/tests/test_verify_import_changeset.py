"""Synthetic exports for the offline acceptance gate. Never use as pilot evidence."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import verify_import_changeset as gate


PINS = dict(organization_id="7", company_id="4097", build="b" * 40,
            contract="fixture-v1", source_sha256="a" * 64)


def controls():
    return {
        "documentId": "4101", "retainedDatasets": [24, 26, 27, 28, 29], "destructiveMigrations": 0,
        "successors": 5, "uniqueRows": 1368, "shopRows": [699, 513, 156],
        "dailyRows": 217, "periodRows": 1151, "unverifiedCohortMerges": 0,
        "labels": 20, "inactiveHits": 1244, "unmatchedByLabel": [119, 5],
        "repeatedLabels": [213, 122, 133], "generatedHistCodes": 0, "sections": 37,
        "dates": 36, "dailyRwf": 2961469, "postedEqualLowHighMissing": [20, 6, 4, 2, 4],
        "unverifiedHeading": "2024-05-07", "duplicateControls": [[4760, 84280], [4802, 84280]],
        "duplicateDecisions": 1, "duplicateEffects": 0, "unresolvedProductRows": [5067, 5149],
        "guessedProducts": 0, "draftShortfallRwf": {"2024-04-28": 26303, "2024-05-11": 5611,
                                                    "2024-05-12": 156877, "2024-05-13": 21750},
        "grossShortfallRwf": 210541, "draftOverageRwf": [1, 1], "lineOverageRwf": 1,
        "silentAdjustments": 0, "unmatchedDates": ["2024-04-17", "2024-04-27", "2024-05-14", "2024-05-15"],
        "unmatchedRwf": 309084, "autoCreatedJournals": 0, "expenseDataset": 30, "expensePostingsAdded": 0,
        "electricity": [{"row": r, "rwf": 5260 if r == 5175 else 3000, "status": "held"}
                        for r in [*range(4271, 4298), 5175]],
        "customerSummaries": 6, "customerKg": "2469.25", "customerRwf": 9356375, "unlocatedCounts": 4,
        "inferredPayments": 0, "stockApplied": 0,
    }


def pack(phase="link"):
    scope = {"organizationId": "7", "companyId": "4097", "build": PINS["build"],
             "contract": PINS["contract"], "sourceSha256": PINS["source_sha256"], "taskId": "d" * 32}
    before = {"scope": scope, "counts": dict.fromkeys(gate.COUNTERS, 0),
              "posted": {"id": "41", "revision": "4" * 64, "state": "posted", "currency": "RWF",
                         "date": "2024-04-24", "amount": "44891"},
              "draft": {"id": "42", "revision": "5" * 64, "state": "draft", "currency": "RWF",
                        "date": "2024-05-12", "amount": "5580"}}
    comparison = {"scope": scope, "id": "1" * 64, "heldId": "2" * 64, "revision": "3" * 64,
                  "selection": None if phase == "preview" else "6" * 64,
                  "targetId": "41", "draftId": "42", "postedDelta": 0, "paymentDelta": 0, "stockDelta": 0,
                  "proposedDraftAmount": "162457", "postedRows": [4902, 4923, 4926],
                  "draftRows": [5599, 5604, 5609, 5623]}
    screens = {s: gate.checksum(s) for s in ("sales", "products", "accounting", "warehouse", "reports", "harness")}
    totals = [] if phase == "preview" else [{"currency": "RWF", "amount": "44891", "lines": 2,
                                            "journals": 1, "from": "2024-04-24", "through": "2024-04-24"}]
    details = [] if phase == "preview" else [{"recordId": r, "journalId": "41"} for r in ("11", "12")]
    roles = {role: {"projection": "denied", "payload": {}, "screens": screens, "scope": scope}
             for role in ("owner", "finance", "importer", "sales", "restricted")}
    roles["owner"].update(projection="evidence", payload={"totals": totals, "details": details})
    roles["sales"].update(projection="summary", payload={"totals": totals})
    result = {"scope": scope, "version": 1, "phase": phase, "environment": "disposable",
              "controls": controls(), "before": before, "after": deepcopy(before),
              "comparison": comparison, "harnessComparison": deepcopy(comparison), "roles": roles}
    if phase == "preview":
        return result
    result["after"]["counts"].update(links=1, historicalRows=2, receipts=1)
    result["approval"] = {"scope": scope, "actorDigest": "a" * 64, "role": "owner", "grant": 1,
                          "groupIds": [comparison["id"]], "selection": "6" * 64, "revision": "3" * 64}
    rows = [{"record": record, "batch": 24, "item": record, "revision": 3,
             "product": str(product), "day": "2024-04-24",
             "facts": {"kind": "shop_sale", "productId": str(product), "unit": "kg",
                       "shop": "Shop A", "canonicalProductName": "Product " + str(product),
                       "sku": "PRD-" + str(product), "currency": "RWF",
                       "quantity": qty, "unitPrice": "3500", "amount": value}}
            for record, product, qty, value in [(11, 6, "11.856", "41496"), (12, 7, "0.97", "3395")]]
    result["coverageRows"] = rows
    result["sourceLinks"] = [{"scope": scope, "groupId": comparison["id"], "recordId": rec,
                              "journalId": "41", "row": row} for rec, row in [("11", 4902), ("12", 4923)]]
    result["receipt"] = {"scope": scope, "executorDigest": "a" * 64, "grant": 1, "selection": "6" * 64,
                         "groupId": comparison["id"], "status": "verified", "recordIds": ["11", "12"],
                         "operationType": "journal", "journalId": "41", "producer": "erp",
                         "operationId": gate.checksum(["posted-shop-sale", "7", "4097", "41"]),
                         "readback": gate.checksum(["shop-sales-readback-v1", "41", rows])}
    result["replay"] = {"snapshot": deepcopy(result["after"]), "receipt": deepcopy(result["receipt"]),
                        "producer": "harness", "rowPrompts": 0, "newEffects": 0}
    if phase == "rehearsal":
        result["denials"] = {name: {"result": "blocked", "effects": 0, "disclosed": 0}
                             for name in ("revoked", "otherCompany", "staleAlias", "changedPrice", "secondReviewer",
                                          "offlineApproval", "staleDraft", "writesPaused")}
        result["repair"] = {"scope": scope, "status": "verified", "role": "finance", "selection": "7" * 64,
                            "readback": "8" * 64, "recoveredReadback": "8" * 64, "postingsAdded": 0, "writes": 1,
                            "before": {"id": "42", "state": "draft", "revision": "9" * 64, "accounts": ["1", "2"],
                                       "debit": "5580", "credit": "5580"},
                            "after": {"id": "42", "state": "draft", "revision": "a" * 64, "accounts": ["1", "2"],
                                      "debit": "162457", "credit": "162457"}}
    return result


class Acceptance(unittest.TestCase):
    def test_all_phases(self):
        for phase in ("preview", "link", "rehearsal"):
            gate.verify(pack(phase), phase=phase, **PINS)

    def test_preview_has_no_effects(self):
        data = pack("preview")
        data["after"]["counts"]["payments"] += 1
        with self.assertRaisesRegex(gate.Rejected, "preview_wrote"):
            gate.verify(data, phase="preview", **PINS)

    def test_fails_closed_for_scope_role_and_business_drift(self):
        for path, replacement in [
            ("approval.selection", "b" * 64), ("scope.companyId", "10"), ("scope.sourceSha256", "9" * 64),
            ("comparison.heldId", "1" * 64), ("roles.restricted.payload", {"amount": 1}),
            ("roles.sales.payload.details", []), ("after.counts.stockMoves", 1), ("after.counts.links", 2),
            ("receipt.operationId", "4" * 64), ("replay.newEffects", 1), ("replay.rowPrompts", 1),
            ("replay.newEffects", False),
            ("replay.receipt.recordIds", ["11", "13"]), ("replay.producer", "erp"),
            ("controls.draftOverageRwf", [0, 0]), ("controls.grossShortfallRwf", 210540),
            ("controls.guessedProducts", 1), ("controls.electricity", []), ("controls.dailyRows", 1368),
            ("denials.writesPaused.effects", 1), ("repair.after.credit", "162458"),
            ("repair.after.state", "posted"), ("environment", "pilot")]:
            with self.subTest(path=path):
                data = pack("rehearsal")
                target = data
                *parents, field = path.split(".")
                for name in parents:
                    target = target[name]
                target[field] = replacement
                with self.assertRaises(gate.Rejected):
                    gate.verify(data, phase="rehearsal", **PINS)

    def test_digest_binds_saved_record_independently_of_replayed_receipt(self):
        data = pack()
        data["coverageRows"][0]["revision"] += 1
        with self.assertRaisesRegex(gate.Rejected, "T06_readback"):
            gate.verify(data, phase="link", **PINS)

    def test_scoped_server_export(self):
        data = pack()
        receipt = {k: v for k, v in data["receipt"].items() if k not in ("scope", "producer")}
        receipt["targetId"] = "41"
        receipt["coverageReferences"] = [
            {"recordId": str(row["record"]), "batchId": "24", "itemId": str(row["item"]),
             "revision": 3, "productId": row["product"], "row": link["row"],
             "sourceSha256": PINS["source_sha256"], "factsDigest": gate.checksum(row["facts"])}
            for row, link in zip(data["coverageRows"], data["sourceLinks"])]
        approval = {k: v for k, v in data["approval"].items() if k not in ("scope", "role")}
        data["serverExport"] = {
            "version": 1, "scope": {k: data["scope"][k] for k in ("organizationId", "companyId", "taskId")},
            "approvals": [approval], "receipts": [receipt]}
        gate.verify(data, phase="link", **PINS)
        receipt["coverageReferences"][0]["row"] += 1
        with self.assertRaisesRegex(gate.Rejected, "export_lineage"):
            gate.verify(data, phase="link", **PINS)

    def test_cli_never_echoes_export(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pack.json"
            args = [sys.executable, "-I", "-B", str(SCRIPTS / "verify_import_changeset.py"), str(path),
                    "--phase", "link"]
            for key, value in PINS.items():
                args.extend(["--" + key.replace("_", "-"), value])
            for body, code in [(json.dumps(pack()), 0), ('{"private":"sensitive","private":false}', 1),
                               ('{"private":"sensitive","n":1.5}', 1), ("sensitive", 1)]:
                path.write_text(body)
                run = subprocess.run(args, capture_output=True, text=True)
                self.assertEqual(run.returncode, code)
                self.assertNotIn("sensitive", run.stdout + run.stderr)
                self.assertIn("result", json.loads(run.stdout))


if __name__ == "__main__":
    unittest.main()
