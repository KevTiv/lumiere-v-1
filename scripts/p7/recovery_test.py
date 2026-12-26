import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from recovery import LOCAL, Link, drill, verify


class ReportTests(unittest.TestCase):
    def test_both_runs_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "manifest.json"
            manifest.write_text('{"tables":[{}]}')
            scope = dict(organization_id=41, watermark=dict(sequence=5, commit_checksum="a"*64))
            coverage = dict(scope, source_rows=2, relationship_values=1, total_values=1,
                            audit_rows=1, durable_idempotency_records=1)
            (root / "coverage.json").write_text(json.dumps(coverage))
            valid = dict(scope, verified=True, restored_tables=1)
            for run in ("resume", "repeat"):
                (root / f"{run}.json").write_text(json.dumps(valid))
            self.assertEqual(verify(root, manifest, 41)["sequence"], 5)
            for change in (dict(verified=False), dict(organization_id=42),
                           dict(restored_tables=0), dict(watermark={})):
                (root / "resume.json").write_text(json.dumps(valid | change))
                with self.assertRaises(ValueError):
                    verify(root, manifest, 41)


class ConnectionTests(unittest.IsolatedAsyncioTestCase):
    async def serve(self, handler):
        server = await asyncio.start_server(handler, LOCAL, 0)
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        return server.sockets[0].getsockname()[1]

    async def test_disconnect_and_recover(self):
        async def echo(reader, writer):
            writer.write(await reader.read(4))
            await writer.drain()
            await reader.read()
            writer.close()

        link = Link(await self.serve(echo))
        port = await self.serve(link.accept)
        reader, writer = await asyncio.open_connection(LOCAL, port)
        writer.write(b"ping")
        self.assertEqual(await reader.readexactly(4), b"ping")

        async def health(request, response):
            path = (await request.readline()).split()[1]
            await request.readuntil(b"\r\n\r\n")
            status = 200
            if path == b"/health/ready":
                rx, tx = await asyncio.open_connection(LOCAL, port)
                try:
                    tx.write(b"ping")
                    if await rx.read(4) != b"ping":
                        status = 503
                except ConnectionError:
                    status = 503
                finally:
                    tx.close()
            response.write(f"HTTP/1.1 {status} Test\r\n\r\n".encode())
            await response.drain()
            response.close()

        result = await drill(link, await self.serve(health), 3)
        self.assertEqual(result["check"], "worker_readiness")
        self.assertEqual(await reader.read(), b"")
        self.assertFalse(link.offline)
        writer.close()
