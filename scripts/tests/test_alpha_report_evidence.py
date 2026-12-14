"""Exercise the optional report-evidence CLI with temporary stand-in captures."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


VERIFIER = Path(__file__).resolve().parents[1] / "verify-release-manifest.py"
MODULES = "accounting expenses reports sales crm purchasing subscriptions products warehouse fleet".split()
SHA = "a" * 40


class ReportEvidenceTests(unittest.TestCase):
    def write(self, name, value):
        body = json.dumps(value, separators=(",", ":")).encode()
        (self.root / name).write_bytes(body)
        return {"path": name, "sha256": hashlib.sha256(body).hexdigest()}

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.release = {"origin": "https://cert.example.test", "releaseSha": SHA, "evidenceKind": "hosted"}
        self.write("served.json", self.release)
        scope = {"organizationRef": "org-a", "companyRef": "company-a", "actorRef": "reviewer-a"}
        self.index = {"schemaVersion": 1, **self.release, "scope": scope, "modules": []}
        for module in MODULES:
            manifest = self.write(f"{module}-version.json", {
                "module": module, "programKey": f"{module}-review", "version": 2, "graphHash": "1" * 64,
            })
            row = {"module": module, "programKey": f"{module}-review", "programId": f"program-{module}",
                   "versionId": f"{module}-v2", "revision": 2, "manifest": manifest}
            binding = {**self.release, "scope": scope, "businessWrites": 0, "module": module,
                       "programId": row["programId"], "versionId": row["versionId"], "manifestSha256": manifest["sha256"]}
            for kind in ("publication", "run", "reopen", "rerun", "boundary"):
                capture = {**binding, "observation": kind}
                if kind == "publication":
                    capture.update(status="published", readOnly=True, publicationId=f"publication-{module}")
                elif kind == "boundary":
                    capture.update(case="revoked", attemptedOutputId=f"{module}-output-1",
                                   httpStatus=403, returnedRows=0, sourceRefs=[])
                else:
                    sequence = 2 if kind == "rerun" else 1
                    output = self.write(f"{module}-{kind}-output.json", {"count": sequence})
                    capture.update(status="succeeded", publicationId=f"publication-{module}", readOnly=True, output=output,
                                   runId=f"{module}-run-{sequence}", outputId=f"{module}-output-{sequence}",
                                   watermark=f"snapshot-{sequence}", sourceRefs=[
                                       {"id": f"{module}-row", "version": str(sequence), "organizationRef": "org-a",
                                        "companyRef": None if module == "crm" else "company-a"},
                                   ])
                    if kind == "reopen":
                        capture["runtimeRestartRef"] = "restart-receipt"
                row[kind] = self.write(f"{module}-{kind}.json", capture)
            self.index["modules"].append(row)

    def capture(self, kind, **changes):
        row = self.index["modules"][0]
        name = row[kind]["path"]
        row[kind] = self.write(name, {**json.loads((self.root / name).read_bytes()), **changes})

    def run_check(self, expected_error=None):
        self.write("index.json", self.index)
        result = subprocess.run([sys.executable, str(VERIFIER), "--report-evidence", str(self.root / "index.json"),
                                 "--served-release", str(self.root / "served.json"), "--candidate-sha", SHA],
                                capture_output=True, text=True, check=False)
        if expected_error is None:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("Release review is still required", result.stdout)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected_error, result.stderr)

    def test_complete_revocation_and_empty_capture(self):
        self.run_check()
        row = self.index["modules"][0]
        name = row["boundary"]["path"]
        empty = json.loads((self.root / name).read_bytes())
        del empty["attemptedOutputId"]
        empty.update(case="empty", httpStatus=200, watermark="empty-source-snapshot", runId="empty-run")
        row["boundary"] = self.write(name, empty)
        self.run_check()

    def test_missing_and_duplicate_modules(self):
        fleet = self.index["modules"].pop()
        self.run_check("missing ['fleet']")
        self.index["modules"].extend([fleet, fleet])
        self.run_check("duplicate report module")

    def test_wrong_scope_and_reused_run(self):
        self.capture("rerun", scope={**self.index["scope"], "companyRef": "other"})
        self.run_check("wrong release, scope, version or observation")
        self.capture("rerun", scope=self.index["scope"], runId="accounting-run-1")
        self.run_check("duplicate run or output identity")
        self.capture("rerun", runId="accounting-run-2", sourceRefs=[{"id": "8", "version": "2", "organizationRef": "elsewhere"}])
        self.run_check("source scope mismatch")

    def test_synthetic_and_stale_served_release(self):
        self.write("served.json", {**self.release, "releaseSha": "b" * 40})
        self.run_check("does not match candidate")
        self.write("served.json", self.release)
        self.capture("run", evidenceKind="synthetic")
        self.run_check("wrong release, scope, version or observation")
        self.write("served.json", {**self.release, "evidenceKind": "synthetic"})
        self.run_check("does not match candidate")

    def test_reopen_requires_original_bytes_and_fresh_rerun_watermark(self):
        self.capture("rerun", watermark="snapshot-1")
        self.run_check("fresh source watermark")
        self.capture("rerun", watermark="snapshot-2")
        self.capture("reopen", output=self.write("another.json", {"count": 999}))
        self.run_check("reopened output or source provenance differs")

    def test_draft_tampering_and_denied_disclosure(self):
        self.capture("publication", status="draft")
        self.run_check("missing read-only publication")
        self.capture("publication", status="published")
        self.capture("boundary", returnedRows=2)
        self.run_check("boundary capture disclosed source rows")
        (self.root / "accounting-version.json").write_bytes(b"{}")
        self.run_check("manifest file checksum mismatch")


if __name__ == "__main__":
    unittest.main()
