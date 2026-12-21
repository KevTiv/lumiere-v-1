//! An explicit grant for one immutable company file. The ordinary document,
//! its drafts and its object URL retain their owner-only read policies.
use super::*;
use crate::{
    cold_tier::pg_pool, query_exec::publication_folders, session::parse_stdb_identity_hex,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use stdb_auth::{has_resource_field_read_permission, permission_allowed};

#[path = "formalities.rs"]
pub(crate) mod formalities;
#[path = "document_git_export.rs"]
mod git_export;
#[path = "payment_review_evidence.rs"]
mod payment_review;
#[path = "document_reviewers.rs"]
mod reviewers;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/documents/payment-review", get(payment_review::read))
        .route("/documents/formality-review", get(formalities::download))
        .route(
            "/documents/publications",
            get(list).post(change).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/documents/publications/download", get(download))
        .route("/documents/publications/reviewers", get(reviewers::list))
        .route(
            "/documents/publications/git-export",
            get(git_export::download),
        )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct List {
    organization_id: u64,
    company_id: u64,
    document_id: Option<u64>,
    status: Option<String>,
    #[serde(default)]
    offset: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Selection {
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    version_id: u64,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Submit,
    Comment,
    Publish,
    Decline,
    Withdraw,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    action: Action,
    document_id: String,
    version_id: String,
    checksum: String,
    reason: Option<String>,
    assigned_reviewer: Option<String>,
    review_note: Option<String>,
    #[serde(default)]
    comment_count: i32,
}

struct Scope {
    history: stdb_client::StdbClient,
    ctx: TrustedOperationContext,
    company: u64,
    admin: bool,
    writer: bool,
    git_exports: Arc<BTreeSet<(u64, u64, u64)>>,
}

fn publication_read_allowed(access: &stdb_auth::FieldAccessContext) -> bool {
    ["id", "company_id", "owner_id", "url", "checksum"]
        .iter()
        .all(|field| has_resource_field_read_permission(Some(access), "documents", field))
        && [
            "id",
            "document_id",
            "url",
            "checksum",
            "file_name",
            "version_number",
            "created_by",
        ]
        .iter()
        .all(|field| has_resource_field_read_permission(Some(access), "document-versions", field))
}

impl Scope {
    async fn checked(
        state: &AppState,
        session: &ApiSession,
        org: u64,
        company: u64,
    ) -> Result<Self, ApiError> {
        let ctx = TrustedOperationContext::for_resource_read(state, session)?;
        let access = ctx.field_access();
        if org != ctx.organization_id()
            || company == 0
            || parse_stdb_identity_hex(ctx.actor_identity()).is_none()
            || !publication_read_allowed(access)
        {
            return Err(ApiError::Forbidden(
                "Company document access required".into(),
            ));
        }
        resolve_membership_company_id(
            ctx.client(),
            org,
            ctx.actor_identity(),
            Some(company),
            "Document company changed",
        )
        .await?;
        Ok(Self {
            history: state.stdb.clone(),
            git_exports: state.config.document_git_exports.clone(),
            admin: permission_allowed(access, "document", "admin"),
            writer: permission_allowed(access, "document", "write"),
            ctx,
            company,
        })
    }

    fn actor(&self) -> &str {
        self.ctx.actor_identity()
    }
    fn org(&self) -> u64 {
        self.ctx.organization_id()
    }

    async fn refresh(&self, state: &AppState, session: &ApiSession) -> Result<Self, ApiError> {
        self.ctx
            .require_current_placement(&state.organization_placements)?;
        if !creator_matches(Some(&session.identity_hex), self.actor()) {
            return Err(ApiError::Forbidden("Document access changed".into()));
        }
        Self::checked(state, session, self.org(), self.company).await
    }
}

fn unavailable() -> ApiError {
    ApiError::NotFound("This revision is unavailable for publication".into())
}

fn stale() -> ApiError {
    ApiError::Conflict("The revision or review changed. Refresh and review it again.".into())
}

fn positive_id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && id.to_string() == value)
        .ok_or_else(|| ApiError::BadRequest("Invalid document or version".into()))
}

// The grant's digest, author and version must all match the live immutable row.
struct Grant {
    doc: u64,
    version: u64,
    checksum: String,
    author: String,
    reason: String,
    submitted_at: String,
    decision: Option<String>,
    decided_at: Option<String>,
    reviewer: Option<String>,
    assigned_reviewer: Option<String>,
    comments: Value,
    review_note: Option<String>,
    withdrawn: bool,
    archived: bool,
}

impl Grant {
    fn status(&self) -> &str {
        if self.withdrawn {
            "withdrawn"
        } else if self.archived {
            "archived"
        } else {
            self.decision.as_deref().unwrap_or("pending")
        }
    }

    fn accessible(&self, actor: &str, admin: bool) -> bool {
        !self.withdrawn
            && (self.author == actor
                || self.review_admin(actor, admin)
                || self.decision.as_deref() == Some("published"))
    }

    fn review_admin(&self, actor: &str, admin: bool) -> bool {
        admin
            && self
                .assigned_reviewer
                .as_deref()
                .is_none_or(|id| id == actor)
    }

    fn may_review(&self, actor: &str, admin: bool) -> bool {
        self.review_admin(actor, admin) && self.author != actor && self.status() == "pending"
    }

    fn may_comment(&self, actor: &str, admin: bool, writer: bool) -> bool {
        self.status() == "pending"
            && ((writer && self.author == actor) || self.may_review(actor, admin))
            && self
                .comments
                .as_array()
                .is_some_and(|comments| comments.len() < 50)
    }

    fn may_withdraw(&self, actor: &str, admin: bool) -> bool {
        match self.status() {
            "pending" => self.review_admin(actor, admin) || self.author == actor,
            "published" | "archived" => admin || self.author == actor,
            _ => false,
        }
    }
}

const PAGE: usize = 30;

const LIST_SQL: &str = "WITH visible AS (
    SELECT p.*, (author = $3 OR ($4 AND coalesce(reviewer, assigned_reviewer, $3) = $3)) AS participant,
           decision IS NOT DISTINCT FROM 'published' AND EXISTS (
        SELECT 1 FROM lumiere_platform.document_publication newer
        WHERE newer.organization_id = p.organization_id AND newer.company_id = p.company_id
            AND newer.document_id = p.document_id AND newer.version_id > p.version_id
            AND newer.decision = 'published'
    ) AS archived
    FROM lumiere_platform.document_publication p
    WHERE organization_id = $1::text::numeric AND company_id = $2::text::numeric
    AND (author = $3 OR ($4 AND (assigned_reviewer IS NULL OR assigned_reviewer = $3))
         OR (decision = 'published' AND withdrawn_at IS NULL))
    AND ($5::text IS NULL OR document_id = $5::text::numeric)
    AND ($6::text IS NULL OR version_id = $6::text::numeric)
)
SELECT document_id::text, version_id::text, checksum, author, reason,
    to_json(submitted_at) #>> '{}', decision, to_json(decided_at) #>> '{}',
    reviewer, withdrawn_at IS NOT NULL, archived,
    CASE WHEN participant THEN assigned_reviewer END,
    CASE WHEN participant THEN review_note END,
    CASE WHEN participant THEN review_comments ELSE '[]'::jsonb END
FROM visible
WHERE $8::text IS NULL OR $8 = CASE
    WHEN withdrawn_at IS NOT NULL THEN 'withdrawn'
    WHEN archived THEN 'archived'
    ELSE coalesce(decision,'pending') END
ORDER BY submitted_at DESC, visible.version_id DESC LIMIT 31 OFFSET $7";

const SUBMIT_SQL: &str = "INSERT INTO lumiere_platform.document_publication
             (organization_id, company_id, document_id, version_id, checksum, author, reason, assigned_reviewer)
             VALUES ($1::text::numeric, $2::text::numeric, $3::text::numeric, $4::text::numeric, $5, $6, $7, $8)
             ON CONFLICT DO NOTHING";

// Appending and deciding both compare the discussion length under the row lock.
// A concurrent reply must be seen before a decision can succeed.
const COMMENT_SQL: &str = "UPDATE lumiere_platform.document_publication
             SET review_comments = review_comments || jsonb_build_array(
                 jsonb_build_object('actor', $6::text, 'message', $7::text, 'createdAt', now()))
             WHERE organization_id = $1::text::numeric AND company_id = $2::text::numeric
               AND document_id = $3::text::numeric AND version_id = $4::text::numeric AND checksum = $5
               AND (author = $6 OR ($8 AND (assigned_reviewer IS NULL OR assigned_reviewer = $6)))
               AND jsonb_array_length(review_comments) = $9 AND jsonb_array_length(review_comments) < 50
               AND decision IS NULL AND withdrawn_at IS NULL";

const DECIDE_SQL: &str = "UPDATE lumiere_platform.document_publication SET decision = $7, reviewer = $6, decided_at = now(), review_note = $8
             WHERE organization_id = $1::text::numeric AND company_id = $2::text::numeric
               AND document_id = $3::text::numeric AND version_id = $4::text::numeric AND checksum = $5
               AND author <> $6 AND decision IS NULL AND withdrawn_at IS NULL
               AND (assigned_reviewer IS NULL OR assigned_reviewer = $6)
               AND jsonb_array_length(review_comments) = $9";

const WITHDRAW_SQL: &str = "UPDATE lumiere_platform.document_publication SET withdrawn_by = $6, withdrawn_at = now()
             WHERE organization_id = $1::text::numeric AND company_id = $2::text::numeric
               AND document_id = $3::text::numeric AND version_id = $4::text::numeric AND checksum = $5
               AND (author = $6 OR ($7 = 'admin' AND (decision = 'published' OR assigned_reviewer IS NULL OR assigned_reviewer = $6)))
               AND decision IS DISTINCT FROM 'declined' AND withdrawn_at IS NULL";

async fn grants(
    scope: &Scope,
    doc: Option<u64>,
    version: Option<u64>,
    offset: u32,
    status: Option<&str>,
) -> Result<Vec<Grant>, ApiError> {
    let client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::unavailable)?;
    let rows = client
        .query(
            LIST_SQL,
            &[
                &scope.org().to_string(),
                &scope.company.to_string(),
                &scope.actor(),
                &scope.admin,
                &doc.map(|id| id.to_string()),
                &version.map(|id| id.to_string()),
                &i64::from(offset),
                &status,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    rows.iter()
        .map(|r| {
            Ok(Grant {
                doc: positive_id(r.get(0))?,
                version: positive_id(r.get(1))?,
                checksum: r.get(2),
                author: r.get(3),
                reason: r.get(4),
                submitted_at: r.get(5),
                decision: r.get(6),
                decided_at: r.get(7),
                reviewer: r.get(8),
                withdrawn: r.get(9),
                archived: r.get(10),
                assigned_reviewer: r.get(11),
                review_note: r.get(12),
                comments: r.get(13),
            })
        })
        .collect()
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    id: u64,
    document_id: u64,
    organization_id: u64,
    created_by: String,
    version_number: u32,
    file_name: String,
    url: String,
    checksum: String,
    is_current: bool,
    created_at: Value,
}

struct Parent {
    author: String,
    current: u64,
    locked: bool,
}

fn eligible_parent(row: &Value, org: u64, company: u64, folders: &BTreeSet<u64>) -> Option<Parent> {
    if row["organizationId"].as_u64()? != org
        || row["companyId"].as_u64()? != company
        || row["isDeleted"].as_bool()?
        || [
            "resModel",
            "resId",
            "classificationId",
            "fiscalKind",
            "partnerId",
        ]
        .iter()
        .any(|key| row.get(key) != Some(&Value::Null))
        || match row.get("folderId")? {
            Value::Null => false,
            value => !folders.contains(&value.as_u64()?),
        }
    {
        return None;
    }
    Some(Parent {
        author: parse_stdb_identity_hex(row["ownerId"].as_str()?)?,
        current: row["currentVersionId"].as_u64()?,
        locked: row["isLocked"].as_bool()?,
    })
}

struct Sources {
    parents: BTreeMap<u64, Parent>,
    versions: BTreeMap<u64, Revision>,
}

fn predicate(column: &str, ids: &BTreeSet<u64>) -> String {
    ids.iter()
        .map(|id| format!("{column} = {id}"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

fn micros(value: &Value) -> Result<i64, ApiError> {
    value
        .get("microsSinceUnixEpoch")
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(value)
        .as_i64()
        .ok_or_else(unavailable)
}

// Native soft-deletion and private history capture share one transaction.
// A restore must never reactivate a previously issued audience grant. The
// private history reader exposes no audit data and ignores caller-authored logs.
async fn last_deletions(
    scope: &Scope,
    ids: &BTreeSet<u64>,
) -> Result<BTreeMap<u64, i64>, ApiError> {
    let events = scope.history.query_sql(&format!(
        "SELECT record_id, occurred_at FROM business_change WHERE organization_id = {} AND company_id = {} AND resource = 'document' AND operation = 'delete_document' AND ({})",
        scope.org(), scope.company, predicate("record_id", ids)
    )).await.map_err(ApiError::internal)?;
    let mut latest = BTreeMap::<u64, i64>::new();
    for event in events {
        let doc = event["recordId"]
            .as_u64()
            .filter(|id| ids.contains(id))
            .ok_or_else(unavailable)?;
        let at = micros(&event["occurredAt"])?;
        latest
            .entry(doc)
            .and_modify(|previous| *previous = (*previous).max(at))
            .or_insert(at);
    }
    Ok(latest)
}

fn created_after_discard(
    version: &Revision,
    deletions: &BTreeMap<u64, i64>,
) -> Result<bool, ApiError> {
    match deletions.get(&version.document_id) {
        Some(deleted) => Ok(micros(&version.created_at)? > *deleted),
        None => Ok(true),
    }
}

impl Sources {
    /// Bounded batch over exact grant IDs. Only the authenticated owner's
    /// detail page can request a private head that has no grant yet.
    async fn load(scope: &Scope, grants: &[Grant], own: Option<u64>) -> Result<Self, ApiError> {
        Self::load_revisions(
            scope,
            grants.iter().map(|g| g.doc).chain(own).collect(),
            grants.iter().map(|g| g.version).collect(),
            own,
        )
        .await
    }

    async fn load_revisions(
        scope: &Scope,
        ids: BTreeSet<u64>,
        mut versions: BTreeSet<u64>,
        own: Option<u64>,
    ) -> Result<Self, ApiError> {
        let mut sources = Self {
            parents: BTreeMap::new(),
            versions: BTreeMap::new(),
        };
        if ids.is_empty() {
            return Ok(sources);
        }
        let client = scope.ctx.client();
        let org = scope.org();
        let folders = publication_folders(client, org, scope.company).await?;
        let rows = client.query_sql(&format!(
            "SELECT id, organization_id, company_id, folder_id, owner_id, is_deleted, is_locked, current_version_id, res_model, res_id, partner_id, classification_id, fiscal_kind FROM document WHERE organization_id = {org} AND is_deleted = false AND ({})", predicate("id", &ids)
        )).await.map_err(ApiError::internal)?;
        for row in rows {
            if let Some(parent) = eligible_parent(&row, org, scope.company, &folders) {
                if let Some(id) = row["id"].as_u64().filter(|id| ids.contains(id)) {
                    sources.parents.insert(id, parent);
                }
            }
        }
        if let Some(parent) = own
            .and_then(|id| sources.parents.get(&id))
            .filter(|p| p.author == scope.actor())
        {
            versions.insert(parent.current);
        }
        if versions.is_empty() {
            return Ok(sources);
        }
        let rows = client.query_sql(&format!(
            "SELECT id, organization_id, document_id, created_by, version_number, file_name, url, checksum, is_current, created_at FROM document_version WHERE organization_id = {org} AND ({})", predicate("id", &versions)
        )).await.map_err(ApiError::internal)?;
        let deletions = last_deletions(scope, &ids).await?;
        for row in rows {
            let Ok(version) = serde_json::from_value::<Revision>(row) else {
                continue;
            };
            if created_after_discard(&version, &deletions)?
                && version.organization_id == org
                && versions.contains(&version.id)
                && sources
                    .parents
                    .get(&version.document_id)
                    .is_some_and(|p| creator_matches(Some(&version.created_by), &p.author))
                && validate_pinned_checksum(&version.checksum).is_ok()
            {
                sources.versions.insert(version.id, version);
            }
        }
        Ok(sources)
    }

    fn draft(&self, doc: u64, actor: &str) -> Option<&Revision> {
        let parent = self.parents.get(&doc)?;
        let version = self.versions.get(&parent.current)?;
        (parent.author == actor
            && !parent.locked
            && version.is_current
            && version.document_id == doc)
            .then_some(version)
    }

    fn pinned(&self, grant: &Grant) -> Option<&Revision> {
        let version = self.versions.get(&grant.version)?;
        (version.document_id == grant.doc
            && version.checksum == grant.checksum
            && creator_matches(Some(&version.created_by), &grant.author))
        .then_some(version)
    }
}

fn revision_json(version: &Revision) -> Value {
    json!({
        "documentId": version.document_id.to_string(), "versionId": version.id.to_string(),
        "checksum": version.checksum, "fileName": version.file_name, "versionNumber": version.version_number,
    })
}

async fn list(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(q): Query<List>,
) -> Result<Response, ApiError> {
    let scope = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    let mut rows = grants(&scope, q.document_id, None, q.offset, q.status.as_deref()).await?;
    let has_more = rows.len() > PAGE;
    rows.truncate(PAGE);
    let sources = Sources::load(&scope, &rows, q.document_id).await?;
    let draft = q
        .document_id
        .filter(|_| scope.writer && q.offset == 0 && q.status.is_none())
        .and_then(|id| sources.draft(id, scope.actor()))
        .filter(|version| !rows.iter().any(|g| g.version == version.id))
        .map(revision_json);
    let items = rows
        .iter()
        .filter_map(|g| {
            let v = sources.pinned(g)?;
            let current = sources
                .draft(g.doc, &g.author)
                .is_some_and(|r| r.id == g.version);
            let allowed = g.accessible(scope.actor(), scope.admin);
            Some(json!({
                "revision":revision_json(v), "status":g.status(), "submittedAt":g.submitted_at,
                "author":g.author, "reviewer":g.reviewer, "decidedAt":g.decided_at,
                "reason":g.reason, "canReview":current && g.may_review(scope.actor(), scope.admin),
                "canDownload":allowed && (g.status() != "pending" || current),
                "canWithdraw":g.may_withdraw(scope.actor(), scope.admin),
                "canExportHistory": git_export::eligible(&scope, g, v),
                "assignedReviewer":g.assigned_reviewer,
                "reviewNote":g.review_note, "comments":g.comments,
                "canComment":current && g.may_comment(scope.actor(), scope.admin, scope.writer),
                "stale":g.status()=="pending" && !current,
            }))
        })
        .collect::<Vec<_>>();
    scope
        .ctx
        .require_current_placement(&state.organization_placements)?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({"draft":draft, "items":items, "hasMore":has_more})),
    )
        .into_response())
}

/// The grant applies to the submitted bytes only. A matching URL in a new
/// document is insufficient, including when a submitter supplies another
/// author's object key through a forged document registration.
async fn verified_bytes(
    state: &AppState,
    scope: &Scope,
    revision: &Revision,
) -> Result<Vec<u8>, ApiError> {
    let key = completed_blob_key(&revision.url)?;
    let (org, residency, object) = parse_object_key(&key)?;
    if org != scope.org() {
        return Err(unavailable());
    }
    let (bin, sidecar) = object_keys(org, &object, &residency);
    let store = &state.config.document_blob_store;
    let mut meta = read_meta(store, &sidecar).await?;
    if meta.organization_id != org
        || meta.company_id != Some(scope.company)
        || meta.purpose != BlobPurpose::Document
        || !meta.completed
        || meta.generated_pdf
        || meta.object_key != key
        || meta.file_name != revision.file_name
        || !creator_matches(meta.creator_identity(), &revision.created_by)
    {
        return Err(unavailable());
    }
    let bytes = storage::read(store, &bin, MAX_UPLOAD_BYTES)
        .await?
        .ok_or_else(unavailable)?;
    verify_pinned_download(&meta, &bytes, org, &revision.checksum)?;
    ensure_inspected_blob(store, &sidecar, &mut meta, &bytes).await?;
    Ok(bytes)
}

async fn transition_source(scope: &Scope, body: &Change) -> Result<Option<Revision>, ApiError> {
    let doc = positive_id(&body.document_id)?;
    let version = positive_id(&body.version_id)?;
    validate_pinned_checksum(&body.checksum)?;
    if body.action == Action::Submit {
        let reason = body.reason.as_deref().unwrap_or_default().trim();
        if reason.is_empty() || reason.chars().count() > 500 || reason.contains('\0') {
            return Err(ApiError::BadRequest(
                "Give a reason of 1–500 characters".into(),
            ));
        }
        if !scope.writer {
            return Err(unavailable());
        }
        let mut sources = Sources::load(scope, &[], Some(doc)).await?;
        sources
            .draft(doc, scope.actor())
            .filter(|v| v.id == version && v.checksum == body.checksum)
            .ok_or_else(stale)?;
        if let Some(reviewer) = &body.assigned_reviewer {
            reviewers::validate(scope, reviewer).await?;
        }
        return Ok(sources.versions.remove(&version));
    }
    let rows = grants(scope, Some(doc), Some(version), 0, None).await?;
    let grant = rows
        .first()
        .filter(|g| g.checksum == body.checksum)
        .ok_or_else(unavailable)?;
    if body.action == Action::Withdraw {
        return grant
            .may_withdraw(scope.actor(), scope.admin)
            .then_some(None)
            .ok_or_else(stale);
    }
    let allowed = if body.action == Action::Comment {
        grant.may_comment(scope.actor(), scope.admin, scope.writer)
    } else {
        grant.may_review(scope.actor(), scope.admin)
    };
    if !allowed
        || grant.comments.as_array().map(Vec::len) != usize::try_from(body.comment_count).ok()
    {
        return Err(stale());
    }
    let mut sources = Sources::load(scope, &rows, None).await?;
    sources.pinned(grant).ok_or_else(stale)?;
    sources
        .draft(doc, &grant.author)
        .filter(|v| v.id == version)
        .ok_or_else(stale)?;
    Ok(sources.versions.remove(&version))
}

async fn change(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<List>,
    Json(body): Json<Change>,
) -> Result<StatusCode, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let note = body
        .review_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if (body.assigned_reviewer.is_some() && body.action != Action::Submit)
        || (body.review_note.is_some() && matches!(body.action, Action::Submit | Action::Withdraw))
        || (body.action == Action::Comment && note.is_none())
        || note.is_some_and(|s| s.chars().count() > 500 || s.contains('\0'))
    {
        return Err(ApiError::BadRequest("Invalid review details".into()));
    }
    let original = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    let revision = transition_source(&original, &body).await?;
    if let Some(revision) = &revision {
        verified_bytes(&state, &original, revision).await?;
    }
    // Reading or inspecting bytes can outlive a permission change or a new check-in.
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope = original.refresh(&state, &session).await?;
    let fresh = transition_source(&scope, &body).await?;
    if revision.as_ref().map(|r| &r.url) != fresh.as_ref().map(|r| &r.url) {
        return Err(stale());
    }
    let client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::unavailable)?;
    scope
        .ctx
        .require_current_placement(&state.organization_placements)?;
    let org = scope.org().to_string();
    let company = scope.company.to_string();
    let actor = scope.actor();
    let reason = body.reason.as_deref().unwrap_or_default().trim();
    let mut args: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = vec![
        &org,
        &company,
        &body.document_id,
        &body.version_id,
        &body.checksum,
        &actor,
    ];
    let sql = match body.action {
        Action::Submit => {
            args.push(&reason);
            args.push(&body.assigned_reviewer);
            SUBMIT_SQL
        }
        Action::Comment => {
            args.push(&note);
            args.push(&scope.admin);
            args.push(&body.comment_count);
            COMMENT_SQL
        }
        Action::Publish | Action::Decline => {
            args.push(if body.action == Action::Publish {
                &"published"
            } else {
                &"declined"
            });
            args.push(&note);
            args.push(&body.comment_count);
            DECIDE_SQL
        }
        Action::Withdraw => {
            args.push(if scope.admin { &"admin" } else { &"owner" });
            WITHDRAW_SQL
        }
    };
    let written = client
        .execute(sql, &args)
        .await
        .map_err(ApiError::internal)?;
    if written != 1 {
        return Err(stale());
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn authorized_revision(scope: &Scope, selection: &Selection) -> Result<Revision, ApiError> {
    let rows = grants(
        scope,
        Some(selection.document_id),
        Some(selection.version_id),
        0,
        None,
    )
    .await?;
    let grant = rows
        .first()
        .filter(|g| g.accessible(scope.actor(), scope.admin))
        .ok_or_else(unavailable)?;
    let mut sources = Sources::load(scope, &rows, None).await?;
    sources.pinned(grant).ok_or_else(unavailable)?;
    if grant.status() == "pending" {
        sources
            .draft(grant.doc, &grant.author)
            .filter(|v| v.id == grant.version)
            .ok_or_else(stale)?;
    }
    sources
        .versions
        .remove(&grant.version)
        .ok_or_else(unavailable)
}

async fn download(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<Selection>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    let version = authorized_revision(&scope, &q).await?;
    let bytes = verified_bytes(&state, &scope, &version).await?;
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let current = scope.refresh(&state, &session).await?;
    let fresh = authorized_revision(&current, &q).await?;
    current
        .ctx
        .require_current_placement(&state.organization_placements)?;
    if fresh.url != version.url || fresh.checksum != version.checksum {
        return Err(stale());
    }
    Ok(file_response(bytes))
}

fn file_response(bytes: Vec<u8>) -> Response {
    (
        [
            (header::CACHE_CONTROL, "private, no-store"),
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'; base-uri 'none'",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response()
}

#[cfg(test)]
#[path = "document_publication_tests.rs"]
mod tests;
