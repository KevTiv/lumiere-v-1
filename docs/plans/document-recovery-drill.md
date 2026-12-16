# Verify one coordinated document recovery point

Run [the recovery drill](../../scripts/document-recovery-drill.py) in a disposable recovery environment. It checks one organization and company per plan. It never switches application traffic, deploys, publishes a module or connects to an operator-supplied database endpoint. Verification covers the sampled records at the capture point. It cannot certify later access changes, every tenant, or a production cutover.

## Capture under one writer fence

1. Prepare two recovery identities in a controlled test company. Keep the author's working copy private. Publish one revision, withdraw that grant, then publish the next revision of the same file. Confirm an independent company reader can download the approved revision and cannot read the private file or withdrawn publication. Choose a separate, previously purged document with committed company-level purge evidence and verified local byte removal. Use test data for these probes.
2. Pause writes, scheduled jobs, releases, document cleanup and imports. Drain projection and confirm the PostgreSQL `organization_projection_watermark` matches the latest SpacetimeDB commit for the organization. Record the sequence and checksum independently. Maintain the fence through all three captures. The drill cannot establish the fence.
3. Capture the [encrypted physical SpacetimeDB backup](../railway-stdb-recovery.md). Use its `backup_id` as the recovery ID for the other stores. Keep the matching engine image digest and module revision. The physical capture supervisor can restart writers. Keep external gates in place, account for scheduled reducers, and verify the cursor again after capture.
4. Save a custom-format `pg_dump -Fc` of the full application database as `postgres.dump`, including `lumiere_platform.document_publication`. Obtain the approved database reference export from the same point. Use [the document backup procedure](document-file-management.md#capture-and-check) with the recovery ID. Include both file revisions as `document_version` references whose `recordId` is the decimal version ID.
5. Save a trusted plan and its separate SHA-256 in the recovery log. Record the captured PostgreSQL position, fence window, capture owners, complete reference counts and subsequent withdrawal and purge ledger separately. Reject mismatched watermarks or partial backups. Keep the inputs encrypted at rest and immutable. Never execute an untrusted database dump.

Stage the following files from the same capture under a read-only mount. For remotely stored document backups, stage the entire selected backup directory, preserving object keys. Do not copy deployment secrets into the runner.

```text
/bundle/plan.json
/bundle/manifest.json                  SpacetimeDB physical manifest
/bundle/data.tar.gz.age                Matching encrypted physical data
/bundle/postgres.dump
/bundle/documents/<recoveryId>/manifest.json
/bundle/documents/<recoveryId>/objects/...
```

The example shows the plan shape. Replace every placeholder with the actual value. IDs and sequence use JSON integers. Each `object` is the residency and immutable object ID, without the organization prefix or filename extension. The withdrawn and published revisions must have distinct version IDs and object keys. The purge sample must identify a separate document. Use 64 lowercase hexadecimal characters for each SHA-256. Hash the exact files including whitespace.

```json
{
  "format": "lumiere-document-drill-v1",
  "recoveryId": "20261214T130000Z-0a0b0c0d",
  "organizationId": 7,
  "companyId": 3,
  "module": "lumiere-recovery-test",
  "sequence": 140,
  "commitChecksum": "<recorded organization commit checksum>",
  "postgresSha256": "<digest of postgres.dump>",
  "stdbManifestSha256": "<digest of the physical manifest.json>",
  "snapshotSha256": "<snapshotSha256 from the document capture report>",
  "published": {
    "documentId": 21, "versionId": 32,
    "object": "eu/11111111111111111111111111111111", "sha256": "<published digest>"
  },
  "withdrawn": {
    "documentId": 21, "versionId": 31,
    "object": "eu/22222222222222222222222222222222", "sha256": "<withdrawn digest>"
  },
  "purged": {
    "documentId": 22, "versionId": 33,
    "object": "eu/33333333333333333333333333333333", "sha256": "<purged digest>"
  }
}
```

## Verify and rehearse

Use Python 3.11 or newer. Put the release's `document-blob-migrate` on a trusted absolute PATH. Supply `PLAN_SHA256` from the independent log. The default dry run verifies the plan, archive, physical manifest, PostgreSQL dump digest, document inventory, reference bindings and object bytes. It does not start services or decrypt the physical archive.

```sh
python3 scripts/document-recovery-drill.py /bundle "$PLAN_SHA256" --dry-run
```

For execution, build an offline Linux runner with the matching `api-server`, `document-blob-migrate`, digest-pinned `spacetimedb-standalone`, `age`, and compatible PostgreSQL tools (`initdb`, `postgres`, `pg_isready`, `pg_restore` and `psql`). Include required PostgreSQL extensions. Run as a non-root user in a private network namespace with only loopback, for example Docker `--network none`, without a host socket or deployment environment. Ports 3000 and 8082 must be free. Provide an empty encrypted scratch volume outside both input mounts. Allow space for both databases, recovery replay and the document store.

Mount recovery credentials read-only under `/keys`. Provide `age.key`, a **recovery-only** PKCS#8 private key `jwt.key` and matching `jwt.pub`, plus `server.token`, `author.token` and `reader.token`. These native SpacetimeDB tokens must be valid in the isolated engine for the database owner and two distinct test principals with the roles above. Never reuse production signing keys. The runner does not create users or grant privileges. The native session checks do not exercise external identity providers. Supply the actual source engine image digest in `STDB_RECOVERY_IMAGE`. The runner compares that label with the trusted manifest. The operator must independently verify the image and binary provenance.

```sh
set -eu
umask 077
set -C
python3 scripts/document-recovery-drill.py /bundle "$PLAN_SHA256" \
  --execute --scratch /scratch --keys /keys --engine-image "$STDB_RECOVERY_IMAGE" \
  > "/audit/$PLAN_SHA256.drill.json"
```

The runner restores into fresh directories, starts PostgreSQL on a private Unix socket, boots the restored module and starts the matching API on loopback. It requires a healthy readiness response. It checks both databases before and after the access probes. It verifies the projection cursor and commit checksum, both publication decisions and withdrawal status, exact private purge evidence, absence of the deleted document and version rows and absence of the purged binary and sidecar. It compares SHA-256 on all allowed reads. A reader must get an explicit 403 or 404 for both private URLs and the withdrawn grant. The purged publication and raw download must be unavailable. A missing session, server error, redirect or timeout fails the drill.

Keep the JSON evidence and process exit status together. Only exit zero with `status: verified` confirms the rehearsal. A dry run returns `preflight-only`. Failure reports include the stage. Preserve the source and reject the recovery point until the issue is reconciled. The runner normally removes its temporary files on exit. Destroy the scratch volume after every drill, including interrupted attempts.

Before any actual recovery, reconcile all post-capture writes, holds, revocations and purge records under the owning policies. A point-in-time rehearsal cannot establish that an older backup is safe to reopen. Follow the [application recovery checks](document-file-management.md#4-rehearse-application-access-and-recovery) for additional companies, imports, historical versions and receipts.

## Local regression checks

The default unit tests require Python only. The optional synthetic fixture uses local recovery tools plus `pg_dump` and `age-keygen`. It restores a temporary PostgreSQL database and document backup, extracts a synthetic encrypted physical archive, and detects tampering in each input. It exercises application and SpacetimeDB query outcomes using test responses. Full process startup requires the isolated execution above.

```sh
python3 -B scripts/tests/test_document_recovery_drill.py -v
DOCUMENT_RECOVERY_FIXTURE=1 python3 -B scripts/tests/test_document_recovery_drill.py -v
```

### Rehearsal on 14 December 2026

A separate synthetic run of `--execute` completed in 23.8 seconds inside a private Linux namespace with only loopback. It used PostgreSQL 17 with storage migration 65, a SpacetimeDB 2.8.2 development module, and the API built with contracts 0.3.197. The fixture used two test identities, two managed text revisions and a third document expired under a test clock. The retention reducer created its private purge evidence. The PostgreSQL grant and projection rows were staged to match the synthetic SpacetimeDB data. The test image label used a local engine binary digest.

The runner restored the PostgreSQL dump, the age-encrypted physical database and four managed objects with three references. It verified commit sequence 8, the corresponding checksum, three permitted file reads, five explicit denials and absence of the purged objects and rows. The timing covers this small fixture only. Production capture, projection drain, recovery credentials, image provenance and a coordinated restore of production backups remain separate checks.
