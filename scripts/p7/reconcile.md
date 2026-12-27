# P7.2 · Verify a frozen POS working set

This offline operator checks one **disposable, fenced organization** with a known fixture. It leaves strict C7 reconstruction checks unchanged. It covers the current POS aggregate only. A passing result says nothing about other tables, unseen commits, active tenants or external side effects.

## Capture

1. Build an independent fixture oracle from the test inputs and observed commit receipts. Include every expected current order, line and payment for the entire organization, across companies. Use PostgreSQL column names and JSON types as emitted by PostgreSQL's `to_jsonb`. Include the latest upsert sequence per live key. For each root intended to be absent, supply its known pre-transfer checksum from Rust `pg_codec::checksum_for`. Never derive the oracle by copying the PostgreSQL export or the observed hot set. Use a fresh fixture with no previous hydration cycles or retained historical transfers.
2. Hold an external organization fence across all reads, including projection, finalization and hydration. Confirm the head and durable sequence agree. Record the pinned placement generation, policy and contracts versions, fence identity, organization, watermark and commit checksum before reading. The caller must enforce the fence. This tool cannot authenticate captures or acquire a fence.
3. Export PostgreSQL evidence with the drill's read-only connection and actual **organization ID**. Run `psql -XqAt -v ON_ERROR_STOP=1 -v org="$ORG_ID" -f scripts/p7/reconcile.sql > pg.json`. Use a private temporary directory and discard the snapshots after verification.
4. Capture all three STDB tables scoped to the organization. The test harness must normalize full row images through the pinned codecs to the same representation as PostgreSQL. Recheck the markers before releasing the fence. A missing codec, incomplete read or unproven fence must abort capture.
5. Run `python3 scripts/p7/reconcile.py oracle.json pg.json capture.json`. Exit 0 means matching evidence, 1 means mismatch, 2 means inconclusive and 3 means invalid evidence. Preserve only the resulting aggregate JSON. Retry inconclusive captures from the beginning. Never skip or edit a ledger entry.

[reconcile_test.py](reconcile_test.py) contains a runnable example of all three documents, with synthetic checksum values for testing. Run `python3 scripts/p7/reconcile_test.py` for the CLI tests. Each document is bounded at 32 MiB. This is a small drill, not a bulk reconciliation job.

The transfer ledger records root proofs. For absent children this check requires a complete independent fixture image, an exact current PostgreSQL image and covered latest upsert, plus a matching finalized root. It does not infer a historical per-child transfer receipt. A separate live STDB capture adapter and full lifecycle support are still needed before automated rollout gating.
