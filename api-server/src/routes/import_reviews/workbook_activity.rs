//! Replayable workbook activity for Documents and consumers running as the current actor.
use super::{scope, ApiError, AppState, Arc, Json, OrgSession, Query, State};
use crate::cold_tier::pg_pool;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ActivityQuery {
    company_id: u64,
    after: Option<i64>,
}

const PAGE_SIZE: usize = 50;

const SELECT_EVENTS: &str = "
    SELECT e.position, e.workbook_id, b.name, e.kind, e.revision, e.proposal_id,
           CASE WHEN e.kind = 'review_prepared' THEN CASE WHEN p.source_json->>'preparation' = 'linked_drive'
               THEN (p.source_json->>'sourceActor' IS NULL OR p.source_json->>'sourceActor' = $3) ELSE p.submitting_actor = $3 END
               AND p.receipt_json IS NULL AND p.expected_revision = b.revision ELSE false END AS review_available,
           CASE WHEN p.source_json->>'preparation'='linked_drive' THEN coalesce(p.source_json->>'documentId','') END AS review_document,
           p.receipt_json->>'sourceSha256' AS approved_sha256, p.receipt_json->>'jobId' AS job_id,
           to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS occurred_at
    FROM lumiere_platform.sales_workbook_activity AS e
    JOIN lumiere_platform.sales_workbook AS b
        ON (b.organization_id, b.company_id, b.id) = (e.organization_id, e.company_id, e.workbook_id)
    LEFT JOIN lumiere_platform.sales_workbook_proposal AS p
        ON e.kind IN ('review_prepared','revision_applied')
        AND (p.organization_id, p.company_id, p.workbook_id, p.id)
          = (e.organization_id, e.company_id, e.workbook_id, e.proposal_id)
    WHERE e.organization_id = $1::text::numeric AND e.company_id = $2::text::numeric";

pub(super) async fn list(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<ActivityQuery>,
) -> Result<Json<Value>, ApiError> {
    let context = scope(&state, &session, query.company_id).await?;
    if query.after.is_some_and(|position| position < 0) {
        return Err(ApiError::BadRequest(
            "invalid workbook activity cursor".into(),
        ));
    }
    let org = context.organization_id().to_string();
    let company = query.company_id.to_string();
    let client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::internal)?;
    let actor = context.actor_identity();
    let limit = (PAGE_SIZE + 1) as i64;
    let rows = match query.after {
        Some(after) => {
            client
                .query(
                    &format!("{SELECT_EVENTS} AND e.position > $4 ORDER BY e.position LIMIT $5"),
                    &[&org, &company, &actor, &after, &limit],
                )
                .await
        }
        None => {
            client
                .query(
                    &format!("{SELECT_EVENTS} ORDER BY e.position DESC LIMIT $4"),
                    &[&org, &company, &actor, &limit],
                )
                .await
        }
    }
    .map_err(ApiError::internal)?;
    let has_more = rows.len() > PAGE_SIZE;
    let mut access = std::collections::BTreeMap::new();
    let mut events = Vec::new();
    for row in rows.iter().take(PAGE_SIZE) {
        let mut available = row
            .get::<_, Option<bool>>("review_available")
            .unwrap_or(false);
        if let (true, Some(document)) = (available, row.get::<_, Option<String>>("review_document"))
        {
            available = if let Some(value) = access.get(&document) {
                *value
            } else {
                let allowed = match document.parse::<u64>() {
                    Ok(id) if id > 0 => {
                        match crate::routes::documents::workbook_remote::require_document(
                            &state,
                            &session,
                            query.company_id,
                            id,
                        )
                        .await
                        {
                            Ok(_) => true,
                            Err(ApiError::Forbidden(_) | ApiError::NotFound(_)) => false,
                            Err(err) => return Err(err),
                        }
                    }
                    _ => false,
                };
                access.insert(document, allowed);
                allowed
            };
        }
        events.push(json!({
            "reviewAvailable": available,
            "position": row.get::<_, i64>("position").to_string(),
            "workbookId": row.get::<_, String>("workbook_id"),
            "name": row.get::<_, String>("name"),
            "kind": row.get::<_, String>("kind"),
            "revision": row.get::<_, Option<i32>>("revision"),
            "proposalId": row.get::<_, Option<String>>("proposal_id"),
            "occurredAt": row.get::<_, String>("occurred_at"),
            "approvedSha256": row.get::<_, Option<String>>("approved_sha256"),
            "jobId": row.get::<_, Option<String>>("job_id"),
        }));
    }
    Ok(Json(
        json!({"organizationId":org, "companyId":company, "events":events, "hasMore":has_more}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct DirectoryQuery {
    company_id: u64,
    #[serde(default)]
    search: String,
    #[serde(default)]
    after: String,
}

pub(super) async fn directory(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<DirectoryQuery>,
) -> Result<Json<Value>, ApiError> {
    let context = scope(&state, &session, query.company_id).await?;
    if query.search.len() > 512 || (!query.after.is_empty() && !is_book_id(&query.after)) {
        return Err(ApiError::BadRequest(
            "invalid workbook search or cursor".into(),
        ));
    }
    let org = context.organization_id().to_string();
    let company = query.company_id.to_string();
    let client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::internal)?;
    let rows = client.query("SELECT b.id, b.name, b.revision FROM lumiere_platform.sales_workbook b
        WHERE b.organization_id=$1::text::numeric AND b.company_id=$2::text::numeric AND b.revision>0
        AND strpos(lower(b.name), lower($3))>0 AND ($4='' OR (lower(b.name), b.id) >
          (SELECT lower(last.name), last.id FROM lumiere_platform.sales_workbook last
           WHERE last.organization_id=b.organization_id AND last.company_id=b.company_id AND last.id=$4))
        ORDER BY lower(b.name),b.id LIMIT 51", &[&org,&company,&query.search,&query.after])
        .await.map_err(ApiError::internal)?;
    let books: Vec<_> = rows
        .iter()
        .take(PAGE_SIZE)
        .map(|row| {
            json!({"id":row.get::<_,String>("id"),
        "name":row.get::<_,String>("name"),"revision":row.get::<_,i32>("revision")})
        })
        .collect();
    Ok(Json(
        json!({"organizationId":org,"companyId":company,"workbooks":books,"hasMore":rows.len()>PAGE_SIZE}),
    ))
}

fn is_book_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct VersionQuery {
    company_id: u64,
    before: Option<i32>,
}

pub(super) async fn versions(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    super::Path(book): super::Path<String>,
    Query(query): Query<VersionQuery>,
) -> Result<Json<Value>, ApiError> {
    let context = scope(&state, &session, query.company_id).await?;
    if !is_book_id(&book) || query.before.is_some_and(|n| n <= 0) {
        return Err(ApiError::BadRequest(
            "invalid workbook or version cursor".into(),
        ));
    }
    let org = context.organization_id().to_string();
    let company = query.company_id.to_string();
    let client = pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::internal)?;
    let rows = client
        .query(
            "SELECT expected_revision+1 AS revision, receipt_json->>'jobId' AS job_id,
        source_json->>'sourceSha256' AS sha256, source_json->>'fileName' AS filename
        FROM lumiere_platform.sales_workbook_proposal
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3
          AND receipt_json IS NOT NULL AND ($4::integer IS NULL OR expected_revision+1<$4)
        ORDER BY expected_revision DESC LIMIT 51",
            &[&org, &company, &book, &query.before],
        )
        .await
        .map_err(ApiError::internal)?;
    let versions: Vec<_> = rows.iter().take(PAGE_SIZE).map(|row| json!({"revision":row.get::<_,i32>("revision"),
        "jobId":row.get::<_,Option<String>>("job_id"),"sha256":row.get::<_,Option<String>>("sha256"),
        "fileName":row.get::<_,Option<String>>("filename")})).collect();
    Ok(Json(
        json!({"organizationId":org,"companyId":company,"workbookId":book,"versions":versions,"hasMore":rows.len()>PAGE_SIZE}),
    ))
}
