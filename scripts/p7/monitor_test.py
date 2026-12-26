"""Run python3 -m unittest discover -s scripts/p7 -p monitor_test.py."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from monitor import Monitor, Progress, memory


def row(org=478391, sequence=2, backlog=1, age=20):
    return dict(
        organizationId=org,
        stdbHeadSequence=sequence + backlog,
        durableSequence=sequence,
        backlogCommits=backlog,
        oldestUnprojectedAgeSeconds=age,
        oldestUnprojectedAt=None,
        lastError=None,
        quarantinedSequence=None,
    )


class MonitorTest(unittest.TestCase):
    def test_idle_unknown_and_stalled(self):
        progress = Progress()
        self.assertEqual(progress.observe([], 0)["organizations"], 0)
        rows = [row(), row(2, backlog=0), row(3, age=None)]
        progress.observe(rows, 0)
        observed = progress.observe(rows, 45)
        self.assertEqual(observed["stalled_organizations"], 2)
        self.assertEqual(observed["unknown_age_organizations"], 1)
        self.assertEqual(observed["oldest_pending_seconds"], 20)
        self.assertEqual(observed["backlog_commits"], 2)
        self.assertEqual(progress.observe([row(sequence=3)], 60)["stalled_organizations"], 0)
        self.assertEqual(progress.commits, 1)
        self.assertEqual(progress.observe([row()], 70)["cursor_regression_organizations"], 1)
        self.assertEqual(progress.commits, 1)

    def test_reject_incomplete_or_inconsistent_sample_atomically(self):
        progress = Progress()
        progress.observe([row()], 0)
        for bad in ([row(), row()], [row(sequence=True)], [row() | {"backlogCommits": 99}]):
            with self.assertRaises(ValueError):
                progress.observe(bad, 1)
        self.assertEqual(progress.observe([row()], 45)["stalled_organizations"], 1)

    def test_redaction_failure_recovery(self):
        status = row() | dict(lastError="sensitive", quarantinedSequence=194273)
        monitor = Monitor("http://projection-worker:8096")
        with patch.object(monitor, "get", side_effect=[
            b"", None, json.dumps([status]).encode(),
            b"", None, None,
            b"", b"", b"invalid",
            b"", b"", b"[]",
        ]) as get, patch("monitor.time.time", side_effect=[1000, 1100]):
            monitor.poll()
            self.assertEqual([call.args[0] for call in get.call_args_list], ["/health", "/health/ready", "/status"])
            self.assertIn(b"worker_up 1", monitor.snapshot)
            self.assertIn(b"worker_ready 0", monitor.snapshot)
            self.assertIn(b"quarantined_organizations 1", monitor.snapshot)
            self.assertIn(b"error_organizations 1", monitor.snapshot)
            for private in (b"sensitive", b"194273", b"478391"):
                self.assertNotIn(private, monitor.snapshot)
            for _ in range(2):
                monitor.poll()
                self.assertIn(b"status_up 0", monitor.snapshot)
                self.assertIn(b"last_success_timestamp_seconds 1000", monitor.snapshot)
                self.assertNotIn(b"backlog_commits", monitor.snapshot)
            monitor.poll()
            self.assertIn(b"status_up 1", monitor.snapshot)
            self.assertIn(b"last_success_timestamp_seconds 1100", monitor.snapshot)
            self.assertIn(b"organizations 0", monitor.snapshot)

    def test_cgroup(self):
        self.assertEqual(memory(None), {})
        with tempfile.TemporaryDirectory() as path:
            group = Path(path)
            self.assertEqual(memory(group), {"memory_up": 0})
            (group / "memory.current").write_text("90")
            (group / "memory.max").write_text("max")
            self.assertNotIn("memory_limit_bytes", memory(group))
            (group / "memory.max").write_text("100")
            self.assertEqual(memory(group), dict(memory_up=1, memory_current_bytes=90, memory_limit_bytes=100))

    def test_reject_credentials_and_paths(self):
        for origin in ("http://user:pass@worker", "https://worker/status", "file:///etc"):
            with self.assertRaises(ValueError):
                Monitor(origin)


if __name__ == "__main__":
    unittest.main()
