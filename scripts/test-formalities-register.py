"""Black-box Phase 1 acceptance on an ephemeral localhost SpacetimeDB.

Creates two fresh unnamed modules and four local identities. Never imports a
developer token or connects to a configured cloud server. Stop the disposable
server afterwards. Run with a dev WASM, including the accounting test seed.
"""
import argparse
import base64
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def run(port, wasm, api_test):
    base = f"http://127.0.0.1:{port}/v1"

    def post(path, body=b"", actor=None, media="application/json", denied=None):
        headers = {"Content-Type": media}
        if actor:
            headers["Authorization"] = "Bearer " + actor["token"]
        try:
            with urlopen(Request(base + path, body, headers), timeout=420) as response:
                raw = response.read()
        except HTTPError as error:
            message = error.read().decode()
            if denied and error.code in (400, 401, 403, 404, 530) and denied in message:
                return
            raise RuntimeError(f"{path} {error.code}: {message[:700]}") from error
        if denied:
            raise AssertionError(f"{path} unexpectedly succeeded")
        return json.loads(raw) if raw else None

    if api_test:
        tests = subprocess.check_output([api_test, "--list"], text=True)
        if "http_app::formalities_test::live_formality_readers: test" not in tests:
            raise ValueError("Expected the api-server library test binary built for this branch")

    owner, reviewer, other = (post("/identity") for _ in range(3))
    db = post("/database", wasm.read_bytes(), owner, "application/wasm")["Success"]
    path = "/database/" + db["database_identity"]
    print("Created isolated database", db["database_identity"], flush=True)

    def call(name, *args, actor=owner, denied=None):
        return post(path + "/call/" + name, json.dumps(args).encode(), actor, denied=denied)

    def sql(statement, actor=owner, denied=None):
        result = post(path + "/sql", statement.encode(), actor, "text/plain", denied)
        if result is not None:
            return result[0]["rows"]

    def key(user):
        return list(bytes.fromhex(user["identity"].removeprefix("0x")))

    call("run_accounting_post_invoice_test")
    org, role = sql("SELECT organization_id, role_id FROM user_organization WHERE is_active = true")[0]
    company, currency = sql(f"SELECT id, currency_id FROM company WHERE organization_id = {org}")[0]
    none = [1, []]
    call("create_company", org, ["Sibling", "SIB", currency, 12, 31, False] + [none] * 8)
    sibling = sql(f"SELECT id FROM company WHERE organization_id = {org} AND code = 'SIB'")[0][0]
    for member in [reviewer, other]:
        call("add_user_to_organization", {"__identity__": "0x" + member["identity"].removeprefix("0x")}, org,
             [role, [0, company], none, none, none, True, False, none])
    due = 1900000000000000
    call("create_tax_deadline", org, [[0, company], none, [0, []], "Prior return", none,
                                     [due], none, none, [7], False])
    tax, updated = sql(f"SELECT id, updated_at FROM tax_deadline WHERE organization_id = {org}")[0]
    content = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII=")
    digest = hashlib.sha256(content).hexdigest()
    object_id = "0123456789abcdef0123456789abcdef"
    call("create_document", org, [0, company], ["Receipt", none, "proof.png", len(content),
         "image/png", f"/api/documents/blobs/object/{org}/test/{object_id}", digest,
         none, none, none, none, [], False, none, none, none, none, none])
    doc, version = sql(f"SELECT document_id, id FROM document_version WHERE organization_id = {org}")[0]
    create = {"kind": "Tax", "migration": {"deadline_id": tax, "updated_micros": updated[0], "reopen": False},
              "action": {"Create": {"title": "Private review", "due_micros": due,
                                    "owner": key(owner), "reviewer": key(reviewer)}}}

    def change(actor, name, rev, data, denied=None, scope=company):
        call("change_formality", org, scope, occurrence if rev else 0, rev, name,
             json.dumps(data, separators=(",", ":")), actor=actor, denied=denied)

    def snapshot():
        return sql(f"SELECT id, obligation_id, revision, snapshot_json FROM formal_occurrence WHERE organization_id = {org}")

    change(owner, "import", 0, create)
    [(occurrence, obligation, revision, first)] = snapshot()
    assert revision == 1 and json.loads(first)["state"] == "Open"
    change(owner, "import", 0, create)
    change(owner, "other-import", 0, create, "Conflict")
    change(owner, "import", 0, {**create, "kind": "Permit"}, "Conflict")
    change(owner, "foreign", 0, create, "Company not found", company + 99999)
    change(owner, "sibling-import", 0, create, "unavailable", sibling)
    change(owner, "sibling-write", 1, {"action": "RequestReview"}, "unavailable", sibling)
    change(other, "unrelated", 1, {"action": "RequestReview"}, "unavailable")
    call("complete_tax_deadline", org, tax, denied="linked obligation")
    for table in ["formal_obligation", "formal_occurrence", "formal_receipt"]:
        sql(f"SELECT * FROM {table}", other, "private")
    attach = {"action": {"Attach": {"document_id": doc, "version_id": version}}}
    change(owner, "bad-proof", 1, {"action": {"Attach": {"document_id": doc, "version_id": version + 1}}}, "unavailable")
    change(owner, "attach", 1, attach)
    change(owner, "stale", 1, attach, "Conflict")
    change(owner, "request", 2, {"action": "RequestReview"})
    change(owner, "self", 3, {"action": "Verify"}, "unavailable")
    change(reviewer, "accept", 3, {"action": "Verify"})
    change(reviewer, "accept", 3, {"action": "Verify"})
    change(owner, "import", 0, create)
    assert len(snapshot()) == 1 and json.loads(snapshot()[0][3])["state"] == "Verified"
    deadline = f"SELECT tax_obligation_id, due_date, status FROM tax_deadline WHERE id = {tax}"
    assert sql(deadline) == [[[0, obligation], [due], [3, []]]]
    events = sql(f"SELECT revision, receipt_json FROM formal_receipt WHERE occurrence_id = {occurrence}")
    assert [r[0] for r in sorted(events)] == [1, 2, 3, 4]
    assert json.loads(sorted(events)[-1][1])["actor"] == key(reviewer)
    # Rebuild the private projection and link independently from the durable journal.
    journal = sql(f"SELECT commit_sequence, ordinal, table_name, row_json FROM organization_row_change WHERE organization_id = {org}")
    restored = {}
    for _, _, table, raw in sorted(journal):
        if table in ("formal_obligation", "formal_receipt", "formal_occurrence", "tax_deadline"):
            row = json.loads(raw[1] if isinstance(raw, list) else raw)
            restored[table, row["id"]] = row
    assert restored["formal_occurrence", occurrence]["snapshot_json"] == snapshot()[0][3]
    assert restored["formal_obligation", obligation]["tax_deadline_id"] == {"some": tax}
    assert restored["tax_deadline", tax]["tax_obligation_id"] == {"some": obligation}
    assert sorted((r["revision"], r["receipt_json"]) for (t, _), r in restored.items()
                  if t == "formal_receipt") == sorted(map(tuple, events))

    def check_reads(locked=False, revoked=False, reversed_link=False):
        if not api_test:
            return
        with tempfile.TemporaryDirectory() as root:
            key_path = f"org-{org}/test/{object_id}"
            file = Path(root) / key_path
            file.parent.mkdir(parents=True)
            file.with_suffix(".bin").write_bytes(content)
            file.with_suffix(".meta.json").write_text(json.dumps({
                "organizationId": org, "companyId": company, "objectKey": key_path, "fileName": "proof.png",
                "contentType": "image/png", "expectedSize": len(content), "expectedChecksum": digest,
                "residency": "test", "createdBy": owner["identity"], "completed": True,
                "actualSize": len(content), "actualChecksum": digest, "purpose": "document",
            }))
            fixture = {"owner": owner, "reviewer": reviewer, "other": other, "port": port, "org": org,
                       "company": company, "sibling": sibling, "id": occurrence, "database": db["database_identity"],
                       "reversed": reversed_link, "tax": tax, "due": due,
                       "root": root, "locked": locked, "revoked": revoked, "version": version,
                       "create": json.dumps(create, separators=(",", ":")), "digest": digest}
            subprocess.run([api_test, "live_formality_readers", "--ignored", "--nocapture"],
                           input=json.dumps(fixture), text=True, check=True)

    check_reads(False)
    call("lock_document", org, doc, none)
    change(reviewer, "accept", 3, {"action": "Verify"}, "unavailable")
    check_reads(True)
    call("unlock_document", org, doc)
    reviewer_id = {"__identity__": "0x" + reviewer["identity"].removeprefix("0x")}
    call("remove_user_from_organization", reviewer_id, org)
    change(reviewer, "accept", 3, {"action": "Verify"}, "membership required")
    check_reads(revoked=True)
    change(owner, "correct", 4, {"action": {"Correct": {"reason": "Recheck"}}})
    change(owner, "undo", 5, {"action": {"Cancel": {"reason": "Reverse mapping"}}})
    change(owner, "undo", 5, {"action": {"Cancel": {"reason": "Reverse mapping"}}})
    assert sql(deadline) == [[none, [due], [0, []]]]
    check_reads(reversed_link=True)
    call("complete_tax_deadline", org, tax)
    print("Passed two-actor review, replay, conflicts, isolation and migration reversal", flush=True)

    # A one-off duty has no Accounting dependency. Exercise reassignment and
    # reasoned waiver independently of the verified checkpoint restored below.
    assignment = {"owner": key(owner), "reviewer": key(other)}
    permit = {"kind": "Permit", "action": {"Create": {
        **assignment, "title": "Operating permit", "due_micros": due,
    }}}
    change(owner, "permit", 0, permit)
    [manual_id] = [row[0] for row in snapshot() if row[0] != occurrence]
    for rev, action in enumerate([
        {"Assign": assignment}, {"Waive": {"reason": "No activity this period"}},
    ], start=1):
        call("change_formality", org, company, manual_id, rev, f"permit-{rev}",
             json.dumps({"action": action}))
    [manual] = [row for row in snapshot() if row[0] == manual_id]
    assert manual[2] == 3 and json.loads(manual[3])["state"] == "Waived"
    assert sql(deadline) == [[none, [due], [3, []]]]

    # Reconstruct the verified checkpoint, before reversal, into fresh sequences.
    # A test administrator seeds only the empty organization and registers a
    # distinct restorer. Never mark this partial restore ready for tenant traffic.
    watermark = max(row[0] for row in journal)
    checksum = sql(f"SELECT checksum FROM organization_commit WHERE organization_id = {org} AND sequence = {watermark}")[0][0]
    target = post("/database", wasm.read_bytes(), owner, "application/wasm")["Success"]
    path = "/database/" + target["database_identity"]
    call("run_accounting_post_invoice_test")
    restorer = post("/identity")
    call("register_cold_tier_service_identity", org, "local-formalities-test", "organization_reconstructor",
         {"__identity__": "0x" + restorer["identity"].removeprefix("0x")})
    run_id = "formalities-checkpoint"
    call("begin_organization_reconstruction", org, run_id, 1, watermark, checksum, actor=restorer)
    manifest = Path(__file__).resolve().parents[1] / ".contracts-staging/manifests/reconstruction-manifest.json"
    order = json.loads(manifest.read_text())["restore_order"]
    for index, table in enumerate(order, 1):
        values = [json.dumps(row) for (name, _), row in sorted(restored.items()) if name == table]
        args = (org, run_id, table, index, 0, True, values)
        call("apply_organization_reconstruction_batch", *args, actor=restorer)
        if values:
            call("apply_organization_reconstruction_batch", *args, actor=restorer)
    assert snapshot() == [[occurrence, obligation, 4, restored["formal_occurrence", occurrence]["snapshot_json"]]]
    assert sql(f"SELECT tax_deadline_id FROM formal_obligation WHERE id = {obligation}") == [[[0, tax]]]
    assert sql(deadline) == [[[0, obligation], [due], [3, []]]]
    assert sorted(sql(f"SELECT revision, receipt_json FROM formal_receipt WHERE occurrence_id = {occurrence}")) == sorted(events)
    print("Restored the original IDs, verified snapshot, full history and tax link in a fresh database")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wasm", type=Path)
    parser.add_argument("--port", type=int, default=39171)
    parser.add_argument("--api-test", type=Path, help="api-server lib test executable")
    args = parser.parse_args()
    run(args.port, args.wasm, args.api_test)
