use super::*;

fn applied(migration: Migration, checksum: String) -> AppliedMigration {
    AppliedMigration {
        version: migration.version,
        name: migration.name.to_string(),
        change_set: migration.change_set,
        phase: migration.phase.as_str().to_string(),
        checksum,
    }
}

#[test]
fn shipped_migrations_are_ordered_and_have_unique_names() {
    assert!(!MIGRATIONS.is_empty());
    for (index, migration) in MIGRATIONS.iter().enumerate() {
        assert_eq!(migration.version, index as i64 + 1);
        assert!(!migration.name.is_empty());
        assert_eq!(migration_checksum(migration.sql).len(), 71);
        assert!(migration_checksum(migration.sql).starts_with("sha256:"));
        assert!(MIGRATIONS[..index]
            .iter()
            .all(|previous| previous.name != migration.name));
    }
}

#[test]
fn organization_commit_protocol_upgrade_is_additive_and_idempotent() {
    let migration = MIGRATIONS
        .iter()
        .find(|migration| migration.name == "organization_commit_protocol_upgrade")
        .expect("protocol upgrade migration is shipped");
    assert_eq!(migration.version, 9);
    assert_eq!(migration.change_set, 2);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert!(migration.sql.contains("to_regclass('organization_commit')"));
    assert!(migration
        .sql
        .contains("to_regclass('organization_row_change')"));
    for column in ["row_identity_json", "row_json"] {
        assert!(
            migration
                .sql
                .contains(&format!("alter column \"{column}\" type jsonb")),
            "missing JSONB adoption for {column}"
        );
    }
    for constraint in [
        "organization_commit_org_sequence_key",
        "organization_row_change_commit_fk",
        "organization_row_change_commit_ordinal_key",
        "organization_row_change_kind_check",
        "organization_row_change_payload_check",
    ] {
        assert!(migration.sql.contains(constraint), "missing {constraint}");
    }
    assert_eq!(migration.sql.matches("and not exists (").count(), 5);
    assert_eq!(migration.sql.matches("and exists (").count(), 2);
    assert!(migration
        .sql
        .contains("tax_deadline_status_job_organization_id_legacy"));
    assert!(migration
        .sql
        .contains("create unique index if not exists \"tax_deadline_status_job_organization_id\""));
    assert!(!migration.sql.contains("drop table"));
    assert!(!migration.sql.contains("create table"));
    assert!(
        migration
            .sql
            .find("organization_commit_org_sequence_key")
            .expect("parent key")
            < migration
                .sql
                .find("organization_row_change_commit_fk")
                .expect("child foreign key")
    );
}

#[test]
fn organization_commit_cursor_backfill_is_derived_and_idempotent() {
    let migration = MIGRATIONS
        .iter()
        .find(|migration| migration.name == "organization_commit_cursor_backfill")
        .expect("cursor backfill migration is shipped");
    assert_eq!(migration.version, 10);
    assert_eq!(migration.change_set, 2);
    assert_eq!(migration.phase, MigrationPhase::ProjectBackfill);
    assert!(migration.sql.contains("applied_sequence + 1"));
    assert!(migration
        .sql
        .contains("on conflict (organization_id) do update"));
    assert!(!migration.sql.contains("delete"));
}

#[test]
fn country_pack_versioning_is_additive_and_backfills_legacy_rows() {
    let migration = MIGRATIONS
        .iter()
        .find(|migration| migration.name == "country_pack_versioning")
        .expect("country-pack versioning migration is shipped");

    assert_eq!(migration.version, 16);
    assert_eq!(migration.change_set, 8);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert!(migration
        .sql
        .contains("alter table \"country_pack_definition\""));
    assert!(migration.sql.contains(
        "add column if not exists \"acceptance_status\" text not null default 'legacy_enabled'"
    ));
    assert!(migration
        .sql
        .contains("add column if not exists \"effective_from\" bigint"));
    assert!(migration
        .sql
        .contains("add column if not exists \"effective_to\" bigint"));
    assert!(migration
        .sql
        .contains("alter table \"country_pack_tax_rule\""));
    assert!(migration
        .sql
        .contains("add column if not exists \"pack_version\" text not null default '1.0.0'"));
    assert!(migration
        .sql
        .contains("alter table \"company_country_pack\""));
    assert!(migration.sql.contains(
        "add column if not exists \"pinned_pack_version\" text not null default '1.0.0'"
    ));
    assert!(!migration.sql.contains("drop "));
}

#[test]
fn account_payment_reversal_identity_is_nullable_additive_and_unique() {
    let migration = MIGRATIONS
        .iter()
        .find(|migration| migration.name == "account_payment_reversal_identity")
        .expect("account payment reversal identity migration is shipped");
    assert_eq!(migration.version, 15);
    assert_eq!(migration.change_set, 7);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert!(migration
        .sql
        .contains("ADD COLUMN IF NOT EXISTS \"reversal_move_id\" NUMERIC(20,0);"));
    assert!(!migration
        .sql
        .contains("reversal_move_id\" NUMERIC(20,0) NOT NULL"));
    assert!(!migration
        .sql
        .contains("reversal_move_id\" NUMERIC(20,0) DEFAULT"));
    assert!(migration
        .sql
        .contains("CREATE UNIQUE INDEX IF NOT EXISTS \"account_payment_reversal_move_id\""));
    assert!(migration
        .sql
        .contains("WHERE \"reversal_move_id\" IS NOT NULL;"));
    assert!(!migration.sql.contains("drop "));
}

#[test]
fn migration_checksum_changes_when_sql_changes() {
    assert_ne!(
        migration_checksum("create table one (id bigint)"),
        migration_checksum("create table one (id bigint, value text)")
    );
}

#[test]
fn release_manifest_binds_complete_application_migration_catalog() {
    let manifest: Value =
        serde_json::from_str(include_str!("../../../release-compatibility-manifest.json"))
            .expect("release compatibility manifest is valid JSON");
    assert_eq!(
        manifest["durable_postgres"]["application_catalog_version"],
        MIGRATIONS
            .last()
            .expect("migration catalog is non-empty")
            .version
    );
    assert_eq!(
        manifest["durable_postgres"]["application_catalog_checksum"],
        migration_catalog_checksum(MIGRATIONS)
    );
}

#[test]
fn receipt_expand_preserves_deployed_import_review_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..30]),
        "sha256:fc641a339afc1d796936fad7d2c692d279ac6bbf245f1b7512e6beb07ad2d130"
    );
    let receipt = MIGRATIONS[30];
    assert_eq!(receipt.version, 31);
    assert_eq!(receipt.name, "record_creation_receipts");
    assert_eq!(receipt.change_set, 20);
    assert_eq!(receipt.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(receipt.sql),
        "sha256:c41a2d2cb7449cdc24f8b8162c6d6fa18c7162b1c939f9cacf4504672cb0499a"
    );
}

#[test]
fn chat_import_tasks_preserve_released_owner_funding_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..33]),
        "sha256:488b5e004dadaf81a5891c5e9c408053855ba884be62dd59bda2c1d62682b843"
    );
    let task_migration = MIGRATIONS[33];
    assert_eq!(task_migration.version, 34);
    assert_eq!(task_migration.name, "chat_import_tasks");
    assert_eq!(task_migration.change_set, 23);
    assert_eq!(task_migration.phase, MigrationPhase::Expand);
    assert_eq!(task_migration.sql, include_str!("import_tasks_expand.sql"));
}

#[test]
fn reusable_work_expand_preserves_released_chat_import_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..34]),
        "sha256:7a056996c109c8453172d0f6d81bfe57eeb608a29569f013e71de3f57ccd1200"
    );
    let migration = MIGRATIONS[34];
    assert_eq!(migration.version, 35);
    assert_eq!(migration.name, "alpha_reusable_work");
    assert_eq!(migration.change_set, 24);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:24a6a12283d50415869f0ee83830297a43b9264b63fe389edf4835b5f2ed4e20"
    );
    for table in [
        "ai_work_program",
        "ai_work_program_version",
        "ai_work_program_output_nomination",
        "ai_work_program_recipe",
        "ai_work_program_recipe_revocation",
    ] {
        assert!(migration
            .sql
            .contains(&format!("CREATE TABLE IF NOT EXISTS \"{table}\"")));
    }
    assert!(!migration.sql.to_ascii_lowercase().contains("drop table"));
}

#[test]
fn metered_spend_expand_preserves_released_reusable_work_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..35]),
        "sha256:4667c1999cf9d1098aee11d7eafc258941b8e2552458a04ec1e807fc0dcffabc"
    );
    let migration = MIGRATIONS[35];
    assert_eq!(migration.version, 36);
    assert_eq!(migration.name, "alpha_mistral_metered_spend");
    assert_eq!(migration.change_set, 25);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:eef4538410f2054d9e2597c3013de912f7a97f3aa9d47c8a3b08969e869e406f"
    );
    for table in ["ai_metered_price", "ai_metered_usage"] {
        assert!(migration
            .sql
            .contains(&format!("CREATE TABLE IF NOT EXISTS \"{table}\"")));
    }
    assert_eq!(
        migration.sql.matches("CREATE TABLE IF NOT EXISTS").count(),
        2
    );
    let lower_sql = migration.sql.to_ascii_lowercase();
    assert!(!lower_sql.contains("alter table"));
    assert!(!lower_sql.contains("drop table"));
    let applied_prefix: Vec<_> = MIGRATIONS[..35]
        .iter()
        .map(|migration| applied(*migration, migration_checksum(migration.sql)))
        .collect();
    assert_eq!(
        first_pending_migration(&applied_prefix, MIGRATIONS).expect("released prefix is valid"),
        35
    );
}

#[test]
fn owner_prepaid_expand_preserves_deployed_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..32]),
        "sha256:806eab58bc10fc980c8f31997a73fadfdf5683d65131fe293126f0e381dfdb4d"
    );
    let migration = MIGRATIONS[32];
    assert_eq!(migration.version, 33);
    assert_eq!(migration.name, "owner_ai_prepaid_funding");
    assert_eq!(migration.change_set, 22);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:d11af0da114e9bb496cd6a29c42e80034765e4dfbcdfee760d183e9ee7ea2f2f"
    );
}

#[test]
fn postgres_identifier_matches_server_truncation() {
    assert_eq!(postgres_identifier("short_index"), "short_index");
    assert_eq!(
        postgres_identifier("contact_identity_verification_authority_organization_authority_key"),
        "contact_identity_verification_authority_organization_authority_"
    );
    assert!(postgres_identifier(&format!("{}é", "x".repeat(62))).len() <= 63);
}

#[test]
fn empty_history_starts_at_first_migration() {
    assert_eq!(
        first_pending_migration(&[], MIGRATIONS).expect("valid catalog"),
        0
    );
}

#[test]
fn matching_history_starts_after_applied_prefix() {
    let applied = MIGRATIONS[..2]
        .iter()
        .map(|migration| applied(*migration, migration_checksum(migration.sql)))
        .collect::<Vec<_>>();
    assert_eq!(
        first_pending_migration(&applied, MIGRATIONS).expect("valid history"),
        2
    );
}

#[test]
fn edited_sql_fails_checksum_validation() {
    let migration = MIGRATIONS[0];
    let applied = vec![applied(migration, migration_checksum("edited sql"))];
    let error = first_pending_migration(&applied, MIGRATIONS).expect_err("drift must fail");
    assert!(error.to_string().contains("checksum mismatch"));
}

#[test]
fn out_of_order_history_fails_closed() {
    let migration = MIGRATIONS[1];
    let applied = vec![applied(migration, migration_checksum(migration.sql))];
    let error = first_pending_migration(&applied, MIGRATIONS).expect_err("gap must fail");
    assert!(error.to_string().contains("not contiguous"));
}

#[test]
fn bootstrap_is_idempotent_and_has_history_columns() {
    assert_eq!(MIGRATION_TABLE, "lumiere_platform.schema_migration");
    assert!(MIGRATION_TABLE_DDL.contains("create table if not exists"));
    assert!(MIGRATION_TABLE_DDL.contains("create schema if not exists lumiere_platform"));
    assert!(MIGRATION_TABLE_DDL.contains("lumiere_schema_migrations set schema"));
    assert!(MIGRATION_TABLE_DDL.contains("version bigint primary key"));
    assert!(MIGRATION_TABLE_DDL.contains("checksum text not null"));
    assert!(MIGRATION_TABLE_DDL.contains("change_set bigint not null"));
    assert!(MIGRATION_TABLE_DDL.contains("project_backfill"));
    assert!(MIGRATION_TABLE_DDL.contains("applied_at timestamptz"));
}

#[test]
fn rollout_phases_are_ordered_within_each_change_set() {
    const SQL: &str = "select 1";
    let valid = [
        Migration {
            version: 1,
            name: "expand",
            change_set: 1,
            phase: MigrationPhase::Expand,
            sql: SQL,
        },
        Migration {
            version: 2,
            name: "backfill",
            change_set: 1,
            phase: MigrationPhase::ProjectBackfill,
            sql: SQL,
        },
        Migration {
            version: 3,
            name: "verify",
            change_set: 1,
            phase: MigrationPhase::Verify,
            sql: SQL,
        },
        Migration {
            version: 4,
            name: "contract",
            change_set: 1,
            phase: MigrationPhase::Contract,
            sql: SQL,
        },
        Migration {
            version: 5,
            name: "next_expand",
            change_set: 2,
            phase: MigrationPhase::Expand,
            sql: SQL,
        },
    ];
    assert_eq!(first_pending_migration(&[], &valid).unwrap(), 0);

    let invalid = [
        Migration {
            version: 1,
            name: "verify",
            change_set: 1,
            phase: MigrationPhase::Verify,
            sql: SQL,
        },
        Migration {
            version: 2,
            name: "expand",
            change_set: 1,
            phase: MigrationPhase::Expand,
            sql: SQL,
        },
    ];
    assert!(first_pending_migration(&[], &invalid)
        .unwrap_err()
        .to_string()
        .contains("phases are out of order"));
}

#[test]
fn organization_history_expand_preserves_released_metering_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..36]),
        "sha256:b6cbf01ce1c022cf428f646e9b472258e9bedc8e291dd5391fa856d1a7406427"
    );
    let migration = MIGRATIONS[36];
    assert_eq!(migration.version, 37);
    assert_eq!(migration.name, "alpha_organization_business_history");
    assert_eq!(migration.change_set, 26);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:bdc1f484e7e48ff1876e603c65c659494d4dfcbe8b186dc02d5a888a0a23ee8e"
    );
    assert!(migration
        .sql
        .contains("PRIMARY KEY (\"organization_id\", \"id\")"));
    assert!(!migration.sql.contains("\"company_id\""));
}

#[test]
fn workflow_schedule_control_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..67]),
        "sha256:0380ed81d7abba914e8941d50bae23fa427e98981d3f5b73c88fa7b78f30c559"
    );
    let migration = MIGRATIONS[67];
    assert_eq!(migration.version, 68);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:045b9a7b64d15f4492ec6a6b909da99e9d9c0357e1e1eb0de7e84a511f7a8946"
    );
    assert!(migration
        .sql
        .contains("PRIMARY KEY (\"workflow_version_id\")"));
}

#[test]
fn ai_draft_review_job_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..68]),
        "sha256:81ec1ac36adcedba3e0a79df11b4ae1a05caa45e47084c694f05be718ddecf61"
    );
    let migration = MIGRATIONS[68];
    assert_eq!(migration.version, 69);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:286f5b342b75542dfb212bd25d2057234cf7c5460f959833b5442df1cc4e5627"
    );
    assert!(migration.sql.contains("PRIMARY KEY (\"scheduled_id\")"));
}

#[test]
fn formalities_register_and_scheduling_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..69]),
        "sha256:855437d4a4715643f3674d8b9512cfc379b56749226e7e9534cd4f08b5035e35"
    );
    let migration = MIGRATIONS[69];
    assert_eq!(migration.version, 70);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:18622dbb2f197d4d3870ff93d2c5777bdaffc409b485b5893f72a0da7fb1f3e9"
    );
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"formal_obligation\""));
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"formal_job\""));
}

#[test]
fn ai_symbolic_expense_continuation_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..70]),
        "sha256:159b4240e97e7732ee6f73be51fe0d7fea2d930548b6f24bb9392fc929066f45"
    );
    let migration = MIGRATIONS[70];
    assert_eq!(migration.version, 71);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:ae2e4448c4b772985f057fbe1b1fe9f5c19b4f287204c51b245fb3c7cdde6e67"
    );
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"ai_symbolic_endpoint\""));
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"ai_symbolic_run\""));
}

#[test]
fn mobile_money_payment_providers_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..71]),
        "sha256:833b3e7c745be27d4b6c905c61f214b079e330113bfccf95dbce74068c9ac46a"
    );
    let migration = MIGRATIONS[71];
    assert_eq!(migration.version, 72);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:e3b4c4612b0d9887d8d1741347af002fe43e6519b19db7810a33e386cfece19c"
    );
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"payment_provider_connection\""));
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"payment_provider_event_receipt\""));
}

#[test]
fn immutable_review_submissions_preserves_existing_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..78]),
        "sha256:d039e80efec9a28cb1b83f4b52212d6385e8a6b19d21ead27b58aaff75322101"
    );
    let migration = MIGRATIONS[78];
    assert_eq!(migration.version, 79);
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert_eq!(
        migration_checksum(migration.sql),
        "sha256:2d36860d93557ba585d815dc3469bf42332806c7540005ca4ee7ebe8a3be7e2f"
    );
    assert!(migration
        .sql
        .contains("CREATE TABLE IF NOT EXISTS \"review_submission\""));
}

#[test]
fn application_rollback_accepts_future_additive_migrations() {
    let mut history = MIGRATIONS
        .iter()
        .map(|migration| applied(*migration, migration_checksum(migration.sql)))
        .collect::<Vec<_>>();
    // The next release opens a new change set after the current catalog's last one.
    let next_change_set = MIGRATIONS
        .last()
        .expect("migration catalog is non-empty")
        .change_set
        + 1;
    history.push(AppliedMigration {
        version: MIGRATIONS.len() as i64 + 1,
        name: "next_release_expand".into(),
        change_set: next_change_set,
        phase: "expand".into(),
        checksum: migration_checksum("alter table example add column additive bigint"),
    });
    assert_eq!(
        first_pending_migration(&history, MIGRATIONS).expect("additive future schema is safe"),
        MIGRATIONS.len()
    );
}

#[test]
fn application_rollback_rejects_future_contract_migrations() {
    let mut history = MIGRATIONS
        .iter()
        .map(|migration| applied(*migration, migration_checksum(migration.sql)))
        .collect::<Vec<_>>();
    history.push(AppliedMigration {
        version: MIGRATIONS.len() as i64 + 1,
        name: "next_release_contract".into(),
        change_set: MIGRATIONS
            .last()
            .expect("migration catalog is non-empty")
            .change_set
            + 1,
        phase: "contract".into(),
        checksum: migration_checksum("alter table example drop column removed"),
    });
    assert!(first_pending_migration(&history, MIGRATIONS)
        .unwrap_err()
        .to_string()
        .contains("future contract migration"));
}

#[test]
fn list_views_preserve_the_existing_migration_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..72]),
        "sha256:b580d199e34ef9fc0b51c840eba52eaece4f1b3cd8f18330d8496093d37f994e"
    );
    let migration = MIGRATIONS[72];
    assert_eq!(migration.phase, MigrationPhase::Expand);
    assert!(migration
        .sql
        .contains("primary key (organization_id, company_id, module_id, list_id, audience)"));
}

#[test]
fn changesets_extend_the_list_views_prefix_without_breaking_old_readers() {
    let old = &MIGRATIONS[..73];
    assert_eq!(
        migration_catalog_checksum(old),
        "sha256:39e8da61fcfb5fa3b5daaf6e1f081f01427868f46b8b9e353ebce8cc62a2fe2d"
    );
    let history = MIGRATIONS[..75]
        .iter()
        .map(|migration| applied(*migration, migration_checksum(migration.sql)))
        .collect::<Vec<_>>();
    assert_eq!(MIGRATIONS[73].name, "import_changesets");
    assert_eq!(MIGRATIONS[74].name, "import_source_profiles");
    assert_eq!(
        first_pending_migration(&history[..73], MIGRATIONS).unwrap(),
        73
    );
    assert_eq!(first_pending_migration(&history, old).unwrap(), 73);
}

#[test]
fn execution_is_an_additive_extension_of_source_profiles() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..75]),
        "sha256:94b72a6a5f1c4a632c9443dde648ef51995c9fab8c13099c74ad2dcf20b5b7d5"
    );
    let execution = MIGRATIONS[75];
    assert_eq!(execution.phase, MigrationPhase::Expand);
    assert_eq!(execution.name, "import_changeset_execution");
    assert_eq!(execution.version, 76);
}

#[test]
fn operation_receipts_extend_the_existing_execution_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..76]),
        "sha256:4a8821a902516546a0d48c4ee19272a450913ab5c40152ef6f831f3a757905e7"
    );
    let operations = MIGRATIONS[76];
    assert_eq!(operations.phase, MigrationPhase::Expand);
    assert_eq!(operations.version, 77);
    assert_eq!(operations.name, "import_changeset_operations");
}

#[test]
fn delegated_reviews_extend_the_verified_operation_catalog() {
    assert_eq!(
        migration_catalog_checksum(&MIGRATIONS[..77]),
        "sha256:19b467caf6d77c6e58ea52c70f4b262db1b498d3175459a0c144c1edc13bba7a"
    );
    let requests = MIGRATIONS[77];
    assert_eq!(requests.phase, MigrationPhase::Expand);
    assert_eq!(requests.version, 78);
    assert_eq!(requests.name, "import_source_review_requests");
}
