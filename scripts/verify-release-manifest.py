#!/usr/bin/env python3
"""Verify the checked-in release compatibility set.

The manifest is a release boundary, not descriptive documentation. Every
referenced artifact is read and compared with the pinned values. Missing
inputs, mutable contract references, generated-file edits, or version drift
fail closed.
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit


HEX64 = re.compile(r"^[0-9a-f]{64}$")
GIT_OBJECT_ID = re.compile(r"^[0-9a-f]{40}$")
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def fail(message: str) -> None:
    raise SystemExit(f"verify-release-manifest: {message}")


def require(condition: bool, message: str) -> None:
    if not condition:
        fail(message)


def object_field(obj: dict[str, Any], key: str, kind: type) -> Any:
    value = obj.get(key)
    require(type(value) is kind, f"{key} must be {kind.__name__}")
    return value


def relative_path(root: Path, value: Any, label: str) -> Path:
    require(isinstance(value, str) and value, f"{label} must be a non-empty relative path")
    path = Path(value)
    require(not path.is_absolute() and ".." not in path.parts, f"{label} must stay inside the checkout")
    resolved = (root / path).resolve()
    require(resolved.is_relative_to(root.resolve()), f"{label} escapes the checkout")
    return resolved


def read_json(path: Path, label: str) -> dict[str, Any]:
    require(path.is_file(), f"{label} is missing: {path}")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        fail(f"{label} is not valid JSON: {error}")
    require(isinstance(value, dict), f"{label} must be a JSON object")
    return value


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_contract(root: Path, manifest: dict[str, Any], contracts: Path) -> None:
    expected = object_field(manifest, "application_contract", dict)
    require(contracts.is_dir(), f"lumiere-contracts checkout is missing: {contracts}")

    ir_relative = object_field(expected, "ir_path", str)
    pin_relative = object_field(expected, "pin_path", str)
    ir_path = relative_path(contracts, ir_relative, "application_contract.ir_path")
    pin_path = relative_path(contracts, pin_relative, "application_contract.pin_path")
    ir = read_json(ir_path, "contract IR")
    pin = read_json(pin_path, "contract PIN")

    ir_version = object_field(expected, "ir_version", int)
    artifact_sha = object_field(expected, "artifact_sha256", str)
    schema_hash = object_field(expected, "schema_hash", str)
    source_commit = object_field(expected, "source_commit", str)
    source_repository = object_field(expected, "source_repository", str)
    require(HEX64.fullmatch(artifact_sha), "application_contract.artifact_sha256 must be lowercase SHA-256")
    require(schema_hash.startswith("sha256:") and HEX64.fullmatch(schema_hash[7:]), "application_contract.schema_hash is invalid")
    require(GIT_OBJECT_ID.fullmatch(source_commit), "application_contract.source_commit is invalid")
    require(sha256(ir_path) == artifact_sha, "contract IR artifact checksum does not match manifest")

    require(ir.get("ir_version") == ir_version, "contract IR ir_version does not match manifest")
    require(ir.get("schema_hash") == schema_hash, "contract IR schema_hash does not match manifest")
    require(ir.get("source_commit") == source_commit, "contract IR source_commit does not match manifest")
    require(ir.get("source_dirty") is False, "contract IR must come from a clean source checkout")
    require("persistence" in ir, "contract IR persistence section is required")

    pin_expected = {
        "artifact_sha256": artifact_sha,
        "ir_version": ir_version,
        "path": ir_relative,
        "schema_hash": schema_hash,
        "source_commit": source_commit,
        "source_repository": source_repository,
    }
    require(pin == pin_expected, "contract PIN does not exactly match application_contract")
    sidecar = ir_path.with_name(ir_path.name + ".sha256")
    require(sidecar.is_file(), "contract IR checksum sidecar is missing")
    sidecar_text = sidecar.read_text(encoding="utf-8").strip().split()
    require(len(sidecar_text) == 2 and sidecar_text[0] == artifact_sha and sidecar_text[1] == ir_path.name, "contract IR checksum sidecar does not match artifact")

    contracts_expected = object_field(manifest, "lumiere_contracts", dict)
    package = object_field(contracts_expected, "package", str)
    version = object_field(contracts_expected, "version", str)
    tag = object_field(contracts_expected, "tag", str)
    revision = object_field(contracts_expected, "revision", str)
    repository = object_field(contracts_expected, "repository", str)
    require(package == "lumiere-contracts", "unsupported contracts package")
    require(SEMVER.fullmatch(version), "lumiere_contracts.version must be semantic version")
    require(tag == f"v{version}", "lumiere_contracts.tag must match version")
    require(GIT_OBJECT_ID.fullmatch(revision), "lumiere_contracts.revision must be a 40-character immutable revision")
    require(repository.startswith("ssh://") or repository.startswith("https://"), "lumiere_contracts.repository must be an explicit URL")

    contract_version_file = contracts / "CONTRACT_VERSION"
    require(contract_version_file.is_file(), "lumiere-contracts CONTRACT_VERSION is missing")
    require(contract_version_file.read_text(encoding="utf-8").strip() == version, "CONTRACT_VERSION does not match manifest")

    lock_path = root / "Cargo.lock"
    require(lock_path.is_file(), "Cargo.lock is required")
    lock = lock_path.read_text(encoding="utf-8")
    package_match = re.search(
        r'(?ms)^\[\[package\]\]\s+name = "lumiere-contracts"\s+version = "([^"]+)"(?=\s)',
        lock,
    )
    require(package_match is not None, "Cargo.lock has no lumiere-contracts package entry")
    require(package_match.group(1) == version, "Cargo.lock lumiere-contracts version does not match manifest")

    archive = root / "vendor" / f"lumiere-contracts-rust-{version}.tar.gz"
    checksum_file = root / "vendor" / f"lumiere-contracts-rust-{version}.sha256"
    require(archive.is_file(), "vendored lumiere-contracts archive is missing")
    require(checksum_file.is_file(), "vendored lumiere-contracts checksum is missing")
    checksum_fields = checksum_file.read_text(encoding="utf-8").strip().split()
    require(
        len(checksum_fields) == 2
        and checksum_fields[0] == sha256(archive)
        and checksum_fields[1] == archive.name,
        "vendored lumiere-contracts archive checksum does not match",
    )


def verify_operation_history(root: Path, contracts: Path, manifest: dict[str, Any]) -> None:
    expected = object_field(manifest, "operation_history", dict)
    history_path = relative_path(root, expected.get("path"), "operation_history.path")
    digest = object_field(expected, "checksum", str)
    require(
        digest.startswith("sha256:") and HEX64.fullmatch(digest[7:]),
        "operation_history.checksum is invalid",
    )
    require(
        digest == f"sha256:{sha256(history_path)}",
        "operation history checksum does not match release manifest",
    )
    ir_path = relative_path(
        contracts,
        manifest["application_contract"].get("ir_path"),
        "application_contract.ir_path",
    )
    verifier = root / "scripts" / "verify-operation-history.py"
    require(verifier.is_file(), "operation history verifier is missing")
    result = subprocess.run(
        [
            sys.executable,
            str(verifier),
            str(ir_path),
            str(history_path),
            "--allow-previous-compatibility",
        ],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
    )
    require(
        result.returncode == 0,
        f"operation history verification failed: {result.stderr.strip()}",
    )


def verify_stdb(root: Path, manifest: dict[str, Any]) -> None:
    expected = object_field(manifest, "stdb_module", dict)
    cargo_path = relative_path(root, expected.get("source_path"), "stdb_module.source_path")
    cargo = read_text(cargo_path, "STDB module Cargo.toml")
    package_name = re.search(r'(?ms)^\[package\].*?^name\s*=\s*"([^"]+)"', cargo)
    package_version = re.search(r'(?ms)^\[package\].*?^version\s*=\s*"([^"]+)"', cargo)
    require(package_name and package_name.group(1) == expected.get("name"), "STDB module package name does not match manifest")
    require(package_version and package_version.group(1) == expected.get("version"), "STDB module version does not match manifest")
    source = read_text(relative_path(root, expected.get("contract_source_path"), "stdb_module.contract_source_path"), "STDB module contract source")
    match = re.search(r'(?m)^pub const CONTRACT_VERSION:\s*&str\s*=\s*"([^"]+)";', source)
    require(match and match.group(1) == expected.get("contract_version"), "STDB module contract version does not match manifest")


def read_text(path: Path, label: str) -> str:
    require(path.is_file(), f"{label} is missing: {path}")
    try:
        return path.read_text(encoding="utf-8")
    except OSError as error:
        fail(f"cannot read {label}: {error}")


def registered_migration_sql(
    root: Path, contracts: Path, catalog_path: Path, catalog_source: str
) -> dict[str, set[str]]:
    """Resolve the literal SQL artifacts actually bound by catalog sql fields.

    Application migrations include authored infrastructure entries, so their
    sequence numbers need not equal the generated durable migration numbers.
    Frozen includes and the published crate's SQL constants bind the artifacts.
    """
    registered: dict[str, set[str]] = {}

    def register(owner: Path, source: Path, relative: str, label: str) -> None:
        path = (source.parent / relative).resolve()
        require(path.is_relative_to(owner.resolve()), f"{label} escapes its checkout")
        require(path.is_file(), f"{label} is missing: {path}")
        registered.setdefault(path.name, set()).add(f"sha256:{sha256(path)}")

    for relative in re.findall(
        r'(?m)^\s*sql:\s*include_str!\(\s*"([^\"]+)"\s*\)\s*,', catalog_source
    ):
        register(root, catalog_path, relative, "application migration SQL")

    constants = re.findall(
        r"(?m)^\s*sql:\s*lumiere_contracts::manifests::([A-Z][A-Z0-9_]*)\s*,",
        catalog_source,
    )
    if constants:
        crate_path = contracts / "crates/lumiere-contracts/src/lib.rs"
        crate_source = read_text(crate_path, "published contract SQL constants")
        for constant in constants:
            include = re.search(
                rf'(?m)^\s*pub const {re.escape(constant)}:\s*&str\s*=\s*include_str!\(\s*"([^\"]+)"\s*\)\s*;',
                crate_source,
            )
            require(include is not None, f"contract SQL constant {constant} has no frozen SQL include")
            register(contracts, crate_path, include.group(1), f"contract SQL constant {constant}")
    return registered


def verify_pg(root: Path, contracts: Path, manifest: dict[str, Any]) -> None:
    expected = object_field(manifest, "durable_postgres", dict)
    sql_path = relative_path(contracts, expected.get("sql_path"), "durable_postgres.sql_path")
    schema_path = relative_path(contracts, expected.get("manifest_path"), "durable_postgres.manifest_path")
    schema = read_json(schema_path, "durable PG schema manifest")
    migration = schema.get("migration")
    require(isinstance(migration, dict), "durable PG schema manifest has no migration section")
    require(migration.get("version") == expected.get("migration_version"), "durable PG migration version does not match manifest")
    require(migration.get("name") == expected.get("migration_name"), "durable PG migration name does not match manifest")
    require(migration.get("sql_file") == expected.get("sql_path"), "durable PG migration path does not match manifest")
    digest = object_field(expected, "checksum", str)
    require(digest.startswith("sha256:") and HEX64.fullmatch(digest[7:]), "durable_postgres.checksum is invalid")
    require(digest == f"sha256:{sha256(sql_path)}", "durable PG migration checksum does not match SQL")
    require(migration.get("checksum") == digest, "durable PG schema manifest checksum does not match release manifest")

    catalog_path = relative_path(
        root,
        expected.get("application_catalog_path"),
        "durable_postgres.application_catalog_path",
    )
    catalog_version = object_field(expected, "application_catalog_version", int)
    catalog_checksum = object_field(expected, "application_catalog_checksum", str)
    require(catalog_version > 0, "durable_postgres.application_catalog_version must be positive")
    require(
        catalog_checksum.startswith("sha256:") and HEX64.fullmatch(catalog_checksum[7:]),
        "durable_postgres.application_catalog_checksum is invalid",
    )
    catalog_source = read_text(catalog_path, "application PostgreSQL migration catalog")
    catalog_match = re.search(
        r"pub const MIGRATIONS:\s*&\[Migration\]\s*=\s*&\[(.*?)\n\];",
        catalog_source,
        re.DOTALL,
    )
    require(catalog_match is not None, "application PostgreSQL migration catalog is missing")
    versions = [
        int(value)
        for value in re.findall(r"(?m)^\s*version:\s*(\d+),\s*$", catalog_match.group(1))
    ]
    require(versions == list(range(1, catalog_version + 1)), "application PostgreSQL migration catalog version does not match manifest")

    # Releases that freeze migration 1 list every durable migration they ship.
    # Releases before the migration ledger have no such list.
    durable_migrations = schema.get("migrations")
    if durable_migrations is not None:
        require(
            isinstance(durable_migrations, list) and durable_migrations,
            "durable PG schema manifest migrations must be a non-empty list",
        )
        registered_sql = registered_migration_sql(
            root, contracts, catalog_path, catalog_match.group(1)
        )
        first = durable_migrations[0]
        require(
            isinstance(first, dict)
            and first.get("version") == migration.get("version")
            and first.get("checksum") == digest,
            "durable PG schema manifest baseline migration does not match the release manifest",
        )
        previous_version = 0
        for entry in durable_migrations:
            require(isinstance(entry, dict), "durable PG migration entry must be an object")
            version = entry.get("version")
            require(
                isinstance(version, int) and version > previous_version,
                "durable PG migrations must have strictly increasing versions",
            )
            previous_version = version
            require(
                entry.get("state") == "released",
                f"durable PG migration {version} is still pending; promote it into lumiere-codegen/pg-migration-ledger",
            )
            entry_path = relative_path(contracts, entry.get("sql_file"), f"durable PG migration {version} sql_file")
            require(
                entry.get("checksum") == f"sha256:{sha256(entry_path)}",
                f"durable PG migration {version} checksum does not match its SQL",
            )
            require(
                version in versions,
                f"durable PG migration {version} is missing from the application migration catalog",
            )
            source_checksums = registered_sql.get(entry_path.name)
            require(
                source_checksums is not None,
                f"durable PG migration {version} SQL is missing from the application migration catalog",
            )
            require(
                entry.get("checksum") in source_checksums,
                f"durable PG migration {version} registered SQL checksum does not match its released artifact",
            )


def verify_services(root: Path, manifest: dict[str, Any]) -> None:
    services = object_field(manifest, "services", dict)
    api = object_field(services, "api_server", dict)
    api_text = read_text(relative_path(root, api.get("source_path"), "services.api_server.source_path"), "api-server Cargo.toml")
    api_package = re.search(r"(?ms)^\[package\].*?(?=^\[|\Z)", api_text)
    require(api_package is not None, "api-server Cargo.toml has no package section")
    api_version = re.search(r'^version\s*=\s*"([^"]+)"', api_package.group(0), re.MULTILINE)
    if api_version is None:
        uses_workspace_version = re.search(r"^version\.workspace\s*=\s*true\s*$", api_package.group(0), re.MULTILINE)
        require(uses_workspace_version is not None, "api-server package version is not explicit or workspace-inherited")
        root_cargo = read_text(root / "Cargo.toml", "workspace Cargo.toml")
        workspace_package = re.search(r"(?ms)^\[workspace\.package\].*?(?=^\[|\Z)", root_cargo)
        require(workspace_package is not None, "workspace Cargo.toml has no workspace.package section")
        api_version = re.search(r'^version\s*=\s*"([^"]+)"', workspace_package.group(0), re.MULTILINE)
    require(api_version and api_version.group(1) == api.get("version"), "api-server version does not match manifest")
    web = object_field(services, "web", dict)
    web_json = read_json(relative_path(root, web.get("source_path"), "services.web.source_path"), "web package.json")
    require(web_json.get("version") == web.get("version"), "web version does not match manifest")


def verify_minimum_client(manifest: dict[str, Any]) -> None:
    expected = object_field(manifest, "minimum_client_contract", dict)
    require(expected.get("version") == "ir-v2", "minimum client contract must be ir-v2")
    require(expected.get("ir_version") == 2, "minimum client IR version must be 2")
    require(expected.get("generated_contract_release") == manifest["lumiere_contracts"]["version"], "minimum client release must match generated contract release")


def verify_deployment(root: Path, manifest: dict[str, Any]) -> None:
    expected = object_field(manifest, "deployment", dict)
    generation = expected.get("config_generation")
    require(isinstance(generation, int) and generation >= 1, "deployment.config_generation must be a positive integer")
    sources = expected.get("config_sources")
    require(
        isinstance(sources, list)
        and sources == sorted(sources, key=lambda item: item.get("path", "") if isinstance(item, dict) else ""),
        "deployment.config_sources must be sorted",
    )
    for source in sources:
        require(isinstance(source, dict), "deployment config source must be an object")
        path = relative_path(root, source.get("path"), "deployment.config_sources.path")
        digest = source.get("sha256")
        require(isinstance(digest, str) and HEX64.fullmatch(digest), f"deployment config checksum is invalid for {path}")
        require(sha256(path) == digest, f"deployment config source changed: {path}")


def resolve_contracts_checkout(root: Path) -> Path:
    resolver = root / "scripts" / "resolve-pinned-contracts.sh"
    require(resolver.is_file(), "scripts/resolve-pinned-contracts.sh is missing")
    try:
        result = subprocess.run(["bash", str(resolver)], cwd=root, capture_output=True, text=True, check=False)
    except OSError as error:
        fail(f"could not resolve lumiere-contracts checkout: {error}")
    require(result.returncode == 0 and result.stdout.strip(), "could not resolve the vendored lumiere-contracts release")
    return Path(result.stdout.strip()).resolve()


REPORT_MODULES = frozenset({
    "accounting", "expenses", "reports", "sales", "crm", "purchasing",
    "subscriptions", "products", "warehouse", "fleet",
})


def report_ref(obj: dict[str, Any], key: str) -> str:
    value = object_field(obj, key, str)
    require(bool(value.strip()), f"missing {key}")
    return value


def report_file(root: Path, obj: dict[str, Any], key: str) -> Path:
    ref = object_field(obj, key, dict)
    path = relative_path(root, ref.get("path"), key)
    require(path.is_file() and path.stat().st_size > 0, f"{key} file is missing or empty")
    require(sha256(path) == ref.get("sha256"), f"{key} file checksum mismatch")
    return path


def verify_report_evidence(bundle: Path, served: Path, candidate: str) -> None:
    """Compare separately captured report observations. This never approves a release."""
    require(isinstance(candidate, str) and GIT_OBJECT_ID.fullmatch(candidate), "expected full candidate SHA")
    release = read_json(served, "served release capture")
    origin = report_ref(release, "origin")
    url = urlsplit(origin)
    require(url.scheme == "https" and url.hostname and not (url.username or url.password or url.path or url.query or url.fragment),
            "expected hosted HTTPS origin in served release capture")
    host = url.hostname.rstrip(".").lower()
    try:
        local = ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = host == "localhost" or host.endswith(".localhost")
    require(not local, "loopback origin cannot supply hosted report evidence")
    require(release.get("evidenceKind") == "hosted" and release.get("releaseSha") == candidate,
            "hosted served release does not match candidate")
    index = read_json(bundle, "report evidence index")
    require(type(index.get("schemaVersion")) is int and index["schemaVersion"] == 1, "unsupported report evidence index")
    scope = object_field(index, "scope", dict)
    for key in ("organizationRef", "companyRef", "actorRef"):
        report_ref(scope, key)
    binding = {"evidenceKind": "hosted", "releaseSha": candidate, "origin": origin, "scope": scope}
    require(all(index.get(k) == v for k, v in binding.items()), "index does not match hosted release and scope")
    rows = object_field(index, "modules", list)
    require(all(type(row) is dict and type(row.get("module")) is str for row in rows), "invalid report module")
    modules = [row["module"] for row in rows]
    require(len(modules) == len(set(modules)), "duplicate report module")
    require(set(modules) == REPORT_MODULES,
            f"module coverage mismatch, missing {sorted(REPORT_MODULES - set(modules))}, unexpected {sorted(set(modules) - REPORT_MODULES)}")
    root = bundle.parent
    version_ids, run_ids, output_ids = set(), set(), set()
    for row in rows:
        module = row["module"]
        program_id, version_id = report_ref(row, "programId"), report_ref(row, "versionId")
        require(version_id not in version_ids, f"{module}: repeated version ID")
        version_ids.add(version_id)
        manifest_path = report_file(root, row, "manifest")
        manifest = read_json(manifest_path, "immutable program manifest")
        revision = object_field(row, "revision", int)
        require(revision > 0 and object_field(manifest, "version", int) == revision and manifest.get("module") == module
                and manifest.get("programKey") == report_ref(row, "programKey")
                and HEX64.fullmatch(object_field(manifest, "graphHash", str)),
                f"{module}: program version, module or graph pin mismatch")
        expected = {**binding, "module": module, "programId": program_id, "versionId": version_id,
                    "manifestSha256": row["manifest"]["sha256"]}
        captures = {}
        for kind in ("publication", "run", "reopen", "rerun", "boundary"):
            capture = read_json(report_file(root, row, kind), f"{module} {kind}")
            require(capture.get("observation") == kind and all(capture.get(k) == v for k, v in expected.items()),
                    f"{module}: {kind} capture has wrong release, scope, version or observation")
            if kind != "publication":
                require(object_field(capture, "businessWrites", int) == 0, f"{module}: business write observed")
            captures[kind] = capture

        publication = captures["publication"]
        require(publication.get("status") == "published" and publication.get("readOnly") is True,
                f"{module}: missing read-only publication")
        publication_id = report_ref(publication, "publicationId")
        for kind in ("run", "reopen", "rerun"):
            capture = captures[kind]
            require(capture.get("publicationId") == publication_id and capture.get("readOnly") is True
                    and capture.get("status") == "succeeded", f"{module}: missing published read-only {kind}")
            for key in ("runId", "outputId", "watermark"):
                report_ref(capture, key)
            sources = object_field(capture, "sourceRefs", list)
            require(sources, f"{module}: missing versioned sources")
            for ref in sources:
                require(type(ref) is dict and ref.get("organizationRef") == scope["organizationRef"]
                        and "companyRef" in ref and ref["companyRef"] in (None, scope["companyRef"]),
                        f"{module}: source scope mismatch")
                report_ref(ref, "id")
                report_ref(ref, "version")
            report_file(root, capture, "output")
        initial, reopened, rerun = (captures[k] for k in ("run", "reopen", "rerun"))
        report_ref(reopened, "runtimeRestartRef")
        require(all(reopened[k] == initial[k] for k in ("runId", "outputId", "watermark", "sourceRefs"))
                and reopened["output"]["sha256"] == initial["output"]["sha256"],
                f"{module}: reopened output or source provenance differs")
        require(relative_path(root, initial["output"]["path"], "run output") !=
                relative_path(root, reopened["output"]["path"], "reopened output"),
                f"{module}: capture the reopened output separately")
        require(rerun["watermark"] != initial["watermark"], f"{module}: rerun requires a fresh source watermark")
        for capture in (initial, rerun):
            require(capture["runId"] not in run_ids and capture["outputId"] not in output_ids,
                    f"{module}: duplicate run or output identity")
            run_ids.add(capture["runId"])
            output_ids.add(capture["outputId"])
        boundary = captures["boundary"]
        case, status = boundary.get("case"), object_field(boundary, "httpStatus", int)
        require(object_field(boundary, "returnedRows", int) == 0 and boundary.get("sourceRefs") == [],
                f"{module}: boundary capture disclosed source rows")
        allowed = set(expected) | {"case", "httpStatus", "returnedRows", "sourceRefs", "observation", "businessWrites"}
        if case == "empty":
            empty_run = report_ref(boundary, "runId")
            require(status == 200 and report_ref(boundary, "watermark") and empty_run not in run_ids
                    and set(boundary) == allowed | {"runId", "watermark"}, f"{module}: missing successful empty readback")
            run_ids.add(empty_run)
        else:
            require(case in ("denied", "revoked") and status in (403, 404) and
                    boundary.get("attemptedOutputId") == initial["outputId"] and
                    set(boundary) == allowed | {"attemptedOutputId"}, f"{module}: missing denied output readback")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", nargs="?", type=Path, default=Path("release-compatibility-manifest.json"))
    parser.add_argument("--root", type=Path, help="repository root (defaults to the manifest's parent)")
    parser.add_argument("--contracts-root", type=Path, help="resolved lumiere-contracts checkout (for CI/tests)")
    parser.add_argument("--report-evidence", type=Path, help="check the ten-module report evidence index separately")
    parser.add_argument("--served-release", type=Path, help="independent sanitized hosted release capture")
    parser.add_argument("--candidate-sha", help="expected full Git revision for report evidence")
    args = parser.parse_args()
    if args.report_evidence or args.served_release or args.candidate_sha:
        if not (args.report_evidence and args.served_release and args.candidate_sha):
            parser.error("--report-evidence, --served-release and --candidate-sha are required together")
        verify_report_evidence(args.report_evidence.resolve(), args.served_release, args.candidate_sha)
        print("Ten-module hosted report evidence is internally consistent. Release review is still required.")
        return
    manifest_path = args.manifest.resolve()
    root = (args.root or manifest_path.parent).resolve()
    manifest = read_json(manifest_path, "release manifest")
    require(manifest.get("schema_version") == 1, "unsupported release manifest schema_version")
    contracts = (
        args.contracts_root.resolve()
        if args.contracts_root
        else resolve_contracts_checkout(root)
    )
    verify_contract(root, manifest, contracts)
    verify_operation_history(root, contracts, manifest)
    verify_stdb(root, manifest)
    verify_pg(root, contracts, manifest)
    verify_services(root, manifest)
    verify_minimum_client(manifest)
    verify_deployment(root, manifest)
    print(f"release compatibility verified: {manifest_path}")


if __name__ == "__main__":
    main()
