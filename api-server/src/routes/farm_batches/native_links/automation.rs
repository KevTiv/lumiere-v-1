//! Deliver a signed step using the caller's native ERP permissions. The step
//! and intent commit first. A retry locks the same intent and reconciles the
//! original source before dispatching anything.
use super::super::{authorize, company_id, storage::SCOPE, FarmAccess, FarmScope};
use super::{
    context, enum_is, field, id, job_records::Source, native_data_unavailable, optional_id, tagged,
    NativeReader, NativeResource,
};
use crate::{
    cold_tier::pg_pool, commands::dispatch_session_reducer, error::ApiError, session::ApiSession,
    state::AppState, web_session::OrgSession,
};
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::NaiveDate;
use deadpool_postgres::Transaction;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::permission_allowed;

const fn resource(key: &'static str, fields: &'static [&'static str]) -> NativeResource {
    NativeResource {
        key,
        fields,
        company_scoped: true,
    }
}
const MO: NativeResource = resource("mrp-productions", &["state", "bom_id", "move_raw_ids"]);
const STOCK: NativeResource = resource(
    "stock-moves",
    &[
        "state",
        "is_done",
        "raw_material_production_id",
        "production_id",
        "quantity_done",
        "scrapped",
    ],
);
const SALE: NativeResource = resource("sale-orders", &["state", "invoice_ids", "invoice_status"]);
const SLIP: NativeResource = resource(
    "payslips",
    &["state", "account_move_id", "export_intent_id"],
);
const INVOICE: NativeResource = resource(
    "account-moves",
    &[
        "state",
        "move_type",
        "journal_id",
        "sale_order_id",
        "metadata",
    ],
);
const ENTRY: NativeResource = resource(
    "account-moves",
    &["state", "move_type", "journal_id", "invoice_origin"],
);
const JOURNAL: NativeResource = resource("account-journals", &["active", "type"]);
const ACCOUNT: NativeResource = resource(
    "account-accounts",
    &["deprecated", "internal_type", "internal_group"],
);

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::routes::farm_batches) struct LedgerId(u64);
impl TryFrom<String> for LedgerId {
    type Error = &'static str;
    fn try_from(raw: String) -> Result<Self, Self::Error> {
        raw.parse::<u64>()
            .ok()
            .filter(|n| *n > 0 && n.to_string() == raw)
            .map(Self)
            .ok_or("invalid ledger ID")
    }
}
impl From<LedgerId> for String {
    fn from(id: LedgerId) -> String {
        id.0.to_string()
    }
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(in crate::routes::farm_batches) enum Automation {
    Consume {},
    Invoice {
        journal_id: LedgerId,
        income_account_id: LedgerId,
        receivable_account_id: LedgerId,
    },
    Payroll {
        journal_id: LedgerId,
        expense_account_id: LedgerId,
        payable_account_id: LedgerId,
        #[serde(skip_serializing_if = "Option::is_none")]
        withholding_account_id: Option<LedgerId>,
    },
}

fn ineligible() -> ApiError {
    ApiError::Conflict(
        "Check the source status, approvals and posting setup in the ERP module".into(),
    )
}

fn ids(row: &Value, camel: &str, snake: &str) -> Result<Vec<u64>, ApiError> {
    field(row, camel, snake)?
        .as_array()
        .ok_or_else(native_data_unavailable)?
        .iter()
        .map(|v| {
            v.as_u64()
                .or_else(|| v.as_str()?.parse().ok())
                .filter(|n| *n > 0)
                .ok_or_else(native_data_unavailable)
        })
        .collect()
}

async fn account(reader: &NativeReader<'_>, account: LedgerId, role: &str) -> Result<(), ApiError> {
    let row = reader.read(ACCOUNT, account.0).await?;
    let valid = match role {
        "Receivable" | "Payable" => enum_is(&row, "internalType", "internal_type", role)?,
        _ => {
            enum_is(&row, "internalGroup", "internal_group", role)?
                || enum_is(&row, "internalType", "internal_type", role)?
        }
    };
    if row["deprecated"] != false || !valid {
        return Err(ApiError::BadRequest(format!(
            "Choose an active {role} account"
        )));
    }
    Ok(())
}

impl Automation {
    pub(in crate::routes::farm_batches) fn source(&self) -> Source {
        match self {
            Self::Consume {} => Source::Manufacturing,
            Self::Invoice { .. } => Source::Sale,
            Self::Payroll { .. } => Source::Payslip,
        }
    }
    fn action(&self) -> &'static str {
        match self {
            Self::Consume {} => "consume",
            Self::Invoice { .. } => "invoice",
            Self::Payroll { .. } => "payroll",
        }
    }
    fn authorize(&self, reader: &NativeReader<'_>) -> Result<(), ApiError> {
        let can = |r, a| permission_allowed(reader.context.field_access(), r, a);
        let allowed = match self {
            Self::Consume {} => {
                can("module:manufacturing", "read")
                    && can("module:inventory", "read")
                    && can("mrp_production", "write")
                    && can("stock_move", "create")
                    && can("stock_move", "write")
                    && reader.allows(STOCK)
            }
            Self::Invoice { .. } => {
                can("module:sales", "read")
                    && can("module:accounting", "read")
                    && can("account_move", "create")
                    && reader.allows(INVOICE)
            }
            Self::Payroll { .. } => {
                can("module:hr", "read")
                    && can("module:accounting", "read")
                    && can("hr_payroll", "confirm")
                    && reader.allows(ENTRY)
            }
        };
        if !allowed {
            return Err(ApiError::Forbidden(
                "The source and posting permissions are required".into(),
            ));
        }
        Ok(())
    }

    pub(in crate::routes::farm_batches) async fn validate_setup(
        &self,
        reader: &NativeReader<'_>,
    ) -> Result<(), ApiError> {
        let (journal, kind) = match self {
            Self::Consume {} => return Ok(()),
            Self::Invoice {
                journal_id,
                income_account_id,
                receivable_account_id,
            } => {
                account(reader, *income_account_id, "Income").await?;
                account(reader, *receivable_account_id, "Receivable").await?;
                (journal_id, "Sale")
            }
            Self::Payroll {
                journal_id,
                expense_account_id,
                payable_account_id,
                withholding_account_id,
            } => {
                account(reader, *expense_account_id, "Expense").await?;
                account(reader, *payable_account_id, "Payable").await?;
                if let Some(tax) = withholding_account_id {
                    if tax == payable_account_id {
                        return Err(ApiError::BadRequest(
                            "Choose a separate withholding account".into(),
                        ));
                    }
                    account(reader, *tax, "Liability").await?;
                }
                (journal_id, "General")
            }
        };
        let row = reader.read(JOURNAL, journal.0).await?;
        if row["active"] != true || !enum_is(&row, "type", "type_", kind)? {
            return Err(ApiError::BadRequest(format!(
                "Choose an active {kind} journal"
            )));
        }
        Ok(())
    }

    async fn snapshot(&self, reader: &NativeReader<'_>, target: u64) -> Result<Value, ApiError> {
        let row = reader
            .read(
                match self {
                    Self::Consume {} => MO,
                    Self::Invoice { .. } => SALE,
                    Self::Payroll { .. } => SLIP,
                },
                target,
            )
            .await?;
        Ok(row)
    }

    fn baseline(&self, row: &Value) -> Result<Value, ApiError> {
        let state = |name| enum_is(row, "state", "state", name);
        match self {
            Self::Consume {}
                if (state("Progress")? || state("ToClose")?)
                    && ids(row, "moveRawIds", "move_raw_ids")?.is_empty() =>
            {
                Ok(json!(id(row, "bomId", "bom_id").map_err(|_| ineligible())?))
            }
            Self::Invoice { .. }
                if (state("Sale")? || state("Done")?)
                    && !enum_is(row, "invoiceStatus", "invoice_status", "Invoiced")? =>
            {
                Ok(json!(ids(row, "invoiceIds", "invoice_ids")?))
            }
            Self::Payroll { .. }
                if state("Verify")?
                    && optional_id(row, "accountMoveId", "account_move_id")?.is_none()
                    && optional_id(row, "exportIntentId", "export_intent_id")?.is_none() =>
            {
                Ok(Value::Null)
            }
            _ => Err(ineligible()),
        }
    }

    pub(in crate::routes::farm_batches) async fn prepare(
        &self,
        reader: &NativeReader<'_>,
        target: u64,
    ) -> Result<Value, ApiError> {
        self.authorize(reader)?;
        self.validate_setup(reader).await?;
        let baseline = self.baseline(&self.snapshot(reader, target).await?)?;
        // Never persist wages. Only a compensation reader may check whether
        // posting a slip without a withholding account is possible.
        if let Self::Payroll {
            withholding_account_id: None,
            ..
        } = self
        {
            if !permission_allowed(reader.context.field_access(), "hr_payroll", "view_comp") {
                return Err(ApiError::Forbidden("Payroll compensation access is required to verify a slip without a withholding account".into()));
            }
            let slip = reader
                .read(resource("payslips", &["gross_wage", "net_wage"]), target)
                .await?;
            if (super::number(&slip, "grossWage", "gross_wage")?
                - super::number(&slip, "netWage", "net_wage")?)
            .abs()
                > 0.01
            {
                return Err(ApiError::BadRequest(
                    "This payslip needs a withholding account on the template".into(),
                ));
            }
        }
        Ok(baseline)
    }

    pub(in crate::routes::farm_batches) async fn enqueue(
        &self,
        tx: &Transaction<'_>,
        scope: &FarmScope,
        batch: i64,
        step: i32,
        target: u64,
        baseline: &Value,
    ) -> Result<(), ApiError> {
        let inserted=tx.execute("INSERT INTO lumiere_platform.job_automation
            (organization_id,company_id,batch_id,step_number,action,target_id,baseline)
            VALUES($1::text::numeric,$2::text::numeric,$3,$4,$5,$6::text::numeric,$7) ON CONFLICT DO NOTHING",
            &[&scope.organization.to_string(),&scope.company.to_string(),&batch,&step,&self.action(),&target.to_string(),baseline]).await.map_err(ApiError::internal)?;
        if inserted != 1 {
            return Err(ApiError::Conflict(
                "This ERP record is already assigned to an automation".into(),
            ));
        }
        Ok(())
    }
}

struct Intent {
    config: Automation,
    target: u64,
    key: String,
    baseline: Value,
    date: NaiveDate,
}

impl Intent {
    // A native receipt is authoritative even when the previous HTTP call failed.
    async fn inspect(&self, reader: &NativeReader<'_>) -> Result<Option<u64>, ApiError> {
        let row = self.config.snapshot(reader, self.target).await?;
        match &self.config {
            Automation::Consume {} => {
                let moves = ids(&row, "moveRawIds", "move_raw_ids")?;
                if !moves.is_empty() {
                    if self.baseline != id(&row, "bomId", "bom_id")? {
                        return Err(ineligible());
                    }
                    for mid in moves {
                        let m = reader.read(STOCK, mid).await?;
                        if !enum_is(&m, "state", "state", "done")?
                            || field(&m, "isDone", "is_done")? != true
                            || m["scrapped"] != false
                            || super::number(&m, "quantityDone", "quantity_done")? <= 0.0
                            || id(&m, "productionId", "production_id")? != self.target
                            || id(&m, "rawMaterialProductionId", "raw_material_production_id")?
                                != self.target
                        {
                            return Err(ineligible());
                        }
                    }
                    return Ok(Some(self.target));
                }
            }
            Automation::Invoice { journal_id, .. } => {
                let old = self
                    .baseline
                    .as_array()
                    .ok_or_else(native_data_unavailable)?;
                for mid in ids(&row, "invoiceIds", "invoice_ids")?
                    .into_iter()
                    .filter(|n| !old.contains(&json!(n)))
                {
                    let m = reader.read(INVOICE, mid).await?;
                    if self.matches_invoice(&m, journal_id.0)? {
                        return Ok(Some(mid));
                    }
                }
            }
            Automation::Payroll { journal_id, .. } => {
                if let Some(mid) = optional_id(&row, "accountMoveId", "account_move_id")? {
                    let m = reader.read(ENTRY, mid).await?;
                    if enum_is(&row, "state", "state", "Done")?
                        && enum_is(&m, "state", "state", "Posted")?
                        && enum_is(&m, "moveType", "move_type", "Entry")?
                        && id(&m, "journalId", "journal_id")? == journal_id.0
                        && tagged(field(&m, "invoiceOrigin", "invoice_origin")?)
                            == Some(format!("PAYSLIP-{}", self.target).as_str())
                    {
                        return Ok(Some(mid));
                    }
                    return Err(ineligible());
                }
            }
        }
        if self.config.baseline(&row)? != self.baseline {
            return Err(ineligible());
        }
        Ok(None)
    }

    fn matches_invoice(&self, m: &Value, journal: u64) -> Result<bool, ApiError> {
        let metadata = field(m, "metadata", "metadata")?;
        let data = tagged(metadata).and_then(|v| serde_json::from_str::<Value>(v).ok());
        let marker = &data.as_ref().unwrap_or(metadata)["productionJobInvoice"];
        Ok(marker["key"] == self.key
            && marker["orderId"] == self.target
            && marker["invoiceIds"] == self.baseline
            && id(m, "saleOrderId", "sale_order_id")? == self.target
            && id(m, "journalId", "journal_id")? == journal
            && enum_is(m, "moveType", "move_type", "OutInvoice")?
            && (enum_is(m, "state", "state", "Draft")? || enum_is(m, "state", "state", "Posted")?))
    }

    fn command(&self, scope: &FarmScope) -> (&'static str, Value) {
        let org = scope.organization;
        let company = scope.company;
        match &self.config {
            Automation::Consume {} => ("consume_mo_materials", json!([org, company, self.target])),
            Automation::Invoice {
                journal_id,
                income_account_id,
                receivable_account_id,
            } => {
                let marker = json!({"productionJobInvoice":{"key":self.key,"companyId":company,"orderId":self.target,"invoiceIds":self.baseline}});
                (
                    "create_invoice_from_sale_order",
                    json!([org,self.target,{
                        "journal_id":journal_id.0,"default_income_account_id":income_account_id.0,
                        "receivable_line":invoice_line(receivable_account_id.0,true),
                        "income_line":invoice_line(income_account_id.0,false),"metadata":{"some":marker.to_string()}
                    }]),
                )
            }
            Automation::Payroll {
                journal_id,
                expense_account_id,
                payable_account_id,
                withholding_account_id,
            } => {
                let date = self
                    .date
                    .and_time(chrono::NaiveTime::MIN)
                    .and_utc()
                    .timestamp_micros();
                (
                    "post_payslip",
                    json!([org,company,self.target,{
                        "journal_id":journal_id.0,"expense_account_id":expense_account_id.0,"payable_account_id":payable_account_id.0,
                        "tax_withholding_account_id":withholding_account_id.map_or_else(||json!({"none":[]}),|v|json!({"some":v.0})),
                        "accounting_date":{"__timestamp_micros_since_unix_epoch__":date}
                    }]),
                )
            }
        }
    }
}

// AddAccountMoveLineParams templates. The sales reducer fills quantities,
// prices, taxes, customer, products and terms from the confirmed order.
fn invoice_line(account: u64, receivable: bool) -> Value {
    let none = json!({"none":[]});
    json!({"account_id":account,"name":"","debit":0.0,"credit":0.0,"sequence":0,"quantity":0.0,
        "price_unit":0.0,"discount":0.0,"tax_ids":[],"partner_id":none,"product_id":none,
        "product_uom_id":none,"product_category_id":none,"analytic_account_id":none,"analytic_tag_ids":[],
        "display_type":none,"is_downpayment":false,"exclude_from_invoice_tab":receivable,"blocked":false,
        "group_tax_id":none,"tax_line_id":none,"tax_group_id":none,"tax_repartition_line_id":none,
        "tax_audit":none,"reconcile_model_id":none,"payment_id":none,"statement_line_id":none,
        "matching_number":none,"matching_label":none,"expected_pay_date":none,"expected_pay_date_currency_id":none,
        "expected_pay_date_amount":0.0,"expected_pay_date_residual":0.0,"metadata":none})
}

async fn load_intent(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    batch: i64,
    step: i32,
) -> Result<Option<Intent>, ApiError> {
    let row=tx.query_opt("SELECT a.action,a.target_id::text,a.operation_key::text,a.baseline,
        c.business_date::text, w.steps->(a.step_number-1)->'automation' AS config
        FROM lumiere_platform.job_automation a
        JOIN lumiere_platform.batch_step_completion c USING(organization_id,company_id,batch_id,step_number)
        JOIN lumiere_platform.farm_batch b ON (b.organization_id,b.company_id,b.id)=(a.organization_id,a.company_id,a.batch_id)
        JOIN lumiere_platform.batch_workflow w ON (w.organization_id,w.company_id,w.id)=(b.organization_id,b.company_id,b.workflow_id)
        WHERE a.organization_id=$1::text::numeric AND a.company_id=$2::text::numeric
        AND a.batch_id=$3 AND a.step_number=$4 AND a.outcome<>'verified' FOR UPDATE OF a",
        &[&scope.organization.to_string(),&scope.company.to_string(),&batch,&step]).await.map_err(ApiError::internal)?;
    let Some(row) = row else { return Ok(None) };
    let config =
        serde_json::from_value::<Automation>(row.get("config")).map_err(ApiError::internal)?;
    if config.action() != row.get::<_, &str>("action") {
        return Err(ineligible());
    }
    Ok(Some(Intent {
        config,
        target: row
            .get::<_, &str>("target_id")
            .parse()
            .map_err(ApiError::internal)?,
        key: row.get("operation_key"),
        baseline: row.get("baseline"),
        date: row
            .get::<_, &str>("business_date")
            .parse()
            .map_err(ApiError::internal)?,
    }))
}

pub(in crate::routes::farm_batches) async fn run(
    state: &AppState,
    session: &ApiSession,
    reader: &NativeReader<'_>,
    batch: i64,
    step: i32,
) -> Result<(), ApiError> {
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    deliver(&tx, state, session, reader, batch, step).await?;
    tx.commit().await.map_err(ApiError::internal)
}

async fn deliver(
    tx: &Transaction<'_>,
    state: &AppState,
    session: &ApiSession,
    reader: &NativeReader<'_>,
    batch: i64,
    step: i32,
) -> Result<(), ApiError> {
    let scope = reader.scope;
    let Some(intent) = load_intent(tx, scope, batch, step).await? else {
        return Ok(());
    };
    intent.config.authorize(reader)?;
    reader
        .context
        .require_current_placement(&state.organization_placements)?;
    let result = match intent.inspect(reader).await {
        Ok(None) => {
            if let Err(err) = intent.config.validate_setup(reader).await {
                Err(err)
            } else {
                let (reducer, args) = intent.command(scope);
                let dispatch = dispatch_session_reducer(state, session, reducer, args).await;
                // Even an ambiguous timeout may have committed in SpacetimeDB.
                match intent.inspect(reader).await {
                    Ok(None) => dispatch.map(|_| None),
                    receipt => receipt,
                }
            }
        }
        receipt => receipt,
    };
    reader
        .context
        .require_current_placement(&state.organization_placements)?;
    let (outcome, receipt) = match result {
        Ok(Some(id)) => ("verified", Some(id.to_string())),
        Err(
            ApiError::Conflict(_)
            | ApiError::BadRequest(_)
            | ApiError::NotFound(_)
            | ApiError::Forbidden(_)
            | ApiError::Unprocessable(_),
        ) => ("review", None),
        _ => ("uncertain", None),
    };
    tx.execute(
        &format!(
            "UPDATE lumiere_platform.job_automation SET outcome=$5,result_id=$6::text::numeric,
        attempts=attempts+1,attempted_by=$7,last_attempt_at=now(),
        verified_at=CASE WHEN $5='verified' THEN now() END
        WHERE {SCOPE} AND batch_id=$3 AND step_number=$4"
        ),
        &[
            &scope.organization.to_string(),
            &scope.company.to_string(),
            &batch,
            &step,
            &outcome,
            &receipt,
            &scope.actor,
        ],
    )
    .await
    .map_err(ApiError::internal)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::routes::farm_batches) struct Retry {
    #[serde(deserialize_with = "company_id")]
    company_id: u64,
    step_number: i32,
}

pub(in crate::routes::farm_batches) async fn retry(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(batch): Path<i64>,
    Json(body): Json<Retry>,
) -> Result<Json<Value>, ApiError> {
    let scope = authorize(&state, &session, body.company_id, FarmAccess::Write).await?;
    let context = context(&state, &session, scope.company)?;
    let reader = NativeReader {
        context: &context,
        scope: &scope,
    };
    run(&state, &session, &reader, batch, body.step_number).await?;
    Ok(Json(json!({"data":{"stepNumber":body.step_number}})))
}

pub(in crate::routes::farm_batches) async fn can_view_receipt(
    reader: &NativeReader<'_>,
    action: &Value,
) -> bool {
    let Some(raw) = action["resultId"].as_str() else {
        return true;
    };
    let Ok(result) = raw.parse() else {
        return false;
    };
    let (module, resource) = match action["kind"].as_str() {
        Some("consume") => ("module:manufacturing", MO),
        Some("invoice") => ("module:accounting", INVOICE),
        Some("payroll") => ("module:accounting", ENTRY),
        _ => return false,
    };
    permission_allowed(reader.context.field_access(), module, "read")
        && reader.read(resource, result).await.is_ok()
}

#[cfg(test)]
pub(in crate::routes::farm_batches) mod tests;
