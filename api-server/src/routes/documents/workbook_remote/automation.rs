//! Durable, prepare-only delegation for one linked workbook.

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Router,
};
use serde_json::{json, Value};

use super::{access, db, unlinked, watch, Book, Scope, KEY};
use crate::{
    cold_tier::pg_pool, error::ApiError, platform_control,
    routes::import_reviews::connected_workbooks::prepare_latest, session::load_stored_session,
    state::AppState, web_session::OrgSession,
};

// Move the next regular poll forward at claim time. A wake during the run can
// then move it back to now without being overwritten by completion.
const CLAIM: &str = "WITH due AS (
    SELECT organization_id, company_id, workbook_id FROM lumiere_platform.sales_workbook_automation
    WHERE enabled AND ((lease_id IS NULL AND next_check_at <= now()) OR lease_until <= now())
    ORDER BY next_check_at, organization_id, company_id, workbook_id LIMIT 1 FOR UPDATE SKIP LOCKED
) UPDATE lumiere_platform.sales_workbook_automation a
    SET lease_id=$1, lease_until=now()+interval '120 seconds', next_check_at=now()+interval '15 minutes'
    FROM due WHERE (a.organization_id,a.company_id,a.workbook_id)=(due.organization_id,due.company_id,due.workbook_id)
    RETURNING a.organization_id::text, a.company_id::text, a.workbook_id, a.granted_by, a.platform_user_id,
        a.lease_id, a.document_id::text, a.connection_id::text, a.external_id";
const FINISH: &str = "UPDATE lumiere_platform.sales_workbook_automation
    SET last_checked_at=now(), last_outcome=$2, proposal_id=$3, lease_id=NULL, lease_until=NULL,
        enabled=($2 <> 'accessDenied'),
        next_check_at=CASE WHEN $2='retry' THEN least(next_check_at,now()+interval '1 minute') ELSE next_check_at END
    WHERE lease_id=$1 AND lease_until>now()";
pub(super) const WAKE: &str = "UPDATE lumiere_platform.sales_workbook_automation SET next_check_at=now()
    WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3 AND enabled";

/// A revoked or replaced job may neither start a pull nor persist its results.
/// In a transaction the shared row lock fences revocation through commit.
/// Scope includes the exact file identity originally authorized by the grantor.
pub(crate) async fn require_lease(
    db: &impl deadpool_postgres::GenericClient,
    org: &str,
    company: &str,
    workbook_id: &str,
    actor: &str,
    lease: &str,
) -> Result<(), ApiError> {
    db.query_opt(
        "SELECT 1 FROM lumiere_platform.sales_workbook_automation a
         JOIN lumiere_platform.sales_workbook_remote r USING (organization_id,company_id,workbook_id,document_id,connection_id,external_id)
         WHERE a.organization_id=$1::text::numeric AND a.company_id=$2::text::numeric AND a.workbook_id=$3
           AND a.enabled AND a.granted_by=$4 AND a.lease_id=$5 AND a.lease_until>clock_timestamp() FOR SHARE OF a, r",
        &[&org, &company, &workbook_id, &actor, &lease],
    )
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::Forbidden("The automatic workbook preparation grant is no longer active.".into()))?;
    Ok(())
}

async fn read_status(book: &Book) -> Result<watch::StatusResponse, ApiError> {
    let row = db()
        .await?
        .query_opt(
            &format!(
                "SELECT enabled, last_outcome, proposal_id,
        to_char(last_checked_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS checked,
        to_char(next_check_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS due
        FROM lumiere_platform.sales_workbook_automation WHERE {KEY}"
            ),
            &[&book.org, &book.company, &book.id],
        )
        .await
        .map_err(ApiError::internal)?;
    let enabled = row
        .as_ref()
        .is_some_and(|row| row.get::<_, bool>("enabled"));
    let optional = |col: &str| row.as_ref().and_then(|row| row.get::<_, Option<&str>>(col));
    Ok(watch::private(
        json!({"enabled":enabled, "lastCheckedAt":optional("checked"),
        "lastOutcome":optional("last_outcome"), "proposalId":optional("proposal_id"),
        "nextCheckAt":optional("due").filter(|_| enabled)}),
    ))
}

async fn status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<watch::StatusResponse, ApiError> {
    let book = Book::read(&state, &session, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    access::require_document(&state, &session.session, q.company_id, target.document).await?;
    read_status(&book).await
}

async fn enable(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<watch::StatusResponse, ApiError> {
    let book = Book::read(&state, &session, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let actor = &session.session.identity_hex;
    let credential = platform_control::find_user_credential_by_stdb_identity(pool, actor)
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| {
            ApiError::Forbidden(
                "A durable ERP identity is required for automatic preparation.".into(),
            )
        })?;
    let platform_user: String = credential.get("platform_user_id");
    let operator =
        load_stored_session(&state, actor, session.organization_id, &platform_user).await?;
    // Check credentials and exact file authorization for the background principal before granting.
    access::open(
        &state,
        &operator,
        q.company_id,
        target.document,
        Some(&target),
        false,
    )
    .await?;
    let mut client = db().await?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    if book.binding(&tx).await?.as_ref() != Some(&target) {
        return Err(unlinked());
    }
    tx.execute("INSERT INTO lumiere_platform.sales_workbook_automation AS a
        (organization_id,company_id,workbook_id,document_id,connection_id,external_id,granted_by,platform_user_id,renew_watch)
        VALUES ($1::text::numeric,$2::text::numeric,$3,$4::text::numeric,$5::text::numeric,$6,$7,$8,
            EXISTS (SELECT 1 FROM lumiere_platform.sales_workbook_remote_watch WHERE organization_id=$1::text::numeric
              AND company_id=$2::text::numeric AND workbook_id=$3 AND resource_id IS NOT NULL))
        ON CONFLICT (organization_id,company_id,workbook_id) DO UPDATE SET granted_by=EXCLUDED.granted_by,
          platform_user_id=EXCLUDED.platform_user_id, document_id=EXCLUDED.document_id, connection_id=EXCLUDED.connection_id,
          external_id=EXCLUDED.external_id, renew_watch=EXCLUDED.renew_watch, enabled=true, next_check_at=now(),
          lease_id=NULL, lease_until=NULL, last_outcome=NULL, last_checked_at=NULL, proposal_id=NULL WHERE NOT a.enabled",
        &[&book.org,&book.company,&book.id,&target.document.to_string(),&target.connection.to_string(),&target.file,actor,&platform_user]).await.map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    drop(client);
    read_status(&book).await
}

async fn disable(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<watch::StatusResponse, ApiError> {
    // Company workbook admins can revoke the grant even when provider or document access is lost.
    let book = Book::read(&state, &session, q.company_id, id).await?;
    db().await?
        .execute(
            &format!("DELETE FROM lumiere_platform.sales_workbook_automation WHERE {KEY}"),
            &[&book.org, &book.company, &book.id],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(watch::private(
        json!({"enabled":false,"lastOutcome":null,"lastCheckedAt":null,"proposalId":null,"nextCheckAt":null}),
    ))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/documents/workbook-remote/:id/automation-status",
            get(status),
        )
        .route(
            "/documents/workbook-remote/:id/automation-enable",
            post(enable),
        )
        .route(
            "/documents/workbook-remote/:id/automation-disable",
            post(disable),
        )
}

async fn execute(
    state: &AppState,
    job: &tokio_postgres::Row,
    lease: &str,
) -> Result<Value, ApiError> {
    let org = super::positive_id(job.get("organization_id"))?;
    let company = super::positive_id(job.get("company_id"))?;
    let id: &str = job.get("workbook_id");
    let session = OrgSession {
        session: load_stored_session(
            state,
            job.get("granted_by"),
            org,
            job.get("platform_user_id"),
        )
        .await?,
        organization_id: org,
    };
    let book = Book::read(state, &session, company, id.to_owned()).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    if target.document != super::positive_id(job.get("document_id"))?
        || target.connection != super::positive_id(job.get("connection_id"))?
        || target.file != job.get::<_, &str>("external_id")
    {
        return Err(ApiError::Forbidden(
            "The delegated workbook origin changed.".into(),
        ));
    }
    let renewed = watch::renew_if_due(state, &session, company, &book, &target, lease).await;
    if let Err(error) = renewed {
        tracing::warn!(%error,"automatic workbook watch renewal failed");
    }
    prepare_latest(state, &session, company, id, Some(lease)).await
}

fn failure(error: &ApiError) -> &'static str {
    match error {
        ApiError::Unauthorized
        | ApiError::Forbidden(_)
        | ApiError::Gone(_)
        | ApiError::NotFound(_) => "accessDenied",
        ApiError::BadRequest(_)
        | ApiError::Conflict(_)
        | ApiError::Unprocessable(_)
        | ApiError::UnsupportedMediaType(_) => "needsReview",
        _ => "retry",
    }
}

fn prepared_outcome(reply: &Value) -> (&'static str, Option<&str>) {
    match reply["status"].as_str() {
        Some("prepared") => reply["proposal"]["proposalId"]
            .as_str()
            .map_or(("retry", None), |id| ("prepared", Some(id))),
        Some("unchanged") => ("unchanged", None),
        _ => ("retry", None),
    }
}

async fn run_once(state: &AppState) -> Result<bool, ApiError> {
    let lease = format!("{:032x}", rand::random::<u128>());
    let Some(job) = db()
        .await?
        .query_opt(CLAIM, &[&lease])
        .await
        .map_err(ApiError::internal)?
    else {
        return Ok(false);
    };
    let result = tokio::time::timeout(Duration::from_secs(100), execute(state, &job, &lease)).await;
    let (outcome, proposal) = match &result {
        Ok(Ok(reply)) => prepared_outcome(reply),
        Ok(Err(err)) => (failure(err), None),
        _ => ("retry", None),
    };
    db().await?
        .execute(FINISH, &[&lease, &outcome, &proposal])
        .await
        .map_err(ApiError::internal)?;
    Ok(true)
}

pub(crate) fn start_worker(state: Arc<AppState>) {
    if state.config.stdb_credential_encryption_key.is_none() {
        return;
    }
    tokio::spawn(async move {
        loop {
            match run_once(&state).await {
                Ok(true) => tokio::task::yield_now().await,
                Ok(false) => tokio::time::sleep(Duration::from_secs(5)).await,
                Err(error) => {
                    tracing::warn!(%error,"workbook preparation scheduler unavailable");
                    tokio::time::sleep(Duration::from_secs(15)).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests;
