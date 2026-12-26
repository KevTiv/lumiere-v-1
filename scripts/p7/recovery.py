"""Verify C7 reports or simulate PostgreSQL loss on a private test connection."""
import argparse
import asyncio
import json
import re
import sys
import time
from pathlib import Path

LOCAL = "127.0.0.1"


def verify(directory: Path, manifest: Path, organization: int) -> dict:
    """Check each run independently, including a failed resume followed by success."""
    tables = json.loads(manifest.read_text())["tables"]
    coverage = json.loads((directory / "coverage.json").read_text())
    mark = coverage["watermark"]
    if not (tables and organization > 0 and coverage["organization_id"] == organization
            and type(mark["sequence"]) is int and mark["sequence"] > 0
            and re.fullmatch("[0-9a-fA-F]{64}", mark["commit_checksum"])):
        raise ValueError("invalid coverage or watermark")
    for field in ("source_rows", "relationship_values", "total_values", "audit_rows",
                  "durable_idempotency_records"):
        if type(coverage[field]) is not int or coverage[field] <= 0:
            raise ValueError(f"missing C7 coverage for {field}")
    for name in ("resume", "repeat"):
        report = json.loads((directory / f"{name}.json").read_text())
        if not (report["verified"] is True and report["organization_id"] == organization
                and report["watermark"] == mark
                and type(report["restored_tables"]) is int
                and report["restored_tables"] == len(tables)):
            raise ValueError(f"inconsistent C7 {name} report")
    return {"check": "c7_reports", "tables": len(tables), "sequence": mark["sequence"]}


class Link:
    """Only disrupt connections voluntarily routed through this loopback listener."""
    def __init__(self, source_port: int):
        self.port = source_port
        self.offline = False
        self.active = set()
        self.responses = 0

    async def accept(self, reader, writer):
        peer = None
        tasks = []
        self.active.add(writer)
        try:
            if self.offline:
                return
            upstream, peer = await asyncio.wait_for(
                asyncio.open_connection(LOCAL, self.port), 3)
            if self.offline or writer.is_closing():
                return
            tasks = [asyncio.create_task(self.pump(reader, peer, False)),
                     asyncio.create_task(self.pump(upstream, writer, True))]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        except (OSError, TimeoutError):
            return
        finally:
            self.active.discard(writer)
            writer.close()
            if peer:
                peer.close()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def pump(self, reader, writer, response):
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
            if response:
                self.responses += 1

    def disconnect(self):
        self.offline = True
        for writer in self.active:
            writer.close()


async def probe(port: int, path: str) -> int:
    async with asyncio.timeout(3):
        reader, writer = await asyncio.open_connection(LOCAL, port)
        try:
            writer.write(f"GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".encode())
            await writer.drain()
            line = await reader.readline()
            if not line.startswith(b"HTTP/1."):
                raise ValueError("invalid worker response")
            return int(line.split()[1])
        finally:
            writer.close()


async def drill(link: Link, worker_port: int, timeout: int) -> dict:
    async def wait_ready(expected, baseline):
        async with asyncio.timeout(timeout):
            while True:
                if await probe(worker_port, "/health") != 200:
                    raise ValueError("worker lost liveness")
                status = await probe(worker_port, "/health/ready")
                if status == expected and (link.offline or link.responses > baseline):
                    return
                await asyncio.sleep(0.5)

    await wait_ready(200, 0)
    if not link.active:
        raise ValueError("no test connection to interrupt")
    start = time.monotonic()
    link.disconnect()
    try:
        await wait_ready(503, 0)
    finally:
        link.offline = False
    restored = time.monotonic()
    await wait_ready(200, link.responses)
    return {"check": "worker_readiness", "detection_seconds": restored - start,
            "recovery_seconds": time.monotonic() - restored}


async def run(args):
    ports = (args.pg_port, args.proxy_port, args.worker_port)
    if len(set(ports)) != 3 or not all(1024 <= p <= 65535 for p in ports):
        raise ValueError("provide distinct unprivileged ports")
    if not 1 <= args.timeout <= 600:
        raise ValueError("invalid timeout")
    link = Link(args.pg_port)
    async with await asyncio.start_server(link.accept, LOCAL, args.proxy_port):
        print("Test proxy listening. Start the disposable worker now.", file=sys.stderr)
        print("When ready, press Enter to inject outage.", file=sys.stderr)
        ready = asyncio.Event()
        loop = asyncio.get_running_loop()
        loop.add_reader(sys.stdin, ready.set)
        try:
            await ready.wait()
            if sys.stdin.readline() != "\n":
                raise ValueError("interactive confirmation required")
        finally:
            loop.remove_reader(sys.stdin)
        result = await drill(link, args.worker_port, args.timeout)
        print(json.dumps(result), flush=True)
        print("Stop the disposable worker, then interrupt the proxy.", file=sys.stderr)
        await asyncio.Event().wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    check = modes.add_parser("verify")
    check.add_argument("directory", type=Path)
    check.add_argument("manifest", type=Path)
    check.add_argument("organization", type=int)
    fault = modes.add_parser("outage")
    fault.add_argument("--disposable", action="store_true", required=True)
    fault.add_argument("--pg-port", type=int, required=True)
    fault.add_argument("--proxy-port", type=int, default=15432)
    fault.add_argument("--worker-port", type=int, default=8096)
    fault.add_argument("--timeout", type=int, default=90)
    args = parser.parse_args()
    try:
        if args.mode == "verify":
            print(json.dumps(verify(args.directory, args.manifest, args.organization)))
        else:
            asyncio.run(run(args))
    except (ValueError, KeyError, TypeError, OSError, EOFError, IndexError) as error:
        sys.exit(f"P7 {args.mode} failed ({type(error).__name__})")
