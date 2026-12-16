//! Reviewed, non-posting source links for exact accounting records.

use deadpool_postgres::GenericClient;
use futures_util::{stream, StreamExt, TryStreamExt};
use stdb_auth::resource_read_denied;
use tokio_postgres::Row;

use crate::{
    cold_tier::pg_pool,
    document_blobs::{authorized_spreadsheet_version_company, read_authorized_spreadsheet},
    routes::import_reviews::full_administrator,
    session::ApiSession,
};

use super::*;

// Each link can cover several source rows. This bound keeps a record read's
// document authorization work predictable, including when all links are hidden.
const MAX_LINKS_PER_RECORD: i64 = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RecordKind {
    Move,
    MoveLine,
}

impl RecordKind {
    fn parse(value: &str) -> Result<Self, ApiError> {
        match value {
            "account_move" => Ok(Self::Move),
            "account_move_line" => Ok(Self::MoveLine),
            _ => Err(ApiError::NotFound(
                "Source links are not available for this resource".into(),
            )),
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Move => "account_move",
            Self::MoveLine => "account_move_line",
        }
    }

    fn resource(self) -> &'static str {
        match self {
            Self::Move => "account-moves",
            Self::MoveLine => "account-move-lines",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ScopeQuery {
    company_id: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct AttachSource {
    company_id: String,
    document_id: String,
    version_id: String,
    checksum: String,
    sheet: String,
    first_row: i32,
    last_row: i32,
    reason: String,
}

impl AttachSource {
    fn validate(&self) -> Result<(u64, u64, u64), ApiError> {
        let id = |value: &str| {
            decimal_id(value).filter(|id| *id > 0).ok_or_else(|| {
                ApiError::BadRequest("Invalid company, document, or version ID".into())
            })
        };
        if self.checksum.len() != 64
            || !self
                .checksum
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || self.sheet.trim().is_empty()
            || self.sheet.len() > 255
            || self.sheet.chars().any(char::is_control)
            || self.first_row <= 0
            || self.last_row < self.first_row
            || self.reason.trim().is_empty()
            || self.reason.trim().len() > 512
            || self.reason.chars().any(char::is_control)
        {
            return Err(ApiError::BadRequest(
                "Select a valid pinned spreadsheet range and enter a review reason".into(),
            ));
        }
        Ok((
            id(&self.company_id)?,
            id(&self.document_id)?,
            id(&self.version_id)?,
        ))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SourceLinks {
    schema_version: u32,
    resource: &'static str,
    record_id: String,
    company_id: String,
    can_attach: bool,
    data: Vec<VisibleLink>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisibleLink {
    id: String,
    document_id: String,
    document_company_id: Option<String>,
    version_id: String,
    sheet: String,
    first_row: i32,
    last_row: i32,
}

struct Link {
    id: i64,
    document_id: String,
    version_id: String,
    checksum: String,
    sheet: String,
    first_row: i32,
    last_row: i32,
}

impl Link {
    fn from_row(row: Row) -> Result<Self, ApiError> {
        let id = row.try_get("id").map_err(ApiError::internal)?;
        let document_id = row.try_get("document_id").map_err(ApiError::internal)?;
        let version_id = row.try_get("version_id").map_err(ApiError::internal)?;
        let checksum = row.try_get("checksum").map_err(ApiError::internal)?;
        let sheet = row.try_get("sheet").map_err(ApiError::internal)?;
        let first_row = row.try_get("first_row").map_err(ApiError::internal)?;
        let last_row = row.try_get("last_row").map_err(ApiError::internal)?;
        Ok(Self {
            id,
            document_id,
            version_id,
            checksum,
            sheet,
            first_row,
            last_row,
        })
    }

    async fn visible(
        self,
        state: &AppState,
        session: &ApiSession,
        company_id: u64,
    ) -> Result<Option<VisibleLink>, ApiError> {
        let document_id = self.document_id.parse().map_err(ApiError::internal)?;
        let version_id = self.version_id.parse().map_err(ApiError::internal)?;
        match authorized_spreadsheet_version_company(
            state,
            session,
            company_id,
            document_id,
            version_id,
            &self.checksum,
        )
        .await
        {
            Ok(document_company_id) => Ok(Some(VisibleLink {
                id: self.id.to_string(),
                document_id: self.document_id,
                document_company_id: document_company_id.map(|id| id.to_string()),
                version_id: self.version_id,
                sheet: self.sheet,
                first_row: self.first_row,
                last_row: self.last_row,
            })),
            Err(ApiError::NotFound(_) | ApiError::Forbidden(_) | ApiError::Conflict(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

struct Target {
    organization_id: String,
    company_id: String,
    kind: RecordKind,
    record_id: String,
}

impl Target {
    fn new(organization_id: u64, company_id: u64, kind: RecordKind, record_id: u64) -> Self {
        Self {
            organization_id: organization_id.to_string(),
            company_id: company_id.to_string(),
            kind,
            record_id: record_id.to_string(),
        }
    }

    fn response(self, can_attach: bool, data: Vec<VisibleLink>) -> Json<SourceLinks> {
        Json(SourceLinks {
            schema_version: 1,
            resource: self.kind.table(),
            record_id: self.record_id,
            company_id: self.company_id,
            can_attach,
            data,
        })
    }

    async fn read(&self, db: &impl GenericClient) -> Result<Vec<Link>, ApiError> {
        db.query(
            "SELECT id, document_id::text, version_id::text, checksum, sheet, first_row, last_row
             FROM lumiere_platform.record_source_link
             WHERE organization_id = $1::text::numeric AND company_id = $2::text::numeric
               AND record_kind = $3 AND record_id = $4::text::numeric
             ORDER BY id LIMIT $5",
            &[
                &self.organization_id,
                &self.company_id,
                &self.kind.table(),
                &self.record_id,
                &MAX_LINKS_PER_RECORD,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .into_iter()
        .map(Link::from_row)
        .collect()
    }

    async fn insert(
        &self,
        tx: &deadpool_postgres::Transaction<'_>,
        input: &AttachSource,
        actor: &str,
    ) -> Result<Link, ApiError> {
        let scope = format!(
            "record-source-link:{}:{}:{}:{}",
            self.organization_id,
            self.company_id,
            self.kind.table(),
            self.record_id
        );
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[&scope],
        )
        .await
        .map_err(ApiError::internal)?;
        let current = self.read(tx).await?;
        let at_capacity = current.len() >= MAX_LINKS_PER_RECORD as usize;
        if let Some(existing) = current.into_iter().find(|link| {
            link.document_id == input.document_id
                && link.version_id == input.version_id
                && link.sheet == input.sheet
                && link.first_row == input.first_row
                && link.last_row == input.last_row
        }) {
            if existing.checksum == input.checksum {
                return Ok(existing);
            }
            return Err(ApiError::Conflict(
                "Reviewed source version has changed".into(),
            ));
        }
        if at_capacity {
            return Err(ApiError::Conflict(
                "This record has reached its source link limit".into(),
            ));
        }
        let row = tx.query_one(
            "INSERT INTO lumiere_platform.record_source_link
                (organization_id, company_id, record_kind, record_id, document_id, version_id,
                 checksum, sheet, first_row, last_row, reviewed_by, reason)
             VALUES ($1::text::numeric, $2::text::numeric, $3, $4::text::numeric, $5::text::numeric,
                     $6::text::numeric, $7, $8, $9, $10, $11, $12)
             RETURNING id, document_id::text, version_id::text, checksum, sheet, first_row, last_row",
            &[&self.organization_id, &self.company_id, &self.kind.table(), &self.record_id,
              &input.document_id, &input.version_id, &input.checksum, &input.sheet, &input.first_row,
              &input.last_row, &actor, &input.reason.trim()],
        ).await.map_err(ApiError::internal)?;
        Link::from_row(row)
    }
}

async fn require_record(
    context: &TrustedOperationContext,
    kind: RecordKind,
    company_id: u64,
    record_id: u64,
) -> Result<(), ApiError> {
    if company_id == 0 || record_id == 0 {
        return Err(ApiError::BadRequest(
            "Positive record and company IDs are required".into(),
        ));
    }
    resolve_membership_company_id(
        context.client(),
        context.organization_id(),
        context.actor_identity(),
        Some(company_id),
        "Record source company scope denied",
    )
    .await?;
    if execute_authorized_resource_record(
        context.client(),
        kind.resource(),
        context.organization_id(),
        company_id,
        record_id,
        Some(context.field_access()),
    )
    .await?
    .is_none()
    {
        return Err(ApiError::NotFound("Accounting record not found".into()));
    }
    Ok(())
}

fn can_read_documents(access: &FieldAccessContext) -> bool {
    ["documents", "document-versions"]
        .into_iter()
        .all(|resource| {
            has_resource_read_permission(Some(access), resource)
                && !resource_read_denied(access, resource)
        })
}

async fn refresh_access(
    state: &AppState,
    context: &TrustedOperationContext,
) -> Result<FieldAccessContext, ApiError> {
    load_field_access_context(
        &state.stdb,
        context.actor_identity(),
        context.organization_id(),
    )
    .await
    .map_err(ApiError::Internal)?
    .ok_or_else(|| ApiError::Forbidden("Record source access changed".into()))
}

async fn recheck_authority(
    state: &AppState,
    session: &ApiSession,
    context: &TrustedOperationContext,
    kind: RecordKind,
    company_id: u64,
    record_id: u64,
) -> Result<(), ApiError> {
    let access = refresh_access(state, context).await?;
    // The exact version reads used this policy snapshot. A changed role or
    // field rule requires a new request before any document identity is returned.
    if serde_json::to_value(&access).map_err(ApiError::internal)?
        != serde_json::to_value(context.field_access()).map_err(ApiError::internal)?
    {
        return Err(ApiError::Forbidden("Record source access changed".into()));
    }
    let session = ApiSession {
        stdb_token: session.stdb_token.clone(),
        identity_hex: session.identity_hex.clone(),
        organization_id: session.organization_id,
        field_access: Some(access),
    };
    let current = TrustedOperationContext::for_resource_read(state, &session)?;
    require_record(&current, kind, company_id, record_id).await?;
    context.require_current_placement(&state.organization_placements)?;
    current.require_current_placement(&state.organization_placements)?;
    Ok(())
}

pub(super) async fn list(
    State(state): State<Arc<AppState>>,
    Path((resource, record_id)): Path<(String, u64)>,
    Query(query): Query<ScopeQuery>,
    OrgSession { session, .. }: OrgSession,
) -> Result<Json<SourceLinks>, ApiError> {
    let kind = RecordKind::parse(&resource)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    require_record(&context, kind, query.company_id, record_id).await?;
    let target = Target::new(context.organization_id(), query.company_id, kind, record_id);
    if !can_read_documents(context.field_access()) {
        return Ok(target.response(false, Vec::new()));
    }

    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    let links = target.read(&db).await?;
    drop(db);
    let current_access = refresh_access(&state, &context).await?;
    let session = ApiSession {
        field_access: Some(current_access),
        ..session
    };
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    require_record(&context, kind, query.company_id, record_id).await?;
    if !can_read_documents(context.field_access()) {
        return Ok(target.response(false, Vec::new()));
    }
    let can_attach = full_administrator(context.field_access());
    let data: Vec<Option<VisibleLink>> = stream::iter(links)
        .map(|link| link.visible(&state, &session, query.company_id))
        .buffered(4)
        .try_collect()
        .await?;
    recheck_authority(
        &state,
        &session,
        &context,
        kind,
        query.company_id,
        record_id,
    )
    .await?;
    Ok(target.response(can_attach, data.into_iter().flatten().collect()))
}

pub(super) async fn attach(
    State(state): State<Arc<AppState>>,
    Path((resource, record_id)): Path<(String, u64)>,
    OrgSession { session, .. }: OrgSession,
    Json(input): Json<AttachSource>,
) -> Result<Json<SourceLinks>, ApiError> {
    let kind = RecordKind::parse(&resource)?;
    let (company_id, document_id, version_id) = input.validate()?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    if !full_administrator(context.field_access()) {
        return Err(ApiError::Forbidden(
            "Full organization administration access is required to approve a source link".into(),
        ));
    }
    require_record(&context, kind, company_id, record_id).await?;
    let (source, workbook) = read_authorized_spreadsheet(
        &state,
        &session,
        Some(company_id),
        document_id,
        Some(version_id),
        Some(&input.checksum),
    )
    .await?;
    if source.version_id != input.version_id
        || workbook.sheet_named(&input.sheet)?.row_count() < input.last_row as usize
    {
        return Err(ApiError::BadRequest(
            "Source range exceeds the selected spreadsheet version".into(),
        ));
    }

    let current_access = refresh_access(&state, &context).await?;
    if !full_administrator(&current_access) {
        return Err(ApiError::Forbidden(
            "Source review permission changed".into(),
        ));
    }
    let session = ApiSession {
        field_access: Some(current_access),
        ..session
    };
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    require_record(&context, kind, company_id, record_id).await?;
    let target = Target::new(context.organization_id(), company_id, kind, record_id);
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    let link = target.insert(&tx, &input, context.actor_identity()).await?;
    let visible = link
        .visible(&state, &session, company_id)
        .await?
        .ok_or_else(|| {
            ApiError::NotFound("The reviewed document version is no longer visible".into())
        })?;
    recheck_authority(&state, &session, &context, kind, company_id, record_id).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(target.response(true, vec![visible]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection() -> AttachSource {
        AttachSource {
            company_id: "7".into(),
            document_id: "9007199254740993".into(),
            version_id: "18446744073709551615".into(),
            checksum: "ae".repeat(32),
            sheet: "CSV".into(),
            first_row: 1168,
            last_row: 1169,
            reason: "Compared the archived worksheet and the journal lines".into(),
        }
    }

    #[test]
    fn source_link_requires_the_pinned_version_and_a_bounded_valid_locator() {
        let mut input = selection();
        assert_eq!(
            input.validate().unwrap(),
            (7, 9_007_199_254_740_993, u64::MAX)
        );
        input.last_row = 1167;
        assert!(input.validate().is_err());
        input.last_row = 1169;
        input.version_id = "02".into();
        assert!(input.validate().is_err());
        input.version_id = "2".into();
        input.checksum = "AE".repeat(32);
        assert!(input.validate().is_err());
    }

    #[test]
    fn ledger_permission_alone_does_not_expose_document_links() {
        let mut access = FieldAccessContext {
            role_permissions: vec!["account_move:read".into(), "document:read".into()],
            ..FieldAccessContext::default()
        };
        assert!(!can_read_documents(&access));
        access.role_permissions.push("document_version:read".into());
        assert!(can_read_documents(&access));
        assert!(RecordKind::parse("stock_move").is_err());
    }

    #[tokio::test]
    async fn postgres_associations_replay_stably_and_keep_the_first_review() -> anyhow::Result<()> {
        if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
            return Ok(());
        }
        let database = format!(
            "source_links_{}_{}",
            std::process::id(),
            Utc::now().timestamp_micros()
        );
        let mut config = pg_pool::PgConfig::from_env()?;
        config.database = "postgres".into();
        let admin = pg_pool::build_pool(&config)?;
        admin
            .get()
            .await?
            .batch_execute(&format!("CREATE DATABASE {database}"))
            .await?;
        config.database.clone_from(&database);
        let pool = pg_pool::build_pool(&config)?;
        let result = exercise_storage(&pool).await;
        drop(pool);
        let cleanup = admin
            .get()
            .await?
            .batch_execute(&format!("DROP DATABASE {database} WITH (FORCE)"))
            .await;
        result?;
        cleanup?;
        Ok(())
    }

    async fn exercise_storage(pool: &deadpool_postgres::Pool) -> anyhow::Result<()> {
        use anyhow::ensure;

        let mut db = pool.get().await?;
        db.batch_execute("CREATE SCHEMA lumiere_platform").await?;
        db.batch_execute(include_str!(
            "../../cold_tier/record_source_links_expand.sql"
        ))
        .await?;
        let target = Target::new(42, 7, RecordKind::Move, 11);
        let mut input = selection();
        let tx = db.transaction().await?;
        let first = target.insert(&tx, &input, "original-reviewer").await?;
        tx.commit().await?;
        input.reason = "Same selected evidence on retry".into();
        let retry = db.transaction().await?;
        ensure!(target.insert(&retry, &input, "retrying-reviewer").await?.id == first.id);
        retry.commit().await?;
        let result = db
            .query_one(
                "SELECT reason,reviewed_by FROM lumiere_platform.record_source_link WHERE id=$1",
                &[&first.id],
            )
            .await?;
        ensure!(result.get::<_, String>("reason") == selection().reason);
        ensure!(result.get::<_, String>("reviewed_by") == "original-reviewer");
        ensure!(target.read(&db).await?.len() == 1);
        ensure!(Target::new(42, 8, RecordKind::Move, 11)
            .read(&db)
            .await?
            .is_empty());
        ensure!(Target::new(42, 7, RecordKind::MoveLine, 11)
            .read(&db)
            .await?
            .is_empty());
        ensure!(db
            .execute(
                "UPDATE lumiere_platform.record_source_link SET reason='changed' WHERE id=$1",
                &[&first.id],
            )
            .await
            .is_err());
        Ok(())
    }
}
