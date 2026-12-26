# Projection and STDB monitoring

Run one private exporter per projection worker with Python 3.12. Bind only on a trusted network. Keep the worker's raw status private because it contains error details. The exporter only serves cached aggregate metrics.

```sh
python3 scripts/p7/monitor.py --worker-url http://127.0.0.1:8096 --port 9107
```

Add `--cgroup /path/to/stdb/cgroup` with the actual STDB cgroup v2 directory mounted read-only. Without it memory metrics are absent. An unlimited cgroup has no utilization alert. Never substitute exporter memory.

Configure Prometheus to scrape job `lumiere-p7` at `127.0.0.1:9107/metrics` every 15 seconds from the same host, load alerts.yml via rule_files, and import storage-dashboard.json into Grafana with Prometheus as default. Confirm alert routing and recovery in staging by stopping the exporter for 90 seconds and restarting it. Thresholds are provisional. Follow the [C11 runbook](../../docs/C11_OPERATIONS_RUNBOOK.md) for private diagnosis.

Status freshness proves HTTP retrieval only. An idle or empty worker cannot prove source progress. Counter deltas exclude the first observation. Verify placement generation before interpreting cursor regressions. Confirm business durability through receipts and a fenced restore independently.

Run Python checks with `python3 -B -m unittest discover -s scripts/p7 -p '*_test.py'`.
