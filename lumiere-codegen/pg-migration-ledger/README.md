# Durable PostgreSQL migration ledger

`lumiere-codegen` used to regenerate the whole durable schema as migration 1 on
every contracts release. The api-server records each migration's checksum and
refuses to start when a released migration changes, so every schema change
invalidated every existing database.

Released migrations are now frozen here and emitted verbatim. The generator
adds one pending follow-up migration containing only what the current schema
adds on top of the released set:

- a table that is new is added whole;
- an existing table may only gain `CREATE [UNIQUE] INDEX IF NOT EXISTS` lines;
- anything else (a column, a type, a removed table or index) fails generation:
  author an explicit migration in `api-server` instead of relying on
  `CREATE TABLE IF NOT EXISTS`, which would silently do nothing on a database
  that already has the table.

An additive nullable column uses the executable ledger form
`ALTER TABLE "table" ADD COLUMN IF NOT EXISTS "column" TYPE;` beneath that
table's `-- Durable projection delta:` header. The generator recognizes only
this narrow form when reconciling the frozen ledger with the current schema;
other shape changes continue to fail closed.

`pending.version` shares the api-server migration catalog's version space
(`api-server/src/cold_tier/migrate.rs`); keep it contiguous with the authored
migrations there. When an explicit api-server migration consumes the pending
version, advance `pending` without adding that authored SQL to `released`.
After a generated release, copy the published pending file here, add it to
`released`, and advance `pending`.

## Landing a follow-up

1. Run codegen. It prints the pending file it generated and writes it to the
   staging directory.
2. Promote it in the same commit as its consumer: copy the file here, add it to
   `released` in `ledger.json`, and advance `pending`.
3. In `api-server/src/cold_tier/migrate.rs` add the `Migration` entry (a new
   change set, `Expand` phase) with
   `sql: include_str!("../../../lumiere-codegen/pg-migration-ledger/<file>.sql")`,
   and raise `durable_postgres.application_catalog_version` in
   `release-compatibility-manifest.json`. Compute the complete catalog checksum
   with `cargo run --locked -p api-server --example migration_catalog_checksum`
   and record it as `durable_postgres.application_catalog_checksum` before
   validating or committing the promotion. The release workflow recomputes the
   same checksum against the new contracts pin.
4. Extend the checked-in ledger regression with the new released SQL checksum
   and next pending version, preserving every prior checksum assertion. When
   adding tables, update the upgrade fixture's exact expected-table set too.
   Run the complete codegen unit suite and real PostgreSQL compatibility suite.

The ledger file is the single source of truth: api-server embeds it and the
contracts release republishes the same bytes, so the catalog never depends on a
contracts constant that is not pinned yet. (A constant from the pinned crate would
break every `cargo watch -w api-server` service until the release landed.)
`Dockerfile.rust` copies this directory for the same reason.

Published fork evidence is archived outside the executable ledger at
[`docs/evidence/contract-migration-forks`](../../docs/evidence/contract-migration-forks/README.md).
Never copy historical variants into this directory: released IDs and SQL
checksums must remain unique in the active application catalog.
