//! Explicitly reviewed updates of the existing Drive file backing a connected sales workbook.
mod access;
mod attempt;
pub(crate) mod automation;
mod drive;
mod ownership;
#[cfg(test)]
mod tests;
mod watch;

use crate::{
    cold_tier::pg_pool,
    document_blob_store as blobs,
    error::ApiError,
    file_extraction::MAX_WORKBOOK_BYTES,
    routes::{
        import_reviews::connected_workbooks::authorized_workbook,
        spreadsheet_writeback::{prepare, WritebackEdit, WritebackInput, WritebackSource},
    },
    state::AppState,
    web_session::OrgSession,
};
pub(crate) use access::require_document;
use access::Target;
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use deadpool_postgres::GenericClient;
pub(crate) use drive::Snapshot;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
const KEY: &str =
    "organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3";
fn changed() -> ApiError {
    ApiError::Conflict("The workbook revision changed. Review the current revision.".into())
}
fn unlinked() -> ApiError {
    ApiError::NotFound("Connect the original Drive workbook first.".into())
}
fn positive_id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == value)
        .ok_or_else(|| ApiError::BadRequest("Invalid document ID.".into()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    company_id: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bind {
    document_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preview {
    value_header: String,
    field: Field,
}
#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    OrderId,
    ImportStatus,
}
impl Field {
    fn name(self) -> &'static str {
        match self {
            Self::OrderId => "orderId",
            Self::ImportStatus => "importStatus",
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirm {
    review_id: String,
    expected_output_sha256: String,
}

struct Book {
    org: String,
    company: String,
    id: String,
    revision: i32,
    value: Value,
}
impl Book {
    async fn read(
        state: &AppState,
        session: &OrgSession,
        company: u64,
        id: String,
    ) -> Result<Self, ApiError> {
        let value = authorized_workbook(state, &session.session, company, &id).await?;
        let revision = value["revision"]
            .as_i64()
            .and_then(|v| i32::try_from(v).ok())
            .ok_or_else(changed)?;
        Ok(Self {
            org: session.organization_id.to_string(),
            company: company.to_string(),
            id,
            revision,
            value,
        })
    }
    async fn binding(&self, db: &impl GenericClient) -> Result<Option<Target>, ApiError> {
        let row = db
            .query_opt(
                &format!(
                    "SELECT document_id::text,connection_id::text,external_id
             FROM lumiere_platform.sales_workbook_remote
             WHERE {KEY}"
                ),
                &[&self.org, &self.company, &self.id],
            )
            .await
            .map_err(ApiError::internal)?;
        row.map(|r| {
            Ok(Target {
                document: positive_id(r.get("document_id"))?,
                connection: positive_id(r.get("connection_id"))?,
                file: r.get("external_id"),
            })
        })
        .transpose()
    }
    async fn lock_revision(&self, db: &impl GenericClient) -> Result<(), ApiError> {
        let sql = "SELECT revision FROM lumiere_platform.sales_workbook
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
              AND id=$3 FOR UPDATE";
        let row = db
            .query_opt(sql, &[&self.org, &self.company, &self.id])
            .await
            .map_err(ApiError::internal)?;
        if row.is_some_and(|row| row.get::<_, i32>("revision") == self.revision) {
            Ok(())
        } else {
            Err(changed())
        }
    }
    async fn event(&self, db: &impl GenericClient, kind: &str) -> Result<(), ApiError> {
        db.query_one("SELECT lumiere_platform.append_sales_workbook_event($1::text::numeric,$2::text::numeric,$3,$4,$5,NULL)",
            &[&self.org,&self.company,&self.id,&kind,&self.revision],
        ).await.map_err(ApiError::internal)?;
        Ok(())
    }
    fn object(&self, digest: &str) -> Result<String, ApiError> {
        if digest.len() != 64
            || !digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(changed());
        }
        Ok(format!(
            "org-{}/workbook-writeback/{}.bin",
            self.org,
            &digest[..32]
        ))
    }
}

async fn db() -> Result<deadpool_postgres::Client, ApiError> {
    pg_pool::required_pool()
        .map_err(ApiError::unavailable)?
        .get()
        .await
        .map_err(ApiError::internal)
}

async fn status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    s: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let book = Book::read(&state, &s, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?;
    if let Some(target) = &target {
        access::require_document(&state, &s.session, q.company_id, target.document).await?;
    }
    Ok(Json(
        json!({"documentId":target.map(|t|t.document.to_string())}),
    ))
}

async fn bind(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    s: OrgSession,
    Json(body): Json<Bind>,
) -> Result<Json<Value>, ApiError> {
    let book = Book::read(&state, &s, q.company_id, id).await?;
    let document = positive_id(&body.document_id)?;
    let (target, drive) =
        access::open(&state, &s.session, q.company_id, document, None, false).await?;
    let source = drive.snapshot(false).await?;
    let mut db = db().await?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    if let Some(existing) = book.binding(&tx).await? {
        if existing != target {
            return Err(ApiError::Conflict(
                "A different original is already linked to this workbook.".into(),
            ));
        }
    } else {
        if book.value["sourceSha256"].as_str() != Some(&source.sha256) {
            return Err(ApiError::Conflict(
                "The Drive file must match the approved source bytes before it can be linked."
                    .into(),
            ));
        }
        tx.execute("INSERT INTO lumiere_platform.sales_workbook_remote
             (organization_id,company_id,workbook_id,document_id,connection_id,external_id,bound_by,original_sha256,last_etag)
             VALUES ($1::text::numeric,$2::text::numeric,$3,$4::text::numeric,$5::text::numeric,$6,$7,$8,$9)",
            &[
                &book.org, &book.company, &book.id, &body.document_id, &target.connection.to_string(),
                &target.file, &s.session.identity_hex, &source.sha256, &source.etag,
            ],
        ).await.map_err(ApiError::internal)?;
        book.event(&tx, "remote_linked").await?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(json!({"documentId":body.document_id})))
}

async fn pull(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    s: OrgSession,
) -> Result<Json<Value>, ApiError> {
    let (_, _, source) = pull_bound_snapshot(&state, &s, q.company_id, &id, None).await?;
    Ok(Json(
        json!({"name":source.name,"etag":source.etag,"sha256":source.sha256,"contentBase64":STANDARD.encode(source.bytes)}),
    ))
}

/// Download only the document already linked to this authorized Sales workbook.
pub(crate) async fn pull_bound_snapshot(
    state: &AppState,
    s: &OrgSession,
    company: u64,
    workbook_id: &str,
    grant_lease: Option<&str>,
) -> Result<(i32, u64, Snapshot), ApiError> {
    let book = Book::read(state, s, company, workbook_id.to_owned()).await?;
    let target = {
        let client = db().await?;
        if let Some(lease) = grant_lease {
            automation::require_lease(
                &client,
                &book.org,
                &book.company,
                workbook_id,
                &s.session.identity_hex,
                lease,
            )
            .await?;
        }
        book.binding(&client).await?.ok_or_else(unlinked)?
    };
    let (_, drive) = access::open(
        state,
        &s.session,
        company,
        target.document,
        Some(&target),
        false,
    )
    .await?;
    let source = drive.snapshot(false).await?;
    let mut db = db().await?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    if let Some(lease) = grant_lease {
        automation::require_lease(
            &tx,
            &book.org,
            &book.company,
            workbook_id,
            &s.session.identity_hex,
            lease,
        )
        .await?;
    }
    let changed = tx
        .execute(
            &format!(
                "UPDATE lumiere_platform.sales_workbook_remote SET last_etag=$4
         WHERE {KEY} AND last_etag<>$4"
            ),
            &[&book.org, &book.company, &book.id, &source.etag],
        )
        .await
        .map_err(ApiError::internal)?;
    if changed > 0 {
        book.event(&tx, "remote_pulled").await?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok((book.revision, target.document, source))
}

fn updates(book: &Value, field: Field) -> Result<Vec<WritebackEdit>, ApiError> {
    let rows = book["rows"].as_array().ok_or_else(changed)?;
    let column = match field {
        Field::OrderId => "orderId",
        Field::ImportStatus => "status",
    };
    rows.iter()
        .filter(|row| row["status"] != "missing")
        .map(|row| {
            Ok(WritebackEdit {
                key: row["rowKey"].as_str().ok_or_else(changed)?.into(),
                expected_previous: None,
                value: row[column].as_str().ok_or_else(changed)?.into(),
            })
        })
        .collect()
}

async fn preview(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    s: OrgSession,
    Json(body): Json<Preview>,
) -> Result<Json<Value>, ApiError> {
    let book = Book::read(&state, &s, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    let (_, drive) = access::open(
        &state,
        &s.session,
        q.company_id,
        target.document,
        Some(&target),
        true,
    )
    .await?;
    let source = drive.snapshot(true).await?;
    if book.value["sourceSha256"].as_str() != Some(&source.sha256) {
        return Err(ApiError::Conflict(
            "Pull and approve the current Drive revision before preparing a write.".into(),
        ));
    }
    let column = ownership::Column::from_book(&book.value, body.value_header, body.field)?;
    let sheet = column.sheet.clone();
    let match_header = column.match_header.clone();
    let value_header = column.value_header.clone();
    let mut edits = updates(&book.value, body.field)?;
    let mut plan = column.prepare(&book, &db().await?, &mut edits).await?;
    let result = prepare(&WritebackInput {
        source: WritebackSource {
            name: source.name,
            sha256: source.sha256,
            content_base64: STANDARD.encode(source.bytes),
        },
        sheet_name: Some(sheet),
        delimiter: None,
        match_header,
        value_header,
        updates: edits,
    })
    .await?;
    plan.record_changes(&result.changes);
    let review = format!("{:032x}", rand::random::<u128>());
    blobs::put_immutable(
        &state.config.document_blob_store,
        &book.object(&result.updated_sha256)?,
        &result.bytes()?,
        drive::XLSX,
    )
    .await?;
    let mut db = db().await?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    tx.execute("INSERT INTO lumiere_platform.sales_workbook_remote_review
         (organization_id,company_id,workbook_id,id,actor,revision,etag,source_sha256,output_sha256,output_plan)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9,$10)",
        &[
            &book.org, &book.company, &book.id, &review, &s.session.identity_hex,
            &book.revision, &source.etag, &result.source_sha256, &result.updated_sha256,
            &serde_json::to_value(&plan).map_err(ApiError::internal)?,
        ],
    ).await.map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(
        json!({"reviewId":review,"sourceSha256":result.source_sha256,"outputSha256":result.updated_sha256,"changes":result.changes,"etag":source.etag}),
    ))
}

async fn publish(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    s: OrgSession,
    Json(body): Json<Confirm>,
) -> Result<Json<Value>, ApiError> {
    let book = Book::read(&state, &s, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    let mut db = db().await?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    let row = tx
        .query_opt(
            &format!(
                "SELECT etag,source_sha256,output_sha256,revision,published_etag, output_plan
         FROM lumiere_platform.sales_workbook_remote_review
         WHERE {KEY} AND id=$4 AND actor=$5 FOR UPDATE"
            ),
            &[
                &book.org,
                &book.company,
                &book.id,
                &body.review_id,
                &s.session.identity_hex,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::NotFound("Drive review unavailable.".into()))?;
    let output: &str = row.get("output_sha256");
    if body.expected_output_sha256 != output {
        return Err(changed());
    }
    let (_, drive) = access::open(
        &state,
        &s.session,
        q.company_id,
        target.document,
        Some(&target),
        true,
    )
    .await?;
    if let Some(etag) = row.get::<_, Option<&str>>("published_etag") {
        return Ok(Json(
            json!({"publishedSha256":output,"etag":etag,"replayed":true}),
        ));
    }
    if row.get::<_, i32>("revision") != book.revision {
        return Err(changed());
    }
    let plan: ownership::Plan =
        serde_json::from_value(row.get("output_plan")).map_err(ApiError::internal)?;
    plan.recheck(&book, &tx).await?;
    let bytes = blobs::read(
        &state.config.document_blob_store,
        &book.object(output)?,
        MAX_WORKBOOK_BYTES as u64,
    )
    .await?
    .ok_or_else(changed)?;
    let intent = attempt::Attempt::for_review(
        &state.config.document_blob_store,
        &book,
        &body.review_id,
        &s.session.identity_hex,
        row.get("etag"),
        row.get("source_sha256"),
        output,
    )?;
    let observed = drive
        .publish(
            row.get("etag"),
            row.get("source_sha256"),
            &bytes,
            output,
            &intent,
        )
        .await?;
    plan.record_publication(&book, &tx).await?;
    tx.execute(
        &format!(
            "UPDATE lumiere_platform.sales_workbook_remote_review SET published_etag=$5
         WHERE {KEY} AND id=$4"
        ),
        &[
            &book.org,
            &book.company,
            &book.id,
            &body.review_id,
            &observed.etag,
        ],
    )
    .await
    .map_err(ApiError::internal)?;
    tx.execute(
        &format!("UPDATE lumiere_platform.sales_workbook_remote SET last_etag=$4 WHERE {KEY}"),
        &[&book.org, &book.company, &book.id, &observed.etag],
    )
    .await
    .map_err(ApiError::internal)?;
    let earlier = tx
        .query_one(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM lumiere_platform.sales_workbook_remote_review
                    WHERE {KEY} AND id<>$4 AND published_etag=$5 AND output_sha256=$6)"
            ),
            &[
                &book.org,
                &book.company,
                &book.id,
                &body.review_id,
                &observed.etag,
                &output,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .get::<_, bool>(0);
    if !earlier && row.get::<_, &str>("source_sha256") != output {
        book.event(&tx, "remote_published").await?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(
        json!({"publishedSha256":output,"etag":observed.etag,"replayed":false}),
    ))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .merge(watch::router())
        .merge(automation::router())
        .route("/documents/workbook-remote/:id/status", get(status))
        .route("/documents/workbook-remote/:id/bind", post(bind))
        .route("/documents/workbook-remote/:id/pull", post(pull))
        .route("/documents/workbook-remote/:id/preview", post(preview))
        .route("/documents/workbook-remote/:id/publish", post(publish))
        .layer(DefaultBodyLimit::max(4096))
        .layer(axum::middleware::map_response(
            |mut r: axum::response::Response| async move {
                r.headers_mut().insert(
                    axum::http::header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("private, no-store"),
                );
                r
            },
        ))
}
