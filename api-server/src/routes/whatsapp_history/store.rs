use super::{conflict, denied, invalid, model::*, ApiError, Scope};
use crate::work_store::db_error;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use tokio_postgres::{Client, Transaction};

const INGEST: &str = "
WITH changed AS (
    INSERT INTO work.whatsapp_history AS h
      (organization_id,company_id,source,source_key,imported_by,date_order,
       fingerprint,sender,original_time,body,occurrence,proposal,file_name,file_mime,file_data)
    SELECT $1,$2,$3,$4,$5,$6,
       fingerprint,sender,original_time,body,occurrence,proposal,file_name,file_mime,decode(file_data,'base64')
    FROM jsonb_array_elements($7) WITH ORDINALITY AS batch(row_data,position)
    CROSS JOIN LATERAL jsonb_to_record(row_data) AS input(fingerprint text,sender text,original_time text,
       body text,occurrence int,proposal jsonb,file_name text,file_mime text,file_data text)
    ORDER BY batch.position
    ON CONFLICT(organization_id,company_id,source_key,fingerprint) DO UPDATE
       SET file_name=excluded.file_name,file_mime=excluded.file_mime,file_data=excluded.file_data,
           revision=h.revision+1,reason='Attachment supplied in a later export'
       WHERE h.status='pending' AND h.file_data IS NULL AND excluded.file_data IS NOT NULL
    RETURNING id,revision,proposal,reason
)
INSERT INTO work.whatsapp_history_log(item_id,revision,action,actor_id,proposal,reason)
SELECT id,revision,CASE WHEN revision=1 THEN 'import' ELSE 'edit' END,$5,proposal,reason
FROM changed RETURNING revision";

pub(super) async fn ingest(
    tx: &Transaction<'_>,
    scope: &Scope,
    input: Upload,
) -> Result<Value, ApiError> {
    let source = input.source.trim();
    if !input.authorized
        || !label(source, 120)
        || !matches!(input.order.as_str(), "DMY" | "MDY")
        || !(1..=10_000).contains(&input.messages.len())
    {
        return Err(invalid());
    }
    let mut keys = BTreeSet::new();
    let mut rows = Vec::with_capacity(input.messages.len());
    let count = input.messages.len();
    for message in input.messages {
        let row = message.prepare()?;
        if !keys.insert(row["fingerprint"].as_str().ok_or_else(invalid)?.to_owned()) {
            return Err(invalid());
        }
        rows.push(row);
    }
    let source_key = normalized(source);
    // Serialize overlapping uploads for one source. Preserve the supplied
    // order within the transcript instead of ordering reports by hash.
    let key = json!([scope.organization_id, scope.company_id, source_key]).to_string();
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&key],
    )
    .await
    .map_err(db_error)?;
    // Keep retries atomic even if a large export needs multiple inserts.
    let mut inserted = 0;
    let mut updated = 0;
    for chunk in rows.chunks(500) {
        let result = tx
            .query(
                INGEST,
                &[
                    &scope.organization_id,
                    &scope.company_id,
                    &source,
                    &source_key,
                    &scope.actor_id,
                    &input.order,
                    &json!(chunk),
                ],
            )
            .await
            .map_err(db_error)?;
        for row in result {
            if row.get::<_, i32>(0) == 1 {
                inserted += 1
            } else {
                updated += 1
            }
        }
    }
    Ok(json!({"inserted":inserted,"updated":updated,"duplicates":count-inserted-updated}))
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Filters {
    source: Option<String>,
    q: Option<String>,
    status: Option<String>,
    module: Option<Module>,
    before: Option<String>,
    ids: Option<Vec<String>>,
}

// PostgreSQL serializes timestamptz as ISO strings. Never project attachment
// bytes, a provider token, or any identity credentials into search results.
const PROJECT: &str = "jsonb_build_object(
    'organizationId',organization_id,'companyId',company_id,'actorId',$3::text,
    'id',id::text,'source',source,'sender',sender,'timestamp',original_time,'text',body,
    'occurrence',occurrence,'proposal',proposal,'revision',revision,'status',status,
    'importedBy',imported_by,'importedAt',imported_at,'reviewedBy',reviewed_by,
    'reason',reason,'appliedId',applied_id,'attachment',CASE WHEN file_name IS NOT NULL THEN
        jsonb_build_object('name',file_name,'mime',file_mime,'size',octet_length(file_data),
            'scan',work.receipt_scan(whatsapp_history),'ocr',ocr_status) END)";

pub(super) async fn item(db: &Client, s: &Scope, id: i64) -> Result<Value, ApiError> {
    let sql = format!(
        "SELECT {PROJECT} FROM work.whatsapp_history
        WHERE organization_id=$1 AND company_id=$2 AND id=$4"
    );
    let row = db
        .query_opt(&sql, &[&s.organization_id, &s.company_id, &s.actor_id, &id])
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    Ok(row.get(0))
}

pub(super) async fn list(db: &Client, s: &Scope, f: Filters) -> Result<Value, ApiError> {
    let source = normalized(f.source.as_deref().unwrap_or_default());
    let query = f.q.unwrap_or_default();
    let status = f.status.unwrap_or_default();
    if !clean(&source, 120)
        || !clean(&query, 240)
        || !matches!(
            status.as_str(),
            "" | "pending" | "approved" | "rejected" | "applied"
        )
    {
        return Err(invalid());
    }
    let ids = f
        .ids
        .map(|ids| {
            if !(1..=100).contains(&ids.len()) || f.before.is_some() {
                return Err(invalid());
            }
            ids.iter()
                .map(|id| row_id(id))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let limit = if ids.is_some() { 100 } else { 50 };
    let before = f.before.as_deref().map(row_id).transpose()?;
    let module = f.module.map(|m| json!(m));
    let sql = format!(
        "SELECT {PROJECT} FROM work.whatsapp_history
        WHERE organization_id=$1 AND company_id=$2 AND ($4='' OR source_key=$4)
          AND ($5='' OR status=$5) AND ($6::jsonb IS NULL OR proposal->'module'=$6)
          AND ($7='' OR strpos(lower(concat_ws(' ',body,sender,original_time,source,
            proposal->>'title',proposal->>'store',proposal->>'item',proposal->>'reference',
            proposal->>'amount',proposal->>'notes',file_name)),lower($7))>0)
          AND ($8::bigint IS NULL OR id<$8)
          AND ($9::bigint[] IS NULL OR id=ANY($9))
        ORDER BY id DESC LIMIT ({limit}+1)"
    );
    let rows = db
        .query(
            &sql,
            &[
                &s.organization_id,
                &s.company_id,
                &s.actor_id,
                &source,
                &status,
                &module,
                &query.trim(),
                &before,
                &ids,
            ],
        )
        .await
        .map_err(db_error)?;
    let more = rows.len() > limit;
    let items: Vec<Value> = rows.iter().take(limit).map(|row| row.get(0)).collect();
    let cursor = items.last().filter(|_| more).map(|row| &row["id"]);
    let sources_sql = "SELECT min(source) FROM work.whatsapp_history
        WHERE organization_id=$1 AND company_id=$2 GROUP BY source_key ORDER BY max(id) DESC LIMIT 250";
    let sources: Vec<String> = db
        .query(sources_sql, &[&s.organization_id, &s.company_id])
        .await
        .map_err(db_error)?
        .iter()
        .map(|r| r.get(0))
        .collect();
    let mappings = if source.is_empty() {
        Vec::new()
    } else {
        // Use only reviewed, unambiguous aliases from this exact chat. A
        // repeated name or phone in another company is never a match.
        db.query("SELECT sender,min(proposal->>'contactId'),min(proposal->>'store')
          FROM work.whatsapp_history WHERE organization_id=$1 AND company_id=$2
          AND source_key=$3 AND status IN ('approved','applied')
          GROUP BY sender HAVING count(DISTINCT (proposal->>'contactId',proposal->>'store'))=1
          ORDER BY sender LIMIT 1000",
          &[&s.organization_id,&s.company_id,&source]).await.map_err(db_error)?.iter().map(|row|json!({
              "sender":row.get::<_,String>(0),"contactId":row.get::<_,String>(1),"store":row.get::<_,String>(2)
          })).collect()
    };
    Ok(
        json!({"items":items,"before":cursor,"sources":sources,"mappings":mappings,
        "canImport":s.can_import,"canApprove":s.can_approve}),
    )
}

pub(super) async fn audit(db: &Client, s: &Scope, id: i64) -> Result<Value, ApiError> {
    let sql = "SELECT jsonb_build_object('revision',l.revision,'actorId',l.actor_id,
        'at',l.at,'reason',l.reason,'proposal',l.proposal,'action',l.action)
        FROM work.whatsapp_history_log l JOIN work.whatsapp_history h ON h.id=l.item_id
        WHERE h.organization_id=$1 AND h.company_id=$2 AND h.id=$3 ORDER BY l.revision DESC LIMIT 200";
    let rows = db
        .query(sql, &[&s.organization_id, &s.company_id, &id])
        .await
        .map_err(db_error)?;
    if rows.is_empty() {
        return Err(denied());
    }
    Ok(Value::Array(rows.into_iter().map(|r| r.get(0)).collect()))
}

pub(super) async fn file(
    db: &Client,
    s: &Scope,
    id: i64,
) -> Result<(&'static str, Vec<u8>), ApiError> {
    let row = db
        .query_opt(
            "SELECT file_mime,file_data FROM work.whatsapp_history
      WHERE organization_id=$1 AND company_id=$2 AND id=$3 AND work.receipt_scan(whatsapp_history)='clean'",
            &[&s.organization_id, &s.company_id, &id],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    Ok((extension(row.get(0))?, row.get(1)))
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Decision {
    Edit,
    Approve,
    Reject,
    Reopen,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Review {
    id: String,
    revision: i32,
    action: Decision,
    reason: String,
    proposal: Option<Proposal>,
}

pub(super) async fn review(
    tx: &Transaction<'_>,
    s: &Scope,
    mut actions: Vec<Review>,
) -> Result<BTreeSet<u64>, ApiError> {
    if !(1..=100).contains(&actions.len()) {
        return Err(invalid());
    }
    // Stable lock ordering and an exact revision for every decision. An error
    // rolls back the entire selection, including its audit entries.
    actions.sort_by_key(|r| r.id.parse::<i64>().unwrap_or_default());
    if actions.windows(2).any(|w| w[0].id == w[1].id) {
        return Err(invalid());
    }
    let mut contacts = BTreeSet::new();
    for request in actions {
        let id = row_id(&request.id)?;
        if !clean(&request.reason, 500) || request.reason.trim().is_empty() {
            return Err(invalid());
        }
        let params = &[
            &s.organization_id as &(dyn tokio_postgres::types::ToSql + Sync),
            &s.company_id,
            &id,
            &request.revision,
        ];
        let row = tx
            .query_opt(
                "SELECT status,imported_by,proposal,
                file_data IS NULL OR work.receipt_scan(whatsapp_history)='clean'
            FROM work.whatsapp_history
            WHERE organization_id=$1 AND company_id=$2 AND id=$3 AND revision=$4
              AND (reserved_until IS NULL OR reserved_until<=clock_timestamp()) FOR UPDATE",
                params,
            )
            .await
            .map_err(db_error)?
            .ok_or_else(conflict)?;
        if !s.can_approve
            && !(request.action == Decision::Edit
                && s.can_import
                && row.get::<_, &str>(1) == s.actor_id)
        {
            return Err(denied());
        }
        let (action, status) = match (row.get::<_, &str>(0), request.action) {
            ("pending", Decision::Approve) => ("approve", "approved"),
            ("pending", Decision::Edit) if request.proposal.is_some() => ("edit", "pending"),
            ("pending", Decision::Reject) if request.proposal.is_none() => ("reject", "rejected"),
            ("rejected" | "approved", Decision::Reopen) if request.proposal.is_none() => {
                ("reopen", "pending")
            }
            _ => return Err(conflict()),
        };
        let proposal = match request.proposal {
            Some(p) => p,
            None => serde_json::from_value(row.get(2)).map_err(|_| invalid())?,
        };
        let finalizing = request.action == Decision::Approve;
        if finalizing && !row.get::<_, bool>(3) {
            return Err(ApiError::Conflict(
                "Receipt requires a current clean scan".into(),
            ));
        }
        let draft = proposal.checked(finalizing)?;
        if finalizing && !proposal.contact_id.is_empty() {
            contacts.insert(positive_id(&proposal.contact_id)?);
        }
        let sql = "WITH changed AS (
             UPDATE work.whatsapp_history SET status=$4,reason=$5,revision=revision+1,proposal=$6,
                reviewed_by=CASE WHEN $4 IN ('approved','rejected') THEN $7 ELSE NULL END,
                reserved_by=NULL,reserved_until=NULL
             WHERE organization_id=$1 AND company_id=$2 AND id=$3 RETURNING id,revision,reason,proposal)
            INSERT INTO work.whatsapp_history_log(item_id,revision,reason,proposal,action,actor_id)
            SELECT id,revision,reason,proposal,$8,$7 FROM changed";
        tx.execute(
            sql,
            &[
                &s.organization_id,
                &s.company_id,
                &id,
                &status,
                &request.reason.trim(),
                &draft,
                &s.actor_id,
                &action,
            ],
        )
        .await
        .map_err(db_error)?;
    }
    Ok(contacts)
}

pub(super) fn cleared(item: &Value) -> bool {
    item.get("attachment")
        .is_some_and(|a| a.is_null() || a["scan"] == "clean")
}

// A scanner retry must never turn into consent for OCR, even if a concurrent
// inspection has changed the status between rendering the UI and this request.
pub(super) async fn request_inspection(
    tx: &Transaction<'_>,
    s: &Scope,
    id: i64,
    extract: bool,
) -> Result<(), ApiError> {
    let n = tx
        .execute(
            "UPDATE work.whatsapp_history SET inspection_after=clock_timestamp(),
          inspection_attempts=0,inspection_until=NULL,inspection_lease=NULL,
          scan_status=CASE WHEN $4 THEN scan_status ELSE 'pending' END,
          ocr_status=CASE WHEN $4 THEN 'pending' ELSE ocr_status END,
          ocr_requested_by=CASE WHEN $4 THEN $5 ELSE ocr_requested_by END,
          ocr_requested_at=CASE WHEN $4 THEN clock_timestamp() ELSE ocr_requested_at END
        WHERE organization_id=$1 AND company_id=$2 AND id=$3 AND status='pending'
          AND ($6 OR ($7 AND imported_by=$5)) AND file_data IS NOT NULL
          AND (inspection_until IS NULL OR inspection_until<=statement_timestamp())
          AND (CASE WHEN $4 THEN work.receipt_scan(whatsapp_history)='clean'
                AND ocr_status IN ('off','unavailable') ELSE scan_status='unavailable' END)",
            &[
                &s.organization_id,
                &s.company_id,
                &id,
                &extract,
                &s.actor_id,
                &s.can_approve,
                &s.can_import,
            ],
        )
        .await
        .map_err(db_error)?;
    if n != 1 {
        return Err(conflict());
    }
    Ok(())
}

pub(super) async fn ocr(db: &Client, s: &Scope, id: i64) -> Result<Value, ApiError> {
    let row = db
        .query_opt(
            "SELECT ocr_text FROM work.whatsapp_history
         WHERE organization_id=$1 AND company_id=$2 AND id=$3 AND status='pending'
           AND ($5 OR ($6 AND imported_by=$4))
           AND ocr_status='ready' AND ocr_text IS NOT NULL
           AND work.receipt_scan(whatsapp_history)='clean'",
            &[
                &s.organization_id,
                &s.company_id,
                &id,
                &s.actor_id,
                &s.can_approve,
                &s.can_import,
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    // Bound the text preview independently of the recognition limit.
    let text: &str = row.get(0);
    let mut chars = text.chars();
    let preview: String = chars.by_ref().take(8000).collect();
    Ok(json!({"text": preview, "truncated": chars.next().is_some()}))
}
