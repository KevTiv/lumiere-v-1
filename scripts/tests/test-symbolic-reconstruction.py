#!/usr/bin/env python3
r"""Exercise the generated STDB apply path on an empty loopback fixture.

Use a disposable local module named lumiere-c7-symbolic-target. Build the
module with LUMIERE_RECONSTRUCTION_BOOTSTRAP_IDENTITY from a fresh local
/v1/identity response. Supply that same response via --identity-file.
Only synthetic data is used. This does not certify production recovery.

Run from the checkout with a fresh in-memory standalone listening on
127.0.0.1:33627 and CONTRACTS_STAGING_DIR set to a matching codegen run.
Use a private throwaway directory for the bootstrap credentials and WASM.

    fixture="$(mktemp -d)"
    curl --noproxy '*' -fsS -X POST http://127.0.0.1:33627/v1/identity > "$fixture/service.json"
    actor="$(python3 -c 'import json, sys; print(json.load(sys.stdin)["identity"])' < "$fixture/service.json")"
    LUMIERE_RECONSTRUCTION_BOOTSTRAP_IDENTITY="$actor" \
      cargo build --locked --manifest-path spacetimedb/Cargo.toml --profile ci-contracts \
      --target-dir "$fixture/target" --target wasm32-unknown-unknown
    spacetimedb-cli --config-path "$fixture/cli.toml" publish lumiere-c7-symbolic-target \
      --bin-path "$fixture/target/wasm32-unknown-unknown/ci-contracts/lumiere_v1.wasm" \
      --server http://127.0.0.1:33627 --yes=skip-login,remote --no-config
    python3 scripts/tests/test-symbolic-reconstruction.py --port 33627 --disposable \
      --manifest "$CONTRACTS_STAGING_DIR/manifests/reconstruction-manifest.json" \
      --identity-file "$fixture/service.json"

Stop the standalone and discard the directory after testing. Never release
the module with a test bootstrap identity.
"""
import argparse
import hashlib
import http.client
import json
from pathlib import Path
import re

MODULE = "lumiere-c7-symbolic-target"
ORG = 8001
COMPANY = 9001
ACTOR = {"__identity__": "0x" + "11" * 32}
NOW = {"__timestamp_micros_since_unix_epoch__": 1762000000000001}
NONE = {"none": []}
SCOPE = dict(id=1, organization_id=ORG, company_id=COMPANY)
OWNED = dict(**SCOPE, owner_identity=ACTOR)
PRIVATE = {
    "ai_symbolic_endpoint": dict(
        **SCOPE, scope_key="endpoint", endpoint_id="local", issuer="https://issuer.invalid",
        audience="urn:local", client_id="local", placement_generation=1, valid_until_unix=1,
        zero_retention=True, enabled=False, revision=3, updated_at=NOW),
    "ai_symbolic_grant": dict(
        **OWNED, scope_key="grant", grant_digest="1"*64, endpoint_row_id=1,
        endpoint_revision=2, revision=3, expires_at_unix=1, revoked=True, updated_at=NOW),
    "ai_symbolic_proposal": dict(
        **OWNED, request_key="proposal", request_digest="2"*64, grant_id=1, grant_revision=2,
        grant_digest="3"*64, client_id="local", design_json="{}", status="accepted",
        program_version_id={"some": 1}, created_at=NOW, updated_at=NOW),
    "ai_symbolic_run": dict(
        **OWNED, request_key="reserve", run_id=1, program_version_id=1, proposal_id={"some": 1},
        parent_run_id=NONE, manifest_sha_256="4"*64, design_sha_256="5"*64, request_sha_256="6"*64,
        month="2026-01", timezone="UTC", nonce="nonce", observation="observation",
        placement_generation=1, authorization_revision=1, privacy_revision=1, expires_at_unix=1,
        state="cancelled", pending=False, observation_sha_256=NONE, report_id=NONE,
        artifact_sha_256=NONE, created_at=NOW, updated_at=NOW),
}
ROWS = {
    **PRIVATE,
    "organization_commit_cursor": dict(organization_id=ORG, next_sequence=2),
    "ai_work_program": dict(
        **OWNED, scope_key="work", program_key="private-review", current_revision=1,
        created_at=NOW, updated_at=NOW),
    "ai_work_program_version": dict(
        **OWNED, request_key="save", request_hash="7"*64, program_id=1, revision=1,
        manifest_json="{}", manifest_hash="4"*64, graph_hash="8"*64, application_contract="test",
        reviewed_skill_key="report_analysis", created_at=NOW),
    "ai_agent_run": dict(
        **SCOPE, skill_id=1, skill_config_id=NONE, agent_id=1, team_member_id=NONE,
        run_key="run", status="cancelled", inputs_json="{}", summary=NONE, artifacts_json=NONE,
        citations_json=NONE, action_draft_ids=[], step_count=0, tokens_used=0, error_message=NONE,
        triggered_by_hex="11"*32, started_at=NOW, completed_at={"some": NOW},
        create_date=NOW, write_date=NOW, metadata=NONE),
}


def exercise(call, manifest, actor):
    order = manifest["restore_order"]
    if len(set(order)) != len(order) or not ROWS.keys() <= set(order):
        raise ValueError("Missing or repeated restore tables")
    for child, parent in (("ai_symbolic_grant", "ai_symbolic_endpoint"),
                          ("ai_symbolic_proposal", "ai_symbolic_grant"),
                          ("ai_symbolic_run", "ai_agent_run")):
        if order.index(parent) >= order.index(child):
            raise ValueError(f"{child} precedes its parent")
    call("register_cold_tier_service_identity",
         [ORG, "symbolic-test", "organization_reconstructor", {"__identity__": "0x" + actor}])
    digest = hashlib.sha256(json.dumps(ROWS, sort_keys=True).encode()).hexdigest()
    for attempt in ("first", "repeat"):
        fence = [ORG, "symbolic-" + attempt, 1, 1, digest]
        call("begin_organization_reconstruction", fence)
        action = "apply_organization_reconstruction_batch"
        call(action, [*fence[:2], "unlisted_fixture", 1, 0, True, []],
             "table is not in the generated reconstruction allowlist")
        call(action, [*fence[:2], order[0], 2, 0, True, []],
             "table restore order does not match generated metadata")
        for ordinal, table in enumerate(order, 1):
            batch = [*fence[:2], table, ordinal, 0, True]
            rows = [json.dumps(ROWS[table])] if table in ROWS else []
            if table in PRIVATE:
                foreign = dict(ROWS[table], organization_id=ORG + 1)
                call(action, batch + [[json.dumps(foreign)]],
                     "reconstruction row belongs to a different organization")
                if attempt == "repeat":
                    changed = dict(ROWS[table], company_id=COMPANY + 1)
                    call(action, batch + [[json.dumps(changed)]],
                         "reconstruction primary-key conflict with different row data")
            call(action, batch + [rows])
            if table in PRIVATE:
                if table == "ai_symbolic_grant" and attempt == "first":
                    call("fail_organization_reconstruction", [*fence[:2], "synthetic failure"])
                    call(action, [*fence[:2], order[ordinal], ordinal + 1, 0, True, []],
                         "reconstruction batch requires an active fence")
                    call("begin_organization_reconstruction", fence)
                call(action, batch + [rows])
                call(action, batch + [[]], "reconstruction batch receipt conflicts with retry")
        call("complete_organization_reconstruction", fence)
    print(f"Restored {len(ROWS)} fixtures through {len(order)} generated tables, resumed and repeated")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--identity-file", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--disposable", action="store_true", required=True)
    args = parser.parse_args()
    identity = json.loads(args.identity_file.read_text())
    if not re.fullmatch("[0-9a-f]{64}", identity["identity"]):
        raise ValueError("Invalid local service identity")
    conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=30)

    def call(name, params, denied=None):
        conn.request("POST", f"/v1/database/{MODULE}/call/{name}", json.dumps(params),
                     {"Authorization": f"Bearer {identity['token']}", "Content-Type": "application/json"})
        response = conn.getresponse()
        body = response.read().decode()
        operation = f"{name}({params[2]})" if name == "apply_organization_reconstruction_batch" else name
        if denied:
            # A Wasm trap can also return HTTP 530. Require the exact policy error.
            if response.status != 530 or body.strip() != denied:
                raise RuntimeError(f"{operation} expected {denied!r}: HTTP {response.status}: {body[:240]}")
        elif response.status != 200:
            raise RuntimeError(f"{operation}: HTTP {response.status}: {body[:240]}")

    try:
        # Confirm actual module visibility and column names before writing a
        # fixture. In particular, SpacetimeDB normalizes sha256 to sha_256.
        conn.request("GET", f"/v1/database/{MODULE}/schema?version=9")
        schema = json.loads(conn.getresponse().read())
        tables = {table["name"]: table for table in schema["tables"]}
        for name, row in ROWS.items():
            table = tables[name]
            if name in PRIVATE and table["table_access"] != {"Private": []}:
                raise ValueError(f"{name} must remain private")
            product = schema["typespace"]["types"][table["product_type_ref"]]["Product"]
            if {column["name"]["some"] for column in product["elements"]} != row.keys():
                raise ValueError(f"{name} fixture fields differ from the module")
        exercise(call, json.loads(args.manifest.read_text()), identity["identity"])
    finally:
        conn.close()


if __name__ == "__main__":
    main()
