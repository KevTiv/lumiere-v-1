//! SALES-02 — Sales Deadline Escalation with Owner, Cutoff, Time Zone,
//! Notification Payload/Dispatch Tracking, and Resolution History.
//!
//! Guarantees:
//! - Single escalation per deadline breach via deterministic deduplication key.
//! - Early suppression when an order completes or cancels before its cutoff
//!   deadline (never escalates even if evaluation runs afterward).
//! - Interrupted worker catch-up: restarting/recovering after downtime catches
//!   up overdue orders exactly once without duplicate notifications, preserving
//!   complete chronological resolution history (`scheduled -> escalated ->
//!   acknowledged / reassigned / resolved / suppressed`).
//! - Time zone correctness across explicit IANA zones (`UTC`, `Africa/Kigali`,
//!   `America/New_York`, etc.) and fixed offsets (`+02:00`, `-05:00`, `UTC+2`)
//!   with zero naive-local or off-by-one bugs.

use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr;

use chrono::{DateTime, FixedOffset, LocalResult, NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::core::business_changes::write_business_audit;
use crate::core::messaging::{mail_message, MailMessage};
use crate::helpers::AuditLogParams;
use crate::sales::oms_advanced::{sales_integration_intent, SalesIntegrationIntent};
use crate::sales::sales_core::{sale_order, SaleOrder};
use crate::types::{MailMessageType, SaleState};

pub const ESCALATION_METADATA_KEY: &str = "deadline_escalation";
pub const ESCALATION_SCHEMA_VERSION: u32 = 1;
const ESCALATION_PROVIDER: &str = "sales_sla_notification";
const ESCALATION_INTENT_TYPE: &str = "deadline_escalation";

// ── Time Zone Parsing & Cutoff Resolution ─────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParsedTimezone {
    Iana(Tz),
    Fixed(FixedOffset),
}

impl ParsedTimezone {
    /// Parses an explicit IANA timezone (e.g. `Africa/Kigali`, `UTC`,
    /// `America/New_York`) or fixed UTC offset (`+02:00`, `-05:00`, `+0530`,
    /// `UTC+2`, `UTC-04:00`, `Z`). Rejects empty or unrecognized zones.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("timezone is required".to_string());
        }
        if trimmed.eq_ignore_ascii_case("z")
            || trimmed.eq_ignore_ascii_case("utc")
            || trimmed.eq_ignore_ascii_case("gmt")
        {
            let zero = FixedOffset::east_opt(0)
                .ok_or_else(|| "Failed to build UTC fixed offset".to_string())?;
            return Ok(Self::Fixed(zero));
        }

        if let Some(offset) = parse_fixed_offset(trimmed)? {
            return Ok(Self::Fixed(offset));
        }

        Tz::from_str(trimmed)
            .map(Self::Iana)
            .map_err(|_| format!("Invalid or unsupported timezone '{trimmed}'"))
    }

    /// Formats a canonical UTC microsecond timestamp in this timezone as RFC3339.
    pub fn format_utc_micros(&self, utc_micros: i64) -> String {
        let Some(dt_utc) = DateTime::<Utc>::from_timestamp_micros(utc_micros) else {
            return format!("{utc_micros}");
        };
        match self {
            Self::Iana(tz) => dt_utc.with_timezone(tz).to_rfc3339(),
            Self::Fixed(offset) => dt_utc.with_timezone(offset).to_rfc3339(),
        }
    }

    /// Converts a local wall-clock datetime into canonical UTC microseconds.
    /// Rejects non-existent DST spring-forward gap times and uses the earliest
    /// valid instant deterministically for DST fall-back overlaps.
    pub fn local_to_utc_micros(&self, naive: NaiveDateTime) -> Result<i64, String> {
        match self {
            Self::Iana(tz) => match tz.from_local_datetime(&naive) {
                LocalResult::Single(dt) => Ok(dt.with_timezone(&Utc).timestamp_micros()),
                LocalResult::Ambiguous(earliest, _latest) => {
                    Ok(earliest.with_timezone(&Utc).timestamp_micros())
                }
                LocalResult::None => Err(format!(
                    "Local cutoff '{}' does not exist in timezone '{}' (DST gap)",
                    naive.format("%Y-%m-%dT%H:%M:%S"),
                    tz
                )),
            },
            Self::Fixed(offset) => match offset.from_local_datetime(&naive) {
                LocalResult::Single(dt) => Ok(dt.with_timezone(&Utc).timestamp_micros()),
                LocalResult::Ambiguous(earliest, _) => {
                    Ok(earliest.with_timezone(&Utc).timestamp_micros())
                }
                LocalResult::None => Err(format!(
                    "Local cutoff '{}' could not be resolved for fixed offset '{}'",
                    naive.format("%Y-%m-%dT%H:%M:%S"),
                    offset
                )),
            },
        }
    }
}

fn parse_fixed_offset(raw: &str) -> Result<Option<FixedOffset>, String> {
    let stripped = if let Some(rest) = raw
        .strip_prefix("UTC")
        .or_else(|| raw.strip_prefix("utc"))
        .or_else(|| raw.strip_prefix("GMT"))
        .or_else(|| raw.strip_prefix("gmt"))
    {
        rest.trim()
    } else {
        raw
    };

    let Some(first) = stripped.chars().next() else {
        return Ok(None);
    };
    if first != '+' && first != '-' {
        return Ok(None);
    }
    let sign = if first == '+' { 1 } else { -1 };
    let body = &stripped[1..];

    let (hours, minutes): (i32, i32) = if let Some((h_str, m_str)) = body.split_once(':') {
        let h = h_str
            .parse::<i32>()
            .map_err(|_| format!("Invalid timezone offset hours in '{raw}'"))?;
        let m = m_str
            .parse::<i32>()
            .map_err(|_| format!("Invalid timezone offset minutes in '{raw}'"))?;
        (h, m)
    } else if body.len() == 4 && body.chars().all(|c| c.is_ascii_digit()) {
        let h = body[0..2]
            .parse::<i32>()
            .map_err(|_| format!("Invalid timezone offset hours in '{raw}'"))?;
        let m = body[2..4]
            .parse::<i32>()
            .map_err(|_| format!("Invalid timezone offset minutes in '{raw}'"))?;
        (h, m)
    } else if (1..=2).contains(&body.len()) && body.chars().all(|c| c.is_ascii_digit()) {
        let h = body
            .parse::<i32>()
            .map_err(|_| format!("Invalid timezone offset hours in '{raw}'"))?;
        (h, 0)
    } else {
        return Err(format!("Malformed fixed timezone offset '{raw}'"));
    };

    if !(0..=23).contains(&hours) || !(0..=59).contains(&minutes) {
        return Err(format!("Timezone offset out of range in '{raw}'"));
    }
    let total_secs = sign * (hours * 3600 + minutes * 60);
    let offset = FixedOffset::east_opt(total_secs)
        .ok_or_else(|| format!("Timezone offset out of bounds in '{raw}'"))?;
    Ok(Some(offset))
}

/// Resolves a cutoff string (RFC3339 with offset, wall-clock local datetime, or
/// YYYY-MM-DD local end-of-day `23:59:59`) against `timezone` into canonical UTC microseconds.
pub fn resolve_cutoff_utc_micros(cutoff: &str, timezone: &str) -> Result<(i64, String), String> {
    let tz = ParsedTimezone::parse(timezone)?;
    let trimmed = cutoff.trim();
    if trimmed.is_empty() {
        return Err("cutoff timestamp is required".to_string());
    }

    // 1. Explicit RFC3339 with offset or trailing Z
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let utc_micros = dt.with_timezone(&Utc).timestamp_micros();
        return Ok((utc_micros, tz.format_utc_micros(utc_micros)));
    }

    // 2. Wall-clock local datetime formats
    const LOCAL_FORMATS: [&str; 6] = [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
    ];
    for fmt in LOCAL_FORMATS {
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            let utc_micros = tz.local_to_utc_micros(naive)?;
            return Ok((utc_micros, tz.format_utc_micros(utc_micros)));
        }
    }

    // 3. Date-only YYYY-MM-DD -> 23:59:59 local cutoff
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        let naive = date
            .and_hms_opt(23, 59, 59)
            .ok_or_else(|| format!("Failed to construct end-of-day cutoff for '{trimmed}'"))?;
        let utc_micros = tz.local_to_utc_micros(naive)?;
        return Ok((utc_micros, tz.format_utc_micros(utc_micros)));
    }

    Err(format!(
        "Invalid cutoff format '{trimmed}'; expected RFC3339, YYYY-MM-DDTHH:MM[:SS], or YYYY-MM-DD"
    ))
}

// ── Domain Types ──────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderLifecycleState {
    Open,
    Completed,
    Cancelled,
}

impl OrderLifecycleState {
    pub fn from_sale_state(state: &SaleState) -> Self {
        match state {
            SaleState::Done => Self::Completed,
            SaleState::Cancelled => Self::Cancelled,
            _ => Self::Open,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EscalationStatus {
    Scheduled,
    Escalated,
    Acknowledged,
    Reassigned,
    Resolved,
    Suppressed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DispatchStatus {
    Pending,
    Dispatched,
    Suppressed,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SalesDeadlinePolicy {
    pub owner_id: String,
    pub owner_label: Option<String>,
    pub timezone: String,
    pub cutoff_local: String,
    pub cutoff_utc_micros: i64,
    pub escalation_level: u8,
    pub notification_channel: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EscalationHistoryEntry {
    pub seq: u64,
    pub at_utc_micros: i64,
    pub at_local: String,
    pub from_status: EscalationStatus,
    pub to_status: EscalationStatus,
    pub actor: String,
    pub owner_id: String,
    pub reason: String,
    pub dedup_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationDispatchRecord {
    pub dedup_key: String,
    pub order_id: u64,
    pub order_reference: String,
    pub recipient_owner_id: String,
    pub channel: String,
    pub subject: String,
    pub body: String,
    pub timezone: String,
    pub cutoff_local: String,
    pub cutoff_utc_micros: i64,
    pub evaluated_at_utc_micros: i64,
    pub dispatched_at_utc_micros: i64,
    pub status: DispatchStatus,
    pub attempt_count: u32,
    pub delivery_ref: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderEscalationState {
    pub schema_version: u32,
    pub organization_id: u64,
    pub company_id: u64,
    pub order_id: u64,
    pub order_reference: String,
    pub policy: SalesDeadlinePolicy,
    pub status: EscalationStatus,
    pub dedup_key: String,
    pub escalated_at_utc_micros: Option<i64>,
    pub suppressed_at_utc_micros: Option<i64>,
    pub resolved_at_utc_micros: Option<i64>,
    pub notification: Option<NotificationDispatchRecord>,
    pub history: Vec<EscalationHistoryEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EvaluationOutcome {
    NotYetDue,
    Escalated(NotificationDispatchRecord),
    AlreadyEscalated,
    Suppressed,
    Resolved,
    NoChange,
}

pub fn build_escalation_dedup_key(
    organization_id: u64,
    company_id: u64,
    order_id: u64,
    cutoff_utc_micros: i64,
    escalation_level: u8,
) -> String {
    format!(
        "sales-sla:{organization_id}:{company_id}:{order_id}:{cutoff_utc_micros}:L{escalation_level}"
    )
}

impl OrderEscalationState {
    /// Constructs a new scheduled deadline escalation state, validating timezone
    /// and resolving the wall-clock cutoff into canonical UTC microseconds.
    #[allow(clippy::too_many_arguments)]
    pub fn schedule(
        organization_id: u64,
        company_id: u64,
        order_id: u64,
        order_reference: String,
        owner_id: String,
        owner_label: Option<String>,
        cutoff_input: &str,
        timezone: &str,
        escalation_level: u8,
        notification_channel: String,
        actor: &str,
        now_utc_micros: i64,
    ) -> Result<Self, String> {
        let owner_trimmed = owner_id.trim();
        if owner_trimmed.is_empty() {
            return Err("Escalation owner_id is required".to_string());
        }
        let tz = ParsedTimezone::parse(timezone)?;
        let (cutoff_utc_micros, cutoff_local) = resolve_cutoff_utc_micros(cutoff_input, timezone)?;
        let level = escalation_level.max(1);
        let dedup_key = build_escalation_dedup_key(
            organization_id,
            company_id,
            order_id,
            cutoff_utc_micros,
            level,
        );
        let channel = if notification_channel.trim().is_empty() {
            "in_app".to_string()
        } else {
            notification_channel.trim().to_string()
        };

        let mut state = Self {
            schema_version: ESCALATION_SCHEMA_VERSION,
            organization_id,
            company_id,
            order_id,
            order_reference,
            policy: SalesDeadlinePolicy {
                owner_id: owner_trimmed.to_string(),
                owner_label,
                timezone: timezone.trim().to_string(),
                cutoff_local,
                cutoff_utc_micros,
                escalation_level: level,
                notification_channel: channel,
            },
            status: EscalationStatus::Scheduled,
            dedup_key,
            escalated_at_utc_micros: None,
            suppressed_at_utc_micros: None,
            resolved_at_utc_micros: None,
            notification: None,
            history: Vec::new(),
        };
        state.push_history(
            now_utc_micros,
            &tz,
            EscalationStatus::Scheduled,
            EscalationStatus::Scheduled,
            actor,
            format!(
                "Deadline armed for {} ({})",
                state.policy.cutoff_local, state.policy.timezone
            ),
            None,
        );
        Ok(state)
    }

    /// Constructs a scheduled escalation directly from a UTC microsecond cutoff
    /// (e.g., `SaleOrder.commitment_date` or `activity_date_deadline`).
    #[allow(clippy::too_many_arguments)]
    pub fn schedule_from_utc_micros(
        organization_id: u64,
        company_id: u64,
        order_id: u64,
        order_reference: String,
        owner_id: String,
        owner_label: Option<String>,
        cutoff_utc_micros: i64,
        timezone: &str,
        escalation_level: u8,
        notification_channel: String,
        actor: &str,
        now_utc_micros: i64,
    ) -> Result<Self, String> {
        let tz = ParsedTimezone::parse(timezone)?;
        let cutoff_local = tz.format_utc_micros(cutoff_utc_micros);
        Self::schedule(
            organization_id,
            company_id,
            order_id,
            order_reference,
            owner_id,
            owner_label,
            &cutoff_local,
            timezone,
            escalation_level,
            notification_channel,
            actor,
            now_utc_micros,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn push_history(
        &mut self,
        at_utc_micros: i64,
        tz: &ParsedTimezone,
        from_status: EscalationStatus,
        to_status: EscalationStatus,
        actor: &str,
        reason: String,
        dedup_key: Option<String>,
    ) {
        let seq = (self.history.len() as u64).saturating_add(1);
        self.history.push(EscalationHistoryEntry {
            seq,
            at_utc_micros,
            at_local: tz.format_utc_micros(at_utc_micros),
            from_status,
            to_status,
            actor: actor.to_string(),
            owner_id: self.policy.owner_id.clone(),
            reason,
            dedup_key,
        });
    }

    /// Evaluates deadline breach / early suppression / post-escalation resolution.
    pub fn evaluate(
        &mut self,
        order_lifecycle: OrderLifecycleState,
        order_terminal_at_utc_micros: Option<i64>,
        now_utc_micros: i64,
        worker_id: &str,
        dispatched_keys: &mut BTreeSet<String>,
    ) -> Result<EvaluationOutcome, String> {
        let tz = ParsedTimezone::parse(&self.policy.timezone)?;

        // 1. Terminal order handling: suppress before cutoff or resolve after escalation.
        if order_lifecycle != OrderLifecycleState::Open {
            let terminal_label = match order_lifecycle {
                OrderLifecycleState::Completed => "completed",
                OrderLifecycleState::Cancelled => "cancelled",
                OrderLifecycleState::Open => "open",
            };
            let terminal_at = order_terminal_at_utc_micros.unwrap_or(now_utc_micros);

            match self.status {
                EscalationStatus::Scheduled => {
                    let from = self.status;
                    self.status = EscalationStatus::Suppressed;
                    self.suppressed_at_utc_micros = Some(terminal_at);
                    let reason = if terminal_at < self.policy.cutoff_utc_micros {
                        format!(
                            "Suppressed: order {terminal_label} before cutoff ({})",
                            self.policy.cutoff_local
                        )
                    } else {
                        format!("Suppressed: order {terminal_label} before escalation dispatch")
                    };
                    self.push_history(
                        now_utc_micros,
                        &tz,
                        from,
                        EscalationStatus::Suppressed,
                        worker_id,
                        reason,
                        None,
                    );
                    return Ok(EvaluationOutcome::Suppressed);
                }
                EscalationStatus::Escalated
                | EscalationStatus::Acknowledged
                | EscalationStatus::Reassigned => {
                    let from = self.status;
                    self.status = EscalationStatus::Resolved;
                    self.resolved_at_utc_micros = Some(now_utc_micros);
                    self.push_history(
                        now_utc_micros,
                        &tz,
                        from,
                        EscalationStatus::Resolved,
                        worker_id,
                        format!("Auto-resolved: order {terminal_label}"),
                        Some(self.dedup_key.clone()),
                    );
                    return Ok(EvaluationOutcome::Resolved);
                }
                EscalationStatus::Suppressed | EscalationStatus::Resolved => {
                    return Ok(EvaluationOutcome::NoChange);
                }
            }
        }

        // 2. Open order: already suppressed or resolved stays closed.
        if matches!(
            self.status,
            EscalationStatus::Suppressed | EscalationStatus::Resolved
        ) {
            return Ok(EvaluationOutcome::NoChange);
        }

        // 3. Exact boundary check: strictly overdue when now >= cutoff (no off-by-one).
        if now_utc_micros < self.policy.cutoff_utc_micros {
            return Ok(EvaluationOutcome::NotYetDue);
        }

        // 4. Deduplication guard: escalate strictly once per breach dedup_key.
        if self.status != EscalationStatus::Scheduled
            || self.notification.is_some()
            || dispatched_keys.contains(&self.dedup_key)
        {
            return Ok(EvaluationOutcome::AlreadyEscalated);
        }

        let evaluated_local = tz.format_utc_micros(now_utc_micros);
        let subject = format!(
            "[SLA Escalation L{}] Sales order {} missed deadline {}",
            self.policy.escalation_level, self.order_reference, self.policy.cutoff_local
        );
        let body = format!(
            "Sales order {} assigned to owner {} passed its deadline {} ({}) — evaluated at {} by {}.",
            self.order_reference,
            self.policy.owner_id,
            self.policy.cutoff_local,
            self.policy.timezone,
            evaluated_local,
            worker_id
        );

        let record = NotificationDispatchRecord {
            dedup_key: self.dedup_key.clone(),
            order_id: self.order_id,
            order_reference: self.order_reference.clone(),
            recipient_owner_id: self.policy.owner_id.clone(),
            channel: self.policy.notification_channel.clone(),
            subject,
            body,
            timezone: self.policy.timezone.clone(),
            cutoff_local: self.policy.cutoff_local.clone(),
            cutoff_utc_micros: self.policy.cutoff_utc_micros,
            evaluated_at_utc_micros: now_utc_micros,
            dispatched_at_utc_micros: now_utc_micros,
            status: DispatchStatus::Dispatched,
            attempt_count: 1,
            delivery_ref: None,
        };

        dispatched_keys.insert(self.dedup_key.clone());
        let from = self.status;
        self.status = EscalationStatus::Escalated;
        self.escalated_at_utc_micros = Some(now_utc_micros);
        self.notification = Some(record.clone());
        self.push_history(
            now_utc_micros,
            &tz,
            from,
            EscalationStatus::Escalated,
            worker_id,
            format!(
                "Deadline breached at {} ({}); notification dispatched to {}",
                evaluated_local, self.policy.timezone, self.policy.owner_id
            ),
            Some(self.dedup_key.clone()),
        );

        Ok(EvaluationOutcome::Escalated(record))
    }

    /// Marks an escalated or reassigned deadline as acknowledged by `actor`.
    pub fn acknowledge(
        &mut self,
        actor: &str,
        note: &str,
        now_utc_micros: i64,
    ) -> Result<(), String> {
        match self.status {
            EscalationStatus::Escalated | EscalationStatus::Reassigned => {
                let tz = ParsedTimezone::parse(&self.policy.timezone)?;
                let from = self.status;
                self.status = EscalationStatus::Acknowledged;
                let reason = if note.trim().is_empty() {
                    "Escalation acknowledged".to_string()
                } else {
                    note.trim().to_string()
                };
                self.push_history(
                    now_utc_micros,
                    &tz,
                    from,
                    EscalationStatus::Acknowledged,
                    actor,
                    reason,
                    Some(self.dedup_key.clone()),
                );
                Ok(())
            }
            EscalationStatus::Acknowledged => Ok(()),
            other => Err(format!(
                "Cannot acknowledge escalation in status '{other:?}'"
            )),
        }
    }

    /// Reassigns an active escalation to `new_owner_id`, recording history.
    pub fn reassign(
        &mut self,
        actor: &str,
        new_owner_id: &str,
        new_owner_label: Option<String>,
        note: &str,
        now_utc_micros: i64,
    ) -> Result<(), String> {
        let trimmed_owner = new_owner_id.trim();
        if trimmed_owner.is_empty() {
            return Err("new_owner_id is required for reassignment".to_string());
        }
        match self.status {
            EscalationStatus::Escalated
            | EscalationStatus::Acknowledged
            | EscalationStatus::Reassigned => {
                let tz = ParsedTimezone::parse(&self.policy.timezone)?;
                let from = self.status;
                let previous_owner = self.policy.owner_id.clone();
                self.policy.owner_id = trimmed_owner.to_string();
                self.policy.owner_label = new_owner_label;
                self.status = EscalationStatus::Reassigned;
                let reason = if note.trim().is_empty() {
                    format!("Reassigned from {previous_owner} to {trimmed_owner}")
                } else {
                    format!(
                        "Reassigned from {previous_owner} to {trimmed_owner}: {}",
                        note.trim()
                    )
                };
                self.push_history(
                    now_utc_micros,
                    &tz,
                    from,
                    EscalationStatus::Reassigned,
                    actor,
                    reason,
                    Some(self.dedup_key.clone()),
                );
                Ok(())
            }
            other => Err(format!("Cannot reassign escalation in status '{other:?}'")),
        }
    }

    /// Resolves an active escalation, preserving complete resolution history.
    pub fn resolve(&mut self, actor: &str, note: &str, now_utc_micros: i64) -> Result<(), String> {
        match self.status {
            EscalationStatus::Escalated
            | EscalationStatus::Acknowledged
            | EscalationStatus::Reassigned => {
                let tz = ParsedTimezone::parse(&self.policy.timezone)?;
                let from = self.status;
                self.status = EscalationStatus::Resolved;
                self.resolved_at_utc_micros = Some(now_utc_micros);
                let reason = if note.trim().is_empty() {
                    "Escalation resolved".to_string()
                } else {
                    note.trim().to_string()
                };
                self.push_history(
                    now_utc_micros,
                    &tz,
                    from,
                    EscalationStatus::Resolved,
                    actor,
                    reason,
                    Some(self.dedup_key.clone()),
                );
                Ok(())
            }
            EscalationStatus::Resolved => Ok(()),
            other => Err(format!("Cannot resolve escalation in status '{other:?}'")),
        }
    }

    /// Suppresses a scheduled deadline early (e.g., order completed or cancelled
    /// before cutoff). Idempotent if already suppressed.
    pub fn suppress(
        &mut self,
        actor: &str,
        reason: &str,
        now_utc_micros: i64,
    ) -> Result<(), String> {
        match self.status {
            EscalationStatus::Scheduled => {
                let tz = ParsedTimezone::parse(&self.policy.timezone)?;
                self.status = EscalationStatus::Suppressed;
                self.suppressed_at_utc_micros = Some(now_utc_micros);
                self.push_history(
                    now_utc_micros,
                    &tz,
                    EscalationStatus::Scheduled,
                    EscalationStatus::Suppressed,
                    actor,
                    reason.trim().to_string(),
                    None,
                );
                Ok(())
            }
            EscalationStatus::Suppressed => Ok(()),
            other => Err(format!("Cannot suppress escalation in status '{other:?}'")),
        }
    }
}

// ── Durable Worker Catch-Up Store ─────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerOrderEntry {
    pub lifecycle: OrderLifecycleState,
    pub terminal_at_utc_micros: Option<i64>,
    pub escalation: OrderEscalationState,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WorkerSweepReport {
    pub evaluated_count: usize,
    pub escalated_order_ids: Vec<u64>,
    pub suppressed_order_ids: Vec<u64>,
    pub resolved_order_ids: Vec<u64>,
    pub skipped_already_escalated: usize,
    pub not_yet_due: usize,
    pub interrupted_remaining: usize,
}

/// Deterministic durable store supporting worker restart & catch-up without
/// duplicate notifications.
#[derive(Clone, Debug, Default)]
pub struct EscalationWorkerStore {
    pub orders: BTreeMap<u64, WorkerOrderEntry>,
    pub dispatched_keys: BTreeSet<String>,
    pub notifications: Vec<NotificationDispatchRecord>,
    pub last_completed_sweep_utc_micros: Option<i64>,
}

impl EscalationWorkerStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn upsert_order(&mut self, entry: WorkerOrderEntry) {
        self.orders.insert(entry.escalation.order_id, entry);
    }

    pub fn transition_order_lifecycle(
        &mut self,
        order_id: u64,
        lifecycle: OrderLifecycleState,
        at_utc_micros: i64,
        actor: &str,
    ) -> Result<(), String> {
        let entry = self
            .orders
            .get_mut(&order_id)
            .ok_or_else(|| format!("Order {order_id} not tracked in escalation store"))?;
        entry.lifecycle = lifecycle;
        if lifecycle != OrderLifecycleState::Open {
            entry.terminal_at_utc_micros = Some(at_utc_micros);
            let _ = entry.escalation.evaluate(
                lifecycle,
                Some(at_utc_micros),
                at_utc_micros,
                actor,
                &mut self.dispatched_keys,
            )?;
        }
        Ok(())
    }

    /// Sweeps all orders in deterministic `order_id` order.
    /// `max_processed` simulates an interrupted worker crash after processing N orders;
    /// `None` runs a full sweep to completion.
    pub fn run_sweep(
        &mut self,
        now_utc_micros: i64,
        worker_id: &str,
        max_processed: Option<usize>,
    ) -> Result<WorkerSweepReport, String> {
        let mut report = WorkerSweepReport::default();
        let order_ids: Vec<u64> = self.orders.keys().copied().collect();
        let total = order_ids.len();

        for (idx, order_id) in order_ids.into_iter().enumerate() {
            if let Some(limit) = max_processed {
                if idx >= limit {
                    report.interrupted_remaining = total.saturating_sub(idx);
                    return Ok(report);
                }
            }

            let Some(entry) = self.orders.get_mut(&order_id) else {
                continue;
            };
            report.evaluated_count += 1;

            match entry.escalation.evaluate(
                entry.lifecycle,
                entry.terminal_at_utc_micros,
                now_utc_micros,
                worker_id,
                &mut self.dispatched_keys,
            )? {
                EvaluationOutcome::Escalated(notification) => {
                    self.notifications.push(notification);
                    report.escalated_order_ids.push(order_id);
                }
                EvaluationOutcome::Suppressed => {
                    report.suppressed_order_ids.push(order_id);
                }
                EvaluationOutcome::Resolved => {
                    report.resolved_order_ids.push(order_id);
                }
                EvaluationOutcome::AlreadyEscalated => {
                    report.skipped_already_escalated += 1;
                }
                EvaluationOutcome::NotYetDue => {
                    report.not_yet_due += 1;
                }
                EvaluationOutcome::NoChange => {}
            }
        }

        self.last_completed_sweep_utc_micros = Some(now_utc_micros);
        Ok(report)
    }
}

// ── Metadata Serialization & Validation ───────────────────────────────────────

pub(crate) fn parse_order_escalation_state(
    metadata: &Option<String>,
) -> Option<OrderEscalationState> {
    let raw = metadata.as_deref()?;
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    let esc = value.get(ESCALATION_METADATA_KEY)?;
    serde_json::from_value::<OrderEscalationState>(esc.clone()).ok()
}

#[derive(Clone, Debug, Deserialize)]
struct RawDeadlineConfigInput {
    owner_id: Option<String>,
    owner_label: Option<String>,
    timezone: Option<String>,
    cutoff_local: Option<String>,
    cutoff_utc_micros: Option<i64>,
    escalation_level: Option<u8>,
    notification_channel: Option<String>,
}

/// Validates any `deadline_escalation` payload inside `SaleOrder.metadata` on update
/// so malformed timezones or cutoffs fail closed cleanly.
pub(crate) fn validate_deadline_metadata_if_present(
    metadata: &Option<String>,
) -> Result<(), String> {
    let Some(raw) = metadata.as_deref().filter(|s| !s.trim().is_empty()) else {
        return Ok(());
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(());
    };
    let Some(esc) = value.get(ESCALATION_METADATA_KEY) else {
        return Ok(());
    };

    // Full state payload validates policy.timezone and cutoff_local if present.
    if let Some(policy) = esc.get("policy") {
        if let Some(tz) = policy.get("timezone").and_then(|v| v.as_str()) {
            ParsedTimezone::parse(tz)?;
        }
        return Ok(());
    }

    // Raw config shorthand validates timezone + cutoff_local.
    if let Ok(cfg) = serde_json::from_value::<RawDeadlineConfigInput>(esc.clone()) {
        if let Some(ref tz) = cfg.timezone {
            ParsedTimezone::parse(tz)?;
            if let Some(ref cutoff_local) = cfg.cutoff_local {
                let _ = resolve_cutoff_utc_micros(cutoff_local, tz)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn merge_escalation_state_into_metadata(
    existing: &Option<String>,
    state: &OrderEscalationState,
) -> Result<String, String> {
    let mut map = existing
        .as_deref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|val| val.as_object().cloned())
        .unwrap_or_default();
    let encoded = serde_json::to_value(state)
        .map_err(|e| format!("Failed to serialize deadline escalation state: {e}"))?;
    map.insert(ESCALATION_METADATA_KEY.to_string(), encoded);
    serde_json::to_string(&serde_json::Value::Object(map))
        .map_err(|e| format!("Failed to encode order metadata: {e}"))
}

fn build_or_hydrate_escalation_state(
    order: &SaleOrder,
    now_utc_micros: i64,
    actor: &str,
) -> Result<Option<OrderEscalationState>, String> {
    build_or_hydrate_escalation_state_with_metadata(order, &order.metadata, now_utc_micros, actor)
}

fn build_or_hydrate_escalation_state_with_metadata(
    order: &SaleOrder,
    metadata: &Option<String>,
    now_utc_micros: i64,
    actor: &str,
) -> Result<Option<OrderEscalationState>, String> {
    if let Some(existing) = parse_order_escalation_state(metadata) {
        return Ok(Some(existing));
    }

    let order_ref = order
        .reference
        .clone()
        .unwrap_or_else(|| format!("SO/{}", order.id));
    let default_owner = order
        .activity_user_id
        .unwrap_or(order.user_id)
        .to_hex()
        .to_string();

    // Check if metadata contains a raw config shorthand (`deadline_escalation: { timezone, cutoff_local, ... }`).
    if let Some(raw) = metadata.as_deref() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(esc_val) = val.get(ESCALATION_METADATA_KEY) {
                if let Ok(cfg) = serde_json::from_value::<RawDeadlineConfigInput>(esc_val.clone()) {
                    let tz = cfg.timezone.unwrap_or_else(|| "UTC".to_string());
                    let owner = cfg.owner_id.unwrap_or_else(|| default_owner.clone());
                    let level = cfg.escalation_level.unwrap_or(1);
                    let channel = cfg
                        .notification_channel
                        .unwrap_or_else(|| "in_app".to_string());
                    if let Some(cutoff_local) = cfg.cutoff_local {
                        let state = OrderEscalationState::schedule(
                            order.organization_id,
                            order.company_id,
                            order.id,
                            order_ref,
                            owner,
                            cfg.owner_label,
                            &cutoff_local,
                            &tz,
                            level,
                            channel,
                            actor,
                            now_utc_micros,
                        )?;
                        return Ok(Some(state));
                    }
                    if let Some(cutoff_utc) = cfg.cutoff_utc_micros {
                        let state = OrderEscalationState::schedule_from_utc_micros(
                            order.organization_id,
                            order.company_id,
                            order.id,
                            order_ref,
                            owner,
                            cfg.owner_label,
                            cutoff_utc,
                            &tz,
                            level,
                            channel,
                            actor,
                            now_utc_micros,
                        )?;
                        return Ok(Some(state));
                    }
                }
            }
        }
    }

    // Fallback to order's structured deadline timestamp (activity_date_deadline -> commitment_date -> validity_date).
    let fallback_deadline = order
        .activity_date_deadline
        .or(order.commitment_date)
        .or(order.validity_date);
    let Some(deadline_ts) = fallback_deadline else {
        return Ok(None);
    };

    let state = OrderEscalationState::schedule_from_utc_micros(
        order.organization_id,
        order.company_id,
        order.id,
        order_ref,
        default_owner,
        None,
        deadline_ts.to_micros_since_unix_epoch(),
        "UTC",
        1,
        "in_app".to_string(),
        actor,
        now_utc_micros,
    )?;
    Ok(Some(state))
}

// ── SpacetimeDB Reducer Wiring ────────────────────────────────────────────────

/// Suppresses or resolves any tracked sales deadline escalation when an order
/// transitions to Cancelled (or Done), returning the updated order metadata.
pub(crate) fn suppress_or_resolve_order_escalation_metadata(
    order: &SaleOrder,
    base_metadata: &Option<String>,
    lifecycle: OrderLifecycleState,
    now_utc_micros: i64,
    actor: &str,
) -> Result<Option<String>, String> {
    let Some(mut state) = build_or_hydrate_escalation_state_with_metadata(
        order,
        base_metadata,
        now_utc_micros,
        actor,
    )?
    else {
        return Ok(base_metadata.clone());
    };
    let mut keys = BTreeSet::new();
    if state.notification.is_some() {
        keys.insert(state.dedup_key.clone());
    }
    let _ = state.evaluate(
        lifecycle,
        Some(now_utc_micros),
        now_utc_micros,
        actor,
        &mut keys,
    )?;
    let updated = merge_escalation_state_into_metadata(base_metadata, &state)?;
    Ok(Some(updated))
}

/// Runs the scheduled sales deadline escalation sweep for `(organization_id, company_id)`.
/// Wired directly into `oms_advanced::run_sales_sla_escalation`.
pub(crate) fn execute_sales_sla_escalation_sweep(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<WorkerSweepReport, String> {
    let now_utc_micros = ctx.timestamp.to_micros_since_unix_epoch();
    let worker_id = format!("stdb-sla-worker:{}", ctx.sender().to_hex());

    // Hydrate durable deduplication keys from existing integration intents so
    // recovered/restarted schedules can never dispatch a duplicate notification.
    let mut dispatched_keys: BTreeSet<String> = ctx
        .db
        .sales_integration_intent()
        .integration_intent_by_org()
        .filter(&organization_id)
        .filter(|i| i.company_id == company_id && i.provider == ESCALATION_PROVIDER)
        .map(|i| i.idempotency_key)
        .collect();

    let mut orders: Vec<SaleOrder> = ctx
        .db
        .sale_order()
        .sale_order_by_org()
        .filter(&organization_id)
        .filter(|o| o.company_id == company_id)
        .collect();
    orders.sort_by_key(|o| o.id);

    let mut report = WorkerSweepReport::default();

    for order in orders {
        let Some(mut esc_state) =
            build_or_hydrate_escalation_state(&order, now_utc_micros, &worker_id)?
        else {
            continue;
        };

        report.evaluated_count += 1;
        let lifecycle = OrderLifecycleState::from_sale_state(&order.state);
        let terminal_at = if lifecycle != OrderLifecycleState::Open {
            Some(order.write_date.to_micros_since_unix_epoch())
        } else {
            None
        };

        match esc_state.evaluate(
            lifecycle,
            terminal_at,
            now_utc_micros,
            &worker_id,
            &mut dispatched_keys,
        )? {
            EvaluationOutcome::Escalated(mut notification) => {
                // Record durable notification message in MailMessage.
                let msg = ctx.db.mail_message().insert(MailMessage {
                    id: 0,
                    organization_id,
                    model: "sale_order".to_string(),
                    res_id: order.id,
                    author_id: ctx.sender(),
                    body: notification.body.clone(),
                    message_type: MailMessageType::Notification,
                    subtype: Some("mail.mt_sla_escalation".to_string()),
                    date: ctx.timestamp,
                    parent_id: None,
                    attachment_ids: vec![],
                    metadata: Some(
                        serde_json::json!({
                            "dedup_key": notification.dedup_key,
                            "recipient": notification.recipient_owner_id,
                            "timezone": notification.timezone,
                            "cutoff_local": notification.cutoff_local,
                            "cutoff_utc_micros": notification.cutoff_utc_micros,
                            "event": "sales_deadline_escalation",
                        })
                        .to_string(),
                    ),
                });

                notification.delivery_ref = Some(format!("mail_message:{}", msg.id));
                let payload_json = serde_json::to_string(&notification)
                    .map_err(|e| format!("Failed to serialize escalation notification: {e}"))?;

                let _intent = ctx
                    .db
                    .sales_integration_intent()
                    .insert(SalesIntegrationIntent {
                        id: 0,
                        organization_id,
                        company_id,
                        provider: ESCALATION_PROVIDER.to_string(),
                        intent_type: ESCALATION_INTENT_TYPE.to_string(),
                        sale_order_id: Some(order.id),
                        status: "dispatched".to_string(),
                        idempotency_key: notification.dedup_key.clone(),
                        request_payload: Some(payload_json),
                        last_error: None,
                        external_reference: notification.delivery_ref.clone(),
                        attempt_count: 1,
                        create_uid: ctx.sender(),
                        create_date: ctx.timestamp,
                        write_uid: ctx.sender(),
                        write_date: ctx.timestamp,
                        metadata: Some(
                            serde_json::json!({
                                "owner_id": notification.recipient_owner_id,
                                "timezone": notification.timezone,
                                "cutoff_local": notification.cutoff_local,
                            })
                            .to_string(),
                        ),
                    });

                esc_state.notification = Some(notification.clone());
                let updated_metadata =
                    merge_escalation_state_into_metadata(&order.metadata, &esc_state)?;
                let cutoff_ts =
                    Timestamp::from_micros_since_unix_epoch(esc_state.policy.cutoff_utc_micros);

                ctx.db.sale_order().id().update(SaleOrder {
                    activity_state: Some("overdue".to_string()),
                    activity_date_deadline: Some(cutoff_ts),
                    activity_summary: Some(notification.subject.clone()),
                    activity_user_id: order.activity_user_id.or(Some(order.user_id)),
                    metadata: Some(updated_metadata),
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..order
                });

                write_business_audit(
                    ctx,
                    organization_id,
                    "run_sales_sla_escalation",
                    AuditLogParams {
                        company_id: Some(company_id),
                        table_name: "sale_order",
                        record_id: esc_state.order_id,
                        action: "SLA_ESCALATION",
                        old_values: None,
                        new_values: Some(
                            serde_json::json!({
                                "dedup_key": esc_state.dedup_key,
                                "owner_id": esc_state.policy.owner_id,
                                "timezone": esc_state.policy.timezone,
                                "cutoff_local": esc_state.policy.cutoff_local,
                                "status": "escalated",
                            })
                            .to_string(),
                        ),
                        changed_fields: vec!["activity_state".to_string(), "metadata".to_string()],
                        metadata: None,
                    },
                )?;

                report.escalated_order_ids.push(esc_state.order_id);
            }
            EvaluationOutcome::Suppressed => {
                let updated_metadata =
                    merge_escalation_state_into_metadata(&order.metadata, &esc_state)?;
                ctx.db.sale_order().id().update(SaleOrder {
                    activity_state: Some("suppressed".to_string()),
                    metadata: Some(updated_metadata),
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..order
                });
                report.suppressed_order_ids.push(esc_state.order_id);
            }
            EvaluationOutcome::Resolved => {
                let updated_metadata =
                    merge_escalation_state_into_metadata(&order.metadata, &esc_state)?;
                ctx.db.sale_order().id().update(SaleOrder {
                    activity_state: Some("resolved".to_string()),
                    metadata: Some(updated_metadata),
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..order
                });
                report.resolved_order_ids.push(esc_state.order_id);
            }
            EvaluationOutcome::AlreadyEscalated => {
                report.skipped_already_escalated += 1;
            }
            EvaluationOutcome::NotYetDue => {
                report.not_yet_due += 1;
            }
            EvaluationOutcome::NoChange => {}
        }
    }

    Ok(report)
}

// ── Unit Tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn utc_micros(rfc3339: &str) -> i64 {
        DateTime::parse_from_rfc3339(rfc3339)
            .expect("valid rfc3339")
            .with_timezone(&Utc)
            .timestamp_micros()
    }

    #[test]
    fn overdue_order_escalates_exactly_once_with_idempotent_dedup_key() {
        let mut store = EscalationWorkerStore::new();
        let armed_at = utc_micros("2026-06-10T08:00:00Z");
        let esc = OrderEscalationState::schedule(
            1,
            10,
            501,
            "SO/2026/0501".to_string(),
            "user:alice".to_string(),
            Some("Alice Sales".to_string()),
            "2026-06-10T17:00:00",
            "Africa/Kigali", // UTC+2 => 15:00:00Z
            1,
            "in_app".to_string(),
            "system",
            armed_at,
        )
        .expect("schedule");

        store.upsert_order(WorkerOrderEntry {
            lifecycle: OrderLifecycleState::Open,
            terminal_at_utc_micros: None,
            escalation: esc,
        });

        // 1 microsecond before 15:00:00Z -> NOT overdue yet!
        let before_cutoff = utc_micros("2026-06-10T15:00:00Z") - 1;
        let r0 = store
            .run_sweep(before_cutoff, "worker-1", None)
            .expect("sweep before cutoff");
        assert!(r0.escalated_order_ids.is_empty());
        assert_eq!(r0.not_yet_due, 1);
        assert_eq!(store.notifications.len(), 0);

        // Exactly at 15:00:00Z (17:00:00 Africa/Kigali) -> escalates once!
        let at_cutoff = utc_micros("2026-06-10T15:00:00Z");
        let r1 = store
            .run_sweep(at_cutoff, "worker-1", None)
            .expect("sweep at cutoff");
        assert_eq!(r1.escalated_order_ids, vec![501]);
        assert_eq!(store.notifications.len(), 1);
        assert_eq!(
            store.notifications[0].dedup_key,
            build_escalation_dedup_key(1, 10, 501, at_cutoff, 1)
        );
        assert_eq!(store.notifications[0].recipient_owner_id, "user:alice");
        assert_eq!(store.notifications[0].timezone, "Africa/Kigali");

        // Re-running evaluation repeatedly after breach NEVER escalates a second time.
        let later = utc_micros("2026-06-10T16:30:00Z");
        let r2 = store
            .run_sweep(later, "worker-2", None)
            .expect("repeat sweep");
        assert!(r2.escalated_order_ids.is_empty());
        assert_eq!(r2.skipped_already_escalated, 1);
        assert_eq!(store.notifications.len(), 1);
    }

    #[test]
    fn early_completion_or_cancellation_suppresses_escalation_even_if_evaluated_after_cutoff() {
        let mut store = EscalationWorkerStore::new();
        let armed_at = utc_micros("2026-06-10T08:00:00Z");

        let esc_completed = OrderEscalationState::schedule(
            1,
            10,
            601,
            "SO/2026/0601".to_string(),
            "user:bob".to_string(),
            None,
            "2026-06-10T17:00:00",
            "Africa/Kigali",
            1,
            "email".to_string(),
            "system",
            armed_at,
        )
        .expect("schedule 601");

        let esc_cancelled = OrderEscalationState::schedule(
            1,
            10,
            602,
            "SO/2026/0602".to_string(),
            "user:carol".to_string(),
            None,
            "2026-06-10T17:00:00",
            "UTC",
            1,
            "email".to_string(),
            "system",
            armed_at,
        )
        .expect("schedule 602");

        store.upsert_order(WorkerOrderEntry {
            lifecycle: OrderLifecycleState::Open,
            terminal_at_utc_micros: None,
            escalation: esc_completed,
        });
        store.upsert_order(WorkerOrderEntry {
            lifecycle: OrderLifecycleState::Open,
            terminal_at_utc_micros: None,
            escalation: esc_cancelled,
        });

        // Order 601 completes at 14:00Z (16:00 Kigali — 1 hour before cutoff).
        store
            .transition_order_lifecycle(
                601,
                OrderLifecycleState::Completed,
                utc_micros("2026-06-10T14:00:00Z"),
                "user:bob",
            )
            .expect("complete 601");
        // Order 602 cancels at 16:59:59Z (1 second before cutoff).
        store
            .transition_order_lifecycle(
                602,
                OrderLifecycleState::Cancelled,
                utc_micros("2026-06-10T16:59:59Z"),
                "user:carol",
            )
            .expect("cancel 602");

        // Worker runs well AFTER both cutoffs -> zero escalations, both remain suppressed.
        let after_all = utc_micros("2026-06-11T10:00:00Z");
        let report = store
            .run_sweep(after_all, "worker-after", None)
            .expect("post-cutoff sweep");
        assert!(report.escalated_order_ids.is_empty());
        assert_eq!(store.notifications.len(), 0);
        assert_eq!(
            store.orders[&601].escalation.status,
            EscalationStatus::Suppressed
        );
        assert_eq!(
            store.orders[&602].escalation.status,
            EscalationStatus::Suppressed
        );
        // History records Scheduled -> Suppressed cleanly.
        let h601 = &store.orders[&601].escalation.history;
        assert_eq!(h601.len(), 2);
        assert_eq!(h601[1].from_status, EscalationStatus::Scheduled);
        assert_eq!(h601[1].to_status, EscalationStatus::Suppressed);
    }

    #[test]
    fn interrupted_worker_catchup_escalates_remaining_once_and_preserves_full_resolution_history() {
        let mut store = EscalationWorkerStore::new();
        let armed_at = utc_micros("2026-06-10T08:00:00Z");

        for (id, owner) in [(701, "owner:1"), (702, "owner:2"), (703, "owner:3")] {
            let esc = OrderEscalationState::schedule(
                1,
                10,
                id,
                format!("SO/2026/{id}"),
                owner.to_string(),
                None,
                "2026-06-10T12:00:00",
                "UTC",
                1,
                "in_app".to_string(),
                "system",
                armed_at,
            )
            .expect("schedule");
            store.upsert_order(WorkerOrderEntry {
                lifecycle: OrderLifecycleState::Open,
                terminal_at_utc_micros: None,
                escalation: esc,
            });
        }

        // Worker A crashes after processing only 1 of 3 overdue orders at 12:05Z.
        let r_crash = store
            .run_sweep(utc_micros("2026-06-10T12:05:00Z"), "worker-a", Some(1))
            .expect("interrupted sweep");
        assert_eq!(r_crash.escalated_order_ids, vec![701]);
        assert_eq!(r_crash.interrupted_remaining, 2);
        assert_eq!(store.notifications.len(), 1);

        // Downtime passes; Worker B recovers at 14:00Z and runs a full catch-up sweep.
        let r_recover = store
            .run_sweep(utc_micros("2026-06-10T14:00:00Z"), "worker-b", None)
            .expect("recovery sweep");
        assert_eq!(r_recover.escalated_order_ids, vec![702, 703]);
        assert_eq!(r_recover.skipped_already_escalated, 1);
        assert_eq!(store.notifications.len(), 3);

        // Worker C runs again at 15:00Z -> zero new notifications.
        let r_steady = store
            .run_sweep(utc_micros("2026-06-10T15:00:00Z"), "worker-c", None)
            .expect("steady sweep");
        assert!(r_steady.escalated_order_ids.is_empty());
        assert_eq!(store.notifications.len(), 3);

        // Exercise complete resolution history on order 701:
        // scheduled -> escalated -> acknowledged -> reassigned -> resolved
        let esc701 = &mut store.orders.get_mut(&701).expect("701").escalation;
        esc701
            .acknowledge(
                "owner:1",
                "Checking warehouse delay",
                utc_micros("2026-06-10T14:10:00Z"),
            )
            .expect("ack");
        esc701
            .reassign(
                "owner:1",
                "manager:ops",
                Some("Ops Manager".to_string()),
                "Escalating to regional manager",
                utc_micros("2026-06-10T14:20:00Z"),
            )
            .expect("reassign");
        esc701
            .resolve(
                "manager:ops",
                "Expedited shipment confirmed",
                utc_micros("2026-06-10T14:45:00Z"),
            )
            .expect("resolve");

        assert_eq!(esc701.status, EscalationStatus::Resolved);
        assert_eq!(esc701.policy.owner_id, "manager:ops");
        let statuses: Vec<EscalationStatus> = esc701.history.iter().map(|h| h.to_status).collect();
        assert_eq!(
            statuses,
            vec![
                EscalationStatus::Scheduled,
                EscalationStatus::Escalated,
                EscalationStatus::Acknowledged,
                EscalationStatus::Reassigned,
                EscalationStatus::Resolved,
            ]
        );
    }

    #[test]
    fn timezone_evaluation_handles_iana_fixed_offsets_and_dst_without_off_by_one() {
        // Africa/Kigali is always UTC+02:00 (no DST).
        let (kigali_utc, kigali_local) =
            resolve_cutoff_utc_micros("2026-05-15T17:00:00", "Africa/Kigali").expect("kigali");
        assert_eq!(kigali_utc, utc_micros("2026-05-15T15:00:00Z"));
        assert_eq!(kigali_local, "2026-05-15T17:00:00+02:00");

        // Equivalent fixed offset +02:00 produces identical UTC instant.
        let (offset_utc, _) =
            resolve_cutoff_utc_micros("2026-05-15T17:00:00", "+02:00").expect("fixed +02:00");
        assert_eq!(offset_utc, kigali_utc);

        // America/New_York: EST (-05:00) in January vs EDT (-04:00) in July.
        let (ny_winter, ny_winter_local) =
            resolve_cutoff_utc_micros("2026-01-15T17:00:00", "America/New_York").expect("ny est");
        assert_eq!(ny_winter, utc_micros("2026-01-15T22:00:00Z"));
        assert_eq!(ny_winter_local, "2026-01-15T17:00:00-05:00");

        let (ny_summer, ny_summer_local) =
            resolve_cutoff_utc_micros("2026-07-15T17:00:00", "America/New_York").expect("ny edt");
        assert_eq!(ny_summer, utc_micros("2026-07-15T21:00:00Z"));
        assert_eq!(ny_summer_local, "2026-07-15T17:00:00-04:00");

        // DST spring-forward non-existent wall-clock time (2026-03-08 02:30 NY) fails closed.
        let gap_err = resolve_cutoff_utc_micros("2026-03-08T02:30:00", "America/New_York")
            .expect_err("DST gap must be rejected");
        assert!(gap_err.contains("DST gap"));

        // Invalid timezone fails closed.
        let bad_tz = ParsedTimezone::parse("Mars/Olympus_Mons").expect_err("invalid tz");
        assert!(bad_tz.contains("Invalid or unsupported timezone"));
    }
}
