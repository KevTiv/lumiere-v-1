"""Private API-to-worker transport. Compression must not change an import decision."""
import gzip
import json
import subprocess
import sys
import unittest
from unittest import mock

from test_import_task_prepare import SCRIPT, module, source


def worker(csv, *args):
    payload = {"mode": "prepare_import", "files": [source("contacts.csv", csv)]}
    return subprocess.run([sys.executable, "-B", "-I", str(SCRIPT), *args],
                          input=json.dumps(payload).encode(), capture_output=True, timeout=30, check=False)


class ImportTransportTests(unittest.TestCase):
    def test_negotiation_keeps_small_output_and_error_protocol(self):
        csv = "name,email\nZoé,zoe@example.test\n"
        plain, negotiated = worker(csv), worker(csv, "--accept-gzip")
        self.assertEqual(plain.returncode, 0)
        self.assertEqual(negotiated.returncode, 0)
        self.assertEqual(negotiated.stdout, plain.stdout)
        self.assertEqual(json.loads(negotiated.stdout)["datasets"][0]["items"][0]["label"], "Zoé")
        invalid = worker("", "--accept-gzip")
        self.assertNotEqual(invalid.returncode, 0)
        self.assertEqual(set(json.loads(invalid.stdout)), {"error"})

    def test_incremental_hash_is_the_original_canonical_fingerprint(self):
        datasets = [{"items": [{"label": 'Étage "A"\n', "source": {"row": 2}}], "format": "v1"},
                    {"items": [{"source": {"row": 4}, "label": "北"}], "format": "v1"}]
        coverage = {"version": 1, "complete": True, "files": [{"worksheet": None}]}
        for batches in ([], datasets[:1], datasets):
            self.assertEqual(module.review_fingerprint(batches, coverage),
                             module.rules.fingerprint({"datasets": batches, "coverage": coverage}))

    def test_wire_and_expansion_limits_are_independent(self):
        payload = {"datasets": [{"label": "x" * 2048}]}
        with mock.patch.object(module, "MAX_OUTPUT_BYTES", 100):
            with self.assertRaises(module.PreparationError):
                module.encode_reply(payload, accept_gzip=False)
            packed = module.encode_reply(payload, accept_gzip=True)
            self.assertEqual(json.loads(gzip.decompress(packed)), payload)
            with mock.patch.object(module, "MAX_OUTPUT_BYTES", len(packed) - 1), self.assertRaises(module.PreparationError):
                module.encode_reply(payload, accept_gzip=True)
            with mock.patch.object(module, "MAX_DECODED_BYTES", 103), self.assertRaises(module.PreparationError):
                module.encode_reply(payload, accept_gzip=True)
        for key in ("MAX_DECODED_BYTES", "MAX_DATASET_BYTES", "MAX_DATASETS"):
            with self.subTest(key=key), mock.patch.object(module, key, 1), self.assertRaises(module.PreparationError):
                module.review_fingerprint(payload["datasets"] * 2, {})

    def test_narrow_row_limit_including_header_is_not_truncated(self):
        reply = worker("name,email\n" + "Alice,alice@example.test\n" * 24_999, "--accept-gzip")
        self.assertEqual(reply.returncode, 0, reply.stdout[:200])
        self.assertLessEqual(len(reply.stdout), module.MAX_OUTPUT_BYTES)
        expanded = gzip.decompress(reply.stdout)
        self.assertLessEqual(len(expanded), module.MAX_DECODED_BYTES)
        result = json.loads(expanded)
        self.assertEqual(result["coverage"]["files"][0]["recordCount"], 25_000)
        self.assertEqual([len(dataset["items"]) for dataset in result["datasets"]], [1000] * 24 + [999])
        rows = [item["source"]["row"] for dataset in result["datasets"] for item in dataset["items"]]
        self.assertEqual(rows, list(range(2, 25_001)))


if __name__ == "__main__":
    unittest.main()
