/// Activities Module — Activity & Calendar Management

///
/// Tables:
///   - Activity
///   - ActivityType
///   - CalendarEvent
use crate::core::business_changes::{history_fields, write_business_audit};
use spacetimedb::{Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::journal_entries::account_move;
use crate::core::users::{find_user_profile_for_organization, user_organization};
use crate::crm::contacts::contact;
use crate::crm::leads::lead;
use crate::crm::opportunities::opportunity;
use crate::helpers::{check_permission, AuditLogParams};
use crate::hr::employees::hr_employee;
use crate::inventory::stock::stock_picking;
use crate::purchasing::purchase_orders::purchase_order;
use crate::sales::sales_core::sale_order;

/// Finance follow-ups inherit scope and read authorization from their canonical record.
/// The activity remains independent of the record's business lifecycle.
fn finance_activity_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    res_model: Option<&str>,
    res_id: Option<u64>,
) -> Result<Option<(u64, bool)>, String> {
    let (company_id, permission) = match res_model {
        Some("purchase_order") => {
            let row = ctx
                .db
                .purchase_order()
                .id()
                .find(&res_id.ok_or("activity target ID missing")?)
                .ok_or("activity target purchase order not found")?;
            if row.organization_id != organization_id {
                return Err("activity target belongs to another organization".into());
            }
            (row.company_id, "purchase_order")
        }
        Some("sale_order") => {
            let row = ctx
                .db
                .sale_order()
                .id()
                .find(&res_id.ok_or("activity target ID missing")?)
                .ok_or("activity target sale order not found")?;
            if row.organization_id != organization_id {
                return Err("activity target belongs to another organization".into());
            }
            (row.company_id, "sale_order")
        }
        Some("account_move") => {
            let row = ctx
                .db
                .account_move()
                .id()
                .find(&res_id.ok_or("activity target ID missing")?)
                .ok_or("activity target account move not found")?;
            if row.organization_id != organization_id {
                return Err("activity target belongs to another organization".into());
            }
            (row.company_id, "account_move")
        }
        _ => return Ok(None),
    };
    check_permission(ctx, organization_id, permission, "read")?;
    let bypass = crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        company_id,
        ctx.sender(),
    )?;
    Ok(Some((company_id, bypass)))
}

fn require_activity_recipient(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: Option<u64>,
    assigned_to: Option<Identity>,
) -> Result<(), String> {
    let Some(identity) = assigned_to else {
        return Ok(());
    };
    let active_profile = find_user_profile_for_organization(ctx, identity, organization_id)
        .is_some_and(|profile| profile.is_active);
    let active_member = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&identity)
        .any(|member| {
            member.organization_id == organization_id
                && member.is_active
                && company_id.is_none_or(|company| member.company_id.is_none_or(|id| id == company))
        });
    if !active_profile || !active_member {
        return Err("activity assignee must be an active member of the record's company".into());
    }
    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// TYPED ACTIVITY TARGET
// ══════════════════════════════════════════════════════════════════════════════

/// A typed, validated polymorphic reference for an activity's linked record.
///
/// Supported kinds mirror the entity tables owned by this module (`crm`) and
/// the resource kinds actually exercised by the CRM UI's record chatter
/// (`resModel="contact" | "lead" | "opportunity"`, see
/// `frontend/web/app/(modules)/crm/crm-client.tsx`) and by seed data
/// (`res_model: Some("contact".to_string())`). Other `res_model` strings seen
/// elsewhere in the codebase (e.g. `sale_order`, `generated_owner_report`)
/// belong to other modules and are intentionally not supported here — this
/// reducer only has scoped loaders for entities `crm` owns.
///
/// Later variants (`SaleOrder` onward) are appended at the END so existing
/// variant tags are unchanged. They persist as `res_model` = the owning table
/// accessor name (`sale_order`, `purchase_order`, `account_move`,
/// `hr_employee`, `stock_picking`), matching the record-chatter `resModel`.
/// These tables carry no soft-delete column, so only existence and
/// organization ownership are validated.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum CrmActivityTarget {
    Contact(u64),
    Lead(u64),
    Opportunity(u64),
    SaleOrder(u64),
    PurchaseOrder(u64),
    AccountMove(u64),
    Employee(u64),
    StockPicking(u64),
}

/// Resolves and validates a `CrmActivityTarget`, returning the
/// `(res_model, res_id)` projection to persist on the `Activity` row.
///
/// `None` stays legitimately absent (an activity with no linked record).
/// A `Some` target must resolve to a real row owned by `organization_id`
/// that is not soft-deleted (and, for contacts, not merged away).
fn resolve_activity_target(
    ctx: &ReducerContext,
    organization_id: u64,
    target: &Option<CrmActivityTarget>,
) -> Result<(Option<String>, Option<u64>), String> {
    let Some(target) = target else {
        return Ok((None, None));
    };

    match *target {
        CrmActivityTarget::Contact(contact_id) => {
            let record = ctx
                .db
                .contact()
                .id()
                .find(&contact_id)
                .ok_or("activity target contact not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target contact does not belong to this organization".to_string(),
                );
            }
            if record.deleted_at.is_some() {
                return Err("activity target contact has been deleted".to_string());
            }
            if record.merge_target_id.is_some() {
                return Err(
                    "activity target contact has been merged into another contact".to_string(),
                );
            }
            Ok((Some("contact".to_string()), Some(contact_id)))
        }
        CrmActivityTarget::Lead(lead_id) => {
            let record = ctx
                .db
                .lead()
                .id()
                .find(&lead_id)
                .ok_or("activity target lead not found")?;
            if record.organization_id != organization_id {
                return Err("activity target lead does not belong to this organization".to_string());
            }
            if record.deleted_at.is_some() {
                return Err("activity target lead has been deleted".to_string());
            }
            Ok((Some("lead".to_string()), Some(lead_id)))
        }
        CrmActivityTarget::Opportunity(opportunity_id) => {
            let record = ctx
                .db
                .opportunity()
                .id()
                .find(&opportunity_id)
                .ok_or("activity target opportunity not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target opportunity does not belong to this organization".to_string(),
                );
            }
            if record.deleted_at.is_some() {
                return Err("activity target opportunity has been deleted".to_string());
            }
            Ok((Some("opportunity".to_string()), Some(opportunity_id)))
        }
        CrmActivityTarget::SaleOrder(sale_order_id) => {
            let record = ctx
                .db
                .sale_order()
                .id()
                .find(&sale_order_id)
                .ok_or("activity target sale order not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target sale order does not belong to this organization".to_string(),
                );
            }
            Ok((Some("sale_order".to_string()), Some(sale_order_id)))
        }
        CrmActivityTarget::PurchaseOrder(purchase_order_id) => {
            let record = ctx
                .db
                .purchase_order()
                .id()
                .find(&purchase_order_id)
                .ok_or("activity target purchase order not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target purchase order does not belong to this organization"
                        .to_string(),
                );
            }
            Ok((Some("purchase_order".to_string()), Some(purchase_order_id)))
        }
        CrmActivityTarget::AccountMove(account_move_id) => {
            let record = ctx
                .db
                .account_move()
                .id()
                .find(&account_move_id)
                .ok_or("activity target account move not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target account move does not belong to this organization".to_string(),
                );
            }
            Ok((Some("account_move".to_string()), Some(account_move_id)))
        }
        CrmActivityTarget::Employee(employee_id) => {
            let record = ctx
                .db
                .hr_employee()
                .id()
                .find(&employee_id)
                .ok_or("activity target employee not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target employee does not belong to this organization".to_string(),
                );
            }
            Ok((Some("hr_employee".to_string()), Some(employee_id)))
        }
        CrmActivityTarget::StockPicking(stock_picking_id) => {
            let record = ctx
                .db
                .stock_picking()
                .id()
                .find(&stock_picking_id)
                .ok_or("activity target stock picking not found")?;
            if record.organization_id != organization_id {
                return Err(
                    "activity target stock picking does not belong to this organization"
                        .to_string(),
                );
            }
            Ok((Some("stock_picking".to_string()), Some(stock_picking_id)))
        }
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// PARAMS TYPES
// ══════════════════════════════════════════════════════════════════════════════

/// Params for creating an activity.
/// Scope: `organization_id` is a flat reducer param (not in this struct).
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateActivityParams {
    pub activity_type_id: u64,
    pub summary: String,
    pub priority: String,
    pub state: String,
    pub auto: bool,
    pub is_system: bool,
    pub is_done: bool,
    pub note: Option<String>,
    pub date_deadline: Option<Timestamp>,
    pub date_done: Option<Timestamp>,
    pub assigned_to: Option<Identity>,
    pub target: Option<CrmActivityTarget>,
    pub duration: Option<i32>,
    pub location: Option<String>,
    pub video_url: Option<String>,
    pub metadata: Option<String>,
}

/// Params for creating a calendar event.
/// Scope: `organization_id` is a flat reducer param (not in this struct).
/// `duration` is computed from `start`/`stop`/`allday` — not in params.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateCalendarEventParams {
    pub name: String,
    pub start: Timestamp,
    pub stop: Timestamp,
    pub allday: bool,
    pub privacy: String,
    pub show_as: String,
    pub state: String,
    pub recurrency: bool,
    pub partner_ids: Vec<u64>,
    pub alarm_ids: Vec<u64>,
    pub user_id: Option<Identity>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub videocall_location: Option<String>,
    pub color: Option<String>,
    pub recurrence_id: Option<u64>,
    pub rrule: Option<String>,
    pub rrule_type: Option<String>,
    pub final_date: Option<Timestamp>,
    pub metadata: Option<String>,
}

/// Params for updating a calendar event.
/// All fields are optional; only provided values are updated.
/// `duration` is recomputed from `start`/`stop`/`allday` when any of those change.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateCalendarEventParams {
    pub name: Option<String>,
    pub start: Option<Timestamp>,
    pub stop: Option<Timestamp>,
    pub allday: Option<bool>,
    pub privacy: Option<String>,
    pub show_as: Option<String>,
    pub state: Option<String>,
    pub recurrency: Option<bool>,
    pub partner_ids: Option<Vec<u64>>,
    pub alarm_ids: Option<Vec<u64>>,
    pub user_id: Option<Identity>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub videocall_location: Option<String>,
    pub color: Option<String>,
    pub recurrence_id: Option<u64>,
    pub rrule: Option<String>,
    pub rrule_type: Option<String>,
    pub final_date: Option<Timestamp>,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// TABLES: ACTIVITIES
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = activity,
    index(accessor = activity_by_org, btree(columns = [organization_id])),
    index(accessor = activity_by_user, btree(columns = [user_id])),
    index(accessor = activity_by_deadline, btree(columns = [date_deadline]))
)]
#[derive(PartialEq)]
pub struct Activity {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub activity_type_id: u64,
    /// Server-derived display snapshot of the referenced activity type name.
    pub activity_type: String,
    pub summary: String,
    pub note: Option<String>,
    pub date_deadline: Option<Timestamp>,
    pub date_done: Option<Timestamp>,
    pub auto: bool,
    pub user_id: Option<Identity>,
    pub assigned_to: Option<Identity>,
    pub res_model: Option<String>,
    pub res_id: Option<u64>,
    pub is_done: bool,
    pub is_system: bool,
    pub priority: String,
    pub state: String,
    pub duration: Option<i32>,
    pub location: Option<String>,
    pub video_url: Option<String>,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = activity_type,
    index(accessor = activity_type_by_org, btree(columns = [organization_id]))
)]
pub struct ActivityType {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub category: String,
    pub summary: Option<String>,
    pub sequence: i32,
    pub delay_count: Option<i32>,
    pub delay_unit: Option<String>,
    pub delay_from: Option<String>,
    pub icon: Option<String>,
    pub chaining_type: String,
    pub suggested_next_type_id: Option<u64>,
    pub triggered_next_type_id: Option<u64>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = calendar_event,
    index(accessor = event_by_org, btree(columns = [organization_id])),
    index(accessor = event_by_user, btree(columns = [user_id]))
)]
pub struct CalendarEvent {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub description: Option<String>,
    pub start: Timestamp,
    pub stop: Timestamp,
    pub duration: Option<f64>,
    pub allday: bool,
    pub location: Option<String>,
    pub videocall_location: Option<String>,
    pub privacy: String,
    pub show_as: String,
    pub color: Option<String>,
    pub user_id: Option<Identity>,
    pub partner_ids: Vec<u64>,
    pub alarm_ids: Vec<u64>,
    pub recurrency: bool,
    pub recurrence_id: Option<u64>,
    pub final_date: Option<Timestamp>,
    pub rrule: Option<String>,
    pub rrule_type: Option<String>,
    pub state: String,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub metadata: Option<String>,
}

const ACTIVITY_BLOCK: &str = "lumiere:activity-block:v1:";
const ICS_SOURCE: &str = "ics:v1:";

impl CalendarEvent {
    fn owner(&self) -> Identity {
        self.user_id.unwrap_or(self.created_by)
    }

    fn authorize_change(&self, actor: Identity) -> Result<(), String> {
        if self.privacy != "public" && self.owner() != actor {
            return Err("Calendar event not found".into());
        }
        Ok(())
    }

    fn validate_import(&self, actor: Identity) -> Result<bool, String> {
        let Some(digest) = self
            .metadata
            .as_deref()
            .and_then(|v| v.strip_prefix(ICS_SOURCE))
        else {
            return Ok(false);
        };
        if digest.len() != 64
            || !digest
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            || self.created_by != actor
            || self.privacy != "private"
        {
            return Err("Invalid private calendar import".into());
        }
        Ok(true)
    }

    fn overlaps_block(&self, block: &Self) -> bool {
        self.id != block.id
            && self.organization_id == block.organization_id
            && self.owner() == block.owner()
            && !matches!(self.state.as_str(), "cancel" | "cancelled")
            && self.show_as != "free"
            && self.start < block.stop
            && block.start < self.stop
    }
}

fn reserved_reference_changed(old: Option<&str>, update: Option<&str>, prefix: &str) -> bool {
    update.is_some_and(|new| {
        Some(new) != old && (new.starts_with(prefix) || old.is_some_and(|v| v.starts_with(prefix)))
    })
}

fn block_activity_id(description: Option<&str>) -> Result<Option<u64>, String> {
    let Some(value) = description.and_then(|text| text.strip_prefix(ACTIVITY_BLOCK)) else {
        return Ok(None);
    };
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && value == id.to_string())
        .map(Some)
        .ok_or_else(|| "Invalid activity block reference".into())
}

/// A sync writer can condition an update on the current reference and times.
/// The suffix only belongs on an update, never on a stored event. Older
/// deployments reject it as a relink, so no unguarded update can slip through.
fn check_block_reference(event: &CalendarEvent, update: &mut Option<String>) -> Result<(), String> {
    if !reserved_reference_changed(
        event.description.as_deref(),
        update.as_deref(),
        ACTIVITY_BLOCK,
    ) {
        return Ok(());
    }
    let Some(activity) = block_activity_id(event.description.as_deref())? else {
        return Err("An activity block cannot be relinked".into());
    };
    let expected = format!(
        "{ACTIVITY_BLOCK}{activity}:if-confirmed:{}:{}",
        event.start.to_micros_since_unix_epoch(),
        event.stop.to_micros_since_unix_epoch()
    );
    if event.state != "confirmed" || update.as_deref() != Some(expected.as_str()) {
        return Err("Activity block changed or cannot be relinked".into());
    }
    *update = None;
    Ok(())
}

fn validate_calendar_event(ctx: &ReducerContext, event: &CalendarEvent) -> Result<(), String> {
    event.authorize_change(ctx.sender())?;
    if !matches!(
        event.privacy.as_str(),
        "public" | "private" | "confidential"
    ) {
        return Err("Unknown calendar event privacy".into());
    }
    if event.validate_import(ctx.sender())?
        && event.id == 0
        && ctx
            .db
            .calendar_event()
            .event_by_org()
            .filter(&event.organization_id)
            .any(|existing| {
                existing.created_by == ctx.sender() && existing.metadata == event.metadata
            })
    {
        return Err("Calendar event already imported".into());
    }

    let Some(activity_id) = block_activity_id(event.description.as_deref())? else {
        return Ok(());
    };
    if event.created_by != ctx.sender()
        || event.user_id != Some(ctx.sender())
        || event.privacy != "private"
        || event.allday
        || event.show_as != "busy"
        || event.start >= event.stop
        || event.recurrency
        || event.recurrence_id.is_some()
        || event.rrule.is_some()
        || !event.partner_ids.is_empty()
        || !matches!(event.state.as_str(), "confirmed" | "cancelled")
    {
        return Err(
            "Activity blocks must be private, non-recurring busy time for their owner".into(),
        );
    }
    // Allow an owner to release an existing block after losing access to its source.
    if event.id != 0 && event.state == "cancelled" {
        return Ok(());
    }
    check_permission(ctx, event.organization_id, "activity", "read")?;
    let source = ctx
        .db
        .activity()
        .id()
        .find(&activity_id)
        .filter(|row| {
            row.organization_id == event.organization_id
                && row.assigned_to.unwrap_or(row.created_by) == ctx.sender()
                && row.deleted_at.is_none()
                && !row.is_done
                && !matches!(row.state.as_str(), "done" | "cancel" | "cancelled")
        })
        .ok_or("Activity is not available for scheduling")?;
    finance_activity_scope(
        ctx,
        event.organization_id,
        source.res_model.as_deref(),
        source.res_id,
    )?;
    // The overlap check and the write are in the same reducer transaction.
    if ctx
        .db
        .calendar_event()
        .event_by_org()
        .filter(&event.organization_id)
        .any(|other| other.overlaps_block(event))
    {
        return Err("Activity block overlaps existing busy time".into());
    }
    Ok(())
}

fn release_activity_blocks(ctx: &ReducerContext, activity: &Activity) -> Result<(), String> {
    // Completing a colleague's work must not give access to their calendar.
    if activity.assigned_to.unwrap_or(activity.created_by) != ctx.sender() {
        return Ok(());
    }
    let reference = format!("{ACTIVITY_BLOCK}{}", activity.id);
    let blocks: Vec<_> = ctx
        .db
        .calendar_event()
        .event_by_org()
        .filter(&activity.organization_id)
        .filter(|event| {
            event.user_id == Some(ctx.sender())
                && event.created_by == ctx.sender()
                && event.privacy == "private"
                && event.description.as_deref() == Some(reference.as_str())
                && event.state == "confirmed"
                && event.start > ctx.timestamp
        })
        .collect();
    if blocks.is_empty()
        || check_permission(ctx, activity.organization_id, "calendar_event", "write").is_err()
    {
        return Ok(());
    }
    for event in blocks {
        let id = event.id;
        ctx.db.calendar_event().id().update(CalendarEvent {
            state: "cancelled".into(),
            ..event
        });
        write_business_audit(
            ctx,
            activity.organization_id,
            "complete_activity",
            AuditLogParams {
                company_id: None,
                table_name: "calendar_event",
                record_id: id,
                action: "UPDATE",
                old_values: None,
                new_values: None,
                changed_fields: vec!["state".into()],
                metadata: None,
            },
        )?;
    }
    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: ACTIVITY MANAGEMENT
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::reducer]
pub fn create_activity(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateActivityParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "activity", "create")?;

    if params.summary.trim().is_empty() {
        return Err("Activity summary cannot be empty".to_string());
    }

    let activity_type = ctx
        .db
        .activity_type()
        .id()
        .find(&params.activity_type_id)
        .ok_or("Activity type not found")?;
    if activity_type.organization_id != organization_id {
        return Err("Activity type does not belong to this organization".to_string());
    }
    if !activity_type.is_active {
        return Err("Activity type is inactive".to_string());
    }

    let (res_model, res_id) = resolve_activity_target(ctx, organization_id, &params.target)?;
    let finance_scope = finance_activity_scope(ctx, organization_id, res_model.as_deref(), res_id)?;
    require_activity_recipient(
        ctx,
        organization_id,
        finance_scope.map(|(company, _)| company),
        params.assigned_to,
    )?;
    // User-created finance follow-ups start open; completion has its own guarded command.
    if finance_scope.is_some()
        && (params.is_done || params.date_done.is_some() || params.state == "done")
    {
        return Err("create an open follow-up and complete it through the activity command".into());
    }
    if finance_scope.is_some()
        && (params.auto
            || params.is_system
            || !matches!(
                params.state.as_str(),
                "planned" | "today" | "overdue" | "open"
            ))
    {
        return Err("record follow-ups must use a supported manual activity state".into());
    }

    let activity = ctx.db.activity().insert(Activity {
        id: 0,
        organization_id,
        activity_type_id: activity_type.id,
        activity_type: activity_type.name,
        summary: params.summary,
        note: params.note,
        date_deadline: params.date_deadline,
        date_done: params.date_done,
        auto: params.auto,
        // System-managed: user_id set from caller context
        user_id: Some(ctx.sender()),
        assigned_to: params.assigned_to,
        res_model,
        res_id,
        is_done: params.is_done,
        is_system: params.is_system,
        priority: params.priority,
        state: params.state,
        duration: params.duration,
        location: params.location,
        video_url: params.video_url,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_activity",
        AuditLogParams {
            company_id: finance_scope.map(|(company, _)| company),
            table_name: "activity",
            record_id: activity.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "summary": activity.summary,
                    "activity_type": activity.activity_type,
                    "state": activity.state,
                })
                .to_string(),
            ),
            changed_fields: vec!["summary".to_string(), "activity_type".to_string()],
            metadata: finance_scope.filter(|(_, bypass)| *bypass).map(|_| {
                serde_json::json!({"company_membership_superuser_bypass": true}).to_string()
            }),
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn complete_activity(
    ctx: &ReducerContext,
    organization_id: u64,
    activity_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "activity", "write")?;
    let activity = ctx
        .db
        .activity()
        .id()
        .find(&activity_id)
        .ok_or("Activity not found")?;

    if activity.organization_id != organization_id {
        return Err("Activity does not belong to this organization".to_string());
    }
    if activity.deleted_at.is_some() {
        return Err("Activity has been deleted".to_string());
    }
    let finance_scope = finance_activity_scope(
        ctx,
        organization_id,
        activity.res_model.as_deref(),
        activity.res_id,
    )?;
    if activity.is_done || activity.state == "done" {
        return Err("Activity is already done".to_string());
    }

    let old_is_done = activity.is_done;
    let old_state = activity.state.clone();
    let old_date_done = activity.date_done.map(|ts| ts.to_micros_since_unix_epoch());

    release_activity_blocks(ctx, &activity)?;
    ctx.db.activity().id().update(Activity {
        is_done: true,
        state: "done".to_string(),
        date_done: Some(ctx.timestamp),
        updated_at: ctx.timestamp,
        ..activity
    });

    write_business_audit(
        ctx,
        organization_id,
        "complete_activity",
        AuditLogParams {
            company_id: finance_scope.map(|(company, _)| company),
            table_name: "activity",
            record_id: activity_id,
            action: "UPDATE",
            old_values: Some(
                serde_json::json!({
                    "is_done": old_is_done,
                    "state": old_state,
                    "date_done": old_date_done,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "is_done": true,
                    "state": "done",
                })
                .to_string(),
            ),
            changed_fields: vec![
                "is_done".to_string(),
                "state".to_string(),
                "date_done".to_string(),
            ],
            metadata: finance_scope.filter(|(_, bypass)| *bypass).map(|_| {
                serde_json::json!({"company_membership_superuser_bypass": true}).to_string()
            }),
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn create_calendar_event(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateCalendarEventParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "calendar_event", "create")?;

    if params.name.is_empty() {
        return Err("Event name cannot be empty".to_string());
    }

    if params.stop < params.start {
        return Err("End time must be after start time".to_string());
    }

    // duration is computed from start/stop; not provided by caller
    let duration = if params.allday {
        None
    } else {
        Some(
            params.stop.to_micros_since_unix_epoch() as f64 / 3_600_000_000.0
                - params.start.to_micros_since_unix_epoch() as f64 / 3_600_000_000.0,
        )
    };

    let event = CalendarEvent {
        id: 0,
        organization_id,
        name: params.name,
        description: params.description,
        start: params.start,
        stop: params.stop,
        duration,
        allday: params.allday,
        location: params.location,
        videocall_location: params.videocall_location,
        privacy: params.privacy,
        show_as: params.show_as,
        color: params.color,
        user_id: params.user_id,
        partner_ids: params.partner_ids,
        alarm_ids: params.alarm_ids,
        recurrency: params.recurrency,
        recurrence_id: params.recurrence_id,
        final_date: params.final_date,
        rrule: params.rrule,
        rrule_type: params.rrule_type,
        state: params.state,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
        metadata: params.metadata,
    };
    validate_calendar_event(ctx, &event)?;
    let event = ctx.db.calendar_event().insert(event);

    write_business_audit(
        ctx,
        organization_id,
        "create_calendar_event",
        AuditLogParams {
            company_id: None,
            table_name: "calendar_event",
            record_id: event.id,
            action: "CREATE",
            old_values: None,
            // Public audit rows must never include private event details.
            new_values: (event.privacy == "public").then(|| {
                serde_json::json!({
                    "name": event.name,
                    "start": event.start.to_micros_since_unix_epoch(),
                    "stop": event.stop.to_micros_since_unix_epoch(),
                    "state": event.state,
                })
                .to_string()
            }),
            changed_fields: vec!["name".to_string(), "start".to_string(), "stop".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_calendar_event(
    ctx: &ReducerContext,
    organization_id: u64,
    event_id: u64,
    params: UpdateCalendarEventParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "calendar_event", "write")?;

    let event = ctx
        .db
        .calendar_event()
        .id()
        .find(&event_id)
        .ok_or("Calendar event not found")?;

    if event.organization_id != organization_id {
        return Err("Calendar event does not belong to this organization".to_string());
    }
    event.authorize_change(ctx.sender())?;
    let mut params = params;
    check_block_reference(&event, &mut params.description)?;
    if reserved_reference_changed(
        event.metadata.as_deref(),
        params.metadata.as_deref(),
        ICS_SOURCE,
    ) {
        return Err("A calendar import reference cannot be changed".into());
    }

    // Validate name if provided
    if let Some(ref name) = params.name {
        if name.is_empty() {
            return Err("Event name cannot be empty".to_string());
        }
    }

    // Determine new start/stop/allday values
    let new_start = params.start.unwrap_or(event.start);
    let new_stop = params.stop.unwrap_or(event.stop);
    let new_allday = params.allday.unwrap_or(event.allday);

    // Validate time range if either start or stop was provided
    if params.start.is_some() || params.stop.is_some() {
        if new_stop < new_start {
            return Err("End time must be after start time".to_string());
        }
    }

    // Recompute duration if start, stop, or allday changed
    let new_duration = if new_allday {
        None
    } else {
        Some(
            new_stop.to_micros_since_unix_epoch() as f64 / 3_600_000_000.0
                - new_start.to_micros_since_unix_epoch() as f64 / 3_600_000_000.0,
        )
    };

    let mut changed_fields = Vec::new();
    if params.name.is_some() {
        changed_fields.push("name".to_string());
    }
    if params.start.is_some() {
        changed_fields.push("start".to_string());
    }
    if params.stop.is_some() {
        changed_fields.push("stop".to_string());
    }
    if params.allday.is_some() {
        changed_fields.push("allday".to_string());
    }
    if params.privacy.is_some() {
        changed_fields.push("privacy".to_string());
    }
    if params.show_as.is_some() {
        changed_fields.push("show_as".to_string());
    }
    if params.state.is_some() {
        changed_fields.push("state".to_string());
    }
    if params.description.is_some() {
        changed_fields.push("description".to_string());
    }
    if params.location.is_some() {
        changed_fields.push("location".to_string());
    }
    if params.videocall_location.is_some() {
        changed_fields.push("videocall_location".to_string());
    }
    if params.color.is_some() {
        changed_fields.push("color".to_string());
    }
    if params.user_id.is_some() {
        changed_fields.push("user_id".to_string());
    }
    if params.partner_ids.is_some() {
        changed_fields.push("partner_ids".to_string());
    }
    if params.alarm_ids.is_some() {
        changed_fields.push("alarm_ids".to_string());
    }
    if params.recurrency.is_some() {
        changed_fields.push("recurrency".to_string());
    }
    if params.recurrence_id.is_some() {
        changed_fields.push("recurrence_id".to_string());
    }
    if params.final_date.is_some() {
        changed_fields.push("final_date".to_string());
    }
    if params.rrule.is_some() {
        changed_fields.push("rrule".to_string());
    }
    if params.rrule_type.is_some() {
        changed_fields.push("rrule_type".to_string());
    }
    if params.metadata.is_some() {
        changed_fields.push("metadata".to_string());
    }

    let old_values = (event.privacy == "public")
        .then(|| serde_json::json!({"name": event.name, "state": event.state}).to_string());

    let history = |source: &CalendarEvent| {
        history_fields!(source, start, stop, allday, state, recurrency, show_as, privacy)
    };
    let history_before = history(&event);
    let updated = CalendarEvent {
        name: params.name.unwrap_or(event.name),
        description: params.description.or(event.description),
        start: new_start,
        stop: new_stop,
        duration: new_duration,
        allday: new_allday,
        location: params.location.or(event.location),
        videocall_location: params.videocall_location.or(event.videocall_location),
        privacy: params.privacy.unwrap_or(event.privacy),
        show_as: params.show_as.unwrap_or(event.show_as),
        color: params.color.or(event.color),
        user_id: params.user_id.or(event.user_id),
        partner_ids: params.partner_ids.unwrap_or(event.partner_ids),
        alarm_ids: params.alarm_ids.unwrap_or(event.alarm_ids),
        recurrency: params.recurrency.unwrap_or(event.recurrency),
        recurrence_id: params.recurrence_id.or(event.recurrence_id),
        final_date: params.final_date.or(event.final_date),
        rrule: params.rrule.or(event.rrule),
        rrule_type: params.rrule_type.or(event.rrule_type),
        state: params.state.unwrap_or(event.state),
        metadata: params.metadata.or(event.metadata),
        ..event
    };
    validate_calendar_event(ctx, &updated)?;
    let saved = ctx.db.calendar_event().id().update(updated);

    write_business_audit(
        ctx,
        organization_id,
        "update_calendar_event",
        AuditLogParams {
            company_id: None,
            table_name: "calendar_event",
            record_id: event_id,
            action: "UPDATE",
            old_values,
            new_values: None,
            changed_fields,
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn delete_calendar_event(
    ctx: &ReducerContext,
    organization_id: u64,
    event_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "calendar_event", "delete")?;

    let event = ctx
        .db
        .calendar_event()
        .id()
        .find(&event_id)
        .ok_or("Calendar event not found")?;

    if event.organization_id != organization_id {
        return Err("Calendar event does not belong to this organization".to_string());
    }
    event.authorize_change(ctx.sender())?;

    ctx.db.calendar_event().id().delete(&event_id);

    write_business_audit(
        ctx,
        organization_id,
        "delete_calendar_event",
        AuditLogParams {
            company_id: None,
            table_name: "calendar_event",
            record_id: event_id,
            action: "DELETE",
            old_values: (event.privacy == "public").then(|| {
                serde_json::json!({
                    "name": event.name,
                    "state": event.state,
                })
                .to_string()
            }),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    Ok(())
}

#[cfg(test)]
mod calendar_privacy {
    use super::*;

    fn event(id: u64) -> CalendarEvent {
        CalendarEvent {
            id,
            organization_id: 1,
            name: "Review".into(),
            start: Timestamp::from_micros_since_unix_epoch(100),
            stop: Timestamp::from_micros_since_unix_epoch(200),
            created_at: Timestamp::from_micros_since_unix_epoch(0),
            created_by: Identity::from_byte_array([1; 32]),
            user_id: None,
            privacy: "private".into(),
            show_as: "busy".into(),
            state: "confirmed".into(),
            description: None,
            duration: None,
            allday: false,
            location: None,
            videocall_location: None,
            color: None,
            partner_ids: vec![],
            alarm_ids: vec![],
            recurrency: false,
            recurrence_id: None,
            final_date: None,
            rrule: None,
            rrule_type: None,
            metadata: None,
        }
    }

    #[test]
    fn only_public_events_allow_other_writers() {
        let mut row = event(1);
        let creator = row.created_by;
        let other = Identity::from_byte_array([2; 32]);
        assert!(row.authorize_change(creator).is_ok());
        assert!(row.authorize_change(other).is_err());
        row.user_id = Some(other);
        row.privacy = "confidential".into();
        assert!(row.authorize_change(creator).is_err());
        assert!(row.authorize_change(other).is_ok());
        row.privacy = "public".into();
        assert!(row.authorize_change(creator).is_ok());
    }

    #[test]
    fn overlapping_busy_time_excludes_the_current_block_and_other_owners() {
        let mut block = event(2);
        block.user_id = Some(block.created_by);
        let mut other = event(1);
        assert!(other.overlaps_block(&block));
        assert!(!block.overlaps_block(&block));
        other.stop = block.start;
        assert!(!other.overlaps_block(&block));
        other.stop = block.stop;
        other.show_as = "free".into();
        assert!(!other.overlaps_block(&block));
        other.show_as = "busy".into();
        other.state = "cancelled".into();
        assert!(!other.overlaps_block(&block));
        other.state = "confirmed".into();
        other.user_id = Some(Identity::from_byte_array([2; 32]));
        assert!(!other.overlaps_block(&block));
        other.user_id = None;
        other.organization_id = 2;
        assert!(!other.overlaps_block(&block));
    }

    #[test]
    fn imported_references_require_private_creator_owned_events_and_exact_sha256() {
        let mut row = event(0);
        let creator = row.created_by;
        assert_eq!(row.validate_import(creator), Ok(false));
        for digest in [
            "a".repeat(63),
            "A".repeat(64),
            "z".repeat(64),
            "0".repeat(65),
        ] {
            row.metadata = Some(format!("{ICS_SOURCE}{digest}"));
            assert!(row.validate_import(creator).is_err());
        }
        row.metadata = Some(format!("{ICS_SOURCE}{}", "1b".repeat(32)));
        assert_eq!(row.validate_import(creator), Ok(true));
        assert!(row
            .validate_import(Identity::from_byte_array([2; 32]))
            .is_err());
        row.privacy = "public".into();
        assert!(row.validate_import(creator).is_err());
    }

    #[test]
    fn conditional_moves_require_the_same_confirmed_block_and_consume_the_guard() {
        let mut row = event(2);
        let reference = format!("{ACTIVITY_BLOCK}7");
        row.description = Some(reference.clone());
        let guard =
            |id, start, stop| Some(format!("{ACTIVITY_BLOCK}{id}:if-confirmed:{start}:{stop}"));
        let mut update = guard(7, 100, 200);
        check_block_reference(&row, &mut update).unwrap();
        assert_eq!(update, None);
        assert_eq!(row.description.as_ref(), Some(&reference));
        assert!(check_block_reference(&row, &mut guard(8, 100, 200)).is_err());
        assert!(check_block_reference(&row, &mut guard(7, 99, 200)).is_err());
        assert!(check_block_reference(&row, &mut guard(7, 100, 201)).is_err());
        row.state = "cancelled".into();
        assert!(check_block_reference(&row, &mut guard(7, 100, 200)).is_err());
        row.description = None;
        assert!(check_block_reference(&row, &mut guard(7, 100, 200)).is_err());
        assert!(block_activity_id(guard(7, 100, 200).as_deref()).is_err());
    }

    #[test]
    fn updates_cannot_relink_or_remove_reserved_references() {
        for prefix in [ICS_SOURCE, ACTIVITY_BLOCK] {
            let original = format!("{prefix}1");
            let link = Some(original.as_str());
            assert!(!reserved_reference_changed(link, None, prefix));
            assert!(!reserved_reference_changed(link, link, prefix));
            assert!(!reserved_reference_changed(None, Some("notes"), prefix));
            assert!(reserved_reference_changed(None, link, prefix));
            assert!(reserved_reference_changed(link, Some(""), prefix));
            assert!(reserved_reference_changed(
                link,
                Some(&format!("{prefix}2")),
                prefix
            ));
        }
    }

    #[test]
    fn activity_references_are_exact_positive_u64_ids() {
        assert_eq!(block_activity_id(Some("notes")).unwrap(), None);
        let reference = |id| block_activity_id(Some(&format!("{ACTIVITY_BLOCK}{id}")));
        assert_eq!(reference("18446744073709551615").unwrap(), Some(u64::MAX));
        for id in ["", "0", "01", "-1", "3 ", "18446744073709551616"] {
            assert!(reference(id).is_err());
        }
    }
}
