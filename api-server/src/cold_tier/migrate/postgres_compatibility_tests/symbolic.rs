//! Exercise generated DDL before assigning a release identity.
//! Run with C4_TEST_PG=1, CONTRACTS_STAGING_DIR set to freshly generated local
//! artifacts, a disposable PostgreSQL server and --ignored. Never record the
//! candidate as a released migration in the application's history.

use super::work_programs::{seed_work_rows, snapshots, WORK_TABLES};
use super::*;
use crate::cold_tier::migrate::migration_catalog_checksum;
use std::path::PathBuf;

const TABLES: [&str; 4] = [
    "ai_symbolic_endpoint",
    "ai_symbolic_grant",
    "ai_symbolic_proposal",
    "ai_symbolic_run",
];

const DEPLOYED_CATALOG_VERSION: usize = 67;
const DEPLOYED_CATALOG_1_TO_67_CHECKSUM: &str =
    "sha256:0380ed81d7abba914e8941d50bae23fa427e98981d3f5b73c88fa7b78f30c559";
const FROZEN_BASELINE_CHECKSUM: &str =
    "sha256:5598834cc650011744abb9b9ad090e6ba09bfc824bc6d853f89f34930ef8d9ab";

const EXPECTED_INDEXES: [(&str, bool); 12] = [
    ("ai_symbolic_endpoint_organization_id", false),
    ("ai_symbolic_endpoint_scope_key", true),
    ("ai_symbolic_grant_grant_digest", true),
    ("ai_symbolic_grant_organization_id", false),
    ("ai_symbolic_grant_scope_key", true),
    ("ai_symbolic_proposal_organization_id", false),
    ("ai_symbolic_proposal_request_key", true),
    ("ai_symbolic_run_observation", true),
    ("ai_symbolic_run_organization_id", false),
    ("ai_symbolic_run_program_version_id", false),
    ("ai_symbolic_run_request_key", true),
    ("ai_symbolic_run_run_id", true),
];

#[test]
fn symbolic_staged_catalog_preserves_deployed_1_through_67_checksums() {
    assert!(
        MIGRATIONS.len() >= DEPLOYED_CATALOG_VERSION,
        "deployed catalog prefix 1..=67 must remain intact"
    );
    let prefix = &MIGRATIONS[..DEPLOYED_CATALOG_VERSION];
    assert_eq!(prefix[0].version, 1);
    assert_eq!(migration_checksum(prefix[0].sql), FROZEN_BASELINE_CHECKSUM);
    assert_eq!(prefix[DEPLOYED_CATALOG_VERSION - 1].version, 67);
    assert_eq!(
        prefix[DEPLOYED_CATALOG_VERSION - 1].name,
        "document_reviewers"
    );
    assert_eq!(
        migration_catalog_checksum(prefix),
        DEPLOYED_CATALOG_1_TO_67_CHECKSUM,
        "applied catalog 1..=67 checksum must not drift"
    );
    for migration in prefix {
        for table in TABLES {
            assert!(
                !migration.sql.contains(table),
                "deployed migration {} ({}) must not contain unreleased symbolic table {table}",
                migration.version,
                migration.name
            );
        }
    }
}

fn staged_delta() -> Result<String> {
    let dir = PathBuf::from(std::env::var("CONTRACTS_STAGING_DIR")?);
    // Authored application migrations and other branches may have consumed the
    // generator's pending number. Never treat a staging label as an allocation.
    let manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(
        dir.join("manifests/durable-pg-schema-manifest.json"),
    )?)?;
    let mut pending = manifest["migrations"]
        .as_array()
        .context("missing generated migration list")?
        .iter()
        .filter(|migration| migration["state"] == "pending");
    let candidate = pending.next().context("no pending DDL")?;
    ensure!(pending.next().is_none(), "multiple pending DDL candidates");
    let version = candidate["version"]
        .as_u64()
        .context("missing staging label")?;
    let name = format!("{version:04}_durable_projection_delta");
    let file = format!("manifests/pg_ddl/migrations/{name}.sql");
    ensure!(candidate["name"] == name && candidate["sql_file"] == file);
    let sql = std::fs::read_to_string(dir.join(file))?;
    ensure!(candidate["checksum"] == migration_checksum(&sql));
    let (header, body) = sql.split_once("\n\n").context("missing delta header")?;
    ensure!(header
        .lines()
        .any(|line| line == format!("-- Migration version: {version}")));
    ensure!(header
        .lines()
        .any(|line| line == format!("-- Migration name: {name}")));
    ensure!(header.ends_with(&format!("-- Body checksum: {}", migration_checksum(body))));
    ensure!(
        body.matches("CREATE TABLE IF NOT EXISTS ").count() == TABLES.len(),
        "staged symbolic delta must create exactly the {} new symbolic tables",
        TABLES.len()
    );
    let lower_body = body.to_ascii_lowercase();
    ensure!(
        !lower_body.contains("alter table") && !lower_body.contains("drop table"),
        "staged symbolic delta must be strictly additive with no ALTER/DROP TABLE statements"
    );
    for table in TABLES {
        ensure!(
            body.contains(&format!("CREATE TABLE IF NOT EXISTS \"{table}\" (")),
            "missing {table}"
        );
        ensure!(
            body.contains(&format!("CONSTRAINT \"{table}_pkey\" PRIMARY KEY (\"id\")")),
            "missing primary key constraint for {table}"
        );
    }
    for (index_name, unique) in EXPECTED_INDEXES {
        let prefix = if unique {
            "CREATE UNIQUE INDEX IF NOT EXISTS"
        } else {
            "CREATE INDEX IF NOT EXISTS"
        };
        ensure!(
            body.contains(&format!("{prefix} \"{index_name}\" ON ")),
            "missing expected index {index_name} (unique={unique})"
        );
    }
    Ok(sql)
}

#[tokio::test]
#[ignore = "requires a trusted local codegen staging directory and disposable PostgreSQL"]
async fn symbolic_staged_upgrade_preserves_work_and_private_receipts() -> Result<()> {
    ensure!(std::env::var("C4_TEST_PG").as_deref() == Ok("1"));
    let sql = staged_delta()?;
    let mut config = pg_pool::PgConfig::from_env()?;
    ensure!(
        matches!(config.host.as_str(), "127.0.0.1" | "localhost" | "::1")
            || config.host.starts_with('/')
    );
    let admin = admin_pool(&config)?;
    config.database = unique_database_name()?;
    create_database(&admin, &config.database, &config.user).await?;
    let result = exercise_upgrade(&config, &sql).await;
    let cleanup = drop_database(&admin, &config.database).await;
    result?;
    cleanup
}

async fn exercise_upgrade(config: &pg_pool::PgConfig, sql: &str) -> Result<()> {
    let pool = pg_pool::build_pool(config)?;
    ensure_schema(&pool).await?;
    let history = applied_migration_history(&pool).await?;
    ensure!(history.len() == MIGRATIONS.len());
    seed_work_rows(&pool).await?;
    let originals = snapshots(&pool, &WORK_TABLES).await?;
    ensure!(originals.len() == 8);
    for table in TABLES {
        ensure!(
            !relation_exists(&pool, table).await?,
            "{table} is already released"
        );
    }

    // Existing tenant-owned rows include a maximum u64 version ID. Preserve
    // this exact reference through the acceptance, cancellation and restart.
    let client = pool.get().await?;
    client.batch_execute(sql).await?;
    client.batch_execute(r#"
        INSERT INTO ai_symbolic_endpoint
            (id,scope_key,organization_id,company_id,endpoint_id,issuer,audience,client_id,
             placement_generation,valid_until_unix,zero_retention,enabled,revision,updated_at)
        VALUES (11,'scope-1',8001,9001,'local','https://issuer.invalid','urn:test','test',2,1,true,false,5,7),
               (21,'scope-2',8002,9002,'local','https://issuer.invalid','urn:test','test',2,1,true,false,5,7);
        INSERT INTO ai_symbolic_grant
            (id,scope_key,grant_digest,organization_id,company_id,owner_identity,endpoint_row_id,
             endpoint_revision,revision,expires_at_unix,revoked,updated_at)
        VALUES (12,'actor-1',repeat('1',64),8001,9001,decode(repeat('11',32),'hex'),11,4,3,1,true,7);
        INSERT INTO ai_symbolic_proposal
            (id,request_key,request_digest,organization_id,company_id,owner_identity,
             grant_id,grant_revision,grant_digest,client_id,design_json,status,program_version_id,created_at,updated_at)
        VALUES (13,'design-1',repeat('2',64),8001,9001,decode(repeat('11',32),'hex'),
                12,2,repeat('3',64),'test','{}','accepted',18446744073709551615,2,3);
        INSERT INTO ai_agent_run
            (id,organization_id,company_id,skill_id,agent_id,run_key,status,inputs_json,
             action_draft_ids,step_count,tokens_used,triggered_by_hex,started_at,create_date,write_date)
        VALUES (14,8001,9001,1,1,'run-1','cancelled','{}','[]',0,0,repeat('11',32),4,4,5);
        INSERT INTO ai_symbolic_run
            (id,organization_id,company_id,owner_identity,request_key,run_id,program_version_id,
             proposal_id,manifest_sha_256,design_sha_256,request_sha_256,month,timezone,nonce,observation,
             placement_generation,authorization_revision,privacy_revision,expires_at_unix,state,pending,created_at,updated_at)
        VALUES (15,8001,9001,decode(repeat('11',32),'hex'),'reservation-1',14,18446744073709551615,
                13,repeat('e',64),repeat('4',64),repeat('5',64),'2026-01','UTC','nonce-1','observation-1',
                2,1,1,1,'cancelled',false,4,5);
    "#).await?;
    let receipts = snapshots(&pool, &TABLES).await?;
    ensure!(receipts.len() == 5);
    for (index_name, expected_unique) in EXPECTED_INDEXES {
        let row = client
            .query_opt(
                "SELECT idx.indisunique
                 FROM pg_catalog.pg_class cls
                 JOIN pg_catalog.pg_index idx ON idx.indexrelid = cls.oid
                 JOIN pg_catalog.pg_namespace ns ON ns.oid = cls.relnamespace
                 WHERE ns.nspname = 'public' AND cls.relname = $1",
                &[&index_name],
            )
            .await?
            .with_context(|| format!("expected symbolic index {index_name} to exist"))?;
        let is_unique: bool = row.get(0);
        ensure!(
            is_unique == expected_unique,
            "symbolic index {index_name} uniqueness mismatch: expected {expected_unique}, got {is_unique}"
        );
    }
    for (label, duplicate_sql) in [
        (
            "ai_symbolic_endpoint.scope_key",
            "INSERT INTO ai_symbolic_endpoint
                (id,scope_key,organization_id,company_id,endpoint_id,issuer,audience,client_id,
                 placement_generation,valid_until_unix,zero_retention,enabled,revision,updated_at)
             VALUES (111,'scope-1',8001,9001,'local','https://issuer.invalid','urn:test','test',2,1,true,false,5,7)",
        ),
        (
            "ai_symbolic_grant.grant_digest",
            "INSERT INTO ai_symbolic_grant
                (id,scope_key,grant_digest,organization_id,company_id,owner_identity,endpoint_row_id,
                 endpoint_revision,revision,expires_at_unix,revoked,updated_at)
             VALUES (112,'actor-other',repeat('1',64),8001,9001,decode(repeat('11',32),'hex'),11,4,3,1,true,7)",
        ),
        (
            "ai_symbolic_proposal.request_key",
            "INSERT INTO ai_symbolic_proposal
                (id,request_key,request_digest,organization_id,company_id,owner_identity,
                 grant_id,grant_revision,grant_digest,client_id,design_json,status,program_version_id,created_at,updated_at)
             VALUES (113,'design-1',repeat('9',64),8001,9001,decode(repeat('11',32),'hex'),
                     12,2,repeat('3',64),'test','{}','pending',NULL,2,3)",
        ),
        (
            "ai_symbolic_run.observation",
            "INSERT INTO ai_symbolic_run
                (id,organization_id,company_id,owner_identity,request_key,run_id,program_version_id,
                 proposal_id,manifest_sha_256,design_sha_256,request_sha_256,month,timezone,nonce,observation,
                 placement_generation,authorization_revision,privacy_revision,expires_at_unix,state,pending,created_at,updated_at)
             VALUES (115,8001,9001,decode(repeat('11',32),'hex'),'reservation-other',140,18446744073709551615,
                     13,repeat('e',64),repeat('4',64),repeat('5',64),'2026-01','UTC','nonce-2','observation-1',
                     2,1,1,1,'cancelled',false,4,5)",
        ),
    ] {
        let err = client
            .batch_execute(duplicate_sql)
            .await
            .expect_err(&format!("duplicate {label} must fail unique constraint"));
        ensure!(
            err.code().map(|code| code.code()) == Some("23505"),
            "duplicate {label} expected unique_violation (23505), got {err}"
        );
    }
    client.batch_execute(sql).await?;
    drop(client);
    drop(pool);

    let restarted = pg_pool::build_pool(config)?;
    ensure_schema(&restarted).await?;
    ensure!(applied_migration_history(&restarted).await? == history);
    for migration in &MIGRATIONS[..DEPLOYED_CATALOG_VERSION] {
        ensure!(
            applied_checksum(&restarted, migration.version).await?
                == migration_checksum(migration.sql),
            "applied migration {} ({}) checksum drifted after staged symbolic delta",
            migration.version,
            migration.name
        );
    }
    ensure!(snapshots(&restarted, &WORK_TABLES).await? == originals);
    ensure!(snapshots(&restarted, &TABLES).await? == receipts);
    Ok(())
}
