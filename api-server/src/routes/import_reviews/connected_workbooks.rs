//! Reviewed Sales revisions prepared from the exact admitted source bytes.
mod current_values;
pub(crate) mod preparation;
pub(crate) use preparation::prepare_latest;

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderValue},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use lumiere_file_inspection::{inspect_csv, prepare_csv_source, CsvDelimiter, InspectedCsv};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_postgres::Row;

use crate::{
    cold_tier::pg_pool,
    error::ApiError,
    file_extraction::{inspect_sales_workbook, inspect_xlsx, SALES_WORKBOOK_POLICY_VERSION},
    import_admissions::read_admitted_source,
    routes::import::{apply_connected_sales_workbook, CONNECTED_SALES_MARKER},
    session::ApiSession,
    state::AppState,
    web_session::OrgSession,
};

const BASE: &str = "/import/sale-order-workbooks";
const WORKBOOK_SELECT: &str = "SELECT id,name,row_key_column,mapping_json,revision,current_source_json,current_rows_json FROM lumiere_platform.sales_workbook";
type Mapping = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Preview {
    company_id: u64,
    workbook_id: Option<String>,
    name: Option<String>,
    expected_revision: i32,
    source_admission_id: String,
    file_name: String,
    row_key_column: String,
    mapping: Mapping,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Approval {
    company_id: u64,
    proposal_id: String,
    reviewed_workbook_sha256: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MappedRow {
    key: String,
    source_row: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    worksheet: Option<String>,
    values: Mapping,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct BoundRow {
    #[serde(flatten)]
    source: MappedRow,
    order_id: String,
    status: String,
    field_digests: Mapping,
}

fn bad(message: &str) -> ApiError {
    ApiError::BadRequest(message.into())
}

fn changed(message: &str) -> ApiError {
    ApiError::Conflict(message.into())
}

fn not_found() -> ApiError {
    ApiError::NotFound("Sales workbook was not found".into())
}

fn digest(src: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(src))
}

fn check_id(value: &str) -> Result<(), ApiError> {
    if value.len() != 32
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(bad("Invalid Sales workbook identity"));
    }
    Ok(())
}

fn file_name(value: &str) -> bool {
    !value.trim().is_empty()
        && value.len() <= 255
        && !value
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
}

fn key_digest(workbook: &str, key: &str) -> String {
    digest(format!("sales-workbook-key-v1\n{workbook}\n{key}"))
}

fn normalize_mapping(mut mapping: Mapping) -> Result<Mapping, ApiError> {
    // Informational or skipped columns remain available in the original file.
    mapping.retain(|_, field| {
        !field.is_empty() && field != "__skip__" && !field.starts_with("metadata.extra.")
    });
    let mut keys = BTreeSet::new();
    for (column, field) in &mapping {
        if column.is_empty()
            || !keys.insert(field)
            || (!matches!(
                field.as_str(),
                "name"
                    | "partner_id"
                    | "client_order_ref"
                    | "origin"
                    | "note"
                    | "date_order"
                    | "validity_date"
                    | "currency_id"
                    | "pricelist_id"
                    | "payment_term_id"
                    | "warehouse_id"
            ) && !field.starts_with("custom:"))
        {
            return Err(bad("Map one source column to each supported Sales field"));
        }
    }
    if !keys.iter().any(|key| key.as_str() == "partner_id") {
        return Err(bad("Map the customer ID before reviewing a Sales workbook"));
    }
    Ok(mapping)
}

fn map_rows(
    source: InspectedCsv,
    key_column: &str,
    mapping: &Mapping,
    sheet: Option<&str>,
    source_rows: &[usize],
) -> Result<Vec<MappedRow>, ApiError> {
    let index = |header: &str| {
        source
            .headers
            .iter()
            .position(|candidate| candidate == header)
            .ok_or_else(|| {
                changed("A mapped source column is unavailable. Check the source headers.")
            })
    };
    let key_index = index(key_column)?;
    if source.rows.is_empty() || source.rows.len() > 500 {
        return Err(bad(
            "A connected Sales workbook must contain between 1 and 500 rows",
        ));
    }
    let indexes = mapping
        .iter()
        .map(|(header, target)| index(header).map(|i| (i, target)))
        .collect::<Result<Vec<_>, _>>()?;
    let mut seen = BTreeSet::new();
    source
        .rows
        .iter()
        .enumerate()
        .map(|(offset, row)| {
            let key = row[key_index].trim();
            if key.is_empty()
                || key.len() > 128
                || key.chars().any(char::is_control)
                || !seen.insert(key)
            {
                return Err(changed(
                    "Every submitted row needs a unique, nonempty workbook key",
                ));
            }
            let values = indexes
                .iter()
                .map(|(i, target)| ((*target).clone(), row[*i].clone()))
                .collect();
            Ok(MappedRow {
                key: key.to_owned(),
                source_row: source_rows.get(offset + 1).copied().unwrap_or(offset + 2),
                worksheet: sheet.map(str::to_owned),
                values,
            })
        })
        .collect()
}

async fn load_rows(
    state: &AppState,
    session: &ApiSession,
    org: u64,
    preview: &Preview,
) -> Result<(InspectedCsv, Value, Vec<usize>), ApiError> {
    let (receipt, bytes) = read_admitted_source(
        &state.config.document_blob_store,
        org,
        preview.company_id,
        &session.identity_hex,
        &preview.source_admission_id,
    )
    .await?;
    let (inspected, sheet, workbook_review, source_rows) = if receipt.format == "csv" {
        let inspected = [
            None,
            Some(CsvDelimiter::Comma),
            Some(CsvDelimiter::Semicolon),
            Some(CsvDelimiter::Tab),
            Some(CsvDelimiter::Pipe),
        ]
        .into_iter()
        .filter_map(|delimiter| prepare_csv_source(&bytes, delimiter).ok())
        .map(|parsed| parsed.inspected)
        .find(|parsed| parsed.dataset_sha256 == receipt.dataset_sha256)
        .ok_or_else(|| {
            changed("The admitted CSV format is unavailable. Inspect the file again.")
        })?;
        (inspected, None, None, Vec::new())
    } else {
        let workbook = if receipt.policy_version == SALES_WORKBOOK_POLICY_VERSION {
            inspect_sales_workbook(&bytes, &receipt.format, receipt.worksheet_index).await?
        } else {
            inspect_xlsx(&bytes).await?
        };
        (
            inspect_csv(&workbook.csv_text)
                .map_err(|error| ApiError::BadRequest(error.to_string()))?,
            Some(workbook.sheet_name),
            workbook.workbook_review,
            workbook.source_rows,
        )
    };
    if inspected.dataset_sha256 != receipt.dataset_sha256
        || receipt
            .sheet_name
            .as_ref()
            .is_some_and(|name| Some(name) != sheet.as_ref())
    {
        return Err(changed(
            "The inspected workbook content changed. Inspect the file again.",
        ));
    }
    Ok((
        inspected,
        json!({
            "sourceSha256": receipt.source_sha256, "sourceAdmissionId": preview.source_admission_id,
            "sourceActor":session.identity_hex,
            "fileName": preview.file_name,"sheetName":sheet,"worksheetIndex":receipt.worksheet_index,"format":receipt.format,
            "workbookReview":workbook_review,
            "sourceVersion":format!("0:0:{}",receipt.source_sha256),
        }),
        source_rows,
    ))
}

fn bound_rows(row: &Row) -> Result<Vec<BoundRow>, ApiError> {
    serde_json::from_value(row.get("current_rows_json")).map_err(ApiError::internal)
}

fn public_bound_row(row: &BoundRow) -> Value {
    json!({
        "rowKey":row.source.key, "orderId":row.order_id, "status":row.status,
        "sourceRow":row.source.source_row, "sheetName":row.source.worksheet,
    })
}

fn public_binding(row: &Row) -> Result<Value, ApiError> {
    let source = row.get::<_, Option<Value>>("current_source_json");
    let source = source.as_ref().unwrap_or(&Value::Null);
    Ok(json!({
        "id":row.get::<_,String>("id"), "name":row.get::<_,String>("name"),
        "rowKeyColumn":row.get::<_,String>("row_key_column"), "mapping":row.get::<_,Value>("mapping_json"),
        "revision":row.get::<_,i32>("revision"),
        "sourceSha256":source["sourceSha256"], "fileName":source["fileName"], "sheetName":source["sheetName"],
        "rows":bound_rows(row)?.iter().map(public_bound_row).collect::<Vec<_>>(),
    }))
}

pub(crate) async fn list_authorized_workbooks(
    state: &AppState,
    session: &ApiSession,
    company: u64,
) -> Result<Value, ApiError> {
    let context = super::scope(state, session, company).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    let rows = db
        .query(
            &format!(
                "{WORKBOOK_SELECT} WHERE organization_id=$1::text::numeric
        AND company_id=$2::text::numeric AND revision>0 ORDER BY updated_at DESC,id LIMIT 100"
            ),
            &[&context.organization_id().to_string(), &company.to_string()],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(json!({"workbooks":rows.iter().map(public_binding).collect::<Result<Vec<_>,_>>()?}))
}

pub(crate) async fn authorized_workbook(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    id: &str,
) -> Result<Value, ApiError> {
    check_id(id)?;
    let context = super::scope(state, session, company).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    let row = db
        .query_opt(
            &format!(
                "{WORKBOOK_SELECT} WHERE organization_id=$1::text::numeric
        AND company_id=$2::text::numeric AND id=$3 AND revision>0"
            ),
            &[
                &context.organization_id().to_string(),
                &company.to_string(),
                &id,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(not_found)?;
    public_binding(&row)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SourceQuery {
    company_id: u64,
    revision: i32,
    sha256: String,
}

async fn download_source(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(workbook_id): Path<String>,
    Query(input): Query<SourceQuery>,
) -> Result<Response, ApiError> {
    check_id(&workbook_id)?;
    let context = super::scope(&state, &session, input.company_id).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    // Both the supplied revision and SHA must bind an approved proposal. This
    // keeps historical download links stable after a later accepted revision.
    let row = db
        .query_opt(
            "SELECT source_json FROM lumiere_platform.sales_workbook_proposal
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
        AND workbook_id=$3 AND expected_revision=$4 - 1 AND source_json->>'sourceSha256'=$5
        AND receipt_json IS NOT NULL",
            &[
                &context.organization_id().to_string(),
                &input.company_id.to_string(),
                &workbook_id,
                &input.revision,
                &input.sha256,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(not_found)?;
    let source: Value = row.get("source_json");
    preparation::require_review_access(&state, &session, input.company_id, &source).await?;
    let get = |key| source[key].as_str().ok_or_else(not_found);
    let (receipt, bytes) = read_admitted_source(
        &state.config.document_blob_store,
        context.organization_id(),
        input.company_id,
        get("sourceActor")?,
        get("sourceAdmissionId")?,
    )
    .await?;
    if receipt.source_sha256 != input.sha256 {
        return Err(changed("The saved workbook source identity changed"));
    }
    let _ = super::scope(&state, &session, input.company_id).await?;
    let name = urlencoding::encode(get("fileName")?);
    let mut response = bytes.into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename*=UTF-8''{name}"))
            .map_err(ApiError::internal)?,
    );
    Ok(response)
}

fn check_bound_sheet(saved: &Value, incoming: &Value) -> Result<(), ApiError> {
    // Worksheet position can change when someone reorders tabs. The approved
    // sheet name distinguishes same-shaped registers in the same workbook.
    if saved["sheetName"] != incoming["sheetName"] {
        return Err(changed(
            "Select the worksheet recorded for this connected workbook.",
        ));
    }
    Ok(())
}

fn review_rows(rows: &[MappedRow], baseline: &[BoundRow]) -> Vec<Value> {
    let old: BTreeMap<_, _> = baseline
        .iter()
        .map(|row| (row.source.key.as_str(), row))
        .collect();
    let mut review: Vec<_> = rows
        .iter()
        .map(|row| {
            let prior = old.get(row.key.as_str());
            let status = match prior {
                None => "new",
                Some(value) if value.source.values == row.values => "unchanged",
                Some(_) => "changed",
            };
            let changes: Vec<_> = row
                .values
                .iter()
                .filter_map(|(field, proposed)| {
                    let previous = prior.and_then(|row| row.source.values.get(field));
                    (previous != Some(proposed))
                        .then(|| json!({"field":field,"before":previous,"after":proposed}))
                })
                .collect();
            json!({"rowKey":row.key,"orderId":prior.map(|p| &p.order_id),"state":status,
            "sourceRow":row.source_row,"changes":changes})
        })
        .collect();
    let present: BTreeSet<_> = rows.iter().map(|row| row.key.as_str()).collect();
    review.extend(
        baseline
            .iter()
            .filter(|row| !present.contains(row.source.key.as_str()))
            .map(|row| json!({"rowKey":row.source.key,"orderId":row.order_id,"state":"missing"})),
    );
    review
}

async fn list(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(scope): Query<super::Scope>,
) -> Result<Json<Value>, ApiError> {
    list_authorized_workbooks(&state, &session, scope.company_id)
        .await
        .map(Json)
}

async fn get_workbook(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(id): Path<String>,
    Query(query): Query<super::Scope>,
) -> Result<Json<Value>, ApiError> {
    let workbook = authorized_workbook(&state, &session, query.company_id, &id).await?;
    Ok(Json(json!({"workbook":workbook})))
}

async fn load_proposal(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path((workbook_id, proposal_id)): Path<(String, String)>,
    Query(scope): Query<super::Scope>,
) -> Result<Json<Value>, ApiError> {
    check_id(&workbook_id)?;
    check_id(&proposal_id)?;
    let context = super::scope(&state, &session, scope.company_id).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    let row = db
        .query_opt(
            "SELECT preview_json,source_json FROM lumiere_platform.sales_workbook_proposal
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
        AND workbook_id=$3 AND id=$4 AND (submitting_actor=$5 OR source_json->>'preparation'='linked_drive')",
            &[
                &context.organization_id().to_string(),
                &scope.company_id.to_string(),
                &workbook_id,
                &proposal_id,
                &context.actor_identity(),
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(not_found)?;
    preparation::require_review_access(&state, &session, scope.company_id, &row.get("source_json"))
        .await?;
    Ok(Json(row.get("preview_json")))
}

async fn preview(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(body): Json<Preview>,
) -> Result<Json<Value>, ApiError> {
    let context = super::scope(&state, &session, body.company_id).await?;
    if !file_name(&body.file_name) || body.expected_revision < 0 {
        return Err(bad("Invalid workbook name or expected revision"));
    }
    let (inspected, source, source_rows) =
        load_rows(&state, &session, context.organization_id(), &body).await?;
    save_proposal(&context, body, inspected, source, &source_rows, None)
        .await
        .map(Json)
}

async fn save_proposal(
    context: &crate::trusted_context::TrustedOperationContext,
    body: Preview,
    inspected: InspectedCsv,
    mut source: Value,
    source_rows: &[usize],
    grant_lease: Option<&str>,
) -> Result<Value, ApiError> {
    let org = context.organization_id().to_string();
    let company = body.company_id.to_string();
    let actor = context.actor_identity();
    let mapping = normalize_mapping(body.mapping)?;
    let rows = map_rows(
        inspected,
        &body.row_key_column,
        &mapping,
        source["sheetName"].as_str(),
        source_rows,
    )?;
    let name = body.name.as_deref().unwrap_or(&body.file_name).trim();
    if !file_name(name) {
        return Err(bad("Invalid workbook name"));
    }
    let base_id = digest(
        serde_json::to_vec(&json!([org, company, name.to_lowercase()]))
            .map_err(ApiError::internal)?,
    );
    let new_binding = body.workbook_id.is_none();
    let workbook_id = body.workbook_id.as_deref().unwrap_or(&base_id[..32]);
    check_id(workbook_id)?;
    let mapping_json = serde_json::to_value(mapping).map_err(ApiError::internal)?;
    source["mapping"] = mapping_json.clone();
    source["rowKeyColumn"] = json!(body.row_key_column);
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    if new_binding && body.expected_revision == 0 {
        tx.execute(
            "INSERT INTO lumiere_platform.sales_workbook
            (organization_id,company_id,id,name,row_key_column,mapping_json)
            VALUES($1::text::numeric,$2::text::numeric,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
            &[
                &org,
                &company,
                &workbook_id,
                &name,
                &body.row_key_column,
                &mapping_json,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    }
    let binding = tx
        .query_opt(
            &format!(
                "{WORKBOOK_SELECT} WHERE organization_id=$1::text::numeric
        AND company_id=$2::text::numeric AND id=$3 FOR UPDATE"
            ),
            &[&org, &company, &workbook_id],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(not_found)?;
    let revision: i32 = binding.get("revision");
    if revision != body.expected_revision {
        return Err(changed(
            "The workbook revision changed. Select the current binding and preview it again.",
        ));
    }
    if revision > 0 {
        let saved: Value = binding
            .get::<_, Option<Value>>("current_source_json")
            .ok_or_else(|| changed("The accepted workbook source is unavailable"))?;
        check_bound_sheet(&saved, &source)?;
    }
    let mapping_changed = binding.get::<_, String>("row_key_column") != body.row_key_column
        || binding.get::<_, Value>("mapping_json") != mapping_json;
    if mapping_changed && revision > 0 {
        return Err(changed(
            "The workbook mapping changed. Use the existing binding's recorded columns.",
        ));
    }
    if mapping_changed {
        tx.execute(
            "UPDATE lumiere_platform.sales_workbook SET row_key_column=$4,mapping_json=$5
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND id=$3",
            &[
                &org,
                &company,
                &workbook_id,
                &body.row_key_column,
                &mapping_json,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    }
    if let Some(lease) = grant_lease {
        crate::routes::documents::workbook_remote::automation::require_lease(
            &tx,
            &org,
            &company,
            workbook_id,
            actor,
            lease,
        )
        .await?;
    }
    let linked = source["preparation"] == "linked_drive";
    let linked_id = linked
        .then(|| preparation::linked_proposal_id(&org, &company, workbook_id, revision, &source));
    if let Some(id) = &linked_id {
        if let Some(existing) = tx.query_opt("SELECT preview_json FROM lumiere_platform.sales_workbook_proposal
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3 AND id=$4",
            &[&org,&company,&workbook_id,id]).await.map_err(ApiError::internal)? {
            return Ok(existing.get("preview_json"));
        }
    }
    let baseline = bound_rows(&binding)?;
    let mut review = review_rows(&rows, &baseline);
    current_values::mark_conflicts(
        context,
        body.company_id,
        workbook_id,
        &mut review,
        &baseline,
    )
    .await?;
    let proposal_digest = digest(
        serde_json::to_vec(&json!([
            workbook_id,
            actor,
            revision,
            source["sourceSha256"],
            source["sourceAdmissionId"],
            source["rowKeyColumn"],
            source["mapping"],
            review,
        ]))
        .map_err(ApiError::internal)?,
    );
    let proposal_id = linked_id.as_deref().unwrap_or(&proposal_digest[..32]);
    let native_payload = json!({
        "workbookId":workbook_id,"requestId":proposal_id,"sourceVersion":source["sourceVersion"],
        "expectedRevision":revision,"rows":rows,
    });
    let payload = format!("{CONNECTED_SALES_MARKER}{native_payload}");
    if payload.len() > 2_000_000 {
        return Err(bad(
            "The prepared workbook exceeds the supported import size",
        ));
    }
    let mut result = json!({"workbookId":workbook_id,"proposalId":proposal_id,"expectedRevision":revision,
        "rows":review,"sourceSha256":source["sourceSha256"],
        "fileName":source["fileName"],"sheetName":source["sheetName"],"rowKeyColumn":source["rowKeyColumn"],
        "workbookReview":source["workbookReview"]});
    if linked {
        result["workbookReviewSha256"] = source["workbookReviewSha256"].clone();
    }
    tx.execute("INSERT INTO lumiere_platform.sales_workbook_proposal
        (organization_id,company_id,workbook_id,id,submitting_actor,expected_revision,source_json,payload,preview_json)
        VALUES($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
        &[&org,&company,&workbook_id,&proposal_id,&actor,&revision,&source,&payload,&result])
        .await.map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(result)
}

fn receipt_rows(
    workbook: &str,
    rows: Vec<MappedRow>,
    baseline: Vec<BoundRow>,
    metadata: &Value,
) -> Result<Vec<BoundRow>, ApiError> {
    let failure = || changed("The saved Sales workbook receipt does not match the proposal");
    let mut expected: BTreeMap<_, _> = rows
        .into_iter()
        .map(|row| (key_digest(workbook, &row.key), row))
        .collect();
    let prior: BTreeMap<_, _> = baseline
        .into_iter()
        .map(|row| (key_digest(workbook, &row.source.key), row))
        .collect();
    let mut persisted_ids = BTreeSet::new();
    let records = metadata["rows"].as_array().ok_or_else(failure)?;
    let mut result = Vec::with_capacity(records.len());
    for record in records {
        let id = record["orderId"]
            .as_str()
            .filter(|id| {
                id.parse::<u64>()
                    .is_ok_and(|value| value > 0 && value.to_string() == *id)
            })
            .filter(|id| persisted_ids.insert(id.to_string()))
            .ok_or_else(failure)?;
        let key = record["keyDigest"].as_str().ok_or_else(failure)?;
        let source = expected.remove(key).ok_or_else(failure)?;
        if record["sourceRow"] != source.source_row
            || prior.get(key).is_some_and(|row| row.order_id != id)
        {
            return Err(failure());
        }
        let status = record["status"]
            .as_str()
            .filter(|status| matches!(*status, "created" | "updated" | "unchanged"))
            .ok_or_else(failure)?;
        let binding = &metadata["bindings"][key];
        if binding["orderId"] != id {
            return Err(failure());
        }
        let field_digests: Mapping =
            serde_json::from_value(binding["fieldDigests"].clone()).map_err(|_| failure())?;
        if field_digests.keys().ne(source.values.keys()) {
            return Err(failure());
        }
        result.push(BoundRow {
            source,
            order_id: id.to_owned(),
            status: status.to_owned(),
            field_digests,
        });
    }
    if !expected.is_empty() {
        return Err(failure());
    }
    let missing = metadata["missingKeyDigests"]
        .as_array()
        .ok_or_else(failure)?;
    let mut missing_keys = BTreeSet::new();
    for key in missing {
        let key = key.as_str().ok_or_else(failure)?;
        let row = prior.get(key).ok_or_else(failure)?;
        if !missing_keys.insert(key) || !persisted_ids.insert(row.order_id.clone()) {
            return Err(failure());
        }
        result.push(BoundRow {
            status: "missing".into(),
            ..row.clone()
        });
    }
    if prior
        .values()
        .any(|row| !persisted_ids.contains(&row.order_id))
    {
        return Err(failure());
    }
    Ok(result)
}

async fn apply(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(workbook_id): Path<String>,
    Json(body): Json<Approval>,
) -> Result<Json<Value>, ApiError> {
    check_id(&workbook_id)?;
    check_id(&body.proposal_id)?;
    let context = super::scope(&state, &session, body.company_id).await?;
    let org = context.organization_id().to_string();
    let company = body.company_id.to_string();
    let actor = context.actor_identity();
    if super::rollout_guard::refusal().await.is_some() {
        return Err(ApiError::Unavailable(
            super::rollout_guard::PAUSED_MESSAGE.into(),
        ));
    }
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let (tx, binding, revision, payload, source) = loop {
        let tx = db.transaction().await.map_err(ApiError::internal)?;
        let binding = tx
            .query_opt(
                &format!(
                    "{WORKBOOK_SELECT} WHERE organization_id=$1::text::numeric
            AND company_id=$2::text::numeric AND id=$3 FOR UPDATE"
                ),
                &[&org, &company, &workbook_id],
            )
            .await
            .map_err(ApiError::internal)?
            .ok_or_else(not_found)?;
        let proposal = tx
            .query_opt(
                "SELECT expected_revision,source_json,payload,receipt_json,preview_json
            FROM lumiere_platform.sales_workbook_proposal
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
            AND workbook_id=$3 AND id=$4 AND (submitting_actor=$5 OR source_json->>'preparation'='linked_drive')",
                &[&org, &company, &workbook_id, &body.proposal_id, &actor],
            )
            .await
            .map_err(ApiError::internal)?
            .ok_or_else(not_found)?;
        let mut source: Value = proposal.get("source_json");
        preparation::require_review_access(&state, &session, body.company_id, &source).await?;
        if let Some(receipt) = proposal.get::<_, Option<Value>>("receipt_json") {
            return Ok(Json(receipt));
        }
        if proposal.get::<_, Value>("preview_json")["rows"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|row| row["state"] == "conflict"))
        {
            return Err(changed(
                "Resolve workbook conflicts and prepare another review before applying it",
            ));
        }
        let expected: i32 = proposal.get("expected_revision");
        if expected != binding.get::<_, i32>("revision") {
            return Err(changed(
                "This proposal is out of date. Review the current workbook revision.",
            ));
        }
        let revision = expected
            .checked_add(1)
            .ok_or_else(|| changed("Workbook revision limit reached"))?;
        let payload: String = proposal.get("payload");
        if source["rowKeyColumn"] != binding.get::<_, String>("row_key_column")
            || source["mapping"] != binding.get::<_, Value>("mapping_json")
        {
            return Err(changed(
                "The workbook mapping changed. Preview the source again.",
            ));
        }
        if source["preparation"] != "linked_drive" {
            break (tx, binding, revision, payload, source);
        }
        if let Some(approver) = source["sourceActor"].as_str() {
            if approver != actor {
                return Err(changed(
                    "An approval is already in progress. The original reviewer can retry it.",
                ));
            }
            break (tx, binding, revision, payload, source);
        }
        preparation::admit_approved_snapshot(
            &state,
            context.organization_id(),
            body.company_id,
            actor,
            &workbook_id,
            &body.proposal_id,
            &mut source,
            body.reviewed_workbook_sha256.as_deref(),
            &digest(&payload),
        )
        .await?;
        // Native receipt lookup is scoped to the reviewer who sent the request.
        // Persist that reviewer before any native side effect so a lost response
        // or an API restart can replay the same approval safely.
        tx.execute("UPDATE lumiere_platform.sales_workbook_proposal SET source_json=$5
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3 AND id=$4",
            &[&org,&company,&workbook_id,&body.proposal_id,&source]).await.map_err(ApiError::internal)?;
        tx.commit().await.map_err(ApiError::internal)?;
    };
    let field = |key| {
        source[key]
            .as_str()
            .ok_or_else(|| changed("The prepared workbook source is incomplete"))
    };
    let applied = apply_connected_sales_workbook(
        &state,
        &session,
        body.company_id,
        &body.proposal_id,
        &payload,
        field("fileName")?,
        field("sourceAdmissionId")?,
    )
    .await?;
    let metadata = &applied["connectedWorkbook"];
    if metadata["workbookId"] != workbook_id
        || metadata["revision"] != revision
        || metadata["sourceVersion"] != source["sourceVersion"]
    {
        return Err(changed(
            "The exact workbook result is unavailable. Retry the same approval.",
        ));
    }
    let parsed: Value = serde_json::from_str(
        payload
            .strip_prefix(CONNECTED_SALES_MARKER)
            .ok_or_else(|| changed("The saved proposal is invalid"))?,
    )
    .map_err(ApiError::internal)?;
    let rows = receipt_rows(
        &workbook_id,
        serde_json::from_value(parsed["rows"].clone()).map_err(ApiError::internal)?,
        bound_rows(&binding)?,
        metadata,
    )?;
    let storage = serde_json::to_value(&rows).map_err(ApiError::internal)?;
    let result = json!({"workbookId":workbook_id,"revision":revision,"jobId":applied["jobId"],"requestId":body.proposal_id,
        "rows":rows.iter().map(public_bound_row).collect::<Vec<_>>(),
        "sourceSha256":source["sourceSha256"],"fileName":source["fileName"],"sheetName":source["sheetName"]});
    tx.execute("UPDATE lumiere_platform.sales_workbook SET revision=$4,current_source_json=$5,current_rows_json=$6,updated_at=now()
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND id=$3",
        &[&org,&company,&workbook_id,&revision,&source,&storage]).await.map_err(ApiError::internal)?;
    tx.execute("UPDATE lumiere_platform.sales_workbook_proposal SET receipt_json=$5,source_json=$6
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND workbook_id=$3 AND id=$4",
        &[&org,&company,&workbook_id,&body.proposal_id,&result,&source]).await.map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(result))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(BASE, get(list))
        .route(
            "/import/sale-order-workbooks/:workbook_id",
            get(get_workbook),
        )
        .route("/import/sale-order-workbooks/preview", post(preview))
        .route(
            "/import/sale-order-workbooks/:workbook_id/prepare",
            post(preparation::prepare),
        )
        .route(
            "/import/sale-order-workbooks/:workbook_id/proposals/:proposal_id",
            get(load_proposal),
        )
        .route(
            "/import/sale-order-workbooks/:workbook_id/source",
            get(download_source),
        )
        .route(
            "/import/sale-order-workbooks/:workbook_id/apply",
            post(apply),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revisions_follow_the_accepted_worksheet_across_tab_reordering() {
        let saved = json!({"sheetName":"Orders","worksheetIndex":0});
        assert!(
            check_bound_sheet(&saved, &json!({"sheetName":"Orders","worksheetIndex":3})).is_ok()
        );
        assert!(
            check_bound_sheet(&saved, &json!({"sheetName":"Drafts","worksheetIndex":0})).is_err()
        );
        assert!(check_bound_sheet(&saved, &json!({"sheetName":null})).is_err());
    }

    fn mapping() -> Mapping {
        normalize_mapping(Mapping::from([
            ("Customer".into(), "partner_id".into()),
            ("Route".into(), "custom:channel".into()),
            ("Comments".into(), "__skip__".into()),
        ]))
        .unwrap()
    }

    #[test]
    fn maps_admitted_sheet_rows_and_keeps_stable_keys_across_reordering() {
        let data = inspect_csv(
            "Key,Customer,Route,Comments\n002,7,Market,Raw note\n001,7,Wholesale,Other note",
        )
        .unwrap();
        let rows = map_rows(data, "Key", &mapping(), Some("April"), &[4, 8, 11]).unwrap();
        assert_eq!(rows[0].key, "002");
        assert_eq!(rows[0].source_row, 8);
        assert_eq!(rows[1].source_row, 11);
        assert!(!rows[0].values.contains_key("Comments"));
        let base = BoundRow {
            source: rows[1].clone(),
            order_id: "52".into(),
            status: "created".into(),
            field_digests: Mapping::new(),
        };
        let review = review_rows(&rows, &[base]);
        assert_eq!(review[0]["state"], "new");
        assert_eq!(review[1]["state"], "unchanged");
        assert_eq!(review[1]["orderId"], "52");
    }

    #[test]
    fn rejects_duplicate_keys_and_missing_headers_before_native_dispatch() {
        let data = inspect_csv("Key,Customer,Route\n001,7,Market\n001,8,Wholesale").unwrap();
        assert!(map_rows(data.clone(), "Key", &mapping(), None, &[]).is_err());
        assert!(map_rows(data, "Missing", &mapping(), None, &[]).is_err());
    }

    #[test]
    fn exact_result_rows_keep_source_identity_and_refuse_changed_receipt() {
        let data = inspect_csv("Key,Customer,Route\n001,7,Wholesale").unwrap();
        let rows = map_rows(data, "Key", &mapping(), Some("April"), &[2, 10]).unwrap();
        let key = key_digest("book", "001");
        let value = json!({
            "rows":[{"keyDigest":key,"orderId":"9007199254740994","sourceRow":10,"status":"created"}],
            "bindings":{(key):{"orderId":"9007199254740994","fieldDigests":{"custom:channel":"digest03","partner_id":"digest02"}}},
            "missingKeyDigests":[]
        });
        let result = receipt_rows("book", rows.clone(), vec![], &value).unwrap();
        assert_eq!(result[0].source.source_row, 10);
        assert_eq!(result[0].order_id, "9007199254740994");
        let mut tampered = value;
        tampered["rows"][0]["sourceRow"] = json!(2);
        assert!(receipt_rows("book", rows, vec![], &tampered).is_err());
    }
}
