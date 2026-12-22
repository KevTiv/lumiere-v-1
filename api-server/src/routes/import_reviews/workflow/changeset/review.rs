//! Versioned commands. The client can select server groups, never submit posting data.
use super::{digest, execute, plan::Plan, stale, ApiError, ShopSales, Task, Transaction};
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
    Cancel,
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Choose current groups and supply only the requested review fields".into())
}

impl Command {
    pub fn merges(&self) -> bool {
        matches!(self.action, Action::Merge)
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
            || self.selection.is_some() != matches!(self.action, Action::Approve | Action::Merge)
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

fn stage(cmd: &mut Command, groups: &[Value], plan: &Plan, next: i32) -> Result<Review, ApiError> {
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
    let mut totals = BTreeMap::<&str, (i128, usize, usize)>::new();
    let mut seen = BTreeSet::new();
    for id in &staged {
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
    Ok(Review {
        staged,
        excluded,
        impact,
        note: cmd.note.take().ok_or_else(invalid)?,
        focus: cmd.focus.take(),
        ..Review::empty(next, "draft")
    })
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
        match cmd.action {
            Action::Stage => {
                let mut review = stage(
                    &mut cmd,
                    output["groups"].as_array().ok_or_else(stale)?,
                    plan,
                    next,
                )?;
                let proposal = json!({"revision":cmd.revision,"review":review,"operator":actor,"grant":task.grant});
                let baselines = Value::Array(
                    review
                        .staged
                        .iter()
                        .map(|id| json!({"groupId":id,"bundle":plan[id]}))
                        .collect(),
                );
                let selection = digest(&(&proposal, &baselines))?;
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
                let execution = execute::Execution {
                    task,
                    owner: owner.ok_or_else(stale)?,
                    platform_user,
                    selection: self.selection()?,
                    key: &cmd.request_key,
                };
                let mut outcomes = Vec::new();
                for id in &self.review.staged {
                    outcomes.push(
                        execution
                            .apply(tx, id, plan.get(id).ok_or_else(stale)?)
                            .await?,
                    );
                }
                self.review.status = if outcomes.iter().all(|o| o["status"] == "verified") {
                    "verified"
                } else {
                    "partial"
                }
                .into();
                self.review.outcomes = outcomes;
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
    pub owner: Option<&'a ShopSales<'a>>,
    pub platform_user: &'a str,
}
