#!/usr/bin/env python3
"""Check a pinned recovery point. Use --execute only in a disposable, offline Linux container."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode


STDB_RESTORE = Path(__file__).resolve().with_name("railway-stdb-restore.py")
STDB_PORT, API_PORT = 3000, 8082
LOOPBACK = "127.0.0.1"
DIGEST = r"[0-9a-f]{64}"
PROBES = ("published", "withdrawn", "purged")
PURGES = {"purge_expired_documents", "purge_reviewed_expired_documents", "run_document_retention_purge"}


class DrillError(Exception):
    """Only fixed, non-sensitive failure descriptions may appear in the report."""


def require(condition, message):
    if not condition:
        raise DrillError(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_pinned(path, pin):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == pin, "metadata pin mismatch")
    return json.loads(raw)


def checked_id(value):
    require(type(value) is int and 0 < value < 2**64, "invalid identifier or sequence")
    return value


def validate(plan):
    require(plan["format"] == "lumiere-document-drill-v1", "unknown recovery plan")
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}", plan["recoveryId"]), "invalid recovery ID")
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", plan["module"]), "invalid database name")
    for key in ("organizationId", "companyId", "sequence"):
        checked_id(plan[key])
    for key in ("snapshotSha256", "postgresSha256", "stdbManifestSha256", "commitChecksum"):
        require(re.fullmatch(DIGEST, plan[key]), "invalid digest")
    for label in PROBES:
        sample = plan[label]
        checked_id(sample["documentId"])
        checked_id(sample["versionId"])
        require(re.fullmatch(DIGEST, sample["sha256"]), "invalid sample checksum")
        require(re.fullmatch(r"[a-zA-Z0-9_-]{1,32}/[a-f0-9]{32}", sample["object"]), "invalid sample key")
    for field in ("versionId", "object"):
        require(len({plan[label][field] for label in PROBES}) == 3, "repeated probe")
    require(plan["published"]["documentId"] == plan["withdrawn"]["documentId"]
            != plan["purged"]["documentId"], "expected two revisions and a separate purged file")


def command(args, env, cwd=None):
    return subprocess.run(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, timeout=3600).stdout


def documents(root, plan, env, target=None):
    args = ["check-backup"] if target is None else ["restore-backup", target]
    report = json.loads(command([
        "document-blob-migrate", *args, plan["recoveryId"], plan["snapshotSha256"],
        "--local-backup", root / "documents"
    ], env))
    verification = report["verification"]
    require(report["recoveryId"] == plan["recoveryId"]
            and report["snapshotSha256"] == plan["snapshotSha256"]
            and verification["completeLocalInventory"] is True, "incomplete document recovery")
    return {key: verification[key] for key in (
        "manifestSha256", "verifiedObjects", "verifiedReferences", "verifiedBytes"
    )}


def preflight(root, plan, env):
    validate(plan)
    physical = read_pinned(root / "manifest.json", plan["stdbManifestSha256"])
    require(physical["format"] == "lumiere-spacetimedb-physical-v1"
            and physical["backup_id"] == plan["recoveryId"]
            and physical["object_key"] == f"physical/{plan['recoveryId']}/data.tar.gz.age"
            and re.fullmatch(r"[^@\s]+@sha256:" + DIGEST, physical["image"])
            and re.fullmatch(r"[0-9a-f]{40}", physical["module_revision"]), "wrong physical backup")
    archive = root / "data.tar.gz.age"
    require(archive.stat().st_size == physical["size_bytes"] > 0
            and digest(archive) == physical["sha256"], "SpacetimeDB archive mismatch")
    dump = root / "postgres.dump"
    with dump.open("rb") as stream:
        require(stream.read(5) == b"PGDMP", "expected a custom PostgreSQL dump")
    require(digest(dump) == plan["postgresSha256"], "PostgreSQL backup mismatch")
    inventory = documents(root, plan, env)
    manifest = root / "documents" / plan["recoveryId"] / "manifest.json"
    captured = read_pinned(manifest, plan["snapshotSha256"])
    refs = captured["inventory"]["references"]
    purge = f"org-{plan['organizationId']}/{plan['purged']['object']}"
    require(not any(obj["key"] in (purge + ".bin", purge + ".meta.json")
                    for obj in captured["inventory"]["objects"]), "purged object in backup")
    for name in ("published", "withdrawn"):
        sample = plan[name]
        key = f"org-{plan['organizationId']}/{sample['object']}.bin"
        require(any(ref["key"] == key and ref["sha256"] == sample["sha256"]
                    and ref["kind"] == "document_version"
                    and ref["recordId"] == str(sample["versionId"]) for ref in refs),
                "revision is missing from the document reference inventory")
    return {
        "recoveryId": plan["recoveryId"], "organizationId": plan["organizationId"],
        "companyId": plan["companyId"], "sequence": plan["sequence"],
        "commitChecksum": plan["commitChecksum"], "postgresSha256": plan["postgresSha256"],
        "image": physical["image"], "moduleRevision": physical["module_revision"],
        "stdbCapturedAt": datetime.fromisoformat(physical["captured_at"]).isoformat(),
        "documentsCapturedAt": datetime.fromisoformat(captured["capturedAt"]).isoformat(),
        "snapshotSha256": plan["snapshotSha256"],
        "documents": inventory,
    }


@contextmanager
def process(args, env, work, ready):
    # No inherited session, database, provider or shell configuration. Child output
    # can include file names and private SQL, so never copy it to operator evidence.
    with subprocess.Popen(args, cwd=work, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        try:
            deadline = time.monotonic() + 120
            while child.poll() is None and time.monotonic() < deadline:
                try:
                    if ready():
                        break
                except (ConnectionError, TimeoutError, HTTPException):
                    pass
                time.sleep(0.5)
            else:
                raise DrillError("isolated service did not become ready")
            yield child
            require(child.poll() is None, "service exited during rehearsal")
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


@contextmanager
def restored_postgres(root, work, env):
    db = work / "pg"
    local = dict(env, PGHOST=str(work), PGUSER="recovery", PGDATABASE="postgres")
    command(["initdb", "--no-locale", "-E", "UTF8", "--auth-local=trust", "--auth-host=reject",
             "-U", "recovery", "-D", db], local, work)

    def ready():
        return subprocess.run(["pg_isready", "-q"], env=local, timeout=10).returncode == 0

    # PostgreSQL listens only on a fresh, private Unix socket. It cannot reach
    # another database through an inherited service, URL or PGHOST.
    with process(["postgres", "-D", db, "-h", "", "-k", work], local, work, ready):
        command(["pg_restore", "--single-transaction", "--no-privileges", "--no-owner",
                 "--no-tablespaces", "--no-subscriptions", "-d", "postgres", root / "postgres.dump"], local, work)

        def query(sql):
            return command(["psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", sql], local, work).decode().splitlines()

        yield query


def check_postgres(plan, query):
    org, company = plan["organizationId"], plan["companyId"]
    watermarks = query(
        "SELECT w.applied_sequence, w.commit_checksum FROM organization_projection_watermark w "
        "JOIN organization_commit c ON c.organization_id=w.organization_id AND c.id=w.commit_id "
        "AND c.sequence=w.applied_sequence AND c.checksum=w.commit_checksum "
        "JOIN organization_commit_cursor cur ON cur.organization_id=w.organization_id "
        f"WHERE w.organization_id={org} AND cur.next_sequence=w.applied_sequence+1"
    )
    require(watermarks == [f"{plan['sequence']}|{plan['commitChecksum']}"],
            "PostgreSQL projection watermark mismatch")
    for label, withdrawn in (("published", "f"), ("withdrawn", "t")):
        sample = plan[label]
        rows = query("SELECT checksum, withdrawn_at IS NOT NULL FROM lumiere_platform.document_publication "
                     f"WHERE organization_id={org} AND company_id={company} AND decision='published' "
                     f"AND document_id={sample['documentId']} AND version_id={sample['versionId']}")
        require(rows == [sample["sha256"] + "|" + withdrawn], "publication state mismatch")


def http(port, path, token=None, sql=None):
    # HTTPConnection never follows a redirect or consults proxy environment variables.
    client = HTTPConnection(LOOPBACK, port, timeout=120 if sql else 20)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    if sql is not None:
        headers["Content-Type"] = "text/plain"
    try:
        client.request("POST" if sql is not None else "GET", path, sql, headers)
        response = client.getresponse()
        data = response.read(50 * 1024 * 1024 + 1)
        require(len(data) <= 50 * 1024 * 1024, "oversized probe response")
        return response.status, data
    finally:
        client.close()


def check_stdb(plan, query):
    org, company = plan["organizationId"], plan["companyId"]
    rows = query(f"SELECT next_sequence FROM organization_commit_cursor WHERE organization_id={org}")
    require(rows == [[plan["sequence"] + 1]], "SpacetimeDB projection cursor mismatch")
    require(query(f"SELECT checksum FROM organization_commit WHERE organization_id={org} "
                  f"AND sequence={plan['sequence']}") == [[plan["commitChecksum"]]],
            "SpacetimeDB commit mismatch")
    for name in ("published", "withdrawn"):
        sample = plan[name]
        rows = query(f"SELECT url FROM document_version WHERE organization_id={org} "
                     f"AND document_id={sample['documentId']} AND id={sample['versionId']}")
        require(rows == [[f"/api/documents/blobs/object/{org}/{sample['object']}"]],
                "SpacetimeDB revision does not reference the expected object")
    purged = plan["purged"]
    doc, version = purged["documentId"], purged["versionId"]
    require(query(f"SELECT id FROM document WHERE organization_id={org} AND id={doc}") == []
            and query(f"SELECT id FROM document_version WHERE organization_id={org} AND document_id={doc}") == [],
            "purged rows reappeared")
    rows = query(f"SELECT operation, changes_json FROM business_change WHERE organization_id={org} "
                 f"AND company_id={company} AND resource='document_version' AND record_id={version}")
    intents = [json.loads(field["before"]) for op, changes in rows if op in PURGES
               for field in json.loads(changes) if field["field"] == "purge_intent"]
    require(len(intents) == 1, "missing or ambiguous purge evidence")
    expected = {
        "organizationId": org, "companyId": company, "documentId": doc, "versionId": version,
        "url": f"/api/documents/blobs/object/{org}/{purged['object']}", "sha256": purged["sha256"],
    }
    intent = intents[0]
    require(all(intent[key] == value for key, value in expected.items())
            and intent["legalHold"] is False
            and 0 < intent["purgeAfterMicros"] <= intent["purgedAtMicros"], "wrong purge evidence")


def check_access(plan, author, reader):
    require(author and reader and author != reader, "distinct recovery sessions are required")
    org = plan["organizationId"]

    def probe(name, token, public, allowed):
        sample = plan[name]
        if public:
            path = "/v1/documents/publications/download?" + urlencode({
                "organizationId": org, "companyId": plan["companyId"],
                "documentId": sample["documentId"], "versionId": sample["versionId"],
            })
        else:
            path = f"/v1/documents/blobs/object/{org}/{sample['object']}?sha256={sample['sha256']}"
        status, content = http(API_PORT, path, token)
        if allowed:
            require(status == 200 and hashlib.sha256(content).hexdigest() == sample["sha256"],
                    "authorized read or file integrity check failed")
        else:
            # 401, redirects, network faults and server errors never count as a policy denial.
            require(status in (403, 404) and hashlib.sha256(content).hexdigest() != sample["sha256"],
                    "expected an explicit denial")

    probe("published", reader, public=True, allowed=True)
    for name in ("published", "withdrawn"):
        probe(name, author, public=False, allowed=True)
        probe(name, reader, public=False, allowed=False)
    probe("withdrawn", reader, public=True, allowed=False)
    probe("purged", author, public=False, allowed=False)
    probe("purged", reader, public=True, allowed=False)


def rehearse(root, keys, work, env, plan, report):
    env = dict(env, HOME=str(work), TMPDIR=str(work))
    blobs, data = work / "blobs", work / "stdb"
    report["stage"] = "document restore"
    require(documents(root, plan, env, blobs) == report["documents"], "document inventory changed")
    purged = blobs / f"org-{plan['organizationId']}" / plan["purged"]["object"]
    for suffix in (".bin", ".meta.json"):
        require(not purged.with_suffix(suffix).exists(), "purged object reappeared")

    report["stage"] = "physical restore"
    command([sys.executable, STDB_RESTORE, root / "manifest.json", root / "data.tar.gz.age",
             keys / "age.key", data],
            dict(env, STDB_RECOVERY_ISOLATED="1", STDB_RECOVERY_IMAGE=report["image"]), work)
    report["stage"] = "PostgreSQL restore"
    with restored_postgres(root, work, env) as pg:
        check_postgres(plan, pg)
        report["stage"] = "SpacetimeDB verification"
        server, author, reader = [(keys / f"{role}.token").read_text().strip()
                                  for role in ("server", "author", "reader")]
        require(server and server not in (author, reader), "separate recovery server token required")
        sql_path = f"/v1/database/{plan['module']}/sql"

        def query(sql):
            status, body = http(STDB_PORT, sql_path, server, sql)
            require(status == 200, "private recovery SQL failed")
            result, = json.loads(body)
            return result["rows"]

        with process(["spacetimedb-standalone", "start", "--non-interactive", "--data-dir", data,
                      "--listen-addr", f"{LOOPBACK}:{STDB_PORT}", "--jwt-pub-key-path", keys / "jwt.pub",
                      "--jwt-priv-key-path", keys / "jwt.key"], env, work,
                     lambda: http(STDB_PORT, "/v1/ping")[0] == 200):
            check_stdb(plan, query)
            report["stage"] = "application access"
            api = dict(env, LUMIERE_E2E="1", LUMIERE_API_BIND_IP=LOOPBACK, PORT=str(API_PORT),
                       PG_HOST=str(work), PG_DATABASE="postgres", PG_USER="recovery",
                       PG_TLS_MODE="disable", STDB_HOST=f"http://{LOOPBACK}:{STDB_PORT}",
                       STDB_MODULE=plan["module"], STDB_SERVER_TOKEN=server,
                       LUMIERE_DOCUMENT_BLOB_BACKEND="local", LUMIERE_DOCUMENT_BLOB_DIR=str(blobs))

            def ready():
                status, payload = http(API_PORT, "/ready")
                if status != 200:
                    return False
                health = json.loads(payload)
                if health["status"] != "ready":
                    return False
                report["migrationVersion"] = health["migrationVersion"]
                report["contractRelease"] = health["contractRelease"]
                return True

            with process(["api-server"], api, work, ready):
                check_access(plan, author, reader)
                check_postgres(plan, pg)
                check_stdb(plan, query)
    report["checks"] = ["document-inventory", "projection-watermark", "publication", "withdrawal",
                        "private-version-access", "purge-evidence", "purged-object-absence"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("plan_sha256", help="trusted off-volume SHA-256 of plan.json")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="verify backup pins and inventory only (default)")
    mode.add_argument("--execute", action="store_true")
    parser.add_argument("--keys", type=Path, help="directory with recovery credentials")
    parser.add_argument("--engine-image", help="digest-pinned SpacetimeDB image used by this runner")
    parser.add_argument("--scratch", type=Path, help="private disposable working volume")
    args = parser.parse_args()
    os.umask(0o077)
    started = time.monotonic()
    report = {"startedAt": datetime.now(timezone.utc).isoformat(), "status": "failed", "stage": "preflight"}
    try:
        root = args.bundle.resolve(strict=True)
        env = {"PATH": os.environ["PATH"], "LC_ALL": "C"}
        plan = read_pinned(root / "plan.json", args.plan_sha256)
        report.update(preflight(root, plan, env), planSha256=args.plan_sha256)
        if args.execute:
            report["stage"] = "isolation"
            require(args.keys and args.scratch and args.engine_image == report["image"],
                    "provide the matching engine image, keys and scratch directory")
            require(sys.platform == "linux" and os.geteuid() != 0
                    and {name for _, name in socket.if_nameindex()} == {"lo"}
                    and not any(name.startswith("RAILWAY_") for name in os.environ),
                    "use a non-root offline Linux container with only loopback")
            keys, scratch = args.keys.resolve(strict=True), args.scratch.resolve(strict=True)
            require(all(not scratch.is_relative_to(base) for base in (keys, root)),
                    "scratch must be outside backup and credential directories")
            with tempfile.TemporaryDirectory(dir=scratch) as work:
                rehearse(root, keys, Path(work), env, plan, report)
            report["status"] = "verified"
        else:
            report["status"] = "preflight-only"
        report["stage"] = "complete"
    except DrillError as exc:
        report["error"] = str(exc)
    except (OSError, ValueError, TypeError, KeyError, IndexError, HTTPException, subprocess.SubprocessError) as exc:
        report["error"] = type(exc).__name__
    report["elapsedSeconds"] = round(time.monotonic() - started, 3)
    print(json.dumps(report, sort_keys=True))
    return int(report["status"] == "failed")


if __name__ == "__main__":
    sys.exit(main())
