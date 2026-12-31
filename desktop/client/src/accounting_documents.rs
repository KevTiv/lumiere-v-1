//! Company-scoped customer invoices and vendor bills.

use std::collections::HashSet;

use chrono::{DateTime, NaiveDate};
use serde::Deserialize;
use serde_json::Value;

use crate::expenses::{display_amount, enum_tag, option_value, row_in_company, timestamp_micros};
use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scoped};

const MOVES: &str = "/api/query/account-moves";
const RELATION_LIMIT: usize = 20;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AccountingDocumentKind {
    CustomerInvoice,
    VendorBill,
}

#[derive(Clone, Debug)]
pub struct AccountingDocument {
    pub id: u64,
    pub company_id: u64,
    pub kind: AccountingDocumentKind,
    pub name: Option<String>,
    pub date: Option<String>,
    pub invoice_date: Option<String>,
    pub due_date: Option<String>,
    pub partner_id: Option<u64>,
    pub partner_name: Option<String>,
    pub currency_id: Option<u64>,
    pub currency_code: Option<String>,
    pub amount_untaxed: Option<String>,
    pub amount_tax: Option<String>,
    pub amount_total: Option<String>,
    pub amount_residual: Option<String>,
    pub state: Option<String>,
    pub payment_state: Option<String>,
}

#[derive(Clone, Debug)]
pub struct AccountingDocumentDetail {
    pub document: AccountingDocument,
    /// Absent when the complete relation or its commercial classification is unavailable.
    pub lines: Option<Vec<AccountingDocumentLine>>,
}

#[derive(Clone, Debug)]
pub struct AccountingDocumentLine {
    pub id: u64,
    pub description: Option<String>,
    pub quantity: Option<String>,
    pub unit_price: Option<String>,
    pub discount: Option<String>,
    pub amount: Option<String>,
}

#[derive(Deserialize)]
struct DetailWire {
    data: Value,
    #[serde(default)]
    relations: DetailRelations,
}

#[derive(Deserialize, Default)]
struct DetailRelations {
    lines: Option<Vec<Value>>,
}

impl DesktopClient {
    pub async fn read_accounting_documents(
        &self,
        kind: AccountingDocumentKind,
    ) -> Result<Scoped<Vec<AccountingDocument>>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let parameters = [
            ("organizationId", organization_id.to_string()),
            ("companyId", company_id.to_string()),
        ];
        let result = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(&bearer, MOVES, &parameters),
            self.currency_codes(&bearer, organization_id, company_id),
        )
        .and_then(|(Data { data: rows }, currencies)| {
            let mut ids = HashSet::new();
            let mut documents = Vec::new();
            for row in rows {
                if !row_in_company(&row, organization_id, company_id)? {
                    continue;
                }
                let id = exact_id(&row, "id", "id")?;
                if !ids.insert(id) {
                    return Err(ClientError::InvalidResponse);
                }
                if move_kind(&row)? != Some(kind) {
                    continue;
                }
                let mut document = document(&row, id, company_id, kind)?;
                if document.currency_code.is_none() {
                    document.currency_code = document
                        .currency_id
                        .and_then(|id| currencies.get(&id).cloned());
                }
                documents.push(document);
            }
            documents.sort_unstable_by(|a, b| {
                let left = a.invoice_date.as_ref().or(a.date.as_ref());
                let right = b.invoice_date.as_ref().or(b.date.as_ref());
                (right, b.id).cmp(&(left, a.id))
            });
            Ok(documents)
        });
        self.finish_read(session.scope, result)
    }

    pub async fn read_accounting_document(
        &self,
        kind: AccountingDocumentKind,
        id: u64,
    ) -> Result<Scoped<AccountingDocumentDetail>, ClientError> {
        self.read_exact_accounting_document(Some(kind), id).await
    }

    /// Resolve the shared invoice URL against the current company's exact record.
    pub async fn read_linked_accounting_document(
        &self,
        id: u64,
    ) -> Result<Scoped<AccountingDocumentDetail>, ClientError> {
        self.read_exact_accounting_document(None, id).await
    }

    async fn read_exact_accounting_document(
        &self,
        expected_kind: Option<AccountingDocumentKind>,
        id: u64,
    ) -> Result<Scoped<AccountingDocumentDetail>, ClientError> {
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
        let result = self
            .get::<DetailWire>(
                &bearer,
                &format!("/api/authoritative/account-moves/{id}"),
                &parameters,
            )
            .await
            .and_then(|detail| {
                if exact_id(&detail.data, "id", "id")? != id
                    || !row_in_company(&detail.data, organization_id, company_id)?
                {
                    return Err(ClientError::InvalidResponse);
                }
                let kind = move_kind(&detail.data)?
                    .filter(|kind| expected_kind.is_none_or(|expected| expected == *kind))
                    .ok_or(ClientError::Http(404))?;
                Ok(AccountingDocumentDetail {
                    document: document(&detail.data, id, company_id, kind)?,
                    lines: commercial_lines(
                        detail.relations.lines.as_deref(),
                        organization_id,
                        company_id,
                        id,
                    )?,
                })
            });
        self.finish_read(session.scope, result)
    }
}

fn document(
    row: &Value,
    id: u64,
    company_id: u64,
    kind: AccountingDocumentKind,
) -> Result<AccountingDocument, ClientError> {
    Ok(AccountingDocument {
        id,
        company_id,
        kind,
        name: text(row, "name", "name")?,
        date: date(row, "date", "date")?,
        invoice_date: date(row, "invoiceDate", "invoice_date")?,
        due_date: date(row, "invoiceDateDue", "invoice_date_due")?,
        partner_id: row_id(row, "partnerId", "partner_id")?,
        partner_name: text(
            row,
            "invoicePartnerDisplayName",
            "invoice_partner_display_name",
        )?,
        currency_id: row_id(row, "currencyId", "currency_id")?,
        currency_code: text(row, "currencyCode", "currency_code")?
            .filter(|code| code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_alphabetic())),
        amount_untaxed: display_amount(row, "amountUntaxed", "amount_untaxed")?,
        amount_tax: display_amount(row, "amountTax", "amount_tax")?,
        amount_total: display_amount(row, "amountTotal", "amount_total")?,
        amount_residual: display_amount(row, "amountResidual", "amount_residual")?,
        state: row.get("state").and_then(enum_tag).map(str::to_owned),
        payment_state: aliased(row, "paymentState", "payment_state")?
            .and_then(enum_tag)
            .map(str::to_owned),
    })
}

fn move_kind(row: &Value) -> Result<Option<AccountingDocumentKind>, ClientError> {
    let Some(value) = aliased(row, "moveType", "move_type")? else {
        return Ok(None);
    };
    let tag = match value {
        Value::String(tag) => Some(tag.as_str()),
        Value::Object(object)
            if object
                .keys()
                .all(|key| matches!(key.as_str(), "tag" | "value")) =>
        {
            object.get("tag").and_then(Value::as_str)
        }
        Value::Object(object) if object.len() == 1 => {
            object.iter().next().and_then(|(tag, payload)| {
                (payload.as_array().is_some_and(Vec::is_empty)
                    || payload.as_object().is_some_and(serde_json::Map::is_empty))
                .then_some(tag.as_str())
            })
        }
        _ => None,
    };
    Ok(match tag {
        Some("OutInvoice" | "outInvoice" | "out_invoice") => {
            Some(AccountingDocumentKind::CustomerInvoice)
        }
        Some("InInvoice" | "inInvoice" | "in_invoice") => Some(AccountingDocumentKind::VendorBill),
        _ => None,
    })
}

fn commercial_lines(
    rows: Option<&[Value]>,
    organization_id: u64,
    company_id: u64,
    move_id: u64,
) -> Result<Option<Vec<AccountingDocumentLine>>, ClientError> {
    let Some(rows) = rows else {
        return Ok(None);
    };
    if rows.len() > RELATION_LIMIT {
        return Err(ClientError::InvalidResponse);
    }

    let mut ids = HashSet::new();
    let mut lines = Vec::new();
    let mut unavailable = false;
    for row in rows {
        let id = exact_id(row, "id", "id")?;
        if !ids.insert(id)
            || row_id(row, "moveId", "move_id")? != Some(move_id)
            || !row_in_company(row, organization_id, company_id)?
        {
            return Err(ClientError::InvalidResponse);
        }
        match is_commercial(row)? {
            Some(false) => continue,
            None => {
                unavailable = true;
                continue;
            }
            Some(true) => {}
        }
        let sequence = row
            .get("sequence")
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok()))
            .unwrap_or_default();
        lines.push((
            sequence,
            AccountingDocumentLine {
                id,
                description: text(row, "name", "name")?,
                quantity: display_amount(row, "quantity", "quantity")?,
                unit_price: display_amount(row, "priceUnit", "price_unit")?,
                discount: display_amount(row, "discount", "discount")?,
                amount: display_amount(row, "priceSubtotal", "price_subtotal")?,
            },
        ));
    }
    if unavailable {
        return Ok(None);
    }
    lines.sort_unstable_by_key(|(sequence, line)| (*sequence, line.id));
    Ok(Some(lines.into_iter().map(|(_, line)| line).collect()))
}

fn is_commercial(row: &Value) -> Result<Option<bool>, ClientError> {
    let excluded =
        aliased(row, "excludeFromInvoiceTab", "exclude_from_invoice_tab")?.and_then(Value::as_bool);
    if excluded == Some(true) {
        return Ok(Some(false));
    }
    let display = aliased(row, "displayType", "display_type")?;
    let display_type = display
        .map(|value| option_value(value))
        .transpose()
        .map_err(|_| ClientError::InvalidResponse)?
        .flatten();
    let tax = aliased(row, "taxLineId", "tax_line_id")?;
    if row_id(row, "taxLineId", "tax_line_id")?.is_some()
        || display_type
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
    {
        return Ok(Some(false));
    }

    // Only classify a line as an invoice item when all three markers are present
    // and prove it. A field projection can withhold the evidence.
    Ok((excluded == Some(false)
        && tax.is_some()
        && display.is_some()
        && display_type.is_none_or(Value::is_string))
    .then_some(true))
}

fn exact_id(row: &Value, camel: &str, snake: &str) -> Result<u64, ClientError> {
    row_id(row, camel, snake)?.ok_or(ClientError::InvalidResponse)
}

fn text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    let Some(value) = aliased(row, camel, snake)? else {
        return Ok(None);
    };
    let value = option_value(value).map_err(|_| ClientError::InvalidResponse)?;
    match value {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        _ => Err(ClientError::InvalidResponse),
    }
}

fn date(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    let Some(value) = aliased(row, camel, snake)? else {
        return Ok(None);
    };
    let Some(value) = option_value(value).map_err(|_| ClientError::InvalidResponse)? else {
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
