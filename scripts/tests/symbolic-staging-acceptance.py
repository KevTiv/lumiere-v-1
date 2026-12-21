#!/usr/bin/env python3
"""Self-contained local staging acceptance harness for the Internal Symbolic Expense Pilot.

Exercises the compiled `symbolic_pilot_ops` binary against a live, SigV4-verifying
S3-compatible loopback HTTP server (zero dependencies beyond Python 3 stdlib + cargo):
  1. `preflight`: distinct principals + origin-only URLs pass; duplicate tokens,
     path/userinfo URLs, and disabled pilot switch fail closed with zero secret leakage.
  2. `verify-pair`: valid PDF + `.pdf.private.json` passes; missing or tampered
     sidecar fails closed; restored pair passes.
  3. `reconcile-orphans`: dry-run plans exact candidates without deleting; execute
     removes only stale unreferenced pairs/half-orphans while preserving referenced,
     in-grace, and non-symbolic objects; second run is an idempotent no-op.
  4. `delete-pair`: interrupted deletion (HTTP 500 on first sidecar DELETE) fails
     cleanly and retries idempotently until both siblings are removed.
  5. Optional `chromium-worker` + `pdftotext` private PDF verification (explicitly
     reports SKIPPED when local binaries are unavailable — never fabricates a pass).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from xml.sax.saxutils import escape as xml_escape


ROOT = Path(__file__).resolve().parents[2]
S3_BUCKET = "127"
S3_REGION = "us-east-1"
S3_PREFIX = "reports"
S3_ACCESS_KEY = "staging-acceptance-ak"
S3_SECRET_KEY = "staging-acceptance-sk-synthetic-only"


@dataclass
class StoredObject:
    data: bytes
    content_type: str
    last_modified: str


@dataclass
class S3State:
    objects: dict[str, StoredObject] = field(default_factory=dict)
    default_last_modified: str = "2026-03-01T00:00:00.000Z"
    max_list_page_size: int | None = None
    fail_next_sidecar_deletes: int = 0
    fail_next_pdf_deletes: int = 0
    sigv4_verified: int = 0
    sigv4_rejected: int = 0
    lock: threading.Lock = field(default_factory=threading.Lock)


def aws_uri_encode(text: str, encode_slash: bool) -> str:
    safe = "-_.~" if encode_slash else "-_.~/"
    return urllib.parse.quote(text, safe=safe)


def verify_sigv4(
    method: str,
    raw_path: str,
    headers: dict[str, str],
    body: bytes,
    expected_access_key: str,
    expected_secret_key: str,
    expected_region: str,
) -> tuple[bool, str]:
    auth = headers.get("authorization", "")
    prefix = "AWS4-HMAC-SHA256 "
    if not auth.startswith(prefix):
        return False, "missing AWS4-HMAC-SHA256 authorization header"

    parts: dict[str, str] = {}
    for segment in auth[len(prefix) :].split(","):
        segment = segment.strip()
        if "=" not in segment:
            return False, "malformed authorization segment"
        k, v = segment.split("=", 1)
        parts[k.strip()] = v.strip()

    credential = parts.get("Credential", "")
    signed_headers_str = parts.get("SignedHeaders", "")
    signature = parts.get("Signature", "")
    if not credential or not signed_headers_str or not signature:
        return False, "incomplete authorization fields"

    cred_parts = credential.split("/")
    if len(cred_parts) != 5:
        return False, "invalid credential scope format"
    access_key, date_stamp, region, service, terminator = cred_parts
    if (
        access_key != expected_access_key
        or region != expected_region
        or service != "s3"
        or terminator != "aws4_request"
    ):
        return False, "credential scope mismatch"

    amz_date = headers.get("x-amz-date", "")
    if not amz_date.startswith(date_stamp):
        return False, "x-amz-date mismatch"

    payload_hash = headers.get("x-amz-content-sha256", "")
    if not payload_hash:
        return False, "missing x-amz-content-sha256"
    if payload_hash != "UNSIGNED-PAYLOAD":
        actual_hash = hashlib.sha256(body).hexdigest()
        if not hmac.compare_digest(actual_hash, payload_hash):
            return False, "payload sha256 mismatch"

    parsed = urllib.parse.urlsplit(raw_path)
    decoded_path = urllib.parse.unquote(parsed.path or "/")
    canonical_uri = aws_uri_encode(decoded_path, encode_slash=False)

    query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    encoded_query = sorted(
        (aws_uri_encode(k, encode_slash=True), aws_uri_encode(v, encode_slash=True))
        for k, v in query_pairs
    )
    canonical_query = "&".join(f"{k}={v}" for k, v in encoded_query)

    signed_header_names = [h.strip().lower() for h in signed_headers_str.split(";") if h.strip()]
    canonical_headers = "\n".join(
        f"{name}:{headers.get(name, '').strip()}" for name in signed_header_names
    )
    canonical_request = (
        f"{method}\n{canonical_uri}\n{canonical_query}\n"
        f"{canonical_headers}\n\n{';'.join(signed_header_names)}\n{payload_hash}"
    )

    scope = f"{date_stamp}/{region}/{service}/{terminator}"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )

    k_date = hmac.new(
        f"AWS4{expected_secret_key}".encode("utf-8"),
        date_stamp.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    k_region = hmac.new(k_date, region.encode("utf-8"), hashlib.sha256).digest()
    k_service = hmac.new(k_region, service.encode("utf-8"), hashlib.sha256).digest()
    k_signing = hmac.new(k_service, terminator.encode("utf-8"), hashlib.sha256).digest()
    expected_sig = hmac.new(
        k_signing, string_to_sign.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    if not hmac.compare_digest(expected_sig, signature):
        return False, "signature mismatch"
    return True, ""


def make_s3_handler(state: S3State) -> type[BaseHTTPRequestHandler]:
    class LoopbackS3Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

        def _read_body(self) -> bytes:
            length = int(self.headers.get("Content-Length", "0"))
            return self.rfile.read(length) if length > 0 else b""

        def _send_bytes(
            self,
            status: int,
            body: bytes = b"",
            content_type: str = "application/octet-stream",
            extra_headers: dict[str, str] | None = None,
            head_only: bool = False,
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.close_connection = True
            if not head_only and body:
                self.wfile.write(body)

        def _check_sigv4(self, method: str, body: bytes) -> bool:
            lower_headers = {k.lower(): v for k, v in self.headers.items()}
            ok, reason = verify_sigv4(
                method=method,
                raw_path=self.path,
                headers=lower_headers,
                body=body,
                expected_access_key=S3_ACCESS_KEY,
                expected_secret_key=S3_SECRET_KEY,
                expected_region=S3_REGION,
            )
            with state.lock:
                if ok:
                    state.sigv4_verified += 1
                else:
                    state.sigv4_rejected += 1
            if not ok:
                payload = (
                    f'<?xml version="1.0" encoding="UTF-8"?>'
                    f"<Error><Code>SignatureDoesNotMatch</Code><Message>{xml_escape(reason)}</Message></Error>"
                ).encode("utf-8")
                self._send_bytes(403, payload, "application/xml", head_only=(method == "HEAD"))
                return False
            return True

        def do_GET(self) -> None:  # noqa: N802
            body = self._read_body()
            if not self._check_sigv4("GET", body):
                return
            parsed = urllib.parse.urlsplit(self.path)
            query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
            if parsed.path in ("", "/") and query.get("list-type") == "2":
                self._handle_list_v2(query)
                return
            key = urllib.parse.unquote(parsed.path.lstrip("/"))
            with state.lock:
                stored = state.objects.get(key)
            if stored is None:
                self._send_bytes(404, b"", "application/xml")
                return
            self._send_bytes(
                200,
                stored.data,
                stored.content_type,
                extra_headers={"ETag": '"staging-fixture"'},
            )

        def _handle_list_v2(self, query: dict[str, str]) -> None:
            prefix = query.get("prefix", "")
            start = int(query.get("continuation-token", "0") or "0")
            req_max = int(query.get("max-keys", "1000") or "1000")
            with state.lock:
                matching = sorted(
                    (k, v) for k, v in state.objects.items() if k.startswith(prefix)
                )
                page_size = max(1, state.max_list_page_size or req_max)
            page = matching[start : start + page_size]
            next_idx = start + len(page)
            truncated = next_idx < len(matching)
            chunks = [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
                f"<Name>{xml_escape(S3_BUCKET)}</Name>",
                f"<Prefix>{xml_escape(prefix)}</Prefix>",
                f"<IsTruncated>{'true' if truncated else 'false'}</IsTruncated>",
            ]
            if truncated:
                chunks.append(f"<NextContinuationToken>{next_idx}</NextContinuationToken>")
            for key, stored in page:
                chunks.append(
                    "<Contents>"
                    f"<Key>{xml_escape(key)}</Key>"
                    f"<LastModified>{xml_escape(stored.last_modified)}</LastModified>"
                    '<ETag>"staging-fixture"</ETag>'
                    f"<Size>{len(stored.data)}</Size>"
                    "</Contents>"
                )
            chunks.append("</ListBucketResult>")
            xml_bytes = "".join(chunks).encode("utf-8")
            self._send_bytes(200, xml_bytes, "application/xml")

        def do_HEAD(self) -> None:  # noqa: N802
            body = self._read_body()
            if not self._check_sigv4("HEAD", body):
                return
            parsed = urllib.parse.urlsplit(self.path)
            key = urllib.parse.unquote(parsed.path.lstrip("/"))
            with state.lock:
                stored = state.objects.get(key)
            if stored is None:
                self._send_bytes(404, b"", "application/xml", head_only=True)
                return
            self._send_bytes(
                200,
                stored.data,
                stored.content_type,
                extra_headers={"ETag": '"staging-fixture"'},
                head_only=True,
            )

        def do_PUT(self) -> None:  # noqa: N802
            body = self._read_body()
            if not self._check_sigv4("PUT", body):
                return
            parsed = urllib.parse.urlsplit(self.path)
            key = urllib.parse.unquote(parsed.path.lstrip("/"))
            content_type = self.headers.get("Content-Type", "application/octet-stream")
            with state.lock:
                state.objects[key] = StoredObject(
                    data=body,
                    content_type=content_type,
                    last_modified=state.default_last_modified,
                )
            self._send_bytes(200, b"", "application/xml", extra_headers={"ETag": '"staging-fixture"'})

        def do_DELETE(self) -> None:  # noqa: N802
            body = self._read_body()
            if not self._check_sigv4("DELETE", body):
                return
            parsed = urllib.parse.urlsplit(self.path)
            key = urllib.parse.unquote(parsed.path.lstrip("/"))
            with state.lock:
                if key.endswith(".pdf.private.json") and state.fail_next_sidecar_deletes > 0:
                    state.fail_next_sidecar_deletes -= 1
                    self._send_bytes(500, b"simulated sidecar delete outage", "text/plain")
                    return
                if key.endswith(".pdf") and state.fail_next_pdf_deletes > 0:
                    state.fail_next_pdf_deletes -= 1
                    self._send_bytes(500, b"simulated pdf delete outage", "text/plain")
                    return
                existed = state.objects.pop(key, None) is not None
            self._send_bytes(204 if existed else 404, b"", "application/xml")

    return LoopbackS3Handler


class _FastLoopbackHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def server_bind(self) -> None:
        # Avoid slow reverse-DNS `socket.getfqdn` calls on loopback binds.
        self.socket.bind(self.server_address)
        host, port = self.socket.getsockname()[:2]
        self.server_address = (host, port)
        self.server_name = str(host)
        self.server_port = int(port)


class LoopbackS3Server:
    def __init__(self) -> None:
        self.state = S3State()
        self._server = _FastLoopbackHTTPServer(("127.0.0.1", 0), make_s3_handler(self.state))
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)

    def env(self) -> dict[str, str]:
        return {
            "LUMIERE_REPORT_ARTIFACT_BACKEND": "s3",
            # rust-s3 prepends `{bucket}.` to the endpoint host -> http://127.0.0.1:{port}
            "LUMIERE_REPORT_S3_ENDPOINT": f"http://0.0.1:{self.port}",
            "LUMIERE_REPORT_S3_BUCKET": S3_BUCKET,
            "LUMIERE_REPORT_S3_REGION": S3_REGION,
            "LUMIERE_REPORT_S3_ACCESS_KEY_ID": S3_ACCESS_KEY,
            "LUMIERE_REPORT_S3_SECRET_ACCESS_KEY": S3_SECRET_KEY,
            "LUMIERE_REPORT_S3_PREFIX": S3_PREFIX,
        }

    def put_direct(self, artifact_key: str, data: bytes, last_modified: str) -> None:
        full_key = f"{S3_PREFIX}/{artifact_key}"
        mime = "application/pdf" if artifact_key.endswith(".pdf") else "application/json"
        with self.state.lock:
            self.state.objects[full_key] = StoredObject(
                data=data,
                content_type=mime,
                last_modified=last_modified,
            )

    def remove_direct(self, artifact_key: str) -> None:
        full_key = f"{S3_PREFIX}/{artifact_key}"
        with self.state.lock:
            self.state.objects.pop(full_key, None)

    def has_key(self, artifact_key: str) -> bool:
        full_key = f"{S3_PREFIX}/{artifact_key}"
        with self.state.lock:
            return full_key in self.state.objects

    def clear(self) -> None:
        with self.state.lock:
            self.state.objects.clear()
            self.state.fail_next_sidecar_deletes = 0
            self.state.fail_next_pdf_deletes = 0
            self.state.max_list_page_size = None


def build_monthly_symbolic_fixture(
    organization_id: int,
    company_id: int,
    actor_hex: str,
    pdf_bytes: bytes,
    nonce_seed: str,
) -> tuple[dict[str, object], bytes]:
    """Construct a valid monthly symbolic pair matching Rust's exact digest domains."""
    # Exact struct declaration order of crates/policy-core/src/symbolic.rs::DesignV1
    design_struct_order = {
        "design": "monthly_expense_review_v1",
        "operationId": "expense_posting_review_v1",
        "catalogVersion": 1,
        "renderer": "private_expense_review_v1",
        "blocks": ["posting", "count_and_total", "receipts"],
    }
    design_bytes = json.dumps(design_struct_order, separators=(",", ":")).encode("utf-8")
    design_digest = hashlib.sha256(b"lumiere:expense-design:v1\x00" + design_bytes).hexdigest()

    nonce_hex = hashlib.sha256(nonce_seed.encode("utf-8")).hexdigest()
    private_context = {
        "nonce": nonce_hex,
        "scope": {
            "organizationId": organization_id,
            "companyId": company_id,
            "localDate": "2026-03-01",
            "dateFrom": "2026-03-01",
            "dateToExclusive": "2026-04-01",
            "timezone": "Europe/Paris",
            "windowStartUtc": "2026-02-28T23:00:00Z",
            "windowEndUtc": "2026-03-31T22:00:00Z",
            "cutoffLabel": "2026-03 Europe/Paris",
        },
        "queriedAt": "2026-03-10T12:00:00Z",
        "parentReportId": None,
    }
    private_bytes = json.dumps(private_context, separators=(",", ":")).encode("utf-8")
    private_digest = hashlib.sha256(private_bytes).hexdigest()

    # serde_json::Value uses BTreeMap (alphabetical key order).
    parameters_obj = {
        "symbolic": {
            "design": design_struct_order,
            "designDigest": design_digest,
            "privateDigest": private_digest,
        }
    }
    parameters_json = json.dumps(parameters_obj, separators=(",", ":"), sort_keys=True)

    actor_sql = f"0x{actor_hex.lower()}"
    actor_scope = hashlib.sha256(
        f"expense_posting_review_v1:{organization_id}:{company_id}:{actor_sql}".encode("utf-8")
    ).hexdigest()
    sym_scope = hashlib.sha256(
        b"lumiere:private-expense:v1\x00"
        + actor_scope.encode("utf-8")
        + parameters_json.encode("utf-8")
    ).hexdigest()
    pdf_sha256 = hashlib.sha256(pdf_bytes).hexdigest()
    artifact_key = f"expense-review-{sym_scope}-{pdf_sha256}.pdf"

    row = {
        "companyId": company_id,
        "reportKey": "expense_posting_review_v1",
        "schemaVersion": 1,
        "rendererVersion": "private_expense_review_v1",
        "artifactKey": artifact_key,
        "outputHash": f"sha256:{pdf_sha256}",
        "parametersJson": parameters_json,
    }
    return row, private_bytes


def build_ops_binary() -> Path:
    output = subprocess.check_output(
        [
            "cargo",
            "build",
            "--locked",
            "-p",
            "api-server",
            "--bin",
            "symbolic_pilot_ops",
            "--message-format=json",
        ],
        cwd=ROOT,
        text=True,
    )
    executables = [
        Path(row["executable"])
        for line in output.splitlines()
        if line.strip().startswith("{")
        for row in (json.loads(line),)
        if row.get("executable") and row.get("target", {}).get("name") == "symbolic_pilot_ops"
    ]
    if not executables:
        raise RuntimeError("cargo did not report symbolic_pilot_ops executable")
    return executables[-1]


def run_ops(
    binary: Path,
    args: list[str],
    env: dict[str, str],
) -> tuple[int, str, str]:
    clean_env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": os.environ.get("HOME", ""),
        "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
    }
    clean_env.update(env)
    proc = subprocess.run(
        [str(binary), *args],
        cwd=ROOT,
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return proc.returncode, proc.stdout, proc.stderr


def assert_no_secret_leak(secrets: list[str], stdout: str, stderr: str) -> None:
    combined = f"{stdout}\n{stderr}"
    for secret in secrets:
        if secret in combined:
            raise AssertionError(f"Secret value leaked into CLI output: {secret!r}")


def phase_preflight(ops_bin: Path) -> None:
    base_secrets = {
        "LUMIERE_AI_GATEWAY_INTERNAL_SECRET": "pilot-gw-secret-alpha-01",
        "LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN": "pilot-writer-token-beta-02",
        "AI_SPEND_READ_STDB_TOKEN": "pilot-reader-token-gamma-03",
        "STDB_TOKEN": "pilot-api-stdb-delta-04",
        "LUMIERE_SYMBOLIC_INTAKE_TOKEN": "pilot-intake-token-epsilon-05",
    }
    valid_env = {
        "LUMIERE_SYMBOLIC_EXPENSE_PILOT": "true",
        "LUMIERE_GATEWAY_SYMBOLIC_EXPENSE_PILOT": "true",
        **base_secrets,
        "AI_GATEWAY_URL": "https://ai-gateway.internal:3001",
        "LUMIERE_API_SERVER_URL": "https://api-server.internal:8082",
        "REPORT_RENDERER_URL": "http://127.0.0.1:8090",
        "LUMIERE_API_PLACEMENT_GENERATION": "3",
        "LUMIERE_GATEWAY_PLACEMENT_GENERATION": "3",
        "LUMIERE_API_CONTRACT_VERSION": "v0.3.197",
        "LUMIERE_GATEWAY_CONTRACT_VERSION": "v0.3.197",
    }

    code, out, err = run_ops(ops_bin, ["preflight"], valid_env)
    assert code == 0, f"valid preflight failed ({code}): {out} {err}"
    report = json.loads(out)
    assert report["ok"] is True, f"expected ok=true, got {report}"
    assert_no_secret_leak(list(base_secrets.values()), out, err)

    # Duplicate principal checks
    collision_token = "COLLIDING-SECRET-DO-NOT-LEAK-9876"
    for left, right in [
        ("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN", "LUMIERE_AI_GATEWAY_INTERNAL_SECRET"),
        ("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN", "STDB_TOKEN"),
        ("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN", "AI_SPEND_READ_STDB_TOKEN"),
        ("LUMIERE_SYMBOLIC_INTAKE_TOKEN", "LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN"),
    ]:
        bad_env = dict(valid_env)
        bad_env[left] = collision_token
        bad_env[right] = collision_token
        code, out, err = run_ops(ops_bin, ["preflight"], bad_env)
        assert code == 1, f"collision ({left}, {right}) should fail with exit 1, got {code}"
        report = json.loads(out)
        assert report["ok"] is False
        assert any(i["code"] == "duplicate_credential" for i in report["issues"]), report
        assert_no_secret_leak([collision_token, *base_secrets.values()], out, err)

    # Path-bearing URL check
    path_env = dict(valid_env, AI_GATEWAY_URL="https://ai-gateway.internal:3001/v1")
    code, out, err = run_ops(ops_bin, ["preflight"], path_env)
    assert code == 1
    report = json.loads(out)
    assert any(i["code"] == "url_contains_path" for i in report["issues"]), report
    assert_no_secret_leak(list(base_secrets.values()), out, err)

    # Userinfo-bearing URL check (must not leak embedded credentials)
    userinfo_env = dict(
        valid_env,
        LUMIERE_API_SERVER_URL="https://hiddenuser:hiddenpass@api-server.internal:8082",
    )
    code, out, err = run_ops(ops_bin, ["preflight"], userinfo_env)
    assert code == 1
    report = json.loads(out)
    assert any(i["code"] == "url_contains_userinfo" for i in report["issues"]), report
    assert_no_secret_leak(["hiddenuser", "hiddenpass", *base_secrets.values()], out, err)

    # Disabled default check
    disabled_env = dict(valid_env)
    disabled_env.pop("LUMIERE_SYMBOLIC_EXPENSE_PILOT")
    code, out, err = run_ops(ops_bin, ["preflight"], disabled_env)
    assert code == 1
    report = json.loads(out)
    assert any(i["code"] == "pilot_disabled" for i in report["issues"]), report
    print("[PASS] phase 1: preflight validation & zero-leakage assertions")


def phase_verify_pair(ops_bin: Path, s3: LoopbackS3Server, tmp: Path) -> None:
    s3.clear()
    actor = "a" * 64
    pdf = b"%PDF-1.4\n% synthetic staging acceptance fixture\n%%EOF\n"
    row, sidecar_bytes = build_monthly_symbolic_fixture(7, 42, actor, pdf, "verify-valid")
    artifact_key = str(row["artifactKey"])
    sidecar_key = f"{artifact_key}.private.json"
    row_path = tmp / "verify-row.json"
    row_path.write_text(json.dumps(row), encoding="utf-8")

    ts = "2026-03-10T12:00:00.000Z"
    s3.put_direct(artifact_key, pdf, ts)
    s3.put_direct(sidecar_key, sidecar_bytes, ts)

    args = [
        "verify-pair",
        "--row-json",
        str(row_path),
        "--organization-id",
        "7",
        "--actor",
        actor,
    ]
    code, out, err = run_ops(ops_bin, args, s3.env())
    assert code == 0, f"verify-pair valid failed ({code}): {out} {err}"
    result = json.loads(out)
    assert result["ok"] is True
    assert result["artifactKey"] == artifact_key
    assert result["pdfBytes"] == len(pdf)
    assert result["isWorkProgram"] is False
    # Never leak private context or PDF bytes into stdout/stderr.
    assert "Europe/Paris" not in out and "Europe/Paris" not in err
    assert "%PDF-1.4" not in out and "%PDF-1.4" not in err

    # Remove sidecar -> must fail closed.
    s3.remove_direct(sidecar_key)
    code, out, err = run_ops(ops_bin, args, s3.env())
    assert code == 1, f"verify-pair without sidecar should fail, got {code}: {out}"
    assert json.loads(out)["ok"] is False

    # Substitute tampered sidecar -> must fail closed.
    _, tampered_sidecar = build_monthly_symbolic_fixture(7, 42, actor, pdf, "verify-tampered")
    s3.put_direct(sidecar_key, tampered_sidecar, ts)
    code, out, err = run_ops(ops_bin, args, s3.env())
    assert code == 1, f"verify-pair with tampered sidecar should fail, got {code}: {out}"
    assert json.loads(out)["ok"] is False

    # Restore exact pair -> succeeds again.
    s3.put_direct(sidecar_key, sidecar_bytes, ts)
    code, out, err = run_ops(ops_bin, args, s3.env())
    assert code == 0, f"verify-pair after restore failed ({code}): {out} {err}"
    assert json.loads(out)["ok"] is True
    print("[PASS] phase 2: verify-pair fail-closed & recovery against live SigV4 S3")


def phase_reconcile_orphans(ops_bin: Path, s3: LoopbackS3Server, tmp: Path) -> None:
    s3.clear()
    # Force multi-page ListObjectsV2 pagination.
    s3.state.max_list_page_size = 2
    actor = "a" * 64
    now_dt = datetime.now(timezone.utc)
    now_unix = int(now_dt.timestamp())
    stale_ts = datetime.fromtimestamp(now_unix - 7200, tz=timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%S.000Z"
    )
    fresh_ts = datetime.fromtimestamp(now_unix - 60, tz=timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%S.000Z"
    )

    # (a) Referenced valid complete pair (stale, preserved).
    ref_row, ref_ctx = build_monthly_symbolic_fixture(7, 42, actor, b"%PDF-1.4 ref-valid", "a")
    ref_key = str(ref_row["artifactKey"])
    s3.put_direct(ref_key, b"%PDF-1.4 ref-valid", stale_ts)
    s3.put_direct(f"{ref_key}.private.json", ref_ctx, stale_ts)

    # (b) Referenced half-corrupted pair (PDF only, flagged and preserved).
    corrupt_row, _ = build_monthly_symbolic_fixture(7, 42, actor, b"%PDF-1.4 ref-corrupt", "b")
    corrupt_key = str(corrupt_row["artifactKey"])
    s3.put_direct(corrupt_key, b"%PDF-1.4 ref-corrupt", stale_ts)

    # (c) Fresh unreferenced pair inside grace window (preserved).
    fresh_row, fresh_ctx = build_monthly_symbolic_fixture(7, 42, actor, b"%PDF-1.4 fresh", "c")
    fresh_key = str(fresh_row["artifactKey"])
    s3.put_direct(fresh_key, b"%PDF-1.4 fresh", fresh_ts)
    s3.put_direct(f"{fresh_key}.private.json", fresh_ctx, fresh_ts)

    # (d) Stale unreferenced complete pair (deleted on execute).
    stale_row, stale_ctx = build_monthly_symbolic_fixture(7, 42, actor, b"%PDF-1.4 stale-pair", "d")
    stale_key = str(stale_row["artifactKey"])
    s3.put_direct(stale_key, b"%PDF-1.4 stale-pair", stale_ts)
    s3.put_direct(f"{stale_key}.private.json", stale_ctx, stale_ts)

    # (e) Stale unreferenced half-orphans (PDF-only and sidecar-only, deleted on execute).
    half_pdf_row, _ = build_monthly_symbolic_fixture(7, 42, actor, b"%PDF-1.4 half-pdf", "e1")
    half_pdf_key = str(half_pdf_row["artifactKey"])
    s3.put_direct(half_pdf_key, b"%PDF-1.4 half-pdf", stale_ts)

    half_sidecar_row, half_sidecar_ctx = build_monthly_symbolic_fixture(
        7, 42, actor, b"%PDF-1.4 half-sidecar", "e2"
    )
    half_sidecar_key = f"{half_sidecar_row['artifactKey']}.private.json"
    s3.put_direct(half_sidecar_key, half_sidecar_ctx, stale_ts)

    # Standard non-symbolic object (ignored).
    s3.put_direct("0123456789abcdef.pdf", b"%PDF-1.4 standard", stale_ts)

    refs_file = tmp / "referenced-keys.json"
    refs_file.write_text(json.dumps([ref_key, corrupt_key]), encoding="utf-8")

    # Dry-run: identifies exact candidates and deletes nothing.
    code, out, err = run_ops(
        ops_bin,
        [
            "reconcile-orphans",
            "--referenced-keys-file",
            str(refs_file),
            "--grace-seconds",
            "600",
            "--dry-run",
            "--now-unix",
            str(now_unix),
        ],
        s3.env(),
    )
    assert code == 0, f"reconcile dry-run failed ({code}): {out} {err}"
    dry = json.loads(out)
    assert dry["ok"] is True
    assert dry["mode"] == "dry_run"
    assert dry["deletedObjects"] == []
    assert dry["unreferencedPairs"] == [stale_key], dry
    assert sorted(dry["unreferencedHalfOrphans"]) == sorted([half_pdf_key, half_sidecar_key]), dry
    assert dry["corruptedReferencedPairs"] == [corrupt_key], dry
    assert dry["skippedWithinGrace"] == [fresh_key], dry
    assert s3.has_key(stale_key) and s3.has_key(f"{stale_key}.private.json")
    assert s3.has_key(half_pdf_key) and s3.has_key(half_sidecar_key)

    # Execute: deletes only stale unreferenced pairs and half-orphans.
    code, out, err = run_ops(
        ops_bin,
        [
            "reconcile-orphans",
            "--referenced-keys-file",
            str(refs_file),
            "--grace-seconds",
            "600",
            "--execute",
            "--now-unix",
            str(now_unix),
        ],
        s3.env(),
    )
    assert code == 0, f"reconcile execute failed ({code}): {out} {err}"
    executed = json.loads(out)
    assert executed["ok"] is True
    assert executed["mode"] == "execute"
    assert len(executed["deletedObjects"]) == 4, executed
    assert not s3.has_key(stale_key)
    assert not s3.has_key(f"{stale_key}.private.json")
    assert not s3.has_key(half_pdf_key)
    assert not s3.has_key(half_sidecar_key)

    # Referenced, in-grace, and non-symbolic objects remain intact.
    assert s3.has_key(ref_key) and s3.has_key(f"{ref_key}.private.json")
    assert s3.has_key(corrupt_key)
    assert s3.has_key(fresh_key) and s3.has_key(f"{fresh_key}.private.json")
    assert s3.has_key("0123456789abcdef.pdf")

    # Second execute is an idempotent no-op.
    code, out, err = run_ops(
        ops_bin,
        [
            "reconcile-orphans",
            "--referenced-keys-file",
            str(refs_file),
            "--grace-seconds",
            "600",
            "--execute",
            "--now-unix",
            str(now_unix),
        ],
        s3.env(),
    )
    assert code == 0, f"reconcile second execute failed ({code}): {out} {err}"
    second = json.loads(out)
    assert second["deletedObjects"] == []
    assert second["unreferencedPairs"] == []
    assert second["unreferencedHalfOrphans"] == []
    assert second["corruptedReferencedPairs"] == [corrupt_key]
    assert second["skippedWithinGrace"] == [fresh_key]
    print("[PASS] phase 3: reconcile-orphans dry-run, execute & idempotent re-run")


def phase_delete_pair(ops_bin: Path, s3: LoopbackS3Server) -> None:
    s3.clear()
    actor = "a" * 64
    pdf = b"%PDF-1.4 delete-pair-fixture"
    row, ctx = build_monthly_symbolic_fixture(7, 42, actor, pdf, "delete-pair")
    key = str(row["artifactKey"])
    sidecar = f"{key}.private.json"
    ts = "2026-03-10T12:00:00.000Z"
    s3.put_direct(key, pdf, ts)
    s3.put_direct(sidecar, ctx, ts)

    # Simulate interrupted deletion: first sidecar DELETE returns HTTP 500.
    s3.state.fail_next_sidecar_deletes = 1
    code, out, err = run_ops(ops_bin, ["delete-pair", "--artifact-key", key], s3.env())
    assert code == 1, f"expected interrupted delete-pair to fail, got {code}: {out}"
    assert json.loads(out)["ok"] is False
    assert s3.has_key(key) and s3.has_key(sidecar)

    # Retry succeeds and removes both siblings.
    code, out, err = run_ops(ops_bin, ["delete-pair", "--artifact-key", key], s3.env())
    assert code == 0, f"delete-pair retry failed ({code}): {out} {err}"
    outcome = json.loads(out)
    assert outcome["ok"] is True
    assert outcome["pdfDeleted"] is True
    assert outcome["sidecarDeleted"] is True
    assert not s3.has_key(key) and not s3.has_key(sidecar)

    # Repeating delete-pair is idempotent.
    code, out, err = run_ops(ops_bin, ["delete-pair", "--artifact-key", key], s3.env())
    assert code == 0, f"delete-pair idempotent re-run failed ({code}): {out} {err}"
    repeat = json.loads(out)
    assert repeat["ok"] is True
    assert repeat["pdfDeleted"] is False
    assert repeat["sidecarDeleted"] is False
    print("[PASS] phase 4: delete-pair interrupted retry & idempotency")


def find_chromium_executable() -> str | None:
    for env_name in ("PUPPETEER_EXECUTABLE_PATH", "CHROME_EXECUTABLE_PATH", "WEBMCP_CHROMIUM"):
        val = os.environ.get(env_name)
        if val and Path(val).is_file():
            return val
    for candidate in (
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        shutil.which("google-chrome"),
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ):
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def phase_chromium_and_pdftotext() -> dict[str, str]:
    status: dict[str, str] = {}
    pdftotext_bin = shutil.which("pdftotext")
    node_bin = shutil.which("node")
    chromium_exe = find_chromium_executable()
    worker_dir = ROOT / "chromium-worker"
    worker_ready = (
        node_bin is not None
        and chromium_exe is not None
        and (worker_dir / "src" / "server.ts").is_file()
        and (worker_dir / "node_modules").is_dir()
    )

    if not worker_ready:
        reason_parts = []
        if node_bin is None:
            reason_parts.append("node not installed")
        if chromium_exe is None:
            reason_parts.append("chromium executable not found")
        if not (worker_dir / "node_modules").is_dir():
            reason_parts.append("chromium-worker dependencies not installed")
        reason = ", ".join(reason_parts) or "chromium-worker unavailable"
        print(f"[SKIPPED] phase 5a: chromium-worker ({reason})")
        status["chromium_worker"] = f"SKIPPED: {reason}"
        if pdftotext_bin is None:
            print("[SKIPPED] phase 5b: pdftotext not installed")
            status["pdftotext_test"] = "SKIPPED: pdftotext not installed"
        else:
            print(f"[SKIPPED] phase 5b: confirmed_layout_private_chromium_pdf_preserves_evidence ({reason})")
            status["pdftotext_test"] = f"SKIPPED: {reason}"
        return status

    port = pick_free_port()
    worker_env = dict(os.environ)
    worker_env["PORT"] = str(port)
    worker_env["PUPPETEER_EXECUTABLE_PATH"] = chromium_exe
    proc = subprocess.Popen(
        [node_bin, "src/server.ts"],
        cwd=worker_dir,
        env=worker_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        ready_url = f"http://127.0.0.1:{port}/health/ready"
        deadline = time.monotonic() + 25.0
        ready = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            try:
                with urllib.request.urlopen(ready_url, timeout=2) as resp:
                    if resp.status == 200:
                        ready = True
                        break
            except (urllib.error.URLError, TimeoutError, OSError):
                time.sleep(0.25)
        if not ready:
            raise RuntimeError("chromium-worker failed to become ready on /health/ready")

        render_req = urllib.request.Request(
            f"http://127.0.0.1:{port}/v1/render/private-pdf",
            data=json.dumps(
                {
                    "html": "<!doctype html><html><body><h1>Private Expense Review</h1><p>Staging acceptance proof</p></body></html>",
                    "filename": "staging-acceptance.pdf",
                }
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(render_req, timeout=20) as resp:
            cache_control = resp.headers.get("Cache-Control", "")
            pdf_bytes = resp.read()
            assert resp.status == 200, f"unexpected render status {resp.status}"
            assert cache_control == "no-store", f"expected Cache-Control: no-store, got {cache_control!r}"
            assert pdf_bytes.startswith(b"%PDF-1.4"), (
                f"expected %PDF-1.4 header, got {pdf_bytes[:16]!r}"
            )
        print("[PASS] phase 5a: chromium-worker /v1/render/private-pdf (%PDF-1.4 + Cache-Control: no-store)")
        status["chromium_worker"] = "PASS"

        if pdftotext_bin is None:
            print("[SKIPPED] phase 5b: pdftotext not installed")
            status["pdftotext_test"] = "SKIPPED: pdftotext not installed"
        else:
            test_env = dict(os.environ)
            test_env["LUMIERE_TEST_PRIVATE_RENDERER_PORT"] = str(port)
            subprocess.run(
                [
                    "cargo",
                    "test",
                    "--locked",
                    "-p",
                    "api-server",
                    "--lib",
                    "confirmed_layout_private_chromium_pdf_preserves_evidence",
                    "--",
                    "--ignored",
                ],
                cwd=ROOT,
                env=test_env,
                check=True,
            )
            print("[PASS] phase 5b: confirmed_layout_private_chromium_pdf_preserves_evidence")
            status["pdftotext_test"] = "PASS"
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
    return status


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--ops-bin",
        type=Path,
        help="Path to a prebuilt symbolic_pilot_ops binary (builds via cargo if omitted).",
    )
    args = parser.parse_args()

    ops_bin = args.ops_bin or build_ops_binary()
    if not ops_bin.is_file():
        raise SystemExit(f"symbolic_pilot_ops binary not found: {ops_bin}")

    s3 = LoopbackS3Server()
    s3.start()
    try:
        with tempfile.TemporaryDirectory(prefix="symbolic-staging-acceptance-") as tmp_dir:
            tmp = Path(tmp_dir)
            phase_preflight(ops_bin)
            phase_verify_pair(ops_bin, s3, tmp)
            phase_reconcile_orphans(ops_bin, s3, tmp)
            phase_delete_pair(ops_bin, s3)
            render_status = phase_chromium_and_pdftotext()
    finally:
        s3.stop()

    assert s3.state.sigv4_verified > 0, "expected SigV4-authenticated S3 requests"
    assert s3.state.sigv4_rejected == 0, f"unexpected SigV4 rejections: {s3.state.sigv4_rejected}"

    summary = {
        "ok": True,
        "sigv4VerifiedRequests": s3.state.sigv4_verified,
        "phases": {
            "preflight": "PASS",
            "verifyPair": "PASS",
            "reconcileOrphans": "PASS",
            "deletePair": "PASS",
            **render_status,
        },
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
