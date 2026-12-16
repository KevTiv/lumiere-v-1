"""Black-box manual and scheduled duty acceptance on an ephemeral localhost SpacetimeDB.

Creates fresh unnamed modules and local identities. Never imports a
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


def run(port, wasm, api_test, scheduling=False):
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

    def check_reads(locked=False, revoked=False, reversed_link=False, rule_replay=None):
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
            if rule_replay:
                fixture["ruleReplay"] = rule_replay
            subprocess.run([api_test, "live_formality_readers", "--ignored", "--nocapture"],
                           input=json.dumps(fixture), text=True, check=True)

    if scheduling:
        from concurrent.futures import ThreadPoolExecutor
        import time

        def identity(user):
            return user["identity"].removeprefix("0x")

        worker = post("/identity")
        call("register_cold_tier_service_identity", org, "formalities-local-worker", "workflow_worker",
             {"__identity__": "0x" + identity(worker)})
        config = json.loads((Path(__file__).resolve().parents[1] / "docs/schemas/formality-example.json").read_text())
        rule = config["rules"][0]
        config["rules"] = [rule]
        rule.update(effectiveFrom="2022-01-01", until="2022-03-31", backup="alternate",
                    reminders=[{"daysBefore": 1}], targetDaysBefore=3)
        rule["period"]["anchor"] = rule["effectiveFrom"]
        local = {"sources": {rule["source"]: {"documentId": doc, "versionId": version}},
                 "roles": {"accountant": identity(owner), "controller": identity(reviewer), "alternate": identity(other)},
                 "calendars": {rule["due"]["calendar"]: {"version": "v1", "holidays": []}},
                 "facts": {"registration.cycle": [{"since": "2021-01-01", "value": "monthly"}]}}

        def edit(rev, action, actor=owner, denied=None):
            request_id = "rule-" + str(rev) + "-" + next(iter(action))
            payload = json.dumps(action)
            call("change_formality_rule", org, company, "returns", rev, request_id, payload,
                 actor=actor, denied=denied)
            return {"companyId": company, "pack": "returns", "expectedRevision": rev,
                    "requestId": request_id, "actionJson": payload}

        def draft(rev):
            edit(rev, {"draft": {"configuration": json.dumps(config), "bindings": json.dumps(local),
                                 "reviewer": identity(reviewer)}})
            row, = sql(f"SELECT proposal_hash, proposal_json FROM formal_rule_revision WHERE pack = 'returns' AND revision = {rev+1}")
            return {"hash": row[0]}, json.loads(row[1])["plans"][0]

        blocked, plan = draft(0)
        assert not plan["dates"] and plan["blockers"]
        edit(1, {"approve": blocked}, reviewer, "Conflict")
        local["facts"]["registration.active"] = [{"since": "2021-01-01", "value": True}]
        first, plan = draft(1)
        edit(2, {"approve": first}, owner, "unavailable")
        edit(2, {"approve": first}, reviewer)
        rule["due"]["days"] = 16
        approved, plan = draft(3)
        assert approved != first
        edit(4, {"activate": first}, owner, "unavailable")
        edit(4, {"approve": first}, reviewer, "Conflict")
        edit(4, {"approve": approved}, reviewer)
        replay = edit(5, {"activate": approved})
        edit(5, {"activate": approved})
        assert len(plan["dates"]) == 3
        assert not sql("SELECT * FROM formal_occurrence WHERE revision = 1")
        print("Approved only the exact edited proposal", flush=True)

        # Importing the same rule into another pack cannot transfer
        # approvals or replace an existing schedule.
        imported = {**config, "grants": ["admin"], "approvals": ["prior"], "bindings": {}}
        call("change_formality_rule", org, company, "competing", 0, "competing-draft",
             json.dumps({"draft": {"configuration": json.dumps(imported),
                                   "bindings": json.dumps(local), "reviewer": identity(reviewer)}}))
        (other_hash, raw), = sql("SELECT proposal_hash, proposal_json FROM formal_rule_revision WHERE pack = 'competing'")
        other_proposal = json.loads(raw)
        assert not {"grants", "approvals", "bindings"}.intersection(other_proposal["pack"])
        assert "Rule belongs to another active pack" in other_proposal["plans"][0]["blockers"]
        call("change_formality_rule", org, company, "competing", 1, "competing-approval",
             json.dumps({"approve": {"hash": other_hash}}), actor=reviewer, denied="Conflict")
        for table in ["formal_rule_revision", "formal_job"]:
            sql(f"SELECT * FROM {table}", other, "private")

        def jobs(kind):
            return sql("SELECT id, revision FROM formal_job WHERE status = 'Pending' AND kind = '" + kind + "'")

        def run_job(job):
            jid, rev = job
            # Two pollers read the same revision. Competing claims and lost replies must be harmless.
            def invoke(claim):
                call("run_formality_job", org, jid, rev if claim else rev + 1, claim, actor=worker)
            with ThreadPoolExecutor(2) as pool:
                list(pool.map(invoke, (True, True)))
                list(pool.map(invoke, (False, False)))

        cursor, = jobs("Schedule")
        call("run_formality_job", org, *cursor, True, actor=other, denied="workflow_worker")
        if api_test:
            fixture = {"owner": owner, "worker": worker, "org": org,
                       "port": port, "database": db["database_identity"]}
            subprocess.run([api_test, "live_formality_pollers", "--ignored", "--nocapture"],
                           input=json.dumps(fixture), text=True, check=True)
            assert len(jobs("Start")) == 3
        else:
            run_job(cursor)
        for job in jobs("Schedule"):
            run_job(job)
        starts = jobs("Start")
        assert len(starts) == 3
        for job in starts:
            run_job(job)
        cases = sorted(sql("SELECT occurrence_id, payload_json FROM formal_job WHERE kind = 'Start'"))
        assert len(cases) == 3
        assert [json.loads(row[1])["slot"] for row in cases] == plan["dates"]
        assert len(sql("SELECT id FROM workflow_instance WHERE subject_model = 'formal_occurrence'")) == 3
        reminders = jobs("Reminder")
        assert len(reminders) == 3
        jid, rev = reminders[0]
        call("run_formality_job", org, jid, rev, True, actor=worker)
        print("Simulating a crash after claim. Waiting for the real lease to expire.", flush=True)
        for job in reminders[1:]:
            run_job(job)
        time.sleep(61)
        run_job([jid, rev + 1])
        call("run_formality_job", org, jid, rev + 1, False, actor=worker)
        assert len(sql("SELECT id FROM formal_job WHERE status = 'Delivered'")) == 3
        check_reads(rule_replay=replay)
        assert all(json.loads(raw)["state"] == "Open" for [raw] in sql("SELECT snapshot_json FROM formal_occurrence WHERE revision = 1"))
        print("Three late open duties, three singleton workflows and three delivery receipts", flush=True)

        # A reviewed amendment keeps each identity and supersedes its pending reminders.
        rule["due"]["days"] = 18
        revised, _ = draft(6)
        edit(7, {"approve": revised}, reviewer)
        edit(8, {"activate": revised})
        for job in jobs("Schedule"):
            run_job(job)
        assert sorted(row[0] for row in cases) == sorted(row[0] for row in sql("SELECT occurrence_id FROM formal_job WHERE kind = 'Start'"))
        assert len(jobs("Reminder")) == 3
        occurrence = cases[0][0]
        # Move the first cutoff into the future so verification is early,
        # even though its original deadline was missed.
        extended = time.time_ns() // 1000 + 5 * 86_400_000_000
        extension = {"due_micros": extended, "reason": "Written extension granted",
                     "document_id": doc, "version_id": version}
        change(owner, "no-source", 2, {"action": {"Extend": {**extension, "version_id": version + 1}}}, "unavailable")
        change(owner, "extend", 2, {"action": {"Extend": extension}})
        change(owner, "ack", 3, {"action": "Acknowledge"})
        snooze = extended - 3_600_000_000
        change(owner, "snooze", 4, {"action": {"Snooze": {"until_micros": snooze}}})
        assert sql(f"SELECT next_micros FROM formal_job WHERE occurrence_id = {occurrence} AND status = 'Pending' AND kind = 'Reminder'") == [[snooze]]
        current, = sql(f"SELECT snapshot_json FROM formal_occurrence WHERE id = {occurrence}")
        assert json.loads(current[0])["due_micros"] == extended
        change(reviewer, "request-evidence", 5, {"action": {"RequestEvidence": {"reason": "Need acknowledgement"}}})
        change(owner, "attach-again", 6, attach)
        change(owner, "submit-again", 7, {"action": "RequestReview"})
        change(worker, "worker-self", 8, {"action": "Verify"}, "unavailable")
        change(reviewer, "send-back", 8, {"action": {"Return": {"reason": "Evidence incomplete"}}})
        change(owner, "resubmit-proof", 9, attach)
        change(owner, "resubmit", 10, {"action": "RequestReview"})
        change(reviewer, "approve-proof", 11, {"action": "Verify"})
        assert len(jobs("Reminder")) == 2
        occurrence = cases[1][0]
        change(owner, "transfer", 2, {"action": {"Assign": {"owner": key(other), "reviewer": key(reviewer)}}})
        occurrence = cases[2][0]
        change(owner, "opt-out", 2, {"action": {"ReminderConsent": {"enabled": False}}})
        for job in jobs("Reminder"):
            run_job(job)
        delivered = sql("SELECT id FROM formal_job WHERE status = 'Delivered'")
        assert len(delivered) == 4
        assert len(sql(f"SELECT id FROM formal_job WHERE status = 'Delivered' AND recipient = 0x{identity(other)}")) == 1
        # A protected previous obligation survives suspension. A failed
        # source recheck never releases a reminder, even to a valid member.
        change(owner, "opt-in", 3, {"action": {"ReminderConsent": {"enabled": True}}})
        waiting, = jobs("Reminder")
        edit(9, {"suspend": {"reason": "Review registration"}})
        assert not jobs("Schedule")
        assert len(sql("SELECT id FROM workflow_instance WHERE subject_model = 'formal_occurrence'")) == 3
        print("Verified correction, early completion, reassignment, opt-out and suspension", flush=True)
        call("lock_document", org, doc, none)
        jid, rev = waiting
        for attempt in range(3):
            call("run_formality_job", org, jid, rev, True, actor=worker)
            call("run_formality_job", org, jid, rev + 1, False, actor=worker, denied="unavailable")
            rev += 1
            print(f"Waiting for failed delivery lease {attempt + 1} of 3", flush=True)
            time.sleep(61)
        call("run_formality_job", org, jid, rev, True, actor=worker)
        assert sql(f"SELECT status, attempts FROM formal_job WHERE id = {jid} AND recipient = 0x{identity(other)}") == [["DeadLetter", 3]]
        assert len(sql("SELECT id FROM formal_job WHERE status = 'Delivered'")) == 4
        call("unlock_document", org, doc)
        print("Failed delivery exhausted three leases and escalated to the designated backup", flush=True)
        return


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
    parser.add_argument("--scheduling", action="store_true", help="Run reviewed rule and worker acceptance")
    args = parser.parse_args()
    run(args.port, args.wasm, args.api_test, args.scheduling)
