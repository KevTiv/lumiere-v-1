"""Reproducible, disposable two-tenant bank statement staging benchmark.

Dry run: python3 scripts/p7/load.py --rows 1000
Live: add --live --run <nonce> --port 3001 --clients 5 and set P7_DISPOSABLE=1.
Use an isolated local web BFF. P7_COOKIE_A and P7_COOKIE_B must be disposable
session cookie headers for distinct single-organization users. Seed one empty
company P7-<nonce>-A and P7-<nonce>-B respectively, each with a single payment
account linked to a journal. Use a fresh topology per trial. Never posts funds.
"""

import argparse
import hashlib
import http.client
import json
import math
import os
import re
import sys
import time
from itertools import zip_longest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

ROUTE = "/api/compat/reducer/stage_bank_statement_import"
BATCH = 100


class InvalidRun(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise InvalidRun(reason)


def field(row, name):
    parts = name.split("_")
    camel = parts[0] + "".join(word.title() for word in parts[1:])
    value = row.get(name, row.get(camel))
    if isinstance(value, dict) and "some" in value:
        return value["some"]
    return value


def positive(row, name):
    value = field(row, name)
    require(str(value).isdecimal() and int(value) > 0, "missing or invalid " + name)
    return int(value)


def fixture(run, rows):
    # Alternate companies even for small runs. Spread source dates across 24 months.
    for side, count in zip("AB", [(rows + 1) // 2, rows // 2]):
        for offset in range(0, count, BATCH):
            key = f"P7-{run}-{side}-{offset}"
            lines = []
            for n in range(offset, min(offset + BATCH, count)):
                timestamp = (1704067200 + n % 731 * 86400) * 1_000_000
                lines.append({
                    "row_number": n - offset + 2,
                    "date": {"some": {"__timestamp_micros_since_unix_epoch__": timestamp}},
                    "amount": {"some": 100 + (n * 7919) % 50000},
                    "reference": {"some": f"{key}-{n}"},
                    "description": {"some": "P7 synthetic statement"},
                })
            yield side, {"file_name": {"some": key + ".csv"}, "idempotency_key": key,
                         "opening_balance": 0, "rows": lines}


@dataclass(frozen=True)
class Session:
    port: int
    cookie: str

    def request(self, path, args=None):
        # Direct literal loopback, no proxies, redirects or implicit cookies.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        try:
            headers = {"Cookie": self.cookie, "Content-Type": "application/json",
                       "Origin": f"http://127.0.0.1:{self.port}"}
            conn.request("GET" if args is None else "POST", path,
                         None if args is None else json.dumps(args), headers)
            res = conn.getresponse()
            require(200 <= res.status < 300, f"HTTP {res.status}")
            if args is None:
                return json.loads(res.read())
            res.read()
        finally:
            conn.close()

    def workspace(self, company):
        return self.request(f"/api/accounting/bank-statement-imports/{company}")

    def scope(self, label):
        memberships = self.request("/api/query/user-organization")["data"]
        require(len(memberships) == 1, "expected a single organization")
        org = positive(memberships[0], "organization_id")
        companies = self.request("/api/query/companies")["data"]
        require(len(companies) == 1 and field(companies[0], "name") == label,
                "disposable company identity mismatch")
        company = positive(companies[0], "id")
        wallets = self.request("/api/query/payment-accounts")["data"]
        require(len(wallets) == 1 and positive(wallets[0], "company_id") == company,
                "expected one company payment account")
        workspace = self.workspace(company)
        require(workspace["imports"] == [] and workspace["lines"] == [],
                "target statement workspace is not empty")
        return [org, company, positive(wallets[0], "account_journal_id"),
                positive(wallets[0], "currency_id")]


def verify(workspace, scope, batches):
    """Compare exact keys and amounts, including extras and duplicate replays."""
    imports, lines = workspace["imports"], workspace["lines"]
    require(len(imports) == len(batches), "unexpected batch count")
    ids = {}
    seen = set()
    for item in imports:
        key = field(item, "idempotency_key")
        ident = positive(item, "id")
        require(key in batches and key not in seen and ident not in ids, "unexpected batch")
        require([positive(item, x) for x in ("company_id", "journal_id", "currency_id")]
                == scope[1:], "foreign statement scope")
        require(item["state"] == "staged" and positive(item, "valid_rows") == len(batches[key]),
                "batch validation failed")
        ids[ident] = key
        seen.add(key)
    expected = {(key, line["row_number"]): (field(line, "reference"), field(line, "amount"))
                for key, batch in batches.items() for line in batch}
    for line in lines:
        ident = ids.get(positive(line, "import_id")), positive(line, "row_number")
        require(expected.pop(ident, None) == (field(line, "reference"), field(line, "amount")),
                "unexpected, duplicate or corrupted statement line")
    require(not expected, "missing statement lines")


def summarize(results, elapsed):
    latencies = sorted(ms for ms, error in results if not error)
    failures = [error for _, error in results if error]
    return {
        "attempts": len(results), "failed": len(failures), "timeouts": failures.count("timeout"),
        "elapsed_s": round(elapsed, 4), "successful_requests_s": round(len(latencies) / elapsed, 2),
        "latency_ms": {f"p{p}": round(latencies[math.ceil(len(latencies) * p / 100) - 1], 2)
                       if latencies else None for p in (50, 95, 99)},
    }


def exercise(args, batches, report):
    require(os.getenv("P7_DISPOSABLE") == "1", "set P7_DISPOSABLE=1 for disposable runs")
    sessions = {s: Session(args.port, os.environ["P7_COOKIE_" + s]) for s in "AB"}
    require(all(x.cookie.strip() for x in sessions.values())
            and sessions["A"].cookie != sessions["B"].cookie, "distinct sessions required")
    scopes = {s: sessions[s].scope(f"P7-{args.run}-{s}") for s in "AB"}
    require(scopes["A"][0] != scopes["B"][0], "organizations must differ")

    def send(task):
        side, batch = task
        start = time.monotonic()
        try:
            sessions[side].request(ROUTE, [*scopes[side], batch])
            error = None
        except TimeoutError:
            error = "timeout"
        except (OSError, InvalidRun, http.client.HTTPException):
            error = "request"
        return (time.monotonic() - start) * 1000, error

    lanes = [[task for task in batches if task[0] == side] for side in "AB"]
    tasks = [task for pair in zip_longest(*lanes) for task in pair if task]
    start = time.monotonic()
    with ThreadPoolExecutor(max_workers=args.clients) as pool:
        results = list(pool.map(send, tasks))
    results.append(send(tasks[0]))  # Exact retry after the first commit.
    report.update(summarize(results, time.monotonic() - start))
    require(not report["failed"], "staging request failures")
    for side in "AB":
        expected = {b["idempotency_key"]: b["rows"] for s, b in batches if s == side}
        verify(sessions[side].workspace(scopes[side][1]), scopes[side], expected)
    report["status"] = "staging_verified"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=int, default=1000)
    parser.add_argument("--clients", type=int, choices=[1, 5, 20], default=1)
    parser.add_argument("--run", default="sample")
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--port", type=int, default=3001)
    args = parser.parse_args()
    if not (2 <= args.rows <= 100000 and 1 <= args.port <= 65535
            and re.fullmatch("[a-z0-9]{1,24}", args.run)):
        parser.error("use 2–100000 rows, a valid port and a short lowercase alphanumeric run ID")
    batches = list(fixture(args.run, args.rows))
    digest = hashlib.sha256()
    for task in batches:
        digest.update(json.dumps(task, sort_keys=True).encode())
    report = {"fixture_sha256": digest.hexdigest(), "rows": args.rows, "clients": args.clients,
              "batches": len(batches), "status": "dry_run", "run": args.run}
    if args.live:
        try:
            exercise(args, batches, report)
        except (InvalidRun, OSError, http.client.HTTPException, LookupError, TypeError,
                ValueError, AttributeError) as exc:
            report.update(status="failed", error=str(exc) if isinstance(exc, InvalidRun)
                          else type(exc).__name__)
    print(json.dumps(report, sort_keys=True))
    return int(report["status"] == "failed")


if __name__ == "__main__":
    sys.exit(main())
