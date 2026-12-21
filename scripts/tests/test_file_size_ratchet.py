from __future__ import annotations

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "check-file-size-ratchet.py"

_SPEC = importlib.util.spec_from_file_location("check_file_size_ratchet", SCRIPT_PATH)
assert _SPEC is not None and _SPEC.loader is not None
ratchet = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ratchet
_SPEC.loader.exec_module(ratchet)


def _write_lines(root: Path, rel_path: str, num_lines: int, *, trailing_newline: bool = True) -> Path:
    target = root / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    if num_lines == 0:
        content = ""
    else:
        lines = [f"// line {i + 1}" for i in range(num_lines)]
        content = "\n".join(lines) + ("\n" if trailing_newline else "")
    target.write_text(content, encoding="utf-8")
    return target


def _run_main(argv: list[str]) -> tuple[int, str, str]:
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
        code = ratchet.main(argv)
    return code, stdout_buf.getvalue(), stderr_buf.getvalue()


class FileSizeRatchetClassificationTests(unittest.TestCase):
    def test_tracks_all_supported_production_extensions(self):
        for ext in (".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".sh"):
            rel = f"src/module/file{ext}"
            with self.subTest(rel=rel):
                self.assertTrue(ratchet.is_production_code_file(rel))

    def test_ignores_non_code_extensions(self):
        for rel in (
            "README.md",
            "scripts/file-size-baseline.json",
            "Cargo.toml",
            ".github/workflows/ci.yml",
            "db/schema.sql",
            "styles/main.css",
        ):
            with self.subTest(rel=rel):
                self.assertFalse(ratchet.is_production_code_file(rel))

    def test_skips_configured_directories_at_any_depth(self):
        for skip_dir in ratchet.SKIP_DIRS:
            with self.subTest(skip_dir=skip_dir):
                self.assertFalse(ratchet.is_production_code_file(f"{skip_dir}/huge.rs"))
                self.assertFalse(ratchet.is_production_code_file(f"packages/app/{skip_dir}/nested/huge.ts"))

    def test_skips_generated_files(self):
        for rel in (
            "src/schema_generated.rs",
            "src/GeneratedClient.ts",
            "frontend/src/api.generated.tsx",
            "frontend/packages/stdb/src/generated/subscription-descriptors.ts",
            "frontend/src/types/env.d.ts",
            "frontend/src/types/global.D.TS",
        ):
            with self.subTest(rel=rel):
                self.assertFalse(ratchet.is_production_code_file(rel))

        # Non-generated files with similar stems remain tracked.
        self.assertTrue(ratchet.is_production_code_file("src/generator.rs"))
        self.assertTrue(ratchet.is_production_code_file("frontend/src/types/env.ts"))

    def test_skips_test_files_and_directories(self):
        for rel in (
            "tests/integration.rs",
            "api-server/tests/routes.rs",
            "scripts/tests/helper.py",
            "api-server/src/auth_test.rs",
            "api-server/src/auth_tests.rs",
            "spacetimedb/src/accounting/tests.rs",
            "frontend/src/button.test.ts",
            "frontend/src/button.test.tsx",
            "frontend/src/util.test.js",
            "frontend/src/util.test.mjs",
            "frontend/src/flow.spec.ts",
            "frontend/src/flow.spec.tsx",
            "scripts/test_ratchet.py",
            "test_bootstrap.sh",
        ):
            with self.subTest(rel=rel):
                self.assertFalse(ratchet.is_production_code_file(rel))

        # Production files that merely contain "test" as a substring remain tracked.
        for rel in (
            "src/attestation.rs",
            "src/contest_service.ts",
            "src/latest.py",
            "my_tests_dir/service.rs",
        ):
            with self.subTest(rel=rel):
                self.assertTrue(ratchet.is_production_code_file(rel))

    def test_count_lines_edge_cases(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(ratchet.count_lines(_write_lines(root, "empty.py", 0)), 0)
            self.assertEqual(ratchet.count_lines(_write_lines(root, "one_nl.py", 1, trailing_newline=True)), 1)
            self.assertEqual(ratchet.count_lines(_write_lines(root, "one_nonl.py", 1, trailing_newline=False)), 1)
            self.assertEqual(ratchet.count_lines(_write_lines(root, "five_nonl.py", 5, trailing_newline=False)), 5)

            crlf = root / "crlf.ts"
            crlf.write_bytes(b"a\r\nb\r\nc\r\n")
            self.assertEqual(ratchet.count_lines(crlf), 3)

            non_utf8 = root / "latin.sh"
            non_utf8.write_bytes(b"echo ok\n# \xff\xfe\n")
            self.assertEqual(ratchet.count_lines(non_utf8), 2)

    def test_scan_prunes_skipped_dirs_and_ignores_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_lines(root, "src/main.rs", 10)
            _write_lines(root, "node_modules/pkg/huge.js", 5000)
            _write_lines(root, "stdb-client/src/bindings/table.rs", 5000)
            _write_lines(root, "src/tests/big_fixture.rs", 5000)
            _write_lines(root, "src/api.generated.ts", 5000)

            broken_link = root / "src" / "broken.rs"
            broken_link.symlink_to(root / "does_not_exist.rs")

            file_link = root / "src" / "linked.rs"
            file_link.symlink_to(root / "src" / "main.rs")

            counts = ratchet.scan_production_files(root)
            self.assertEqual(counts, {"src/main.rs": 10})


class FileSizeRatchetBehaviorTests(unittest.TestCase):
    def test_update_baseline_writes_sorted_deterministic_json_for_oversized_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline_path = root / "custom" / "file-size-baseline.json"

            _write_lines(root, "z/big.rs", 950)
            _write_lines(root, "a/bigger.ts", 1200)
            _write_lines(root, "m/exact_ceiling.py", 800)
            _write_lines(root, "m/over_by_one.py", 801)
            _write_lines(root, "tests/huge_test.rs", 3000)
            _write_lines(root, "target/huge.rs", 3000)
            _write_lines(root, "src/schema.generated.ts", 3000)

            code, stdout, stderr = _run_main([
                "--update-baseline",
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 0, msg=stderr)
            self.assertEqual(stderr, "")
            self.assertIn("3 oversized production file(s)", stdout)

            raw = baseline_path.read_text(encoding="utf-8")
            self.assertTrue(raw.endswith("\n"))
            data = json.loads(raw)
            self.assertEqual(
                data,
                {
                    "schema_version": 1,
                    "max_new_file_lines": 800,
                    "allowed_growth": 25,
                    "files": {
                        "a/bigger.ts": 1200,
                        "m/over_by_one.py": 801,
                        "z/big.rs": 950,
                    },
                },
            )
            self.assertEqual(
                list(data["files"].keys()),
                ["a/bigger.ts", "m/over_by_one.py", "z/big.rs"],
            )

    def test_check_passes_within_ceiling_and_allowed_growth_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_lines(root, "src/legacy.rs", 1000)
            _write_lines(root, "src/exact.ts", 800)

            # Default baseline path inside --root
            code, _, stderr = _run_main(["--update-baseline", "--root", str(root)])
            self.assertEqual(code, 0, msg=stderr)

            # Grow legacy file by exactly ALLOWED_GROWTH (25) -> still passes.
            _write_lines(root, "src/legacy.rs", 1025)
            # Add a new file right at MAX_NEW_FILE_LINES (800) -> still passes.
            _write_lines(root, "src/new_ok.py", 800)

            code, stdout, stderr = _run_main(["--root", str(root)])
            self.assertEqual(code, 0, msg=stderr)
            self.assertEqual(stderr, "")
            self.assertIn("File-size ratchet OK", stdout)
            self.assertNotIn("--update-baseline", stdout)

    def test_check_fails_on_unbaselined_file_over_ceiling(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline_path = root / "scripts" / "file-size-baseline.json"
            _write_lines(root, "src/ok.rs", 200)

            code, _, _ = _run_main([
                "--update-baseline",
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 0)

            _write_lines(root, "src/new_god_file.rs", 801)
            code, _, stderr = _run_main([
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 1)
            self.assertIn("src/new_god_file.rs", stderr)
            self.assertIn("801 lines exceeds max_new_file_lines (800)", stderr)
            self.assertIn("unbaselined", stderr)

    def test_check_fails_on_baselined_file_growing_beyond_slack(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline_path = root / "baseline.json"
            _write_lines(root, "src/legacy.rs", 1000)

            code, _, _ = _run_main([
                "--update-baseline",
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 0)

            # Exceed baseline (1000) + allowed_growth (25) by 1 line -> fails.
            _write_lines(root, "src/legacy.rs", 1026)
            code, _, stderr = _run_main([
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 1)
            self.assertIn("src/legacy.rs", stderr)
            self.assertIn("1026 lines exceeds baseline 1000 + 25 = 1025", stderr)

    def test_check_reports_shrunk_under_ceiling_and_removed_files_without_failing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline_path = root / "baseline.json"
            _write_lines(root, "src/shrank.rs", 1100)
            _write_lines(root, "src/dropped_under.ts", 900)
            _write_lines(root, "src/deleted.py", 950)

            code, _, _ = _run_main([
                "--update-baseline",
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 0)

            _write_lines(root, "src/shrank.rs", 1040)
            _write_lines(root, "src/dropped_under.ts", 750)
            (root / "src" / "deleted.py").unlink()

            code, stdout, stderr = _run_main([
                "--root",
                str(root),
                "--baseline",
                str(baseline_path),
            ])
            self.assertEqual(code, 0, msg=stderr)
            self.assertEqual(stderr, "")
            self.assertIn("src/shrank.rs: 1100 -> 1040 lines (-60)", stdout)
            self.assertIn("src/dropped_under.ts: 900 -> 750 lines (-150, now <= 800 ceiling", stdout)
            self.assertIn("src/deleted.py: removed (was 950 lines)", stdout)
            self.assertIn("--update-baseline", stdout)
            self.assertIn("File-size ratchet OK", stdout)

    def test_check_fails_when_baseline_missing_or_malformed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_lines(root, "src/ok.rs", 50)

            # Missing baseline
            missing = root / "missing.json"
            code, _, stderr = _run_main(["--root", str(root), "--baseline", str(missing)])
            self.assertEqual(code, 1)
            self.assertIn("Baseline file not found", stderr)

            # Malformed JSON
            malformed = root / "malformed.json"
            malformed.write_text("{not json", encoding="utf-8")
            code, _, stderr = _run_main(["--root", str(root), "--baseline", str(malformed)])
            self.assertEqual(code, 1)
            self.assertIn("Malformed JSON", stderr)

            # Invalid schema variants
            bad_payloads = [
                [],
                {"schema_version": 2, "max_new_file_lines": 800, "allowed_growth": 25, "files": {}},
                {"schema_version": True, "max_new_file_lines": 800, "allowed_growth": 25, "files": {}},
                {"schema_version": 1, "max_new_file_lines": 0, "allowed_growth": 25, "files": {}},
                {"schema_version": 1, "max_new_file_lines": 800, "allowed_growth": -1, "files": {}},
                {"schema_version": 1, "max_new_file_lines": 800, "allowed_growth": 25, "files": []},
                {"schema_version": 1, "max_new_file_lines": 800, "allowed_growth": 25, "files": {"a.rs": True}},
                {"schema_version": 1, "max_new_file_lines": 800, "allowed_growth": 25, "files": {"a.rs": -5}},
            ]
            for idx, payload in enumerate(bad_payloads):
                bad_path = root / f"bad_{idx}.json"
                bad_path.write_text(json.dumps(payload), encoding="utf-8")
                with self.subTest(idx=idx, payload=payload):
                    code, _, stderr = _run_main(["--root", str(root), "--baseline", str(bad_path)])
                    self.assertEqual(code, 1)
                    self.assertIn("File-size ratchet error", stderr)

    def test_cli_subprocess_invocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline_path = root / "baseline.json"
            _write_lines(root, "src/app.ts", 850)

            update = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT_PATH),
                    "--update-baseline",
                    "--root",
                    str(root),
                    "--baseline",
                    str(baseline_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(update.returncode, 0, msg=update.stderr)

            check = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(SCRIPT_PATH),
                    "--root",
                    str(root),
                    "--baseline",
                    str(baseline_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(check.returncode, 0, msg=check.stderr)
            self.assertIn("File-size ratchet OK", check.stdout)


class CiWorkflowWiringTests(unittest.TestCase):
    def test_ci_scope_job_runs_file_size_ratchet_after_retired_skill_check(self):
        ci_text = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        retired_step = "run: python3 -B scripts/check-retired-skill-steps.py"
        ratchet_step = "run: python3 -B scripts/check-file-size-ratchet.py"
        self.assertIn(retired_step, ci_text)
        self.assertIn(ratchet_step, ci_text)
        retired_idx = ci_text.index(retired_step)
        ratchet_idx = ci_text.index(ratchet_step)
        setup_node_idx = ci_text.index("- uses: actions/setup-node@v4", retired_idx)
        self.assertLess(retired_idx, ratchet_idx)
        self.assertLess(ratchet_idx, setup_node_idx)


if __name__ == "__main__":
    unittest.main()
