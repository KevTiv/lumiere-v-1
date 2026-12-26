import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import load


class BenchmarkTests(unittest.TestCase):
    def test_seed_and_two_tenant_split(self):
        rows = list(load.fixture("run1", 201))
        self.assertEqual(rows, list(load.fixture("run1", 201)))
        self.assertEqual([len(x["rows"]) for _, x in rows], [100, 1, 100])
        self.assertEqual(len({line["reference"]["some"] for _, batch in rows
                              for line in batch["rows"]}), 201)

    def test_percentiles_exclude_errors(self):
        result = load.summarize([(1, None), (6, None), (7, "timeout")], 2)
        self.assertEqual(result["latency_ms"], {"p50": 1, "p95": 6, "p99": 6})
        self.assertEqual(result["timeouts"], 1)
        self.assertEqual(result["successful_requests_s"], 1)

    def test_disposable_guard(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(load.Session, "request") as get:
            with self.assertRaises(load.InvalidRun):
                load.exercise(None, [], {})
            get.assert_not_called()

    def test_refuse_unmarked_company(self):
        with patch.object(load.Session, "request",
                          side_effect=[{"data": [{"organizationId": 1}]},
                                       {"data": [{"id": 2, "name": "other"}]}]):
            with self.assertRaises(load.InvalidRun):
                load.Session(3001, "x").scope("P7-run-A")

    def test_isolation_and_replay(self):
        args = SimpleNamespace(run="run", clients=5, port=3001)
        tasks = list(load.fixture("run", 211))
        report = {}
        stores = {"a": {}, "b": {}}

        def request(session, path, body=None):
            store = stores[session.cookie]
            org = 1 if session.cookie == "a" else 2
            if body is not None:
                self.assertEqual(path, load.ROUTE)
                self.assertEqual(body[:4], [org, 3, 4, 5])
                store[body[4]["idempotency_key"]] = body[4]["rows"]
            elif path.endswith("/user-organization"):
                return {"data": [{"organizationId": org}]}
            elif path.endswith("/companies"):
                return {"data": [{"id": 3, "name": f"P7-run-{session.cookie.upper()}"}]}
            elif path.endswith("/payment-accounts"):
                return {"data": [{"companyId": 3, "accountJournalId": 4, "currencyId": 5}]}
            else:
                self.assertEqual(path, "/api/accounting/bank-statement-imports/3")
                return {
                    "imports": [{"id": i, "idempotencyKey": key, "state": "staged",
                                 "companyId": 3, "journalId": 4, "currencyId": 5,
                                 "validRows": len(batch)}
                                for i, (key, batch) in enumerate(store.items(), 1)],
                    "lines": [dict(row, importId=i) for i, batch in enumerate(store.values(), 1)
                              for row in batch],
                }

        with patch.dict(os.environ, P7_DISPOSABLE="1", P7_COOKIE_A="a", P7_COOKIE_B="b"), \
                patch.object(load.Session, "request", request):
            load.exercise(args, tasks, report)
            self.assertEqual(report["attempts"], len(tasks) + 1)
            self.assertEqual(report["status"], "staging_verified")
            session = load.Session(3001, "a")
            for mutation in ("duplicate", "missing", "amount", "foreign"):
                with self.subTest(mutation), self.assertRaises(load.InvalidRun):
                    data = session.workspace(3)
                    lines = data["lines"]
                    if mutation == "duplicate":
                        lines.append(lines[0])
                    elif mutation == "missing":
                        lines.pop()
                    elif mutation == "amount":
                        lines[0]["amount"] = 99
                    else:
                        data["imports"][0]["companyId"] = 88
                    load.verify(data, [1, 3, 4, 5], stores["a"])


if __name__ == "__main__":
    unittest.main()
