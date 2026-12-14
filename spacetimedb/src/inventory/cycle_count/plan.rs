//! Scope and scheduling rules for draft counts. Creating a plan never writes stock.
use super::{stock_count_sheet, stock_cycle_count, CreateCycleCountPlanParams, StockCycleCount};
use crate::core::organization::require_company_in_organization;
use crate::core::permissions::caller_delegated_company_scope;
use crate::core::reference::uom;
use crate::core::users::{find_user_profile_for_organization, user_organization};
use crate::inventory::product::product;
use crate::inventory::product_category::product_category;
use crate::inventory::quality::quality_team;
use crate::inventory::stock_correction::require_nonnegative_finite;
use crate::inventory::warehouse::stock_location;
use spacetimedb::{ReducerContext, Timestamp};
use std::collections::HashSet;

const DAY: i64 = 86_400_000_000;
const LAST_CALENDAR_DAY: i64 = 2_932_896; // 9999-12-31 UTC

fn day(ts: Timestamp) -> i64 {
    ts.to_micros_since_unix_epoch().div_euclid(DAY)
}

fn validate_fields(params: &CreateCycleCountPlanParams, today: i64) -> Result<(), String> {
    require_nonnegative_finite(params.tolerance_percentage, "percentage tolerance")?;
    require_nonnegative_finite(params.tolerance_value, "quantity tolerance")?;
    if params.tolerance_percentage > 100.0 {
        return Err("percentage tolerance cannot exceed 100".into());
    }
    if !matches!(
        params.frequency.as_str(),
        "manual" | "daily" | "weekly" | "monthly" | "quarterly" | "yearly"
    ) {
        return Err("unknown cycle count frequency".into());
    }
    if params.user_id.is_some() && params.team_id.is_some() {
        return Err("assign either a user or a quality team".into());
    }
    for ids in [&params.product_ids, &params.product_category_ids] {
        if ids.len() > 500
            || ids.contains(&0)
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err("choose up to 500 distinct products or categories".into());
        }
    }
    let products = !params.product_ids.is_empty();
    let categories = !params.product_category_ids.is_empty();
    match params.count_by.as_str() {
        "location" if !products && !categories => {}
        "category" if categories && !products => {}
        "product" if products && !categories => {}
        "rotation"
            if products
                && !categories
                && params.next_count_date.is_some()
                && params.frequency != "manual" => {}
        _ => {
            return Err("cycle count scope does not match the selected records or due date".into())
        }
    }
    if params
        .next_count_date
        .is_some_and(|date| day(date) < today || day(date) > LAST_CALENDAR_DAY)
    {
        return Err("choose a valid due date from today onwards".into());
    }
    Ok(())
}

pub(super) fn require_location(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    location: u64,
) -> Result<(), String> {
    require_company_in_organization(ctx, org, company)?;
    if caller_delegated_company_scope(ctx, org).is_some_and(|id| id != company)
        || !ctx
            .db
            .stock_location()
            .id()
            .find(location)
            .is_some_and(|row| {
                row.organization_id == org
                    && row.active
                    && row.usage == "internal"
                    && row.company_id.is_none_or(|id| id == company)
            })
    {
        return Err("cycle count requires an active internal location in this company".into());
    }
    Ok(())
}

fn require_category(ctx: &ReducerContext, org: u64, company: u64, id: u64) -> Result<(), String> {
    if !ctx.db.product_category().id().find(id).is_some_and(|row| {
        row.organization_id == org
            && row.deleted_at.is_none()
            && row.company_id.is_none_or(|id| id == company)
    }) {
        return Err("product category is unavailable in this company".into());
    }
    Ok(())
}

fn product_category_id(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    id: u64,
) -> Result<u64, String> {
    let item = ctx
        .db
        .product()
        .id()
        .find(id)
        .filter(|item| {
            item.organization_id == org
                && item.active
                && matches!(
                    item.type_.as_str(),
                    "product" | "storable" | "consumable" | "consu"
                )
                && matches!(item.tracking.as_str(), "none" | "lot")
        })
        .ok_or("choose an active stock product that supports counting")?;
    if !ctx
        .db
        .uom()
        .id()
        .find(item.uom_id)
        .is_some_and(|unit| unit.organization_id == org && unit.is_active)
    {
        return Err("product stock unit is unavailable".into());
    }
    require_category(ctx, org, company, item.categ_id)?;
    Ok(item.categ_id)
}

// Legacy drafts created by the original wizard used "product" with both
// lists empty. Empty lists mean no filter, independent of the display mode.
fn contains(products: &[u64], categories: &[u64], product: u64, category: u64) -> bool {
    (products.is_empty() || products.contains(&product))
        && (categories.is_empty() || categories.contains(&category))
}

pub(super) fn require_member(
    ctx: &ReducerContext,
    cycle: &StockCycleCount,
    product: u64,
) -> Result<(), String> {
    let category = product_category_id(ctx, cycle.organization_id, cycle.company_id, product)?;
    if !contains(
        &cycle.product_ids,
        &cycle.product_category_ids,
        product,
        category,
    ) {
        return Err("product is outside this count plan".into());
    }
    Ok(())
}

pub(super) fn require_complete(
    ctx: &ReducerContext,
    cycle: &StockCycleCount,
) -> Result<(), String> {
    if cycle.line_ids.is_empty() {
        return Err("Cannot validate cycle count without lines".into());
    }
    let mut counted = HashSet::with_capacity(cycle.line_ids.len());
    for id in &cycle.line_ids {
        let line = ctx
            .db
            .stock_count_sheet()
            .id()
            .find(id)
            .filter(|row| {
                row.organization_id == cycle.organization_id
                    && row.cycle_count_id == cycle.id
                    && row.location_id == cycle.location_id
                    && !row.is_processed
            })
            .ok_or("count sheet is missing or does not belong to this session")?;
        if counted.insert(line.product_id) {
            require_member(ctx, cycle, line.product_id)?;
        }
    }
    if cycle.product_ids.iter().any(|id| !counted.contains(id)) {
        return Err("record a count for each selected product before validation".into());
    }
    Ok(())
}

pub(super) fn validate(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    location: u64,
    params: &CreateCycleCountPlanParams,
) -> Result<(), String> {
    require_location(ctx, org, company, location)?;
    validate_fields(params, day(ctx.timestamp))?;
    if let Some(user) = params.user_id {
        let eligible = ctx
            .db
            .user_organization()
            .user_org_by_user()
            .filter(user)
            .any(|m| {
                m.is_active
                    && m.organization_id == org
                    && m.company_id.is_none_or(|id| id == company)
            });
        if !eligible
            || !find_user_profile_for_organization(ctx, user, org).is_some_and(|p| p.is_active)
        {
            return Err("assignee must be an active member of this company".into());
        }
    }
    if let Some(id) = params.team_id {
        if !ctx
            .db
            .quality_team()
            .id()
            .find(id)
            .is_some_and(|team| team.organization_id == org && team.is_active)
        {
            return Err("choose an active quality team in this organization".into());
        }
    }
    for &id in &params.product_category_ids {
        require_category(ctx, org, company, id)?;
    }
    let mut selected = Vec::with_capacity(params.product_ids.len());
    for &id in &params.product_ids {
        selected.push((id, product_category_id(ctx, org, company, id)?));
    }
    // Serialize competing previews in the reducer transaction. Posted slots
    // stay reserved on replay, while cancelled slots can be planned again.
    let rotation = params.count_by == "rotation";
    let request = params
        .metadata
        .as_deref()
        .filter(|v| v.starts_with("count-request:"));
    if rotation || request.is_some() {
        for other in ctx
            .db
            .stock_cycle_count()
            .cycle_count_by_location()
            .filter(location)
            .filter(|row| row.organization_id == org && row.company_id == company)
        {
            if request.is_some()
                && other.metadata.as_deref().and_then(|raw| raw.lines().next()) == request
            {
                return Err("count request already saved; reopen the existing plan".into());
            }
            if !rotation || other.state == "cancelled" {
                continue;
            }
            if other.count_by == "rotation"
                && other.next_count_date.map(day) == params.next_count_date.map(day)
            {
                return Err("this rotation slot is already planned".into());
            }
            if other.state != "posted"
                && selected.iter().any(|&(id, category)| {
                    contains(
                        &other.product_ids,
                        &other.product_category_ids,
                        id,
                        category,
                    )
                })
            {
                return Err("an open count already covers this product and location".into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> CreateCycleCountPlanParams {
        CreateCycleCountPlanParams {
            name: None,
            count_by: "rotation".into(),
            frequency: "weekly".into(),
            tolerance_percentage: 0.0,
            tolerance_value: 0.0,
            next_count_date: Some(Timestamp::from_micros_since_unix_epoch(100 * DAY)),
            user_id: None,
            team_id: None,
            product_ids: vec![1, 2, 3],
            product_category_ids: vec![],
            reason: None,
            notes: None,
            metadata: None,
        }
    }

    #[test]
    fn legacy_unrestricted_lists_and_selected_scope_never_conflict() {
        assert!(contains(&[], &[], 12, 4));
        assert!(contains(&[12, 19], &[], 12, 4));
        assert!(!contains(&[19], &[], 12, 4));
        assert!(contains(&[], &[4], 12, 4));
        assert!(!contains(&[12], &[7], 12, 4));
    }

    #[test]
    fn rotation_requires_distinct_products_and_a_due_date() {
        assert!(validate_fields(&plan(), 100).is_ok());
        assert!(validate_fields(&plan(), 101).is_err());
        for invalid in [
            CreateCycleCountPlanParams {
                product_ids: vec![],
                ..plan()
            },
            CreateCycleCountPlanParams {
                product_ids: vec![1, 1],
                ..plan()
            },
            CreateCycleCountPlanParams {
                product_category_ids: vec![1],
                ..plan()
            },
            CreateCycleCountPlanParams {
                next_count_date: None,
                ..plan()
            },
            CreateCycleCountPlanParams {
                frequency: "sometimes".into(),
                ..plan()
            },
            CreateCycleCountPlanParams {
                tolerance_percentage: 101.0,
                ..plan()
            },
            CreateCycleCountPlanParams {
                tolerance_percentage: f64::NAN,
                ..plan()
            },
            CreateCycleCountPlanParams {
                tolerance_value: -1.0,
                ..plan()
            },
        ] {
            assert!(validate_fields(&invalid, 100).is_err());
        }
    }
}
