//! Company-scoped accounting payments and their authorized allocation evidence.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use serde::Deserialize;
use serde_json::Value;

use crate::expenses::{display_amount, enum_tag, option_value, row_in_company, timestamp_micros};
use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scoped};

const PAYMENTS_QUERY: &str = "/api/query/account-payments";
const RELATION_LIMIT: usize = 20;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaymentStatus {
    Draft,
    Posted,
    Cancelled,
}

impl PaymentStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Draft => "Draft",
            Self::Posted => "Posted",
            Self::Cancelled => "Cancelled",
        }
    }
}

#[derive(Clone, Debug)]
pub struct AccountingPayment {
    pub id: u64,
    pub name: Option<String>,
    pub reference: Option<String>,
    pub amount: Option<String>,
    pub date: Option<String>,
    pub status: Option<PaymentStatus>,
    pub partner_id: Option<u64>,
    pub partner_label: Option<String>,
    pub journal_id: Option<u64>,
    pub journal_label: Option<String>,
    pub currency_id: Option<u64>,
    pub currency_label: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct AccountingPayments {
    pub records: Vec<AccountingPayment>,
    pub scope_withheld: bool,
}

#[derive(Clone, Debug)]
pub struct AccountingPaymentDetail {
    pub payment: AccountingPayment,
    /// Omitted if the server withheld the relation or a child could not prove scope.
    pub allocations: Option<Vec<PaymentAllocation>>,
}

#[derive(Clone, Debug)]
pub struct PaymentAllocation {
    pub id: u64,
    pub transaction_id: Option<u64>,
    pub move_line_id: Option<u64>,
    pub amount: Option<String>,
    pub currency_id: Option<u64>,
    pub currency_label: Option<String>,
    pub residual_before: Option<String>,
    pub residual_after: Option<String>,
    pub write_off_amount: Option<String>,
    pub reversal: Option<bool>,
}

#[derive(Deserialize)]
struct DetailWire {
    data: Value,
    #[serde(default)]
    relations: DetailRelations,
}

#[derive(Deserialize, Default)]
struct DetailRelations {
    allocations: Option<Vec<Value>>,
}

#[derive(Clone, Copy)]
enum Reference {
    Partner,
    Journal,
    Currency,
}

#[derive(Default)]
struct PaymentLabels {
    partners: HashMap<u64, String>,
    journals: HashMap<u64, String>,
    currencies: HashMap<u64, String>,
}

impl DesktopClient {
    pub async fn read_accounting_payments(
        &self,
    ) -> Result<Scoped<AccountingPayments>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let parameters = [
            ("organizationId", organization_id.to_string()),
            ("companyId", company_id.to_string()),
        ];
        let result = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(&bearer, PAYMENTS_QUERY, &parameters),
            self.payment_labels(&bearer, organization_id, company_id),
        )
        .and_then(|(response, labels)| {
            decode_list(response.data, organization_id, company_id, &labels)
        });
        self.finish_read(session.scope, result)
    }

    pub async fn read_accounting_payment(
        &self,
        id: u64,
    ) -> Result<Scoped<AccountingPaymentDetail>, ClientError> {
        if id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let parameters = [
            ("companyId", company_id.to_string()),
            ("includeRelations", "true".into()),
        ];
        let path = format!("/api/authoritative/account-payments/{id}");
        let result = tokio::try_join!(
            self.get::<DetailWire>(&bearer, &path, &parameters),
            self.payment_labels(&bearer, organization_id, company_id),
        )
        .and_then(|(response, labels)| {
            decode_detail(response, organization_id, company_id, id, &labels)
        });
        self.finish_read(session.scope, result)
    }

    async fn payment_labels(
        &self,
        bearer: &str,
        organization_id: u64,
        company_id: u64,
    ) -> Result<PaymentLabels, ClientError> {
        let parameters = [
            ("organizationId", organization_id.to_string()),
            ("companyId", company_id.to_string()),
        ];
        // The authorized resource queries enforce each lookup's own field mask.
        let (contacts, journals, currencies) = tokio::try_join!(
            self.reference_rows::<Value>(bearer, "/api/query/contacts", &parameters),
            self.reference_rows::<Value>(bearer, "/api/query/account-journals", &parameters),
            self.reference_rows::<Value>(bearer, "/api/query/currencies", &parameters),
        )?;
        Ok(PaymentLabels {
            partners: reference_labels(contacts, Reference::Partner, organization_id, company_id),
            journals: reference_labels(journals, Reference::Journal, organization_id, company_id),
            currencies: reference_labels(
                currencies,
                Reference::Currency,
                organization_id,
                company_id,
            ),
        })
    }
}

fn decode_list(
    rows: Vec<Value>,
    organization_id: u64,
    company_id: u64,
    labels: &PaymentLabels,
) -> Result<AccountingPayments, ClientError> {
    let mut snapshot = AccountingPayments::default();
    let mut ids = HashSet::new();
    for row in rows {
        let organization = row_id(&row, "organizationId", "organization_id")?;
        let company = row_id(&row, "companyId", "company_id")?;
        if organization.is_some_and(|id| id != organization_id) {
            return Err(ClientError::InvalidResponse);
        }
        if company.is_some_and(|id| id != company_id) {
            continue;
        }
        let id = row_id(&row, "id", "id")?;
        let (Some(_), Some(_), Some(id)) = (organization, company, id) else {
            snapshot.scope_withheld = true;
            continue;
        };
        if id == 0 || !ids.insert(id) {
            return Err(ClientError::InvalidResponse);
        }
        snapshot.records.push(payment(&row, id, labels)?);
    }
    snapshot
        .records
        .sort_unstable_by(|a, b| (&b.date, b.id).cmp(&(&a.date, a.id)));
    Ok(snapshot)
}

fn decode_detail(
    response: DetailWire,
    organization_id: u64,
    company_id: u64,
    id: u64,
    labels: &PaymentLabels,
) -> Result<AccountingPaymentDetail, ClientError> {
    if row_id(&response.data, "id", "id")? != Some(id)
        || !row_in_company(&response.data, organization_id, company_id)?
    {
        return Err(ClientError::InvalidResponse);
    }
    Ok(AccountingPaymentDetail {
        payment: payment(&response.data, id, labels)?,
        allocations: response.relations.allocations.and_then(|rows| {
            decode_allocations(rows, organization_id, company_id, id, labels).ok()
        }),
    })
}

fn payment(row: &Value, id: u64, labels: &PaymentLabels) -> Result<AccountingPayment, ClientError> {
    let partner_id = row_id(row, "partnerId", "partner_id")?;
    let journal_id = row_id(row, "journalId", "journal_id")?;
    let currency_id = row_id(row, "currencyId", "currency_id")?;
    Ok(AccountingPayment {
        id,
        name: text(row, "name", "name")?,
        reference: text(row, "ref", "ref_")?,
        amount: display_amount(row, "amount", "amount")?,
        date: date(row)?,
        status: field(row, "state", "state")?
            .and_then(enum_tag)
            .and_then(|state| match state {
                "NotPaid" | "notPaid" | "not_paid" => Some(PaymentStatus::Draft),
                "Paid" | "paid" => Some(PaymentStatus::Posted),
                "Reversed" | "reversed" => Some(PaymentStatus::Cancelled),
                _ => None,
            }),
        partner_id,
        partner_label: partner_id.and_then(|id| labels.partners.get(&id).cloned()),
        journal_id,
        journal_label: journal_id.and_then(|id| labels.journals.get(&id).cloned()),
        currency_id,
        currency_label: currency_label(row, currency_id, labels)?,
    })
}

fn decode_allocations(
    rows: Vec<Value>,
    organization_id: u64,
    company_id: u64,
    payment_id: u64,
    labels: &PaymentLabels,
) -> Result<Vec<PaymentAllocation>, ClientError> {
    if rows.len() > RELATION_LIMIT {
        return Err(ClientError::InvalidResponse);
    }
    let mut ids = HashSet::new();
    rows.into_iter()
        .map(|row| {
            let id = row_id(&row, "id", "id")?
                .filter(|id| *id != 0 && ids.insert(*id))
                .ok_or(ClientError::InvalidResponse)?;
            if !row_in_company(&row, organization_id, company_id)?
                || row_id(&row, "accountPaymentId", "account_payment_id")? != Some(payment_id)
            {
                return Err(ClientError::InvalidResponse);
            }
            let currency_id = row_id(&row, "currencyId", "currency_id")?;
            Ok(PaymentAllocation {
                id,
                transaction_id: row_id(&row, "paymentTransactionId", "payment_transaction_id")?,
                move_line_id: row_id(&row, "allocatedMoveLineId", "allocated_move_line_id")?,
                amount: display_amount(&row, "allocatedAmount", "allocated_amount")?,
                currency_id,
                currency_label: currency_label(&row, currency_id, labels)?,
                residual_before: display_amount(&row, "residualBefore", "residual_before")?,
                residual_after: display_amount(&row, "residualAfter", "residual_after")?,
                write_off_amount: display_amount(&row, "writeOffAmount", "write_off_amount")?,
                reversal: field(&row, "isReversal", "is_reversal")?.and_then(Value::as_bool),
            })
        })
        .collect()
}

fn currency_label(
    row: &Value,
    currency_id: Option<u64>,
    labels: &PaymentLabels,
) -> Result<Option<String>, ClientError> {
    let Some(id) = currency_id else {
        return Ok(None);
    };
    if let Some(label) = labels.currencies.get(&id) {
        return Ok(Some(label.clone()));
    }
    Ok(text(row, "currencyCode", "currency_code")?
        .filter(|code| code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_alphabetic())))
}

fn reference_labels(
    rows: Vec<Value>,
    kind: Reference,
    organization_id: u64,
    company_id: u64,
) -> HashMap<u64, String> {
    let mut labels = HashMap::new();
    let mut seen_ids = HashSet::new();
    for row in rows {
        let id = row_id(&row, "id", "id").ok().flatten();
        let Some(id) = id.filter(|id| *id > 0) else {
            continue;
        };
        if row_id(&row, "organizationId", "organization_id") != Ok(Some(organization_id))
            || !reference_company_matches(&row, kind, company_id)
        {
            continue;
        }
        if !seen_ids.insert(id) {
            labels.remove(&id);
            continue;
        }
        if let Ok(Some(label)) = reference_label(&row, kind) {
            labels.insert(id, label);
        }
    }
    labels
}

fn reference_company_matches(row: &Value, kind: Reference, company_id: u64) -> bool {
    let projected_company = aliased(row, "companyId", "company_id");
    match (kind, projected_company) {
        (_, Ok(Some(_))) if row_id(row, "companyId", "company_id") == Ok(Some(company_id)) => true,
        (Reference::Partner, Ok(Some(_))) => row_id(row, "companyId", "company_id") == Ok(None),
        // Currencies are organization-scoped and have no company field.
        (Reference::Currency, Ok(None)) => true,
        _ => false,
    }
}

fn reference_label(row: &Value, kind: Reference) -> Result<Option<String>, ClientError> {
    let name = text(row, "name", "name")?;
    match kind {
        Reference::Partner => Ok(text(row, "displayName", "display_name")?.or(name)),
        Reference::Journal => {
            let code = text(row, "code", "code")?;
            Ok(match (code, name) {
                (Some(code), Some(name)) => Some(format!("{code} {name}")),
                (code, name) => code.or(name),
            })
        }
        Reference::Currency => Ok(name
            .or(text(row, "code", "code")?)
            .or(text(row, "symbol", "symbol")?)),
    }
}

fn field<'a>(row: &'a Value, camel: &str, snake: &str) -> Result<Option<&'a Value>, ClientError> {
    let Some(value) = aliased(row, camel, snake)? else {
        return Ok(None);
    };
    option_value(value).map_err(|_| ClientError::InvalidResponse)
}

fn text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    Ok(field(row, camel, snake)?
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned))
}

fn date(row: &Value) -> Result<Option<String>, ClientError> {
    let Some(value) = field(row, "date", "date")? else {
        return Ok(None);
    };
    if let Some(text) = value.as_str() {
        if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
            return Ok(Some(date.to_string()));
        }
        if let Ok(timestamp) = DateTime::parse_from_rfc3339(text) {
            return Ok(Some(timestamp.to_utc().date_naive().to_string()));
        }
    }
    timestamp_micros(value)
        .and_then(DateTime::from_timestamp_micros)
        .map(|timestamp| Some(timestamp.date_naive().to_string()))
        .ok_or(ClientError::InvalidResponse)
}
