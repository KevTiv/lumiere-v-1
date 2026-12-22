//! Saved-task comparison and explicit, revision-bound historical sales commands.
mod effects;
mod execute;
mod export;
mod finance;
mod observations;
mod sku;
use effects::{receipt, Apply, Extra, Extras};
mod insights;
mod journals;
mod plan;
mod review;
#[cfg(test)]
mod tests;
mod worker;

use super::super::{
    full_administrator,
    module_backfill::{self, changeset::ShopSales},
    pg_pool, rollout_guard, scope, tasks, ApiError, AppState, OrgSession, StorageScope,
};
use crate::{
    platform_control,
    session::{self, ApiSession},
};
use review::{Command, Snapshot};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use axum::{
    extract::{Path, Query, State},
    http::header,
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use futures_util::{pin_mut, TryStreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio_postgres::{types::ToSql, Transaction};

static SLOTS: Semaphore = Semaphore::const_new(2);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewQuery {
    #[serde(alias = "companyId")]
    company_id: u64,
}

fn limit() -> ApiError {
    ApiError::Unprocessable("Comparison exceeds the supported size. Use a smaller task.".into())
}

// Stream bounded rows. Never report a new record based on a truncated target scan.
async fn collect(
    tx: &Transaction<'_>,
    sql: &str,
    params: &[&(dyn ToSql + Sync)],
    max: usize,
    budget: &mut usize,
) -> Result<Vec<Value>, ApiError> {
    let rows = tx
        .query_raw(sql, params.iter().copied())
        .await
        .map_err(ApiError::internal)?;
    pin_mut!(rows);
    let mut result = Vec::new();
    while let Some(row) = rows.try_next().await.map_err(ApiError::internal)? {
        if result.len() >= max {
            return Err(limit());
        }
        let value: Value = row.try_get(0).map_err(ApiError::internal)?;
        let bytes = serde_json::to_vec(&value)
            .map_err(ApiError::internal)?
            .len();
        *budget = budget.checked_sub(bytes).ok_or_else(limit)?;
        result.push(value);
    }
    Ok(result)
}

#[derive(Clone, PartialEq, Serialize)]
struct CoverageRow {
    record: i64,
    batch: i64,
    item: i64,
    revision: i32,
    product: String,
    day: String,
    facts: Value,
}

fn digest(value: &impl Serialize) -> Result<String, ApiError> {
    Ok(hex::encode(Sha256::digest(
        serde_json::to_vec(value).map_err(ApiError::internal)?,
    )))
}
fn coverage_digest(journal: &str, rows: &[CoverageRow]) -> Result<String, ApiError> {
    digest(&("shop-sales-readback-v1", journal, rows))
}
fn stale() -> ApiError {
    ApiError::Conflict(
        "The comparison, approval or assignment changed. Refresh before continuing.".into(),
    )
}

struct Task<'a> {
    viewer: StorageScope<'a>,
    org: String,
    company: String,
    creator: &'a str,
    request: &'a str,
    grant: i32,
}
impl Task<'_> {
    fn params(&self) -> [&(dyn ToSql + Sync); 4] {
        [&self.org, &self.company, &self.creator, &self.request]
    }
    async fn lock(&self, tx: &Transaction<'_>, write: bool) -> Result<(), ApiError> {
        if write {
            tx.query_opt(
                "SELECT request_id FROM lumiere_platform.import_task
                WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                AND actor_identity=$3 AND request_id=$4 AND approved_mode='prepare_import'
                AND state='needs_review' FOR NO KEY UPDATE",
                &self.params(),
            )
            .await
            .map_err(ApiError::internal)?
            .ok_or_else(stale)?;
        }
        tasks::handoff::lock_grant(
            tx,
            StorageScope {
                actor: self.creator,
                ..self.viewer
            },
            self.viewer.actor,
            self.request,
        )
        .await?;
        let revision = tx
            .query_opt(
                "SELECT revision FROM lumiere_platform.import_task_handoff
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
            AND actor_identity=$3 AND request_id=$4 FOR SHARE",
                &self.params(),
            )
            .await
            .map_err(ApiError::internal)?
            .map_or(0, |r| r.get::<_, i32>(0));
        if revision.checked_add(1) != Some(self.grant) {
            return Err(stale());
        }
        if write {
            module_backfill::lock_shop_sales(tx, &self.org, &self.company).await?;
        }
        Ok(())
    }
}

enum Audit {
    Evidence,
    Activity(i32),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AuditQuery {
    #[serde(alias = "company_id")]
    company_id: u64,
    before: Option<i32>,
}

fn private(data: Json<Value>) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "private, no-store")], data)
}

async fn audit(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path((request, section)): Path<(String, String)>,
    Query(query): Query<AuditQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let mode = match (section.as_str(), query.before) {
        ("evidence", None) => Audit::Evidence,
        ("activity", Some(before)) if before > 0 => Audit::Activity(before),
        _ => {
            return Err(ApiError::BadRequest(
                "Unknown review section or version".into(),
            ))
        }
    };
    run(
        &state,
        &session,
        &request,
        query.company_id,
        None,
        Some(mode),
    )
    .await
    .map(private)
}

async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(request): Path<String>,
    Query(query): Query<PreviewQuery>,
) -> Result<impl IntoResponse, ApiError> {
    run(&state, &session, &request, query.company_id, None, None)
        .await
        .map(private)
}

async fn change(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(request): Path<String>,
    Json(cmd): Json<Command>,
) -> Result<impl IntoResponse, ApiError> {
    cmd.validate()?;
    let company = cmd.company_id;
    let refresh = cmd.merges();
    let result = run(&state, &session, &request, company, Some(cmd), None).await?;
    if refresh {
        // Native records have changed. Return a fresh comparison so a subsequent
        // staging command cannot accidentally use the pre-merge evidence.
        return run(&state, &session, &request, company, None, None)
            .await
            .map(private);
    }
    Ok(private(result))
}

async fn current_access(state: &AppState, viewer: StorageScope<'_>) -> Result<(), ApiError> {
    let access = session::load_field_access_context(&state.stdb, viewer.actor, viewer.organization)
        .await
        .map_err(ApiError::Internal)?;
    if !access.is_some_and(|a| {
        a.organization_id == viewer.organization
            && a.identity_hex == viewer.actor
            && full_administrator(&a)
    }) {
        return Err(ApiError::Forbidden(
            "Current administration access is required".into(),
        ));
    }
    Ok(())
}

async fn run(
    state: &AppState,
    session: &ApiSession,
    request: &str,
    company_id: u64,
    cmd: Option<Command>,
    audit: Option<Audit>,
) -> Result<Json<Value>, ApiError> {
    if !tasks::valid_request_id(request) {
        return Err(ApiError::BadRequest(
            "Invalid import request identity".into(),
        ));
    }
    let ctx = scope(state, session, company_id).await?;
    let viewer = super::storage_scope(&ctx, company_id);
    let _slot = SLOTS
        .try_acquire()
        .map_err(|_| ApiError::Unavailable("Import comparison is busy. Retry shortly.".into()))?;
    current_access(state, viewer).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let (creator, saved) = tasks::handoff::read_for(pool, &ctx, viewer, request).await?;
    let task = Task {
        viewer,
        org: viewer.organization.to_string(),
        company: viewer.company.to_string(),
        creator: &creator,
        request,
        grant: saved["handoff"]["revision"]
            .as_i64()
            .and_then(|r| i32::try_from(r).ok())
            .and_then(|r| r.checked_add(1))
            .ok_or_else(stale)?,
    };
    let allowed = rollout_guard::refusal().await.is_none();
    let platform_user = if cmd.is_some() {
        if !allowed {
            return Err(ApiError::Unavailable("Import changes are paused".into()));
        }
        let credential =
            platform_control::find_user_credential_by_stdb_identity(pool, viewer.actor)
                .await
                .map_err(ApiError::internal)?
                .ok_or_else(|| {
                    ApiError::Forbidden("A durable import identity is required".into())
                })?;
        let user: String = credential.get("platform_user_id");
        session::load_stored_session(state, viewer.actor, viewer.organization, &user).await?;
        user
    } else {
        String::new()
    };
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let mut tx = client.transaction().await.map_err(ApiError::internal)?;
    if cmd.is_none() {
        tx.batch_execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .await
            .map_err(ApiError::internal)?;
    }
    tx.batch_execute(
        "SET LOCAL statement_timeout='10s'; SET LOCAL idle_in_transaction_session_timeout='60s'",
    )
    .await
    .map_err(ApiError::internal)?;
    let prepared = saved["status"] == "needs_review"
        && saved["decision"]["status"] == "approved"
        && saved["decision"]["selectedOptionId"] == "prepare_import";
    if cmd.is_some() && !prepared {
        return Err(stale());
    }
    let enabled = allowed
        && prepared
        && tx
            .query_one(
                "SELECT to_regclass('lumiere_platform.import_changeset_event') IS NOT NULL",
                &[],
            )
            .await
            .map_err(ApiError::internal)?
            .get::<_, bool>(0);
    if cmd.is_some() && !enabled {
        return Err(ApiError::Unavailable(
            "Changeset storage is not ready".into(),
        ));
    }
    task.lock(&tx, cmd.is_some()).await?;
    let output = if let Some(section) = audit {
        if !allowed {
            return Err(ApiError::Unavailable(
                "Review evidence is temporarily unavailable".into(),
            ));
        }
        match section {
            Audit::Evidence => export::evidence(&tx, &task).await?,
            Audit::Activity(before) => {
                json!({"version":1,"organizationId":task.org,"companyId":task.company,"taskId":task.request,
                "grant":task.grant,"activity":effects::history(&tx,&task,Some(before)).await?})
            }
        }
    } else {
        let params = &task.params();
        let mut budget = 32 * 1024 * 1024;
        let items = collect(
            &tx,
            if cmd.is_some() {
                concat!(include_str!("changeset/items.sql"), " FOR SHARE OF i, t")
            } else {
                include_str!("changeset/items.sql")
            },
            params,
            16_000,
            &mut budget,
        )
        .await?;
        if items.is_empty() {
            return Err(ApiError::Conflict(
                "No prepared review evidence is available".into(),
            ));
        }
        let records = collect(
            &tx,
            include_str!("changeset/records.sql"),
            &params[..2],
            16_000,
            &mut budget,
        )
        .await?;
        let links = collect(
            &tx,
            if cmd.is_some() {
                concat!(include_str!("changeset/links.sql"), " FOR SHARE OF l")
            } else {
                include_str!("changeset/links.sql")
            },
            params,
            256,
            &mut budget,
        )
        .await?;

        let journals = journals::load(&ctx, viewer.company, links).await?;
        let input = json!({"version":1,"organizationId":task.org,"companyId":task.company,"taskId":request,
        "creator":creator,"handoffRevision":saved["handoff"]["revision"],
        "items":items,"records":records,"journals":journals});
        let mut output = worker::compare(input).await?;
        output["organizationId"] = json!(task.org);
        if enabled {
            let (plan, owner) =
                plan::build(&tx, &ctx, &task, &items, &journals, &mut output).await?;
            let current_schema=tx.query_one("SELECT EXISTS(SELECT FROM information_schema.columns WHERE table_schema='lumiere_platform'
            AND table_name='import_changeset_receipt' AND column_name='operation_type')",&[]).await.map_err(ApiError::internal)?.get::<_,bool>(0);
            let release = effects::Release::configured(viewer);
            let extras = if current_schema {
                effects::extend(&tx, &ctx, &task, &items, &mut output).await?
            } else {
                Extras::new()
            };
            if extras.keys().any(|k| plan.contains_key(k)) {
                return Err(stale());
            }
            let revision = digest(&(&output["revision"], &plan, &extras, &release))?;
            output["writeAccess"] = json!(release);
            output["revision"] = json!(revision);
            let mut snapshot = Snapshot::load(&tx, &task, &revision).await?;
            if let Some(command) = cmd {
                let context = review::Context {
                    task: &task,
                    output: &output,
                    plan: &plan,
                    extras: &extras,
                    live: Some((state, session, &ctx)),
                    release: &release,
                    owner: owner.as_ref(),
                    platform_user: &platform_user,
                };
                snapshot.change(&mut tx, context, command).await?;
            }
            snapshot.retain_focus(output["groups"].as_array().ok_or_else(stale)?);
            output["review"] = snapshot.public(viewer.actor);
            output["activity"] = json!(effects::history(&tx, &task, None).await?);
        }
        output["sourceCoverage"] =
            effects::source_coverage(&items, output["groups"].as_array().ok_or_else(stale)?)?;
        output
    };
    current_access(state, viewer).await?;
    ctx.require_current_placement(&state.organization_placements)?;
    tx.commit().await.map_err(ApiError::internal)?;
    drop(client);
    let latest = scope(state, session, viewer.company).await?;
    let (owner, current) = tasks::handoff::read_for(pool, &latest, viewer, request).await?;
    if owner != creator || saved["handoff"]["revision"] != current["handoff"]["revision"] {
        return Err(stale());
    }
    Ok(Json(output))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/import-tasks/:request/changeset", get(read).post(change))
        .route("/import-tasks/:request/changeset/:section", get(audit))
        .merge(insights::router())
}
