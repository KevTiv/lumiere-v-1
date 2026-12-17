//! `/v1/accounting/*` — parity with `frontend/web/app/api/accounting/*/route.ts`.

use std::{collections::BTreeSet, sync::Arc};

use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post, put},
    Json, Router,
};
use serde::{de::Error as _, Deserialize, Deserializer};
use serde_json::{json, Value};
use stdb_auth::{
    has_resource_field_read_permission, has_resource_read_permission, FieldAccessContext,
};
use tower_cookies::Cookies;

use crate::commands::{
    dispatch_historical_payment_allocations, dispatch_session_reducer,
    historical_payment_allocations_contract,
};
use crate::error::ApiError;
use crate::query_exec::{
    execute_authorized_resource_record, execute_resource_query, resolve_membership_company_id,
    row_u64,
};
use crate::routes::pagination::{list_meta, paginate_limit_offset};
use crate::sats::to_unit_enum;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::{require_org, resolve_session, OrgSession};

const MANUAL_INVOICE_ACTION: &str = "create_manual_account_invoice";
const MAX_HISTORICAL_PAYMENT_ALLOCATIONS: usize = 500;
const MAX_HISTORICAL_PAYMENT_IDEMPOTENCY_KEY_BYTES: usize = 256;
const MAX_HISTORICAL_PAYMENT_METADATA_BYTES: usize = 16_384;
// Version of this dedicated endpoint's admitted reducer signature. Unrelated
// generated-contract releases do not change this protocol version.
const HISTORICAL_PAYMENT_CONTRACT_VERSION: &str = "0.3.108";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoricalPaymentAllocationsBody {
    params: HistoricalPaymentAllocationsParams,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoricalPaymentAllocationsParams {
    #[serde(alias = "idempotencyKey")]
    idempotency_key: String,
    #[serde(alias = "companyId")]
    company_id: u64,
    #[serde(alias = "paymentTransactionId")]
    payment_transaction_id: u64,
    #[serde(alias = "currencyId")]
    currency_id: u64,
    allocations: Vec<HistoricalPaymentAllocationInput>,
    #[serde(default, deserialize_with = "deserialize_optional_sats_string")]
    metadata: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoricalPaymentAllocationInput {
    #[serde(alias = "documentMoveId")]
    document_move_id: u64,
    #[serde(alias = "allocatedAmount")]
    allocated_amount: f64,
    #[serde(alias = "expectedResidualAfter")]
    expected_residual_after: f64,
    #[serde(alias = "completesDocumentHistory")]
    completes_document_history: bool,
}

fn deserialize_optional_sats_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    match value {
        Value::Null => Ok(None),
        Value::String(value) => Ok(Some(value)),
        Value::Object(fields) if fields.len() == 1 => {
            if let Some(value) = fields.get("some").and_then(Value::as_str) {
                return Ok(Some(value.to_owned()));
            }
            if fields
                .get("none")
                .and_then(Value::as_array)
                .is_some_and(Vec::is_empty)
            {
                return Ok(None);
            }
            Err(D::Error::custom(
                "metadata must be a string, null, or a valid SATS option",
            ))
        }
        _ => Err(D::Error::custom(
            "metadata must be a string, null, or a valid SATS option",
        )),
    }
}

fn validate_historical_payment_allocations(
    params: &HistoricalPaymentAllocationsParams,
) -> Result<(), ApiError> {
    if params.company_id == 0 || params.payment_transaction_id == 0 || params.currency_id == 0 {
        return Err(ApiError::BadRequest(
            "companyId, paymentTransactionId, and currencyId must be positive integers".into(),
        ));
    }
    let key = params.idempotency_key.as_str();
    if key.is_empty()
        || key.trim() != key
        || key.len() > MAX_HISTORICAL_PAYMENT_IDEMPOTENCY_KEY_BYTES
        || key.chars().any(char::is_control)
    {
        return Err(ApiError::BadRequest(
            "idempotencyKey must be trimmed, non-empty, control-free, and at most 256 bytes".into(),
        ));
    }
    if params.allocations.is_empty()
        || params.allocations.len() > MAX_HISTORICAL_PAYMENT_ALLOCATIONS
    {
        return Err(ApiError::BadRequest(format!(
            "allocations must contain 1..={MAX_HISTORICAL_PAYMENT_ALLOCATIONS} entries"
        )));
    }
    if params
        .metadata
        .as_ref()
        .is_some_and(|metadata| metadata.len() > MAX_HISTORICAL_PAYMENT_METADATA_BYTES)
    {
        return Err(ApiError::BadRequest(format!(
            "metadata must be at most {MAX_HISTORICAL_PAYMENT_METADATA_BYTES} bytes"
        )));
    }

    let mut document_ids = std::collections::BTreeSet::new();
    for allocation in &params.allocations {
        if allocation.document_move_id == 0 {
            return Err(ApiError::BadRequest(
                "documentMoveId must be a positive integer".into(),
            ));
        }
        if !allocation.allocated_amount.is_finite() || allocation.allocated_amount <= 0.0 {
            return Err(ApiError::BadRequest(
                "allocatedAmount must be a finite positive number".into(),
            ));
        }
        if !allocation.expected_residual_after.is_finite()
            || allocation.expected_residual_after < 0.0
        {
            return Err(ApiError::BadRequest(
                "expectedResidualAfter must be a finite non-negative number".into(),
            ));
        }
        if !document_ids.insert(allocation.document_move_id) {
            return Err(ApiError::BadRequest(
                "each documentMoveId may appear only once per payment".into(),
            ));
        }
    }
    Ok(())
}

fn historical_payment_reducer_params(params: &HistoricalPaymentAllocationsParams) -> Value {
    let metadata = params
        .metadata
        .as_ref()
        .map_or_else(|| json!({ "none": [] }), |value| json!({ "some": value }));
    json!({
        "idempotency_key": params.idempotency_key,
        "company_id": params.company_id,
        "payment_transaction_id": params.payment_transaction_id,
        "currency_id": params.currency_id,
        "allocations": params.allocations.iter().map(|allocation| json!({
            "document_move_id": allocation.document_move_id,
            "allocated_amount": allocation.allocated_amount,
            "expected_residual_after": allocation.expected_residual_after,
            "completes_document_history": allocation.completes_document_history,
        })).collect::<Vec<_>>(),
        "metadata": metadata,
    })
}

async fn historical_payment_allocations_post(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(body): Json<HistoricalPaymentAllocationsBody>,
) -> Result<Json<Value>, ApiError> {
    validate_historical_payment_allocations(&body.params)?;
    let payment_transaction_id = body.params.payment_transaction_id;
    let params = historical_payment_reducer_params(&body.params);
    dispatch_historical_payment_allocations(&state, &session, json!([organization_id, params]))
        .await?;
    Ok(Json(json!({
        "data": {
            "message": "Historical payment allocations applied successfully",
            "paymentTransactionId": payment_transaction_id,
        }
    })))
}

fn historical_payment_allocations_capability() -> Value {
    json!({
        "data": {
            "reducerName": "apply_historical_payment_allocations",
            "operationId": "erp.apply_historical_payment_allocations",
            "contractVersion": HISTORICAL_PAYMENT_CONTRACT_VERSION,
            "signatureReady": historical_payment_allocations_contract().is_ok(),
        }
    })
}

async fn historical_payment_allocations_capability_get(
    _: OrgSession,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(historical_payment_allocations_capability()))
}

fn validate_manual_invoice_idempotency_key(value: &str) -> Result<(), ApiError> {
    if value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Ok(())
    } else {
        Err(ApiError::BadRequest(
            "manual invoice idempotency key must be 32 lowercase hexadecimal characters".into(),
        ))
    }
}

fn receipt_result_id(rows: &[Value]) -> Result<Option<u64>, ApiError> {
    operation_result_id(rows, "account_move")
}

fn operation_result_id(rows: &[Value], expected: &str) -> Result<Option<u64>, ApiError> {
    if rows.len() > 1 {
        return Err(ApiError::Internal(
            "multiple accounting receipts matched one exact request key".into(),
        ));
    }
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let table = row
        .get("result_table")
        .or_else(|| row.get("resultTable"))
        .and_then(Value::as_str);
    if table != Some(expected) {
        return Err(ApiError::Internal(
            "accounting receipt has an unexpected result resource".into(),
        ));
    }
    let value = row
        .get("result_id")
        .or_else(|| row.get("resultId"))
        .ok_or_else(|| ApiError::Internal("accounting receipt has no result id".into()))?;
    let id = value
        .as_u64()
        .or_else(|| value.as_str().and_then(|raw| raw.parse().ok()))
        .filter(|id| *id > 0)
        .ok_or_else(|| ApiError::Internal("accounting receipt result id is invalid".into()))?;
    Ok(Some(id))
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct SalesSequence {
    sequence: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SalesOrderQuery {
    refund_sequence: Option<u32>,
}

impl SalesOrderQuery {
    fn result(self, kind: &str) -> Result<SalesResult, ApiError> {
        match (kind, self.refund_sequence) {
            ("refunds", n) => Ok(SalesResult::Refund(n.unwrap_or(1))),
            ("collections", None) => Ok(SalesResult::Collection),
            ("returns", None) => Ok(SalesResult::Return),
            ("exchanges", None) => Ok(SalesResult::Exchange),
            ("collections" | "returns" | "exchanges", Some(_)) => Err(ApiError::BadRequest(
                "refundSequence only applies to refunds".into(),
            )),
            _ => Err(ApiError::NotFound("Unknown Sales result".into())),
        }
    }
}

// Only an omitted amount denotes a legacy full settlement. A malformed
// explicit amount (including null) must never be shown as full payment.
fn present_amount<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    f64::deserialize(d).map(Some)
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SalesShare {
    order_id: String,
    sequence: u32,
    balances: Vec<(String, f64)>,
    #[serde(
        default,
        deserialize_with = "present_amount",
        skip_serializing_if = "Option::is_none"
    )]
    amount: Option<f64>,
}

fn first_refund() -> u32 {
    1
}

// Decode only the fields needed to identify the reviewed allocation. The
// private fingerprint also contains unrelated payment and journal details.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum SalesAllocation {
    Combined {
        orders: Vec<SalesShare>,
    },
    Refund {
        sequence: u32,
        #[serde(default = "first_refund")]
        refund_sequence: u32,
        credit_id: String,
        amount: f64,
        #[serde(default, deserialize_with = "present_amount")]
        balance: Option<f64>,
    },
    Collection,
    Bank,
}

impl SalesAllocation {
    fn attach_to(self, payment: &mut Value) {
        match self {
            Self::Combined { orders } => payment["orders"] = json!(orders),
            Self::Refund {
                refund_sequence,
                credit_id,
                amount,
                balance,
                ..
            } => {
                payment["creditId"] = json!(credit_id);
                payment["refundSequence"] = json!(refund_sequence);
                payment["balance"] = json!(balance.unwrap_or(amount));
            }
            Self::Collection | Self::Bank => {}
        }
    }
}

fn sales_record_id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == value)
        .ok_or_else(|| ApiError::Internal("Invalid Sales allocation link".into()))
}

fn sales_allocation(
    row: &Value,
    kind: SalesResult,
    parent: u64,
    sequence: u32,
) -> Result<SalesAllocation, ApiError> {
    let invalid = || ApiError::Internal("Invalid Sales allocation".into());
    let raw = row
        .get("payloadFingerprint")
        .or_else(|| row.get("payload_fingerprint"))
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let allocation = serde_json::from_str(raw).map_err(|_| invalid())?;
    match (kind, &allocation) {
        (SalesResult::Collection, SalesAllocation::Collection | SalesAllocation::Bank) => {}
        (SalesResult::Collection, SalesAllocation::Combined { orders }) => {
            let mut seen = BTreeSet::new();
            let mut invoices = BTreeSet::new();
            if !(2..=12).contains(&orders.len())
                || !orders
                    .iter()
                    .any(|o| o.order_id == parent.to_string() && o.sequence == sequence)
                || orders.iter().any(|o| {
                    !seen.insert(&o.order_id)
                        || !(1..=64).contains(&o.sequence)
                        || o.amount.is_some_and(|a| a <= 0.0)
                        || o.balances.is_empty()
                        || o.balances
                            .iter()
                            .any(|(id, amount)| *amount <= 0.0 || !invoices.insert(id))
                })
            {
                return Err(invalid());
            }
        }
        (
            SalesResult::Refund(n),
            SalesAllocation::Refund {
                sequence: s,
                refund_sequence,
                amount,
                balance,
                ..
            },
        ) if *s == sequence
            && *refund_sequence == n
            && *amount > 0.0
            && *amount <= balance.unwrap_or(*amount) => {}
        _ => return Err(invalid()),
    }
    Ok(allocation)
}

fn require_allocation_access(access: &FieldAccessContext) -> Result<(), ApiError> {
    if !["amount", "reconciled_invoice_ids"]
        .iter()
        .all(|field| has_resource_field_read_permission(Some(access), "account-payments", field))
        || !has_resource_field_read_permission(Some(access), "sale-orders", "id")
        || !["amount_residual", "sale_order_id", "id"]
            .iter()
            .all(|field| has_resource_field_read_permission(Some(access), "account-moves", field))
    {
        return Err(ApiError::Forbidden(
            "Sales payment and balance access required".into(),
        ));
    }
    Ok(())
}

async fn verify_sales_document(
    context: &TrustedOperationContext,
    company: u64,
    order_id: u64,
    document: &str,
) -> Result<(), ApiError> {
    let record = execute_authorized_resource_record(
        context.client(),
        "account-moves",
        context.organization_id(),
        company,
        sales_record_id(document)?,
        Some(context.field_access()),
    )
    .await?;
    if !record
        .is_some_and(|row| row_u64(&row, "saleOrderId", "sale_order_id") == Ok(Some(order_id)))
    {
        return Err(ApiError::NotFound(
            "Sales invoice or credit unavailable".into(),
        ));
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum SalesResult {
    Refund(u32),
    Collection,
    Return,
    Exchange,
    Invoice,
    Payment,
}

impl SalesResult {
    fn key(self, parent_id: u64, sequence: u32) -> Result<String, ApiError> {
        if parent_id == 0
            || sequence == 0
            || (!matches!(self, Self::Invoice) && sequence > 64)
            || matches!(self, Self::Refund(n) if !(1..=64).contains(&n))
        {
            return Err(ApiError::BadRequest(
                "Invalid Sales receipt sequence".into(),
            ));
        }
        Ok(match self {
            Self::Refund(n) if n > 1 => format!("sales-order:{parent_id}:{sequence}:{n}"),
            Self::Invoice | Self::Collection | Self::Return | Self::Exchange | Self::Refund(_) => {
                format!("sales-order:{parent_id}:{sequence}")
            }
            Self::Payment if sequence == 1 => format!("sales-invoice:{parent_id}"),
            Self::Payment => format!("sales-invoice:{parent_id}:{sequence}"),
        })
    }
}

async fn sales_payment_result_get(
    State(state): State<Arc<AppState>>,
    Path((company_id, invoice_id)): Path<(u64, u64)>,
    Query(query): Query<SalesSequence>,
    session: OrgSession,
) -> Result<Json<Value>, ApiError> {
    sales_result(
        &state,
        session,
        company_id,
        invoice_id,
        query.sequence.unwrap_or(1),
        SalesResult::Payment,
    )
    .await
}

async fn sales_invoice_result_get(
    State(state): State<Arc<AppState>>,
    Path((company_id, order_id, sequence)): Path<(u64, u64, u32)>,
    session: OrgSession,
) -> Result<Json<Value>, ApiError> {
    sales_result(
        &state,
        session,
        company_id,
        order_id,
        sequence,
        SalesResult::Invoice,
    )
    .await
}

async fn reviewed_sale_post(
    State(state): State<Arc<AppState>>,
    Path((company_id, order_id)): Path<(u64, u64)>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if company_id == 0 || order_id == 0 || !input.is_object() {
        return Err(ApiError::BadRequest("Invalid Sales request".into()));
    }
    dispatch_session_reducer(
        &state,
        &session,
        "execute_reviewed_sale_step",
        json!([organization_id, company_id, order_id, input.to_string()]),
    )
    .await?;
    Ok(Json(json!({"ok":true})))
}

async fn sales_order_result_get(
    State(state): State<Arc<AppState>>,
    Path((company_id, order_id, kind, sequence)): Path<(u64, u64, String, u32)>,
    Query(query): Query<SalesOrderQuery>,
    session: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let kind = query.result(&kind)?;
    sales_result(&state, session, company_id, order_id, sequence, kind).await
}

/// The receipt binds an ordinal within its parent. Reveal only the exact
/// result, with fresh membership, placement and field checks on both records.
async fn sales_result(
    state: &AppState,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    company_id: u64,
    parent_id: u64,
    sequence: u32,
    kind: SalesResult,
) -> Result<Json<Value>, ApiError> {
    let (parent, child, action, table) = match kind {
        SalesResult::Collection => (
            "sale-orders",
            "account-payments",
            "sales_collection",
            "account_payment",
        ),
        SalesResult::Refund(_) => (
            "sale-orders",
            "account-payments",
            "sales_refund",
            "account_payment",
        ),
        SalesResult::Return => (
            "sale-orders",
            "return-orders",
            "sales_return",
            "return_order",
        ),
        SalesResult::Exchange => ("sale-orders", "sale-orders", "sales_exchange", "sale_order"),
        SalesResult::Invoice => (
            "sale-orders",
            "account-moves",
            "create_invoice_from_sale_order",
            "account_move",
        ),
        SalesResult::Payment => (
            "account-moves",
            "account-payments",
            "create_payment",
            "account_payment",
        ),
    };
    let key = kind.key(parent_id, sequence)?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    let access = Some(context.field_access());
    if !has_resource_read_permission(access, parent)
        || (!matches!(
            kind,
            SalesResult::Collection | SalesResult::Return | SalesResult::Refund(_)
        ) && !has_resource_read_permission(access, child))
    {
        return Err(ApiError::Forbidden(
            "Read access to both Sales records required".into(),
        ));
    }
    let company = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(company_id),
        "Sales company scope mismatch",
    )
    .await?;
    if execute_authorized_resource_record(
        context.client(),
        parent,
        organization_id,
        company,
        parent_id,
        access,
    )
    .await?
    .is_none()
    {
        return Err(ApiError::NotFound("Sales source unavailable".into()));
    }
    // Same primary key as accounting::idempotency::receipt_id. All
    // interpolated values are native integers or server-owned literals.
    let id = format!("{organization_id}:{company}:{action}:{}:{key}", key.len());
    let rows = state.stdb.query_sql(&format!(
        "SELECT result_table, result_id, payload_fingerprint FROM accounting_operation_receipt WHERE id = '{id}' AND organization_id = {organization_id} AND company_id = {company} AND action_kind = '{action}' AND idempotency_key = '{key}'"
    )).await.map_err(ApiError::internal)?;
    let mut result = if let Some(id) = operation_result_id(&rows, table)? {
        if !has_resource_read_permission(access, child) {
            return Err(ApiError::Forbidden(
                "Read access to the linked Sales record is required".into(),
            ));
        }
        Some(
            execute_authorized_resource_record(
                context.client(),
                child,
                organization_id,
                company,
                id,
                access,
            )
            .await?
            .ok_or_else(|| ApiError::NotFound("Sales result unavailable".into()))?,
        )
    } else {
        None
    };
    if let (SalesResult::Exchange, Some(order)) = (kind, &result) {
        if row_u64(order, "originSoId", "origin_so_id") != Ok(Some(parent_id)) {
            return Err(ApiError::NotFound("Replacement order unavailable".into()));
        }
    }
    if let Some(payment) = result
        .as_mut()
        .filter(|_| matches!(kind, SalesResult::Collection | SalesResult::Refund(_)))
    {
        // A receipt may name several documents. Check even the invoices
        // untouched by a partial payment before revealing reviewed balances.
        let allocation = sales_allocation(&rows[0], kind, parent_id, sequence)?;
        match &allocation {
            SalesAllocation::Combined { orders } => {
                require_allocation_access(context.field_access())?;
                for share in orders {
                    let order_id = sales_record_id(&share.order_id)?;
                    if order_id != parent_id
                        && execute_authorized_resource_record(
                            context.client(),
                            parent,
                            organization_id,
                            company,
                            order_id,
                            access,
                        )
                        .await?
                        .is_none()
                    {
                        return Err(ApiError::NotFound("Combined order unavailable".into()));
                    }
                    for (invoice, _) in &share.balances {
                        verify_sales_document(&context, company, order_id, invoice).await?;
                    }
                }
            }
            SalesAllocation::Refund { credit_id, .. } => {
                require_allocation_access(context.field_access())?;
                verify_sales_document(&context, company, parent_id, credit_id).await?;
            }
            SalesAllocation::Collection | SalesAllocation::Bank => {}
        }
        allocation.attach_to(payment);
    }
    if let (SalesResult::Collection, Some(payment)) = (kind, &mut result) {
        // A bank line inherits its company from the statement. Never expose
        // the private receipt or allow a caller to choose an unrelated line.
        let bank_key = format!(
            "{organization_id}:{company}:sales_bank_line:{}:{key}",
            key.len()
        );
        let bank=state.stdb.query_sql(&format!(
            "SELECT result_table, result_id FROM accounting_operation_receipt WHERE id = '{bank_key}' AND organization_id = {organization_id} AND company_id = {company} AND action_kind = 'sales_bank_line'"
        )).await.map_err(ApiError::internal)?;
        if let Some(line_id) = operation_result_id(&bank, "account_bank_statement_line")? {
            let fields = [
                "id",
                "organization_id",
                "statement_id",
                "amount",
                "payment_ids",
                "is_reconciled",
                "amount_residual",
            ];
            if !has_resource_read_permission(access, "bank-statement-lines")
                || !has_resource_read_permission(access, "bank-statements")
                || !fields.iter().all(|field| {
                    has_resource_field_read_permission(access, "bank-statement-lines", field)
                })
            {
                return Err(ApiError::Forbidden("Bank statement access required".into()));
            }
            let rows=context.client().query_sql(&format!("SELECT {} FROM account_bank_statement_line WHERE organization_id = {organization_id} AND id = {line_id}",fields.join(", "))).await.map_err(ApiError::internal)?;
            let [line] = rows.as_slice() else {
                return Err(ApiError::NotFound("Missing bank line".into()));
            };
            let statement_id = line
                .get("statementId")
                .or_else(|| line.get("statement_id"))
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                .filter(|id| *id > 0)
                .ok_or_else(|| ApiError::NotFound("Missing bank statement".into()))?;
            if execute_authorized_resource_record(
                context.client(),
                "bank-statements",
                organization_id,
                company,
                statement_id,
                access,
            )
            .await?
            .is_none()
            {
                return Err(ApiError::NotFound("Inaccessible bank statement".into()));
            }
            payment["bankLine"] = line.clone();
        }
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok(Json(json!({"data":result})))
}

async fn manual_invoice_result_get(
    State(state): State<Arc<AppState>>,
    Path((company_id, idempotency_key)): Path<(u64, String)>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    validate_manual_invoice_idempotency_key(&idempotency_key)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    if !has_resource_read_permission(Some(context.field_access()), "account-moves") {
        return Err(ApiError::Forbidden(
            "Read permission denied for resource 'account-moves'".into(),
        ));
    }
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(company_id),
        "manual invoice result company scope mismatch",
    )
    .await?;
    let rows = state
        .stdb
        .query_sql(&format!(
            "SELECT result_table, result_id FROM accounting_operation_receipt WHERE organization_id = {organization_id} AND company_id = {company_id} AND action_kind = '{MANUAL_INVOICE_ACTION}' AND idempotency_key = '{idempotency_key}'"
        ))
        .await
        .map_err(ApiError::internal)?;
    let Some(move_id) = receipt_result_id(&rows)? else {
        return Ok(Json(json!({ "data": null })));
    };
    let move_row = execute_authorized_resource_record(
        context.client(),
        "account-moves",
        organization_id,
        company_id,
        move_id,
        Some(context.field_access()),
    )
    .await?;
    if move_row.is_none() {
        return Ok(Json(json!({ "data": null })));
    }
    Ok(Json(json!({
        "data": {
            "resource": "account-moves",
            "id": move_id.to_string(),
            "href": format!("/accounting/invoices/{move_id}"),
        }
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountsListQuery {
    code: Option<String>,
    search: Option<String>,
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    offset: Option<u64>,
}

async fn accounts_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<AccountsListQuery>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let (limit, offset) = paginate_limit_offset(q.limit, q.offset);

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let mut rows = execute_resource_query(
        &client,
        "account-accounts",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;

    rows.sort_by(|a, b| {
        let ca = a
            .get("code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let cb = b
            .get("code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        ca.cmp(&cb)
    });

    if let Some(ref prefix) = q.code {
        rows.retain(|r| {
            r.get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .starts_with(prefix)
        });
    }
    if let Some(ref term) = q.search {
        let t = term.to_lowercase();
        rows.retain(|r| {
            let code = r
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let name = r
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            code.contains(&t) || name.contains(&t)
        });
    }

    let total = rows.len();
    let page_rows: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Ok(Json(
        json!({ "data": page_rows, "meta": list_meta(total, offset, limit) }),
    ))
}

async fn accounts_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;

    body.get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::BadRequest("Name is required".into()))?;

    dispatch_session_reducer(
        &state,
        &session,
        "create_account_account",
        json!([org_id, body]),
    )
    .await?;
    Ok((
        axum::http::StatusCode::CREATED,
        Json(json!({ "data": { "message": "Account created successfully" } })),
    ))
}

#[derive(Debug, Deserialize)]
struct PaymentListQuery {
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    offset: Option<u64>,
}

fn payment_account_create_params(body: &Value) -> Result<Value, ApiError> {
    let company_id = body
        .get("company_id")
        .ok_or_else(|| ApiError::BadRequest("missing company_id".into()))?
        .clone();
    let provider_code = body
        .get("provider_code")
        .ok_or_else(|| ApiError::BadRequest("missing provider_code".into()))?;
    let name = body
        .get("name")
        .ok_or_else(|| ApiError::BadRequest("missing name".into()))?
        .clone();
    let reference_raw = body.get("reference_raw").cloned().unwrap_or(Value::Null);
    let currency_id = body
        .get("currency_id")
        .ok_or_else(|| ApiError::BadRequest("missing currency_id".into()))?
        .clone();
    let account_journal_id = body
        .get("account_journal_id")
        .ok_or_else(|| ApiError::BadRequest("missing account_journal_id".into()))?
        .clone();
    Ok(json!({
        "company_id": company_id,
        "provider_code": to_unit_enum(provider_code)?,
        "name": name,
        "provider_label": body.get("provider_label").cloned().unwrap_or(Value::Null),
        "reference_raw": reference_raw,
        "currency_id": currency_id,
        "account_journal_id": account_journal_id,
        "fee_account_id": body.get("fee_account_id").cloned().unwrap_or(Value::Null),
        "clearing_account_id": body.get("clearing_account_id").cloned().unwrap_or(Value::Null),
        "is_primary": body.get("is_primary").cloned().unwrap_or(json!(false)),
        "metadata": body.get("metadata").cloned().unwrap_or(Value::Null),
    }))
}

async fn payment_accounts_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<PaymentListQuery>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let (limit, offset) = paginate_limit_offset(q.limit, q.offset);

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let rows = execute_resource_query(
        &client,
        "payment-accounts",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;

    let total = rows.len();
    let data: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Ok(Json(
        json!({ "data": data, "meta": list_meta(total, offset, limit) }),
    ))
}

async fn payment_accounts_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let params = payment_account_create_params(&body)?;
    dispatch_session_reducer(
        &state,
        &session,
        "create_payment_account",
        json!([org_id, params]),
    )
    .await?;
    Ok((
        axum::http::StatusCode::CREATED,
        Json(json!({ "data": { "message": "Payment account created successfully" } })),
    ))
}

async fn payment_account_put(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "update_payment_account",
        json!([org_id, id, body]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment account updated successfully" } }),
    ))
}

async fn payment_account_archive(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "archive_payment_account",
        json!([org_id, id]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment account archived successfully" } }),
    ))
}

fn payment_transaction_create_params(body: &Value) -> Result<Value, ApiError> {
    let company_id = body
        .get("company_id")
        .ok_or_else(|| ApiError::BadRequest("missing company_id".into()))?
        .clone();
    let payment_account_id = body
        .get("payment_account_id")
        .ok_or_else(|| ApiError::BadRequest("missing payment_account_id".into()))?
        .clone();
    let direction = body
        .get("direction")
        .ok_or_else(|| ApiError::BadRequest("missing direction".into()))?;
    let partner_type = body
        .get("partner_type")
        .ok_or_else(|| ApiError::BadRequest("missing partner_type".into()))?;
    let partner_id = body
        .get("partner_id")
        .ok_or_else(|| ApiError::BadRequest("missing partner_id".into()))?
        .clone();
    Ok(json!({
        "company_id": company_id,
        "payment_account_id": payment_account_id,
        "direction": to_unit_enum(direction)?,
        "partner_type": to_unit_enum(partner_type)?,
        "partner_id": partner_id,
        "external_reference": body.get("external_reference").cloned().unwrap_or(Value::Null),
        "gross_external_amount": body.get("gross_external_amount").cloned().unwrap_or(json!(0.0)),
        "settlement_amount": body.get("settlement_amount").cloned().unwrap_or(json!(0.0)),
        "net_account_amount": body.get("net_account_amount").cloned().unwrap_or(json!(0.0)),
        "currency_id": body.get("currency_id").cloned().unwrap_or(json!(0)),
        "occurred_at": body.get("occurred_at").cloned().unwrap_or(Value::Null),
        "source_entity": body.get("source_entity").cloned().unwrap_or(Value::Null),
        "source_entity_id": body.get("source_entity_id").cloned().unwrap_or(Value::Null),
        "evidence_document_ids": body.get("evidence_document_ids").cloned().unwrap_or(json!([])),
        "metadata": body.get("metadata").cloned().unwrap_or(Value::Null),
    }))
}

async fn payment_transactions_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<PaymentListQuery>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let (limit, offset) = paginate_limit_offset(q.limit, q.offset);

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let rows = execute_resource_query(
        &client,
        "payment-transactions",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;

    let total = rows.len();
    let data: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Ok(Json(
        json!({ "data": data, "meta": list_meta(total, offset, limit) }),
    ))
}

async fn payment_transactions_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let params = payment_transaction_create_params(&body)?;
    dispatch_session_reducer(
        &state,
        &session,
        "create_payment_transaction",
        json!([org_id, params]),
    )
    .await?;
    Ok((
        axum::http::StatusCode::CREATED,
        Json(json!({ "data": { "message": "Payment transaction created successfully" } })),
    ))
}

async fn payment_transaction_put(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "update_payment_transaction",
        json!([org_id, id, body]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment transaction updated successfully" } }),
    ))
}

async fn payment_transaction_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "post_payment_transaction",
        json!([org_id, id]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment transaction posted successfully" } }),
    ))
}

async fn payment_transaction_void(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "void_payment_transaction",
        json!([org_id, id]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment transaction voided successfully" } }),
    ))
}

fn payment_fee_create_params(body: &Value) -> Result<Value, ApiError> {
    let bearer = body
        .get("bearer")
        .ok_or_else(|| ApiError::BadRequest("missing bearer".into()))?;
    Ok(json!({
        "company_id": body.get("company_id").cloned().unwrap_or(json!(0)),
        "payment_transaction_id": body.get("payment_transaction_id").cloned().unwrap_or(json!(0)),
        "bearer": to_unit_enum(bearer)?,
        "amount": body.get("amount").cloned().unwrap_or(json!(0.0)),
        "currency_id": body.get("currency_id").cloned().unwrap_or(json!(0)),
        "fee_account_id": body.get("fee_account_id").cloned().unwrap_or(Value::Null),
        "tax_account_id": body.get("tax_account_id").cloned().unwrap_or(Value::Null),
        "tax_amount": body.get("tax_amount").cloned().unwrap_or(json!(0.0)),
        "provider_reference": body.get("provider_reference").cloned().unwrap_or(Value::Null),
        "metadata": body.get("metadata").cloned().unwrap_or(Value::Null),
    }))
}

async fn payment_transaction_fee_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(_id): Path<u64>,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let params = payment_fee_create_params(&body)?;
    dispatch_session_reducer(
        &state,
        &session,
        "create_payment_fee",
        json!([org_id, params]),
    )
    .await?;
    Ok((
        axum::http::StatusCode::CREATED,
        Json(json!({ "data": { "message": "Payment fee added successfully" } })),
    ))
}

async fn payment_transaction_allocate_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(_id): Path<u64>,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "allocate_payment_transaction",
        json!([org_id, body]),
    )
    .await?;
    Ok((
        axum::http::StatusCode::CREATED,
        Json(json!({ "data": { "message": "Payment allocated successfully" } })),
    ))
}

async fn payment_transaction_reverse_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(id): Path<u64>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    dispatch_session_reducer(
        &state,
        &session,
        "reverse_payment_transaction",
        json!([org_id, id, body]),
    )
    .await?;
    Ok(Json(
        json!({ "data": { "message": "Payment transaction reversed successfully" } }),
    ))
}

async fn payment_reconciliations_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<PaymentListQuery>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let (limit, offset) = paginate_limit_offset(q.limit, q.offset);

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let rows = execute_resource_query(
        &client,
        "payment-reconciliations",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;

    let total = rows.len();
    let data: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Ok(Json(
        json!({ "data": data, "meta": list_meta(total, offset, limit) }),
    ))
}

async fn payment_reversals_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<PaymentListQuery>,
) -> Result<Json<Value>, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;
    let (limit, offset) = paginate_limit_offset(q.limit, q.offset);

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let rows = execute_resource_query(
        &client,
        "payment-reversals",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;

    let total = rows.len();
    let data: Vec<Value> = rows.into_iter().skip(offset).take(limit).collect();
    Ok(Json(
        json!({ "data": data, "meta": list_meta(total, offset, limit) }),
    ))
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/accounting/accounts",
            get(accounts_get).post(accounts_post),
        )
        .route(
            "/accounting/payment-accounts",
            get(payment_accounts_get).post(payment_accounts_post),
        )
        .route("/accounting/payment-accounts/:id", put(payment_account_put))
        .route(
            "/accounting/payment-accounts/:id/archive",
            post(payment_account_archive),
        )
        .route(
            "/accounting/payment-transactions",
            get(payment_transactions_get).post(payment_transactions_post),
        )
        .route(
            "/accounting/payment-transactions/:id",
            put(payment_transaction_put),
        )
        .route(
            "/accounting/payment-transactions/:id/post",
            post(payment_transaction_post),
        )
        .route(
            "/accounting/payment-transactions/:id/void",
            post(payment_transaction_void),
        )
        .route(
            "/accounting/payment-transactions/:id/fees",
            post(payment_transaction_fee_post),
        )
        .route(
            "/accounting/payment-transactions/:id/allocate",
            post(payment_transaction_allocate_post),
        )
        .route(
            "/accounting/payment-transactions/:id/reverse",
            post(payment_transaction_reverse_post),
        )
        .route(
            "/accounting/payment-reconciliations",
            get(payment_reconciliations_get),
        )
        .route("/accounting/payment-reversals", get(payment_reversals_get))
        .route(
            "/accounting/historical-payment-allocations",
            post(historical_payment_allocations_post),
        )
        .route(
            "/accounting/historical-payment-allocations/capability",
            get(historical_payment_allocations_capability_get),
        )
        .route(
            "/accounting/reviewed-sales/:company_id/:order_id",
            post(reviewed_sale_post),
        )
        .route(
            "/accounting/reviewed-sales/:company_id/:order_id/:kind/:sequence",
            get(sales_order_result_get),
        )
        .route(
            "/accounting/sales-invoice-results/:company_id/:order_id/:sequence",
            get(sales_invoice_result_get),
        )
        .route(
            "/accounting/sales-payment-results/:company_id/:invoice_id",
            get(sales_payment_result_get),
        )
        .route(
            "/accounting/manual-invoice-results/:company_id/:idempotency_key",
            get(manual_invoice_result_get),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sales_refund_query_keys_both_return_and_payment_ordinals() {
        let query = |path: &str| Query::<SalesOrderQuery>::try_from_uri(&path.parse().unwrap());
        for path in ["/", "/?refundSequence=1"] {
            let first = query(path).unwrap().0.result("refunds").unwrap();
            assert_eq!(first.key(8, 2).unwrap(), "sales-order:8:2");
        }
        let next = query("/?refundSequence=3")
            .unwrap()
            .0
            .result("refunds")
            .unwrap();
        assert_eq!(next.key(8, 2).unwrap(), "sales-order:8:2:3");
        assert_eq!(next.key(8, 1).unwrap(), "sales-order:8:1:3");
        for invalid in [0, 65] {
            assert!(next.key(8, invalid).is_err());
            assert!(SalesResult::Refund(invalid).key(8, 1).is_err());
        }
        for kind in ["returns", "collections", "exchanges"] {
            let result = query("/").unwrap().0.result(kind).unwrap();
            assert_eq!(result.key(8, 2).unwrap(), "sales-order:8:2");
            assert!(result.key(8, 65).is_err());
            assert!(query("/?refundSequence=2").unwrap().0.result(kind).is_err());
        }
        for path in [
            "/?sequence=2",
            "/?refundSequence=-1",
            "/?refundSequence=1&refundSequence=2",
        ] {
            assert!(query(path).is_err());
        }
    }

    #[test]
    fn sales_combined_receipts_keep_full_balances_and_exact_partial_shares() {
        let mut orders = json!([
            {"orderId":"8","sequence":1,"balances":[["9",50]]},
            {"orderId":"11","sequence":2,"balances":[["12",10],["14",20]],"amount":5}
        ]);
        let row = |orders: &Value| {
            json!({"payloadFingerprint": json!({
            "kind":"combined", "orders":orders, "amount":55,"reference":"private"
        }).to_string()})
        };
        let read = |orders: &Value, parent, sequence| {
            sales_allocation(&row(orders), SalesResult::Collection, parent, sequence)
        };
        let mut payment = json!({"reconciledInvoiceIds":["9","12"]});
        read(&orders, 11, 2).unwrap().attach_to(&mut payment);
        assert_eq!(
            payment,
            json!({
                "orders":[
                    {"orderId":"8","sequence":1,"balances":[["9",50.0]]},
                    {"orderId":"11","sequence":2,"balances":[["12",10.0],["14",20.0]],"amount":5.0}
                ],
                "reconciledInvoiceIds":["9","12"]
            })
        );
        assert!(read(&orders, 8, 1).is_ok());
        assert!(read(&orders, 8, 2).is_err());
        assert!(read(&orders, 12, 2).is_err());
        for invalid in [json!(null), json!(-1), json!(0)] {
            orders[1]["amount"] = invalid;
            assert!(read(&orders, 8, 1).is_err());
        }
        orders[1].as_object_mut().unwrap().remove("amount");
        assert!(read(&orders, 8, 1).is_ok());
        orders[1]["balances"][0][0] = json!("9");
        assert!(read(&orders, 8, 1).is_err());
    }

    #[test]
    fn sales_refunds_project_only_the_reviewed_credit_and_balance() {
        let read = |request: &Value, sequence, n| {
            sales_allocation(
                &json!({"payload_fingerprint":request.to_string()}),
                SalesResult::Refund(n),
                8,
                sequence,
            )
        };
        let mut request = json!({"kind":"refund", "sequence":2, "creditId":"9", "amount":5, "journalId":"private"});
        let mut legacy = json!({});
        read(&request, 2, 1).unwrap().attach_to(&mut legacy);
        assert_eq!(
            legacy,
            json!({"creditId":"9","refundSequence":1,"balance":5.0})
        );
        request["balance"] = json!(20);
        request["refundSequence"] = json!(3);
        let mut partial = json!({"amount":5});
        read(&request, 2, 3).unwrap().attach_to(&mut partial);
        assert_eq!(
            partial,
            json!({"creditId":"9","refundSequence":3,"balance":20.0,"amount":5})
        );
        assert!(read(&request, 1, 3).is_err());
        assert!(read(&request, 2, 1).is_err());
        for invalid in [json!(null), json!(4)] {
            request["balance"] = invalid;
            assert!(read(&request, 2, 3).is_err());
        }
        for kind in ["bank", "collection"] {
            let row = json!({"payloadFingerprint":json!({"kind":kind,"sequence":2,"amount":50}).to_string()});
            assert!(sales_allocation(&row, SalesResult::Refund(1), 8, 2).is_err());
            let mut plain = json!({});
            sales_allocation(&row, SalesResult::Collection, 8, 2)
                .unwrap()
                .attach_to(&mut plain);
            assert_eq!(plain, json!({}));
        }
    }

    #[test]
    fn sales_allocations_require_access_to_linked_amounts_and_ids() {
        let mut access = FieldAccessContext {
            role_id: 7,
            role_permissions: vec!["sale_order:read".into(), "account_payment:read".into()],
            ..Default::default()
        };
        assert!(require_allocation_access(&access).is_err());
        access.role_permissions.push("account_move:read".into());
        assert!(require_allocation_access(&access).is_ok());
        for resource in ["account_move", "account_payment"] {
            access.field_permissions = vec![stdb_auth::FieldPermissionLike {
                id: None,
                organization_id: None,
                role_id: Some(7),
                resource: resource.into(),
                action: "read".into(),
                allowed_fields: vec!["id".into(), "name".into()],
                subject_user_hex: None,
                subject_role_id: None,
            }];
            assert!(require_allocation_access(&access).is_err());
        }
    }

    #[tokio::test]
    async fn sales_allocations_verify_the_invoice_or_credit_belongs_to_the_order() {
        let fixture = crate::company_read_test_support::serve(|_| {
            vec![json!({
                "id":9, "organization_id":42, "company_id":7, "sale_order_id":8
            })]
        })
        .await;
        let session = crate::session::ApiSession {
            stdb_token: fixture.client.token().into(),
            identity_hex: "abcd".into(),
            organization_id: Some(42),
            field_access: Some(FieldAccessContext {
                identity_hex: "abcd".into(),
                organization_id: 42,
                role_permissions: vec!["account_move:read".into()],
                ..Default::default()
            }),
        };
        let context = TrustedOperationContext::from_session(
            &session,
            fixture.client.clone(),
            crate::trusted_context::RESOURCE_QUERY_OPERATION_ID,
        )
        .unwrap();
        verify_sales_document(&context, 7, 8, "9").await.unwrap();
        for (company, order, document) in [(7, 1, "9"), (1, 8, "9"), (7, 8, "1"), (7, 8, "09")] {
            assert!(verify_sales_document(&context, company, order, document)
                .await
                .is_err());
        }
        let queries = fixture.requests.lock().unwrap();
        assert_eq!(queries.len(), 4);
        assert!(queries[0].contains("sale_order_id"));
        assert!(queries[0].contains("organization_id = 42 AND company_id = 7 AND id = 9"));
    }

    #[test]
    fn sales_receipts_are_scoped_to_distinct_stable_children() {
        assert_eq!(SalesResult::Payment.key(8, 1).unwrap(), "sales-invoice:8");
        assert_eq!(SalesResult::Payment.key(8, 2).unwrap(), "sales-invoice:8:2");
        assert_eq!(SalesResult::Invoice.key(8, 2).unwrap(), "sales-order:8:2");
        assert!(SalesResult::Invoice.key(8, 0).is_err());
        assert!(SalesResult::Payment.key(8, 65).is_err());
        assert!(SalesResult::Payment.key(0, 1).is_err());
    }

    #[test]
    fn sales_payment_receipt_only_accepts_one_payment_id() {
        let payment = json!({"resultTable":"account_payment","resultId":"42"});
        assert_eq!(
            operation_result_id(std::slice::from_ref(&payment), "account_payment").unwrap(),
            Some(42)
        );
        assert!(receipt_result_id(std::slice::from_ref(&payment)).is_err());
        assert!(operation_result_id(&[payment.clone(), payment], "account_payment").is_err());
    }

    #[test]
    fn manual_invoice_result_key_is_exact_lowercase_hex() {
        assert!(
            validate_manual_invoice_idempotency_key("0123456789abcdef0123456789abcdef").is_ok()
        );
        for invalid in [
            "0123456789abcdef",
            "0123456789ABCDEF0123456789ABCDEF",
            "g123456789abcdef0123456789abcdef",
            "0123456789abcdef0123456789abcdef0",
        ] {
            assert!(validate_manual_invoice_idempotency_key(invalid).is_err());
        }
    }

    #[test]
    fn manual_invoice_receipt_result_requires_zero_or_one_account_move() {
        assert_eq!(receipt_result_id(&[]).unwrap(), None);
        assert_eq!(
            receipt_result_id(&[json!({ "result_table": "account_move", "result_id": "42" })])
                .unwrap(),
            Some(42),
        );
        assert!(receipt_result_id(&[
            json!({ "result_table": "account_move", "result_id": 42 }),
            json!({ "result_table": "account_move", "result_id": 42 }),
        ])
        .is_err());
        assert!(
            receipt_result_id(&[json!({ "result_table": "contact", "result_id": 42 })]).is_err()
        );
    }

    fn valid_historical_payment_body() -> HistoricalPaymentAllocationsBody {
        serde_json::from_value(json!({
            "params": {
                "idempotency_key": "rw-alpha-history-22-44",
                "company_id": 11,
                "payment_transaction_id": 22,
                "currency_id": 33,
                "allocations": [{
                    "document_move_id": 44,
                    "allocated_amount": 200000.0,
                    "expected_residual_after": 300000.0,
                    "completes_document_history": true
                }],
                "metadata": { "some": "{\"source\":\"rwanda-alpha\"}" }
            }
        }))
        .expect("valid historical payment body")
    }

    #[test]
    fn historical_payment_body_accepts_generated_and_api_field_shapes() {
        let generated = valid_historical_payment_body();
        assert!(validate_historical_payment_allocations(&generated.params).is_ok());
        assert_eq!(
            historical_payment_reducer_params(&generated.params)["metadata"],
            json!({ "some": "{\"source\":\"rwanda-alpha\"}" })
        );

        let camel: HistoricalPaymentAllocationsBody = serde_json::from_value(json!({
            "params": {
                "idempotencyKey": "history-1",
                "companyId": 11,
                "paymentTransactionId": 22,
                "currencyId": 33,
                "allocations": [{
                    "documentMoveId": 44,
                    "allocatedAmount": 20.0,
                    "expectedResidualAfter": 30.0,
                    "completesDocumentHistory": false
                }],
                "metadata": null
            }
        }))
        .expect("camel-case API body");
        assert_eq!(camel.params.company_id, 11);
        assert_eq!(
            historical_payment_reducer_params(&camel.params)["metadata"],
            json!({ "none": [] })
        );
    }

    #[test]
    fn historical_payment_body_rejects_authority_and_contract_spoofing() {
        for extra in [
            json!({ "organizationId": 99 }),
            json!({ "reducer": "apply_global_migrations" }),
            json!({ "actorIdentity": "forged" }),
        ] {
            let mut request = json!({
                "params": {
                    "idempotencyKey": "history-1",
                    "companyId": 11,
                    "paymentTransactionId": 22,
                    "currencyId": 33,
                    "allocations": [{
                        "documentMoveId": 44,
                        "allocatedAmount": 20.0,
                        "expectedResidualAfter": 30.0,
                        "completesDocumentHistory": true
                    }]
                }
            });
            request
                .as_object_mut()
                .expect("request object")
                .extend(extra.as_object().expect("extra object").clone());
            assert!(serde_json::from_value::<HistoricalPaymentAllocationsBody>(request).is_err());
        }
    }

    #[test]
    fn historical_payment_validation_rejects_unsafe_batches() {
        let mut body = valid_historical_payment_body();
        body.params.idempotency_key = " padded ".into();
        assert!(matches!(
            validate_historical_payment_allocations(&body.params),
            Err(ApiError::BadRequest(_))
        ));

        let mut body = valid_historical_payment_body();
        body.params
            .allocations
            .push(HistoricalPaymentAllocationInput {
                document_move_id: 44,
                allocated_amount: 1.0,
                expected_residual_after: 299999.0,
                completes_document_history: true,
            });
        assert!(matches!(
            validate_historical_payment_allocations(&body.params),
            Err(ApiError::BadRequest(_))
        ));

        let mut body = valid_historical_payment_body();
        body.params.allocations[0].allocated_amount = 0.0;
        assert!(matches!(
            validate_historical_payment_allocations(&body.params),
            Err(ApiError::BadRequest(_))
        ));

        let mut body = valid_historical_payment_body();
        body.params.company_id = 0;
        assert!(matches!(
            validate_historical_payment_allocations(&body.params),
            Err(ApiError::BadRequest(_))
        ));
    }

    #[test]
    fn historical_payment_capability_is_pinned_to_the_admitted_signature() {
        assert!(historical_payment_allocations_contract().is_ok());
        assert_eq!(HISTORICAL_PAYMENT_CONTRACT_VERSION, "0.3.108");
        assert_eq!(
            historical_payment_allocations_capability(),
            json!({
                "data": {
                    "reducerName": "apply_historical_payment_allocations",
                    "operationId": "erp.apply_historical_payment_allocations",
                    "contractVersion": "0.3.108",
                    "signatureReady": true,
                }
            })
        );
    }
}
