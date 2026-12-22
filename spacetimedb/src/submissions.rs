//! Private, append-only evidence for a particular employee's submission.
//! The domain reducer owns authorization and the submitted fields. No external
//! caller can choose a predecessor or supply the snapshot to this table.

use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use serde_json::{json, Value};
use spacetimedb::{Identity, ReducerContext, Table, Timestamp};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = review_submission,
    index(accessor = review_submission_by_org, btree(columns = [organization_id])),
    index(accessor = review_submission_by_subject, btree(columns = [kind, subject_id])),
    index(accessor = review_submission_by_container, btree(columns = [organization_id, company_id, kind, container_id]))
)]
pub struct Submission {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub employee_id: u64,
    pub kind: String,
    /// Stable timesheet, leave request or expense line ID.
    pub subject_id: u64,
    /// For expenses this is the report at submission, even after refusal.
    pub container_id: u64,
    pub previous_id: Option<u64>,
    pub revision: u64,
    pub submitted_by: Identity,
    pub submitted_at: Timestamp,
    pub fields_json: String,
}

pub(crate) struct SubmissionInput {
    pub organization_id: u64,
    pub company_id: u64,
    pub employee_id: u64,
    pub subject_id: u64,
    pub container_id: u64,
    pub fields: Value,
}

// Domain primary keys are global within a table. Check the original scope even
// when the live row has since been edited, rather than starting a second chain.
pub(crate) fn latest(ctx: &ReducerContext, kind: &str, subject_id: u64) -> Option<Submission> {
    ctx.db
        .review_submission()
        .review_submission_by_subject()
        .filter((&kind.to_owned(), &subject_id))
        .max_by_key(|row| row.revision)
}

fn next_revision(
    kind: &str,
    input: &SubmissionInput,
    prior: Option<&Submission>,
) -> Result<u64, String> {
    if !matches!(kind, "timesheet" | "leave" | "expense")
        || [
            input.organization_id,
            input.company_id,
            input.employee_id,
            input.subject_id,
            input.container_id,
        ]
        .contains(&0)
        || (kind != "expense" && input.subject_id != input.container_id)
        || !input.fields.is_object()
    {
        return Err("invalid submission scope or fields".into());
    }
    let Some(prior) = prior else { return Ok(1) };
    if prior.organization_id != input.organization_id
        || prior.company_id != input.company_id
        || prior.employee_id != input.employee_id
        || prior.kind != kind
        || prior.subject_id != input.subject_id
        || prior.revision == 0
        || (kind == "expense" && prior.container_id == input.container_id)
    {
        return Err("submission does not match the previous record".into());
    }
    prior
        .revision
        .checked_add(1)
        .ok_or_else(|| "submission revision exhausted".into())
}

impl SubmissionInput {
    /// Each producer supplies its locked operation at the call site. A second
    /// timesheet version can be either a correction or a manager reopening.
    pub(crate) fn commit_submission(
        self,
        ctx: &ReducerContext,
        operation_id: &'static str,
    ) -> Result<u64, String> {
        let kind = match operation_id {
            "erp.submit_leave" | "erp.resubmit_leave" => "leave",
            "erp.submit_expense_sheet" => "expense",
            "erp.log_timesheet"
            | "erp.stop_timesheet_timer"
            | "erp.import_timesheet_csv"
            | "erp.import_csv_tracked"
            | "erp.resubmit_timesheet"
            | "erp.reopen_timesheets" => "timesheet",
            _ => return Err("unregistered submission operation".into()),
        };
        let prior = latest(ctx, kind, self.subject_id);
        let revision = next_revision(kind, &self, prior.as_ref())?;
        let fields_json = serde_json::to_string(&self.fields)
            .map_err(|error| format!("cannot serialize submission: {error}"))?;
        let row = ctx.db.review_submission().insert(Submission {
            id: 0,
            organization_id: self.organization_id,
            company_id: self.company_id,
            employee_id: self.employee_id,
            kind: kind.to_owned(),
            subject_id: self.subject_id,
            container_id: self.container_id,
            previous_id: prior.map(|row| row.id),
            revision,
            submitted_by: ctx.sender(),
            submitted_at: ctx.timestamp,
            fields_json,
        });
        record_organization_commit(
            ctx,
            OrganizationCommitInput {
                organization_id: row.organization_id,
                operation_id: operation_id.to_string(),
                correlation_id: format!("submission:{}:{}:{}", kind, row.subject_id, row.id),
                changes: vec![RowChange::upsert_stdb_row(
                    "review_submission",
                    json!({"id": row.id}),
                    &row,
                )?],
            },
        )?;
        Ok(row.id)
    }
}
