//! Versioned PostgreSQL migrations for the durable/cold-tier schema.
//!
//! The cold tier used to execute a collection of `CREATE ... IF NOT EXISTS`
//! statements on every process start. That made startup idempotent, but it
//! did not record which schema a database had, detect edited SQL, or provide
//! a safe ordering for dependencies. This module owns the durable migration
//! history and applies each migration exactly once.
//!
//! Migrations are deliberately append-only. A later application version may
//! add an additive migration, but it must not edit one that may already have
//! been applied. A checksum mismatch therefore fails closed instead of
//! attempting to infer whether an existing database can be repaired.

use anyhow::{bail, Context, Result};
use deadpool_postgres::Pool;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

use super::ledger;
use crate::platform_control;

#[path = "migration_audit.rs"]
mod migration_audit;
pub use migration_audit::{audit_schema, MigrationAuditReport, MigrationAuditStatus};

/// The table containing the durable migration history.
pub const MIGRATION_TABLE: &str = platform_control::SCHEMA_MIGRATION_TABLE;

/// One migration known by this application binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    /// Monotonically increasing migration number.
    pub version: i64,
    /// Stable human-readable identifier. This is part of the migration
    /// identity and must not be reused for different SQL.
    pub name: &'static str,
    /// Additive rollout this migration belongs to.
    pub change_set: i64,
    /// Ordered expand/backfill/verify/contract phase within the change set.
    pub phase: MigrationPhase,
    /// PostgreSQL statements to execute as one migration.
    pub sql: &'static str,
}

/// Safe schema rollout order. A new change set always starts at [`Self::Expand`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MigrationPhase {
    Expand,
    ProjectBackfill,
    Verify,
    Contract,
}

impl MigrationPhase {
    fn as_str(self) -> &'static str {
        match self {
            Self::Expand => "expand",
            Self::ProjectBackfill => "project_backfill",
            Self::Verify => "verify",
            Self::Contract => "contract",
        }
    }
}

/// The currently shipped migration catalog, in dependency order.
///
/// The durable projection migration is emitted by `lumiere-codegen`; this
/// list only binds that immutable artifact to its release identity. The
/// remaining entries are authored cold-tier infrastructure migrations. If
/// generated SQL for an already released migration changes, the checksum
/// check intentionally blocks startup until an authored follow-up migration
/// is added.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "durable_projection",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: lumiere_contracts::manifests::PG_DDL_MIGRATIONS_0001_DURABLE_PROJECTION,
    },
    Migration {
        version: 2,
        name: "cold_pos_order",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: lumiere_contracts::manifests::PG_DDL_COLD_POS_ORDER,
    },
    Migration {
        version: 3,
        name: "organization_projection_watermark",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: lumiere_contracts::manifests::PG_DDL_ORGANIZATION_PROJECTION_WATERMARK,
    },
    Migration {
        version: 4,
        name: "organization_projection_quarantine",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: lumiere_contracts::manifests::PG_DDL_ORGANIZATION_PROJECTION_QUARANTINE,
    },
    Migration {
        version: 5,
        name: "organization_projection_status",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: lumiere_contracts::manifests::PG_DDL_ORGANIZATION_PROJECTION_STATUS,
    },
    Migration {
        version: 6,
        name: "archive_transfer",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: ledger::ARCHIVE_TRANSFER_DDL,
    },
    Migration {
        version: 7,
        name: "platform_control",
        change_set: 1,
        phase: MigrationPhase::Expand,
        sql: platform_control::PLATFORM_CONTROL_DDL,
    },
    Migration {
        version: 8,
        name: "platform_reset_token_binding",
        change_set: 2,
        phase: MigrationPhase::Expand,
        sql: platform_control::PLATFORM_RESET_TOKEN_BINDING_DDL,
    },
    Migration {
        version: 9,
        name: "organization_commit_protocol_upgrade",
        change_set: 2,
        phase: MigrationPhase::Expand,
        sql: ORGANIZATION_COMMIT_PROTOCOL_UPGRADE_SQL,
    },
    Migration {
        version: 10,
        name: "organization_commit_cursor_backfill",
        change_set: 2,
        phase: MigrationPhase::ProjectBackfill,
        sql: ORGANIZATION_COMMIT_CURSOR_BACKFILL_SQL,
    },
    // What the durable schema gained after the frozen migration 1. The file is
    // the released artifact in the migration ledger, which lumiere-codegen
    // republishes verbatim in the contracts release (see
    // lumiere-codegen/pg-migration-ledger/README.md).
    Migration {
        version: 11,
        name: "durable_projection_delta",
        change_set: 3,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0011_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 12,
        name: "workflow_subject_snapshot_projection",
        change_set: 4,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0012_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 13,
        name: "helpdesk_related_record_projection",
        change_set: 5,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0013_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 14,
        name: "manufacturing_actual_cost_projection",
        change_set: 6,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0014_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 15,
        name: "account_payment_reversal_identity",
        change_set: 7,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0015_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 16,
        name: "country_pack_versioning",
        change_set: 8,
        phase: MigrationPhase::Expand,
        sql: COUNTRY_PACK_VERSIONING_SQL,
    },
    Migration {
        version: 17,
        name: "platform_identity_lifecycle",
        change_set: 9,
        phase: MigrationPhase::Expand,
        sql: platform_control::PLATFORM_IDENTITY_LIFECYCLE_DDL,
    },
    Migration {
        version: 18,
        name: "durable_invite_acceptance_receipts",
        change_set: 10,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0018_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 19,
        name: "financial_alpha_operations",
        change_set: 11,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0019_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 20,
        name: "replenishment_schedule_readback",
        change_set: 12,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0020_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 21,
        name: "ai_provider_attempt_recovery_attribution",
        change_set: 13,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0021_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 22,
        name: "workflow_approval_recovery",
        change_set: 14,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0022_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 23,
        name: "canonical_ai_index_expand",
        change_set: 15,
        phase: MigrationPhase::Expand,
        sql: include_str!("ai_index_expand.sql"),
    },
    Migration {
        version: 24,
        name: "canonical_ai_index_backfill",
        change_set: 15,
        phase: MigrationPhase::ProjectBackfill,
        sql: include_str!("ai_index_backfill.sql"),
    },
    Migration {
        version: 25,
        name: "canonical_ai_index_verify",
        change_set: 15,
        phase: MigrationPhase::Verify,
        sql: include_str!("ai_index_verify.sql"),
    },
    Migration {
        version: 26,
        name: "canonical_ai_index_contract",
        change_set: 15,
        phase: MigrationPhase::Contract,
        sql: include_str!("ai_index_contract.sql"),
    },
    Migration {
        version: 27,
        name: "finance_business_change_history",
        change_set: 16,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0027_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 28,
        name: "ai_harness_v2_projection",
        change_set: 17,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0028_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 29,
        name: "knowledge_guide_revisions",
        change_set: 18,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0029_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 30,
        name: "source_import_review_drafts",
        change_set: 19,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_review_expand.sql"),
    },
    Migration {
        version: 31,
        name: "record_creation_receipts",
        change_set: 20,
        phase: MigrationPhase::Expand,
        // Generated durable SQL and application migration versions have
        // separate identities. Preserve the already deployed import-review
        // migration 30 and the immutable contracts 0.3.159 SQL artifact.
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0030_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 32,
        name: "source_import_field_decisions",
        change_set: 21,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_review_fields_expand.sql"),
    },
    Migration {
        version: 33,
        name: "owner_ai_prepaid_funding",
        change_set: 22,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0033_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 34,
        name: "chat_import_tasks",
        change_set: 23,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_tasks_expand.sql"),
    },
    Migration {
        version: 35,
        name: "alpha_reusable_work",
        change_set: 24,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0035_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 36,
        name: "alpha_mistral_metered_spend",
        change_set: 25,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0036_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 37,
        name: "alpha_organization_business_history",
        change_set: 26,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0037_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 38,
        name: "unified_import_workflow",
        change_set: 27,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_workflow_expand.sql"),
    },
    Migration {
        version: 39,
        name: "reusable_import_recipes",
        change_set: 28,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_recipes_expand.sql"),
    },
    Migration {
        version: 40,
        name: "saved_task_native_import_requests",
        change_set: 29,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_native_requests_expand.sql"),
    },
    Migration {
        version: 41,
        name: "assistant_chat_decisions",
        change_set: 30,
        phase: MigrationPhase::Expand,
        sql: include_str!("assistant_chat_decisions_expand.sql"),
    },
    Migration {
        version: 42,
        name: "assistant_chat_context",
        change_set: 31,
        phase: MigrationPhase::Expand,
        sql: include_str!("ai_chat_context_expand.sql"),
    },
    Migration {
        version: 43,
        name: "assistant_chat_turn_identity",
        change_set: 32,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0043_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 44,
        name: "assistant_widget_receipts",
        change_set: 33,
        phase: MigrationPhase::Expand,
        sql: include_str!("assistant_widget_receipts_expand.sql"),
    },
    Migration {
        version: 45,
        name: "module_backfill_records",
        change_set: 34,
        phase: MigrationPhase::Expand,
        sql: include_str!("module_backfill_expand.sql"),
    },
    Migration {
        version: 46,
        name: "farm_batches",
        change_set: 35,
        phase: MigrationPhase::Expand,
        sql: include_str!("farm_batches_expand.sql"),
    },
    Migration {
        version: 47,
        name: "farm_native_links",
        change_set: 36,
        phase: MigrationPhase::Expand,
        sql: include_str!("farm_native_links_expand.sql"),
    },
    Migration {
        version: 48,
        name: "farm_import_events",
        change_set: 37,
        phase: MigrationPhase::Expand,
        sql: include_str!("farm_import_events_expand.sql"),
    },
    Migration {
        version: 49,
        name: "import_task_inspection",
        change_set: 38,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_task_inspection_expand.sql"),
    },
    Migration {
        version: 50,
        name: "module_backfill_matches",
        change_set: 39,
        phase: MigrationPhase::Expand,
        sql: include_str!("module_backfill_matches_expand.sql"),
    },
    Migration {
        version: 51,
        name: "module_backfill_provenance",
        change_set: 40,
        phase: MigrationPhase::Expand,
        sql: include_str!("module_backfill_provenance_expand.sql"),
    },
    Migration {
        version: 52,
        name: "ai_index_job",
        change_set: 41,
        phase: MigrationPhase::Expand,
        sql: include_str!("ai_index_job_expand.sql"),
    },
    Migration {
        version: 53,
        name: "import_task_handoff",
        change_set: 42,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_task_handoff_expand.sql"),
    },
    Migration {
        version: 54,
        name: "import_workflow_actors",
        change_set: 43,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_workflow_actors_expand.sql"),
    },
    Migration {
        version: 55,
        name: "import_durable_runs",
        change_set: 44,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_durable_runs_expand.sql"),
    },
    Migration {
        version: 56,
        name: "import_review_checkpoint",
        change_set: 45,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_review_checkpoint_expand.sql"),
    },
    Migration {
        version: 57,
        name: "record_source_links",
        change_set: 46,
        phase: MigrationPhase::Expand,
        sql: include_str!("record_source_links_expand.sql"),
    },
    Migration {
        version: 58,
        name: "import_assessment",
        change_set: 47,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_assessment_expand.sql"),
    },
    Migration {
        version: 59,
        name: "sales_workbooks",
        change_set: 48,
        phase: MigrationPhase::Expand,
        sql: include_str!("sales_workbooks_expand.sql"),
    },
    Migration {
        version: 60,
        name: "sales_workbook_automation",
        change_set: 49,
        phase: MigrationPhase::Expand,
        sql: include_str!("sales_workbook_automation_expand.sql"),
    },
    Migration {
        version: 61,
        name: "import_native_destinations",
        change_set: 50,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_native_destinations_expand.sql"),
    },
    Migration {
        version: 62,
        name: "import_product_vocabulary",
        change_set: 51,
        phase: MigrationPhase::Expand,
        sql: include_str!("import_product_vocabulary_expand.sql"),
    },
    Migration {
        version: 63,
        name: "chat_session_activity",
        change_set: 52,
        phase: MigrationPhase::Expand,
        sql: include_str!("chat_session_activity_expand.sql"),
    },
    Migration {
        version: 64,
        name: "batch_workflows",
        change_set: 53,
        phase: MigrationPhase::Expand,
        sql: include_str!("batch_workflows_expand.sql"),
    },
    Migration {
        version: 65,
        name: "job_automation",
        change_set: 54,
        phase: MigrationPhase::Expand,
        sql: include_str!("job_automation_expand.sql"),
    },
    Migration {
        version: 66,
        name: "document_publications",
        change_set: 55,
        phase: MigrationPhase::Expand,
        sql: include_str!("document_publications_expand.sql"),
    },
    Migration {
        version: 67,
        name: "document_reviewers",
        change_set: 56,
        phase: MigrationPhase::Expand,
        sql: include_str!("document_reviewers_expand.sql"),
    },
    Migration {
        version: 68,
        name: "workflow_schedule_control",
        change_set: 57,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0068_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 69,
        name: "ai_draft_review_job",
        change_set: 58,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0069_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 70,
        name: "formalities_register_and_scheduling",
        change_set: 59,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0070_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 71,
        name: "ai_symbolic_expense_continuation",
        change_set: 60,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0071_durable_projection_delta.sql"
        ),
    },
    Migration {
        version: 72,
        name: "mobile_money_payment_providers",
        change_set: 61,
        phase: MigrationPhase::Expand,
        sql: include_str!(
            "../../../lumiere-codegen/pg-migration-ledger/0072_durable_projection_delta.sql"
        ),
    },
];

/// SQL used to bootstrap the migration history itself.
///
/// This is intentionally not represented as a numbered migration: without a
/// history table there is nowhere to record the fact that a numbered
/// migration ran. The `IF NOT EXISTS` makes bootstrap safe for databases
/// upgraded from the old startup-only DDL path.
const MIGRATION_TABLE_DDL: &str = r#"
create schema if not exists lumiere_platform;

-- Adopt the pre-C0 API-server history table without copying or losing its
-- checksums.  The target relation is intentionally created after this block.
do $$
begin
    if to_regclass('public.lumiere_schema_migrations') is not null
       and to_regclass('lumiere_platform.schema_migration') is null then
        alter table public.lumiere_schema_migrations set schema lumiere_platform;
        alter table lumiere_platform.lumiere_schema_migrations rename to schema_migration;
    end if;
end
$$;

create table if not exists lumiere_platform.schema_migration (
    version bigint primary key,
    name text not null unique,
    change_set bigint not null,
    phase text not null check (phase in ('expand', 'project_backfill', 'verify', 'contract')),
    checksum text not null,
    applied_at timestamptz not null default now()
)
"#;

/// Advisory lock key shared by every process that can run cold-tier setup.
///
/// `pg_advisory_xact_lock` releases this lock automatically if the connection
/// or transaction fails, so a crashed drainer cannot strand future startups.
const MIGRATION_LOCK_KEY: i64 = 0x4c554d49455245;
const DURABLE_SCHEMA_MANIFEST_JSON: &str = lumiere_contracts::manifests::DURABLE_PG_SCHEMA_MANIFEST;
const POSTGRES_IDENTIFIER_MAX_BYTES: usize = 63;

/// Adopt the column types, indexes, and protocol constraints that C4 declares
/// for C3 heap relations.
///
/// The C3 projection worker created these tables with `CREATE TABLE IF NOT
/// EXISTS`, so the C4 baseline could not add constraints when it adopted an
/// existing relation. PostgreSQL has no `ADD CONSTRAINT IF NOT EXISTS`; each
/// guarded block is therefore deliberately idempotent for both legacy and
/// fresh databases. The tax-deadline index is renamed only when its C3 shape
/// is non-unique, freeing the canonical name for the required unique index.
/// The parent unique key is added before the child foreign key that references
/// it.
const ORGANIZATION_COMMIT_PROTOCOL_UPGRADE_SQL: &str = r#"
do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and exists (
           select 1
           from pg_catalog.pg_attribute
           where attrelid = to_regclass('organization_row_change')
             and attname = 'row_identity_json'
             and not attisdropped
             and atttypid <> 'jsonb'::regtype
       ) then
        alter table "organization_row_change"
            alter column "row_identity_json" type jsonb
            using "row_identity_json"::jsonb;
    end if;
end
$lumiere$;

do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and exists (
           select 1
           from pg_catalog.pg_attribute
           where attrelid = to_regclass('organization_row_change')
             and attname = 'row_json'
             and not attisdropped
             and atttypid <> 'jsonb'::regtype
       ) then
        alter table "organization_row_change"
            alter column "row_json" type jsonb
            using "row_json"::jsonb;
    end if;
end
$lumiere$;

do $lumiere$
begin
    if exists (
        select 1
        from pg_catalog.pg_class index_relation
        join pg_catalog.pg_index index_definition
          on index_definition.indexrelid = index_relation.oid
        where index_relation.oid = to_regclass('tax_deadline_status_job_organization_id')
          and not index_definition.indisunique
    ) then
        alter index "tax_deadline_status_job_organization_id"
            rename to "tax_deadline_status_job_organization_id_legacy";
    end if;
end
$lumiere$;

create unique index if not exists "tax_deadline_status_job_organization_id"
    on "tax_deadline_status_job" ("organization_id");

do $lumiere$
begin
    if to_regclass('organization_commit') is not null
       and not exists (
           select 1
           from pg_catalog.pg_constraint
           where conrelid = to_regclass('organization_commit')
             and conname = 'organization_commit_org_sequence_key'
       ) then
        alter table "organization_commit"
            add constraint "organization_commit_org_sequence_key"
            unique ("organization_id", "sequence");
    end if;
end
$lumiere$;

do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and not exists (
           select 1
           from pg_catalog.pg_constraint
           where conrelid = to_regclass('organization_row_change')
             and conname = 'organization_row_change_commit_fk'
       ) then
        alter table "organization_row_change"
            add constraint "organization_row_change_commit_fk"
            foreign key ("organization_id", "commit_sequence")
            references "organization_commit" ("organization_id", "sequence");
    end if;
end
$lumiere$;

do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and not exists (
           select 1
           from pg_catalog.pg_constraint
           where conrelid = to_regclass('organization_row_change')
             and conname = 'organization_row_change_commit_ordinal_key'
       ) then
        alter table "organization_row_change"
            add constraint "organization_row_change_commit_ordinal_key"
            unique ("organization_id", "commit_sequence", "ordinal");
    end if;
end
$lumiere$;

do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and not exists (
           select 1
           from pg_catalog.pg_constraint
           where conrelid = to_regclass('organization_row_change')
             and conname = 'organization_row_change_kind_check'
       ) then
        alter table "organization_row_change"
            add constraint "organization_row_change_kind_check"
            check ("change_kind" in ('upsert', 'delete'));
    end if;
end
$lumiere$;

do $lumiere$
begin
    if to_regclass('organization_row_change') is not null
       and not exists (
           select 1
           from pg_catalog.pg_constraint
           where conrelid = to_regclass('organization_row_change')
             and conname = 'organization_row_change_payload_check'
       ) then
        alter table "organization_row_change"
            add constraint "organization_row_change_payload_check"
            check (("change_kind" = 'upsert' and "row_json" is not null)
                or ("change_kind" = 'delete' and "row_json" is null));
    end if;
end
$lumiere$;
"#;

/// Restore the protocol cursor omitted by early C3 projectors. The durable
/// watermark is authoritative and already binds the exact commit checksum, so
/// its successor is the only valid next source sequence.
const ORGANIZATION_COMMIT_CURSOR_BACKFILL_SQL: &str = r#"
insert into organization_commit_cursor (organization_id, next_sequence)
select organization_id, applied_sequence + 1
from organization_projection_watermark
on conflict (organization_id) do update
set next_sequence = excluded.next_sequence;
"#;

/// Add the lifecycle and effective-date fields used by version-aware country
/// packs. Defaults preserve the behavior of rows projected before this schema
/// existed and keep rolling-upgrade writes valid.
const COUNTRY_PACK_VERSIONING_SQL: &str = r#"
alter table "country_pack_definition"
    add column if not exists "acceptance_status" text not null default 'legacy_enabled',
    add column if not exists "effective_from" bigint,
    add column if not exists "effective_to" bigint;

alter table "country_pack_tax_rule"
    add column if not exists "pack_version" text not null default '1.0.0',
    add column if not exists "effective_from" bigint,
    add column if not exists "effective_to" bigint;

alter table "company_country_pack"
    add column if not exists "pinned_pack_version" text not null default '1.0.0';
"#;

fn postgres_identifier(identifier: &str) -> String {
    identifier
        .chars()
        .scan(0usize, |bytes, character| {
            let next = *bytes + character.len_utf8();
            if next > POSTGRES_IDENTIFIER_MAX_BYTES {
                None
            } else {
                *bytes = next;
                Some(character)
            }
        })
        .collect()
}

/// Return the checksum recorded for a migration's SQL.
///
/// The algorithm prefix makes the stored value unambiguous if a stronger
/// digest is adopted later. The exact SQL bytes are hashed, including the
/// generated file's header and whitespace, because changing either is a
/// release-significant migration edit.
pub fn migration_checksum(sql: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(sql.as_bytes()))
}

/// Return a deterministic fingerprint for the complete application migration
/// catalog, including every migration's rollout metadata and SQL checksum.
pub fn migration_catalog_checksum(migrations: &[Migration]) -> String {
    let mut digest = Sha256::new();
    for migration in migrations {
        digest.update(migration.version.to_be_bytes());
        digest.update([0]);
        digest.update(migration.name.as_bytes());
        digest.update([0]);
        digest.update(migration.change_set.to_be_bytes());
        digest.update([0]);
        digest.update(migration.phase.as_str().as_bytes());
        digest.update([0]);
        digest.update(migration_checksum(migration.sql).as_bytes());
        digest.update([0xff]);
    }
    format!("sha256:{:x}", digest.finalize())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AppliedMigration {
    version: i64,
    name: String,
    change_set: i64,
    phase: String,
    checksum: String,
}

/// Validate persisted history and return the first migration to apply.
///
/// History must be a contiguous prefix of the compiled catalog. Allowing a
/// later version while an earlier one is missing would make dependency order
/// unverifiable and could leave a partially provisioned database looking
/// current. Unknown versions are rejected so an incompatible application
/// cannot silently operate against a schema it does not understand.
fn first_pending_migration(
    applied: &[AppliedMigration],
    migrations: &[Migration],
) -> Result<usize> {
    if migrations
        .windows(2)
        .any(|pair| pair[0].version >= pair[1].version)
    {
        bail!("compiled PostgreSQL migrations are not strictly ordered");
    }

    if migrations
        .iter()
        .enumerate()
        .any(|(index, migration)| migration.version != (index as i64) + 1)
    {
        bail!("compiled PostgreSQL migrations must start at version 1 without gaps");
    }

    for pair in migrations.windows(2) {
        if pair[0].change_set > pair[1].change_set
            || (pair[0].change_set == pair[1].change_set && pair[0].phase > pair[1].phase)
        {
            bail!("compiled PostgreSQL migration rollout phases are out of order");
        }
    }

    for (index, persisted) in applied.iter().enumerate() {
        let expected_version = index as i64 + 1;
        if persisted.version != expected_version {
            bail!(
                "database PostgreSQL migration history is not contiguous at version {} (found {})",
                expected_version,
                persisted.version
            );
        }
        if !matches!(
            persisted.phase.as_str(),
            "expand" | "project_backfill" | "verify" | "contract"
        ) {
            bail!(
                "database PostgreSQL migration {} has an unknown rollout phase",
                persisted.version
            );
        }
        if let Some(previous) = index.checked_sub(1).and_then(|i| applied.get(i)) {
            let phase_rank = |phase: &str| match phase {
                "expand" => 0,
                "project_backfill" => 1,
                "verify" => 2,
                "contract" => 3,
                _ => 4,
            };
            if previous.change_set > persisted.change_set
                || (previous.change_set == persisted.change_set
                    && phase_rank(&previous.phase) > phase_rank(&persisted.phase))
            {
                bail!("database PostgreSQL migration rollout phases are out of order");
            }
        }
    }

    for (persisted, expected) in applied.iter().zip(migrations) {
        if persisted.name != expected.name {
            bail!(
                "PostgreSQL migration {} name mismatch (database '{}', application '{}')",
                expected.version,
                persisted.name,
                expected.name
            );
        }
        if persisted.change_set != expected.change_set || persisted.phase != expected.phase.as_str()
        {
            bail!(
                "PostgreSQL migration {} rollout metadata mismatch; refusing to start",
                expected.version
            );
        }

        let expected_checksum = migration_checksum(expected.sql);
        if persisted.checksum != expected_checksum {
            bail!(
                "PostgreSQL migration {} checksum mismatch; refusing to start",
                expected.version
            );
        }
    }

    // A rolled-back application may encounter migrations authored by the next
    // release. Expand/backfill/verify phases are additive by contract and are
    // safe to leave in place. A future contract phase is intentionally
    // incompatible and must fail closed rather than attempting a PG downgrade.
    if let Some(incompatible) = applied
        .iter()
        .skip(migrations.len())
        .find(|migration| migration.phase == "contract")
    {
        bail!(
            "database contains incompatible future contract migration {}",
            incompatible.version
        );
    }

    Ok(applied.len().min(migrations.len()))
}

#[derive(Debug, Default)]
struct ActualTable {
    relkind: String,
    columns: BTreeMap<String, (String, bool)>,
}

/// Verify the durable relations before recording the baseline as applied.
///
/// `CREATE TABLE IF NOT EXISTS` is required to adopt C3 databases, but it does
/// not prove that an existing table has the expected shape. This catalog check
/// validates every required column, its exact PG type/nullability, the primary
/// key, tenant-leading access, and the tenant-safe conflict target. Additional
/// columns and indexes remain allowed so an application rollback can run
/// against a newer additive schema.
async fn verify_durable_schema(transaction: &tokio_postgres::Transaction<'_>) -> Result<()> {
    let manifest: Value = serde_json::from_str(DURABLE_SCHEMA_MANIFEST_JSON)
        .context("parse durable PostgreSQL schema manifest")?;
    let expected_tables = manifest["tables"]
        .as_object()
        .context("durable PostgreSQL schema manifest lacks tables")?;

    let column_rows = transaction
        .query(
            "select c.relname, c.relkind::text, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull \
             from pg_catalog.pg_class c \
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace \
             join pg_catalog.pg_attribute a on a.attrelid = c.oid \
             where n.nspname = current_schema() and c.relkind in ('r', 'p') \
               and a.attnum > 0 and not a.attisdropped \
             order by c.relname, a.attnum",
            &[],
        )
        .await
        .context("read durable PostgreSQL table columns")?;
    let mut actual_tables = BTreeMap::<String, ActualTable>::new();
    for row in column_rows {
        let table: String = row.get(0);
        let entry = actual_tables.entry(table).or_default();
        entry.relkind = row.get(1);
        entry
            .columns
            .insert(row.get(2), (row.get::<_, String>(3), row.get(4)));
    }

    let index_rows = transaction
        .query(
            "select c.relname, index_relation.relname, i.indisprimary, i.indisunique, \
                    array_agg(a.attname::text order by keys.ordinality)::text[] \
             from pg_catalog.pg_index i \
             join pg_catalog.pg_class c on c.oid = i.indrelid \
             join pg_catalog.pg_class index_relation on index_relation.oid = i.indexrelid \
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace \
             cross join lateral unnest(i.indkey) with ordinality as keys(attnum, ordinality) \
             join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum = keys.attnum \
             where n.nspname = current_schema() and i.indisvalid and i.indisready \
               and i.indpred is null and i.indexprs is null \
             group by c.relname, index_relation.relname, i.indexrelid, i.indisprimary, i.indisunique",
            &[],
        )
        .await
        .context("read durable PostgreSQL table indexes")?;
    let mut indexes = BTreeMap::<String, Vec<(String, bool, bool, Vec<String>)>>::new();
    for row in index_rows {
        indexes.entry(row.get(0)).or_default().push((
            row.get(1),
            row.get(2),
            row.get(3),
            row.get(4),
        ));
    }
    let partition_rows = transaction
        .query(
            "select c.relname, partitioned.partstrat::text, \
                    array_agg(a.attname::text order by keys.ordinality)::text[] \
             from pg_catalog.pg_partitioned_table partitioned \
             join pg_catalog.pg_class c on c.oid = partitioned.partrelid \
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace \
             cross join lateral unnest(partitioned.partattrs) with ordinality as keys(attnum, ordinality) \
             join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum = keys.attnum \
             where n.nspname = current_schema() \
             group by c.relname, partitioned.partstrat",
            &[],
        )
        .await
        .context("read durable PostgreSQL partition keys")?;
    let mut partitions = BTreeMap::<String, (String, Vec<String>)>::new();
    for row in partition_rows {
        partitions.insert(row.get(0), (row.get(1), row.get(2)));
    }
    let partition_child_rows = transaction
        .query(
            "select parent.relname, pg_catalog.pg_get_expr(child.relpartbound, child.oid) \
             from pg_catalog.pg_inherits inheritance \
             join pg_catalog.pg_class parent on parent.oid = inheritance.inhparent \
             join pg_catalog.pg_namespace n on n.oid = parent.relnamespace \
             join pg_catalog.pg_class child on child.oid = inheritance.inhrelid \
             where n.nspname = current_schema() \
               and parent.relkind = 'p' \
               and child.relispartition \
             order by parent.relname, child.relname",
            &[],
        )
        .await
        .context("read durable PostgreSQL partition bounds")?;
    let mut partition_bounds = BTreeMap::<String, Vec<String>>::new();
    for row in partition_child_rows {
        let bound: Option<String> = row.get(1);
        let bound = bound.context("durable PostgreSQL partition child has no bound")?;
        partition_bounds.entry(row.get(0)).or_default().push(bound);
    }
    let constraint_rows = transaction
        .query(
            "select c.relname, constraint_row.conname \
             from pg_catalog.pg_constraint constraint_row \
             join pg_catalog.pg_class c on c.oid = constraint_row.conrelid \
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace \
             where n.nspname = current_schema()",
            &[],
        )
        .await
        .context("read durable PostgreSQL table constraints")?;
    let mut constraints = BTreeMap::<String, BTreeSet<String>>::new();
    for row in constraint_rows {
        constraints
            .entry(row.get(0))
            .or_default()
            .insert(row.get(1));
    }

    // `archive_transfer` is shared cold-tier infrastructure rather than an
    // application projection, so it is intentionally absent from the
    // generated durable-schema manifest. Verify its migration-owned shape
    // explicitly; `CREATE TABLE IF NOT EXISTS` must not adopt a malformed
    // pre-existing ledger.
    let archive_transfer = actual_tables
        .get("archive_transfer")
        .context("archive_transfer table is missing")?;
    if archive_transfer.relkind != "r" {
        bail!("archive_transfer has incompatible relation kind");
    }
    let expected_archive_transfer_columns = [
        ("resource", "text", true),
        ("row_id", "numeric(20,0)", true),
        ("organization_id", "numeric(20,0)", true),
        ("archive_version", "bigint", true),
        ("payload_checksum", "text", true),
        ("pg_transferred_at", "timestamp with time zone", true),
        ("stdb_finalized_at", "timestamp with time zone", false),
    ];
    for (column, expected_type, expected_not_null) in expected_archive_transfer_columns {
        let (actual_type, actual_not_null) = archive_transfer
            .columns
            .get(column)
            .with_context(|| format!("archive_transfer lacks required column '{column}'"))?;
        if actual_type != expected_type || *actual_not_null != expected_not_null {
            bail!("archive_transfer column '{column}' has incompatible type or nullability");
        }
    }
    let archive_indexes = indexes
        .get("archive_transfer")
        .map(Vec::as_slice)
        .unwrap_or_default();
    let archive_primary = ["resource".to_string(), "row_id".to_string()];
    if !archive_indexes
        .iter()
        .any(|(name, primary, unique, columns)| {
            name == "archive_transfer_pkey" && *primary && *unique && columns == &archive_primary
        })
    {
        bail!("archive_transfer has an incompatible primary key");
    }
    let archive_org_index = ["organization_id".to_string()];
    if !archive_indexes
        .iter()
        .any(|(name, primary, unique, columns)| {
            name == "archive_transfer_org" && !*primary && !*unique && columns == &archive_org_index
        })
    {
        bail!("archive_transfer lacks its organization index");
    }

    for (table, expected) in expected_tables {
        if expected["applicable"].as_bool() != Some(true) {
            continue;
        }
        let actual = actual_tables
            .get(table)
            .with_context(|| format!("durable PostgreSQL table '{table}' is missing"))?;
        let access_path = expected["postgres_access_path"]
            .as_str()
            .context("durable PostgreSQL table lacks access path")?;
        let allowed_relkind = actual.relkind == "r"
            || (access_path == "organization_partition" && actual.relkind == "p");
        if !allowed_relkind {
            bail!("durable PostgreSQL table '{table}' has incompatible relation kind");
        }
        for column in expected["columns"]
            .as_array()
            .context("durable PostgreSQL table lacks columns")?
        {
            let name = column["name"]
                .as_str()
                .context("durable PostgreSQL column lacks name")?;
            let expected_type = column["pg_type"]
                .as_str()
                .context("durable PostgreSQL column lacks PG type")?
                .to_ascii_lowercase();
            let expected_not_null = column["nullable"].as_bool() == Some(false);
            let (actual_type, actual_not_null) = actual.columns.get(name).with_context(|| {
                format!("durable PostgreSQL table '{table}' lacks column '{name}'")
            })?;
            if actual_type != &expected_type || *actual_not_null != expected_not_null {
                bail!(
                    "durable PostgreSQL table '{table}' column '{name}' has incompatible type or nullability"
                );
            }
        }

        let primary_key = expected["primary_key"]["column"]
            .as_str()
            .context("durable PostgreSQL table lacks primary key")?;
        let table_indexes = indexes.get(table).map(Vec::as_slice).unwrap_or_default();
        let legacy_primary = vec![primary_key.to_string()];
        let organization_column = expected["organization_column"].as_str();
        let partition_primary = organization_column.and_then(|organization| {
            (organization != primary_key)
                .then(|| vec![organization.to_string(), primary_key.to_string()])
        });
        let has_primary = table_indexes.iter().any(|(_, primary, _, columns)| {
            *primary
                && (columns == &legacy_primary
                    || partition_primary
                        .as_ref()
                        .is_some_and(|value| columns == value))
        });
        if !has_primary {
            bail!("durable PostgreSQL table '{table}' has incompatible primary key");
        }
        for expected_index in expected["indexes"]
            .as_array()
            .context("durable PostgreSQL table lacks index metadata")?
        {
            let index_name = expected_index["name"]
                .as_str()
                .context("durable PostgreSQL index lacks name")?;
            let persisted_index_name = postgres_identifier(index_name);
            let index_unique = expected_index["unique"]
                .as_bool()
                .context("durable PostgreSQL index lacks uniqueness")?;
            let index_columns = expected_index["columns"]
                .as_array()
                .context("durable PostgreSQL index lacks columns")?
                .iter()
                .map(|column| {
                    column
                        .as_str()
                        .map(str::to_string)
                        .context("durable PostgreSQL index column is not a string")
                })
                .collect::<Result<Vec<_>>>()?;
            let matches = table_indexes.iter().any(|(name, _, unique, columns)| {
                name == &persisted_index_name
                    && *unique == index_unique
                    && columns == &index_columns
            });
            if !matches {
                bail!("durable PostgreSQL table '{table}' lacks declared index '{index_name}'");
            }
        }
        if let Some(organization) = organization_column {
            let tenant_leading = table_indexes.iter().any(|(_, _, _, columns)| {
                columns.first().is_some_and(|value| value == organization)
            });
            if !tenant_leading {
                bail!("durable PostgreSQL table '{table}' lacks a tenant-leading index");
            }
            if access_path == "organization_partition" {
                let conflict_columns = vec![organization.to_string(), primary_key.to_string()];
                let tenant_unique = table_indexes
                    .iter()
                    .any(|(_, _, unique, columns)| *unique && columns == &conflict_columns);
                if !tenant_unique {
                    bail!("durable PostgreSQL table '{table}' lacks its tenant-safe unique index");
                }
            }
        }
        if actual.relkind == "p" {
            let expected_partition = expected["partition"]
                .as_object()
                .context("partitioned durable PostgreSQL table lacks partition metadata")?;
            let expected_column = expected_partition["column"]
                .as_str()
                .context("partition metadata lacks column")?;
            let modulus = expected_partition["modulus"]
                .as_u64()
                .context("partition metadata lacks modulus")?;
            let (strategy, columns) = partitions.get(table).with_context(|| {
                format!("durable PostgreSQL table '{table}' lacks partition-key metadata")
            })?;
            if strategy != "h" || columns != &vec![expected_column.to_string()] {
                bail!("durable PostgreSQL table '{table}' has incompatible partition key");
            }
            let bounds = partition_bounds
                .get(table)
                .map(Vec::as_slice)
                .unwrap_or_default();
            if bounds.len() != modulus as usize {
                bail!("durable PostgreSQL table '{table}' has incomplete partition coverage");
            }
            for remainder in 0..modulus {
                let marker = format!("modulus {modulus}, remainder {remainder}");
                if !bounds
                    .iter()
                    .any(|bound| bound.to_ascii_lowercase().contains(&marker))
                {
                    bail!(
                        "durable PostgreSQL table '{table}' lacks hash partition remainder {remainder}"
                    );
                }
            }
        }

        let required_constraints: &[&str] = match table.as_str() {
            "organization_commit" => &[
                "organization_commit_pkey",
                "organization_commit_org_sequence_key",
            ],
            "organization_row_change" => &[
                "organization_row_change_pkey",
                "organization_row_change_commit_fk",
                "organization_row_change_commit_ordinal_key",
                "organization_row_change_kind_check",
                "organization_row_change_payload_check",
            ],
            _ => &[],
        };
        let actual_constraints = constraints.get(table);
        for constraint in required_constraints {
            if !actual_constraints.is_some_and(|names| names.contains(*constraint)) {
                bail!(
                    "durable PostgreSQL table '{table}' lacks required constraint '{constraint}'"
                );
            }
        }
    }
    Ok(())
}

/// Apply all pending durable-schema migrations.
///
/// The migration history check, each DDL statement, and its history insert
/// execute under one transaction-scoped advisory lock. A failed migration
/// rolls back both schema changes and its history row, so a retry starts from
/// the last known-good prefix. Existing databases created by the former
/// `CREATE IF NOT EXISTS` startup path are adopted by replaying the
/// idempotent baseline statements and recording their checksums.
pub async fn ensure_schema(pool: &Pool) -> Result<()> {
    let mut client = pool
        .get()
        .await
        .context("get PG client for migration runner")?;
    let transaction = client
        .transaction()
        .await
        .context("begin PostgreSQL migration transaction")?;

    transaction
        .batch_execute(MIGRATION_TABLE_DDL)
        .await
        .context("bootstrap PostgreSQL migration history")?;
    transaction
        .execute(
            "select pg_advisory_xact_lock($1::bigint)",
            &[&MIGRATION_LOCK_KEY],
        )
        .await
        .context("lock PostgreSQL migration runner")?;

    let rows = transaction
        .query(
            "select version, name, change_set, phase, checksum from lumiere_platform.schema_migration order by version asc",
            &[],
        )
        .await
        .context("read PostgreSQL migration history")?;
    let applied = rows
        .into_iter()
        .map(|row| AppliedMigration {
            version: row.get("version"),
            name: row.get("name"),
            change_set: row.get("change_set"),
            phase: row.get("phase"),
            checksum: row.get("checksum"),
        })
        .collect::<Vec<_>>();
    let first_pending = first_pending_migration(&applied, MIGRATIONS)
        .context("validate PostgreSQL migration history")?;

    for migration in MIGRATIONS.iter().skip(first_pending) {
        let checksum = migration_checksum(migration.sql);
        transaction
            .batch_execute(migration.sql)
            .await
            .with_context(|| {
                format!(
                    "apply PostgreSQL migration {} ({})",
                    migration.version, migration.name
                )
            })?;
        transaction
            .execute(
                "insert into lumiere_platform.schema_migration (version, name, change_set, phase, checksum) values ($1, $2, $3, $4, $5)",
                &[&migration.version, &migration.name, &migration.change_set, &migration.phase.as_str(), &checksum],
            )
            .await
            .with_context(|| {
                format!(
                    "record PostgreSQL migration {} ({})",
                    migration.version, migration.name
                )
            })?;
    }

    verify_durable_schema(&transaction)
        .await
        .context("verify durable PostgreSQL schema")?;

    transaction
        .commit()
        .await
        .context("commit PostgreSQL migrations")?;
    Ok(())
}

/// Verify that PostgreSQL has the exact migration prefix required by this
/// application binary without applying or modifying schema state.
pub async fn check_schema_ready(pool: &Pool) -> Result<i64> {
    let client = pool
        .get()
        .await
        .context("get PG client for migration readiness")?;
    let rows = client
        .query(
            "select version, name, change_set, phase, checksum from lumiere_platform.schema_migration order by version asc",
            &[],
        )
        .await
        .context("read PostgreSQL migration history for readiness")?;
    let applied = rows
        .into_iter()
        .map(|row| AppliedMigration {
            version: row.get("version"),
            name: row.get("name"),
            change_set: row.get("change_set"),
            phase: row.get("phase"),
            checksum: row.get("checksum"),
        })
        .collect::<Vec<_>>();
    let first_pending = first_pending_migration(&applied, MIGRATIONS)
        .context("validate PostgreSQL migration readiness")?;
    if first_pending != MIGRATIONS.len() {
        bail!(
            "PostgreSQL migration {} ({}) has not been applied",
            MIGRATIONS[first_pending].version,
            MIGRATIONS[first_pending].name
        );
    }
    Ok(MIGRATIONS.last().map_or(0, |migration| migration.version))
}

#[cfg(test)]
mod tests {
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
        assert!(migration.sql.contains(
            "create unique index if not exists \"tax_deadline_status_job_organization_id\""
        ));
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
            postgres_identifier(
                "contact_identity_verification_authority_organization_authority_key"
            ),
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
}

#[cfg(test)]
mod postgres_compatibility_tests;
