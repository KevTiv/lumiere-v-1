#!/usr/bin/env python3
"""Enforce a line-count ratchet on non-generated production source files.

Prevents new oversized files (> max_new_file_lines) and prevents already-baselined
oversized files from growing beyond baseline + allowed_growth.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import sys
from typing import Iterable

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BASELINE_REL = Path("scripts/file-size-baseline.json")

SCHEMA_VERSION = 1
MAX_NEW_FILE_LINES = 800
ALLOWED_GROWTH = 25

CODE_EXTENSIONS = frozenset({
    ".rs",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".py",
    ".sh",
})

SKIP_DIRS = frozenset({
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "vendor",
    ".contracts-staging",
    ".ci",
    ".tmp",
    "__pycache__",
    ".turbo",
    "playwright-report",
    "test-results",
    ".claude",
    "bindings",
    "generated",
})

TEST_FILE_SUFFIXES = (
    "_test.rs",
    "_tests.rs",
    ".test.ts",
    ".test.tsx",
    ".test.js",
    ".test.mjs",
    ".spec.ts",
    ".spec.tsx",
)


class BaselineError(ValueError):
    """Raised when the ratchet baseline file is missing, malformed, or invalid."""


@dataclass(frozen=True)
class Baseline:
    schema_version: int
    max_new_file_lines: int
    allowed_growth: int
    files: dict[str, int]


@dataclass(frozen=True)
class Violation:
    path: str
    lines: int
    limit: int
    baseline: int | None  # None means unbaselined new/over-ceiling file

    def format_message(self, max_new_file_lines: int, allowed_growth: int) -> str:
        over = self.lines - self.limit
        if self.baseline is None:
            return (
                f"{self.path}: {self.lines} lines exceeds max_new_file_lines "
                f"({max_new_file_lines}) by {over} line(s) (unbaselined)"
            )
        return (
            f"{self.path}: {self.lines} lines exceeds baseline {self.baseline} + "
            f"{allowed_growth} = {self.limit} by {over} line(s)"
        )


@dataclass(frozen=True)
class Improvement:
    path: str
    baseline: int
    lines: int | None  # None means file was deleted or no longer scanned
    under_ceiling: bool

    def format_message(self, max_new_file_lines: int) -> str:
        if self.lines is None:
            return f"{self.path}: removed (was {self.baseline} lines)"
        delta = self.baseline - self.lines
        if self.under_ceiling:
            if delta > 0:
                return (
                    f"{self.path}: {self.baseline} -> {self.lines} lines (-{delta}, "
                    f"now <= {max_new_file_lines} ceiling and removable from baseline)"
                )
            return (
                f"{self.path}: {self.lines} lines "
                f"(now <= {max_new_file_lines} ceiling and removable from baseline; "
                f"baseline was {self.baseline})"
            )
        return f"{self.path}: {self.baseline} -> {self.lines} lines (-{delta})"


@dataclass(frozen=True)
class CheckResult:
    scanned_count: int
    violations: list[Violation]
    improvements: list[Improvement]

    @property
    def ok(self) -> bool:
        return not self.violations


def _is_int_not_bool(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_generated_filename(name: str) -> bool:
    lower = name.lower()
    return (
        "generated" in lower
        or ".generated." in lower
        or lower.endswith(".d.ts")
    )


def is_test_path(rel_posix: str, name: str) -> bool:
    if "/tests/" in rel_posix or rel_posix.startswith("tests/"):
        return True
    if name == "tests.rs":
        return True
    if name.startswith("test_"):
        return True
    return name.endswith(TEST_FILE_SUFFIXES)


def is_production_code_file(rel_posix: str) -> bool:
    """Return True if a repo-relative POSIX path is a tracked production code file."""
    path = Path(rel_posix)
    parts = path.parts
    if not parts:
        return False
    if any(part in SKIP_DIRS for part in parts[:-1]):
        return False
    if path.suffix.lower() not in CODE_EXTENSIONS:
        return False
    name = path.name
    if is_generated_filename(name):
        return False
    if is_test_path(rel_posix, name):
        return False
    return True


def count_lines(path: Path) -> int:
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        return sum(1 for _ in handle)


def scan_production_files(root: Path) -> dict[str, int]:
    """Walk root and return {rel_posix: line_count} for all production code files."""
    if not root.is_dir():
        raise FileNotFoundError(f"Repository root directory does not exist: {root}")

    counts: dict[str, int] = {}
    root_resolved = root.resolve()

    for dirpath, dirnames, filenames in os.walk(root_resolved, followlinks=False):
        # Prune skipped directories in-place and sort for deterministic traversal.
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        current_dir = Path(dirpath)
        for filename in sorted(filenames):
            full_path = current_dir / filename
            if full_path.is_symlink() or not full_path.is_file():
                continue
            rel_posix = full_path.relative_to(root_resolved).as_posix()
            if not is_production_code_file(rel_posix):
                continue
            counts[rel_posix] = count_lines(full_path)

    return dict(sorted(counts.items()))


def load_baseline(baseline_path: Path) -> Baseline:
    if not baseline_path.is_file():
        raise BaselineError(
            f"Baseline file not found: {baseline_path}. "
            "Run with --update-baseline to generate it."
        )

    try:
        raw_text = baseline_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise BaselineError(f"Failed to read baseline file {baseline_path}: {exc}") from exc

    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise BaselineError(
            f"Malformed JSON in baseline file {baseline_path}: {exc}"
        ) from exc

    if not isinstance(data, dict):
        raise BaselineError(f"Baseline file {baseline_path} must contain a JSON object")

    schema_version = data.get("schema_version")
    if not _is_int_not_bool(schema_version) or schema_version != SCHEMA_VERSION:
        raise BaselineError(
            f"Unsupported or invalid schema_version in {baseline_path}: "
            f"{schema_version!r} (expected {SCHEMA_VERSION})"
        )

    max_new = data.get("max_new_file_lines")
    if not _is_int_not_bool(max_new) or max_new <= 0:
        raise BaselineError(
            f"Invalid max_new_file_lines in {baseline_path}: {max_new!r} "
            "(expected positive integer)"
        )

    allowed_growth = data.get("allowed_growth")
    if not _is_int_not_bool(allowed_growth) or allowed_growth < 0:
        raise BaselineError(
            f"Invalid allowed_growth in {baseline_path}: {allowed_growth!r} "
            "(expected non-negative integer)"
        )

    files_raw = data.get("files")
    if not isinstance(files_raw, dict):
        raise BaselineError(
            f"Invalid 'files' mapping in {baseline_path}: expected JSON object"
        )

    files: dict[str, int] = {}
    for rel_path, line_count in files_raw.items():
        if not isinstance(rel_path, str) or not rel_path:
            raise BaselineError(
                f"Invalid file path key in {baseline_path}: {rel_path!r}"
            )
        if not _is_int_not_bool(line_count) or line_count < 0:
            raise BaselineError(
                f"Invalid line count for {rel_path!r} in {baseline_path}: "
                f"{line_count!r} (expected non-negative integer)"
            )
        files[rel_path] = line_count

    return Baseline(
        schema_version=schema_version,
        max_new_file_lines=max_new,
        allowed_growth=allowed_growth,
        files=files,
    )


def build_baseline_payload(
    counts: dict[str, int],
    *,
    max_new_file_lines: int = MAX_NEW_FILE_LINES,
    allowed_growth: int = ALLOWED_GROWTH,
) -> dict[str, object]:
    oversized = {
        rel_path: lines
        for rel_path, lines in sorted(counts.items())
        if lines > max_new_file_lines
    }
    return {
        "schema_version": SCHEMA_VERSION,
        "max_new_file_lines": max_new_file_lines,
        "allowed_growth": allowed_growth,
        "files": oversized,
    }


def write_baseline(
    baseline_path: Path,
    counts: dict[str, int],
    *,
    max_new_file_lines: int = MAX_NEW_FILE_LINES,
    allowed_growth: int = ALLOWED_GROWTH,
) -> dict[str, object]:
    payload = build_baseline_payload(
        counts,
        max_new_file_lines=max_new_file_lines,
        allowed_growth=allowed_growth,
    )
    baseline_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    baseline_path.write_text(serialized, encoding="utf-8")
    return payload


def evaluate_ratchet(counts: dict[str, int], baseline: Baseline) -> CheckResult:
    violations: list[Violation] = []
    improvements: list[Improvement] = []

    for rel_path in sorted(counts):
        lines = counts[rel_path]
        if rel_path in baseline.files:
            base_lines = baseline.files[rel_path]
            limit = base_lines + baseline.allowed_growth
            if lines > limit:
                violations.append(
                    Violation(
                        path=rel_path,
                        lines=lines,
                        limit=limit,
                        baseline=base_lines,
                    )
                )
            elif lines <= baseline.max_new_file_lines:
                improvements.append(
                    Improvement(
                        path=rel_path,
                        baseline=base_lines,
                        lines=lines,
                        under_ceiling=True,
                    )
                )
            elif lines < base_lines:
                improvements.append(
                    Improvement(
                        path=rel_path,
                        baseline=base_lines,
                        lines=lines,
                        under_ceiling=False,
                    )
                )
        elif lines > baseline.max_new_file_lines:
            violations.append(
                Violation(
                    path=rel_path,
                    lines=lines,
                    limit=baseline.max_new_file_lines,
                    baseline=None,
                )
            )

    for rel_path in sorted(baseline.files):
        if rel_path not in counts:
            improvements.append(
                Improvement(
                    path=rel_path,
                    baseline=baseline.files[rel_path],
                    lines=None,
                    under_ceiling=True,
                )
            )

    improvements.sort(key=lambda item: item.path)
    return CheckResult(
        scanned_count=len(counts),
        violations=violations,
        improvements=improvements,
    )


def parse_args(argv: Iterable[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Check or update the production source file-size ratchet baseline."
        )
    )
    parser.add_argument(
        "--update-baseline",
        action="store_true",
        help=(
            "Scan production files and rewrite the baseline JSON with every "
            "file exceeding max_new_file_lines."
        ),
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=ROOT,
        help="Repository root directory to scan (default: repo root).",
    )
    parser.add_argument(
        "--baseline",
        type=Path,
        default=None,
        help=(
            "Path to the baseline JSON file "
            "(default: <root>/scripts/file-size-baseline.json)."
        ),
    )
    parser.add_argument(
        "--max-new-file-lines",
        type=int,
        default=MAX_NEW_FILE_LINES,
        help=(
            f"Ceiling for new/unbaselined production files when writing a "
            f"baseline with --update-baseline (default: {MAX_NEW_FILE_LINES})."
        ),
    )
    parser.add_argument(
        "--allowed-growth",
        type=int,
        default=ALLOWED_GROWTH,
        help=(
            f"Allowed line growth above baseline when writing a baseline "
            f"with --update-baseline (default: {ALLOWED_GROWTH})."
        ),
    )
    return parser.parse_args(list(argv) if argv is not None else None)


def main(argv: Iterable[str] | None = None) -> int:
    args = parse_args(argv)
    root = args.root.resolve()
    baseline_path = (
        args.baseline if args.baseline is not None else root / DEFAULT_BASELINE_REL
    )

    if args.max_new_file_lines <= 0:
        print(
            f"Error: --max-new-file-lines must be positive, got {args.max_new_file_lines}",
            file=sys.stderr,
        )
        return 1
    if args.allowed_growth < 0:
        print(
            f"Error: --allowed-growth must be non-negative, got {args.allowed_growth}",
            file=sys.stderr,
        )
        return 1

    try:
        counts = scan_production_files(root)
    except OSError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    if args.update_baseline:
        payload = write_baseline(
            baseline_path,
            counts,
            max_new_file_lines=args.max_new_file_lines,
            allowed_growth=args.allowed_growth,
        )
        baselined_files = payload["files"]
        assert isinstance(baselined_files, dict)
        print(
            f"Wrote {baseline_path} with {len(baselined_files)} oversized "
            f"production file(s) (scanned {len(counts)} files; "
            f"max_new_file_lines={args.max_new_file_lines}, "
            f"allowed_growth={args.allowed_growth})."
        )
        return 0

    try:
        baseline = load_baseline(baseline_path)
    except BaselineError as exc:
        print(f"File-size ratchet error: {exc}", file=sys.stderr)
        return 1

    result = evaluate_ratchet(counts, baseline)

    if result.improvements:
        print(
            f"File-size ratchet improvements ({len(result.improvements)} file(s) "
            "shrank, dropped under ceiling, or were removed):"
        )
        for item in result.improvements:
            print(f"  - {item.format_message(baseline.max_new_file_lines)}")
        print(
            "Consider tightening the baseline with: "
            "python3 -B scripts/check-file-size-ratchet.py --update-baseline"
        )

    if result.violations:
        print(
            f"File-size ratchet failed ({len(result.violations)} violation(s)):",
            file=sys.stderr,
        )
        for violation in result.violations:
            print(
                f"  - {violation.format_message(baseline.max_new_file_lines, baseline.allowed_growth)}",
                file=sys.stderr,
            )
        print(
            "Extract logic into focused modules rather than growing oversized "
            "production files.",
            file=sys.stderr,
        )
        return 1

    print(
        f"File-size ratchet OK: scanned {result.scanned_count} production file(s), "
        f"{len(baseline.files)} baselined "
        f"(max_new_file_lines={baseline.max_new_file_lines}, "
        f"allowed_growth={baseline.allowed_growth})."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
