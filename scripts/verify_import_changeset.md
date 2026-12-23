# Offline changeset acceptance

Run the verifier against an authorized local JSON evidence export. Use independent deployment and source pins. Keep the export, screenshots, source identities and operator records in approved storage. The command reads one file, makes no network requests and emits only a result and phase or failure code.

```sh
python3 -I -B scripts/verify_import_changeset.py "$EVIDENCE_PACK" \
  --organization-id "$ORGANIZATION" --company-id "$COMPANY" \
  --build "$REVISION" --contract "$CONTRACT_VERSION" \
  --source-sha256 "$SOURCE_SHA256" --phase preview
```

A successful exit means the exported claims agree. Someone with access to the original records still needs to verify provenance, the role-specific screenshots, permissions and the operational release decision. A synthetic pass cannot authorize a production write. The command does not collect data, start a pilot or set a rollout flag.

## Evidence export

Use the synthetic `pack(phase)` in [test_verify_import_changeset.py](tests/test_verify_import_changeset.py) as the exact JSON shape. Do not copy fixture results into operational evidence. Collect independent snapshots for each checkpoint. The maximum file size is 8 MiB. Use positive decimal strings for native IDs, strings for money, numeric integers for counters, lowercase hex for digests and ISO calendar dates. Preserve the order of native sale facts from the serializer used by the server.

- Bind each checkpoint to the same `scope` with organization, company, exact release revision or image digest, contract version, source checksum and task request ID. Use the bare 40 or 64 hex characters for the release revision. A different source or build starts a new evidence pack.
- For `preview`, capture the ERP and harness comparisons independently, before and after counts and both journal snapshots. Compare an already posted day with a separately held draft. No selection, receipt, simulated failure or business change belongs in this phase.
- For company 4097, use the December audit baseline for document 4101. Obtain the `controls` values independently from the review, source and accounting exports. Shop counts are ordered Nyabugogo, Kicukiro, Zinia. Label counts are ordered BONES, SOSISO and WHOLE CHICKENS, WINGS, BREAST. Keep both one-franc draft overages separate from the May line overage. Include each electricity source row with its individual status. Supply a target ID and readback for every verified association. A baseline change blocks this comparison until the difference has been explained and reviewed.
- For each role include a projection of the authorized result and SHA-256 fingerprints of retained, redacted screenshots from the six surfaces. Use the same task and date range throughout. Restricted viewers return an empty object, summaries expose only totals and evidence views include details. Test an importer with restricted evidence permissions. Recheck access after reload and switching companies.
- For `link`, collect a separately approved 24 April link after the read-only review. Project the approval, verified receipt and two source links from the saved task. Hash actor identities consistently. Export the ordered ownership rows used by the server to compute the readback digest. The destination IDs, scoped business operation digest, amounts and exact readback must agree. Replay through the other surface. Record the original receipt unchanged and the second producer separately. A verified link adds two historical records, one link and one receipt, with no ledger, inventory, order, SKU or payment change.
- For `rehearsal`, use a disposable environment. Include the link evidence, denial results and a separate finance decision. Capture the changed draft revision after a concurrent edit and the reapproved debit and credit before and after the amendment. Recover the committed write after a lost response. Verify only one write and an identical receipt digest. This phase also requires the writes-paused check. Never provoke failures or edits in a live company.

The check covers the first two-date proof and baseline controls. Keep the full integration suite, role matrix, migration rehearsal, accounting owner tests and human sign-off as distinct release evidence. If counts diverge, a retry adds an effect, source proof changes or a denial leaks data, stop the affected producer, retain outstanding holds and reconcile receipts before resuming.

## Saved task cross-check

When available, include the authorized response from `GET /v1/import-tasks/:request/changeset/evidence?companyId=...` as `serverExport`. It provides task-scoped approvals, actor digests, receipt references and checked journal coverage. Use the same task-specific actor digests for the independently observed approval and receipt. The verifier compares the exact task, selection, grant, group, targets, item revisions, source checksum, row numbers and saved facts digests. A missing evidence endpoint leaves only the independent checks. The export cannot establish deployment pins, the actor's current role, replay behavior or any live before and after snapshot.
