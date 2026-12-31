//! Mobile-money setup, connection management, collection intents, and webhook intake.
//!
//! Mounted under `/v1`. SpacetimeDB (`payment_provider_connection`,
//! `payment_collection_intent`, `payment_provider_event_receipt`) is the single
//! source of truth; private PostgreSQL (`lumiere_payments`) stores only encrypted
//! credentials and ephemeral webhook/polling queues.

use std::sync::{Arc, OnceLock};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, Method, StatusCode},
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use stdb_auth::permission_allowed;

use crate::cold_tier::pg_pool;
use crate::commands::{
    dispatch_internal_reducer, dispatch_payment_provider_command, dispatch_session_reducer,
    InternalRouteAuthority,
};
use crate::error::ApiError;
use crate::mobile_money::crypto::{
    build_momo_webhook_url, credentials_reference_for, decrypt_secrets, decrypt_webhook_token,
    encrypt_secrets, encrypt_webhook_token, is_momo_live_collection_enabled, mask_secret,
    new_uuid_v4, new_webhook_token, require_encryption_key, require_momo_enabled, sha256_hex,
    verify_hmac_sha256_signature, verify_webhook_token, webhook_secret_reference_for,
    MtnMomoSecrets,
};
use crate::mobile_money::msisdn::{normalize_merchant_code, normalize_rwanda_msisdn};
use crate::mobile_money::mtn_momo::{MtnMomoClient, MtnMomoContext, RWANDA_LIVE_TARGET_ENV};
use crate::mobile_money::payouts::{
    verify_accounting_linkage, BeneficiaryReviewStatus, CreatePayoutRequest, OutboundMovementKind,
    PayoutError, PayoutLimitPolicy, PayoutService, SandboxPayoutDispatcher, UpsertBeneficiaryInput,
};
use crate::mobile_money::providers::{
    all_provider_capabilities, capabilities_for, MobileMoneyProvider,
    DEFAULT_CALLBACK_MAX_SKEW_SECS,
};
use crate::mobile_money::reconciliation::{
    build_reconciliation_queue, check_unified_duplicate, evaluate_controlled_live_activation_gate,
    parse_decimal_to_minor_units, parse_live_activation_evidence, reconcile_provider_evidence,
    ChannelPaymentRecord, DuplicateCandidate, FeeBearerPolicy, LiveActivationEvidence,
    PaymentChannel, ProviderOutcomeStatus, ProviderSettlementEvidence, DEFAULT_PENDING_STALE_MS,
};
use crate::mobile_money::worker::current_env_worker_readiness;
use crate::mobile_money::{
    normalize_amount_text, store, verify_and_apply_poll, CollectionRequest, CollectionSubmission,
};
use crate::query_exec::resolve_membership_company_id;
use crate::routes::full_administrator;
use crate::sats::{sats_option, to_unit_enum};
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::OrgSession;

const MAX_WEBHOOK_BYTES: usize = 256 * 1024;
const DEFAULT_INTENT_TTL_HOURS: f64 = 24.0;

// ── Request / Response DTOs ───────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntentListQuery {
    company_id: u64,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    source_move_id: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DirectApiCredentialsInput {
    #[serde(default)]
    api_user: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    subscription_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupMobileMoneyRequest {
    company_id: u64,
    #[serde(default = "default_provider_mtn")]
    provider_code: String,
    display_name: String,
    /// `"msisdn"` or `"merchant_code"`.
    #[serde(default = "default_identifier_msisdn")]
    identifier_kind: String,
    identifier: String,
    #[serde(default)]
    account_holder_name: Option<String>,
    #[serde(default = "default_country_rw")]
    country_code: String,
    #[serde(default)]
    currency_id: Option<u64>,
    #[serde(default)]
    currency_code: Option<String>,
    /// `"manual"` or `"direct_api"`.
    #[serde(default = "default_mode_manual")]
    mode: String,
    /// `"sandbox"` or `"live"`.
    #[serde(default = "default_env_sandbox")]
    environment: String,
    #[serde(default)]
    target_environment: Option<String>,
    #[serde(default = "default_true")]
    show_on_invoices: bool,
    #[serde(default)]
    enable_in_pos: bool,
    #[serde(default = "default_true")]
    auto_provision_accounting: bool,
    #[serde(default)]
    account_journal_id: Option<u64>,
    #[serde(default)]
    fee_account_id: Option<u64>,
    #[serde(default)]
    clearing_account_id: Option<u64>,
    #[serde(default)]
    is_primary: bool,
    #[serde(default)]
    credentials: Option<DirectApiCredentialsInput>,
    #[serde(default)]
    live_activation_evidence: Option<LiveActivationEvidence>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateConnectionRequest {
    company_id: u64,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    display_number: Option<String>,
    #[serde(default)]
    identifier_kind: Option<String>,
    #[serde(default)]
    account_holder_name: Option<String>,
    #[serde(default)]
    show_on_invoices: Option<bool>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    environment: Option<String>,
    #[serde(default)]
    target_environment: Option<String>,
    #[serde(default)]
    currency_code: Option<String>,
    #[serde(default)]
    is_active: Option<bool>,
    #[serde(default)]
    credentials: Option<DirectApiCredentialsInput>,
    #[serde(default)]
    live_activation_evidence: Option<LiveActivationEvidence>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateIntentRequest {
    company_id: u64,
    connection_id: u64,
    partner_id: u64,
    #[serde(default)]
    source_move_id: Option<u64>,
    amount: String,
    payer_msisdn: String,
    #[serde(default)]
    payer_message: Option<String>,
    #[serde(default)]
    payee_note: Option<String>,
    #[serde(default)]
    idempotency_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaterializeIntentRequest {
    company_id: u64,
    #[serde(default = "default_true")]
    auto_post: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SafeConnectionView {
    id: u64,
    organization_id: u64,
    company_id: u64,
    payment_account_id: u64,
    provider_code: String,
    mode: String,
    environment: String,
    country_code: String,
    currency_code: String,
    target_environment: String,
    display_name: String,
    display_number: String,
    identifier_kind: String,
    account_holder_name: Option<String>,
    show_on_invoices: bool,
    status: String,
    sync_status: String,
    is_active: bool,
    last_error: Option<String>,
    credentials_configured: bool,
    api_user_masked: Option<String>,
    subscription_key_hint: Option<String>,
    webhook_url: Option<String>,
}

fn default_provider_mtn() -> String {
    "Mtn".to_string()
}
fn default_identifier_msisdn() -> String {
    "msisdn".to_string()
}
fn default_country_rw() -> String {
    "RW".to_string()
}
fn default_mode_manual() -> String {
    "manual".to_string()
}
fn default_env_sandbox() -> String {
    "sandbox".to_string()
}
const fn default_true() -> bool {
    true
}

// ── Small JSON/SQL helpers ────────────────────────────────────────────────────

fn sql_str(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn field<'a>(row: &'a Value, snake: &str, camel: &str) -> Option<&'a Value> {
    row.get(snake).or_else(|| row.get(camel))
}

fn unwrap_opt(value: &Value) -> Option<&Value> {
    if value.is_null() {
        return None;
    }
    if let Some(obj) = value.as_object() {
        if obj.len() == 1 {
            if let Some(inner) = obj.get("some").or_else(|| obj.get("Some")) {
                return Some(inner);
            }
            if obj.contains_key("none") || obj.contains_key("None") {
                return None;
            }
        }
    }
    Some(value)
}

fn val_u64(row: &Value, snake: &str, camel: &str) -> Option<u64> {
    let inner = field(row, snake, camel).and_then(unwrap_opt)?;
    inner
        .as_u64()
        .or_else(|| inner.as_i64().and_then(|n| u64::try_from(n).ok()))
        .or_else(|| inner.as_str().and_then(|s| s.parse().ok()))
}

fn val_str(row: &Value, snake: &str, camel: &str) -> Option<String> {
    let inner = field(row, snake, camel).and_then(unwrap_opt)?;
    inner.as_str().map(str::to_string)
}

fn val_bool(row: &Value, snake: &str, camel: &str) -> bool {
    field(row, snake, camel)
        .and_then(unwrap_opt)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn val_enum(row: &Value, snake: &str, camel: &str) -> String {
    let Some(inner) = field(row, snake, camel).and_then(unwrap_opt) else {
        return String::new();
    };
    if let Some(s) = inner.as_str() {
        return s.to_string();
    }
    if let Some(obj) = inner.as_object() {
        if let Some(tag) = obj.get("tag").and_then(Value::as_str) {
            return tag.to_string();
        }
        if obj.len() == 1 {
            if let Some(k) = obj.keys().next() {
                return k.clone();
            }
        }
    }
    String::new()
}

fn require_perm(
    ctx: &TrustedOperationContext,
    resource: &str,
    action: &str,
) -> Result<(), ApiError> {
    if permission_allowed(ctx.field_access(), resource, action) {
        Ok(())
    } else {
        Err(ApiError::Forbidden(format!(
            "missing permission {resource}:{action}"
        )))
    }
}

fn require_credential_admin(ctx: &TrustedOperationContext) -> Result<(), ApiError> {
    let access = ctx.field_access();
    if full_administrator(access)
        || permission_allowed(access, "organization", "write")
        || permission_allowed(access, "payment_account", "configure_credentials")
    {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "only an organization administrator can configure direct API credentials".into(),
        ))
    }
}

fn parse_mode(raw: &str) -> Result<(&'static str, &'static str), ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "manual" => Ok(("manual", "Manual")),
        "direct_api" | "directapi" => Ok(("direct_api", "DirectApi")),
        _ => Err(ApiError::BadRequest(
            "mode must be 'manual' or 'direct_api'".into(),
        )),
    }
}

fn parse_env(raw: &str) -> Result<(bool, &'static str, &'static str), ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "sandbox" => Ok((true, "sandbox", "Sandbox")),
        "live" | "production" => Ok((false, "live", "Live")),
        _ => Err(ApiError::BadRequest(
            "environment must be 'sandbox' or 'live'".into(),
        )),
    }
}

async fn scoped_company(
    state: &AppState,
    session: &crate::session::ApiSession,
    organization_id: u64,
    company_id: u64,
) -> Result<(TrustedOperationContext, u64), ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let resolved = resolve_membership_company_id(
        ctx.client(),
        organization_id,
        ctx.actor_identity(),
        Some(company_id),
        "mobile-money company scope mismatch",
    )
    .await?;
    Ok((ctx, resolved))
}

/// Register this server's own identity as the connection's executor. The
/// identity is read from the server credential, never from the request, and
/// repeating the call for the same identity changes nothing.
async fn link_payment_server(
    state: &AppState,
    session: &crate::session::ApiSession,
    company_id: u64,
    connection_id: u64,
) -> Result<(), ApiError> {
    if !state
        .config
        .stdb_server_token
        .as_deref()
        .is_some_and(crate::auth_password::is_usable_admin_token)
    {
        return Err(ApiError::Unavailable(
            "STDB_SERVER_TOKEN is not configured".into(),
        ));
    }
    let server_id = state
        .stdb
        .authenticated_identity()
        .await
        .map_err(ApiError::unavailable)?;
    dispatch_payment_provider_command(
        state,
        session,
        company_id,
        "register_payment_provider_principal",
        json!({
            "connection_id": connection_id,
            "executor_identity": {
                "__identity__": format!("0x{}", server_id.trim().trim_start_matches("0x")),
            },
        }),
    )
    .await?;
    Ok(())
}

/// The wallet itself is already saved when linking fails, so say so and name
/// the action that repairs it. A missing permission is reported unchanged.
fn link_failure(error: ApiError, organization_id: u64, connection_id: u64) -> ApiError {
    if matches!(error, ApiError::Forbidden(_)) {
        return error;
    }
    tracing::error!(organization_id, connection_id, %error, "payment server link failed");
    ApiError::Unavailable(
        "The wallet was saved, but Lumière could not be linked to it for payment confirmations. Choose Test connection to try again.".into(),
    )
}

/// `reference_normalized` is optional and SpacetimeDB SQL cannot compare an
/// optional column with a value, so the reference is matched here.
async fn payment_accounts_by_reference(
    ctx: &TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
    reference: &str,
) -> Result<Vec<Value>, ApiError> {
    let mut accounts = ctx
        .client()
        .query_sql(&format!(
            "SELECT * FROM payment_account WHERE organization_id = {organization_id} AND company_id = {company_id}"
        ))
        .await
        .map_err(ApiError::internal)?;
    accounts.retain(|row| {
        val_str(row, "reference_normalized", "referenceNormalized").as_deref() == Some(reference)
    });
    Ok(accounts)
}

/// Find the payment account left behind by a setup that stopped before its
/// provider connection was created, so the same setup can finish it.
fn resumable_payment_account(
    accounts: &[Value],
    has_connection: bool,
    provider_variant: &str,
    currency_id: u64,
    journal_id: u64,
) -> Option<u64> {
    let [account] = accounts else { return None };
    let from_setup = val_str(account, "metadata", "metadata")
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .is_some_and(|meta| meta.get("source") == Some(&json!("mobile_money_setup")));
    let archived = field(account, "archived_at", "archivedAt")
        .and_then(unwrap_opt)
        .is_some();
    (!has_connection
        && from_setup
        && !archived
        && val_bool(account, "active", "active")
        && val_enum(account, "provider_code", "providerCode")
            .eq_ignore_ascii_case(provider_variant)
        && val_u64(account, "currency_id", "currencyId") == Some(currency_id)
        && val_u64(account, "account_journal_id", "accountJournalId") == Some(journal_id))
    .then(|| val_u64(account, "id", "id"))
    .flatten()
}

async fn ensure_account_type(
    state: &AppState,
    session: &crate::session::ApiSession,
    ctx: &TrustedOperationContext,
    org_id: u64,
    company_id: u64,
    name: &str,
    kind: &str,
    group: &str,
) -> Result<u64, ApiError> {
    // `company_id` is optional on this table and SpacetimeDB SQL cannot compare
    // an optional column with a value, so match it here.
    let sql = format!(
        "SELECT id, company_id FROM account_account_type WHERE organization_id = {org_id} AND type = {}",
        sql_str(kind)
    );
    let company_type = |rows: &[Value]| {
        rows.iter()
            .find(|row| val_u64(row, "company_id", "companyId") == Some(company_id))
            .and_then(|row| val_u64(row, "id", "id"))
    };
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    if let Some(id) = company_type(&rows) {
        return Ok(id);
    }
    let params = json!({
        "name": name,
        "type": kind,
        "internal_group": to_unit_enum(&json!(group))?,
        "include_initial_balance": !group.eq_ignore_ascii_case("expense") && !group.eq_ignore_ascii_case("income"),
        "company_id": sats_option(Some(company_id)),
        "metadata": sats_option(Some("{\"source\":\"mobile_money_setup\"}")),
    });
    dispatch_session_reducer(
        state,
        session,
        "create_account_account_type",
        json!([org_id, params]),
    )
    .await?;
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    company_type(&rows)
        .ok_or_else(|| ApiError::Internal("failed to read created account type".into()))
}

#[allow(clippy::too_many_arguments)]
async fn ensure_gl_account(
    state: &AppState,
    session: &crate::session::ApiSession,
    ctx: &TrustedOperationContext,
    org_id: u64,
    company_id: u64,
    code: &str,
    name: &str,
    user_type_id: u64,
    internal_type: &str,
    internal_group: &str,
    reconcile: bool,
) -> Result<u64, ApiError> {
    let sql = format!(
        "SELECT id FROM account_account WHERE organization_id = {org_id} AND company_id = {company_id} AND code = {} LIMIT 1",
        sql_str(code)
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    if let Some(id) = rows.first().and_then(|r| val_u64(r, "id", "id")) {
        return Ok(id);
    }
    let params = json!({
        "company_id": sats_option(Some(company_id)),
        "code": code,
        "name": name,
        "user_type_id": user_type_id,
        "currency_id": sats_option(None::<u64>),
        "internal_type": sats_option(Some(to_unit_enum(&json!(internal_type))?)),
        "internal_group": sats_option(Some(to_unit_enum(&json!(internal_group))?)),
        "group_id": sats_option(None::<u64>),
        "reconcile": reconcile,
        "tax_ids": [],
        "note": sats_option(Some("Auto-provisioned for MTN MoMo")),
        "opening_debit": 0.0,
        "opening_credit": 0.0,
        "allowed_journal_ids": [],
        "non_trade": false,
        "is_off_balance": false,
        "metadata": sats_option(Some("{\"source\":\"mobile_money_setup\"}")),
    });
    dispatch_session_reducer(
        state,
        session,
        "create_account_account",
        json!([org_id, params]),
    )
    .await?;
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    rows.first()
        .and_then(|r| val_u64(r, "id", "id"))
        .ok_or_else(|| ApiError::Internal("failed to read created GL account".into()))
}

#[allow(clippy::too_many_arguments)]
async fn ensure_momo_journal(
    state: &AppState,
    session: &crate::session::ApiSession,
    ctx: &TrustedOperationContext,
    org_id: u64,
    company_id: u64,
    currency_id: u64,
    liquidity_account_id: u64,
    code: &str,
    name: &str,
) -> Result<u64, ApiError> {
    let sql = format!(
        "SELECT id FROM account_journal WHERE organization_id = {org_id} AND company_id = {company_id} AND code = {} LIMIT 1",
        sql_str(code)
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    if let Some(id) = rows.first().and_then(|r| val_u64(r, "id", "id")) {
        return Ok(id);
    }
    let params = json!({
        "company_id": sats_option(Some(company_id)),
        "name": name,
        "code": code,
        "type": to_unit_enum(&json!("Bank"))?,
        "currency_id": sats_option(Some(currency_id)),
        "default_account_id": sats_option(Some(liquidity_account_id)),
        "suspense_account_id": sats_option(None::<u64>),
        "loss_account_id": sats_option(None::<u64>),
        "profit_account_id": sats_option(None::<u64>),
        "bank_account_id": sats_option(Some(liquidity_account_id)),
        "payment_credit_account_id": sats_option(None::<u64>),
        "payment_debit_account_id": sats_option(None::<u64>),
        "invoice_reference_type": sats_option(None::<String>),
        "invoice_reference_model": sats_option(None::<String>),
        "sequence_id": sats_option(None::<u64>),
        "refund_sequence_id": sats_option(None::<u64>),
        "sequence_override_regex": sats_option(None::<String>),
        "secure_sequence_id": sats_option(None::<u64>),
        "alias_name": sats_option(None::<String>),
        "alias_domain": sats_option(None::<String>),
        "sale_activity_type_id": sats_option(None::<u64>),
        "sale_activity_user_id": sats_option(None::<String>),
        "sale_activity_note": sats_option(None::<String>),
        "sale_activity_date_deadline": sats_option(None::<Value>),
        "restrict_mode_hash_table": false,
        "active": true,
        "at_least_one_inbound": true,
        "at_least_one_outbound": false,
        "dedicated_payment_method_ids": [],
        "sale_activity_done": false,
        "metadata": sats_option(Some("{\"source\":\"mobile_money_setup\"}")),
    });
    dispatch_session_reducer(
        state,
        session,
        "create_account_journal",
        json!([org_id, params]),
    )
    .await?;
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    rows.first()
        .and_then(|r| val_u64(r, "id", "id"))
        .ok_or_else(|| ApiError::Internal("failed to read created journal".into()))
}

fn enrich_connection_view(
    row: &Value,
    secret: Option<&store::StoredSecret>,
    enc_key: Option<&[u8; 32]>,
    include_webhook_url: bool,
) -> Result<SafeConnectionView, ApiError> {
    let id = val_u64(row, "id", "id")
        .ok_or_else(|| ApiError::Internal("connection row missing id".into()))?;
    let organization_id = val_u64(row, "organization_id", "organizationId").unwrap_or(0);
    let company_id = val_u64(row, "company_id", "companyId").unwrap_or(0);
    let payment_account_id = val_u64(row, "payment_account_id", "paymentAccountId").unwrap_or(0);

    let (credentials_configured, api_user_masked, subscription_key_hint, webhook_url) =
        if let (Some(sec), Some(key)) = (secret, enc_key) {
            let (cfg, user_m, sub_m) = match sec.encrypted_credentials.as_deref() {
                Some(ct) => match decrypt_secrets(key, ct) {
                    Ok(s) => (
                        true,
                        Some(mask_secret(&s.api_user)),
                        Some(mask_secret(&s.subscription_key)),
                    ),
                    Err(_) => (true, None, None),
                },
                None => (false, None, None),
            };
            let wh = if include_webhook_url {
                decrypt_webhook_token(key, &sec.encrypted_webhook_token)
                    .ok()
                    .and_then(|tok| build_momo_webhook_url(id, &tok))
            } else {
                None
            };
            (cfg, user_m, sub_m, wh)
        } else {
            (
                secret
                    .and_then(|s| s.encrypted_credentials.as_ref())
                    .is_some(),
                None,
                None,
                None,
            )
        };

    Ok(SafeConnectionView {
        id,
        organization_id,
        company_id,
        payment_account_id,
        provider_code: val_enum(row, "provider_code", "providerCode"),
        mode: val_enum(row, "mode", "mode"),
        environment: val_enum(row, "environment", "environment"),
        country_code: val_str(row, "country_code", "countryCode").unwrap_or_default(),
        currency_code: val_str(row, "currency_code", "currencyCode").unwrap_or_default(),
        target_environment: val_str(row, "target_environment", "targetEnvironment")
            .unwrap_or_default(),
        display_name: val_str(row, "display_name", "displayName").unwrap_or_default(),
        display_number: val_str(row, "display_number", "displayNumber").unwrap_or_default(),
        identifier_kind: val_str(row, "identifier_kind", "identifierKind").unwrap_or_default(),
        account_holder_name: val_str(row, "account_holder_name", "accountHolderName"),
        show_on_invoices: val_bool(row, "show_on_invoices", "showOnInvoices"),
        status: val_enum(row, "status", "status"),
        sync_status: val_enum(row, "sync_status", "syncStatus"),
        is_active: val_bool(row, "is_active", "isActive"),
        last_error: val_str(row, "last_error", "lastError"),
        credentials_configured,
        api_user_masked,
        subscription_key_hint,
        webhook_url,
    })
}

// ── Route handlers ────────────────────────────────────────────────────────────

async fn setup_mobile_money(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<SetupMobileMoneyRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let provider = MobileMoneyProvider::parse(&req.provider_code).ok_or_else(|| {
        ApiError::BadRequest(format!(
            "unsupported mobile-money provider '{}'; supported providers: Mtn, Airtel, Mpesa",
            req.provider_code
        ))
    })?;
    let provider_caps = capabilities_for(provider);
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_account", "create")?;

    let (mode_str, mode_variant) = parse_mode(&req.mode)?;
    let (is_sandbox, _env_str, env_variant) = parse_env(&req.environment)?;
    if mode_str == "direct_api" {
        require_momo_enabled()?;
        require_credential_admin(&ctx)?;
        if !is_sandbox {
            evaluate_controlled_live_activation_gate(
                provider_caps.live_execution_enabled,
                true,
                req.live_activation_evidence.as_ref(),
                false,
                false,
            )
            .map_err(ApiError::Forbidden)?;
        }
    }

    let country_upper = req.country_code.trim().to_ascii_uppercase();
    // Resolve currency (default RWF for live RW, EUR for MTN sandbox if not specified).
    let currency_code = req
        .currency_code
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if provider == MobileMoneyProvider::MtnMomo && is_sandbox {
                "EUR".to_string()
            } else {
                provider_caps
                    .supported_pairs
                    .iter()
                    .find(|p| p.market == country_upper && (is_sandbox || !p.sandbox_only))
                    .map(|p| p.currency.clone())
                    .unwrap_or_else(|| "RWF".to_string())
            }
        });
    if !provider_caps.supports_market_currency(&country_upper, &currency_code, is_sandbox) {
        return Err(ApiError::BadRequest(format!(
            "{} does not support market '{}' with currency '{}' in {} mode",
            provider_caps.display_name,
            country_upper,
            currency_code,
            if is_sandbox { "sandbox" } else { "live" }
        )));
    }
    if provider == MobileMoneyProvider::MtnMomo
        && mode_str == "direct_api"
        && is_sandbox
        && currency_code != "EUR"
    {
        return Err(ApiError::BadRequest(
            "MTN MoMo sandbox only supports EUR currency; select EUR for sandbox or switch to live for RWF".into(),
        ));
    }

    let id_kind = req.identifier_kind.trim().to_ascii_lowercase();
    let (reference_raw, display_number) = match id_kind.as_str() {
        "msisdn" => {
            // Only MTN's sandbox uses made-up numbers. A Manual wallet is a real
            // number that customers dial, whatever environment was submitted.
            let is_test_number = is_sandbox && mode_str == "direct_api";
            let norm =
                normalize_rwanda_msisdn(&req.identifier, is_test_number || country_upper != "RW")
                    .map_err(ApiError::BadRequest)?;
            let display = if is_test_number {
                norm.digits.clone()
            } else {
                format!("+{}", norm.digits)
            };
            (norm.digits, display)
        }
        "merchant_code" => {
            let code = normalize_merchant_code(&req.identifier).map_err(ApiError::BadRequest)?;
            (code.clone(), code)
        }
        _ => {
            return Err(ApiError::BadRequest(
                "identifierKind must be 'msisdn' or 'merchant_code'".into(),
            ));
        }
    };

    let currency_id = if let Some(cid) = req.currency_id {
        cid
    } else {
        let sql = format!(
            "SELECT id FROM currency WHERE organization_id = {organization_id} AND code = {} AND active = true LIMIT 1",
            sql_str(&currency_code)
        );
        let rows = ctx
            .client()
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?;
        rows.first()
            .and_then(|r| val_u64(r, "id", "id"))
            .ok_or_else(|| {
                ApiError::BadRequest(format!(
                    "active currency '{currency_code}' not found in this organization"
                ))
            })?
    };

    // Provision or validate journal & GL accounts.
    let (journal_id, fee_account_id) = if req.auto_provision_accounting {
        let liq_type = ensure_account_type(
            &state,
            &session,
            &ctx,
            organization_id,
            company_id,
            "Liquidity",
            "liquidity",
            "Asset",
        )
        .await?;
        let exp_type = ensure_account_type(
            &state,
            &session,
            &ctx,
            organization_id,
            company_id,
            "Expenses",
            "expense",
            "Expense",
        )
        .await?;
        let liq_code = format!("MOMO12{}", &currency_code[..2.min(currency_code.len())]);
        let liq_acct = ensure_gl_account(
            &state,
            &session,
            &ctx,
            organization_id,
            company_id,
            &liq_code,
            &format!("MTN MoMo {currency_code}"),
            liq_type,
            "Liquidity",
            "Asset",
            true,
        )
        .await?;
        let fee_acct = if let Some(f) = req.fee_account_id {
            f
        } else {
            ensure_gl_account(
                &state,
                &session,
                &ctx,
                organization_id,
                company_id,
                "MOMOFEE",
                "Mobile Money Transaction Fees",
                exp_type,
                "Expense",
                "Expense",
                false,
            )
            .await?
        };
        let j_code = if currency_code == "RWF" {
            "MOMO".to_string()
        } else {
            format!("MM{}", &currency_code[..2.min(currency_code.len())])
        };
        let j_id = ensure_momo_journal(
            &state,
            &session,
            &ctx,
            organization_id,
            company_id,
            currency_id,
            liq_acct,
            &j_code,
            &format!("MTN MoMo ({currency_code})"),
        )
        .await?;
        (j_id, Some(fee_acct))
    } else {
        let j_id = req.account_journal_id.ok_or_else(|| {
            ApiError::BadRequest(
                "accountJournalId is required when autoProvisionAccounting is false".into(),
            )
        })?;
        (j_id, req.fee_account_id)
    };

    // Guard duplicate wallet reference within company.
    let normalized_reference = reference_raw.to_ascii_lowercase();
    let existing_accts =
        payment_accounts_by_reference(&ctx, organization_id, company_id, &normalized_reference)
            .await?;
    let has_connection = match existing_accts.first().and_then(|r| val_u64(r, "id", "id")) {
        Some(id) => !ctx
            .client()
            .query_sql(&format!(
                "SELECT id FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND payment_account_id = {id} LIMIT 1"
            ))
            .await
            .map_err(ApiError::internal)?
            .is_empty(),
        None => false,
    };
    let resumed_account = resumable_payment_account(
        &existing_accts,
        has_connection,
        provider.stdb_variant(),
        currency_id,
        journal_id,
    );
    let payment_account_id = if let Some(id) = resumed_account {
        id
    } else if !existing_accts.is_empty() {
        return Err(ApiError::Conflict(
            "a payment account with this phone number or merchant code already exists".into(),
        ));
    } else {
        // Create PaymentAccount in SpacetimeDB.
        let create_acct_params = json!({
            "company_id": company_id,
            "provider_code": to_unit_enum(&json!(provider.stdb_variant()))?,
            "name": req.display_name.trim(),
            "provider_label": sats_option(None::<String>),
            "reference_raw": sats_option(Some(&reference_raw)),
            "currency_id": currency_id,
            "account_journal_id": journal_id,
            "fee_account_id": sats_option(fee_account_id),
            "clearing_account_id": sats_option(req.clearing_account_id),
            "is_primary": req.is_primary,
            "metadata": sats_option(Some(json!({
                "source": "mobile_money_setup",
                "identifier_kind": id_kind,
                "show_on_invoices": req.show_on_invoices,
            }).to_string())),
        });
        dispatch_session_reducer(
            &state,
            &session,
            "create_payment_account",
            json!([organization_id, create_acct_params]),
        )
        .await?;

        let acct_rows =
            payment_accounts_by_reference(&ctx, organization_id, company_id, &normalized_reference)
                .await?;
        acct_rows
            .first()
            .and_then(|r| val_u64(r, "id", "id"))
            .ok_or_else(|| ApiError::Internal("failed to read created payment account".into()))?
    };

    // Optional POS payment method. A resumed setup may already have created it.
    let pos_method_exists = req.enable_in_pos
        && resumed_account.is_some()
        && ctx
            .client()
            .query_sql(&format!(
                "SELECT journal_id FROM pos_payment_method WHERE organization_id = {organization_id} AND company_id = {company_id} AND name = {} AND active = true",
                sql_str(req.display_name.trim())
            ))
            .await
            .map_err(ApiError::internal)?
            .iter()
            .any(|row| val_u64(row, "journal_id", "journalId") == Some(journal_id));
    if req.enable_in_pos && !pos_method_exists {
        let pos_params = json!({
            "name": req.display_name.trim(),
            "payment_method_type": to_unit_enum(&json!("DigitalWallet"))?,
            "is_cash_count": false,
            "is_card_payment": false,
            "receivable_account_id": sats_option(None::<u64>),
            "outstanding_account_id": sats_option(None::<u64>),
            "journal_id": sats_option(Some(journal_id)),
            "cash_journal_id": sats_option(None::<u64>),
            "use_payment_terminal": sats_option(Some("mtn_momo")),
            "split_transactions": false,
            "open_cashbox": false,
            "image": sats_option(None::<String>),
            "sequence": 20,
        });
        dispatch_session_reducer(
            &state,
            &session,
            "create_payment_method",
            json!([organization_id, company_id, pos_params]),
        )
        .await?;
    }

    // Store encrypted credentials in private Postgres (never in SpacetimeDB).
    let creds_ref = credentials_reference_for(organization_id, company_id, payment_account_id);
    let wh_ref = webhook_secret_reference_for(organization_id, company_id, payment_account_id);
    let mut stored_secret_opt = None;
    let mut enc_key_opt = None;
    if mode_str == "direct_api" {
        let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
        store::verify(pool).await.map_err(ApiError::unavailable)?;
        let enc_key = require_encryption_key()?;
        let creds_in = req.credentials.as_ref().ok_or_else(|| {
            ApiError::BadRequest("credentials are required for direct_api mode".into())
        })?;
        let secrets = MtnMomoSecrets {
            api_user: creds_in
                .api_user
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::BadRequest("credentials.apiUser is required".into()))?
                .to_string(),
            api_key: creds_in
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::BadRequest("credentials.apiKey is required".into()))?
                .to_string(),
            subscription_key: creds_in
                .subscription_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ApiError::BadRequest("credentials.subscriptionKey is required".into())
                })?
                .to_string(),
        };
        let enc_creds = encrypt_secrets(&enc_key, &secrets)?;
        let (wh_token, wh_hash) = new_webhook_token();
        let enc_wh = encrypt_webhook_token(&enc_key, &wh_token)?;
        let stored = store::StoredSecret {
            credentials_reference: creds_ref.clone(),
            organization_id,
            company_id,
            payment_account_id,
            provider: "mtn_momo".to_string(),
            encrypted_credentials: Some(enc_creds),
            encrypted_webhook_token: enc_wh,
            webhook_token_hash: wh_hash,
        };
        store::upsert_secret(pool, &stored)
            .await
            .map_err(ApiError::unavailable)?;
        stored_secret_opt = Some(stored);
        enc_key_opt = Some(enc_key);
    }

    let target_env = req
        .target_environment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if is_sandbox {
            "sandbox"
        } else {
            RWANDA_LIVE_TARGET_ENV
        })
        .to_string();

    // Upsert canonical PaymentProviderConnection in SpacetimeDB.
    let conn_metadata = req
        .live_activation_evidence
        .as_ref()
        .map(|ev| json!({ "liveActivationEvidence": ev }).to_string());
    let conn_params = json!({
        "company_id": company_id,
        "payment_account_id": payment_account_id,
        "mode": to_unit_enum(&json!(mode_variant))?,
        "environment": to_unit_enum(&json!(env_variant))?,
        "country_code": req.country_code.trim().to_ascii_uppercase(),
        "currency_code": currency_code,
        "target_environment": target_env,
        "display_name": req.display_name.trim(),
        "display_number": display_number,
        "identifier_kind": id_kind,
        "account_holder_name": sats_option(req.account_holder_name.as_deref()),
        "show_on_invoices": req.show_on_invoices,
        "credentials_reference": if mode_str == "direct_api" { &creds_ref } else { "" },
        "webhook_secret_reference": if mode_str == "direct_api" { &wh_ref } else { "" },
        "webhook_url": sats_option(None::<String>),
        "is_active": true,
        "metadata": sats_option(conn_metadata.as_deref()),
    });
    dispatch_payment_provider_command(
        &state,
        &session,
        company_id,
        "upsert_payment_provider_connection",
        conn_params,
    )
    .await?;

    let conn_sql = format!(
        "SELECT * FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND payment_account_id = {payment_account_id} LIMIT 1"
    );
    let conn_rows = ctx
        .client()
        .query_sql(&conn_sql)
        .await
        .map_err(ApiError::internal)?;
    let conn_row = conn_rows
        .first()
        .ok_or_else(|| ApiError::Internal("failed to read created provider connection".into()))?;
    let connection_id = val_u64(conn_row, "id", "id")
        .ok_or_else(|| ApiError::Internal("missing connection id".into()))?;

    // MTN results can only be recorded once this server is linked to the wallet.
    if mode_str == "direct_api" {
        link_payment_server(&state, &session, company_id, connection_id)
            .await
            .map_err(|error| link_failure(error, organization_id, connection_id))?;
    }

    let is_admin = require_credential_admin(&ctx).is_ok();
    let view = enrich_connection_view(
        conn_row,
        stored_secret_opt.as_ref(),
        enc_key_opt.as_ref(),
        is_admin,
    )?;

    Ok((StatusCode::CREATED, Json(json!({ "data": view }))))
}

async fn list_connections(
    State(state): State<Arc<AppState>>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_account", "read")?;
    let sql = format!(
        "SELECT * FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let pool = pg_pool::required_pool().ok();
    let enc_key = require_encryption_key().ok();
    let is_admin = require_credential_admin(&ctx).is_ok();

    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        if field(row, "deleted_at", "deletedAt")
            .and_then(unwrap_opt)
            .is_some()
        {
            continue;
        }
        let creds_ref =
            val_str(row, "credentials_reference", "credentialsReference").unwrap_or_default();
        let secret = if let (Some(p), false) = (pool, creds_ref.is_empty()) {
            store::get_secret(p, &creds_ref).await.ok().flatten()
        } else {
            None
        };
        items.push(enrich_connection_view(
            row,
            secret.as_ref(),
            enc_key.as_ref(),
            is_admin,
        )?);
    }
    Ok(Json(json!({ "data": items })))
}

async fn update_connection(
    State(state): State<Arc<AppState>>,
    Path(payment_account_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<UpdateConnectionRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_account", "write")?;

    let sql = format!(
        "SELECT * FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND payment_account_id = {payment_account_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let existing = rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment provider connection not found".into()))?;

    let mode_raw = req
        .mode
        .unwrap_or_else(|| val_enum(existing, "mode", "mode"));
    let (mode_str, mode_variant) = parse_mode(&mode_raw)?;
    let env_raw = req
        .environment
        .unwrap_or_else(|| val_enum(existing, "environment", "environment"));
    let (is_sandbox, _env_str, env_variant) = parse_env(&env_raw)?;

    let currency_code = req
        .currency_code
        .map(|s| s.trim().to_ascii_uppercase())
        .unwrap_or_else(|| val_str(existing, "currency_code", "currencyCode").unwrap_or_default());
    if mode_str == "direct_api" {
        let country = val_str(existing, "country_code", "countryCode").unwrap_or_default();
        if !capabilities_for(MobileMoneyProvider::MtnMomo).supports_market_currency(
            &country,
            &currency_code,
            is_sandbox,
        ) {
            return Err(ApiError::BadRequest(format!(
                "MTN MoMo {} does not support a {currency_code} wallet",
                if is_sandbox { "sandbox" } else { "live" }
            )));
        }
    }

    let creds_ref = credentials_reference_for(organization_id, company_id, payment_account_id);
    let wh_ref = webhook_secret_reference_for(organization_id, company_id, payment_account_id);

    let existing_meta = val_str(existing, "metadata", "metadata");
    let effective_live_evidence = match req.live_activation_evidence {
        Some(ev) => Some(ev),
        None => parse_live_activation_evidence(existing_meta.as_deref())
            .map_err(ApiError::BadRequest)?,
    };

    if req.credentials.is_some() || mode_str == "direct_api" {
        require_momo_enabled()?;
        if req.credentials.is_some() {
            require_credential_admin(&ctx)?;
        }
        if mode_str == "direct_api" && !is_sandbox {
            evaluate_controlled_live_activation_gate(
                is_momo_live_collection_enabled(),
                require_credential_admin(&ctx).is_ok(),
                effective_live_evidence.as_ref(),
                false,
                false,
            )
            .map_err(ApiError::Forbidden)?;
        }
        let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
        store::verify(pool).await.map_err(ApiError::unavailable)?;
        let enc_key = require_encryption_key()?;
        let prev = store::get_secret(pool, &creds_ref)
            .await
            .map_err(ApiError::unavailable)?;
        let prev_creds = prev
            .as_ref()
            .and_then(|s| s.encrypted_credentials.as_deref())
            .and_then(|ct| decrypt_secrets(&enc_key, ct).ok());

        if let Some(c_in) = req.credentials.as_ref() {
            let api_user = c_in
                .api_user
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_creds.as_ref().map(|p| p.api_user.clone()))
                .ok_or_else(|| ApiError::BadRequest("credentials.apiUser is required".into()))?;
            let api_key = c_in
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_creds.as_ref().map(|p| p.api_key.clone()))
                .ok_or_else(|| ApiError::BadRequest("credentials.apiKey is required".into()))?;
            let subscription_key = c_in
                .subscription_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_creds.as_ref().map(|p| p.subscription_key.clone()))
                .ok_or_else(|| {
                    ApiError::BadRequest("credentials.subscriptionKey is required".into())
                })?;
            let enc_creds = encrypt_secrets(
                &enc_key,
                &MtnMomoSecrets {
                    api_user,
                    api_key,
                    subscription_key,
                },
            )?;
            let (enc_wh, wh_hash) = match prev {
                Some(p) => (p.encrypted_webhook_token, p.webhook_token_hash),
                None => {
                    let (tok, hash) = new_webhook_token();
                    (encrypt_webhook_token(&enc_key, &tok)?, hash)
                }
            };
            store::upsert_secret(
                pool,
                &store::StoredSecret {
                    credentials_reference: creds_ref.clone(),
                    organization_id,
                    company_id,
                    payment_account_id,
                    provider: "mtn_momo".to_string(),
                    encrypted_credentials: Some(enc_creds),
                    encrypted_webhook_token: enc_wh,
                    webhook_token_hash: wh_hash,
                },
            )
            .await
            .map_err(ApiError::unavailable)?;
        } else if mode_str == "direct_api" && prev_creds.is_none() {
            return Err(ApiError::BadRequest(
                "credentials are required to switch to direct_api mode".into(),
            ));
        }
    }

    let target_env = req.target_environment.unwrap_or_else(|| {
        if is_sandbox {
            "sandbox".to_string()
        } else {
            val_str(existing, "target_environment", "targetEnvironment")
                .filter(|s| s != "sandbox")
                .unwrap_or_else(|| RWANDA_LIVE_TARGET_ENV.to_string())
        }
    });

    let updated_metadata = effective_live_evidence
        .as_ref()
        .map(|ev| json!({ "liveActivationEvidence": ev }).to_string())
        .or(existing_meta);
    let params = json!({
        "company_id": company_id,
        "payment_account_id": payment_account_id,
        "mode": to_unit_enum(&json!(mode_variant))?,
        "environment": to_unit_enum(&json!(env_variant))?,
        "country_code": val_str(existing, "country_code", "countryCode").unwrap_or_else(|| "RW".into()),
        "currency_code": currency_code,
        "target_environment": target_env,
        "display_name": req.display_name.unwrap_or_else(|| val_str(existing, "display_name", "displayName").unwrap_or_default()),
        "display_number": req.display_number.unwrap_or_else(|| val_str(existing, "display_number", "displayNumber").unwrap_or_default()),
        "identifier_kind": req.identifier_kind.unwrap_or_else(|| val_str(existing, "identifier_kind", "identifierKind").unwrap_or_else(|| "msisdn".into())),
        "account_holder_name": sats_option(req.account_holder_name.or_else(|| val_str(existing, "account_holder_name", "accountHolderName"))),
        "show_on_invoices": req.show_on_invoices.unwrap_or_else(|| val_bool(existing, "show_on_invoices", "showOnInvoices")),
        "credentials_reference": if mode_str == "direct_api" { &creds_ref } else { "" },
        "webhook_secret_reference": if mode_str == "direct_api" { &wh_ref } else { "" },
        "webhook_url": sats_option(None::<String>),
        "is_active": req.is_active.unwrap_or_else(|| val_bool(existing, "is_active", "isActive")),
        "metadata": sats_option(updated_metadata.as_deref()),
    });
    dispatch_payment_provider_command(
        &state,
        &session,
        company_id,
        "upsert_payment_provider_connection",
        params,
    )
    .await?;

    let updated_rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let updated = updated_rows
        .first()
        .ok_or_else(|| ApiError::Internal("failed to reload provider connection".into()))?;
    if mode_str == "direct_api" && val_bool(updated, "is_active", "isActive") {
        let connection_id = val_u64(updated, "id", "id")
            .ok_or_else(|| ApiError::Internal("missing connection id".into()))?;
        link_payment_server(&state, &session, company_id, connection_id)
            .await
            .map_err(|error| link_failure(error, organization_id, connection_id))?;
    }
    let pool = pg_pool::required_pool().ok();
    let enc_key = require_encryption_key().ok();
    let secret = if let Some(p) = pool {
        store::get_secret(p, &creds_ref).await.ok().flatten()
    } else {
        None
    };
    let view = enrich_connection_view(
        updated,
        secret.as_ref(),
        enc_key.as_ref(),
        require_credential_admin(&ctx).is_ok(),
    )?;
    Ok(Json(json!({ "data": view })))
}

async fn test_connection(
    State(state): State<Arc<AppState>>,
    Path(payment_account_id): Path<u64>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    require_momo_enabled()?;
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_credential_admin(&ctx)?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    store::verify(pool).await.map_err(ApiError::unavailable)?;
    let enc_key = require_encryption_key()?;

    let sql = format!(
        "SELECT * FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND payment_account_id = {payment_account_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let row = rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment provider connection not found".into()))?;
    let connection_id = val_u64(row, "id", "id")
        .ok_or_else(|| ApiError::Internal("missing connection id".into()))?;
    let creds_ref =
        val_str(row, "credentials_reference", "credentialsReference").unwrap_or_default();
    let secret_row = store::get_secret(pool, &creds_ref)
        .await
        .map_err(ApiError::unavailable)?
        .ok_or_else(|| ApiError::BadRequest("no credentials stored for this connection".into()))?;
    let enc_creds = secret_row
        .encrypted_credentials
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("connection is in manual mode".into()))?;
    let secrets = decrypt_secrets(&enc_key, enc_creds)?;
    link_payment_server(&state, &session, company_id, connection_id)
        .await
        .map_err(|error| link_failure(error, organization_id, connection_id))?;

    let env = val_enum(row, "environment", "environment");
    let sandbox = env.eq_ignore_ascii_case("sandbox");
    let target_env =
        val_str(row, "target_environment", "targetEnvironment").unwrap_or_else(|| "sandbox".into());
    let client = MtnMomoClient::for_environment(sandbox).map_err(ApiError::internal)?;
    let cache_key = format!("conn-{connection_id}");
    let mtn_ctx = MtnMomoContext {
        cache_key: &cache_key,
        target_environment: &target_env,
        secrets: &secrets,
    };

    match client.verify_credentials(&mtn_ctx).await {
        Ok(health) => {
            let _ = dispatch_internal_reducer(
                &state,
                InternalRouteAuthority::PaymentProviderWebhook,
                Some(organization_id),
                "record_payment_provider_health",
                json!([organization_id, {
                    "connection_id": connection_id,
                    "healthy": true,
                    "error_message": sats_option(None::<String>),
                }]),
            )
            .await;
            Ok(Json(json!({ "ok": true, "data": health })))
        }
        Err(err) => {
            let msg = err.to_string();
            let _ = dispatch_internal_reducer(
                &state,
                InternalRouteAuthority::PaymentProviderWebhook,
                Some(organization_id),
                "record_payment_provider_health",
                json!([organization_id, {
                    "connection_id": connection_id,
                    "healthy": false,
                    "error_message": sats_option(Some(&msg)),
                }]),
            )
            .await;
            Ok(Json(json!({ "ok": false, "error": msg })))
        }
    }
}

async fn rotate_webhook(
    State(state): State<Arc<AppState>>,
    Path(payment_account_id): Path<u64>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    require_momo_enabled()?;
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_credential_admin(&ctx)?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    store::verify(pool).await.map_err(ApiError::unavailable)?;
    let enc_key = require_encryption_key()?;

    let sql = format!(
        "SELECT id, credentials_reference FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND payment_account_id = {payment_account_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let row = rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment provider connection not found".into()))?;
    let connection_id = val_u64(row, "id", "id")
        .ok_or_else(|| ApiError::Internal("missing connection id".into()))?;
    let creds_ref =
        val_str(row, "credentials_reference", "credentialsReference").unwrap_or_default();

    let (token, hash) = new_webhook_token();
    let enc_tok = encrypt_webhook_token(&enc_key, &token)?;
    let updated = store::rotate_webhook_token(pool, &creds_ref, &enc_tok, &hash)
        .await
        .map_err(ApiError::unavailable)?;
    if !updated {
        return Err(ApiError::NotFound(
            "secret row not found for connection".into(),
        ));
    }
    let url = build_momo_webhook_url(connection_id, &token);
    Ok(Json(json!({ "data": { "webhookUrl": url } })))
}

async fn create_intent(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<CreateIntentRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    require_momo_enabled()?;
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "create")?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    store::verify(pool).await.map_err(ApiError::unavailable)?;
    let enc_key = require_encryption_key()?;

    let conn_sql = format!(
        "SELECT * FROM payment_provider_connection WHERE organization_id = {organization_id} AND company_id = {company_id} AND id = {} LIMIT 1",
        req.connection_id
    );
    let conn_rows = ctx
        .client()
        .query_sql(&conn_sql)
        .await
        .map_err(ApiError::internal)?;
    let conn_row = conn_rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment provider connection not found".into()))?;
    let payment_account_id = val_u64(conn_row, "payment_account_id", "paymentAccountId")
        .ok_or_else(|| ApiError::Internal("missing payment_account_id".into()))?;
    let env = val_enum(conn_row, "environment", "environment");
    let sandbox = env.eq_ignore_ascii_case("sandbox");
    let env_str = if sandbox { "sandbox" } else { "live" };
    if !sandbox {
        let conn_meta = val_str(conn_row, "metadata", "metadata");
        let stored_evidence =
            parse_live_activation_evidence(conn_meta.as_deref()).map_err(ApiError::Forbidden)?;
        let sync_status = val_enum(conn_row, "sync_status", "syncStatus");
        let connection_healthy = sync_status.eq_ignore_ascii_case("connected")
            && val_str(conn_row, "last_error", "lastError").is_none();
        evaluate_controlled_live_activation_gate(
            is_momo_live_collection_enabled(),
            true,
            stored_evidence.as_ref(),
            true,
            connection_healthy,
        )
        .map_err(ApiError::Forbidden)?;
    }
    let target_env = val_str(conn_row, "target_environment", "targetEnvironment")
        .unwrap_or_else(|| "sandbox".into());
    let currency_code =
        val_str(conn_row, "currency_code", "currencyCode").unwrap_or_else(|| "RWF".into());
    let creds_ref =
        val_str(conn_row, "credentials_reference", "credentialsReference").unwrap_or_default();

    let amount_text = normalize_amount_text(&req.amount)?;
    let msisdn =
        normalize_rwanda_msisdn(&req.payer_msisdn, sandbox).map_err(ApiError::BadRequest)?;
    let intent_key = req
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_uuid_v4);

    let acct_sql = format!(
        "SELECT currency_id FROM payment_account WHERE organization_id = {organization_id} AND id = {payment_account_id} LIMIT 1"
    );
    let acct_rows = ctx
        .client()
        .query_sql(&acct_sql)
        .await
        .map_err(ApiError::internal)?;
    let currency_id = acct_rows
        .first()
        .and_then(|r| val_u64(r, "currency_id", "currencyId"))
        .ok_or_else(|| ApiError::NotFound("payment account not found".into()))?;

    let payer_msg = req
        .payer_message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Payment request")
        .to_string();
    let payee_note = req
        .payee_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Lumiere ERP")
        .to_string();

    // 0. Unified cross-channel duplicate & uncertain-outcome preflight before creating intent.
    let existing_records = load_company_reconciliation_records(&ctx, organization_id, company_id)
        .await
        .unwrap_or_default();
    if let Some(move_id) = req.source_move_id {
        if let Some(active) = existing_records.iter().find(|row| {
            row.channel == PaymentChannel::MobileMoneyIntent
                && row.source_move_id == Some(move_id)
                && row.claims_cash
                && row.idempotency_key.as_deref() != Some(intent_key.as_str())
        }) {
            return Err(ApiError::Conflict(format!(
                "an active or uncertain collection intent (#{}, state={}) already exists for invoice #{}; review the reconciliation queue before creating another request",
                active.record_id, active.state, move_id
            )));
        }
    }
    if let Ok(amount_minor) = parse_decimal_to_minor_units(&amount_text, 2) {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        if let Some(conflict) = check_unified_duplicate(
            &DuplicateCandidate {
                channel: PaymentChannel::MobileMoneyIntent,
                company_id,
                currency_code: currency_code.clone(),
                direction: "inbound".to_string(),
                amount_minor,
                occurred_at_ms: now_ms,
                counterparty_key: Some(format!("partner:{}", req.partner_id)),
                idempotency_key: None,
                provider_references: vec![intent_key.clone()],
                originating_record: None,
            },
            &existing_records,
        ) {
            // Allow idempotent replay of the exact same MoMo intent_key; block cross-channel duplicates.
            if conflict.existing_channel != PaymentChannel::MobileMoneyIntent {
                return Err(ApiError::Conflict(format!(
                    "Duplicate payment blocked ({:?}): {}",
                    conflict.match_kind, conflict.reason
                )));
            }
        }
    }

    // 1. Create canonical Prepared intent in SpacetimeDB.
    let create_params = json!({
        "company_id": company_id,
        "connection_id": req.connection_id,
        "intent_key": intent_key,
        "partner_id": req.partner_id,
        "source_move_id": sats_option(req.source_move_id),
        "currency_id": currency_id,
        "amount_text": amount_text,
        "currency_code": currency_code,
        "counterparty_msisdn_masked": msisdn.masked,
        "counterparty_msisdn_hash": msisdn.sha256,
        "payer_message": sats_option(Some(&payer_msg)),
        "payee_note": sats_option(Some(&payee_note)),
        "metadata": sats_option(None::<String>),
    });
    dispatch_payment_provider_command(
        &state,
        &session,
        company_id,
        "create_payment_collection_intent",
        create_params,
    )
    .await?;

    let intent_sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND intent_key = {} LIMIT 1",
        sql_str(&intent_key)
    );
    let intent_rows = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    let intent_row = intent_rows
        .first()
        .ok_or_else(|| ApiError::Internal("failed to load created collection intent".into()))?;
    let intent_id = val_u64(intent_row, "id", "id")
        .ok_or_else(|| ApiError::Internal("missing intent id".into()))?;

    // If this was an idempotent replay of an already-submitted intent, return it.
    let current_state = val_enum(intent_row, "state", "state");
    if !current_state.eq_ignore_ascii_case("prepared") {
        return Ok((StatusCode::OK, Json(json!({ "data": intent_row }))));
    }

    // 2. Decrypt secrets and call MTN MoMo `requesttopay`.
    let secret_row = store::get_secret(pool, &creds_ref)
        .await
        .map_err(ApiError::unavailable)?
        .ok_or_else(|| ApiError::BadRequest("provider credentials not found".into()))?;
    let enc_creds = secret_row
        .encrypted_credentials
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("connection is in manual mode".into()))?;
    let secrets = decrypt_secrets(&enc_key, enc_creds)?;
    let callback_url = decrypt_webhook_token(&enc_key, &secret_row.encrypted_webhook_token)
        .ok()
        .and_then(|tok| build_momo_webhook_url(req.connection_id, &tok));

    let client = MtnMomoClient::for_environment(sandbox).map_err(ApiError::internal)?;
    let cache_key = format!("conn-{}", req.connection_id);
    let mtn_ctx = MtnMomoContext {
        cache_key: &cache_key,
        target_environment: &target_env,
        secrets: &secrets,
    };
    let submission = client
        .request_collection(
            &mtn_ctx,
            &CollectionRequest {
                reference_id: &intent_key,
                external_id: &intent_key,
                amount_text: &amount_text,
                currency_code: &currency_code,
                payer_msisdn: &msisdn.digits,
                payer_message: &payer_msg,
                payee_note: &payee_note,
                callback_url: callback_url.as_deref(),
            },
        )
        .await
        .map_err(|e| ApiError::Unavailable(e.to_string()))?;

    let (next_state, provider_status, failure_reason, should_poll) = match submission {
        CollectionSubmission::Accepted => ("Pending", "ACCEPTED", None, true),
        CollectionSubmission::AlreadyExists => ("Pending", "ALREADY_EXISTS", None, true),
        CollectionSubmission::Rejected { reason } => ("Failed", "REJECTED", Some(reason), false),
        CollectionSubmission::Unknown { reason } => ("Unknown", "UNKNOWN", Some(reason), true),
    };

    // 3. Record submission outcome in SpacetimeDB under PaymentProviderPrincipal.
    if let Err(err) = dispatch_internal_reducer(
        &state,
        InternalRouteAuthority::PaymentProviderWebhook,
        Some(organization_id),
        "record_payment_collection_intent_submission",
        json!([organization_id, {
            "connection_id": req.connection_id,
            "intent_id": intent_id,
            "state": to_unit_enum(&json!(next_state))?,
            "provider_status": sats_option(Some(provider_status)),
            "failure_reason": sats_option(failure_reason.as_deref()),
        }]),
    )
    .await
    {
        tracing::warn!(
            organization_id,
            intent_id,
            error = %err,
            "failed to record mobile-money submission state in spacetimedb"
        );
    }

    // 4. Schedule ephemeral polling in Postgres if pending/unknown.
    if should_poll {
        if let Err(err) = store::enqueue_poll(
            pool,
            intent_id,
            &intent_key,
            organization_id,
            company_id,
            req.connection_id,
            &creds_ref,
            "mtn_momo",
            env_str,
            &target_env,
            &amount_text,
            &currency_code,
            10.0,
            DEFAULT_INTENT_TTL_HOURS,
        )
        .await
        {
            tracing::warn!(
                organization_id,
                intent_id,
                error = %err,
                "failed to enqueue mobile-money poll schedule"
            );
        }
    }

    let final_rows = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    let final_row = final_rows
        .first()
        .cloned()
        .unwrap_or_else(|| intent_row.clone());
    Ok((StatusCode::CREATED, Json(json!({ "data": final_row }))))
}

async fn list_intents(
    State(state): State<Arc<AppState>>,
    Query(q): Query<IntentListQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let filtered: Vec<Value> = rows
        .into_iter()
        .filter(|r| {
            if let Some(ref st) = q.state {
                if !val_enum(r, "state", "state").eq_ignore_ascii_case(st.trim()) {
                    return false;
                }
            }
            if let Some(mid) = q.source_move_id {
                if val_u64(r, "source_move_id", "sourceMoveId") != Some(mid) {
                    return false;
                }
            }
            true
        })
        .collect();
    Ok(Json(json!({ "data": filtered })))
}

async fn get_intent(
    State(state): State<Arc<AppState>>,
    Path(intent_id): Path<u64>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND company_id = {company_id} AND id = {intent_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let row = rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment collection intent not found".into()))?;
    Ok(Json(json!({ "data": row })))
}

async fn refresh_intent(
    State(state): State<Arc<AppState>>,
    Path(intent_id): Path<u64>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    require_momo_enabled()?;
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    store::verify(pool).await.map_err(ApiError::unavailable)?;
    let enc_key = require_encryption_key()?;

    let intent_sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND company_id = {company_id} AND id = {intent_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    let intent_row = rows
        .first()
        .ok_or_else(|| ApiError::NotFound("payment collection intent not found".into()))?;
    let connection_id = val_u64(intent_row, "connection_id", "connectionId")
        .ok_or_else(|| ApiError::Internal("missing connection_id".into()))?;
    let intent_key = val_str(intent_row, "intent_key", "intentKey").unwrap_or_default();

    let conn_sql = format!(
        "SELECT environment, target_environment, credentials_reference FROM payment_provider_connection WHERE organization_id = {organization_id} AND id = {connection_id} LIMIT 1"
    );
    let conn_rows = ctx
        .client()
        .query_sql(&conn_sql)
        .await
        .map_err(ApiError::internal)?;
    let conn_row = conn_rows
        .first()
        .ok_or_else(|| ApiError::NotFound("provider connection not found".into()))?;
    let env = val_enum(conn_row, "environment", "environment");
    let lease = store::PollLease {
        intent_id,
        intent_key,
        organization_id,
        company_id,
        connection_id,
        credentials_reference: val_str(conn_row, "credentials_reference", "credentialsReference")
            .unwrap_or_default(),
        provider: "mtn_momo".to_string(),
        environment: if env.eq_ignore_ascii_case("sandbox") {
            "sandbox".into()
        } else {
            "live".into()
        },
        target_environment: val_str(conn_row, "target_environment", "targetEnvironment")
            .unwrap_or_else(|| "sandbox".into()),
        expected_amount_text: val_str(intent_row, "amount_text", "amountText").unwrap_or_default(),
        expected_currency_code: val_str(intent_row, "currency_code", "currencyCode")
            .unwrap_or_default(),
        attempts: 1,
        expired: false,
        lease_token: String::new(),
    };

    verify_and_apply_poll(&state, pool, &enc_key, &lease, None).await?;

    let updated = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "data": updated.first() })))
}

async fn materialize_intent(
    State(state): State<Arc<AppState>>,
    Path(intent_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<MaterializeIntentRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "create")?;
    if req.auto_post {
        require_perm(&ctx, "payment_transaction", "post")?;
    }
    dispatch_payment_provider_command(
        &state,
        &session,
        company_id,
        "materialize_payment_collection_intent",
        json!({
            "company_id": company_id,
            "intent_id": intent_id,
            "auto_post": req.auto_post,
        }),
    )
    .await?;

    let intent_sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND company_id = {company_id} AND id = {intent_id} LIMIT 1"
    );
    let rows = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "data": rows.first() })))
}

/// Public mobile-money callback intake (`PUT` and `POST`).
///
/// Authenticates via the per-connection random URL token (constant-time SHA-256
/// compare) AND, when `X-Lumiere-Signature` / `X-Provider-Signature` is supplied,
/// verifies the HMAC-SHA256 signature and timestamp replay window fail-closed
/// before enqueueing into `lumiere_payments.webhook_inbox`. The worker actively
/// verifies status via the provider adapter before writing any truth into SpacetimeDB.
async fn receive_momo_webhook(
    method: Method,
    headers: HeaderMap,
    Path((connection_id, webhook_token)): Path<(u64, String)>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    require_momo_enabled()?;
    if connection_id == 0 || webhook_token.trim().is_empty() {
        return Err(ApiError::Unauthorized);
    }
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    store::verify(pool).await.map_err(ApiError::unavailable)?;

    let candidate_hash = sha256_hex(webhook_token.as_bytes());
    let secret = store::get_secret_by_webhook_hash(pool, &candidate_hash)
        .await
        .map_err(ApiError::unavailable)?
        .ok_or(ApiError::Unauthorized)?;
    if !verify_webhook_token(&secret.webhook_token_hash, &webhook_token) {
        return Err(ApiError::Unauthorized);
    }

    // Optional strict HMAC-SHA256 + timestamp replay verification when signature header is sent.
    if let Some(sig) = headers
        .get("x-lumiere-signature")
        .or_else(|| headers.get("x-provider-signature"))
        .and_then(|v| v.to_str().ok())
    {
        if let Some(ts_raw) = headers
            .get("x-lumiere-timestamp")
            .or_else(|| headers.get("x-provider-timestamp"))
            .and_then(|v| v.to_str().ok())
        {
            let ts = ts_raw
                .trim()
                .parse::<i64>()
                .map_err(|_| ApiError::Unauthorized)?;
            let now_secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            if (now_secs - ts).abs() > DEFAULT_CALLBACK_MAX_SKEW_SECS {
                return Err(ApiError::Unauthorized);
            }
            let mut signed = format!("{ts}.").into_bytes();
            signed.extend_from_slice(&body);
            if !verify_hmac_sha256_signature(&webhook_token, &signed, sig) {
                return Err(ApiError::Unauthorized);
            }
        } else if !verify_hmac_sha256_signature(&webhook_token, &body, sig) {
            return Err(ApiError::Unauthorized);
        }
    }

    let payload_text = std::str::from_utf8(&body)
        .map_err(|_| ApiError::BadRequest("webhook body must be valid UTF-8".into()))?;
    let event_key = sha256_hex(format!("{connection_id}:{payload_text}").as_bytes());
    let http_method = if method == Method::PUT { "PUT" } else { "POST" };

    store::enqueue_webhook(
        pool,
        secret.organization_id,
        secret.company_id,
        connection_id,
        &secret.provider,
        http_method,
        &event_key,
        payload_text,
    )
    .await
    .map_err(ApiError::unavailable)?;

    Ok((StatusCode::OK, Json(json!({ "accepted": true }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SandboxProvisionRequest {
    company_id: u64,
    subscription_key: String,
    #[serde(default)]
    payment_account_id: Option<u64>,
}

/// 1-click MTN MoMo Sandbox helper: creates a UUID v4 API User and API Key from
/// a single sandbox `Ocp-Apim-Subscription-Key` via MTN's sandbox provisioning API.
/// If `paymentAccountId` is provided, immediately stores the encrypted secrets
/// in `lumiere_payments.provider_secret` without returning `apiKey` to the browser.
async fn sandbox_provision(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<SandboxProvisionRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    require_momo_enabled()?;
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_credential_admin(&ctx)?;

    let callback_host = std::env::var(crate::mobile_money::crypto::PUBLIC_API_BASE_URL_ENV)
        .ok()
        .and_then(|u| url::Url::parse(u.trim()).ok())
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "localhost".to_string());

    let client = MtnMomoClient::for_environment(true).map_err(ApiError::internal)?;
    let secrets = client
        .provision_sandbox_credentials(&req.subscription_key, &callback_host)
        .await
        .map_err(|e| match e {
            crate::mobile_money::MobileMoneyError::AuthFailed(m) => ApiError::BadRequest(m),
            other => ApiError::Unavailable(other.to_string()),
        })?;

    if let Some(payment_account_id) = req.payment_account_id {
        let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
        store::verify(pool).await.map_err(ApiError::unavailable)?;
        let enc_key = require_encryption_key()?;
        let creds_ref = credentials_reference_for(organization_id, company_id, payment_account_id);
        let prev = store::get_secret(pool, &creds_ref)
            .await
            .map_err(ApiError::unavailable)?;
        let (enc_wh, wh_hash) = match prev {
            Some(p) => (p.encrypted_webhook_token, p.webhook_token_hash),
            None => {
                let (tok, hash) = new_webhook_token();
                (encrypt_webhook_token(&enc_key, &tok)?, hash)
            }
        };
        let enc_creds = encrypt_secrets(&enc_key, &secrets)?;
        store::upsert_secret(
            pool,
            &store::StoredSecret {
                credentials_reference: creds_ref,
                organization_id,
                company_id,
                payment_account_id,
                provider: "mtn_momo".to_string(),
                encrypted_credentials: Some(enc_creds),
                encrypted_webhook_token: enc_wh,
                webhook_token_hash: wh_hash,
            },
        )
        .await
        .map_err(ApiError::unavailable)?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({
                "data": {
                    "stored": true,
                    "apiUserMasked": mask_secret(&secrets.api_user),
                    "subscriptionKeyHint": mask_secret(&secrets.subscription_key),
                }
            })),
        ));
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "data": {
                "stored": false,
                "apiUser": secrets.api_user,
                "apiKey": secrets.api_key,
                "subscriptionKeyHint": mask_secret(&secrets.subscription_key),
            }
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckEvidenceRequest {
    company_id: u64,
    provider_reference: String,
    #[serde(default)]
    financial_transaction_id: Option<String>,
    currency_code: String,
    #[serde(default = "default_decimals")]
    decimal_places: u8,
    gross_amount: String,
    #[serde(default = "default_zero_str")]
    fee_amount: String,
    net_amount: String,
    #[serde(default)]
    bearer_policy: FeeBearerPolicy,
    provider_status: String,
}

const fn default_decimals() -> u8 {
    2
}

fn default_zero_str() -> String {
    "0".to_string()
}

fn val_f64(row: &Value, snake: &str, camel: &str) -> Option<f64> {
    let inner = field(row, snake, camel).and_then(unwrap_opt)?;
    inner
        .as_f64()
        .or_else(|| inner.as_i64().map(|n| n as f64))
        .or_else(|| inner.as_str().and_then(|s| s.parse::<f64>().ok()))
}

fn val_timestamp_ms(row: &Value, snake: &str, camel: &str) -> i64 {
    let Some(inner) = field(row, snake, camel).and_then(unwrap_opt) else {
        return 0;
    };
    if let Some(n) = inner.as_i64() {
        return if n > 10_000_000_000_000 { n / 1000 } else { n };
    }
    if let Some(obj) = inner.as_object() {
        if let Some(micros) = obj
            .get("__timestamp_micros_since_unix_epoch__")
            .and_then(|v| {
                v.as_i64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            })
        {
            return micros / 1000;
        }
    }
    0
}

fn f64_to_minor(amount: f64, decimals: u8) -> i64 {
    if !amount.is_finite() {
        return 0;
    }
    let scale = 10_f64.powi(i32::from(decimals.min(6)));
    (amount * scale).round() as i64
}

async fn load_company_reconciliation_records(
    ctx: &TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
) -> Result<Vec<ChannelPaymentRecord>, ApiError> {
    let mut records = Vec::new();

    // Load currency codes + decimal places map for company/org.
    let curr_sql = format!(
        "SELECT id, code, decimal_places FROM currency WHERE organization_id = {organization_id}"
    );
    let curr_rows = ctx
        .client()
        .query_sql(&curr_sql)
        .await
        .map_err(ApiError::internal)?;
    let mut currency_info: std::collections::BTreeMap<u64, (String, u8)> =
        std::collections::BTreeMap::new();
    for row in &curr_rows {
        if let Some(id) = val_u64(row, "id", "id") {
            let code = val_str(row, "code", "code").unwrap_or_else(|| "RWF".to_string());
            let dec = val_u64(row, "decimal_places", "decimalPlaces")
                .and_then(|d| u8::try_from(d).ok())
                .unwrap_or(2);
            currency_info.insert(id, (code, dec));
        }
    }

    // 1. Mobile Money collection intents.
    let intent_sql = format!(
        "SELECT * FROM payment_collection_intent WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let intent_rows = ctx
        .client()
        .query_sql(&intent_sql)
        .await
        .map_err(ApiError::internal)?;
    for row in &intent_rows {
        let Some(id) = val_u64(row, "id", "id") else {
            continue;
        };
        let state = val_enum(row, "state", "state");
        let currency_id = val_u64(row, "currency_id", "currencyId").unwrap_or(0);
        let (fallback_code, dec) = currency_info
            .get(&currency_id)
            .cloned()
            .unwrap_or_else(|| ("RWF".to_string(), 2));
        let currency_code = val_str(row, "currency_code", "currencyCode").unwrap_or(fallback_code);
        let amount_text = val_str(row, "amount_text", "amountText").unwrap_or_default();
        let gross_minor = parse_decimal_to_minor_units(&amount_text, dec).unwrap_or(0);
        let intent_key = val_str(row, "intent_key", "intentKey").unwrap_or_default();
        let mut refs = Vec::new();
        if !intent_key.is_empty() {
            refs.push(intent_key.clone());
        }
        if let Some(fin) = val_str(row, "financial_transaction_id", "financialTransactionId") {
            if !fin.trim().is_empty() {
                refs.push(fin);
            }
        }
        let lower_state = state.to_ascii_lowercase();
        let claims_cash = matches!(
            lower_state.as_str(),
            "submitted" | "pending" | "confirmed" | "unknown" | "materialized"
        );
        records.push(ChannelPaymentRecord {
            channel: PaymentChannel::MobileMoneyIntent,
            record_id: id,
            company_id,
            currency_code,
            direction: "inbound".to_string(),
            gross_minor,
            fee_minor: 0,
            net_minor: gross_minor,
            occurred_at_ms: val_timestamp_ms(row, "created_at", "createdAt"),
            counterparty_key: val_u64(row, "partner_id", "partnerId")
                .map(|pid| format!("partner:{pid}")),
            idempotency_key: if intent_key.is_empty() {
                None
            } else {
                Some(intent_key)
            },
            provider_references: refs,
            state,
            claims_cash,
            source_move_id: val_u64(row, "source_move_id", "sourceMoveId"),
            linked_transaction_id: val_u64(row, "payment_transaction_id", "paymentTransactionId"),
            failure_reason: val_str(row, "failure_reason", "failureReason"),
        });
    }

    // 2. Payment fees indexed by payment_transaction_id.
    let fee_sql = format!(
        "SELECT * FROM payment_fee WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let fee_rows = ctx
        .client()
        .query_sql(&fee_sql)
        .await
        .map_err(ApiError::internal)?;
    let mut fee_minor_by_tx: std::collections::BTreeMap<u64, i64> =
        std::collections::BTreeMap::new();
    for row in &fee_rows {
        let Some(tx_id) = val_u64(row, "payment_transaction_id", "paymentTransactionId") else {
            continue;
        };
        let curr_id = val_u64(row, "currency_id", "currencyId").unwrap_or(0);
        let dec = currency_info.get(&curr_id).map(|(_, d)| *d).unwrap_or(2);
        let amt = val_f64(row, "amount", "amount").unwrap_or(0.0);
        let tax = val_f64(row, "tax_amount", "taxAmount").unwrap_or(0.0);
        let entry = fee_minor_by_tx.entry(tx_id).or_insert(0);
        *entry = entry.saturating_add(f64_to_minor(amt + tax, dec));
    }

    // 3. Operational PaymentTransactions.
    let tx_sql = format!(
        "SELECT * FROM payment_transaction WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let tx_rows = ctx
        .client()
        .query_sql(&tx_sql)
        .await
        .map_err(ApiError::internal)?;
    for row in &tx_rows {
        let Some(id) = val_u64(row, "id", "id") else {
            continue;
        };
        if val_str(row, "source_entity", "sourceEntity").as_deref() == Some("reversal") {
            continue;
        }
        let status = val_enum(row, "status", "status");
        let lower_status = status.to_ascii_lowercase();
        let claims_cash = matches!(lower_status.as_str(), "draft" | "posted");
        let curr_id = val_u64(row, "currency_id", "currencyId").unwrap_or(0);
        let (currency_code, dec) = currency_info
            .get(&curr_id)
            .cloned()
            .unwrap_or_else(|| ("RWF".to_string(), 2));
        let gross_minor = f64_to_minor(
            val_f64(row, "gross_external_amount", "grossExternalAmount").unwrap_or(0.0),
            dec,
        );
        let net_minor = f64_to_minor(
            val_f64(row, "net_account_amount", "netAccountAmount").unwrap_or(0.0),
            dec,
        );
        let fee_minor = fee_minor_by_tx.get(&id).copied().unwrap_or(0);
        let mut refs = Vec::new();
        if let Some(ext) = val_str(row, "external_reference", "externalReference") {
            if !ext.trim().is_empty() {
                refs.push(ext);
            }
        }
        if let Some(fp) = val_str(row, "reference_fingerprint", "referenceFingerprint") {
            if !fp.trim().is_empty() && !refs.contains(&fp) {
                refs.push(fp);
            }
        }
        let direction = val_enum(row, "direction", "direction").to_ascii_lowercase();
        records.push(ChannelPaymentRecord {
            channel: PaymentChannel::ManualPayment,
            record_id: id,
            company_id,
            currency_code,
            direction: if direction.is_empty() {
                "inbound".to_string()
            } else {
                direction
            },
            gross_minor,
            fee_minor,
            net_minor,
            occurred_at_ms: val_timestamp_ms(row, "occurred_at", "occurredAt"),
            counterparty_key: val_u64(row, "partner_id", "partnerId")
                .map(|pid| format!("partner:{pid}")),
            idempotency_key: None,
            provider_references: refs,
            state: status,
            claims_cash,
            source_move_id: val_u64(row, "source_entity_id", "sourceEntityId"),
            linked_transaction_id: None,
            failure_reason: None,
        });
    }

    // 4. Staged Bank Statement Import Lines.
    let imp_sql = format!(
        "SELECT id, currency_id, state FROM bank_statement_import WHERE organization_id = {organization_id} AND company_id = {company_id}"
    );
    let imp_rows = ctx
        .client()
        .query_sql(&imp_sql)
        .await
        .map_err(ApiError::internal)?;
    let mut import_meta: std::collections::BTreeMap<u64, (String, u8, String)> =
        std::collections::BTreeMap::new();
    for row in &imp_rows {
        if let Some(imp_id) = val_u64(row, "id", "id") {
            let curr_id = val_u64(row, "currency_id", "currencyId").unwrap_or(0);
            let (code, dec) = currency_info
                .get(&curr_id)
                .cloned()
                .unwrap_or_else(|| ("RWF".to_string(), 2));
            let state = val_str(row, "state", "state").unwrap_or_else(|| "staged".to_string());
            import_meta.insert(imp_id, (code, dec, state));
        }
    }
    if !import_meta.is_empty() {
        let line_sql = format!(
            "SELECT * FROM bank_statement_import_line WHERE organization_id = {organization_id}"
        );
        let line_rows = ctx
            .client()
            .query_sql(&line_sql)
            .await
            .map_err(ApiError::internal)?;
        for row in &line_rows {
            let Some(line_id) = val_u64(row, "id", "id") else {
                continue;
            };
            let Some(imp_id) = val_u64(row, "import_id", "importId") else {
                continue;
            };
            let Some((currency_code, dec, state)) = import_meta.get(&imp_id).cloned() else {
                continue;
            };
            let amount = val_f64(row, "amount", "amount").unwrap_or(0.0);
            let amount_minor = f64_to_minor(amount.abs(), dec);
            let direction = if amount >= 0.0 { "inbound" } else { "outbound" };
            let mut refs = Vec::new();
            if let Some(r) = val_str(row, "reference", "reference") {
                if !r.trim().is_empty() {
                    refs.push(r);
                }
            }
            let validation_error = val_str(row, "validation_error", "validationError");
            records.push(ChannelPaymentRecord {
                channel: PaymentChannel::BankStatementImport,
                record_id: line_id,
                company_id,
                currency_code,
                direction: direction.to_string(),
                gross_minor: amount_minor,
                fee_minor: 0,
                net_minor: amount_minor,
                occurred_at_ms: val_timestamp_ms(row, "date", "date"),
                counterparty_key: None,
                idempotency_key: None,
                provider_references: refs,
                state,
                claims_cash: validation_error.is_none(),
                source_move_id: None,
                linked_transaction_id: None,
                failure_reason: validation_error,
            });
        }
    }

    Ok(records)
}

async fn get_reconciliation_queue(
    State(state): State<Arc<AppState>>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let records = load_company_reconciliation_records(&ctx, organization_id, company_id).await?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let snapshot = build_reconciliation_queue(&records, &[], now_ms, DEFAULT_PENDING_STALE_MS);
    Ok(Json(json!({
        "data": {
            "items": snapshot.items,
            "summary": snapshot.summary,
            "liveCollectionEnabled": is_momo_live_collection_enabled(),
        }
    })))
}

async fn check_reconciliation_evidence(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<CheckEvidenceRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;

    let gross_minor = parse_decimal_to_minor_units(&req.gross_amount, req.decimal_places)
        .map_err(ApiError::BadRequest)?;
    let fee_minor = parse_decimal_to_minor_units(&req.fee_amount, req.decimal_places)
        .map_err(ApiError::BadRequest)?;
    let net_minor = parse_decimal_to_minor_units(&req.net_amount, req.decimal_places)
        .map_err(ApiError::BadRequest)?;

    let evidence = ProviderSettlementEvidence {
        provider_reference: req.provider_reference.trim().to_string(),
        financial_transaction_id: req.financial_transaction_id.clone(),
        currency_code: req.currency_code.trim().to_ascii_uppercase(),
        gross_minor,
        fee_minor,
        net_minor,
        bearer_policy: req.bearer_policy,
        status: ProviderOutcomeStatus::from_raw(&req.provider_status),
    };

    let records = load_company_reconciliation_records(&ctx, organization_id, company_id).await?;
    let mut refs = vec![evidence.provider_reference.clone()];
    if let Some(ref fin) = evidence.financial_transaction_id {
        if !fin.trim().is_empty() {
            refs.push(fin.clone());
        }
    }
    let duplicate = check_unified_duplicate(
        &DuplicateCandidate {
            channel: PaymentChannel::ManualPayment,
            company_id,
            currency_code: evidence.currency_code.clone(),
            direction: "inbound".to_string(),
            amount_minor: evidence.gross_minor,
            occurred_at_ms: 0,
            counterparty_key: None,
            idempotency_key: None,
            provider_references: refs,
            originating_record: None,
        },
        &records,
    );

    let matched_record = duplicate.as_ref().and_then(|dup| {
        records
            .iter()
            .find(|r| r.channel == dup.existing_channel && r.record_id == dup.existing_record_id)
    });
    let reconciliation = matched_record.map(|row| {
        reconcile_provider_evidence(
            &row.currency_code,
            row.gross_minor,
            row.fee_minor,
            row.net_minor,
            &evidence,
        )
    });

    Ok(Json(json!({
        "data": {
            "evidence": evidence,
            "duplicateConflict": duplicate,
            "reconciliation": reconciliation,
        }
    })))
}

// ── PAY-05 Capabilities & PAY-04 Outbound Payouts ─────────────────────────────

fn shared_payout_service() -> &'static PayoutService {
    static PAYOUTS: OnceLock<PayoutService> = OnceLock::new();
    PAYOUTS.get_or_init(PayoutService::new)
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn map_payout_error(err: PayoutError) -> ApiError {
    match err {
        PayoutError::SelfApprovalForbidden | PayoutError::ApproverUnauthorized => {
            ApiError::Forbidden(err.to_string())
        }
        PayoutError::BeneficiaryNotFound(_) | PayoutError::PayoutNotFound(_) => {
            ApiError::NotFound(err.to_string())
        }
        PayoutError::BlindRetryForbidden | PayoutError::InvalidStateTransition(_) => {
            ApiError::Conflict(err.to_string())
        }
        PayoutError::BeneficiaryNotVerified(_, _)
        | PayoutError::BeneficiaryMismatch(_)
        | PayoutError::LimitPolicyMissing(_, _)
        | PayoutError::PerTransactionLimitExceeded { .. }
        | PayoutError::DailyLimitExceeded { .. }
        | PayoutError::RefundRecordingCannotDispatch
        | PayoutError::ProviderUnsupported(_)
        | PayoutError::ValidationFailed(_) => ApiError::BadRequest(err.to_string()),
        PayoutError::ProviderFailed(_) => ApiError::Unavailable(err.to_string()),
    }
}

async fn get_provider_capabilities(
    State(state): State<Arc<AppState>>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, _company_id) =
        scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_account", "read")?;
    Ok(Json(json!({
        "data": {
            "providers": all_provider_capabilities(),
            "workerReadiness": current_env_worker_readiness(),
        }
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertBeneficiaryHttpRequest {
    company_id: u64,
    beneficiary_id: String,
    display_name: String,
    provider: String,
    market: String,
    currency_code: String,
    destination: String,
    #[serde(default = "default_beneficiary_status")]
    review_status: BeneficiaryReviewStatus,
    #[serde(default)]
    review_note: Option<String>,
}

const fn default_beneficiary_status() -> BeneficiaryReviewStatus {
    BeneficiaryReviewStatus::PendingReview
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetPayoutLimitHttpRequest {
    company_id: u64,
    currency_code: String,
    per_transaction_limit_minor: i64,
    daily_limit_minor: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePayoutHttpRequest {
    company_id: u64,
    #[serde(default = "default_movement_external")]
    movement_kind: OutboundMovementKind,
    provider: String,
    market: String,
    currency_code: String,
    #[serde(default = "default_true")]
    sandbox: bool,
    amount_minor: i64,
    beneficiary_id: String,
    #[serde(default)]
    idempotency_key: Option<String>,
    #[serde(default)]
    memo: String,
}

const fn default_movement_external() -> OutboundMovementKind {
    OutboundMovementKind::ExternalPayout
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PayoutDecisionHttpRequest {
    company_id: u64,
    #[serde(default)]
    reason: String,
}

async fn list_payouts(
    State(state): State<Arc<AppState>>,
    Query(q): Query<CompanyQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) = scoped_company(&state, &session, organization_id, q.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let (payouts, beneficiaries, limits) = shared_payout_service()
        .list_company_state(organization_id, company_id)
        .await;
    let enriched: Vec<Value> = payouts
        .iter()
        .map(|p| {
            json!({
                "payout": p,
                "accountingLinkage": verify_accounting_linkage(p),
            })
        })
        .collect();
    Ok(Json(json!({
        "data": {
            "payouts": enriched,
            "beneficiaries": beneficiaries,
            "limits": limits,
        }
    })))
}

async fn upsert_payout_beneficiary(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<UpsertBeneficiaryHttpRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_account", "write")?;
    if req.review_status == BeneficiaryReviewStatus::Verified {
        require_credential_admin(&ctx)?;
    }
    let provider = MobileMoneyProvider::parse(&req.provider)
        .ok_or_else(|| ApiError::BadRequest(format!("unsupported provider '{}'", req.provider)))?;
    let actor = ctx.actor_identity().to_string();
    let record = shared_payout_service()
        .upsert_beneficiary(UpsertBeneficiaryInput {
            organization_id,
            company_id,
            beneficiary_id: req.beneficiary_id,
            display_name: req.display_name,
            provider,
            market: req.market,
            currency_code: req.currency_code,
            destination: req.destination,
            review_status: req.review_status,
            reviewed_by: Some(actor),
            review_note: req.review_note,
            now_ms: now_epoch_ms(),
        })
        .await
        .map_err(map_payout_error)?;
    Ok((StatusCode::CREATED, Json(json!({ "data": record }))))
}

async fn set_payout_limits(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<SetPayoutLimitHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_credential_admin(&ctx)?;
    let policy = shared_payout_service()
        .set_limit_policy(PayoutLimitPolicy {
            organization_id,
            company_id,
            currency_code: req.currency_code,
            per_transaction_limit_minor: req.per_transaction_limit_minor,
            daily_limit_minor: req.daily_limit_minor,
        })
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({ "data": policy })))
}

async fn create_payout(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<CreatePayoutHttpRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "create")?;
    let provider = MobileMoneyProvider::parse(&req.provider)
        .ok_or_else(|| ApiError::BadRequest(format!("unsupported provider '{}'", req.provider)))?;
    let requester_id = ctx.actor_identity().to_string();
    let payout = shared_payout_service()
        .request_payout(CreatePayoutRequest {
            organization_id,
            company_id,
            movement_kind: req.movement_kind,
            provider,
            market: req.market,
            currency_code: req.currency_code,
            sandbox: req.sandbox,
            amount_minor: req.amount_minor,
            beneficiary_id: req.beneficiary_id,
            requester_id,
            idempotency_key: req.idempotency_key,
            memo: req.memo,
            now_ms: now_epoch_ms(),
        })
        .await
        .map_err(map_payout_error)?;
    let linkage = verify_accounting_linkage(&payout);
    Ok((
        StatusCode::CREATED,
        Json(json!({ "data": { "payout": payout, "accountingLinkage": linkage } })),
    ))
}

async fn approve_payout(
    State(state): State<Arc<AppState>>,
    Path(payout_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<PayoutDecisionHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    let access = ctx.field_access();
    let has_approval = full_administrator(access)
        || permission_allowed(access, "payment_transaction", "post")
        || permission_allowed(access, "payment_transaction", "approve");
    let approver_id = ctx.actor_identity().to_string();
    let payout = shared_payout_service()
        .approve_payout(
            organization_id,
            company_id,
            payout_id,
            &approver_id,
            has_approval,
            now_epoch_ms(),
        )
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({
        "data": { "payout": payout, "accountingLinkage": verify_accounting_linkage(&payout) }
    })))
}

async fn deny_payout(
    State(state): State<Arc<AppState>>,
    Path(payout_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<PayoutDecisionHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "post")?;
    let actor = ctx.actor_identity().to_string();
    let payout = shared_payout_service()
        .deny_payout(
            organization_id,
            company_id,
            payout_id,
            &actor,
            &req.reason,
            now_epoch_ms(),
        )
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({
        "data": { "payout": payout, "accountingLinkage": verify_accounting_linkage(&payout) }
    })))
}

async fn revoke_payout(
    State(state): State<Arc<AppState>>,
    Path(payout_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<PayoutDecisionHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "create")?;
    let actor = ctx.actor_identity().to_string();
    let payout = shared_payout_service()
        .revoke_payout(
            organization_id,
            company_id,
            payout_id,
            &actor,
            &req.reason,
            now_epoch_ms(),
        )
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({
        "data": { "payout": payout, "accountingLinkage": verify_accounting_linkage(&payout) }
    })))
}

async fn execute_payout(
    State(state): State<Arc<AppState>>,
    Path(payout_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<PayoutDecisionHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "post")?;
    let dispatcher = SandboxPayoutDispatcher;
    let payout = shared_payout_service()
        .execute_payout(
            organization_id,
            company_id,
            payout_id,
            &dispatcher,
            now_epoch_ms(),
        )
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({
        "data": { "payout": payout, "accountingLinkage": verify_accounting_linkage(&payout) }
    })))
}

async fn inquire_payout_status(
    State(state): State<Arc<AppState>>,
    Path(payout_id): Path<u64>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(req): Json<PayoutDecisionHttpRequest>,
) -> Result<Json<Value>, ApiError> {
    let (ctx, company_id) =
        scoped_company(&state, &session, organization_id, req.company_id).await?;
    require_perm(&ctx, "payment_transaction", "read")?;
    let dispatcher = SandboxPayoutDispatcher;
    let payout = shared_payout_service()
        .inquire_payout_status(
            organization_id,
            company_id,
            payout_id,
            &dispatcher,
            now_epoch_ms(),
        )
        .await
        .map_err(map_payout_error)?;
    Ok(Json(json!({
        "data": { "payout": payout, "accountingLinkage": verify_accounting_linkage(&payout) }
    })))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/payments/mobile-money/capabilities",
            get(get_provider_capabilities),
        )
        .route("/payments/mobile-money/setup", post(setup_mobile_money))
        .route(
            "/payments/mobile-money/sandbox-provision",
            post(sandbox_provision),
        )
        .route("/payments/mobile-money/connections", get(list_connections))
        .route(
            "/payments/mobile-money/connections/:payment_account_id",
            put(update_connection),
        )
        .route(
            "/payments/mobile-money/connections/:payment_account_id/test",
            post(test_connection),
        )
        .route(
            "/payments/mobile-money/connections/:payment_account_id/rotate-webhook-token",
            post(rotate_webhook),
        )
        .route(
            "/payments/mobile-money/intents",
            get(list_intents).post(create_intent),
        )
        .route("/payments/mobile-money/intents/:id", get(get_intent))
        .route(
            "/payments/mobile-money/intents/:id/refresh",
            post(refresh_intent),
        )
        .route(
            "/payments/mobile-money/intents/:id/materialize",
            post(materialize_intent),
        )
        .route(
            "/payments/mobile-money/reconciliation-queue",
            get(get_reconciliation_queue),
        )
        .route(
            "/payments/mobile-money/reconciliation-queue/check-evidence",
            post(check_reconciliation_evidence),
        )
        .route(
            "/payments/mobile-money/payouts",
            get(list_payouts).post(create_payout),
        )
        .route(
            "/payments/mobile-money/payouts/beneficiaries",
            post(upsert_payout_beneficiary),
        )
        .route(
            "/payments/mobile-money/payouts/limits",
            post(set_payout_limits),
        )
        .route(
            "/payments/mobile-money/payouts/:id/approve",
            post(approve_payout),
        )
        .route("/payments/mobile-money/payouts/:id/deny", post(deny_payout))
        .route(
            "/payments/mobile-money/payouts/:id/revoke",
            post(revoke_payout),
        )
        .route(
            "/payments/mobile-money/payouts/:id/execute",
            post(execute_payout),
        )
        .route(
            "/payments/mobile-money/payouts/:id/status-inquiry",
            post(inquire_payout_status),
        )
        .route(
            "/webhooks/payments/mtn-momo/:connection_id/:webhook_token",
            put(receive_momo_webhook)
                .post(receive_momo_webhook)
                .layer(DefaultBodyLimit::max(MAX_WEBHOOK_BYTES)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_account() -> Value {
        json!({
            "id": 9,
            "provider_code": "mtn",
            "currency_id": 3,
            "account_journal_id": 5,
            "active": true,
            "archived_at": { "none": [] },
            "metadata": { "some": "{\"source\":\"mobile_money_setup\"}" },
        })
    }

    #[test]
    fn an_interrupted_setup_can_be_resumed() {
        assert_eq!(
            resumable_payment_account(&[setup_account()], false, "Mtn", 3, 5),
            Some(9)
        );
    }

    #[test]
    fn a_finished_or_unrelated_account_is_never_reused() {
        let account = setup_account();
        let resume = |rows: &[Value], connected, provider, currency, journal| {
            resumable_payment_account(rows, connected, provider, currency, journal)
        };
        assert_eq!(resume(&[], false, "Mtn", 3, 5), None);
        assert_eq!(resume(&[account.clone()], true, "Mtn", 3, 5), None);
        assert_eq!(resume(&[account.clone()], false, "Airtel", 3, 5), None);
        assert_eq!(resume(&[account.clone()], false, "Mtn", 4, 5), None);
        assert_eq!(resume(&[account.clone()], false, "Mtn", 3, 6), None);
        assert_eq!(
            resume(&[account.clone(), account.clone()], false, "Mtn", 3, 5),
            None
        );
        for (field, value) in [
            ("active", json!(false)),
            ("archived_at", json!({ "some": 1 })),
            ("metadata", json!({ "none": [] })),
        ] {
            let mut changed = account.clone();
            changed[field] = value;
            assert_eq!(resume(&[changed], false, "Mtn", 3, 5), None, "{field}");
        }
    }
}
