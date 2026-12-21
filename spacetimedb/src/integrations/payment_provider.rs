//! Mobile-money & external payment provider integration — canonical truth layer.
//!
//! SpacetimeDB is the single source of truth for:
//!   - `PaymentProviderConnection`: company-scoped wallet provider configuration
//!     (stores only opaque secret references, never raw API keys or tokens).
//!   - `PaymentProviderPrincipal`: dedicated server/worker identity permitted to
//!     persist verified provider facts.
//!   - `PaymentCollectionIntent`: canonical lifecycle of every collection prompt
//!     (e.g. MTN MoMo `requesttopay`), with masked/hashed payer MSISDN.
//!   - `PaymentProviderEventReceipt`: immutable replay ledger of verified
//!     provider callbacks and active status confirmations.
//!
//! Reducers never perform HTTP calls. Raw encrypted secrets and ephemeral
//! webhook/polling queues live in private PostgreSQL (`lumiere_payments`) inside
//! `api-server` and `payment-integration-worker`.

use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::journal_entries::account_move;
use crate::accounting::payment_management::{
    create_payment_transaction_impl, payment_account, post_payment_transaction_impl,
    CreatePaymentTransactionParams,
};
use crate::accounting::relations::{require_active_currency_id, require_active_journal};
use crate::core::business_changes::write_business_audit;
use crate::core::organization::require_company_in_organization;
use crate::core::reconstruction::require_writes_unfenced;
use crate::crm::contacts::contact;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::integrations::OrganizationIntegration;
use crate::types::{
    IntegrationStatus, IntegrationType, JournalType, PartnerType, PaymentDirection,
    PaymentIntentState, PaymentProviderCode, PaymentProviderEnvironment, PaymentProviderMode,
    SyncStatus,
};

const MAX_DISPLAY_LEN: usize = 128;
const MAX_REF_LEN: usize = 255;
const MAX_NOTE_LEN: usize = 160;
const MAX_ERROR_LEN: usize = 512;

// ── Tables ────────────────────────────────────────────────────────────────────

/// Canonical payment provider connection linked 1:1 to a `PaymentAccount`.
///
/// Only opaque references (`credentials_reference`, `webhook_secret_reference`)
/// are stored here. Actual API keys and webhook tokens live encrypted in the
/// private `lumiere_payments` PostgreSQL schema.
#[derive(Clone, Debug)]
#[spacetimedb::table(
    accessor = payment_provider_connection,
    public,
    index(accessor = pay_conn_by_org, btree(columns = [organization_id])),
    index(accessor = pay_conn_by_company, btree(columns = [company_id])),
    index(accessor = pay_conn_by_account, btree(columns = [payment_account_id]))
)]
pub struct PaymentProviderConnection {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub payment_account_id: u64,
    /// Server-derived uniqueness key: `"{organization_id}:{company_id}:{payment_account_id}"`.
    #[unique]
    pub organization_account_key: String,
    pub provider_code: PaymentProviderCode,
    pub mode: PaymentProviderMode,
    pub environment: PaymentProviderEnvironment,
    pub country_code: String,
    pub currency_code: String,
    pub target_environment: String,
    pub display_name: String,
    pub display_number: String,
    /// `"msisdn"` or `"merchant_code"`.
    pub identifier_kind: String,
    pub account_holder_name: Option<String>,
    pub show_on_invoices: bool,
    /// Opaque reference to encrypted secret payload in private storage.
    pub credentials_reference: String,
    /// Opaque reference to encrypted webhook token in private storage.
    pub webhook_secret_reference: String,
    pub webhook_url: Option<String>,
    pub status: IntegrationStatus,
    pub sync_status: SyncStatus,
    pub last_health_check: Option<Timestamp>,
    pub last_error: Option<String>,
    pub error_count: u32,
    pub is_active: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
    pub created_by: Identity,
    pub updated_by: Identity,
    pub metadata: Option<String>,
}

impl OrganizationIntegration for PaymentProviderConnection {
    fn organization_id(&self) -> u64 {
        self.organization_id
    }

    fn is_active(&self) -> bool {
        self.is_active && self.deleted_at.is_none()
    }

    fn integration_type(&self) -> IntegrationType {
        IntegrationType::MobileMoney
    }
}

/// Dedicated server/worker identity permitted to persist verified provider facts
/// for a specific `PaymentProviderConnection`.
///
/// Private table: browser clients never subscribe to executor identities.
#[derive(Clone, Debug)]
#[spacetimedb::table(
    accessor = payment_provider_principal,
    index(accessor = pay_principal_by_org, btree(columns = [organization_id])),
    index(accessor = pay_principal_by_conn, btree(columns = [connection_id])),
    index(accessor = pay_principal_by_executor, btree(columns = [executor_identity]))
)]
pub struct PaymentProviderPrincipal {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub connection_id: u64,
    pub executor_identity: Identity,
    pub is_active: bool,
    pub registered_by: Identity,
    pub registered_at: Timestamp,
    pub retired_at: Option<Timestamp>,
}

/// Canonical record of a mobile-money collection prompt (e.g. MTN MoMo `requesttopay`).
///
/// Stores only masked and SHA-256-hashed payer phone numbers so raw MSISDNs are
/// not exposed to public table subscribers.
#[derive(Clone, Debug)]
#[spacetimedb::table(
    accessor = payment_collection_intent,
    public,
    index(accessor = pay_intent_by_org, btree(columns = [organization_id])),
    index(accessor = pay_intent_by_company, btree(columns = [company_id])),
    index(accessor = pay_intent_by_conn, btree(columns = [connection_id])),
    index(accessor = pay_intent_by_state, btree(columns = [state]))
)]
pub struct PaymentCollectionIntent {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub connection_id: u64,
    pub payment_account_id: u64,
    /// Idempotency UUID sent as the provider `X-Reference-Id`.
    #[unique]
    pub intent_key: String,
    pub partner_id: u64,
    pub source_move_id: Option<u64>,
    pub currency_id: u64,
    /// Exact decimal/integer string to prevent floating-point drift (e.g. `"25000"`).
    pub amount_text: String,
    pub currency_code: String,
    pub counterparty_msisdn_masked: String,
    pub counterparty_msisdn_hash: String,
    pub payer_message: Option<String>,
    pub payee_note: Option<String>,
    pub state: PaymentIntentState,
    pub provider_status: Option<String>,
    pub financial_transaction_id: Option<String>,
    pub failure_reason: Option<String>,
    pub payment_transaction_id: Option<u64>,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub verified_at: Option<Timestamp>,
    pub materialized_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

/// Immutable replay ledger for verified provider callbacks and active status checks.
///
/// Private table: raw provider event digests remain internal.
#[derive(Clone, Debug)]
#[spacetimedb::table(
    accessor = payment_provider_event_receipt,
    index(accessor = pay_receipt_by_org, btree(columns = [organization_id])),
    index(accessor = pay_receipt_by_conn, btree(columns = [connection_id])),
    index(accessor = pay_receipt_by_intent, btree(columns = [intent_id]))
)]
pub struct PaymentProviderEventReceipt {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub connection_id: u64,
    pub intent_id: u64,
    /// Server-derived uniqueness key: `"{organization_id}:{connection_id}:{event_key}"`.
    #[unique]
    pub organization_event_key: String,
    pub event_key: String,
    pub event_fingerprint: String,
    pub provider_reference: String,
    pub financial_transaction_id: Option<String>,
    pub verified_status: String,
    pub amount_text: String,
    pub currency_code: String,
    pub recorded_by: Identity,
    pub recorded_at: Timestamp,
}

// ── Params ────────────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpsertPaymentProviderConnectionParams {
    pub company_id: u64,
    pub payment_account_id: u64,
    pub mode: PaymentProviderMode,
    pub environment: PaymentProviderEnvironment,
    pub country_code: String,
    pub currency_code: String,
    pub target_environment: String,
    pub display_name: String,
    pub display_number: String,
    pub identifier_kind: String,
    pub account_holder_name: Option<String>,
    pub show_on_invoices: bool,
    pub credentials_reference: String,
    pub webhook_secret_reference: String,
    pub webhook_url: Option<String>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RegisterPaymentProviderPrincipalParams {
    pub connection_id: u64,
    pub executor_identity: Identity,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePaymentCollectionIntentParams {
    pub company_id: u64,
    pub connection_id: u64,
    pub intent_key: String,
    pub partner_id: u64,
    pub source_move_id: Option<u64>,
    pub currency_id: u64,
    pub amount_text: String,
    pub currency_code: String,
    pub counterparty_msisdn_masked: String,
    pub counterparty_msisdn_hash: String,
    pub payer_message: Option<String>,
    pub payee_note: Option<String>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RecordPaymentIntentSubmissionParams {
    pub connection_id: u64,
    pub intent_id: u64,
    pub state: PaymentIntentState,
    pub provider_status: Option<String>,
    pub failure_reason: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RecordPaymentProviderVerificationParams {
    pub connection_id: u64,
    pub intent_id: u64,
    pub event_key: String,
    pub event_fingerprint: String,
    pub provider_reference: String,
    pub verified_status: String,
    pub target_state: PaymentIntentState,
    pub financial_transaction_id: Option<String>,
    pub amount_text: String,
    pub currency_code: String,
    pub failure_reason: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RecordPaymentProviderHealthParams {
    pub connection_id: u64,
    pub healthy: bool,
    pub error_message: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct MaterializePaymentCollectionIntentParams {
    pub company_id: u64,
    pub intent_id: u64,
    pub auto_post: bool,
}

// ── Validation helpers ────────────────────────────────────────────────────────

fn validate_country_code(code: &str) -> Result<String, String> {
    let trimmed = code.trim().to_ascii_uppercase();
    if trimmed.len() != 2 || !trimmed.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("country_code must be a 2-letter ISO code".to_string());
    }
    Ok(trimmed)
}

fn validate_currency_code(code: &str) -> Result<String, String> {
    let trimmed = code.trim().to_ascii_uppercase();
    if trimmed.len() != 3 || !trimmed.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("currency_code must be a 3-letter ISO code".to_string());
    }
    Ok(trimmed)
}

fn validate_identifier_kind(kind: &str) -> Result<String, String> {
    let trimmed = kind.trim().to_ascii_lowercase();
    match trimmed.as_str() {
        "msisdn" | "merchant_code" => Ok(trimmed),
        _ => Err("identifier_kind must be 'msisdn' or 'merchant_code'".to_string()),
    }
}

fn validate_secret_reference(label: &str, value: &str, required: bool) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return if required {
            Err(format!("{label} is required"))
        } else {
            Ok(String::new())
        };
    }
    if trimmed.len() > MAX_REF_LEN || !trimmed.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(format!(
            "{label} must be a non-empty opaque ASCII reference"
        ));
    }
    if !(trimmed.starts_with("pg://")
        || trimmed.starts_with("vault://")
        || trimmed.starts_with("env://")
        || trimmed.starts_with("secret://"))
    {
        return Err(format!(
            "{label} must be an opaque store reference (pg://, vault://, env://, or secret://)"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_bounded_text(label: &str, value: &str, max_len: usize) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} cannot be empty"));
    }
    if trimmed.len() > max_len {
        return Err(format!("{label} exceeds {max_len} characters"));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_text(
    label: &str,
    value: Option<String>,
    max_len: usize,
) -> Result<Option<String>, String> {
    match value {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.len() > max_len {
                Err(format!("{label} exceeds {max_len} characters"))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        None => Ok(None),
    }
}

fn validate_hex_64(label: &str, value: &str) -> Result<String, String> {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("{label} must be a 64-character hex SHA-256 digest"));
    }
    Ok(trimmed)
}

fn validate_intent_key(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if !(16..=128).contains(&trimmed.len())
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("intent_key must be 16..=128 ASCII alphanumeric/-/_ characters".to_string());
    }
    Ok(trimmed.to_string())
}

/// Normalize a strictly positive unsigned decimal string (no sign, no spaces)
/// so `"25000"`, `"25000.0"`, and `"25000.00"` compare equal.
fn normalize_amount_text(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return Err("amount_text must be a non-empty positive amount".to_string());
    }
    let mut parts = trimmed.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next();
    if parts.next().is_some()
        || int_part.is_empty()
        || !int_part.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(
            "amount_text must contain only digits and at most one decimal point".to_string(),
        );
    }
    let clean_int = int_part.trim_start_matches('0');
    let clean_int = if clean_int.is_empty() { "0" } else { clean_int };
    let clean_frac = match frac_part {
        Some(f) => {
            if f.is_empty() || !f.bytes().all(|b| b.is_ascii_digit()) {
                return Err("amount_text fractional part must contain only digits".to_string());
            }
            f.trim_end_matches('0')
        }
        None => "",
    };
    if clean_int == "0" && clean_frac.is_empty() {
        return Err("amount_text must be strictly positive".to_string());
    }
    if clean_frac.is_empty() {
        Ok(clean_int.to_string())
    } else {
        Ok(format!("{clean_int}.{clean_frac}"))
    }
}

fn load_active_connection(
    ctx: &ReducerContext,
    organization_id: u64,
    connection_id: u64,
) -> Result<PaymentProviderConnection, String> {
    let conn = ctx
        .db
        .payment_provider_connection()
        .id()
        .find(&connection_id)
        .ok_or("payment provider connection not found")?;
    if conn.organization_id != organization_id {
        return Err("payment provider connection belongs to a different organization".to_string());
    }
    if conn.deleted_at.is_some() {
        return Err("payment provider connection is deleted".to_string());
    }
    if !conn.is_active {
        return Err("payment provider connection is inactive".to_string());
    }
    Ok(conn)
}

fn require_provider_principal(
    ctx: &ReducerContext,
    organization_id: u64,
    connection_id: u64,
) -> Result<PaymentProviderConnection, String> {
    let conn = load_active_connection(ctx, organization_id, connection_id)?;
    let principals: Vec<_> = ctx
        .db
        .payment_provider_principal()
        .pay_principal_by_conn()
        .filter(&connection_id)
        .filter(|p| p.organization_id == organization_id && p.is_active)
        .collect();
    if principals.len() > 1 {
        return Err("multiple active payment provider principals exist".to_string());
    }
    let principal = principals
        .first()
        .ok_or("no active payment provider principal is registered for this connection")?;
    if principal.executor_identity != ctx.sender() {
        return Err("caller is not the registered payment provider principal".to_string());
    }
    Ok(conn)
}

// ── Session reducers ──────────────────────────────────────────────────────────

/// Create or update the canonical `PaymentProviderConnection` for a `PaymentAccount`.
///
/// Only opaque references to encrypted secrets are stored; raw credentials must
/// be written to private storage before calling this reducer.
#[reducer]
pub fn upsert_payment_provider_connection(
    ctx: &ReducerContext,
    organization_id: u64,
    params: UpsertPaymentProviderConnectionParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&params.payment_account_id)
        .ok_or("payment account not found")?;
    if account.organization_id != organization_id || account.company_id != params.company_id {
        return Err("payment account belongs to a different organization or company".to_string());
    }
    if account.archived_at.is_some() {
        return Err("cannot configure a provider connection on an archived account".to_string());
    }

    let journal = require_active_journal(
        ctx,
        organization_id,
        params.company_id,
        account.account_journal_id,
        "payment provider connection",
    )?;
    if !matches!(journal.type_, JournalType::Bank | JournalType::Cash) {
        return Err("payment provider account journal must be of type Bank or Cash".to_string());
    }

    let country_code = validate_country_code(&params.country_code)?;
    let currency_code = validate_currency_code(&params.currency_code)?;
    let identifier_kind = validate_identifier_kind(&params.identifier_kind)?;
    let target_environment =
        validate_bounded_text("target_environment", &params.target_environment, 64)?;
    let display_name =
        validate_bounded_text("display_name", &params.display_name, MAX_DISPLAY_LEN)?;
    let display_number =
        validate_bounded_text("display_number", &params.display_number, MAX_DISPLAY_LEN)?;
    let account_holder_name = validate_optional_text(
        "account_holder_name",
        params.account_holder_name,
        MAX_DISPLAY_LEN,
    )?;
    let direct = params.mode == PaymentProviderMode::DirectApi;
    let credentials_reference = validate_secret_reference(
        "credentials_reference",
        &params.credentials_reference,
        direct,
    )?;
    let webhook_secret_reference = validate_secret_reference(
        "webhook_secret_reference",
        &params.webhook_secret_reference,
        direct,
    )?;
    let webhook_url = validate_optional_text("webhook_url", params.webhook_url, MAX_REF_LEN)?;
    if let Some(ref url) = webhook_url {
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err("webhook_url must start with https:// or http://".to_string());
        }
    }

    let org_account_key = format!(
        "{}:{}:{}",
        organization_id, params.company_id, params.payment_account_id
    );

    if let Some(existing) = ctx
        .db
        .payment_provider_connection()
        .organization_account_key()
        .find(&org_account_key)
    {
        check_permission(ctx, organization_id, "payment_account", "write")?;
        let status = if !params.is_active {
            IntegrationStatus::Inactive
        } else if direct && existing.status == IntegrationStatus::Inactive {
            IntegrationStatus::Pending
        } else if !direct {
            IntegrationStatus::Active
        } else {
            existing.status.clone()
        };
        let sync_status = if direct {
            if existing.last_health_check.is_some() && existing.last_error.is_none() {
                SyncStatus::Connected
            } else {
                SyncStatus::PendingAuth
            }
        } else {
            SyncStatus::Disconnected
        };
        let updated = ctx
            .db
            .payment_provider_connection()
            .id()
            .update(PaymentProviderConnection {
                mode: params.mode,
                environment: params.environment,
                country_code,
                currency_code,
                target_environment,
                display_name,
                display_number,
                identifier_kind,
                account_holder_name,
                show_on_invoices: params.show_on_invoices,
                credentials_reference,
                webhook_secret_reference,
                webhook_url,
                status,
                sync_status,
                is_active: params.is_active,
                deleted_at: None,
                updated_at: ctx.timestamp,
                updated_by: ctx.sender(),
                metadata: params.metadata,
                ..existing
            });
        write_business_audit(
            ctx,
            organization_id,
            "upsert_payment_provider_connection",
            AuditLogParams {
                company_id: Some(params.company_id),
                table_name: "payment_provider_connection",
                record_id: updated.id,
                action: "UPDATE",
                old_values: None,
                new_values: Some(
                    serde_json::json!({
                        "payment_account_id": updated.payment_account_id,
                        "mode": format!("{:?}", updated.mode),
                        "environment": format!("{:?}", updated.environment),
                        "is_active": updated.is_active,
                    })
                    .to_string(),
                ),
                changed_fields: vec!["configuration".to_string()],
                metadata: None,
            },
        )?;
        return Ok(());
    }

    check_permission(ctx, organization_id, "payment_account", "create")?;
    let status = if !params.is_active {
        IntegrationStatus::Inactive
    } else if direct {
        IntegrationStatus::Pending
    } else {
        IntegrationStatus::Active
    };
    let sync_status = if direct {
        SyncStatus::PendingAuth
    } else {
        SyncStatus::Disconnected
    };
    let inserted = ctx
        .db
        .payment_provider_connection()
        .insert(PaymentProviderConnection {
            id: 0,
            organization_id,
            company_id: params.company_id,
            payment_account_id: params.payment_account_id,
            organization_account_key: org_account_key,
            provider_code: account.provider_code,
            mode: params.mode,
            environment: params.environment,
            country_code,
            currency_code,
            target_environment,
            display_name,
            display_number,
            identifier_kind,
            account_holder_name,
            show_on_invoices: params.show_on_invoices,
            credentials_reference,
            webhook_secret_reference,
            webhook_url,
            status,
            sync_status,
            last_health_check: None,
            last_error: None,
            error_count: 0,
            is_active: params.is_active,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            deleted_at: None,
            created_by: ctx.sender(),
            updated_by: ctx.sender(),
            metadata: params.metadata,
        });

    write_business_audit(
        ctx,
        organization_id,
        "upsert_payment_provider_connection",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_provider_connection",
            record_id: inserted.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "payment_account_id": inserted.payment_account_id,
                    "mode": format!("{:?}", inserted.mode),
                    "environment": format!("{:?}", inserted.environment),
                })
                .to_string(),
            ),
            changed_fields: vec!["created".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Soft-delete a payment provider connection.
#[reducer]
pub fn delete_payment_provider_connection(
    ctx: &ReducerContext,
    organization_id: u64,
    connection_id: u64,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    check_permission(ctx, organization_id, "payment_account", "archive")?;
    let conn = ctx
        .db
        .payment_provider_connection()
        .id()
        .find(&connection_id)
        .ok_or("payment provider connection not found")?;
    if conn.organization_id != organization_id {
        return Err("payment provider connection belongs to a different organization".to_string());
    }
    if conn.deleted_at.is_some() {
        return Err("payment provider connection is already deleted".to_string());
    }
    let company_id = conn.company_id;
    ctx.db
        .payment_provider_connection()
        .id()
        .update(PaymentProviderConnection {
            status: IntegrationStatus::Inactive,
            sync_status: SyncStatus::Disconnected,
            is_active: false,
            deleted_at: Some(ctx.timestamp),
            updated_at: ctx.timestamp,
            updated_by: ctx.sender(),
            ..conn
        });

    write_business_audit(
        ctx,
        organization_id,
        "delete_payment_provider_connection",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "payment_provider_connection",
            record_id: connection_id,
            action: "DELETE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["is_active".to_string(), "deleted_at".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Register the dedicated server/worker executor identity for a connection.
///
/// The executor must be distinct from the registering administrator (mirroring
/// `register_crm_provider_principal`). Any previously active principal is retired.
#[reducer]
pub fn register_payment_provider_principal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RegisterPaymentProviderPrincipalParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    check_permission(ctx, organization_id, "payment_account", "write")?;
    let conn = load_active_connection(ctx, organization_id, params.connection_id)?;
    if params.executor_identity == ctx.sender() {
        return Err(
            "provider principal must be distinct from the registering administrator".to_string(),
        );
    }

    let active: Vec<_> = ctx
        .db
        .payment_provider_principal()
        .pay_principal_by_conn()
        .filter(&params.connection_id)
        .filter(|p| p.organization_id == organization_id && p.is_active)
        .collect();
    if active.len() == 1 && active[0].executor_identity == params.executor_identity {
        return Ok(());
    }
    for old in active {
        ctx.db
            .payment_provider_principal()
            .id()
            .update(PaymentProviderPrincipal {
                is_active: false,
                retired_at: Some(ctx.timestamp),
                ..old
            });
    }

    let inserted = ctx
        .db
        .payment_provider_principal()
        .insert(PaymentProviderPrincipal {
            id: 0,
            organization_id,
            connection_id: params.connection_id,
            executor_identity: params.executor_identity,
            is_active: true,
            registered_by: ctx.sender(),
            registered_at: ctx.timestamp,
            retired_at: None,
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(conn.company_id),
            table_name: "payment_provider_principal",
            record_id: inserted.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "connection_id": params.connection_id }).to_string(),
            ),
            changed_fields: vec!["executor_identity".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

/// Retire the active server/worker executor identity for a connection.
#[reducer]
pub fn retire_payment_provider_principal(
    ctx: &ReducerContext,
    organization_id: u64,
    connection_id: u64,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    check_permission(ctx, organization_id, "payment_account", "write")?;
    let conn = ctx
        .db
        .payment_provider_connection()
        .id()
        .find(&connection_id)
        .ok_or("payment provider connection not found")?;
    if conn.organization_id != organization_id {
        return Err("payment provider connection belongs to a different organization".to_string());
    }
    let active: Vec<_> = ctx
        .db
        .payment_provider_principal()
        .pay_principal_by_conn()
        .filter(&connection_id)
        .filter(|p| p.organization_id == organization_id && p.is_active)
        .collect();
    for old in active {
        ctx.db
            .payment_provider_principal()
            .id()
            .update(PaymentProviderPrincipal {
                is_active: false,
                retired_at: Some(ctx.timestamp),
                ..old
            });
    }
    Ok(())
}

/// Record a new `Prepared` collection intent before calling the provider API.
///
/// Idempotent on `intent_key`: if an identical intent already exists for the
/// same organization/company/amount/currency/partner, succeeds as a replay.
#[reducer]
pub fn create_payment_collection_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentCollectionIntentParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    check_permission(ctx, organization_id, "payment_transaction", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let intent_key = validate_intent_key(&params.intent_key)?;
    let amount_text = normalize_amount_text(&params.amount_text)?;
    let currency_code = validate_currency_code(&params.currency_code)?;
    let masked = validate_bounded_text(
        "counterparty_msisdn_masked",
        &params.counterparty_msisdn_masked,
        32,
    )?;
    let msisdn_hash =
        validate_hex_64("counterparty_msisdn_hash", &params.counterparty_msisdn_hash)?;
    let payer_message =
        validate_optional_text("payer_message", params.payer_message, MAX_NOTE_LEN)?;
    let payee_note = validate_optional_text("payee_note", params.payee_note, MAX_NOTE_LEN)?;

    if let Some(existing) = ctx
        .db
        .payment_collection_intent()
        .intent_key()
        .find(&intent_key)
    {
        if existing.organization_id == organization_id
            && existing.company_id == params.company_id
            && existing.connection_id == params.connection_id
            && existing.partner_id == params.partner_id
            && existing.amount_text == amount_text
            && existing.currency_code == currency_code
            && existing.counterparty_msisdn_hash == msisdn_hash
            && existing.source_move_id == params.source_move_id
        {
            return Ok(());
        }
        return Err("intent_key already exists with conflicting payment parameters".to_string());
    }

    let conn = load_active_connection(ctx, organization_id, params.connection_id)?;
    if conn.company_id != params.company_id {
        return Err("payment provider connection belongs to a different company".to_string());
    }
    if conn.mode != PaymentProviderMode::DirectApi {
        return Err("payment provider connection is in manual mode".to_string());
    }
    if conn.currency_code != currency_code {
        return Err(format!(
            "currency_code '{}' does not match connection currency '{}'",
            currency_code, conn.currency_code
        ));
    }

    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&conn.payment_account_id)
        .ok_or("payment account not found")?;
    if account.archived_at.is_some() || !account.active {
        return Err("payment account is archived or inactive".to_string());
    }
    require_active_currency_id(ctx, params.currency_id, "payment collection intent")?;
    if account.currency_id != params.currency_id {
        return Err("currency_id does not match payment account currency".to_string());
    }

    let partner = ctx
        .db
        .contact()
        .id()
        .find(&params.partner_id)
        .ok_or("payment collection partner not found")?;
    if partner.organization_id != organization_id
        || partner.company_id.is_some_and(|id| id != params.company_id)
        || !partner.is_customer
    {
        return Err("partner must be a customer in the same company".to_string());
    }

    if let Some(move_id) = params.source_move_id {
        let mv = ctx
            .db
            .account_move()
            .id()
            .find(&move_id)
            .ok_or("source invoice move not found")?;
        if mv.organization_id != organization_id
            || mv.company_id != params.company_id
            || mv.partner_id != Some(params.partner_id)
        {
            return Err(
                "source invoice move must belong to the same company and customer".to_string(),
            );
        }
        // Prevent double-collecting an invoice while an active/uncertain/confirmed intent exists.
        let active_invoice_intent = ctx
            .db
            .payment_collection_intent()
            .pay_intent_by_company()
            .filter(&params.company_id)
            .find(|existing| {
                existing.organization_id == organization_id
                    && existing.source_move_id == Some(move_id)
                    && existing.amount_text == amount_text
                    && existing.currency_code == currency_code
                    && matches!(
                        existing.state,
                        PaymentIntentState::Prepared
                            | PaymentIntentState::Submitted
                            | PaymentIntentState::Pending
                            | PaymentIntentState::Unknown
                            | PaymentIntentState::Confirmed
                    )
            });
        if let Some(existing) = active_invoice_intent {
            return Err(format!(
                "an active or uncertain collection intent (#{}, state={:?}) already exists for this invoice; review the reconciliation queue before initiating another collection",
                existing.id, existing.state
            ));
        }
    }

    // Unified cross-channel duplicate check against existing payments and statements.
    let intent_currency = crate::core::reference::require_currency_by_id(ctx, params.currency_id)?;
    let amount_major: f64 = amount_text
        .parse()
        .map_err(|_| "invalid intent amount_text".to_string())?;
    let amount_minor = crate::accounting::money::pilot_money_minor_units(
        amount_major,
        intent_currency.decimal_places,
    )?;
    crate::accounting::payment_dedup::ensure_no_cross_channel_duplicate(
        ctx,
        organization_id,
        &crate::accounting::payment_dedup::DuplicateCandidate {
            channel: crate::accounting::payment_dedup::PaymentIntakeChannel::MobileMoneyIntent,
            company_id: params.company_id,
            currency_id: params.currency_id,
            direction: "inbound".to_string(),
            amount_minor,
            occurred_at_micros: ctx.timestamp.to_micros_since_unix_epoch(),
            counterparty_key: Some(format!("partner:{}", params.partner_id)),
            idempotency_key: Some(intent_key.clone()),
            provider_references: vec![intent_key.clone()],
            originating_record: None,
        },
        None,
    )?;

    let inserted = ctx
        .db
        .payment_collection_intent()
        .insert(PaymentCollectionIntent {
            id: 0,
            organization_id,
            company_id: params.company_id,
            connection_id: params.connection_id,
            payment_account_id: conn.payment_account_id,
            intent_key,
            partner_id: params.partner_id,
            source_move_id: params.source_move_id,
            currency_id: params.currency_id,
            amount_text,
            currency_code,
            counterparty_msisdn_masked: masked,
            counterparty_msisdn_hash: msisdn_hash,
            payer_message,
            payee_note,
            state: PaymentIntentState::Prepared,
            provider_status: None,
            financial_transaction_id: None,
            failure_reason: None,
            payment_transaction_id: None,
            created_by: ctx.sender(),
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            verified_at: None,
            materialized_at: None,
            metadata: params.metadata,
        });

    write_business_audit(
        ctx,
        organization_id,
        "create_payment_collection_intent",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_collection_intent",
            record_id: inserted.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "connection_id": inserted.connection_id,
                    "amount_text": inserted.amount_text,
                    "currency_code": inserted.currency_code,
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Atomically materialize a `Confirmed` collection intent into a
/// `PaymentTransaction` (and optionally post it through the existing ledger path)
/// under the calling operator's session identity.
///
/// Idempotent: if already `Materialized`, succeeds without creating a duplicate.
#[reducer]
pub fn materialize_payment_collection_intent(
    ctx: &ReducerContext,
    organization_id: u64,
    params: MaterializePaymentCollectionIntentParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    check_permission(ctx, organization_id, "payment_transaction", "create")?;
    if params.auto_post {
        check_permission(ctx, organization_id, "payment_transaction", "post")?;
    }

    let intent = ctx
        .db
        .payment_collection_intent()
        .id()
        .find(&params.intent_id)
        .ok_or("payment collection intent not found")?;
    if intent.organization_id != organization_id || intent.company_id != params.company_id {
        return Err(
            "payment collection intent belongs to a different organization or company".to_string(),
        );
    }
    if intent.state == PaymentIntentState::Materialized && intent.payment_transaction_id.is_some() {
        return Ok(());
    }
    if intent.state != PaymentIntentState::Confirmed {
        return Err("only confirmed collection intents can be materialized".to_string());
    }
    let fin_tx_id = intent
        .financial_transaction_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or("confirmed intent is missing financial_transaction_id")?;

    let amount: f64 = intent
        .amount_text
        .parse()
        .map_err(|_| "invalid intent amount_text".to_string())?;
    if !amount.is_finite() || amount <= 0.0 {
        return Err("intent amount must be finite and positive".to_string());
    }

    let tx_id = create_payment_transaction_impl(
        ctx,
        organization_id,
        CreatePaymentTransactionParams {
            company_id: intent.company_id,
            payment_account_id: intent.payment_account_id,
            direction: PaymentDirection::Inbound,
            partner_type: PartnerType::Customer,
            partner_id: intent.partner_id,
            external_reference: Some(fin_tx_id),
            gross_external_amount: amount,
            settlement_amount: amount,
            net_account_amount: amount,
            currency_id: intent.currency_id,
            occurred_at: Some(intent.verified_at.unwrap_or(ctx.timestamp)),
            source_entity: Some("payment_collection_intent".to_string()),
            source_entity_id: Some(intent.id),
            evidence_document_ids: vec![],
            metadata: Some(
                serde_json::json!({
                    "intent_key": intent.intent_key,
                    "connection_id": intent.connection_id,
                    "source_move_id": intent.source_move_id,
                })
                .to_string(),
            ),
        },
    )?;

    if params.auto_post {
        post_payment_transaction_impl(ctx, organization_id, tx_id, false)?;
    }

    ctx.db
        .payment_collection_intent()
        .id()
        .update(PaymentCollectionIntent {
            state: PaymentIntentState::Materialized,
            payment_transaction_id: Some(tx_id),
            materialized_at: Some(ctx.timestamp),
            updated_at: ctx.timestamp,
            ..intent
        });

    write_business_audit(
        ctx,
        organization_id,
        "materialize_payment_collection_intent",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_collection_intent",
            record_id: params.intent_id,
            action: "MATERIALIZE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "payment_transaction_id": tx_id,
                    "auto_post": params.auto_post,
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string(), "payment_transaction_id".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

// ── Internal / provider-principal reducers (Exposure::Denied) ─────────────────

/// Record the outcome of submitting a `Prepared` intent to the provider API.
/// Only callable by the registered `PaymentProviderPrincipal`.
#[reducer]
pub fn record_payment_collection_intent_submission(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RecordPaymentIntentSubmissionParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let _conn = require_provider_principal(ctx, organization_id, params.connection_id)?;

    if !matches!(
        params.state,
        PaymentIntentState::Submitted
            | PaymentIntentState::Pending
            | PaymentIntentState::Failed
            | PaymentIntentState::Unknown
    ) {
        return Err("submission state must be Submitted, Pending, Failed, or Unknown".to_string());
    }

    let intent = ctx
        .db
        .payment_collection_intent()
        .id()
        .find(&params.intent_id)
        .ok_or("payment collection intent not found")?;
    if intent.organization_id != organization_id || intent.connection_id != params.connection_id {
        return Err("intent does not belong to this connection".to_string());
    }
    if intent.state.is_terminal_before_materialization() {
        return Ok(());
    }
    let provider_status = validate_optional_text("provider_status", params.provider_status, 64)?;
    let failure_reason =
        validate_optional_text("failure_reason", params.failure_reason, MAX_ERROR_LEN)?;

    ctx.db
        .payment_collection_intent()
        .id()
        .update(PaymentCollectionIntent {
            state: params.state,
            provider_status,
            failure_reason,
            updated_at: ctx.timestamp,
            ..intent
        });
    Ok(())
}

/// Record a provider-verified status check (after active `GET` verification).
///
/// Enforces immutable `PaymentProviderEventReceipt` deduplication and strict
/// amount + currency matching before transitioning an intent to `Confirmed`.
/// Only callable by the registered `PaymentProviderPrincipal`.
#[reducer]
pub fn record_payment_provider_verification(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RecordPaymentProviderVerificationParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let conn = require_provider_principal(ctx, organization_id, params.connection_id)?;

    let event_key = validate_hex_64("event_key", &params.event_key)?;
    let event_fingerprint = validate_hex_64("event_fingerprint", &params.event_fingerprint)?;
    let provider_reference = validate_bounded_text(
        "provider_reference",
        &params.provider_reference,
        MAX_REF_LEN,
    )?;
    let verified_status = validate_bounded_text("verified_status", &params.verified_status, 64)?;
    let amount_text = normalize_amount_text(&params.amount_text)?;
    let currency_code = validate_currency_code(&params.currency_code)?;
    let fin_tx_id = validate_optional_text(
        "financial_transaction_id",
        params.financial_transaction_id,
        MAX_REF_LEN,
    )?;
    let failure_reason =
        validate_optional_text("failure_reason", params.failure_reason, MAX_ERROR_LEN)?;

    let org_event_key = format!("{}:{}:{}", organization_id, params.connection_id, event_key);
    if let Some(existing_receipt) = ctx
        .db
        .payment_provider_event_receipt()
        .organization_event_key()
        .find(&org_event_key)
    {
        if existing_receipt.event_fingerprint == event_fingerprint
            && existing_receipt.intent_id == params.intent_id
        {
            return Ok(());
        }
        return Err("conflicting payment provider event receipt replay".to_string());
    }

    let intent = ctx
        .db
        .payment_collection_intent()
        .id()
        .find(&params.intent_id)
        .ok_or("payment collection intent not found")?;
    if intent.organization_id != organization_id || intent.connection_id != params.connection_id {
        return Err("intent does not belong to this connection".to_string());
    }
    if intent.intent_key != provider_reference {
        return Err("provider_reference does not match intent_key".to_string());
    }
    if intent.state == PaymentIntentState::Materialized {
        return Ok(());
    }

    if params.target_state == PaymentIntentState::Confirmed {
        if intent.amount_text != amount_text || intent.currency_code != currency_code {
            return Err(format!(
                "verified amount/currency ({} {}) does not match expected ({} {})",
                amount_text, currency_code, intent.amount_text, intent.currency_code
            ));
        }
        if fin_tx_id.is_none() {
            return Err("confirmed verification requires financial_transaction_id".to_string());
        }
    }

    if !matches!(
        params.target_state,
        PaymentIntentState::Pending
            | PaymentIntentState::Confirmed
            | PaymentIntentState::Failed
            | PaymentIntentState::Expired
            | PaymentIntentState::Unknown
    ) {
        return Err("invalid target_state for provider verification".to_string());
    }

    let receipt = ctx
        .db
        .payment_provider_event_receipt()
        .insert(PaymentProviderEventReceipt {
            id: 0,
            organization_id,
            connection_id: params.connection_id,
            intent_id: params.intent_id,
            organization_event_key: org_event_key,
            event_key,
            event_fingerprint,
            provider_reference,
            financial_transaction_id: fin_tx_id.clone(),
            verified_status: verified_status.clone(),
            amount_text,
            currency_code,
            recorded_by: ctx.sender(),
            recorded_at: ctx.timestamp,
        });

    let next_state = if intent.state == PaymentIntentState::Confirmed
        && params.target_state != PaymentIntentState::Confirmed
    {
        return Err("cannot downgrade an already confirmed collection intent".to_string());
    } else {
        params.target_state
    };
    let verified_at = if next_state == PaymentIntentState::Confirmed {
        Some(ctx.timestamp)
    } else {
        intent.verified_at
    };

    ctx.db
        .payment_collection_intent()
        .id()
        .update(PaymentCollectionIntent {
            state: next_state,
            provider_status: Some(verified_status),
            financial_transaction_id: fin_tx_id.or(intent.financial_transaction_id),
            failure_reason,
            verified_at,
            updated_at: ctx.timestamp,
            ..intent
        });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(conn.company_id),
            table_name: "payment_provider_event_receipt",
            record_id: receipt.id,
            action: "VERIFY",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "intent_id": params.intent_id,
                    "state": format!("{:?}", next_state),
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

/// Record the result of a provider credential/health check ("Test connection").
/// Only callable by the registered `PaymentProviderPrincipal`.
#[reducer]
pub fn record_payment_provider_health(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RecordPaymentProviderHealthParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let conn = require_provider_principal(ctx, organization_id, params.connection_id)?;
    let error_message =
        validate_optional_text("error_message", params.error_message, MAX_ERROR_LEN)?;
    let (status, sync_status, error_count, last_error) = if params.healthy {
        (IntegrationStatus::Active, SyncStatus::Connected, 0, None)
    } else {
        (
            conn.status.clone(),
            SyncStatus::Error,
            conn.error_count.saturating_add(1),
            error_message,
        )
    };
    ctx.db
        .payment_provider_connection()
        .id()
        .update(PaymentProviderConnection {
            status,
            sync_status,
            last_health_check: Some(ctx.timestamp),
            last_error,
            error_count,
            updated_at: ctx.timestamp,
            ..conn
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_positive_amounts_and_rejects_invalid_ones() {
        assert_eq!(normalize_amount_text("25000").unwrap(), "25000");
        assert_eq!(normalize_amount_text("0025000.00").unwrap(), "25000");
        assert_eq!(normalize_amount_text("12.50").unwrap(), "12.5");
        assert!(normalize_amount_text("0").is_err());
        assert!(normalize_amount_text("0.00").is_err());
        assert!(normalize_amount_text("-10").is_err());
        assert!(normalize_amount_text("10.2.3").is_err());
        assert!(normalize_amount_text("10.").is_err());
        assert!(normalize_amount_text("").is_err());
    }

    #[test]
    fn validates_secret_reference_schemes() {
        assert!(validate_secret_reference(
            "credentials_reference",
            "pg://lumiere_payments/secret/1/2/3",
            true
        )
        .is_ok());
        assert!(validate_secret_reference("credentials_reference", "", false).is_ok());
        assert!(validate_secret_reference("credentials_reference", "", true).is_err());
        assert!(
            validate_secret_reference("credentials_reference", "raw-api-key-123", true).is_err()
        );
    }

    #[test]
    fn validates_codes_and_identifiers() {
        assert_eq!(validate_country_code("rw").unwrap(), "RW");
        assert!(validate_country_code("RWA").is_err());
        assert_eq!(validate_currency_code("rwf").unwrap(), "RWF");
        assert!(validate_currency_code("RW").is_err());
        assert_eq!(validate_identifier_kind("MSISDN").unwrap(), "msisdn");
        assert_eq!(
            validate_identifier_kind("merchant_code").unwrap(),
            "merchant_code"
        );
        assert!(validate_identifier_kind("iban").is_err());
        assert!(validate_intent_key("550e8400-e29b-41d4-a716-446655440000").is_ok());
        assert!(validate_intent_key("short").is_err());
        assert!(validate_hex_64("hash", &"a".repeat(64)).is_ok());
        assert!(validate_hex_64("hash", &"z".repeat(64)).is_err());
    }
}
