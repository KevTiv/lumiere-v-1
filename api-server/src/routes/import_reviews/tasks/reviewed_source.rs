//! Reuse a standalone CSV review in the saved-task comparison. Never rerun
//! classification or infer a business record from a matching filename.
use super::super::model::{RowBasis, SourceReference};
use super::*;
use crate::wire_format::{lower_hex, positive_decimal_id};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Connection {
    company_id: u64,
    revisions: Vec<Revision>,
    documents: Vec<Document>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Revision {
    item_id: String,
    revision: i32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Document {
    document_id: String,
    version_id: String,
    checksum: String,
}

fn stale() -> ApiError {
    ApiError::Conflict("Refresh this review and check the original CSV versions and rows.".into())
}

struct Evidence {
    submission: Submission,
    originals: Vec<Original>,
    hash: String,
    // Source coordinates are 1-based CSV records, including the header.
    lengths: BTreeMap<(String, String), usize>,
}

fn inspect(submission: Submission, documents: &[Document]) -> Result<Evidence, ApiError> {
    let (originals, hash) = decode_submission(&submission)?;
    if originals.len() != documents.len() {
        return Err(stale());
    }
    let mut lengths = BTreeMap::new();
    for (file, document) in originals.iter().zip(documents) {
        if !file.file_name.to_ascii_lowercase().ends_with(".csv")
            || file.sha256 != document.checksum
        {
            return Err(stale());
        }
        let count = lumiere_file_inspection::inspect_document_csv(&file.bytes)
            .map_err(|error| ApiError::Unprocessable(error.to_string()))?
            .records
            .len();
        if lengths
            .insert((file.file_name.clone(), file.sha256.clone()), count)
            .is_some()
        {
            return Err(stale());
        }
    }
    Ok(Evidence {
        submission,
        originals,
        hash,
        lengths,
    })
}

fn verify_rows(
    revisions: &[Revision],
    rows: impl IntoIterator<Item = (String, i32, SourceReference)>,
    evidence: &Evidence,
) -> Result<(), ApiError> {
    let mut expected = BTreeMap::new();
    for row in revisions {
        if row.revision < 1
            || expected
                .insert(row.item_id.as_str(), row.revision)
                .is_some()
        {
            return Err(stale());
        }
    }
    let mut seen = BTreeSet::new();
    for (id, revision, source) in rows {
        let key = (source.file, source.sha256);
        let count = evidence.lengths.get(&key).ok_or_else(stale)?;
        if expected.remove(id.as_str()) != Some(revision)
            || source.multi_worksheet
            || !matches!(source.row_basis, RowBasis::SourceLine)
            || !matches!(source.sheet.as_deref(), None | Some("CSV"))
            || source.row == 0
            || source.row as usize > *count
        {
            return Err(stale());
        }
        seen.insert(key);
    }
    if !expected.is_empty() || seen.len() != evidence.originals.len() {
        return Err(stale());
    }
    Ok(())
}

pub(super) async fn connect(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(batch): Path<i64>,
    Json(mut body): Json<Connection>,
) -> Result<Json<Value>, ApiError> {
    let ctx = scope(&state, &session, body.company_id).await?;
    let scoped = StorageScope {
        organization: ctx.organization_id(),
        company: body.company_id,
        actor: ctx.actor_identity(),
    };
    if super::super::rollout_guard::refusal().await.is_some() {
        return Err(ApiError::Unavailable(
            "Import preparation is paused.".into(),
        ));
    }
    if batch < 1
        || !(1..=1000).contains(&body.revisions.len())
        || !(1..=20).contains(&body.documents.len())
    {
        return Err(ApiError::BadRequest(
            "invalid review or document count".into(),
        ));
    }
    let _slot = PREPARATION_SLOTS
        .try_acquire()
        .map_err(|_| ApiError::Unavailable("Import preparation is busy.".into()))?;
    body.documents
        .sort_by(|a, b| a.document_id.cmp(&b.document_id));
    let mut files = Vec::with_capacity(body.documents.len());
    let mut total = 0usize;
    for doc in &body.documents {
        let id = positive_decimal_id(&doc.document_id).ok_or_else(stale)?;
        if positive_decimal_id(&doc.version_id).is_none() || !lower_hex(&doc.checksum, 64) {
            return Err(stale());
        }
        let (source, blob) = crate::document_blobs::read_authorized_spreadsheet_source(
            &state,
            &session,
            Some(scoped.company),
            id,
            None,
            Some(&doc.checksum),
        )
        .await?;
        managed_source::verify_document_version(
            &source,
            &doc.document_id,
            &doc.version_id,
            &doc.checksum,
        )?;
        total = total.saturating_add(blob.bytes.len());
        if blob.bytes.len() > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES {
            return Err(ApiError::BadRequest(
                "CSV limit is 5 MB per file and 20 MB combined".into(),
            ));
        }
        files.push(SourceFile {
            file_name: blob.inspection.file_name,
            content_base64: STANDARD.encode(blob.bytes),
        });
    }
    let binding =
        serde_json::to_vec(&(scoped.organization, scoped.company, batch, &body.documents))
            .map_err(ApiError::internal)?;
    let digest = hex::encode(Sha256::digest(binding));
    // A single original can be reopened in the document viewer. Multi-file
    // tasks bind the ordered version set and keep their separate originals.
    let prefix = managed_source::REVIEW_TASK_PREFIX;
    let conversation_key = match body.documents.as_slice() {
        [doc] => format!("{prefix}{batch}:{}:{}", doc.document_id, doc.version_id),
        _ => format!("{prefix}{batch}:{digest}"),
    };
    let submission = Submission {
        company_id: scoped.company,
        request_id: digest[..32].to_owned(),
        conversation_key,
        files,
        initial_mode: Some(InitialMode::PrepareImport),
        preparation: None,
    };
    let evidence = tokio::task::spawn_blocking(move || inspect(submission, &body.documents))
        .await
        .map_err(ApiError::internal)??;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    bind(&pool, scoped, batch, &body.revisions, evidence).await?;
    Ok(Json(
        json!({"companyId": scoped.company,"reviewId": batch.to_string(),"taskId": &digest[..32]}),
    ))
}

async fn bind(
    pool: &deadpool_postgres::Pool,
    scoped: StorageScope<'_>,
    batch: i64,
    revisions: &[Revision],
    evidence: Evidence,
) -> Result<(), ApiError> {
    let org = scoped.organization.to_string();
    let company = scoped.company.to_string();
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[&org, &company, &batch];
    tx.query_opt(
        "SELECT id FROM lumiere_platform.import_review_batch
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
           AND id=$3 AND target_entity='source_observation' FOR UPDATE",
        params,
    )
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(stale)?;
    let items = tx.query(
        "SELECT id::text,revision,source_json->'source' AS source FROM lumiere_platform.import_review_item
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
           AND batch_id=$3 ORDER BY id LIMIT 1001 FOR SHARE", params
    ).await.map_err(ApiError::internal)?;
    let rows = items
        .iter()
        .map(|row| {
            let source = serde_json::from_value(row.get("source")).map_err(ApiError::internal)?;
            Ok((row.get("id"), row.get("revision"), source))
        })
        .collect::<Result<Vec<_>, ApiError>>()?;
    verify_rows(revisions, rows, &evidence)?;

    let request = &evidence.submission.request_id;
    let links = tx.query(
        "SELECT actor_identity,request_id,from_inspection FROM lumiere_platform.import_task_review
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND batch_id=$3 LIMIT 2", params
    ).await.map_err(ApiError::internal)?;
    if !links.is_empty() {
        if links.len() == 1
            && links[0].get::<_, &str>("actor_identity") == scoped.actor
            && links[0].get::<_, &str>("request_id") == request
            && !links[0].get::<_, bool>("from_inspection")
        {
            return Ok(());
        }
        return Err(ApiError::Conflict(
            "This review is already attached. Open the saved task or request access.".into(),
        ));
    }
    if !accept_in(
        &tx,
        scoped,
        &evidence.submission,
        &evidence.originals,
        &evidence.hash,
        None,
        true,
    )
    .await?
    {
        return Err(stale());
    }
    tx.execute(
        "INSERT INTO lumiere_platform.import_task_review (organization_id,company_id,actor_identity,request_id,batch_id)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5)",
        &[&org,&company,&scoped.actor,request,&batch]
    ).await.map_err(ApiError::internal)?;
    let updated = tx
        .execute(
            "UPDATE lumiere_platform.import_task SET state='needs_review'
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND actor_identity=$3
               AND request_id=$4 AND state='saved' AND approved_mode='prepare_import'",
            &[&org, &company, &scoped.actor, request],
        )
        .await
        .map_err(ApiError::internal)?;
    if updated != 1 {
        return Err(stale());
    }
    tx.commit().await.map_err(ApiError::internal)
}

#[cfg(test)]
pub(super) mod tests;
