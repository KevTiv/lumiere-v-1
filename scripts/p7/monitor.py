"""Private P7 Prometheus exporter. Poll one projection worker per instance.

Usage: python3 scripts/p7/monitor.py --worker-url http://projection-worker:8096
Supply --cgroup only with the STDB container's read-only cgroup v2 directory.
Scrape /metrics. Last success measures worker status retrieval, not source progress.
"""

import argparse
import http.client
import json
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

POLL_SECONDS = 15
MAX_STATUS_BYTES = 4 * 1024 * 1024


def number(value: object) -> int:
    if type(value) is not int or not 0 <= value < 2**64:
        raise ValueError("invalid unsigned integer")
    return value


@dataclass(frozen=True)
class Cursor:
    sequence: int
    pending_since: float | None


class Progress:
    """Retain only counters and cursor state. Never export identifiers or errors."""

    def __init__(self) -> None:
        self.cursors: dict[int, Cursor] = {}
        self.commits = 0

    def observe(self, rows: list[dict], now: float) -> dict[str, int]:
        if not isinstance(rows, list):
            raise ValueError("expected worker status array")
        metrics = dict(
            organizations=len(rows),
            backlog_commits=0,
            oldest_pending_seconds=0,
            unknown_age_organizations=0,
            quarantined_organizations=0,
            stalled_organizations=0,
            error_organizations=0,
            cursor_regression_organizations=0,
        )
        cursors = {}
        delta = 0
        for row in rows:
            org = number(row["organizationId"])
            if org in cursors:
                raise ValueError("duplicate organization")
            durable = number(row["durableSequence"])
            backlog = number(row["backlogCommits"])
            if number(row["stdbHeadSequence"]) != durable + backlog:
                raise ValueError("inconsistent cursor")
            previous = self.cursors.get(org)
            since = now if backlog else None
            if previous:
                delta += max(0, durable - previous.sequence)
                metrics["cursor_regression_organizations"] += durable < previous.sequence
                if backlog and previous.sequence == durable and previous.pending_since is not None:
                    since = previous.pending_since
            cursors[org] = Cursor(durable, since)
            metrics["backlog_commits"] += backlog
            if since is not None:
                metrics["stalled_organizations"] += now - since >= 45
                age = row["oldestUnprojectedAgeSeconds"]
                if age is None:
                    metrics["unknown_age_organizations"] += 1
                else:
                    metrics["oldest_pending_seconds"] = max(metrics["oldest_pending_seconds"], number(age))
            metrics["error_organizations"] += row["lastError"] is not None
            metrics["quarantined_organizations"] += row["quarantinedSequence"] is not None
        self.cursors = cursors
        self.commits += delta
        return metrics


def memory(directory: Path | None) -> dict[str, int]:
    if directory is None:
        return {}
    try:
        current = number(int((directory / "memory.current").read_text()))
        limit = (directory / "memory.max").read_text().strip()
        metrics = dict(memory_current_bytes=current, memory_up=1)
        if limit != "max":
            metrics["memory_limit_bytes"] = number(int(limit))
        return metrics
    except (OSError, ValueError):
        return {"memory_up": 0}


def render(metrics: dict[str, int]) -> bytes:
    lines = []
    for key, value in metrics.items():
        kind = "counter" if key.endswith("_total") else "gauge"
        lines.append(f"# TYPE lumiere_p7_{key} {kind}\nlumiere_p7_{key} {value}\n")
    return "".join(lines).encode()


class Monitor:
    def __init__(self, worker_url: str, cgroup: Path | None = None):
        url = urlsplit(worker_url)
        if (
            url.scheme not in ("http", "https") or not url.hostname or url.username is not None
            or url.path not in ("", "/") or url.query or url.fragment
        ):
            raise ValueError("expected a private worker origin without credentials")
        self.host = url.hostname
        self.port = url.port
        self.connection = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
        self.cgroup = cgroup
        self.progress = Progress()
        self.last_success = 0
        self.snapshot = render(dict(status_up=0, last_success_timestamp_seconds=0))

    def get(self, path: str) -> bytes | None:
        # Never follow redirects, forward credentials, or use ambient HTTP proxies.
        conn = self.connection(self.host, self.port, timeout=3)
        try:
            conn.request("GET", path)
            with conn.getresponse() as response:
                if response.status == 200:
                    data = response.read(MAX_STATUS_BYTES + 1)
                    if len(data) <= MAX_STATUS_BYTES:
                        return data
        except (OSError, http.client.HTTPException):
            pass
        finally:
            conn.close()
        return None

    def poll(self) -> None:
        metrics = dict(
            worker_up=int(self.get("/health") is not None),
            worker_ready=int(self.get("/health/ready") is not None),
            status_up=0,
        )
        data = self.get("/status")
        if data is not None:
            try:
                metrics.update(self.progress.observe(json.loads(data), time.monotonic()))
            except (TypeError, KeyError, ValueError, RecursionError):
                pass
            else:
                metrics["status_up"] = 1
                self.last_success = int(time.time())
        metrics["last_success_timestamp_seconds"] = self.last_success
        metrics["projected_commits_total"] = self.progress.commits
        self.snapshot = render(metrics | memory(self.cgroup))

    def run(self) -> None:
        while True:
            start = time.monotonic()
            self.poll()
            time.sleep(max(0, POLL_SECONDS - (time.monotonic() - start)))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker-url", required=True)
    parser.add_argument("--cgroup", type=Path)
    parser.add_argument("--listen", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9107)
    args = parser.parse_args()
    monitor = Monitor(args.worker_url, args.cgroup)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path != "/metrics":
                self.send_error(404)
                return
            body = monitor.snapshot
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args) -> None:
            pass

    with ThreadingHTTPServer((args.listen, args.port), Handler) as server:
        threading.Thread(target=monitor.run, daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    main()
