//! Company-scoped expense reads and recoverable Standard expense submission.

use std::collections::HashSet;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;

use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scoped, SessionSnapshot};

mod receipts;
pub use receipts::{MAX_RECEIPT_BYTES, ReceiptMetadata, validate_expense_receipt};
use receipts::{PersistReceipt, ReceiptCheckpoint};

const EXPENSES: &str = "/api/query/expenses";
const CREATE_EXPENSE: &str = "/api/operations/erp.create_expense";

#[derive(Clone, Debug)]
pub struct ExpenseRow {
    pub id: u64,
    pub name: Option<String>,
    pub date_micros: Option<i64>,
    pub unit_amount: Option<String>,
    pub quantity: Option<String>,
    pub total_amount: Option<String>,
    pub currency_id: Option<u64>,
    pub currency_code: Option<String>,
    pub state: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ExpenseEmployee {
    pub id: u64,
    pub name: String,
}

#[derive(Clone, Debug)]
pub struct ExpensePricelist {
    pub id: u64,
    pub name: String,
    pub currency_id: u64,
}

#[derive(Clone, Debug)]
pub struct ExpenseOptions {
    pub employees: Vec<ExpenseEmployee>,
    pub pricelists: Vec<ExpensePricelist>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StandardExpenseInput {
    pub request_id: String,
    pub employee_id: u64,
    pub pricelist_id: u64,
    pub name: String,
    pub date: String,
    pub unit_amount: String,
    pub quantity: String,
}

/// Durable record of the submitted intent. Restoring an attempt enables readback.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ExpenseCheckpoint {
    input: StandardExpenseInput,
    actor_identity: String,
    organization_id: u64,
    company_id: u64,
    currency_id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    receipt: Option<ReceiptCheckpoint>,
}

impl ExpenseCheckpoint {
    pub fn receipt(&self) -> Option<&ReceiptMetadata> {
        self.receipt.as_ref().map(ReceiptCheckpoint::metadata)
    }
}

pub struct ExpenseAttempt {
    checkpoint: ExpenseCheckpoint,
    date_micros: i64,
    unit_amount: f64,
    quantity: f64,
    dispatched: bool,
}

impl ExpenseAttempt {
    pub fn checkpoint(&self) -> ExpenseCheckpoint {
        self.checkpoint.clone()
    }

    pub fn request_id(&self) -> &str {
        &self.checkpoint.input.request_id
    }

    pub fn was_dispatched(&self) -> bool {
        self.dispatched
    }

    fn from_checkpoint(
        mut checkpoint: ExpenseCheckpoint,
        dispatched: bool,
    ) -> Result<Self, ExpenseError> {
        let input = &mut checkpoint.input;
        if !(16..=128).contains(&input.request_id.len())
            || !input
                .request_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(ExpenseError::InvalidRequestId);
        }
        let name = input.name.trim();
        if name.is_empty() || name.len() > 4096 {
            return Err(ExpenseError::InvalidName);
        }
        input.name = name.to_owned();
        if input.employee_id == 0 || input.pricelist_id == 0 || checkpoint.currency_id == 0 {
            return Err(ExpenseError::UnavailableChoice);
        }
        let date_micros = NaiveDate::parse_from_str(&input.date, "%Y-%m-%d")
            .ok()
            .filter(|date| {
                input.date.len() == 10
                    && !input.date.starts_with("0000")
                    && date.format("%Y-%m-%d").to_string() == input.date
            })
            .and_then(|date| date.and_hms_opt(0, 0, 0))
            .map(|midnight| midnight.and_utc().timestamp_micros())
            .ok_or(ExpenseError::InvalidDate)?;
        let unit_amount = checked_decimal(&input.unit_amount).ok_or(ExpenseError::InvalidAmount)?;
        let quantity = if input.quantity.trim().is_empty() {
            1.0
        } else {
            checked_decimal(&input.quantity)
                .filter(|value| *value > 0.0)
                .ok_or(ExpenseError::InvalidQuantity)?
        };
        if let Some(receipt) = &checkpoint.receipt {
            receipt.validate(checkpoint.organization_id)?;
        }
        Ok(Self {
            checkpoint,
            date_micros,
            unit_amount,
            quantity,
            dispatched,
        })
    }

    fn check_scope(&self, snapshot: &SessionSnapshot) -> Result<(), ExpenseError> {
        check_checkpoint_scope(&self.checkpoint, snapshot)
    }

    fn command_body(&self, attachment_id: Option<u64>) -> Value {
        let none = json!({ "none": [] });
        let attachments: Vec<_> = attachment_id.into_iter().collect();
        json!({
            "params": {
                "company_id": { "some": self.checkpoint.company_id },
                "employee_id": self.checkpoint.input.employee_id,
                "name": self.checkpoint.input.name,
                "date": { "__timestamp_micros_since_unix_epoch__": self.date_micros },
                "unit_amount": self.unit_amount,
                "quantity": self.quantity,
                "currency_id": self.checkpoint.currency_id,
                "product_id": none,
                "description": none,
                "tax_ids": [],
                "account_id": none,
                "analytic_account_id": none,
                "project_id": none,
                "line_kind": { "standard": [] },
                "mileage_distance": none,
                "mileage_rate_id": none,
                "per_diem_days": none,
                "per_diem_rate_id": none,
                "attachment_ids": attachments,
                "client_request_id": { "some": self.request_id() },
                "payment_mode": { "outOfPocket": [] },
                "merchant_key": none,
                "policy_exception_reason": none,
            }
        })
    }

    fn exact_record(&self, row: &Value, attachment_id: Option<u64>) -> Result<u64, ExpenseError> {
        let id = required_id(row, "id", "id")?;
        if required_id(row, "organizationId", "organization_id")? != self.checkpoint.organization_id
            || required_id(row, "companyId", "company_id")? != self.checkpoint.company_id
        {
            return Err(ExpenseError::WrongScope);
        }
        let equal = required_text(row, "clientRequestId", "client_request_id")?
            == self.request_id()
            && required_id(row, "employeeId", "employee_id")? == self.checkpoint.input.employee_id
            && required_id(row, "currencyId", "currency_id")? == self.checkpoint.currency_id
            && required_text(row, "name", "name")? == self.checkpoint.input.name
            && timestamp_micros(required_field(row, "date", "date")?) == Some(self.date_micros)
            && required_field(row, "unitAmount", "unit_amount")?.as_f64() == Some(self.unit_amount)
            && required_field(row, "quantity", "quantity")?.as_f64() == Some(self.quantity)
            && enum_tag(required_field(row, "lineKind", "line_kind")?)
                .is_some_and(|tag| tag.eq_ignore_ascii_case("standard"))
            && enum_tag(required_field(row, "paymentMode", "payment_mode")?)
                .is_some_and(|tag| tag.eq_ignore_ascii_case("outOfPocket"))
            && required_field(row, "hasReceipt", "has_receipt")?.as_bool()
                == Some(attachment_id.is_some())
            && exact_attachment(row, attachment_id)?
            && empty_array(row, "taxIds", "tax_ids")?;
        if !equal {
            return Err(ExpenseError::MismatchedReadback);
        }
        for (camel, snake) in [
            ("description", "description"),
            ("merchantKey", "merchant_key"),
            ("productId", "product_id"),
            ("accountId", "account_id"),
            ("analyticAccountId", "analytic_account_id"),
            ("projectId", "project_id"),
            ("mileageDistance", "mileage_distance"),
            ("mileageRateId", "mileage_rate_id"),
            ("perDiemDays", "per_diem_days"),
            ("perDiemRateId", "per_diem_rate_id"),
        ] {
            if option_value(required_field(row, camel, snake)?)?.is_some() {
                return Err(ExpenseError::MismatchedReadback);
            }
        }
        Ok(id)
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ExpenseError {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("use a unique expense request ID")]
    InvalidRequestId,
    #[error("enter an expense name")]
    InvalidName,
    #[error("enter a valid date as YYYY-MM-DD")]
    InvalidDate,
    #[error("enter a nonnegative amount using digits and a decimal point")]
    InvalidAmount,
    #[error("enter a positive quantity using digits and a decimal point")]
    InvalidQuantity,
    #[error("choose an employee and price list available in the active company")]
    UnavailableChoice,
    #[error("switch back to the account and company that prepared this expense")]
    WrongScope,
    #[error("the saved expense cannot be verified with the available fields")]
    UnavailableReadback,
    #[error("multiple saved expenses match this request")]
    AmbiguousReadback,
    #[error("the saved expense does not match the prepared values")]
    MismatchedReadback,
    #[error("the server rejected expense creation (HTTP {0})")]
    Rejected(u16),
    #[error("the expense is unconfirmed. Keep the request and check its status.")]
    Unconfirmed,
    #[error("choose a PNG, JPEG, WebP or PDF receipt")]
    InvalidReceipt,
    #[error("the receipt is empty or exceeds its size limit")]
    InvalidReceiptSize,
    #[error("reattach the original receipt to continue")]
    ReceiptFileRequired,
    #[error("the selected file does not match the saved receipt")]
    ReceiptFileMismatch,
    #[error("the receipt could not be verified against the uploaded file and saved request")]
    ReceiptMismatch,
    #[error("the receipt is unconfirmed. Keep the request and check its status.")]
    ReceiptUnconfirmed,
    #[error("the receipt checkpoint could not be saved: {0}")]
    ReceiptCheckpoint(String),
}

impl DesktopClient {
    pub async fn read_expenses(&self, limit: u32) -> Result<Scoped<Vec<ExpenseRow>>, ClientError> {
        if !(1..=500).contains(&limit) {
            return Err(ClientError::InvalidLimit);
        }
        let (bearer, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        // The list may include sibling-company rows. Apply the limit after checking scope.
        let result = tokio::try_join!(
            self.expense_rows(&bearer, &snapshot, company_id),
            self.currency_codes(&bearer, snapshot.organization_id, company_id),
        )
        .and_then(|(rows, currencies)| {
            let mut visible = Vec::new();
            for row in rows {
                if row_in_company(&row, snapshot.organization_id, company_id)? {
                    let mut expense = expense_row(&row)?;
                    expense.currency_code = expense
                        .currency_id
                        .and_then(|id| currencies.get(&id).cloned());
                    visible.push(expense);
                }
            }
            visible.sort_by_key(|row| std::cmp::Reverse(row.id));
            visible.truncate(limit as usize);
            Ok(visible)
        });
        self.finish_read(snapshot.scope, result)
    }

    pub async fn load_expense_options(&self) -> Result<Scoped<ExpenseOptions>, ClientError> {
        let (bearer, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self.expense_options(&bearer, &snapshot, company_id).await;
        self.finish_read(snapshot.scope, result)
    }

    pub fn prepare_standard_expense(
        &self,
        options: &Scoped<ExpenseOptions>,
        input: StandardExpenseInput,
    ) -> Result<ExpenseAttempt, ExpenseError> {
        let (_, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        if snapshot.scope != options.scope {
            return Err(ClientError::Stale.into());
        }
        let currency_id = selected_currency(&options.data, &input)?;
        ExpenseAttempt::from_checkpoint(
            ExpenseCheckpoint {
                input,
                actor_identity: snapshot.identity_hex,
                organization_id: snapshot.organization_id,
                company_id,
                currency_id,
                receipt: None,
            },
            false,
        )
    }

    pub fn restore_standard_expense(
        &self,
        checkpoint: ExpenseCheckpoint,
    ) -> Result<ExpenseAttempt, ExpenseError> {
        let (_, snapshot) = self.request_session()?;
        check_checkpoint_scope(&checkpoint, &snapshot)?;
        ExpenseAttempt::from_checkpoint(checkpoint, true)
    }

    pub async fn check_standard_expense(
        &self,
        attempt: &ExpenseAttempt,
    ) -> Result<Scoped<Option<u64>>, ExpenseError> {
        let (bearer, snapshot) = self.request_session()?;
        attempt.check_scope(&snapshot)?;
        self.read_expense_effect(&bearer, &snapshot, attempt).await
    }

    /// Explicit operator retry of the original request after an unresolved status check.
    ///
    /// The save path checks for a committed effect again before any dispatch.
    /// The reducer deduplicates concurrent dispatches by organization and request ID.
    pub async fn retry_standard_expense(
        &self,
        checkpoint: ExpenseCheckpoint,
    ) -> Result<Scoped<u64>, ExpenseError> {
        let mut attempt = self.restore_standard_expense(checkpoint)?;
        attempt.dispatched = false;
        self.save_standard_expense(&mut attempt).await
    }

    /// Sends the operation once per attempt. Subsequent calls only reconcile the existing request.
    pub async fn save_standard_expense(
        &self,
        attempt: &mut ExpenseAttempt,
    ) -> Result<Scoped<u64>, ExpenseError> {
        self.save_expense(attempt, None, None).await
    }

    async fn save_expense(
        &self,
        attempt: &mut ExpenseAttempt,
        receipt_bytes: Option<&[u8]>,
        persist: Option<&mut PersistReceipt<'_>>,
    ) -> Result<Scoped<u64>, ExpenseError> {
        let (bearer, snapshot) = self.request_session()?;
        attempt.check_scope(&snapshot)?;
        let existing = self
            .read_expense_effect(&bearer, &snapshot, attempt)
            .await?;
        if let Some(id) = existing.data {
            return Ok(Scoped {
                data: id,
                scope: existing.scope,
            });
        }
        if attempt.dispatched {
            return Err(ExpenseError::Unconfirmed);
        }

        let options = self
            .expense_options(&bearer, &snapshot, attempt.checkpoint.company_id)
            .await;
        let options = self.finish_read(snapshot.scope, options)?;
        if selected_currency(&options.data, &attempt.checkpoint.input)?
            != attempt.checkpoint.currency_id
        {
            return Err(ExpenseError::UnavailableChoice);
        }
        if !self.is_current(snapshot.scope) {
            return Err(ClientError::Stale.into());
        }

        let attachment_id = if attempt.checkpoint.receipt.is_some() {
            let persist = persist.ok_or_else(|| {
                ExpenseError::ReceiptCheckpoint("no checkpoint store is available".into())
            })?;
            Some(
                self.ensure_expense_receipt(&bearer, &snapshot, attempt, receipt_bytes, persist)
                    .await?,
            )
        } else {
            None
        };
        if !self.is_current(snapshot.scope) {
            return Err(ClientError::Stale.into());
        }
        attempt.dispatched = true;
        let result = self
            .post_operation(
                &bearer,
                CREATE_EXPENSE,
                &attempt.command_body(attachment_id),
            )
            .await;
        if matches!(result, Err(ClientError::Unauthenticated)) {
            self.finish_read(snapshot.scope, Err::<(), _>(ClientError::Unauthenticated))?;
        }
        match self.read_expense_effect(&bearer, &snapshot, attempt).await {
            Ok(Scoped {
                data: Some(id),
                scope,
            }) => Ok(Scoped { data: id, scope }),
            Ok(_) => match result {
                Err(ClientError::Http(status @ (400 | 422))) => Err(ExpenseError::Rejected(status)),
                Err(ClientError::Denied) => Err(ExpenseError::Rejected(403)),
                _ => Err(ExpenseError::Unconfirmed),
            },
            Err(ExpenseError::Client(ClientError::Transport | ClientError::Http(_))) => {
                Err(ExpenseError::Unconfirmed)
            }
            Err(error) => Err(error),
        }
    }

    async fn expense_rows(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
    ) -> Result<Vec<Value>, ClientError> {
        self.get::<Data<Vec<Value>>>(bearer, EXPENSES, &scoped_parameters(snapshot, company_id))
            .await
            .map(|response| response.data)
    }

    async fn expense_options(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
    ) -> Result<ExpenseOptions, ClientError> {
        let parameters = scoped_parameters(snapshot, company_id);
        let (employees, pricelists) = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(bearer, "/api/query/employees", &parameters),
            self.pricelist_choices(bearer, snapshot, company_id),
        )?;
        let mut options = ExpenseOptions {
            employees: Vec::new(),
            pricelists,
        };
        let mut employee_ids = HashSet::new();
        for row in employees.data {
            if row_in_company(&row, snapshot.organization_id, company_id)?
                && let (Some(id), Some(name)) =
                    (row_id(&row, "id", "id")?, text(&row, "name", "name")?)
            {
                if !employee_ids.insert(id) {
                    return Err(ClientError::InvalidResponse);
                }
                options.employees.push(ExpenseEmployee { id, name });
            }
        }
        Ok(options)
    }

    pub(crate) async fn pricelist_choices(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        company_id: u64,
    ) -> Result<Vec<ExpensePricelist>, ClientError> {
        let rows = self
            .get::<Data<Vec<Value>>>(
                bearer,
                "/api/query/pricelists",
                &scoped_parameters(snapshot, company_id),
            )
            .await?;
        let mut choices = Vec::new();
        let mut pricelist_ids = HashSet::new();
        for row in rows.data {
            if row_id(&row, "organizationId", "organization_id")? != Some(snapshot.organization_id)
                || aliased(&row, "companyId", "company_id")?.is_none()
                || row_id(&row, "companyId", "company_id")?.is_some_and(|id| id != company_id)
                || aliased(&row, "isActive", "is_active")?.and_then(Value::as_bool) != Some(true)
            {
                continue;
            }
            if let (Some(id), Some(name), Some(currency_id)) = (
                row_id(&row, "id", "id")?,
                text(&row, "name", "name")?,
                row_id(&row, "currencyId", "currency_id")?,
            ) {
                if !pricelist_ids.insert(id) {
                    return Err(ClientError::InvalidResponse);
                }
                choices.push(ExpensePricelist {
                    id,
                    name,
                    currency_id,
                });
            }
        }
        Ok(choices)
    }

    async fn read_expense_effect(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        attempt: &ExpenseAttempt,
    ) -> Result<Scoped<Option<u64>>, ExpenseError> {
        let company_id = attempt.checkpoint.company_id;
        let rows = self.expense_rows(bearer, snapshot, company_id).await;
        let rows = self.finish_read(snapshot.scope, rows)?;
        let Some(row) = find_request_record(
            &rows.data,
            snapshot.organization_id,
            company_id,
            attempt.request_id(),
        )?
        else {
            return Ok(Scoped {
                data: None,
                scope: snapshot.scope,
            });
        };
        let id = required_id(row, "id", "id")?;
        let path = format!("/api/authoritative/expenses/{id}");
        let record = self
            .get::<Data<Value>>(bearer, &path, &scoped_parameters(snapshot, company_id))
            .await;
        let record = self.finish_read(snapshot.scope, record)?;
        let attachment_id = if let Some(receipt) = &attempt.checkpoint.receipt {
            Some(
                self.read_receipt_effect(bearer, snapshot, attempt, receipt)
                    .await?
                    .ok_or(ExpenseError::ReceiptMismatch)?,
            )
        } else {
            None
        };
        if attempt.exact_record(&record.data.data, attachment_id)? != id {
            return Err(ExpenseError::MismatchedReadback);
        }
        Ok(Scoped {
            data: Some(id),
            scope: snapshot.scope,
        })
    }
}

fn find_request_record<'a>(
    rows: &'a [Value],
    organization_id: u64,
    company_id: u64,
    request_id: &str,
) -> Result<Option<&'a Value>, ExpenseError> {
    let mut matched = None;
    for row in rows {
        let key = option_value(required_field(row, "clientRequestId", "client_request_id")?)?;
        let Some(key) = key else { continue };
        if key.as_str().ok_or(ExpenseError::UnavailableReadback)? != request_id {
            continue;
        }
        if matched.is_some() {
            return Err(ExpenseError::AmbiguousReadback);
        }
        if required_id(row, "organizationId", "organization_id")? != organization_id
            || required_id(row, "companyId", "company_id")? != company_id
        {
            return Err(ExpenseError::WrongScope);
        }
        matched = Some(row);
    }
    Ok(matched)
}

fn exact_attachment(row: &Value, attachment_id: Option<u64>) -> Result<bool, ExpenseError> {
    use crate::wire::option_id;

    let ids = required_field(row, "attachmentIds", "attachment_ids")?
        .as_array()
        .ok_or(ExpenseError::UnavailableReadback)?;
    match (attachment_id, ids.as_slice()) {
        (None, []) => Ok(true),
        (Some(expected), [id]) => Ok(option_id(id)? == Some(expected)),
        _ => Ok(false),
    }
}

fn check_checkpoint_scope(
    checkpoint: &ExpenseCheckpoint,
    snapshot: &SessionSnapshot,
) -> Result<(), ExpenseError> {
    if checkpoint.actor_identity != snapshot.identity_hex
        || checkpoint.organization_id != snapshot.organization_id
        || Some(checkpoint.company_id) != snapshot.active_company_id
    {
        return Err(ExpenseError::WrongScope);
    }
    Ok(())
}

fn checked_decimal(input: &str) -> Option<f64> {
    let input = input.trim();
    let (whole, fractional) = input.split_once('.').unwrap_or((input, ""));
    // Keep input within reliable decimal precision of the server's f64 wire contract.
    if whole.is_empty()
        || whole.len() + fractional.len() > 15
        || fractional.len() > 6
        || (input.contains('.') && fractional.is_empty())
        || !whole
            .bytes()
            .chain(fractional.bytes())
            .all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    input.parse::<f64>().ok()
}

fn scoped_parameters(snapshot: &SessionSnapshot, company_id: u64) -> [(&'static str, String); 2] {
    [
        ("organizationId", snapshot.organization_id.to_string()),
        ("companyId", company_id.to_string()),
    ]
}

fn selected_currency(
    options: &ExpenseOptions,
    input: &StandardExpenseInput,
) -> Result<u64, ExpenseError> {
    if !options
        .employees
        .iter()
        .any(|option| option.id == input.employee_id)
    {
        return Err(ExpenseError::UnavailableChoice);
    }
    options
        .pricelists
        .iter()
        .find(|option| option.id == input.pricelist_id)
        .map(|option| option.currency_id)
        .ok_or(ExpenseError::UnavailableChoice)
}

pub(crate) fn row_in_company(row: &Value, org: u64, company: u64) -> Result<bool, ClientError> {
    Ok(
        row_id(row, "organizationId", "organization_id")? == Some(org)
            && row_id(row, "companyId", "company_id")? == Some(company),
    )
}

fn expense_row(row: &Value) -> Result<ExpenseRow, ClientError> {
    Ok(ExpenseRow {
        id: row_id(row, "id", "id")?.ok_or(ClientError::InvalidResponse)?,
        name: text(row, "name", "name")?,
        date_micros: aliased(row, "date", "date")?.and_then(timestamp_micros),
        unit_amount: display_amount(row, "unitAmount", "unit_amount")?,
        quantity: display_amount(row, "quantity", "quantity")?,
        total_amount: display_amount(row, "totalAmount", "total_amount")?,
        currency_id: row_id(row, "currencyId", "currency_id")?,
        currency_code: None,
        state: aliased(row, "state", "state")?
            .and_then(enum_tag)
            .map(str::to_owned),
    })
}

pub(crate) fn display_amount(
    row: &Value,
    camel: &str,
    snake: &str,
) -> Result<Option<String>, ClientError> {
    let Some(value) = aliased(row, camel, snake)? else {
        return Ok(None);
    };
    match option_value(value).map_err(|_| ClientError::InvalidResponse)? {
        None => Ok(None),
        Some(Value::Number(amount)) => Ok(Some(amount.to_string())),
        Some(Value::String(amount))
            if serde_json::from_str::<serde_json::Number>(amount).is_ok() =>
        {
            Ok(Some(amount.clone()))
        }
        _ => Err(ClientError::InvalidResponse),
    }
}

fn text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    Ok(aliased(row, camel, snake)?
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned))
}

fn required_id(row: &Value, camel: &str, snake: &str) -> Result<u64, ExpenseError> {
    row_id(row, camel, snake)?.ok_or(ExpenseError::UnavailableReadback)
}

fn required_field<'a>(row: &'a Value, camel: &str, snake: &str) -> Result<&'a Value, ExpenseError> {
    aliased(row, camel, snake)?.ok_or(ExpenseError::UnavailableReadback)
}

fn required_text<'a>(row: &'a Value, camel: &str, snake: &str) -> Result<&'a str, ExpenseError> {
    option_value(required_field(row, camel, snake)?)?
        .and_then(Value::as_str)
        .ok_or(ExpenseError::UnavailableReadback)
}

fn empty_array(row: &Value, camel: &str, snake: &str) -> Result<bool, ExpenseError> {
    Ok(required_field(row, camel, snake)?
        .as_array()
        .is_some_and(Vec::is_empty))
}

pub(crate) fn option_value(value: &Value) -> Result<Option<&Value>, ExpenseError> {
    if value.is_null() {
        return Ok(None);
    }
    if let Some(object) = value.as_object()
        && object.len() == 1
    {
        if let Some(unit) = object.get("none").or_else(|| object.get("None")) {
            return if unit.as_array().is_some_and(Vec::is_empty) {
                Ok(None)
            } else {
                Err(ExpenseError::UnavailableReadback)
            };
        }
        if let Some(inner) = object.get("some").or_else(|| object.get("Some")) {
            return if let Some(items) = inner.as_array() {
                match items.as_slice() {
                    [item] if !item.is_null() => Ok(Some(item)),
                    _ => Err(ExpenseError::UnavailableReadback),
                }
            } else if inner.is_null() {
                Err(ExpenseError::UnavailableReadback)
            } else {
                Ok(Some(inner))
            };
        }
    }
    Ok(Some(value))
}

pub(crate) fn timestamp_micros(value: &Value) -> Option<i64> {
    let micros = value
        .get("__timestamp_micros_since_unix_epoch__")
        .or_else(|| value.get("microsSinceUnixEpoch"))
        .unwrap_or(value);
    micros.as_i64().or_else(|| micros.as_str()?.parse().ok())
}

pub(crate) fn enum_tag(value: &Value) -> Option<&str> {
    if let Some(tag) = value.as_str() {
        return Some(tag);
    }
    let object = value.as_object()?;
    if let Some(tag) = object.get("tag").and_then(Value::as_str) {
        return Some(tag);
    }
    let (tag, payload) = object.iter().next()?;
    (object.len() == 1 && payload.as_array().is_some_and(Vec::is_empty)).then_some(tag.as_str())
}
