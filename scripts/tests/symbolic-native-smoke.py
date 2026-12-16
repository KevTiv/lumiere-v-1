#!/usr/bin/env python3
r"""Exercise the native symbolic lifecycle on a fresh in-memory loopback server.

Requires Python 3.11+, openssl, matching SpacetimeDB binaries (tested on 2.8.2)
and a local WASM built with LUMIERE_ENABLE_DEV_REDUCERS=1 for ensure_dev_admin.
Run from the checkout, supplying the full path of each local executable and module.

    python3 scripts/tests/symbolic-native-smoke.py --cli /path/spacetimedb-cli \
        --standalone /path/spacetimedb-standalone --wasm /path/lumiere_v1.wasm

All identities, keys and CLI configuration are disposable. The checkpoint and
report metadata are synthetic. This test exercises actual reducers, private SQL
visibility and procedure transport without an AI provider, ERP data or PDF store.
"""
import argparse
from contextlib import contextmanager
import hashlib
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time
import tomllib
import uuid

HOST = "127.0.0.1"
NONE = {"none": []}
OPERATION = "expense_posting_review_v1"
RENDERER = "private_expense_review_v1"
CHECKPOINT = (Path(__file__).resolve().parents[2]
              / "spacetimedb/src/ai/symbolic_runs/gateway-checkpoint-v2.json")
# SpacetimeDB also rejects malformed arguments. A decoding error or a module
# panic would invalidate the permission test, even if the request failed.
DENIALS = (
    "active platform superuser is required",
    "Permission denied: write on organization",
    "caller is not the active ai_spend_writer identity for this organization",
    "capability execution already claimed",
    "symbolic proposal denied",
    "symbolic proposal idempotency conflict",
    "symbolic proposal draft keys are reserved for proposal approval",
    "symbolic run unavailable",
    "use the private report run owner",
)


def some(value):
    return {"some": value}


def compact(value, *, sort=False):
    return json.dumps(value, separators=(",", ":"), sort_keys=sort)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def json_digest(value):
    return digest(compact(value, sort=True))


def identity_arg(identity):
    return {"__identity__": "0x" + identity}


def passed(message):
    print("PASS", message, flush=True)


class Module:
    def __init__(self, port):
        self.port = port
        self.name = "symbolic-test-" + uuid.uuid4().hex[:12]
        self.path = "/v1/database/" + self.name

    def request(self, path, token=None, data=None, *, deny=False, sql=False):
        headers = {"Content-Type": "text/plain" if sql else "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        body = compact(data) if data is not None and not sql else data
        # HTTPConnection doesn't consult proxies or follow redirects.
        connection = http.client.HTTPConnection(HOST, self.port, timeout=45)
        try:
            connection.request("POST", path, body=body, headers=headers)
            response = connection.getresponse()
            raw = response.read().decode()
        finally:
            connection.close()
        if deny:
            if sql:
                rejected = response.status in (400, 403) and "no such table" in raw.lower()
            else:
                rejected = response.status == 530 and raw.startswith(DENIALS)
            assert rejected, (path, response.status, "expected policy or state denial")
            return raw
        if response.status != 200:
            raise RuntimeError(f"{path} HTTP {response.status}: {raw[:240]}")
        return json.loads(raw) if raw else None

    def identity(self):
        value = self.request("/v1/identity")
        identity = value["identity"].removeprefix("0x").lower()
        assert len(identity) == 64
        return identity, value["token"]

    def sql(self, query, token=None, *, deny=False):
        results = self.request(self.path + "/sql", token or self.owner, query, deny=deny, sql=True)
        if deny:
            return
        return [
            dict(zip((col["name"]["some"] for col in result["schema"]["elements"]), row, strict=True))
            for result in results for row in result["rows"]
        ]

    def call(self, token, name, args, *, deny=False):
        return self.request(self.path + "/call/" + name, token, args, deny=deny)

    def read(self, token, name, args):
        value = self.call(token, name, args)
        assert isinstance(value, str), f"{name} must return a JSON string"
        return json.loads(value)


@contextmanager
def local_module(cli, standalone, wasm, root):
    env = {"HOME": str(root), "PATH": os.defpath, "NO_PROXY": HOST,
           "XDG_CONFIG_HOME": str(root), "XDG_DATA_HOME": str(root)}
    options = dict(cwd=root, env=env, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    private_raw, private, public = root / "private-raw.pem", root / "private.pem", root / "public.pem"
    subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout",
                    "-out", private_raw], check=True, **options)
    # Normalize to unencrypted PKCS#8 named-curve PEM so both Linux OpenSSL and
    # macOS LibreSSL produce the exact ES256 key format SpacetimeDB expects.
    subprocess.run(["openssl", "pkcs8", "-topk8", "-nocrypt", "-in", private_raw,
                    "-out", private], check=True, **options)
    private_raw.unlink()
    subprocess.run(["openssl", "pkey", "-in", private, "-pubout", "-out", public],
                   check=True, **options)
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]
    module = Module(port)
    address = f"{HOST}:{port}"
    server = subprocess.Popen([
        standalone, "start", "--non-interactive", "--in-memory", "--listen-addr", address,
        "--data-dir", root / "server", "--page_pool_max_size", "268435456",
        "--jwt-pub-key-path", public, "--jwt-priv-key-path", private,
    ], **options)
    try:
        for _ in range(150):
            if server.poll() is not None:
                raise RuntimeError("standalone failed to start")
            try:
                module.identity()
                break
            except ConnectionRefusedError:
                time.sleep(0.1)
        else:
            raise TimeoutError("standalone did not start")
        private.unlink()
        config = root / "local.toml"
        print("Publishing synthetic module to disposable local server…", flush=True)
        subprocess.run([
            cli, "--config-path", config, "publish", module.name, "--bin-path", wasm,
            "--server", "http://" + address, "--no-config", "--delete-data=never",
            "--yes=remote,migrate,break-clients,skip-login",
        ], check=True, timeout=600, **options)
        module.owner = tomllib.loads(config.read_text())["spacetimedb_token"]
        config.unlink()
        yield module
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


class Scenario:
    def __init__(self, module):
        self.db = module
        _, self.admin = module.identity()
        self.actor_id, self.actor = module.identity()
        self.peer_id, self.peer = module.identity()
        tenant_admin_id, self.tenant_admin = module.identity()
        _, self.outsider = module.identity()
        intake_id, self.intake = module.identity()
        writer_id, self.writer = module.identity()
        assert module.read(self.peer, "list_ai_symbolic_proposals", [1, 1]) is None
        assert module.read(self.peer, "list_ai_symbolic_consent", [1, 1]) is None

        module.call(self.admin, "ensure_dev_admin", [])
        self.org = module.sql("SELECT id FROM organization")[0]["id"]
        self.company = module.sql("SELECT id FROM company")[0]["id"]
        self.role = self.members("author", [self.actor_id, self.peer_id], [
            "ai_work_program:write", "ai_agent_run:create", "report:read", "report:export",
            "hr_expense:read", "expense_sheet:read", "account_move:read",
        ])
        self.members("tenant_admin", [tenant_admin_id], ["organization:write"])
        self.members("writer", [writer_id], [
            "ai_agent_run:write", "ai_intelligence_event:create", "ai_capability_execution:write",
            "ai_run_review:create",
        ])
        policy = dict(revision=1, policy=dict(
            preset="lessRestrictive", providerMode="tenantApproved", externalSearch=False,
            fields={}, allowMarginComparison=False, operationGrants={OPERATION: True},
            roles={}, users={},
        ))
        self.reduce(self.admin, "upsert_organization_settings", dict(
            module_config=NONE, feature_flags=["ai_harness_privacy_v1:" + compact(policy)],
            integration_keys=NONE, metadata=NONE,
        ))
        for service, identity in [("symbolic_proposal_intake", intake_id), ("ai_spend_writer", writer_id)]:
            module.call(self.admin, "register_cold_tier_service_identity",
                        [self.org, service, service, identity_arg(identity)])
        assert self.inbox() == [] and self.inbox(self.peer) == [] and self.inbox(self.intake) is None
        for table in ("ai_symbolic_grant", "ai_symbolic_endpoint", "ai_symbolic_proposal", "ai_symbolic_run"):
            module.sql("SELECT * FROM " + table, self.actor, deny=True)
        passed("Private SQL denied and scoped REST procedures return JSON strings")

    def members(self, name, identities, permissions):
        self.reduce(self.admin, "create_role", dict(
            name=name, description=NONE, parent_id=NONE, permissions=permissions,
            is_active=True, metadata=NONE,
        ))
        role = self.db.sql(f"SELECT id FROM role WHERE name = '{name}'")[0]["id"]
        for identity in identities:
            self.db.call(self.admin, "add_user_to_organization", [identity_arg(identity), self.org, dict(
                role_id=role, company_id=some(self.company), job_title=NONE, department_id=NONE,
                employee_id=NONE, is_active=True, is_default=True, metadata=NONE,
            )])
        return role

    def reduce(self, who, name, params, *, deny=False):
        return self.db.call(who, name, [self.org, params], deny=deny)

    def inbox(self, who=None):
        return self.db.read(who or self.actor, "list_ai_symbolic_proposals", [self.org, self.company])

    def consent_view(self, who=None, company=None):
        return self.db.read(
            who or self.actor,
            "list_ai_symbolic_consent",
            [self.org, self.company if company is None else company],
        )

    def intake_grant(self, who=None, *, company=None, endpoint_id="test-v1", actor_hex=None):
        return self.db.read(
            who or self.intake,
            "resolve_ai_symbolic_intake_grant",
            [
                self.org,
                self.company if company is None else company,
                endpoint_id,
                self.actor_id if actor_hex is None else actor_hex,
            ],
        )

    def counts(self):
        tables = ("ai_symbolic_proposal", "audit_log", "organization_commit",
                  "ai_work_program_version", "ai_agent_run", "generated_owner_report")
        return tuple(len(self.db.sql("SELECT id FROM " + table)) for table in tables)

    def authorize(self):
        now = int(time.time())
        endpoint = dict(
            company_id=self.company, endpoint_id="test-v1", expected_revision=0,
            issuer="https://id.test", audience="https://mcp.test/mcp", client_id="client",
            placement_generation=1, valid_until_unix=now + 7200, zero_retention=True,
        )
        self.reduce(self.actor, "configure_ai_symbolic_endpoint", endpoint, deny=True)
        self.reduce(self.admin, "configure_ai_symbolic_endpoint", endpoint)
        consent = dict(company_id=self.company, endpoint_id="test-v1", expected_revision=1, enabled=True)
        grant = dict(company_id=self.company, endpoint_id="test-v1", endpoint_revision=2,
                     expected_revision=0, expires_at_unix=now + 3600, revoke=False)
        self.reduce(self.actor, "set_ai_symbolic_grant", dict(grant, endpoint_revision=1), deny=True)
        self.reduce(self.actor, "set_ai_symbolic_endpoint_enabled", consent, deny=True)
        self.reduce(self.admin, "set_ai_symbolic_endpoint_enabled", consent)
        self.reduce(self.actor, "set_ai_symbolic_grant", dict(grant, endpoint_revision=1), deny=True)
        self.reduce(self.actor, "set_ai_symbolic_grant", grant)
        self.reduce(self.actor, "set_ai_symbolic_grant", grant, deny=True)

        # Derive the consent fingerprint independently using the live role and revision.
        self.db.call(self.actor, "refresh_policy_snapshot", [self.org])
        snapshot = self.db.sql("SELECT version_hash FROM policy_snapshot WHERE user_identity = 0x"
                               + self.actor_id)[0]
        scope = [
            [self.org, self.company, self.actor_id, [self.role]],
            [endpoint["issuer"], endpoint["audience"], self.actor_id, "client", "test-v1"],
            [1, int(snapshot["version_hash"], 16), 1, 1], grant["expires_at_unix"],
        ]
        fingerprint = digest("lumiere:proposal-grant:v1\0" + compact(scope))
        assert self.db.sql("SELECT grant_digest FROM ai_symbolic_grant")[0]["grant_digest"] == fingerprint

        # Verify list_ai_symbolic_consent live authorities, isolation, and zero secret exposure.
        actor_consent = self.consent_view(self.actor)
        assert actor_consent is not None
        assert actor_consent["organizationId"] == str(self.org)
        assert actor_consent["companyId"] == self.company
        assert actor_consent["actorIdentity"] == self.actor_id
        assert actor_consent["canConfigureEndpoints"] is False
        assert actor_consent["canManageTenantActivation"] is False
        assert actor_consent["canManagePersonalGrant"] is True
        assert "grantDigest" not in compact(actor_consent) and fingerprint not in compact(actor_consent)
        ep_view, = actor_consent["endpoints"]
        assert ep_view["endpointId"] == "test-v1" and ep_view["zeroRetention"] is True
        assert ep_view["enabled"] is True and ep_view["revision"] == 2
        assert ep_view["permittedActions"] == ["propose_unbound_expense_layout"]
        assert ep_view["deniedActions"] == [
            "read_erp_values", "execute_report", "receive_report_bytes", "receive_internal_ids",
        ]
        assert ep_view["grant"]["revoked"] is False and ep_view["grant"]["active"] is True
        assert ep_view["grant"]["endpointRevision"] == 2 and ep_view["grant"]["revision"] == 1

        peer_consent = self.consent_view(self.peer)
        assert peer_consent["endpoints"][0]["grant"] is None
        admin_consent = self.consent_view(self.admin)
        assert admin_consent["canConfigureEndpoints"] is True
        assert admin_consent["canManageTenantActivation"] is True
        assert admin_consent["endpoints"][0]["grant"] is None
        tenant_consent = self.consent_view(self.tenant_admin)
        assert tenant_consent["canConfigureEndpoints"] is False
        assert tenant_consent["canManageTenantActivation"] is True
        assert tenant_consent["canManagePersonalGrant"] is False
        assert tenant_consent["endpoints"][0]["grant"] is None
        for denied_caller in (self.intake, self.writer, self.outsider):
            assert self.consent_view(denied_caller) is None
        assert self.consent_view(self.actor, company=self.company + 1) is None

        # Verify resolve_ai_symbolic_intake_grant restricts to intake service only.
        for unauthorized in (self.admin, self.tenant_admin, self.actor, self.peer, self.writer, self.outsider):
            assert self.intake_grant(unauthorized) is None
        assert self.intake_grant(company=self.company + 1) is None
        assert self.intake_grant(endpoint_id="unknown") is None
        assert self.intake_grant(actor_hex=self.actor_id.upper()) is None
        assert self.intake_grant(actor_hex="0" * 64) is None
        assert self.intake_grant(actor_hex=self.peer_id) is None
        resolved = self.intake_grant()
        assert resolved is not None
        assert resolved["grantDigest"] == fingerprint
        assert resolved["tenantEnabled"] is True
        assert resolved["policyRevision"] == 1
        assert resolved["authorizationRevision"] == int(snapshot["version_hash"], 16)
        assert resolved["activeRoleIds"] == [self.role]
        assert resolved["activeCompanyIds"] == [self.company]
        assert resolved["interactiveMember"] is True
        assert resolved["grant"]["operation"] == OPERATION
        assert resolved["grant"]["profile"] == "monthly_expense_review_v1"
        assert resolved["grant"]["revoked"] is False
        assert resolved["grant"]["scope"]["actorIdentity"] == self.actor_id
        assert resolved["grant"]["scope"]["subject"] == self.actor_id
        assert resolved["grant"]["scope"]["endpointId"] == "test-v1"
        assert resolved["endpoint"]["endpointId"] == "test-v1"
        assert resolved["endpoint"]["zeroRetention"] is True

        passed("Platform verification, tenant consent, revision-bound member grant, and live read procedures")
        return grant, fingerprint

    def approve(self):
        grant, fingerprint = self.authorize()
        design = dict(design="monthly_expense_review_v1", operationId=OPERATION, catalogVersion=1,
                      renderer=RENDERER, blocks=["posting", "count_and_total", "receipts"])
        payload = dict(company_id=self.company, grant_digest=fingerprint,
                       request_id=str(uuid.uuid4()), design_json=compact(design))

        def submit(who=self.intake, *, deny=False, **changes):
            return self.reduce(who, "submit_ai_symbolic_proposal", dict(payload, **changes), deny=deny)

        def decide(item, accept, who=self.actor, *, deny=False):
            params = dict(company_id=self.company, proposal_id=int(item["proposalId"]), accept=accept)
            self.reduce(who, "decide_ai_symbolic_proposal", params, deny=deny)

        for who in (self.admin, self.actor, self.writer):
            submit(who, deny=True)
        submit(grant_digest="0" * 64, deny=True)
        submit(company_id=self.company + 1, deny=True)
        submit(design_json=compact(dict(design, internal="leak")), deny=True)
        assert not self.inbox()
        submit()
        first, = self.inbox()
        assert self.inbox(self.peer) == [] and self.inbox(self.admin) == []
        assert first["status"] == "pending" and first["design"] == design
        assert first["manifestJson"] is None and first["programVersionId"] is None
        before = self.counts()
        submit()
        different = dict(design, blocks=design["blocks"][::-1])
        conflict = submit(design_json=compact(different), deny=True)
        assert "symbolic proposal idempotency conflict" in conflict and self.counts() == before
        passed("Service-only submission with replay-safe audit and canonical conflict handling")

        decide(first, True, self.peer, deny=True)
        decide(first, True, self.intake, deny=True)
        decide(first, True)
        accepted, = self.inbox()
        assert accepted["status"] == "accepted"
        assert json.loads(accepted["manifestJson"])["design"] == design
        after = self.counts()
        assert tuple(y - x for x, y in zip(before, after)) == (0, 2, 1, 1, 0, 0)
        decide(first, True)
        decide(first, False, deny=True)
        assert self.counts() == after
        tamper = json.loads(accepted["manifestJson"])
        tamper["version"] = "2"
        self.reduce(self.actor, "save_ai_work_program_draft", dict(
            company_id=self.company,
            expected_revision=some(1),
            idempotency_key="tamper-proposal-head",
            manifest_json=compact(tamper),
        ), deny=True)
        passed("Owner approval writes one revision and two audits in one commit without running")

        submit(request_id=str(uuid.uuid4()))
        second = self.inbox()[0]
        decide(second, False)
        decide(second, False)
        decide(second, True, deny=True)
        assert self.inbox() == [accepted]
        submit(request_id=str(uuid.uuid4()))
        third = self.inbox()[0]
        self.reduce(self.actor, "set_ai_symbolic_grant", dict(grant, expected_revision=1, revoke=True))
        revoked_consent = self.consent_view(self.actor)
        assert revoked_consent["endpoints"][0]["grant"]["revoked"] is True
        assert revoked_consent["endpoints"][0]["grant"]["active"] is False
        assert self.intake_grant() is None
        submit(deny=True)
        decide(third, True, deny=True)
        decide(third, False)
        assert self.inbox() == [accepted]
        passed("Decline is final and disconnect blocks intake, intake resolution and pending approval")
        return accepted

    def run(self, who=None):
        return self.db.read(who or self.actor, "get_ai_symbolic_run", [self.org, self.company, self.request_id])

    def confirm(self, accepted):
        agent = dict(
            name="Synthetic", model="none", provider="synthetic", temperature=0.0, max_tokens=1,
            rate_limit_per_minute=1, cost_per_1_k_tokens=0.0, context_window=1, top_p=0.0,
            frequency_penalty=0.0, presence_penalty=0.0, is_active=True, is_default=True,
            allowed_models=[], allowed_actions=[], description=NONE, api_key_reference=NONE,
            system_prompt=NONE, monthly_budget=NONE, metadata=NONE,
        )
        self.db.call(self.admin, "create_ai_agent", [self.org, some(self.company), agent])
        binding, confirm = self.reserve(accepted)
        self.reduce(self.peer, "confirm_ai_symbolic_run", confirm, deny=True)
        self.reduce(self.actor, "confirm_ai_symbolic_run", dict(confirm, nonce=str(uuid.uuid4())), deny=True)
        self.reduce(self.actor, "confirm_ai_symbolic_run", confirm)
        assert self.run()["confirmed"] and self.run()["state"] == "confirmed"
        passed("Linked reservation and separate owner confirmation with exact nonce and request")
        return binding, confirm

    def reserve(self, accepted, parent_run=NONE):
        self.request_id = str(uuid.uuid4())
        reserve = dict(
            company_id=self.company, program_version_id=int(accepted["programVersionId"]),
            proposal_id=some(int(accepted["proposalId"])), request_id=self.request_id,
            month="2026-03", timezone="UTC", parent_run_id=parent_run, placement_generation=1,
            observation=str(uuid.uuid4()), nonce=str(uuid.uuid4()),
        )
        self.reduce(self.actor, "reserve_ai_symbolic_run", dict(reserve, proposal_id=NONE), deny=True)
        self.reduce(self.peer, "reserve_ai_symbolic_run", reserve, deny=True)
        self.reduce(self.actor, "reserve_ai_symbolic_run", reserve)
        self.reduce(self.actor, "reserve_ai_symbolic_run", reserve)
        receipt = self.run()
        assert receipt["state"] == "reserved" and self.run(self.peer) is None
        binding = receipt["binding"]
        confirm = dict(company_id=self.company, run_id=binding["runId"], nonce=reserve["nonce"],
                       request_sha_256=binding["requestSha256"])
        return binding, confirm

    def observe(self, binding, confirm):
        # Mirror the synthetic gateway fixture with this reservation's unique pins.
        fields = (
            "organizationId", "companyId", "actorIdentity", "runId", "manifestSha256",
            "requestSha256", "observation", "placementGeneration", "authorizationRevision",
            "privacyRevision", "expiresAtUnix",
        )
        bounded = {"binding": json_digest(["lumiere.symbolic-expense.binding.v1",
                                           *(binding[key] for key in fields)])}
        run_id = binding["runId"]
        capability = "symbolic_expense_read"
        recovery = "gp03:capability:" + json_digest([run_id, capability, bounded])
        checkpoint = json.loads(CHECKPOINT.read_text())
        manifest = checkpoint["continuation_manifest"]
        manifest["bounded_state_hash"] = json_digest(bounded)
        checkpoint["continuation_manifest_hash"] = json_digest(manifest)

        def record(value, *, deny=False):
            raw = compact(value)
            params = dict(program_ref=value["program_ref"], graph_hash=value["graph_hash"],
                          checkpoint_json=raw, checkpoint_hash=digest(raw), status="running")
            self.db.call(self.writer, "record_ai_program_checkpoint",
                         [self.org, self.company, run_id, params], deny=deny)

        ledger = dict(company_id=self.company, run_id=run_id, recovery_key=recovery, capability=capability)
        claim = dict(confirm, observation=binding["observation"], placement_generation=1)
        self.reduce(self.writer, "claim_ai_symbolic_run", claim, deny=True)
        self.reduce(self.writer, "claim_ai_capability_execution", ledger, deny=True)
        record(dict(checkpoint, trace=["unexpected"]), deny=True)
        record(checkpoint)
        self.reduce(self.writer, "claim_ai_capability_execution", dict(ledger, recovery_key="wrong"), deny=True)
        self.reduce(self.writer, "claim_ai_capability_execution", ledger)
        self.reduce(self.writer, "claim_ai_capability_execution", ledger, deny=True)
        self.reduce(self.intake, "claim_ai_symbolic_run", claim, deny=True)
        self.reduce(self.writer, "claim_ai_symbolic_run", claim)
        self.reduce(self.writer, "claim_ai_symbolic_run", claim, deny=True)
        assert self.run()["state"] == "claimed"
        observation_hash = digest("synthetic observation")
        pin = dict(company_id=self.company, run_id=run_id, observation=binding["observation"],
                   observation_sha_256=observation_hash, placement_generation=1)
        self.reduce(self.writer, "pin_ai_symbolic_observation", dict(pin, observation=str(uuid.uuid4())), deny=True)
        self.reduce(self.writer, "pin_ai_symbolic_observation", pin)
        self.reduce(self.writer, "pin_ai_symbolic_observation", pin)
        self.reduce(self.writer, "pin_ai_symbolic_observation", dict(pin, observation_sha_256="0" * 64), deny=True)
        assert self.run()["state"] == "observed" and self.run()["observationSha256"] == observation_hash
        passed("Exact checkpoint and exclusive capability claim required before pinning one observation")
        return recovery, observation_hash

    def register(self, binding, observation_hash):
        org, company, actor = self.org, self.company, self.actor_id
        run_id = binding["runId"]
        # The database checks provenance and linkage. The Reports owner separately
        # renders and validates PDF bytes, outside this native transport test.
        parameters = compact({"symbolic": {"kind": "work_program_v2", "privateDigest": digest("fixture")}})
        actor_scope = digest(f"{OPERATION}:{org}:{company}:0x{actor}")
        scope = digest("lumiere:private-expense:v1\0" + actor_scope + parameters)
        suffix = digest("lumiere:private-expense-run:v1\0"
                        + f"{org}:{company}:{actor}:{run_id}:{binding['observation']}")
        fixture = "synthetic report"
        artifact = digest(fixture)
        params = dict(
            report_key=OPERATION, schema_version=1, parameters_json=parameters,
            source_watermark_json='{"sourceRows":[]}', output_hash="sha256:" + artifact,
            renderer_version=RENDERER, artifact_key=f"expense-review-{scope}-{artifact}.pdf",
            artifact_size=len(fixture), correlation_id=f"owner-report:{OPERATION}:{scope}:{suffix}",
            metadata=NONE,
        )
        self.db.call(self.actor, "record_generated_owner_report", [org, company, params])
        report, = self.db.sql("SELECT id FROM generated_owner_report")
        register = dict(company_id=company, run_id=run_id, report_id=report["id"],
                        observation_sha_256=observation_hash, artifact_sha_256=artifact, placement_generation=1)
        self.reduce(self.actor, "register_ai_symbolic_report", register, deny=True)
        self.reduce(self.writer, "register_ai_symbolic_report", dict(register, artifact_sha_256="0" * 64), deny=True)
        self.reduce(self.writer, "register_ai_symbolic_report", register)
        before = self.counts()
        self.reduce(self.writer, "register_ai_symbolic_report", register)
        assert before == self.counts()
        receipt = self.run()
        assert receipt["state"] == "completed" and receipt["artifactSha256"] == artifact
        args = [org, company, report["id"]]
        assert self.db.read(self.actor, "get_ai_symbolic_report_run", args) == receipt
        assert self.db.read(self.peer, "get_ai_symbolic_report_run", args) is None
        passed("Only matching owner-report provenance creates an idempotent, private receipt")
        # Even a writer with the generic review permission cannot attach public
        # rationale or provider metadata to the protected run.
        review = dict(run_id=run_id, program_ref="skill:symbolic_expense_review@1",
                      disposition="healthy", rationale=some("synthetic review"),
                      provider="synthetic", model="none")
        denial = self.db.call(self.writer, "record_ai_run_review", [org, company, review], deny=True)
        assert denial.startswith("use the private report run owner")
        assert self.db.sql(f"SELECT id FROM ai_run_review WHERE run_id = {run_id}") == []
        passed("Generic run review cannot write free-text metadata to a private trace")
        return args

    def acknowledge(self, recovery, *, premature=False):
        ack = '{"summary":"","data":null,"citations":[],"row_count":null}'
        params = dict(recovery_key=recovery, status="succeeded", output_json=some(ack),
                      output_hash=some(digest(ack)), failure_reason=NONE)
        if not premature:
            extra = dict(params, output_json=some("{}"), output_hash=some(digest("{}")))
            self.reduce(self.writer, "record_ai_capability_execution_result", extra, deny=True)
        self.reduce(self.writer, "record_ai_capability_execution_result", params, deny=premature)

    def exercise(self):
        accepted = self.approve()
        binding, confirm = self.confirm(accepted)
        recovery, observation = self.observe(binding, confirm)
        self.acknowledge(recovery, premature=True)
        report_args = self.register(binding, observation)
        self.acknowledge(recovery)
        passed("The execution ledger accepts only the fixed acknowledgment after completion")

        renewal, pending = self.reserve(accepted, some(binding["runId"]))
        assert binding["runId"] != renewal["runId"] and binding["observation"] != renewal["observation"]
        assert self.run()["parentRunId"] == binding["runId"]
        self.reduce(self.admin, "grant_permission", dict(
            subject={"user": identity_arg(self.actor_id)}, resource="ai_skill.symbolic_expense_review",
            action={"all": []}, effect={"deny": []},
        ))
        self.reduce(self.actor, "confirm_ai_symbolic_run", pending, deny=True)
        assert self.run() is None and self.inbox() is None
        assert self.db.read(self.actor, "get_ai_symbolic_report_run", report_args) is None
        passed("Skill revocation blocks refresh confirmation and withholds the inbox and receipt")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ("cli", "standalone", "wasm"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    if not __debug__:
        parser.error("Tests require assertions. Run Python without -O.")
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="symbolic-native-") as root:
        with local_module(args.cli.resolve(strict=True), args.standalone.resolve(strict=True),
                          args.wasm.resolve(strict=True), Path(root)) as module:
            Scenario(module).exercise()


if __name__ == "__main__":
    main()
