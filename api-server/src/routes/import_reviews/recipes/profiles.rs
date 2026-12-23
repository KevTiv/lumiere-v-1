//! Company publications pin one private recipe version and one recipient.
//! The grant is independent of whole-task handoff and never authorizes a write.
mod projection;
mod requests;
#[cfg(test)]
mod tests;

use super::super::{
    full_administrator, model, pg_pool, resolve_membership_company_id, scope, task_company_scope,
    tasks, ApiError, AppState, FieldAccessContext, OrgSession, StorageScope,
    TrustedOperationContext,
};
use crate::session::load_field_access_context;
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use projection::{project, Section};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeSet, sync::Arc};
use tokio_postgres::Transaction;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    company_id: u64,
    profile_id: String,
    expected_revision: i32,
    command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Publish(Box<Publication>),
    Revoke {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Publication {
    recipe_key: String,
    recipe_version: i32,
    source_ordinal: i32,
    section_key: String,
    recipient: String,
    fields: BTreeSet<String>,
    expires_at: String,
    sales: Option<projection::Sales>,
    #[serde(default)]
    allow_generated_sku: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Read {
    company_id: u64,
    revision: i32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Grant {
    section: Section,
    expires_at: String,
    // Catalog proposals still require the native catalog approval.
    allow_generated_sku: bool,
}

fn unavailable() -> ApiError {
    ApiError::NotFound("source profile unavailable".into())
}

fn active(expires_at: &str, now: DateTime<Utc>) -> bool {
    DateTime::parse_from_rfc3339(expires_at).is_ok_and(|end| end > now)
}

async fn access_for(
    state: &AppState,
    organization: u64,
    identity: &str,
) -> Result<FieldAccessContext, ApiError> {
    load_field_access_context(&state.stdb, identity, organization)
        .await
        .map_err(ApiError::Internal)?
        .filter(|access| access.organization_id == organization && access.identity_hex == identity)
        .ok_or_else(unavailable)
}

// Use the same lock for new publications, replacements, revocations and reads.
// Acquire before selecting the head so a waiter sees a committed revocation.
async fn head(
    tx: &Transaction<'_>,
    organization: u64,
    company: u64,
    profile: &str,
) -> Result<i32, ApiError> {
    let lock = format!("import-profile/v1:{organization}:{company}:{profile}");
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&lock],
    )
    .await
    .map_err(ApiError::internal)?;
    let row = tx
        .query_one(
            "SELECT COALESCE(max(revision),0) FROM lumiere_platform.import_source_profile_revision
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND profile_id=$3",
            &[&organization.to_string(), &company.to_string(), &profile],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(row.get(0))
}

async fn prepare_grant(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
    publication: &Publication,
) -> Result<Grant, ApiError> {
    let org = context.organization_id();
    let actor = context.actor_identity();
    if !(0..20).contains(&publication.source_ordinal)
        || publication.recipe_version <= 0
        || !crate::wire_format::lower_hex(&publication.recipient, 64)
        || !active(&publication.expires_at, Utc::now())
    {
        return Err(ApiError::BadRequest("invalid publication or expiry".into()));
    }
    resolve_membership_company_id(
        context.client(),
        org,
        &publication.recipient,
        Some(company),
        "recipient is outside this company",
    )
    .await?;
    let access = access_for(state, org, &publication.recipient).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let recipe = pool
        .get()
        .await
        .map_err(ApiError::internal)?
        .query_opt(
            "SELECT r.document_json, r.source_request_id, s.file_name, s.source_sha256
             FROM lumiere_platform.import_recipe_version r
             JOIN lumiere_platform.import_task_source s
               ON (s.organization_id,s.company_id,s.actor_identity,s.request_id) =
                  (r.organization_id,r.company_id,r.actor_identity,r.source_request_id)
             WHERE r.organization_id=$1::text::numeric AND r.company_id=$2::text::numeric
               AND r.actor_identity=$3 AND r.recipe_key=$4 AND r.version=$5 AND s.ordinal=$6",
            &[
                &org.to_string(),
                &company.to_string(),
                &actor,
                &publication.recipe_key,
                &publication.recipe_version,
                &publication.source_ordinal,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(unavailable)?;
    let task = tasks::read_task(
        &pool,
        StorageScope {
            organization: org,
            company,
            actor,
        },
        recipe.get("source_request_id"),
    )
    .await?;
    tasks::handoff::require_document_access(context, company, actor, &task, false).await?;
    let section = Section::from_recipe(
        &recipe.get("document_json"),
        &task["coverage"],
        recipe.get("file_name"),
        recipe.get("source_sha256"),
        publication,
    )?;
    if section.visible_fields(&access) != publication.fields {
        return Err(ApiError::Forbidden(
            "recipient cannot read all requested fields".into(),
        ));
    }
    Ok(Grant {
        section,
        expires_at: publication.expires_at.clone(),
        allow_generated_sku: publication.allow_generated_sku,
    })
}

async fn change(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(change): Json<Change>,
) -> Result<Json<Value>, ApiError> {
    let company = change.company_id;
    let context = scope(&state, &session, company).await?;
    let org = context.organization_id();
    let actor = context.actor_identity();
    if !full_administrator(&access_for(&state, org, actor).await?) {
        return Err(ApiError::Forbidden("administrator access required".into()));
    }
    if !model::valid_request_id(&change.profile_id)
        || !(0..i32::MAX).contains(&change.expected_revision)
    {
        return Err(ApiError::BadRequest("invalid profile or revision".into()));
    }
    let (key, version, recipient, grant) = match &change.command {
        Command::Publish(publication) => {
            let grant = prepare_grant(&state, &context, company, publication).await?;
            (
                Some(publication.recipe_key.as_str()),
                Some(publication.recipe_version),
                Some(publication.recipient.as_str()),
                Some(serde_json::to_value(grant).map_err(ApiError::internal)?),
            )
        }
        Command::Revoke {} if change.expected_revision == 0 => return Err(unavailable()),
        Command::Revoke {} => (None, None, None, None),
    };
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let current = head(&tx, org, company, &change.profile_id).await?;
    if current != change.expected_revision {
        return Err(ApiError::Conflict("source profile revision changed".into()));
    }
    let revision = current + 1;
    tx.execute(
        "INSERT INTO lumiere_platform.import_source_profile_revision
         (organization_id,company_id,profile_id,revision,publisher_identity,
          recipe_key,recipe_version,recipient_identity,grant_json)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9)",
        &[
            &org.to_string(),
            &company.to_string(),
            &change.profile_id,
            &revision,
            &actor,
            &key,
            &version,
            &recipient,
            &grant,
        ],
    )
    .await
    .map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(json!({
        "companyId": company.to_string(), "profileId": change.profile_id,
        "revision": revision, "revoked": grant.is_none()
    })))
}

/// Immutable assignment selected by the authenticated reviewer. Re-resolve on
/// every request. Never retain an authorization between review and dispatch.
pub(super) struct Assignment {
    organization: u64,
    company: u64,
    profile: String,
    revision: i32,
    publisher: String,
    recipient: String,
    request: String,
    grant: Grant,
}

pub(super) async fn assignment(
    context: &TrustedOperationContext,
    company: u64,
    profile: String,
    revision: i32,
) -> Result<Assignment, ApiError> {
    resolve_profile(context, company, profile, revision, false).await
}

async fn resolve_profile(
    context: &TrustedOperationContext,
    company: u64,
    profile: String,
    revision: i32,
    allow_publisher: bool,
) -> Result<Assignment, ApiError> {
    context.require_company_scope(&[company])?;
    if !model::valid_request_id(&profile) || revision <= 0 {
        return Err(unavailable());
    }
    let org = context.organization_id();
    let actor = context.actor_identity();
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let row = pool
        .get()
        .await
        .map_err(ApiError::internal)?
        .query_opt(
            "SELECT p.publisher_identity,p.recipient_identity,p.grant_json,r.source_request_id
             FROM lumiere_platform.import_source_profile_revision p
             JOIN lumiere_platform.import_recipe_version r
               ON (r.organization_id,r.company_id,r.actor_identity,r.recipe_key,r.version) =
                  (p.organization_id,p.company_id,p.publisher_identity,p.recipe_key,p.recipe_version)
             WHERE p.organization_id=$1::text::numeric AND p.company_id=$2::text::numeric
               AND p.profile_id=$3 AND p.revision=$4 AND (p.recipient_identity=$5 OR ($6 AND p.publisher_identity=$5))
               AND NOT EXISTS (
                 SELECT 1 FROM lumiere_platform.import_source_profile_revision newer
                 WHERE (newer.organization_id,newer.company_id,newer.profile_id) =
                       (p.organization_id,p.company_id,p.profile_id) AND newer.revision>p.revision)",
            &[&org.to_string(), &company.to_string(), &profile, &revision, &actor,&allow_publisher],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(unavailable)?;
    let grant: Grant = serde_json::from_value(row.get("grant_json")).map_err(ApiError::internal)?;
    if !active(&grant.expires_at, Utc::now()) {
        return Err(unavailable());
    }
    let publisher: String = row.get("publisher_identity");
    let request: String = row.get("source_request_id");
    let task = tasks::read_task(
        &pool,
        StorageScope {
            organization: org,
            company,
            actor: &publisher,
        },
        &request,
    )
    .await?;
    tasks::handoff::require_document_access(context, company, &publisher, &task, false)
        .await
        .map_err(|_| unavailable())?;
    Ok(Assignment {
        organization: org,
        company,
        profile,
        revision,
        publisher,
        recipient: row.get("recipient_identity"),
        request,
        grant,
    })
}

impl Assignment {
    /// Hold through the consuming transaction. The returned fields are the
    /// upper bound on visibility, never an approval or destination capability.
    pub(super) async fn lock_grant(
        &self,
        tx: &Transaction<'_>,
        state: &AppState,
        context: &TrustedOperationContext,
    ) -> Result<BTreeSet<String>, ApiError> {
        context.require_company_scope(&[self.company])?;
        context.require_current_placement(&state.organization_placements)?;
        if context.organization_id() != self.organization
            || context.actor_identity() != self.recipient
        {
            return Err(unavailable());
        }
        let latest = head(tx, self.organization, self.company, &self.profile).await?;
        resolve_membership_company_id(
            context.client(),
            self.organization,
            &self.recipient,
            Some(self.company),
            "recipient is outside this company",
        )
        .await?;
        let current = access_for(state, self.organization, &self.recipient).await?;
        self.authorize(latest, context.field_access(), &current, Utc::now())
    }

    fn authorize(
        &self,
        latest: i32,
        session: &FieldAccessContext,
        current: &FieldAccessContext,
        now: DateTime<Utc>,
    ) -> Result<BTreeSet<String>, ApiError> {
        if latest != self.revision
            || !active(&self.grant.expires_at, now)
            || [session, current].iter().any(|access| {
                access.organization_id != self.organization || access.identity_hex != self.recipient
            })
        {
            return Err(unavailable());
        }
        let mut visible = self.grant.section.visible_fields(current);
        let at_login = self.grant.section.visible_fields(session);
        visible.retain(|field| at_login.contains(field));
        if visible.is_empty() {
            return Err(unavailable());
        }
        Ok(visible)
    }
}

async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(profile): Path<String>,
    Query(query): Query<Read>,
) -> Result<Json<Value>, ApiError> {
    let context = task_company_scope(&state, &session, query.company_id).await?;
    review_section(&state, &context, query.company_id, profile, query.revision)
        .await
        .map(Json)
}

/// Shared by the HTTP route and future harness reads. Only the projected
/// fields and scoped proposals cross the service boundary.
pub(super) async fn review_section(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
    profile: String,
    revision: i32,
) -> Result<Value, ApiError> {
    let assigned = assignment(context, company, profile, revision).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let visible = assigned.lock_grant(&tx, state, context).await?;
    let projected = project(&tx, &assigned, &visible).await?;
    let mut commands = vec!["inspect"];
    if assigned.publisher != assigned.recipient
        && !projected.rows.is_empty()
        && requests::installed(&tx).await?
    {
        commands.push("request_review");
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(json!({
        "organizationId": assigned.organization.to_string(), "companyId": company.to_string(), "profileId": assigned.profile,
        "revision": assigned.revision, "fields": visible, "rows": projected.rows,
        "reviewToken":projected.token,"commands": commands
    }))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/import-source-profiles", get(requests::list).post(change))
        .route(
            "/import-source-profiles/:profile/requests",
            get(requests::inbox).post(requests::submit),
        )
        .route(
            "/import-source-profiles/:profile/requests/:request/review",
            post(requests::review),
        )
        .route("/import-source-profiles/:profile", get(read))
        .layer(DefaultBodyLimit::max(32 * 1024))
}
