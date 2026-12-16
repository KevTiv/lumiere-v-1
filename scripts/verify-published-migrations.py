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
DISPOSITION_PATH = Path(__file__).resolve().parents[1] / "docs/evidence/contract-migration-forks/lineage-disposition.json"
IR = "ir/lumiere-contract-ir-v2.json"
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


def history_fingerprint(history: dict[int, Migration]) -> str:
    entries = [list(history[version]) for version in sorted(history)]
    encoded = json.dumps(entries, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


def require_sha256(value: object, label: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise ValueError(f"{label}: expected exact SHA-256")
    return value


def verify_recovery(
    candidate: Path,
    published: Path,
    pinned_tag: str,
    releases: list[str],
    disposition: dict,
    *,
    prepare_only: bool,
    candidate_tag: str | None,
) -> None:
    """Audit the exact historical fork, then enforce one append-only successor.

    This is not permission to repair an applied alternate lineage. Publication
    stays blocked until the reviewed disposition binds the exact initial
    successor and records the explicit environment decision. Prepare-only
    verification performs the same history checks but cannot publish.
    """
    if disposition["schema_version"] != 1:
        raise ValueError("unsupported published migration disposition schema")
    known = disposition["published_releases"]
    incident_tags = sorted(known, key=semver)
    if not incident_tags or incident_tags[0] != BASELINE_TAG:
        raise ValueError("incident disposition must start with the reviewed baseline")
    if releases[: len(incident_tags)] != incident_tags:
        raise ValueError("known incident tags are missing or additional historic tags appeared")

    def at_ref(ref: str) -> dict[int, Migration]:
        return read_history(lambda path: git(published, "show", f"{ref}:{path}"), ref)

    histories = {}
    for tag in incident_tags:
        ref = f"refs/tags/{tag}"
        expected = known[tag]
        if git(published, "rev-parse", f"{ref}^{{commit}}").decode().strip() != expected["commit"]:
            raise ValueError(f"{tag}: incident tag commit changed")
        if git(published, "rev-parse", f"{ref}:{MANIFEST}").decode().strip() != expected["manifest_blob"]:
            raise ValueError(f"{tag}: incident manifest blob changed")
        history = at_ref(ref)
        if history_fingerprint(history) != require_sha256(expected["history_sha256"], tag):
            raise ValueError(f"{tag}: incident migration fingerprint changed")
        histories[tag] = history

    prefix = disposition["canonical_prefix"]
    canonical = dict(histories[prefix["base_tag"]])
    assert_preserved(histories[BASELINE_TAG], canonical, BASELINE_TAG, "canonical prefix")
    for addition in prefix["additions"]:
        version = addition["version"]
        if type(version) is not int or version <= max(canonical):
            raise ValueError("canonical prefix additions must be new ascending versions")
        canonical[version] = histories[addition["tag"]][version]
    if max(canonical) != max(max(history) for history in histories.values()):
        raise ValueError("canonical prefix must reserve all historic migration version numbers")
    if history_fingerprint(canonical) != require_sha256(prefix["history_sha256"], "canonical prefix"):
        raise ValueError("canonical prefix fingerprint changed")

    approval = disposition["recovery_approval"]
    if approval is not None:
        if (
            not isinstance(approval["authorization_reference"], str)
            or not approval["authorization_reference"].strip()
            or approval["legacy_alpha_disposition"] not in {"retired", "verified_canonical"}
            or not isinstance(approval["validation_reference"], str)
            or not approval["validation_reference"].strip()
        ):
            raise ValueError("recovery disposition lacks authorization or environment validation")
        if semver(approval["successor_tag"]) is None or semver(approval["successor_tag"]) <= semver(incident_tags[-1]):
            raise ValueError("approved successor release tag is invalid")
        require_sha256(approval["successor_history_sha256"], "approved successor history")
        require_sha256(approval["successor_schema_hash"], "approved successor schema")

    def verify_first_successor(history, read, label):
        assert_preserved(canonical, history, "canonical prefix", label)
        if max(history) <= max(canonical):
            raise ValueError(f"{label}: no forward migration for the archived branch schema")
        if approval is not None:
            if history_fingerprint(history) != approval["successor_history_sha256"]:
                raise ValueError(f"{label}: does not match approved recovery migration history")
            ir = json.loads(read(IR))
            if ir["schema_hash"] != approval["successor_schema_hash"]:
                raise ValueError(f"{label}: does not match approved recovery schema")

    successor_tags = releases[len(incident_tags) :]
    previous_ref = incident_tags[-1]
    previous = canonical
    for index, tag in enumerate(successor_tags):
        if approval is None:
            raise ValueError("a successor release exists without a recorded recovery approval")
        ref = f"refs/tags/{tag}"
        current = at_ref(ref)
        if index == 0:
            if tag != approval["successor_tag"]:
                raise ValueError("published first successor tag differs from approved recovery tag")
            verify_first_successor(current, lambda path: git(published, "show", f"{ref}:{path}"), tag)
        else:
            assert_preserved(previous, current, previous_ref, tag)
        previous_ref, previous = tag, current

    main_commit = git(published, "rev-parse", "refs/remotes/origin/main^{commit}").decode().strip()
    latest_commit = git(published, "rev-parse", f"refs/tags/{releases[-1]}^{{commit}}").decode().strip()
    if main_commit != latest_commit:
        raise ValueError("published main differs from latest immutable release commit")
    history = read_history(lambda path: (candidate / path).read_bytes(), "candidate")
    if successor_tags:
        assert_preserved(previous, history, previous_ref, "candidate")
    else:
        verify_first_successor(history, lambda path: (candidate / path).read_bytes(), "candidate")
    if pinned_tag in successor_tags:
        assert_preserved(at_ref(f"refs/tags/{pinned_tag}"), history, pinned_tag, "candidate")
    # The only historic divergence accepted here is the exact audited tags
    # above, not a general exception for the source branch's current pin.
    if not prepare_only:
        if approval is None:
            raise ValueError("canonical recovery is prepare-only: explicit recovery approval is missing")
        if candidate_tag is None or semver(candidate_tag) is None or semver(candidate_tag) <= semver(releases[-1]):
            raise ValueError("candidate release tag must be newer than every published release")
        if not successor_tags and candidate_tag != approval["successor_tag"]:
            raise ValueError("candidate release tag differs from approved recovery tag")
    mode = "Prepare-only" if prepare_only else "Approved"
    print(f"{mode} canonical migration recovery: audited {BASELINE_TAG} through {previous_ref}; "
          f"candidate {history_fingerprint(history)}")


def verify(candidate: Path, published: Path, pinned_tag: str, *, disposition=None, prepare_only=False, candidate_tag=None) -> None:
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

    if disposition is not None:
        verify_recovery(candidate, published, pinned_tag, releases, disposition, prepare_only=prepare_only, candidate_tag=candidate_tag)
        return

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
    parser.add_argument("--candidate-tag", help="exact tag to be published (required for release)")
    parser.add_argument("--prepare-only", action="store_true", help="audit a generated candidate without authorizing publication")
    args = parser.parse_args()
    try:
        disposition = json.loads(DISPOSITION_PATH.read_text())
        verify(args.candidate, args.published, args.pinned_tag, disposition=disposition, prepare_only=args.prepare_only, candidate_tag=args.candidate_tag)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        print(f"Published migration lineage blocked: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
