"""Small executable example of the fenced POS evidence format."""

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


def example():
    marker = dict(organization_id=42, placement_generation=1, policy_version="p1",
                  contract_version="c1", watermark=10, commit_checksum="a" * 64,
                  fence_id="disposable-run-1", fenced=True)
    order = dict(organization_id=42, company_id=9, id=1, archive_version=2, total=100)
    rows = dict(pos_order=[order, dict(order, id=2)],
                pos_order_line=[dict(organization_id=42, order_id=1, id=3)],
                pos_payment=[dict(organization_id=42, order_id=1, id=4)])
    changes = [dict(table_name=table, row_identity_json=dict(id=row["id"]),
                    change_kind="upsert", commit_sequence=9)
               for table, records in rows.items() for row in records]
    proof = dict(payload_checksum="c" * 64)
    oracle = dict(marker=marker, rows=rows, changes=changes, archived=[dict(proof, id=1)])
    transfer = dict(proof, organization_id=42, resource="pos_order", row_id=1,
                    archive_version=2, pg_transferred_at="2026-01-01T00:00:00+00:00",
                    stdb_finalized_at="2026-01-01T00:00:01+00:00")
    pg = dict(organization_id=42, watermark=10, commit_checksum="a" * 64, changes=changes,
              rows=rows, cold=[dict(order, **proof)], transfers=[transfer])
    capture = dict(before=marker, after=copy.deepcopy(marker),
                   rows=dict(pos_order=[dict(order, id=2)], pos_order_line=[], pos_payment=[]))
    return copy.deepcopy(oracle), copy.deepcopy(pg), copy.deepcopy(capture)


class ReconcileTests(unittest.TestCase):
    def run_case(self, inputs, code):
        with tempfile.TemporaryDirectory() as tmp:
            args = [sys.executable, str(Path(__file__).with_name("reconcile.py"))]
            for i, doc in enumerate(inputs):
                path = Path(tmp) / str(i)
                path.write_text(json.dumps(doc))
                args.append(str(path))
            result = subprocess.run(args, capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, code, result.stderr + result.stdout)
        self.assertNotIn("disposable-run-1", result.stdout)
        return json.loads(result.stdout)

    def test_exact_images_and_covered_children(self):
        report = self.run_case(example(), 0)
        self.assertEqual(report["tables"]["pos_order"], dict(expected=2, resident=1, archived=1))
        self.assertEqual(report["tables"]["pos_payment"]["archived"], 1)

    def test_mismatch(self):
        for path, replacement in [
            ((1, "cold", 0, "total"), 101),
            ((1, "transfers"), []),
            ((1, "transfers", 0, "stdb_finalized_at"), None),
            ((1, "transfers", 0, "archive_version"), 1),
            ((1, "transfers", 0, "payload_checksum"), "d" * 64),
            ((1, "transfers", 0, "organization_id"), 43),
            ((1, "rows", "pos_order_line"), []),
            ((1, "changes", 2, "commit_sequence"), 11),
            ((2, "rows", "pos_order", 0, "id"), 1),
            ((2, "rows", "pos_order", 0, "total"), 110),
            ((2, "rows", "pos_order", 0, "company_id"), 8),
            ((2, "rows", "pos_order_line"), [dict(id=3, organization_id=42, order_id=1)]),
        ]:
            with self.subTest(path=path):
                data = example()
                target = data
                for field in path[:-1]:
                    target = target[field]
                target[path[-1]] = replacement
                self.run_case(data, 1)

    def test_moving_capture(self):
        data = example()
        data[2]["after"]["watermark"] += 1
        self.run_case(data, 2)

    def test_missing_evidence(self):
        data = example()
        del data[1]["changes"]
        self.run_case(data, 3)


if __name__ == "__main__":
    unittest.main()
