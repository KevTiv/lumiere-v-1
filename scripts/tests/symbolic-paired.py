#!/usr/bin/env python3
"""Pair the Reports and gateway HTTP routers with local synthetic dependencies."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[2]


def build(package, *target):
    output = subprocess.check_output(
        ["cargo", "test", "--locked", "--no-run", "--message-format=json",
         "-p", package, *target],
        cwd=ROOT,
        text=True,
    )
    (binary,) = (
        row["executable"] for row in map(json.loads, output.splitlines())
        if row.get("executable") and row["profile"].get("test")
    )
    return Path(binary)


def command(binary, name):
    listing = subprocess.check_output(
        [binary, "--list", "--ignored", name], text=True, cwd=ROOT
    )
    (test,) = (line.removesuffix(": test") for line in listing.splitlines()
               if line.endswith(f"::{name}: test"))
    return [binary, "--exact", "--ignored", "--nocapture", test]


def run(directory, api, gateway):
    env = dict(
        os.environ,
        LUMIERE_TEST_PILOT_DIR=str(directory),
        LUMIERE_SYMBOLIC_EXPENSE_PILOT="true",
        LUMIERE_AI_GATEWAY_INTERNAL_SECRET="test-gateway-secret",
        LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN="report-writer",
    )
    processes = []
    try:
        for cmd in (api, gateway):
            processes.append(subprocess.Popen(cmd, cwd=ROOT, env=env))
            deadline = time.monotonic() + 75
            while True:
                status = [p.poll() for p in processes]
                if any(code not in (0, None) for code in status):
                    raise SystemExit("Paired pilot failed")
                if len(processes) == 1 and (directory / "api.port").is_file():
                    break
                if all(code == 0 for code in status) and (directory / "done").is_file():
                    return
                if time.monotonic() >= deadline:
                    raise SystemExit("Paired pilot timed out")
                time.sleep(0.05)
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-bin", type=Path, help="Prebuilt api-server lib test executable")
    parser.add_argument("--gateway-bin", type=Path, help="Prebuilt gateway test executable")
    args = parser.parse_args()
    reports = command(args.api_bin or build("api-server", "--lib"), "paired_symbolic_reports")
    harness = command(args.gateway_bin or build("ai-gateway", "--bin", "gateway"),
                      "paired_symbolic_gateway")
    with tempfile.TemporaryDirectory(prefix="symbolic-pair-") as tmp:
        run(Path(tmp), reports, harness)
