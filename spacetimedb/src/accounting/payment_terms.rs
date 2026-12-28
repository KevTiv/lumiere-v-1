/// Payment Terms — AccountPaymentTerm & AccountPaymentTermLine
///
/// Backs the `payment_term_id` foreign key on SaleOrder, PurchaseOrder, and AccountMove.
use crate::core::business_changes::write_business_audit;
use chrono::{DateTime, Datelike, Days, Months, NaiveDate, Utc};
use spacetimedb::{reducer, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::helpers::{check_permission, AuditLogParams};
use crate::types::PaymentTermValue;

// ── Tables ────────────────────────────────────────────────────────────────────

/// Payment Term — Defines how a payment is split over time (e.g. "30 days net", "50% now 50% in 30 days").
#[spacetimedb::table(
    accessor = account_payment_term,
    public,
    index(accessor = payment_term_by_org, btree(columns = [organization_id]))
)]
pub struct AccountPaymentTerm {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub note: Option<String>,
    pub is_active: bool,
    pub created_at: Timestamp,
}

/// Payment Term Line — One installment within a payment term.
/// A term like "50% now, 50% in 30 days" has two lines.
#[spacetimedb::table(
    accessor = account_payment_term_line,
    public,
    index(accessor = payment_term_line_by_term, btree(columns = [payment_term_id])),
    index(accessor = payment_term_line_by_org, btree(columns = [organization_id]))
)]
pub struct AccountPaymentTermLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub payment_term_id: u64, // FK → AccountPaymentTerm
    /// Denormalized from the parent term at write time — lets subscriptions
    /// scope this table directly (SpacetimeDB subscription SQL has no
    /// subquery/join support to derive it from payment_term_id at read time).
    pub organization_id: u64,
    pub value: PaymentTermValue,       // Balance | Percent | Fixed
    pub value_amount: f64, // 0.0 for Balance, percentage for Percent, fixed amount for Fixed
    pub days: u32,         // Days from invoice date
    pub months: u32,       // Months from invoice date (added to days)
    pub days_after_end_of_month: bool, // Compute from end of month instead of invoice date
    pub sequence: u32,     // Display/processing order
}

// ── Params ────────────────────────────────────────────────────────────────────

#[derive(SpacetimeType)]
pub struct CreatePaymentTermParams {
    pub name: String,
    pub note: Option<String>,
}

#[derive(SpacetimeType)]
pub struct CreatePaymentTermLineParams {
    pub payment_term_id: u64,
    pub value: PaymentTermValue,
    pub value_amount: f64,
    pub days: u32,
    pub months: u32,
    pub days_after_end_of_month: bool,
    pub sequence: u32,
}

// ── Reducers: Payment Terms ───────────────────────────────────────────────────

#[reducer]
pub fn create_payment_term(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentTermParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "create")?;
    if params.name.is_empty() {
        return Err("Payment term name cannot be empty".to_string());
    }
    let term = ctx.db.account_payment_term().insert(AccountPaymentTerm {
        id: 0,
        organization_id,
        name: params.name,
        note: params.note,
        is_active: true,
        created_at: ctx.timestamp,
    });
    write_business_audit(
        ctx,
        organization_id,
        "create_payment_term",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term",
            record_id: term.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn update_payment_term(
    ctx: &ReducerContext,
    organization_id: u64,
    term_id: u64,
    name: Option<String>,
    note: Option<String>,
    is_active: Option<bool>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "update")?;
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&term_id)
        .ok_or("Payment term not found")?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }

    let mut changed_fields = Vec::new();
    if name.is_some() {
        changed_fields.push("name".to_string());
    }
    if note.is_some() {
        changed_fields.push("note".to_string());
    }
    if is_active.is_some() {
        changed_fields.push("is_active".to_string());
    }

    let new_name = name.unwrap_or(term.name.clone());
    let new_note = note.or(term.note.clone());
    let new_is_active = is_active.unwrap_or(term.is_active);

    ctx.db
        .account_payment_term()
        .id()
        .update(AccountPaymentTerm {
            name: new_name.clone(),
            note: new_note.clone(),
            is_active: new_is_active,
            ..term
        });

    write_business_audit(
        ctx,
        organization_id,
        "update_payment_term",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term",
            record_id: term_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "name": term.name,
                    "note": term.note,
                    "is_active": term.is_active,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "name": new_name,
                    "note": new_note,
                    "is_active": new_is_active,
                })
                .to_string(),
            ),
            changed_fields,
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn delete_payment_term(
    ctx: &ReducerContext,
    organization_id: u64,
    term_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "delete")?;
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&term_id)
        .ok_or("Payment term not found")?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }

    write_business_audit(
        ctx,
        organization_id,
        "delete_payment_term",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term",
            record_id: term_id,
            action: "DELETE",
            old_values: Some(
                serde_json::json!({
                    "name": term.name,
                    "note": term.note,
                    "is_active": term.is_active,
                })
                .to_string(),
            ),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    ctx.db.account_payment_term().id().delete(&term_id);
    // Cascade: delete all lines
    let line_ids: Vec<u64> = ctx
        .db
        .account_payment_term_line()
        .payment_term_line_by_term()
        .filter(&term_id)
        .map(|l| l.id)
        .collect();
    for lid in line_ids {
        ctx.db.account_payment_term_line().id().delete(&lid);
    }
    Ok(())
}

// ── Reducers: Payment Term Lines ──────────────────────────────────────────────

#[reducer]
pub fn create_payment_term_line(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentTermLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "update")?;
    // Verify the term exists and belongs to this org
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&params.payment_term_id)
        .ok_or("Payment term not found")?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }
    let line = ctx
        .db
        .account_payment_term_line()
        .insert(AccountPaymentTermLine {
            id: 0,
            payment_term_id: params.payment_term_id,
            organization_id: term.organization_id,
            value: params.value,
            value_amount: params.value_amount,
            days: params.days,
            months: params.months,
            days_after_end_of_month: params.days_after_end_of_month,
            sequence: params.sequence,
        });

    write_business_audit(
        ctx,
        organization_id,
        "create_payment_term_line",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term_line",
            record_id: line.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "payment_term_id": line.payment_term_id,
                    "value": format!("{:?}", line.value),
                    "value_amount": line.value_amount,
                    "days": line.days,
                    "sequence": line.sequence,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "payment_term_id".to_string(),
                "value".to_string(),
                "value_amount".to_string(),
                "days".to_string(),
                "sequence".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn update_payment_term_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    value: Option<PaymentTermValue>,
    value_amount: Option<f64>,
    days: Option<u32>,
    months: Option<u32>,
    days_after_end_of_month: Option<bool>,
    sequence: Option<u32>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "update")?;
    let line = ctx
        .db
        .account_payment_term_line()
        .id()
        .find(&line_id)
        .ok_or("Payment term line not found")?;
    // Verify org ownership via parent term
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&line.payment_term_id)
        .ok_or("Parent payment term not found")?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }

    let mut changed_fields = Vec::new();
    if value.is_some() {
        changed_fields.push("value".to_string());
    }
    if value_amount.is_some() {
        changed_fields.push("value_amount".to_string());
    }
    if days.is_some() {
        changed_fields.push("days".to_string());
    }
    if months.is_some() {
        changed_fields.push("months".to_string());
    }
    if days_after_end_of_month.is_some() {
        changed_fields.push("days_after_end_of_month".to_string());
    }
    if sequence.is_some() {
        changed_fields.push("sequence".to_string());
    }

    let new_value = value.unwrap_or(line.value.clone());
    let new_value_amount = value_amount.unwrap_or(line.value_amount);
    let new_days = days.unwrap_or(line.days);
    let new_months = months.unwrap_or(line.months);
    let new_days_after_end_of_month =
        days_after_end_of_month.unwrap_or(line.days_after_end_of_month);
    let new_sequence = sequence.unwrap_or(line.sequence);

    ctx.db
        .account_payment_term_line()
        .id()
        .update(AccountPaymentTermLine {
            value: new_value.clone(),
            value_amount: new_value_amount,
            days: new_days,
            months: new_months,
            days_after_end_of_month: new_days_after_end_of_month,
            sequence: new_sequence,
            ..line
        });

    write_business_audit(
        ctx,
        organization_id,
        "update_payment_term_line",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term_line",
            record_id: line_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "value": format!("{:?}", line.value),
                    "value_amount": line.value_amount,
                    "days": line.days,
                    "months": line.months,
                    "days_after_end_of_month": line.days_after_end_of_month,
                    "sequence": line.sequence,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "value": format!("{:?}", new_value),
                    "value_amount": new_value_amount,
                    "days": new_days,
                    "months": new_months,
                    "days_after_end_of_month": new_days_after_end_of_month,
                    "sequence": new_sequence,
                })
                .to_string(),
            ),
            changed_fields,
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn delete_payment_term_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_term", "update")?;
    let line = ctx
        .db
        .account_payment_term_line()
        .id()
        .find(&line_id)
        .ok_or("Payment term line not found")?;
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&line.payment_term_id)
        .ok_or("Parent payment term not found")?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }

    write_business_audit(
        ctx,
        organization_id,
        "delete_payment_term_line",
        AuditLogParams {
            company_id: None,
            table_name: "account_payment_term_line",
            record_id: line_id,
            action: "DELETE",
            old_values: Some(
                serde_json::json!({
                    "payment_term_id": line.payment_term_id,
                    "value": format!("{:?}", line.value),
                    "value_amount": line.value_amount,
                    "days": line.days,
                    "sequence": line.sequence,
                })
                .to_string(),
            ),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    ctx.db.account_payment_term_line().id().delete(&line_id);
    Ok(())
}

// ── Due Date Computation ──────────────────────────────────────────────────────

fn compute_line_due_datetime(
    anchor: DateTime<Utc>,
    months: u32,
    days: u32,
    days_after_end_of_month: bool,
) -> Result<DateTime<Utc>, String> {
    let mut dt = anchor
        .checked_add_months(Months::new(months))
        .ok_or_else(|| "payment term due date overflow".to_string())?;
    if days_after_end_of_month {
        let next_month_first = if dt.month() == 12 {
            NaiveDate::from_ymd_opt(dt.year() + 1, 1, 1)
        } else {
            NaiveDate::from_ymd_opt(dt.year(), dt.month() + 1, 1)
        }
        .ok_or_else(|| "payment term end-of-month date overflow".to_string())?;
        let end_of_month = next_month_first
            .pred_opt()
            .ok_or_else(|| "payment term end-of-month date underflow".to_string())?;
        dt = end_of_month.and_time(dt.time()).and_utc();
    }
    dt.checked_add_days(Days::new(u64::from(days)))
        .ok_or_else(|| "payment term due date overflow".to_string())
}

/// Compute the final maturity due date from `invoice_date` and payment term lines.
///
/// For each installment line, adds `months`, optionally advances to the end of that month
/// when `days_after_end_of_month` is true, then adds `days`. Returns the latest installment
/// due date across all lines, or `invoice_date` when no lines exist (immediate payment).
pub(crate) fn compute_due_date_from_lines(
    invoice_date: Timestamp,
    lines: &[AccountPaymentTermLine],
) -> Result<Timestamp, String> {
    if lines.is_empty() {
        return Ok(invoice_date);
    }
    let anchor = DateTime::<Utc>::from_timestamp_micros(invoice_date.to_micros_since_unix_epoch())
        .ok_or_else(|| "invoice date is out of range".to_string())?;
    let mut latest: Option<DateTime<Utc>> = None;
    for line in lines {
        let candidate = compute_line_due_datetime(
            anchor,
            line.months,
            line.days,
            line.days_after_end_of_month,
        )?;
        latest = Some(match latest {
            Some(current) if current >= candidate => current,
            _ => candidate,
        });
    }
    let final_due = latest.unwrap_or(anchor);
    Ok(Timestamp::from_micros_since_unix_epoch(
        final_due.timestamp_micros(),
    ))
}

/// Compute `invoice_date_due` for a manual invoice from `invoice_date` and an optional
/// `payment_term_id` (which must belong to `organization_id`). Falls back to `invoice_date`
/// when no term or no term lines exist.
pub(crate) fn compute_invoice_due_date(
    ctx: &ReducerContext,
    organization_id: u64,
    invoice_date: Timestamp,
    payment_term_id: Option<u64>,
) -> Result<Timestamp, String> {
    let Some(term_id) = payment_term_id else {
        return Ok(invoice_date);
    };
    let term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&term_id)
        .ok_or_else(|| "Payment term not found".to_string())?;
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }
    let lines: Vec<AccountPaymentTermLine> = ctx
        .db
        .account_payment_term_line()
        .payment_term_line_by_term()
        .filter(&term_id)
        .filter(|line| line.organization_id == organization_id)
        .collect();
    compute_due_date_from_lines(invoice_date, &lines)
}

/// Resolve `invoice_date_due` when generating an invoice/bill from an order.
///
/// Uses the order's `payment_term_id` when present in the same organization, falling back
/// to `invoice_date` if no payment term is attached or the referenced term was removed.
pub(crate) fn resolve_order_invoice_due_date(
    ctx: &ReducerContext,
    organization_id: u64,
    invoice_date: Timestamp,
    payment_term_id: Option<u64>,
) -> Result<Timestamp, String> {
    let Some(term_id) = payment_term_id else {
        return Ok(invoice_date);
    };
    let Some(term) = ctx.db.account_payment_term().id().find(&term_id) else {
        return Ok(invoice_date);
    };
    if term.organization_id != organization_id {
        return Err("Payment term belongs to a different organization".to_string());
    }
    let lines: Vec<AccountPaymentTermLine> = ctx
        .db
        .account_payment_term_line()
        .payment_term_line_by_term()
        .filter(&term_id)
        .filter(|line| line.organization_id == organization_id)
        .collect();
    compute_due_date_from_lines(invoice_date, &lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ts(iso: &str) -> Timestamp {
        let dt = DateTime::parse_from_rfc3339(iso).expect("valid RFC3339 timestamp");
        Timestamp::from_micros_since_unix_epoch(dt.timestamp_micros())
    }

    fn term_line(days: u32, months: u32, eom: bool, seq: u32) -> AccountPaymentTermLine {
        AccountPaymentTermLine {
            id: u64::from(seq),
            payment_term_id: 1,
            organization_id: 1,
            value: PaymentTermValue::Balance,
            value_amount: 0.0,
            days,
            months,
            days_after_end_of_month: eom,
            sequence: seq,
        }
    }

    #[test]
    fn empty_lines_default_to_invoice_date() {
        let invoice_date = ts("2026-04-10T00:00:00Z");
        assert_eq!(
            compute_due_date_from_lines(invoice_date, &[]).expect("compute"),
            invoice_date
        );
    }

    #[test]
    fn net_30_days_adds_exact_days() {
        let invoice_date = ts("2026-01-15T00:00:00Z");
        let lines = vec![term_line(30, 0, false, 1)];
        assert_eq!(
            compute_due_date_from_lines(invoice_date, &lines).expect("compute"),
            ts("2026-02-14T00:00:00Z")
        );
    }

    #[test]
    fn months_clamp_at_short_month_and_respect_leap_years() {
        let non_leap = ts("2026-01-31T00:00:00Z");
        let leap = ts("2024-01-31T00:00:00Z");
        let lines = vec![term_line(0, 1, false, 1)];
        assert_eq!(
            compute_due_date_from_lines(non_leap, &lines).expect("compute"),
            ts("2026-02-28T00:00:00Z")
        );
        assert_eq!(
            compute_due_date_from_lines(leap, &lines).expect("compute"),
            ts("2024-02-29T00:00:00Z")
        );
    }

    #[test]
    fn end_of_month_plus_days_rolls_correctly_across_year_boundary() {
        let jan = ts("2026-01-15T00:00:00Z");
        assert_eq!(
            compute_due_date_from_lines(jan, &[term_line(30, 0, true, 1)]).expect("compute"),
            ts("2026-03-02T00:00:00Z")
        );

        let dec = ts("2026-12-10T00:00:00Z");
        assert_eq!(
            compute_due_date_from_lines(dec, &[term_line(15, 0, true, 1)]).expect("compute"),
            ts("2027-01-15T00:00:00Z")
        );
    }

    #[test]
    fn multi_installment_term_uses_latest_maturity_date() {
        let invoice_date = ts("2026-03-01T00:00:00Z");
        let lines = vec![
            AccountPaymentTermLine {
                value: PaymentTermValue::Percent,
                value_amount: 50.0,
                ..term_line(0, 0, false, 1)
            },
            term_line(30, 0, false, 2),
        ];
        assert_eq!(
            compute_due_date_from_lines(invoice_date, &lines).expect("compute"),
            ts("2026-03-31T00:00:00Z")
        );
    }
}
