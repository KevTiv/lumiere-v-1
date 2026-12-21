//! Commercial agreement notice dates, renewal decisions, and reminder scheduling (AGR-02).
//!
//! Integrates with existing Lumière `Activity` reminder mechanics via deterministic
//! `ActivityReminderBlueprint` projections and serializes cleanly alongside
//! `CommercialAgreement` in `Document.metadata` (zero schema drift).

use std::collections::BTreeSet;

use chrono::{Days, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use super::commercial_agreements::{
    parse_iso_date, AgreementCommitment, AgreementError, AmendmentApplicationResult,
    CommercialAgreement, CommitmentEvidence, CommitmentStatus,
};

/// Default reminder lead times in calendar days before a notice deadline.
pub const DEFAULT_NOTICE_REMINDER_LEAD_DAYS: &[u32] = &[30, 14, 7, 1, 0];

/// Kind of scheduled commercial agreement reminder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReminderKind {
    NoticeLead,
    NoticeCutoff,
    RenewalDecisionDue,
    CommitmentDue,
}

/// Lifecycle state of an individual scheduled reminder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReminderStatus {
    Scheduled,
    Sent,
    Acknowledged,
    Superseded,
    Cancelled,
}

/// Deterministic scheduled reminder tied to a specific effective agreement version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledReminder {
    pub reminder_id: String,
    pub agreement_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub effective_version: u32,
    pub kind: ReminderKind,
    pub commitment_id: Option<String>,
    pub survives_termination: bool,
    /// Calendar date (YYYY-MM-DD) when the reminder fires.
    pub scheduled_for_date: String,
    /// UTC timestamp in microseconds (17:00 UTC on `scheduled_for_date`).
    pub scheduled_for_micros: i64,
    /// Authoritative deadline date (YYYY-MM-DD) this reminder precedes.
    pub cutoff_date: String,
    pub days_before_cutoff: u32,
    pub recipient_actor: String,
    pub status: ReminderStatus,
    pub superseded_by_version: Option<u32>,
    pub superseded_at_micros: Option<i64>,
    pub cancelled_reason: Option<String>,
    pub cancelled_at_micros: Option<i64>,
    pub sent_at_micros: Option<i64>,
    pub activity_summary: String,
}

/// Lifecycle state of a renewal decision record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RenewalDecisionStatus {
    Pending,
    Renew,
    Renegotiate,
    Terminate,
    Superseded,
    Cancelled,
}

impl RenewalDecisionStatus {
    /// Returns true if this decision is the active decision for the current effective term.
    #[must_use]
    pub const fn is_active(self) -> bool {
        matches!(
            self,
            Self::Pending | Self::Renew | Self::Renegotiate | Self::Terminate
        )
    }
}

/// Renewal decision tracked per active effective term.
///
/// Invariant: an active renewable agreement has **exactly one** active renewal decision at any
/// time; amendments supersede prior active decisions while preserving their history and evidence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewalDecision {
    pub decision_id: String,
    pub agreement_id: String,
    pub effective_version: u32,
    pub term_end_date: String,
    pub notice_deadline_date: String,
    pub missed_notice_deadline: bool,
    pub status: RenewalDecisionStatus,
    pub owner_actor: String,
    pub decided_by: Option<String>,
    pub decided_at_micros: Option<i64>,
    pub rationale: Option<String>,
    pub delivery_evidence: Vec<CommitmentEvidence>,
    /// A renewal or non-renewal vote alone cannot prove notice was delivered/received.
    pub notice_delivery_verified: bool,
    pub superseded_by_decision_id: Option<String>,
}

/// Append-only evidence/history record preserved across amendments, termination, and archival.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalEvidenceRecord {
    pub record_id: String,
    pub effective_version: u32,
    pub recorded_at_micros: i64,
    pub kind: String,
    pub actor: String,
    pub summary: String,
    pub checksum: Option<String>,
}

/// Delta returned when an amendment replaces future scheduled reminders.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AmendmentScheduleDelta {
    pub superseded_reminder_ids: Vec<String>,
    pub created_reminder_ids: Vec<String>,
    pub active_renewal_decision_id: Option<String>,
    pub new_notice_deadline_date: Option<String>,
    pub missed_notice_deadline: bool,
}

/// Summary returned when termination or archival cancels pending future reminders.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReminderCancellationSummary {
    pub cancelled_reminder_ids: Vec<String>,
    pub retained_surviving_reminder_ids: Vec<String>,
    pub cancelled_renewal_decision_ids: Vec<String>,
    pub preserved_evidence_count: usize,
}

/// Projection compatible with existing `spacetimedb/src/crm/activities.rs` `Activity` rows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityReminderBlueprint {
    pub reminder_id: String,
    pub res_model: String,
    pub res_id: Option<u64>,
    pub summary: String,
    pub note: String,
    pub date_deadline_micros: i64,
    pub priority: String,
    pub recipient_actor: String,
}

/// Reminder and renewal-decision schedule attached to an effective commercial agreement.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementReminderSchedule {
    pub agreement_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub document_id: Option<u64>,
    pub active_effective_version: u32,
    pub reminders: Vec<ScheduledReminder>,
    pub renewal_decisions: Vec<RenewalDecision>,
    pub evidence_history: Vec<HistoricalEvidenceRecord>,
    pub missed_notice_deadline_flagged: bool,
}

impl AgreementReminderSchedule {
    /// Initialize reminders and the single active renewal decision when an agreement activates.
    pub fn initialize_for_effective_agreement(
        agreement: &CommercialAgreement,
        owner_actor: &str,
        lead_days: &[u32],
        as_of_micros: i64,
    ) -> Result<Self, AgreementError> {
        let active = agreement.active_effective_version_record().ok_or_else(|| {
            AgreementError::Validation(
                "cannot initialize reminder schedule before agreement has an effective version"
                    .to_string(),
            )
        })?;
        let owner = owner_actor.trim();
        if owner.is_empty() {
            return Err(AgreementError::Validation(
                "reminder owner_actor is required".to_string(),
            ));
        }

        let mut schedule = Self {
            agreement_id: agreement.agreement_id.clone(),
            organization_id: agreement.organization_id,
            company_id: agreement.company_id,
            document_id: agreement.document_id,
            active_effective_version: active.effective_version_number,
            reminders: Vec::new(),
            renewal_decisions: Vec::new(),
            evidence_history: Vec::new(),
            missed_notice_deadline_flagged: false,
        };

        let as_of_date = micros_to_naive_date(as_of_micros);
        let (created_notice, renewal, missed) = build_version_schedule(
            &schedule,
            active.effective_version_number,
            &active.terms_snapshot,
            &agreement.commitments,
            owner,
            lead_days,
            as_of_date,
        )?;
        schedule.reminders.extend(created_notice);
        if let Some(decision) = renewal {
            schedule.renewal_decisions.push(decision);
        }
        schedule.missed_notice_deadline_flagged = missed;
        schedule.push_evidence(
            active.effective_version_number,
            as_of_micros,
            "schedule_initialized",
            owner,
            format!(
                "initialized reminder schedule for effective version {}",
                active.effective_version_number
            ),
            Some(active.signed_copy_checksum.clone()),
        );
        Ok(schedule)
    }

    /// Mark a scheduled reminder as sent and append delivery evidence to history.
    pub fn mark_reminder_sent(
        &mut self,
        reminder_id: &str,
        actor: &str,
        sent_at_micros: i64,
    ) -> Result<(), AgreementError> {
        let reminder = self
            .reminders
            .iter_mut()
            .find(|r| r.reminder_id == reminder_id)
            .ok_or_else(|| {
                AgreementError::Validation(format!("reminder '{reminder_id}' not found"))
            })?;
        if reminder.status != ReminderStatus::Scheduled {
            return Err(AgreementError::Validation(format!(
                "reminder '{reminder_id}' is not in scheduled state"
            )));
        }
        reminder.status = ReminderStatus::Sent;
        reminder.sent_at_micros = Some(sent_at_micros);
        let version = reminder.effective_version;
        let summary = format!(
            "sent reminder '{}' ({})",
            reminder.reminder_id, reminder.activity_summary
        );
        self.push_evidence(
            version,
            sent_at_micros,
            "reminder_sent",
            actor,
            summary,
            None,
        );
        Ok(())
    }

    /// Record a renewal decision and optional verified notice delivery evidence on the single
    /// active renewal decision.
    pub fn record_renewal_decision(
        &mut self,
        choice: RenewalDecisionStatus,
        actor: &str,
        rationale: &str,
        delivery_evidence: Option<CommitmentEvidence>,
        as_of_micros: i64,
    ) -> Result<RenewalDecision, AgreementError> {
        if !matches!(
            choice,
            RenewalDecisionStatus::Renew
                | RenewalDecisionStatus::Renegotiate
                | RenewalDecisionStatus::Terminate
        ) {
            return Err(AgreementError::Validation(
                "renewal decision choice must be renew, renegotiate, or terminate".to_string(),
            ));
        }
        let trimmed_rationale = rationale.trim();
        if trimmed_rationale.is_empty() {
            return Err(AgreementError::Validation(
                "renewal decision rationale is required".to_string(),
            ));
        }

        let decision = self
            .renewal_decisions
            .iter_mut()
            .rev()
            .find(|d| d.status.is_active())
            .ok_or_else(|| {
                AgreementError::Validation("no active renewal decision exists".to_string())
            })?;

        decision.status = choice;
        decision.decided_by = Some(actor.trim().to_string());
        decision.decided_at_micros = Some(as_of_micros);
        decision.rationale = Some(trimmed_rationale.to_string());
        let mut evidence_checksum = None;
        if let Some(ev) = delivery_evidence {
            evidence_checksum = ev.checksum.clone();
            decision.delivery_evidence.push(ev);
            decision.notice_delivery_verified = true;
        }
        let cloned = decision.clone();
        self.push_evidence(
            cloned.effective_version,
            as_of_micros,
            "renewal_decision",
            actor,
            format!(
                "recorded renewal decision '{:?}' (notice_delivery_verified={}): {}",
                choice, cloned.notice_delivery_verified, trimmed_rationale
            ),
            evidence_checksum,
        );
        Ok(cloned)
    }

    /// Replace future scheduled reminders when an effective amendment changes notice dates or terms.
    ///
    /// AGR-02 acceptance rule:
    /// 1. Replaces all future `Scheduled` reminders with updated reminders for the new effective version.
    /// 2. Preserves ALL past `Sent` / `Acknowledged` reminders, prior decisions, and `evidence_history`.
    /// 3. Leaves **exactly one** active renewal decision (no orphaned or duplicate renewal decisions
    ///    or reminders).
    /// 4. Immediately flags `missed_notice_deadline_flagged` if the amended notice deadline is already
    ///    in the past relative to `as_of_micros`.
    pub fn apply_amendment(
        &mut self,
        applied: &AmendmentApplicationResult,
        owner_actor: &str,
        lead_days: &[u32],
        as_of_micros: i64,
    ) -> Result<AmendmentScheduleDelta, AgreementError> {
        if applied.agreement_id != self.agreement_id {
            return Err(AgreementError::Validation(format!(
                "amendment agreement_id '{}' does not match schedule '{}'",
                applied.agreement_id, self.agreement_id
            )));
        }
        let owner = owner_actor.trim();
        if owner.is_empty() {
            return Err(AgreementError::Validation(
                "reminder owner_actor is required".to_string(),
            ));
        }

        // 1. Supersede every future Scheduled reminder while keeping Sent/Acknowledged untouched.
        let mut superseded_reminder_ids = Vec::new();
        for reminder in &mut self.reminders {
            if reminder.status == ReminderStatus::Scheduled {
                reminder.status = ReminderStatus::Superseded;
                reminder.superseded_by_version = Some(applied.new_effective_version);
                reminder.superseded_at_micros = Some(as_of_micros);
                superseded_reminder_ids.push(reminder.reminder_id.clone());
            }
        }
        superseded_reminder_ids.sort();

        // 2. Build fresh future reminders & replacement active renewal decision for the new version.
        let as_of_date = micros_to_naive_date(as_of_micros);
        let (new_reminders, new_decision, missed_notice) = build_version_schedule(
            self,
            applied.new_effective_version,
            &applied.new_terms,
            &applied.active_commitments,
            owner,
            lead_days,
            as_of_date,
        )?;

        let mut created_reminder_ids: Vec<String> = new_reminders
            .iter()
            .map(|r| r.reminder_id.clone())
            .collect();
        created_reminder_ids.sort();
        self.reminders.extend(new_reminders);

        // 3. Supersede all prior active renewal decisions so exactly one active decision exists.
        let new_decision_id = new_decision.as_ref().map(|d| d.decision_id.clone());
        let new_notice_deadline_date = new_decision
            .as_ref()
            .map(|d| d.notice_deadline_date.clone());
        for existing in &mut self.renewal_decisions {
            if existing.status.is_active() {
                existing.status = RenewalDecisionStatus::Superseded;
                existing.superseded_by_decision_id = new_decision_id.clone();
            }
        }
        if let Some(decision) = new_decision {
            self.renewal_decisions.push(decision);
        }

        self.active_effective_version = applied.new_effective_version;
        self.missed_notice_deadline_flagged = missed_notice;

        // 4. Append amendment record to preserved evidence history.
        self.push_evidence(
            applied.new_effective_version,
            as_of_micros,
            "amendment_applied",
            owner,
            format!(
                "applied amendment '{}': superseded {} future reminder(s), created {} reminder(s), missed_notice={}",
                applied.amendment_id,
                superseded_reminder_ids.len(),
                created_reminder_ids.len(),
                missed_notice
            ),
            Some(applied.signed_copy_checksum.clone()),
        );

        Ok(AmendmentScheduleDelta {
            superseded_reminder_ids,
            created_reminder_ids,
            active_renewal_decision_id: new_decision_id,
            new_notice_deadline_date,
            missed_notice_deadline: missed_notice,
        })
    }

    /// Cancel pending future reminders on termination or archival while preserving all past
    /// evidence, sent reminders, and signed artifact checksums (AGR-02).
    ///
    /// When `cancel_surviving_commitments` is `false` (termination), reminders for commitments
    /// marked `survives_termination = true` remain active; when `true` (final archival), all
    /// remaining pending reminders are cancelled.
    pub fn cancel_future_reminders_on_close(
        &mut self,
        reason: &str,
        actor: &str,
        cancel_surviving_commitments: bool,
        as_of_micros: i64,
    ) -> ReminderCancellationSummary {
        let mut cancelled_reminder_ids = Vec::new();
        let mut retained_surviving_reminder_ids = Vec::new();
        for reminder in &mut self.reminders {
            if reminder.status == ReminderStatus::Scheduled {
                if reminder.survives_termination && !cancel_surviving_commitments {
                    retained_surviving_reminder_ids.push(reminder.reminder_id.clone());
                    continue;
                }
                reminder.status = ReminderStatus::Cancelled;
                reminder.cancelled_reason = Some(reason.to_string());
                reminder.cancelled_at_micros = Some(as_of_micros);
                cancelled_reminder_ids.push(reminder.reminder_id.clone());
            }
        }
        cancelled_reminder_ids.sort();
        retained_surviving_reminder_ids.sort();

        let mut cancelled_renewal_decision_ids = Vec::new();
        for decision in &mut self.renewal_decisions {
            if decision.status == RenewalDecisionStatus::Pending {
                decision.status = RenewalDecisionStatus::Cancelled;
                cancelled_renewal_decision_ids.push(decision.decision_id.clone());
            }
        }
        cancelled_renewal_decision_ids.sort();

        self.push_evidence(
            self.active_effective_version,
            as_of_micros,
            if cancel_surviving_commitments {
                "archival_cancelled_reminders"
            } else {
                "termination_cancelled_reminders"
            },
            actor,
            format!(
                "cancelled {} pending reminder(s) ({reason}); retained {} surviving reminder(s)",
                cancelled_reminder_ids.len(),
                retained_surviving_reminder_ids.len()
            ),
            None,
        );

        ReminderCancellationSummary {
            cancelled_reminder_ids,
            retained_surviving_reminder_ids,
            cancelled_renewal_decision_ids,
            preserved_evidence_count: self.evidence_history.len(),
        }
    }

    /// Return all currently active (`Scheduled`) reminders in deterministic chronological order.
    #[must_use]
    pub fn active_scheduled_reminders(&self) -> Vec<&ScheduledReminder> {
        let mut active: Vec<&ScheduledReminder> = self
            .reminders
            .iter()
            .filter(|r| r.status == ReminderStatus::Scheduled)
            .collect();
        active.sort_by(|a, b| {
            a.scheduled_for_date
                .cmp(&b.scheduled_for_date)
                .then(a.reminder_id.cmp(&b.reminder_id))
        });
        active
    }

    /// Return all currently active renewal decisions (should be 1 for active renewable agreements).
    #[must_use]
    pub fn active_renewal_decisions(&self) -> Vec<&RenewalDecision> {
        self.renewal_decisions
            .iter()
            .filter(|d| d.status.is_active())
            .collect()
    }

    /// Project active scheduled reminders into deterministic blueprints compatible with
    /// Lumière's existing `Activity` scheduling table.
    #[must_use]
    pub fn to_activity_blueprints(&self) -> Vec<ActivityReminderBlueprint> {
        self.active_scheduled_reminders()
            .into_iter()
            .map(|r| ActivityReminderBlueprint {
                reminder_id: r.reminder_id.clone(),
                res_model: "document".to_string(),
                res_id: self.document_id,
                summary: r.activity_summary.clone(),
                note: format!(
                    "Commercial agreement {} (effective v{}): cutoff {} ({} days before)",
                    r.agreement_id, r.effective_version, r.cutoff_date, r.days_before_cutoff
                ),
                date_deadline_micros: r.scheduled_for_micros,
                priority: if r.days_before_cutoff <= 7 {
                    "high".to_string()
                } else {
                    "normal".to_string()
                },
                recipient_actor: r.recipient_actor.clone(),
            })
            .collect()
    }

    fn push_evidence(
        &mut self,
        effective_version: u32,
        recorded_at_micros: i64,
        kind: &str,
        actor: &str,
        summary: String,
        checksum: Option<String>,
    ) {
        let seq = self.evidence_history.len() + 1;
        self.evidence_history.push(HistoricalEvidenceRecord {
            record_id: format!("ev-{}-{seq}", self.agreement_id),
            effective_version,
            recorded_at_micros,
            kind: kind.to_string(),
            actor: actor.trim().to_string(),
            summary,
            checksum,
        });
    }
}

/// Calculate the authoritative notice deadline (`term_end_date - notice_window_days`).
///
/// Example: `2028-12-31` with `60` days notice -> `2028-11-01`; with `90` days -> `2028-10-02`.
pub fn calculate_notice_deadline(
    term_end_date: &str,
    notice_window_days: u32,
) -> Result<NaiveDate, AgreementError> {
    let end = parse_iso_date(term_end_date, "terms.term_end_date")?;
    end.checked_sub_days(Days::new(u64::from(notice_window_days)))
        .ok_or_else(|| {
            AgreementError::Validation("notice_window_days underflows calendar date".to_string())
        })
}

fn build_version_schedule(
    schedule: &AgreementReminderSchedule,
    effective_version: u32,
    terms: &super::commercial_agreements::CommercialTerms,
    commitments: &[AgreementCommitment],
    owner_actor: &str,
    lead_days: &[u32],
    as_of_date: NaiveDate,
) -> Result<(Vec<ScheduledReminder>, Option<RenewalDecision>, bool), AgreementError> {
    let mut reminders = Vec::new();
    let mut renewal_decision = None;
    let mut missed_notice = false;

    if let Some(ref term_end_str) = terms.term_end_date {
        let notice_days = terms.notice_window_days.unwrap_or(0);
        let notice_deadline = calculate_notice_deadline(term_end_str, notice_days)?;
        let notice_deadline_str = notice_deadline.format("%Y-%m-%d").to_string();
        missed_notice = notice_deadline < as_of_date;

        let effective_leads: BTreeSet<u32> = if lead_days.is_empty() {
            DEFAULT_NOTICE_REMINDER_LEAD_DAYS.iter().copied().collect()
        } else {
            lead_days.iter().copied().collect()
        };

        for offset in effective_leads.into_iter().rev() {
            let Some(fire_date) = notice_deadline.checked_sub_days(Days::new(u64::from(offset)))
            else {
                continue;
            };
            if fire_date < as_of_date {
                continue;
            }
            let kind = if offset == 0 {
                ReminderKind::NoticeCutoff
            } else {
                ReminderKind::NoticeLead
            };
            let fire_date_str = fire_date.format("%Y-%m-%d").to_string();
            reminders.push(ScheduledReminder {
                reminder_id: format!(
                    "agr:{}:v{}:{}:d{}",
                    schedule.agreement_id,
                    effective_version,
                    if offset == 0 { "cutoff" } else { "notice" },
                    offset
                ),
                agreement_id: schedule.agreement_id.clone(),
                organization_id: schedule.organization_id,
                company_id: schedule.company_id,
                effective_version,
                kind,
                commitment_id: None,
                survives_termination: false,
                scheduled_for_date: fire_date_str,
                scheduled_for_micros: naive_date_to_cutoff_micros(fire_date),
                cutoff_date: notice_deadline_str.clone(),
                days_before_cutoff: offset,
                recipient_actor: owner_actor.to_string(),
                status: ReminderStatus::Scheduled,
                superseded_by_version: None,
                superseded_at_micros: None,
                cancelled_reason: None,
                cancelled_at_micros: None,
                sent_at_micros: None,
                activity_summary: if offset == 0 {
                    format!(
                        "Notice cutoff today ({notice_deadline_str}) for {}",
                        schedule.agreement_id
                    )
                } else {
                    format!(
                        "Notice deadline in {offset} day(s) ({notice_deadline_str}) for {}",
                        schedule.agreement_id
                    )
                },
            });
        }

        renewal_decision = Some(RenewalDecision {
            decision_id: format!("ren:{}:v{}", schedule.agreement_id, effective_version),
            agreement_id: schedule.agreement_id.clone(),
            effective_version,
            term_end_date: term_end_str.clone(),
            notice_deadline_date: notice_deadline_str,
            missed_notice_deadline: missed_notice,
            status: RenewalDecisionStatus::Pending,
            owner_actor: owner_actor.to_string(),
            decided_by: None,
            decided_at_micros: None,
            rationale: None,
            delivery_evidence: Vec::new(),
            notice_delivery_verified: false,
            superseded_by_decision_id: None,
        });
    }

    // Schedule reminders for open/in-progress structured commitments that have due dates.
    for commitment in commitments {
        if !matches!(
            commitment.status,
            CommitmentStatus::Open | CommitmentStatus::InProgress
        ) {
            continue;
        }
        let Some(ref due_str) = commitment.due_date else {
            continue;
        };
        let due_date = parse_iso_date(due_str, "commitment.due_date")?;
        if due_date < as_of_date {
            continue;
        }
        reminders.push(ScheduledReminder {
            reminder_id: format!(
                "agr:{}:v{}:cmt:{}",
                schedule.agreement_id, effective_version, commitment.commitment_id
            ),
            agreement_id: schedule.agreement_id.clone(),
            organization_id: schedule.organization_id,
            company_id: schedule.company_id,
            effective_version,
            kind: ReminderKind::CommitmentDue,
            commitment_id: Some(commitment.commitment_id.clone()),
            survives_termination: commitment.survives_termination,
            scheduled_for_date: due_str.clone(),
            scheduled_for_micros: naive_date_to_cutoff_micros(due_date),
            cutoff_date: due_str.clone(),
            days_before_cutoff: 0,
            recipient_actor: commitment.owner_actor.clone(),
            status: ReminderStatus::Scheduled,
            superseded_by_version: None,
            superseded_at_micros: None,
            cancelled_reason: None,
            cancelled_at_micros: None,
            sent_at_micros: None,
            activity_summary: format!(
                "Commitment due ({}): {}",
                commitment.clause_ref, commitment.title
            ),
        });
    }

    reminders.sort_by(|a, b| {
        a.scheduled_for_date
            .cmp(&b.scheduled_for_date)
            .then(a.reminder_id.cmp(&b.reminder_id))
    });

    Ok((reminders, renewal_decision, missed_notice))
}

fn naive_date_to_cutoff_micros(date: NaiveDate) -> i64 {
    date.and_hms_opt(17, 0, 0)
        .map(|dt| Utc.from_utc_datetime(&dt).timestamp_micros())
        .unwrap_or(0)
}

fn micros_to_naive_date(micros: i64) -> NaiveDate {
    let secs = micros.div_euclid(1_000_000);
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|dt| dt.date_naive())
        .unwrap_or(NaiveDate::MIN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::commercial_agreements::{
        ApplyAmendmentInput, ClauseCategory, CommercialClause, CommercialTerms,
        CommitmentDirection, Counterparty, CounterpartyRole, CreateAgreementInput, RequiredSigner,
        SignedCopyIntake, SignerSide, SigningIntakeMode, TenantRole,
    };

    fn date_micros(y: i32, m: u32, d: u32) -> i64 {
        let date = NaiveDate::from_ymd_opt(y, m, d).expect("valid test date");
        naive_date_to_cutoff_micros(date)
    }

    fn effective_agreement_60d_notice() -> CommercialAgreement {
        let mut agr = CommercialAgreement::create(CreateAgreementInput {
            agreement_id: "agr-sup-2028".to_string(),
            organization_id: 1,
            company_id: 10,
            document_id: Some(99),
            title: "Cloud Hosting Supply Agreement".to_string(),
            tenant_role: TenantRole::Buyer,
            counterparty: Counterparty {
                contact_id: 700,
                display_name: "Nimbus Cloud Corp".to_string(),
                role: CounterpartyRole::Supplier,
                signatory_name: Some("Nimbus VP".to_string()),
                signatory_email: Some("vp@nimbus.example".to_string()),
                signatory_capacity: Some("VP".to_string()),
            },
            erp_links: Vec::new(),
            requester_actor: "requester@tenant.example".to_string(),
            initial_clauses: vec![CommercialClause {
                clause_id: "8.2".to_string(),
                title: "Notice of Non-Renewal".to_string(),
                category: ClauseCategory::Notice,
                body: "60 days prior written notice before term end.".to_string(),
                material: true,
            }],
            initial_terms: CommercialTerms {
                currency: "USD".to_string(),
                total_value_minor: Some(240_000_00),
                effective_date: Some("2028-01-01".to_string()),
                term_end_date: Some("2028-12-31".to_string()),
                auto_renews: true,
                notice_window_days: Some(60),
                renewal_term_months: Some(12),
                governing_law: Some("Delaware".to_string()),
            },
            required_signers: vec![
                RequiredSigner {
                    email: "cfo@tenant.example".to_string(),
                    name: "CFO".to_string(),
                    role: "CFO".to_string(),
                    side: SignerSide::Tenant,
                    signed: false,
                    signed_at_micros: None,
                    signature_reference: None,
                },
                RequiredSigner {
                    email: "vp@nimbus.example".to_string(),
                    name: "Nimbus VP".to_string(),
                    role: "VP".to_string(),
                    side: SignerSide::Counterparty,
                    signed: false,
                    signed_at_micros: None,
                    signature_reference: None,
                },
            ],
            created_at_micros: date_micros(2028, 1, 1),
        })
        .expect("create");

        agr.approve_current_revision("counsel@tenant.example", 10, date_micros(2028, 1, 2))
            .expect("approve");
        let hash = agr.current_revision().expect("rev").content_hash.clone();
        agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(1),
                approved_revision_number: 1,
                approved_content_hash: hash.clone(),
                signed_file_checksum: "a".repeat(64),
                verified_base_content_hash: hash,
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec![
                    "cfo@tenant.example".to_string(),
                    "vp@nimbus.example".to_string(),
                ],
                verified_at_micros: date_micros(2028, 1, 3),
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            date_micros(2028, 1, 3),
        )
        .expect("activate");
        agr
    }

    #[test]
    fn notice_deadline_math_matches_plan_reference_dates() {
        assert_eq!(
            calculate_notice_deadline("2028-12-31", 60)
                .expect("60d")
                .format("%Y-%m-%d")
                .to_string(),
            "2028-11-01"
        );
        assert_eq!(
            calculate_notice_deadline("2028-12-31", 90)
                .expect("90d")
                .format("%Y-%m-%d")
                .to_string(),
            "2028-10-02"
        );
    }

    #[test]
    fn agr02_amendment_shortening_notice_replaces_future_reminders_preserves_history_and_keeps_one_active_decision(
    ) {
        let mut agr = effective_agreement_60d_notice();
        let mut schedule = AgreementReminderSchedule::initialize_for_effective_agreement(
            &agr,
            "manager@tenant.example",
            &[30, 14, 0],
            date_micros(2028, 8, 1),
        )
        .expect("init schedule");

        // Initial 60-day notice deadline is 2028-11-01 -> reminders on 2028-10-02, 2028-10-18, 2028-11-01.
        let initial_dates: Vec<&str> = schedule
            .active_scheduled_reminders()
            .iter()
            .map(|r| r.scheduled_for_date.as_str())
            .collect();
        assert_eq!(
            initial_dates,
            vec!["2028-10-02", "2028-10-18", "2028-11-01"]
        );
        assert_eq!(schedule.active_renewal_decisions().len(), 1);
        assert_eq!(
            schedule.active_renewal_decisions()[0].notice_deadline_date,
            "2028-11-01"
        );

        // Mark the first reminder as already sent (past evidence/history).
        schedule
            .mark_reminder_sent(
                "agr:agr-sup-2028:v1:notice:d30",
                "scheduler",
                date_micros(2028, 10, 2),
            )
            .expect("mark first reminder sent");

        // Apply amendment on 2028-09-01? Even better: test BOTH future-shift and missed-deadline!
        // First test on 2028-09-01 (shortens window to 90 days -> deadline moves earlier to 2028-10-02).
        let mut amended_terms = agr
            .active_effective_version_record()
            .expect("v1")
            .terms_snapshot
            .clone();
        amended_terms.notice_window_days = Some(90);
        let applied = agr
            .apply_effective_amendment(
                ApplyAmendmentInput {
                    amendment_id: "amd-90d-notice".to_string(),
                    title: "Shorten notice window to 90 days prior".to_string(),
                    effective_date: "2028-09-01".to_string(),
                    changes_summary: "Notice window changed from 60 to 90 days".to_string(),
                    new_terms: amended_terms,
                    updated_clauses: vec![CommercialClause {
                        clause_id: "8.2".to_string(),
                        title: "Notice of Non-Renewal".to_string(),
                        category: ClauseCategory::Notice,
                        body: "90 days prior written notice before term end.".to_string(),
                        material: true,
                    }],
                    signed_copy_checksum: "b".repeat(64),
                },
                "counsel@tenant.example",
                10,
                date_micros(2028, 9, 1),
            )
            .expect("apply amendment");

        let delta = schedule
            .apply_amendment(
                &applied,
                "manager@tenant.example",
                &[30, 14, 0],
                date_micros(2028, 9, 1),
            )
            .expect("update schedule for amendment");

        // The 2 future v1 reminders (d14, d0) were superseded; the Sent d30 reminder is untouched.
        assert_eq!(delta.superseded_reminder_ids.len(), 2);
        assert_eq!(
            delta.new_notice_deadline_date.as_deref(),
            Some("2028-10-02")
        );
        assert!(!delta.missed_notice_deadline);

        // Active scheduled reminders are ONLY the new v2 dates (2028-09-02, 2028-09-18, 2028-10-02).
        let new_dates: Vec<&str> = schedule
            .active_scheduled_reminders()
            .iter()
            .map(|r| r.scheduled_for_date.as_str())
            .collect();
        assert_eq!(new_dates, vec!["2028-09-02", "2028-09-18", "2028-10-02"]);
        assert!(schedule
            .active_scheduled_reminders()
            .iter()
            .all(|r| r.effective_version == 2));

        // Past Sent reminder & history remain preserved.
        let sent_preserved = schedule
            .reminders
            .iter()
            .find(|r| r.reminder_id == "agr:agr-sup-2028:v1:notice:d30")
            .expect("past sent reminder must remain");
        assert_eq!(sent_preserved.status, ReminderStatus::Sent);
        assert!(schedule
            .evidence_history
            .iter()
            .any(|e| e.kind == "reminder_sent"));
        assert!(schedule
            .evidence_history
            .iter()
            .any(|e| e.kind == "amendment_applied"));

        // Exactly ONE active renewal decision (v2), with v1 preserved as Superseded.
        assert_eq!(schedule.active_renewal_decisions().len(), 1);
        assert_eq!(schedule.active_renewal_decisions()[0].effective_version, 2);
        assert_eq!(
            schedule.active_renewal_decisions()[0].notice_deadline_date,
            "2028-10-02"
        );
        assert_eq!(schedule.renewal_decisions.len(), 2);
        assert_eq!(
            schedule.renewal_decisions[0].status,
            RenewalDecisionStatus::Superseded
        );
        assert_eq!(
            schedule.renewal_decisions[0]
                .superseded_by_decision_id
                .as_deref(),
            Some("ren:agr-sup-2028:v2")
        );
    }

    #[test]
    fn agr02_amendment_applied_after_shortened_deadline_immediately_flags_missed_notice() {
        let mut agr = effective_agreement_60d_notice();
        let mut schedule = AgreementReminderSchedule::initialize_for_effective_agreement(
            &agr,
            "manager@tenant.example",
            &[30, 14, 0],
            date_micros(2028, 9, 15),
        )
        .expect("init");

        // Record an initial decision history entry on v1 before amendment.
        schedule
            .record_renewal_decision(
                RenewalDecisionStatus::Renew,
                "manager@tenant.example",
                "Initial intent to renew pending review",
                None,
                date_micros(2028, 10, 1),
            )
            .expect("record initial decision");
        assert!(!schedule.active_renewal_decisions()[0].notice_delivery_verified);

        // On Oct 10, apply a 90-day notice amendment -> deadline Oct 2 is already missed!
        let mut amended_terms = agr
            .active_effective_version_record()
            .expect("v1")
            .terms_snapshot
            .clone();
        amended_terms.notice_window_days = Some(90);
        let applied = agr
            .apply_effective_amendment(
                ApplyAmendmentInput {
                    amendment_id: "amd-oct10-90d".to_string(),
                    title: "90-day notice amendment".to_string(),
                    effective_date: "2028-10-10".to_string(),
                    changes_summary: "90 days notice".to_string(),
                    new_terms: amended_terms,
                    updated_clauses: agr
                        .active_effective_version_record()
                        .expect("v1")
                        .clauses_snapshot
                        .clone(),
                    signed_copy_checksum: "c".repeat(64),
                },
                "counsel@tenant.example",
                10,
                date_micros(2028, 10, 10),
            )
            .expect("apply");

        let delta = schedule
            .apply_amendment(
                &applied,
                "manager@tenant.example",
                &[30, 14, 0],
                date_micros(2028, 10, 10),
            )
            .expect("apply schedule");

        assert!(delta.missed_notice_deadline);
        assert!(schedule.missed_notice_deadline_flagged);
        assert!(schedule.active_scheduled_reminders().is_empty());
        assert_eq!(schedule.active_renewal_decisions().len(), 1);
        assert!(schedule.active_renewal_decisions()[0].missed_notice_deadline);
        // Prior decision history is preserved.
        assert!(schedule
            .evidence_history
            .iter()
            .any(|e| e.kind == "renewal_decision"));
    }

    #[test]
    fn agr02_termination_and_archival_cancel_future_reminders_and_retain_evidence() {
        let mut agr = effective_agreement_60d_notice();
        agr.add_commitment(
            AgreementCommitment {
                commitment_id: "cmt-surviving-nda".to_string(),
                clause_ref: "9.4".to_string(),
                title: "Post-termination confidentiality".to_string(),
                direction: CommitmentDirection::Mutual,
                trigger: "Termination".to_string(),
                owner_actor: "counsel@tenant.example".to_string(),
                due_date: Some("2030-12-31".to_string()),
                survives_termination: true,
                status: CommitmentStatus::Open,
                evidence: Vec::new(),
            },
            "counsel@tenant.example",
            10,
            date_micros(2028, 2, 1),
        )
        .expect("add surviving");
        agr.add_commitment(
            AgreementCommitment {
                commitment_id: "cmt-q4-sla".to_string(),
                clause_ref: "4.1".to_string(),
                title: "Q4 SLA review".to_string(),
                direction: CommitmentDirection::ExpectedFromCounterparty,
                trigger: "Quarterly".to_string(),
                owner_actor: "ops@tenant.example".to_string(),
                due_date: Some("2028-12-15".to_string()),
                survives_termination: false,
                status: CommitmentStatus::Open,
                evidence: Vec::new(),
            },
            "ops@tenant.example",
            10,
            date_micros(2028, 2, 1),
        )
        .expect("add non-surviving");

        let mut schedule = AgreementReminderSchedule::initialize_for_effective_agreement(
            &agr,
            "manager@tenant.example",
            &[30, 14, 0],
            date_micros(2028, 8, 1),
        )
        .expect("init");
        assert!(!schedule.to_activity_blueprints().is_empty());

        // Terminate agreement: cancels notice/renewal & non-surviving reminders, keeps surviving NDA.
        agr.terminate(
            "cfo@tenant.example",
            10,
            "2028-12-31",
            "Mutual non-renewal",
            None,
            date_micros(2028, 9, 1),
        )
        .expect("terminate");
        let term_summary = schedule.cancel_future_reminders_on_close(
            "agreement terminated",
            "cfo@tenant.example",
            false,
            date_micros(2028, 9, 1),
        );
        assert_eq!(term_summary.cancelled_reminder_ids.len(), 4); // 3 notice + 1 non-surviving commitment
        assert_eq!(
            term_summary.retained_surviving_reminder_ids,
            vec!["agr:agr-sup-2028:v1:cmt:cmt-surviving-nda".to_string()]
        );
        assert_eq!(schedule.active_renewal_decisions().len(), 0);
        assert!(term_summary.preserved_evidence_count >= 2);

        // Archive agreement: cancels remaining pending reminders while retaining all evidence.
        agr.archive(
            "counsel@tenant.example",
            10,
            Some("2035-12-31".to_string()),
            date_micros(2031, 1, 2),
        )
        .expect("archive");
        let arch_summary = schedule.cancel_future_reminders_on_close(
            "agreement archived",
            "counsel@tenant.example",
            true,
            date_micros(2031, 1, 2),
        );
        assert_eq!(arch_summary.cancelled_reminder_ids.len(), 1);
        assert!(schedule.active_scheduled_reminders().is_empty());
        assert!(schedule.evidence_history.len() >= 3);
    }
}
