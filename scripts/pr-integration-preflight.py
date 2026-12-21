#!/usr/bin/env python3
"""Compare selected tips with an open PR snapshot and rehearse their ordered merge."""

from __future__ import annotations

import argparse
from collections import defaultdict
from functools import cache
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


MANIFEST = "release-compatibility-manifest.json"
CATALOG = "api-server/src/cold_tier/migrate.rs"
LEDGER = "lumiere-codegen/pg-migration-ledger/"
WHATSAPP = "api-server/src/routes/whatsapp_meta/"
WEB = "frontend/web/package.json"
ENV = dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="", GIT_OPTIONAL_LOCKS="0")


def git(*args: str, allow_conflict: bool = False) -> str:
    result = subprocess.run(
        ["git", *args], env=ENV, capture_output=True, encoding="utf-8", errors="surrogateescape"
    )
    if result.returncode and not (allow_conflict and result.returncode == 1):
        raise ValueError(f"git {args[0]} failed: {result.stderr.strip()}")
    return result.stdout.rstrip("\n")


@cache
def commit(ref: str) -> str:
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")


def paths(before: str, after: str) -> set[str]:
    return set(git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z",
                   before, after, "--").split("\0")) - {""}


@cache
def contents(tree: str, path: str) -> str:
    if not git("ls-tree", "--name-only", tree, "--", path):
        return ""
    return git("cat-file", "blob", f"{tree}:{path}")


def snapshot(data: dict | list, base: str) -> dict[int, dict]:
    """Accept the dependency manifest or a fresh gh pr list --json export."""
    prs = {}
    for entry in data if isinstance(data, list) else data["open_prs"]:
        n = int(entry["number"])
        if n in prs:
            raise ValueError(f"duplicate PR #{n}")
        prs[n] = {
            "draft": entry.get("draft", entry.get("isDraft", False)),
            "head": entry.get("head") or entry["headRefName"],
            "sha": commit(entry.get("sha") or entry["headRefOid"]),
            "target": entry.get("target") or entry["baseRefName"],
            "target_at_scan": entry.get("base_sha_at_pr") or entry["baseRefOid"],
        }
    # A retried parent can move past the historical target recorded on a stacked PR.
    branches = {pr["head"]: pr["sha"] for pr in prs.values()}
    branches["main"] = base
    for pr in prs.values():
        target = branches.get(pr["target"]) or commit(pr["target_at_scan"])
        fork = git("merge-base", target, pr["sha"])
        pr.update(target_sha=target, merge_base=fork, behind_target=fork != target,
                  changed_paths=sorted(paths(fork, pr["sha"])))
    return prs


def additions(before: str, after: str, touched: set[str]) -> dict[str, list[str]]:
    """Surface same route or dependency changes even when source paths differ."""
    items = defaultdict(list)
    for path in sorted(touched):
        if path.startswith("api-server/src/") and path.endswith(".rs"):
            pattern = r'\.route\(\s*"([^"]+)"\s*,\s*(get|post|put|delete|patch)\('
            old = set(re.findall(pattern, contents(before, path)))
            for route, method in sorted(set(re.findall(pattern, contents(after, path))) - old):
                items[method.upper() + " " + route].append(path)
        if path.startswith("frontend/") and path.endswith("/package.json"):
            old = json.loads(contents(before, path) or "{}")
            new = json.loads(contents(after, path) or "{}")
            for section in ("dependencies", "devDependencies"):
                for name, spec in new.get(section, {}).items():
                    if old.get(section, {}).get(name) != spec:
                        items[name + "@" + spec].append(path)
    return dict(items)


def merge(left: str, right: str) -> tuple[str, list[str]]:
    result = git("merge-tree", "--write-tree", "--name-only", "--no-messages",
                 "-z", left, right, allow_conflict=True)
    tree, *conflicts = result.rstrip("\0").split("\0")
    return tree, conflicts


def registrations(tree: str) -> set[str]:
    """Compare explicit web script names and literal tests, independent of quoting."""
    scripts = json.loads(contents(tree, WEB) or "{}").get("scripts", {})
    found = set()
    for name, body in scripts.items():
        if name == "test" or name.startswith("test:"):
            found.add(name)
            found.update(re.findall(r"""[^\s'"]+\.(?:test|spec)\.[cm]?[jt]sx?\b""", body))
    return found


def pin_errors(base: str, tree: str) -> list[str]:
    current = json.loads(contents(tree, MANIFEST) or "{}")
    previous = json.loads(contents(base, MANIFEST) or "{}")
    if not current and not previous:
        return []
    pin = current["lumiere_contracts"]
    version = pin["version"]
    old = previous.get("lumiere_contracts", {})
    old_version = old.get("version", "0.0.0")
    errors = []
    if tuple(map(int, version.split("."))) < tuple(map(int, old_version.split("."))):
        errors.append(f"contract downgrade from {old_version} to {version}")
    if version == old_version and (pin != old or
                                   current.get("application_contract") != previous.get("application_contract")):
        errors.append(f"immutable contract {version} changed")
    if (pin["tag"] != "v" + version or
            current["minimum_client_contract"]["generated_contract_release"] != version):
        errors.append("manifest and client contract pins disagree")
    catalog_version = current.get("durable_postgres", {}).get("application_catalog_version")
    if catalog_version is not None and catalog_version != len(migrations(tree, CATALOG)):
        errors.append("application migration catalog version differs from manifest")
    cargo = re.findall(r'name = "lumiere-contracts"\s+version = "([^"]+)"', contents(tree, "Cargo.lock"))
    if cargo != [version]:
        errors.append(f"Cargo.lock must pin lumiere-contracts {version}")
    packages = ("presentation-core", "query-hooks", "stdb")
    for path in ["frontend/pnpm-lock.yaml"] + [f"frontend/packages/{p}/package.json" for p in packages]:
        if set(re.findall(r"lumiere-contracts-([\d.]+)\.tgz", contents(tree, path))) != {version}:
            errors.append(f"{path} must pin lumiere-contracts {version}")
    return errors


def migrations(tree: str, path: str) -> list[tuple[int, str]]:
    text = contents(tree, path)
    if not text:
        return []
    catalog = text.partition("const MIGRATIONS:")[2].partition("];")[0]
    pattern = (r'version:\s*(\d+),\s*name:\s*"([^"]+)"' if path == CATALOG
               else r'\((\d+),\s*include_str!\("([^"]+)"\)')
    rows = [(int(n), name) for n, name in re.findall(pattern, catalog)]
    if not rows:
        raise ValueError(f"cannot parse migration catalog in {path}")
    return rows


def migration_errors(base: str, tree: str, changed: set[str]) -> list[str]:
    errors = []
    for path in (CATALOG, WHATSAPP + "store.rs"):
        previous, current = migrations(base, path), migrations(tree, path)
        if current[:len(previous)] != previous or [n for n, _ in current] != list(range(1, len(current) + 1)):
            errors.append(f"{path}: migration IDs must be append-only and sequential")
    for _, sql in migrations(base, WHATSAPP + "store.rs"):
        if WHATSAPP + sql in changed:
            errors.append(f"immutable WhatsApp migration changed: {sql}")
    ledger = git("ls-tree", "-r", "--name-only", tree, "--", LEDGER).splitlines()
    metadata = json.loads(contents(tree, LEDGER + "ledger.json") or "{}")
    released = [entry["version"] for entry in metadata.get("released", [])]
    if "pending" in metadata:
        released.append(metadata["pending"]["version"])
    if sorted(set(released)) != released:
        errors.append("PostgreSQL ledger versions must increase without duplicates")
    numbers = [int(m.group(1)) for path in ledger
               if (m := re.match(r"(\d+)_.*\.sql$", Path(path).name))]
    if len(numbers) != len(set(numbers)):
        errors.append("duplicate migration ID in PostgreSQL ledger")
    for path in changed:
        if path.startswith(LEDGER) and path.endswith(".sql") and contents(base, path):
            errors.append(f"immutable SQL migration changed: {path}")
    return errors


def rehearse(args: argparse.Namespace) -> dict:
    base = commit(args.base)
    data = json.loads(args.snapshot.read_text()) if args.snapshot else []
    expected = args.expect_base
    if not expected and isinstance(data, dict):
        expected = data.get("baseline", {}).get("sha")
    prs = snapshot(data, base)
    result = {"base": base, "candidates": [], "open_prs": prs, "overlap": {}, "errors": []}
    errors = result["errors"]
    if expected and commit(expected) != base:
        errors.append(f"base moved since {expected}. Refresh and repeat the rehearsal")

    owners = defaultdict(list)
    selected = {}
    required = registrations(base)
    current = base
    for name in args.tips or ["HEAD"]:
        tip = prs[int(name[1:])]["sha"] if name.startswith("#") else commit(name)
        selected[name] = tip
        fork = git("merge-base", base, tip)
        touched = paths(fork, tip)
        for path in touched:
            owners[path].append(name)
        candidate = dict(ref=name, sha=tip, merge_base=fork, behind_base=fork != base,
                         changed_paths=sorted(touched))
        result["candidates"].append(candidate)
        if WEB in touched:
            required.update(registrations(tip) - registrations(fork))
        if current:
            tree, conflicts = merge(current, tip)
            candidate["conflicts"] = conflicts
            if conflicts:
                errors.append(f"{name} conflicts with the accumulated tree")
                current = None
            else:
                candidate["tree"] = tree
                # Preserve both parents so a later stacked tip uses its actual merge base.
                current = git("commit-tree", tree, "-p", current, "-p", tip, "-m", "preflight")

    for pr in prs.values():
        pr["included"] = bool(current and git("merge-base", current, pr["sha"]) == pr["sha"])
        if pr["included"] and WEB in pr["changed_paths"]:
            required.update(registrations(pr["sha"]) - registrations(pr["merge_base"]))
        pr["overlap"] = [path for path in pr["changed_paths"]
                         if any(selected[name] != pr["sha"] for name in owners.get(path, ()))]
    for n, pr in prs.items():
        if pr["sha"] not in selected.values():
            for path in pr["overlap"]:
                owners[path].append(f"#{n}")
    result["overlap"] = {p: refs for p, refs in sorted(owners.items()) if len(refs) > 1}
    if current:
        tree = result["candidates"][-1]["tree"]
        result["tree"] = tree
        errors.extend(pin_errors(base, tree))
        changed = paths(base, tree)
        errors.extend(migration_errors(base, tree, changed))
        result["added_routes_and_dependencies"] = additions(base, tree, changed)
        for missing in sorted(required - registrations(tree)):
            test_file = f"frontend/web/{missing}"
            # Allow removing a registration when its base test file was intentionally deleted.
            if test_file in changed and contents(base, test_file) and not contents(tree, test_file):
                continue
            errors.append(f"lost web test registration: {missing}")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="origin/main")
    parser.add_argument("--expect-base", help="previously verified base SHA")
    parser.add_argument("--snapshot", type=Path, help="dependency manifest or open PR JSON export")
    parser.add_argument("tips", nargs="*", help="ordered Git revisions or quoted #PR numbers (default HEAD)")
    args = parser.parse_args()
    try:
        # Keep every temporary tree and synthetic commit outside the checkout and its object store.
        objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects")
        with tempfile.TemporaryDirectory(prefix="pr-preflight-") as directory:
            ENV.update(GIT_OBJECT_DIRECTORY=directory,
                       GIT_ALTERNATE_OBJECT_DIRECTORIES=os.pathsep.join(filter(None, [
                           objects, ENV.get("GIT_ALTERNATE_OBJECT_DIRECTORIES")])),
                       GIT_AUTHOR_NAME="Preflight", GIT_COMMITTER_NAME="Preflight",
                       GIT_AUTHOR_EMAIL="preflight@example.invalid", GIT_COMMITTER_EMAIL="preflight@example.invalid")
            report = rehearse(args)
        print(json.dumps(report, indent=2))
        return 1 if report["errors"] else 0
    except (ValueError, KeyError, TypeError, IndexError, OSError) as exc:
        print(f"preflight: invalid or unavailable input: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
