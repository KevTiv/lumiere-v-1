//! Versioned commands. The client can select server groups, never submit posting data.
use super::{
    digest, effects, execute, plan::Plan, stale, ApiError, Apply, Extras, ShopSales, Task,
    Transaction,
};
use crate::{routes::import_reviews::model::decimal, wire_format::lower_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Command {
    pub company_id: u64,
    request_key: String,
    version: i32,
    revision: String,
    producer: String,
    action: Action,
    #[serde(skip_serializing_if = "Option::is_none")]
    prefer_report: Option<String>,
    staged: Option<Vec<String>>,
    excluded: Option<Vec<String>>,
    note: Option<String>,
    focus: Option<String>,
    selection: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Stage,
    Approve,
    Merge,
    Recover,
    Cancel,
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Choose current groups and supply only the requested review fields".into())
}

impl Command {
    pub fn merges(&self) -> bool {
        matches!(self.action, Action::Merge | Action::Recover)
    }
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.version < 0
            || !lower_hex(&self.revision, 64)
            || !lower_hex(&self.request_key, 32)
            || !matches!(self.producer.as_str(), "erp" | "harness")
            || self
                .note
                .as_ref()
                .is_some_and(|s| s.chars().count() > 500 || s.contains('\0'))
            || self.selection.as_ref().is_some_and(|s| !lower_hex(s, 64))
            || self.focus.as_ref().is_some_and(|s| !lower_hex(s, 64))
        {
            return Err(invalid());
        }
        let stage = matches!(self.action, Action::Stage);
        if self.staged.is_some() != stage
            || self.excluded.is_some() != stage
            || (!stage && self.focus.is_some())
            || self.prefer_report.as_ref().is_some_and(|id| {
                !stage
                    || self.focus.is_none()
                    || crate::wire_format::positive_decimal_id(id).is_none()
            })
            || self.selection.is_some()
                != matches!(
                    self.action,
                    Action::Approve | Action::Merge | Action::Recover
                )
            || self.note.is_some() != matches!(self.action, Action::Approve | Action::Stage)
            || matches!(self.action, Action::Approve)
                && self.note.as_ref().is_none_or(|s| s.trim().is_empty())
        {
            return Err(invalid());
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Snapshot {
    revision: String,
    pub(super) grant: i32,
    pub(super) approver: Option<String>,
    review: Review,
}

#[derive(Deserialize, Serialize)]
struct Review {
    version: i32,
    status: String,
    selection: Option<String>,
    staged: Vec<String>,
    excluded: Vec<String>,
    note: String,
    focus: Option<String>,
    impact: Vec<Value>,
    #[serde(default)]
    effects: Vec<Value>,
    #[serde(default)]
    recommendations: BTreeMap<String, String>,
    outcomes: Vec<Value>,
}
impl Review {
    fn empty(version: i32, status: &str) -> Self {
        Self {
            version,
            status: status.into(),
            selection: None,
            staged: vec![],
            excluded: vec![],
            note: String::new(),
            focus: None,
            impact: vec![],
            effects: vec![],
            recommendations: BTreeMap::new(),
            outcomes: vec![],
        }
    }
}

fn selected(ids: Vec<String>, valid: &BTreeSet<&str>) -> Result<Vec<String>, ApiError> {
    let n = ids.len();
    let set = ids.into_iter().collect::<BTreeSet<_>>();
    if n != set.len() || set.iter().any(|id| !valid.contains(id.as_str())) {
        return Err(invalid());
    }
    Ok(set.into_iter().collect())
}

fn stage(
    cmd: &mut Command,
    groups: &[Value],
    plan: &Plan,
    extras: &Extras,
    next: i32,
) -> Result<Review, ApiError> {
    let valid = groups
        .iter()
        .filter_map(|g| g["id"].as_str())
        .collect::<BTreeSet<_>>();
    let staged = selected(cmd.staged.take().ok_or_else(invalid)?, &valid)?;
    let excluded = selected(cmd.excluded.take().ok_or_else(invalid)?, &valid)?;
    if cmd
        .focus
        .as_ref()
        .is_some_and(|id| !valid.contains(id.as_str()))
    {
        return Err(invalid());
    }
    // A recommendation can select an existing report for follow-up, never
    // waive a duplicate hold or authorize another transaction.
    let mut recommendations = BTreeMap::new();
    if let Some(item) = cmd.prefer_report.take() {
        let id = cmd.focus.as_ref().ok_or_else(invalid)?;
        let group = groups.iter().find(|g| g["id"] == *id).ok_or_else(invalid)?;
        if group["adapter"] != "journal"
            || group["reason"] != "possible_duplicate"
            || group["kind"] != "conflict"
            || staged.contains(id)
            || excluded.contains(id)
            || !group["reports"].as_array().is_some_and(|r| {
                r.len() > 1 && r.iter().filter(|v| v["itemId"] == item).count() == 1
            })
        {
            return Err(invalid());
        }
        recommendations.insert(id.clone(), item);
    }
    let mut totals = BTreeMap::<&str, (i128, usize, usize)>::new();
    let mut seen = BTreeSet::new();
    for id in &staged {
        if let Some(extra) = extras.get(id) {
            if excluded.binary_search(id).is_ok() || !seen.insert(id) {
                return Err(invalid());
            }
            // A native command may commit outside PostgreSQL. Never combine it with
            // another operation until the authoritative native receipt is known.
            if matches!(extra.adapter, "sku" | "draft_amendment") && staged.len() != 1 {
                return Err(ApiError::BadRequest(
                    "Review each native change separately".into(),
                ));
            }
            continue;
        }
        let bundle = plan.get(id).ok_or_else(stale)?;
        for required in std::iter::once(id).chain(&bundle.dependencies) {
            if excluded.binary_search(required).is_ok() || !seen.insert(required) {
                return Err(invalid());
            }
        }
        let total = totals.entry(&bundle.currency).or_default();
        total.0 += decimal(&bundle.amount).ok_or_else(stale)?;
        total.1 += bundle.details.len();
        total.2 += 1;
    }
    let impact=totals.into_iter().map(|(currency,(amount,lines,journals))|{
        let text=format!("{}.{:06}",amount/1_000_000,amount%1_000_000);
        json!({"currency":currency,"amount":text.trim_end_matches('0').trim_end_matches('.'),"lines":lines,"journals":journals})
    }).collect();
    let effects = effects::impact(staged.iter().filter_map(|id| extras.get(id)))?;
    Ok(Review {
        recommendations,
        effects,
        staged,
        excluded,
        impact,
        note: cmd.note.take().ok_or_else(invalid)?,
        focus: cmd.focus.take(),
        ..Review::empty(next, "draft")
    })
}

// PostgreSQL jsonb may reorder object fields. Bind approval to the same canonical
// source and proposed values on both sides of the storage round trip.
fn selection_digest(proposal: &Value, baselines: &Value) -> Result<String, ApiError> {
    let mut frozen = json!([proposal, baselines]);
    frozen.sort_all_objects();
    digest(&frozen)
}

impl Snapshot {
    pub(super) async fn load(
        tx: &Transaction<'_>,
        task: &Task<'_>,
        revision: &str,
    ) -> Result<Self, ApiError> {
        let row = tx
            .query_opt(
                "SELECT snapshot FROM lumiere_platform.import_changeset_event
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
            AND actor_identity=$3 AND request_id=$4 ORDER BY version DESC LIMIT 1",
                &task.params(),
            )
            .await
            .map_err(ApiError::internal)?;
        let Some(row) = row else {
            return Ok(Self {
                revision: revision.into(),
                grant: task.grant,
                approver: None,
                review: Review::empty(0, "draft"),
            });
        };
        let mut state: Self = serde_json::from_value(row.get(0)).map_err(ApiError::internal)?;
        if (state.revision != revision || state.grant != task.grant)
            && matches!(state.review.status.as_str(), "draft" | "approved")
        {
            // A native write may have succeeded before its SQL receipt committed.
            // Retain the immutable pointer for a receipt check by the same approver.
            if state.grant == task.grant
                && state.review.status == "approved"
                && state.approver.as_deref() == Some(task.viewer.actor)
                && state.review.staged.len() == 1
                && state.review.effects.len() == 1
                && matches!(
                    state.review.effects[0]["adapter"].as_str(),
                    Some("sku" | "draft_amendment")
                )
            {
                state.review.status = "stale".into();
                return Ok(state);
            }
            // Handoff transfers the conversation, never the approval or exclusions.
            state.review = Review {
                note: state.review.note,
                focus: state.review.focus,
                ..Review::empty(state.review.version, "stale")
            };
            state.approver = None;
        }
        Ok(state)
    }
    pub(super) fn retain_focus(&mut self, groups: &[Value]) {
        if self
            .review
            .focus
            .as_deref()
            .is_some_and(|id| !groups.iter().any(|g| g["id"] == id))
        {
            self.review.focus = None;
        }
    }

    pub(super) fn public(&self, actor: &str) -> Value {
        let mut view = json!(self.review);
        view["canApply"] =
            json!(self.review.status == "approved" && self.approver.as_deref() == Some(actor));
        view["canRecover"] = json!(
            self.review.status == "stale"
                && self.approver.as_deref() == Some(actor)
                && self.review.selection.is_some()
        );
        view
    }
    pub(super) fn selection(&self) -> Result<&str, ApiError> {
        self.review.selection.as_deref().ok_or_else(stale)
    }

    pub(super) async fn change(
        &mut self,
        tx: &mut Transaction<'_>,
        context: Context<'_>,
        mut cmd: Command,
    ) -> Result<(), ApiError> {
        let Context {
            task,
            output,
            plan,
            owner,
            platform_user,
            extras,
            live,
            release,
        } = context;
        let actor = task.viewer.actor;
        let payload = digest(&(actor, &cmd))?;
        let replay = tx
            .query_opt(
                "SELECT payload_sha256 FROM lumiere_platform.import_changeset_event
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
            AND actor_identity=$3 AND request_id=$4 AND request_key=$5",
                &[
                    &task.org,
                    &task.company,
                    &task.creator,
                    &task.request,
                    &cmd.request_key,
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        if let Some(row) = replay {
            return if row.get::<_, String>(0) == payload {
                Ok(())
            } else {
                Err(stale())
            };
        }
        if cmd.revision != output["revision"] || cmd.version != self.review.version {
            return Err(stale());
        }
        let next = cmd.version.checked_add(1).ok_or_else(stale)?;
        if matches!(cmd.action, Action::Approve | Action::Merge)
            && self.review.staged.iter().any(|id| {
                !release.permits(
                    &cmd.producer,
                    extras.get(id).map_or("journal", |e| e.adapter),
                )
            })
        {
            return Err(ApiError::Forbidden(
                "This operation is not enabled for this company and surface".into(),
            ));
        }
        match cmd.action {
            Action::Stage => {
                let mut review = stage(
                    &mut cmd,
                    output["groups"].as_array().ok_or_else(stale)?,
                    plan,
                    extras,
                    next,
                )?;
                if matches!(self.review.status.as_str(), "draft" | "approved") {
                    for (id, item) in &self.review.recommendations {
                        if review.excluded.binary_search(id).is_err() {
                            review
                                .recommendations
                                .entry(id.clone())
                                .or_insert_with(|| item.clone());
                        }
                    }
                }
                let proposal = json!({"revision":cmd.revision,"review":review,"operator":actor,"grant":task.grant});
                let baselines = Value::Array(
                    review
                        .staged
                        .iter()
                        .map(|id| json!({"groupId":id,"bundle":plan.get(id),"effect":extras.get(id)}))
                        .collect(),
                );
                let selection = selection_digest(&proposal, &baselines)?;
                tx.execute("INSERT INTO lumiere_platform.import_changeset_revision
                    (organization_id,company_id,actor_identity,request_id,revision,parent_revision,schema_version,policy_version,producer,proposal,baselines)
                    VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,1,1,$7,$8,$9)",
                    &[&task.org,&task.company,&task.creator,&task.request,&selection,&self.review.selection,&cmd.producer,&proposal,&baselines])
                    .await.map_err(ApiError::internal)?;
                review.selection = Some(selection);
                *self = Self {
                    revision: cmd.revision,
                    grant: task.grant,
                    approver: None,
                    review,
                };
            }
            Action::Approve => {
                if self.review.status != "draft"
                    || self.review.staged.is_empty()
                    || self.review.selection != cmd.selection
                {
                    return Err(stale());
                }
                tx.execute("INSERT INTO lumiere_platform.import_changeset_approval
                    (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision)
                    VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$5,$6,$7)",
                    &[&task.org,&task.company,&task.creator,&task.request,&self.selection()?,&actor,&task.grant]).await.map_err(ApiError::internal)?;
                self.review.status = "approved".into();
                self.review.note = cmd.note.ok_or_else(invalid)?;
                self.approver = Some(actor.into());
            }
            Action::Merge => {
                if self.review.status != "approved"
                    || self.review.selection != cmd.selection
                    || self.approver.as_deref() != Some(actor)
                {
                    return Err(stale());
                }
                let mut outcomes = Vec::new();
                for id in &self.review.staged {
                    if let Some(extra) = extras.get(id) {
                        let (state, session, ctx) = live.ok_or_else(stale)?;
                        let op = Apply {
                            task,
                            selection: self.selection()?,
                            key: &cmd.request_key,
                            note: &self.review.note,
                            group: id,
                            ctx,
                            state,
                            session,
                            adapter: extra.adapter,
                        };
                        outcomes.push(effects::apply(tx, &op, extra).await?);
                    } else {
                        let execution = execute::Execution {
                            task,
                            owner: owner.ok_or_else(stale)?,
                            platform_user,
                            selection: self.selection()?,
                            key: &cmd.request_key,
                        };
                        outcomes.push(
                            execution
                                .apply(tx, id, plan.get(id).ok_or_else(stale)?)
                                .await?,
                        );
                    }
                }
                self.review.status = if outcomes.iter().all(|o| o["status"] == "verified") {
                    "verified"
                } else {
                    "partial"
                }
                .into();
                self.review.outcomes = outcomes;
            }
            Action::Recover => {
                if self.review.status != "stale"
                    || self.review.selection != cmd.selection
                    || self.approver.as_deref() != Some(actor)
                    || self.grant != task.grant
                    || self.review.staged.len() != 1
                {
                    return Err(stale());
                }
                let selection = self.selection()?;
                let group = &self.review.staged[0];
                let row=tx.query_opt("SELECT proposal,baselines FROM lumiere_platform.import_changeset_revision
                    WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND actor_identity=$3
                    AND request_id=$4 AND revision=$5",
                    &[&task.org,&task.company,&task.creator,&task.request,&selection])
                    .await.map_err(ApiError::internal)?.ok_or_else(stale)?;
                let proposal: Value = row.get(0);
                let baselines: Value = row.get(1);
                if selection_digest(&proposal, &baselines)? != selection
                    || proposal["grant"] != task.grant
                    || proposal["revision"] != self.revision
                    || !baselines.as_array().is_some_and(|b| b.len() == 1)
                    || baselines[0]["groupId"] != *group
                    || !baselines[0]["bundle"].is_null()
                {
                    return Err(stale());
                }
                let extra = effects::restore(&baselines[0]["effect"])?;
                let (state, session, ctx) = live.ok_or_else(stale)?;
                let op = Apply {
                    task,
                    selection,
                    key: &cmd.request_key,
                    note: &self.review.note,
                    group,
                    ctx,
                    state,
                    session,
                    adapter: extra.adapter,
                };
                let outcome = effects::recover(tx, &op, &extra).await?;
                self.review.status = if outcome["status"] == "verified" {
                    "verified"
                } else {
                    "partial"
                }
                .into();
                self.review.outcomes = vec![outcome];
            }
            Action::Cancel => {
                if !matches!(self.review.status.as_str(), "draft" | "approved") {
                    return Err(stale());
                }
                self.review = Review::empty(next, "cancelled");
                self.approver = None;
            }
        }
        self.review.version = next;
        tx.execute("INSERT INTO lumiere_platform.import_changeset_event
            (organization_id,company_id,actor_identity,request_id,version,request_key,payload_sha256,operator_identity,snapshot)
            VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9)",
            &[&task.org,&task.company,&task.creator,&task.request,&next,&cmd.request_key,&payload,&actor,&json!(self)])
            .await.map_err(ApiError::internal)?;
        Ok(())
    }
}
pub(super) struct Context<'a> {
    pub task: &'a Task<'a>,
    pub output: &'a Value,
    pub plan: &'a Plan,
    pub extras: &'a Extras,
    pub release: &'a effects::Release,
    pub live: Option<(
        &'a crate::state::AppState,
        &'a crate::session::ApiSession,
        &'a crate::trusted_context::TrustedOperationContext,
    )>,
    pub owner: Option<&'a ShopSales<'a>>,
    pub platform_user: &'a str,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_preference_is_bound_to_the_actual_conflict_and_has_no_effect() {
        let id = "c".repeat(64);
        let groups = vec![
            json!({"id":id,"adapter":"journal","reason":"possible_duplicate","kind":"conflict","reports":[{"itemId":"4760"},{"itemId":"4802"}]}),
        ];
        let choose = |item: &str| {
            let mut cmd=serde_json::from_value::<Command>(json!({"action":"stage","companyId":4097,
                "requestKey":"2".repeat(32),"revision":"b".repeat(64),"producer":"erp","version":1,"staged":[],
                "excluded":[],"focus":id,"preferReport":item,"note":"Compare both sections"})).unwrap();
            cmd.validate()?;
            stage(&mut cmd, &groups, &Plan::new(), &Extras::new(), 2)
        };
        let state = choose("4760").unwrap();
        assert_eq!(state.recommendations[&id], "4760");
        assert!(state.staged.is_empty() && state.impact.is_empty());
        assert!(choose("4902").is_err());
    }
}
