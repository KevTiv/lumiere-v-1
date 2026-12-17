#!/usr/bin/env python3
"""Reject contract publications that fork an immutable generated SQL history.

This is a release-time source guard, not a database recovery mechanism. The
runtime still accepts only its exact contiguous applied catalog. Inspect all
published releases since the reviewed baseline, not just the largest tag: a
later branch can have published a different migration number or dropped one.
"""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Callable, NamedTuple

MANIFEST = "manifests/durable-pg-schema-manifest.json"
SQL_DIR = "manifests/pg_ddl/migrations"
# Last application-main release before the December 2026 publication incident.
# Advancing this trust boundary requires reviewed migration lineage recovery;
# never advance it just to make publication succeed.
BASELINE_TAG = "v0.3.197"
TAG_PATTERN = re.compile(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")


class Migration(NamedTuple):
    version: int
    name: str
    checksum: str


def semver(tag: str) -> tuple[int, int, int] | None:
    match = TAG_PATTERN.fullmatch(tag)
    return tuple(int(part) for part in match.groups()) if match else None


def read_history(read: Callable[[str], bytes], label: str) -> dict[int, Migration]:
    entries = json.loads(read(MANIFEST))["migrations"]
    if not isinstance(entries, list) or not entries:
        raise ValueError(f"{label}: released migration history is empty or invalid")
    history = {}
    previous_version = 0
    for entry in entries:
        version = entry["version"]
        name = entry["name"]
        checksum = entry["checksum"]
        expected_path = f"{SQL_DIR}/{name}.sql"
        if type(version) is not int or version <= previous_version:
            raise ValueError(f"{label}: migration versions are not strictly increasing")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9_]+", name):
            raise ValueError(f"{label}: invalid migration name at version {version}")
        if entry["state"] != "released":
            raise ValueError(f"{label}: migration {version} is not promoted")
        if entry["sql_file"] != expected_path:
            raise ValueError(f"{label}: migration {version} has an unexpected SQL path")
        actual = "sha256:" + hashlib.sha256(read(expected_path)).hexdigest()
        if checksum != actual:
            raise ValueError(
                f"{label}: migration {version} checksum mismatch ({checksum} != {actual})"
            )
        history[version] = Migration(version, name, actual)
        previous_version = version
    return history


def assert_preserved(
    earlier: dict[int, Migration],
    later: dict[int, Migration],
    earlier_label: str,
    later_label: str,
) -> None:
    for version, migration in earlier.items():
        replacement = later.get(version)
        if replacement is None:
            raise ValueError(
                f"{later_label}: removed migration {version} from {earlier_label}; "
                "migration lineage recovery required"
            )
        if replacement != migration:
            raise ValueError(
                f"{later_label}: migration {version} differs from {earlier_label}: "
                f"{replacement.name} {replacement.checksum} != "
                f"{migration.name} {migration.checksum}; migration lineage recovery required"
            )
    # A release cannot fill older generated migration numbers retrospectively.
    # These can already be occupied by an explicitly authored API migration.
    for version in later.keys() - earlier.keys():
        if version <= max(earlier):
            raise ValueError(
                f"{later_label}: migration {version} retrospectively inserted below "
                f"{max(earlier)} from {earlier_label}; migration lineage recovery required"
            )


def git(repo: Path, *args: str) -> bytes:
    return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.PIPE)


def verify(candidate: Path, published: Path, pinned_tag: str) -> None:
    tags = git(published, "tag", "--list").decode().splitlines()
    baseline = semver(BASELINE_TAG)
    releases = sorted(
        (tag for tag in tags if semver(tag) is not None and semver(tag) >= baseline),
        key=semver,
    )
    if BASELINE_TAG not in releases or pinned_tag not in tags or semver(pinned_tag) is None:
        raise ValueError("published migration baseline or pinned release tag missing")
    if semver(pinned_tag) < baseline:
        raise ValueError(
            f"pinned release {pinned_tag} predates migration authority {BASELINE_TAG}; "
            "update against application main first"
        )

    def at_ref(ref: str) -> dict[int, Migration]:
        return read_history(lambda path: git(published, "show", f"{ref}:{path}"), ref)

    previous_ref = releases[0]
    previous = at_ref(previous_ref)
    for ref in releases[1:]:
        current = at_ref(ref)
        assert_preserved(previous, current, previous_ref, ref)
        previous_ref, previous = ref, current

    # Atomic publication requires main and the latest immutable tag to be
    # consistent. Detect old partial releases even when tag history is intact.
    main = at_ref("origin/main")
    if main != previous:
        raise ValueError(
            f"published main differs from {previous_ref}; migration lineage recovery required"
        )
    candidate_history = read_history(lambda path: (candidate / path).read_bytes(), "candidate")
    assert_preserved(previous, candidate_history, previous_ref, "candidate")
    assert_preserved(at_ref(pinned_tag), candidate_history, pinned_tag, "candidate")
    print(f"Verified published migration lineage {BASELINE_TAG} through {previous_ref} and candidate")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path, help="generated contracts staging root")
    parser.add_argument("published", type=Path, help="fresh clone of contracts remote with all tags")
    parser.add_argument("pinned_tag")
    args = parser.parse_args()
    try:
        verify(args.candidate, args.published, args.pinned_tag)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        print(f"Published migration lineage blocked: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
