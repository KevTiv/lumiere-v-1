//! Original-file admission. This endpoint returns data, never a reusable grant.

use std::sync::Arc;

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::HeaderMap,
    routing::post,
    Json, Router,
};
use lumiere_file_inspection::{
    inspect_csv, prepare_csv_source, CsvDelimiter, INSPECTION_POLICY_VERSION,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    error::ApiError,
    file_extraction::{
        inspect_sales_workbook_source, inspect_xlsx, SalesWorkbookInspection, WorkbookReview,
        MAX_WORKBOOK_BYTES,
    },
    query_exec::resolve_membership_company_id,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};

fn file_name(headers: &HeaderMap) -> Result<String, ApiError> {
    let encoded = headers
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 765)
        .ok_or_else(|| ApiError::BadRequest("x-file-name is required".into()))?;
    let name = urlencoding::decode(encoded)
        .map_err(|_| ApiError::BadRequest("invalid file name".into()))?;
    if name.is_empty()
        || name.len() > 255
        || name
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
    {
        return Err(ApiError::BadRequest("invalid file name".into()));
    }
    Ok(name.into_owned())
}

async fn inspect_file(
    State(state): State<Arc<AppState>>,
    Query(query): Query<InspectionQuery>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        trusted.client(),
        organization_id,
        &session.identity_hex,
        query.company_id()?,
        "cannot inspect files for another company",
    )
    .await?;
    let file_name = file_name(&headers)?;
    let lower = file_name.to_ascii_lowercase();
    let format = lower.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    let sales_workbook = match query.workbook_review.as_deref() {
        Some("sale_order") if matches!(format, "xlsx" | "xlsm") => true,
        None if query.reviewed_workbook_sha256.is_none() && query.worksheet_index.is_none() => {
            false
        }
        _ => {
            return Err(ApiError::BadRequest(
                "invalid workbook review request".into(),
            ))
        }
    };
    let (
        csv_text,
        format,
        sheet_name,
        source_sha256,
        policy_version,
        inspected,
        delimiter,
        encoding,
        workbook_review,
    ) = if format == "xlsx" || (format == "xlsm" && sales_workbook) {
        if query.csv_delimiter.is_some() {
            return Err(ApiError::BadRequest(
                "a CSV delimiter only applies to .csv files".into(),
            ));
        }
        let extracted = if sales_workbook {
            match inspect_sales_workbook_source(&bytes, format, query.worksheet_index).await? {
                SalesWorkbookInspection::Workbook(extracted) => extracted,
                SalesWorkbookInspection::Selection(choice)
                    if query.reviewed_workbook_sha256.is_none() =>
                {
                    return Ok(Json(json!({
                        "worksheetNames": choice.worksheet_names, "sourceSha256": choice.source_sha256,
                        "policyVersion": choice.policy_version, "format": format,
                        "companyId": company_id.to_string(),
                    })));
                }
                _ => {
                    return Err(ApiError::Conflict(
                        "select a worksheet to confirm its review".into(),
                    ))
                }
            }
        } else {
            inspect_xlsx(&bytes).await?
        };
        let inspected = inspect_csv(&extracted.csv_text)
            .map_err(|error| ApiError::BadRequest(error.to_string()))?;
        (
            extracted.csv_text,
            format,
            Some(extracted.sheet_name),
            extracted.source_sha256,
            extracted.policy_version,
            inspected,
            None,
            None,
            extracted.workbook_review,
        )
    } else if lower.ends_with(".csv") {
        let prepared = prepare_csv_source(&bytes, query.csv_delimiter)
            .map_err(|error| ApiError::BadRequest(error.to_string()))?;
        (
            prepared.csv_text.into_owned(),
            "csv",
            None,
            prepared.source_sha256,
            INSPECTION_POLICY_VERSION.to_owned(),
            prepared.inspected,
            Some(prepared.delimiter),
            Some(prepared.encoding),
            None,
        )
    } else {
        return Err(ApiError::BadRequest("choose a .csv or .xlsx file".into()));
    };
    let review_digest = workbook_review
        .as_ref()
        .map(|review| {
            workbook_review_digest(
                (query.worksheet_index, sheet_name.as_deref()),
                format,
                &source_sha256,
                &policy_version,
                &inspected.dataset_sha256,
                review,
            )
        })
        .transpose()?;
    let admit = workbook_ready(
        workbook_review.as_ref(),
        review_digest.as_deref(),
        query.reviewed_workbook_sha256.as_deref(),
    )?;
    let admission_id = if admit {
        Some(
            crate::import_admissions::record_source_admission(
                &state.config.document_blob_store,
                organization_id,
                company_id,
                &session.identity_hex,
                &bytes,
                format,
                &inspected.dataset_sha256,
                &policy_version,
                query.worksheet_index,
                sheet_name.as_deref(),
                review_digest.as_deref(),
            )
            .await?,
        )
    } else {
        None
    };
    // Each later apply independently inspects the final CSV body and rechecks
    // scope/permissions; this response cannot authorize different bytes or actions.
    let mut response = json!({"csvText":csv_text,"headers":inspected.headers,"rows":inspected.rows,
        "format":format,"sheetName":sheet_name,"sourceDelimiter":delimiter,"sourceEncoding":encoding,
        "sourceSha256":source_sha256,
        "policyVersion":policy_version,"datasetSha256":inspected.dataset_sha256,
        "inspection":inspected.report,"organizationId":organization_id.to_string(),
        "companyId":company_id.to_string()});
    if let Some(id) = admission_id {
        response["sourceAdmissionId"] = json!(id);
    }
    if let Some(review) = workbook_review {
        response["workbookReview"] = json!(review);
        response["worksheetIndex"] = json!(query.worksheet_index);
        response["workbookReviewSha256"] = json!(review_digest);
    }
    Ok(Json(response))
}

pub(super) fn workbook_review_digest(
    selection: (Option<usize>, Option<&str>),
    format: &str,
    source_sha256: &str,
    policy_version: &str,
    dataset_sha256: &str,
    review: &WorkbookReview,
) -> Result<String, ApiError> {
    let identity = (
        "sale_order",
        selection,
        format,
        source_sha256,
        policy_version,
        dataset_sha256,
        review,
    );
    let bytes = serde_json::to_vec(&identity).map_err(ApiError::internal)?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

/// No admission is issued for the initial review or a workbook containing VBA.
/// Confirmation binds all formula evidence, original bytes and normalized rows.
fn workbook_ready(
    review: Option<&WorkbookReview>,
    digest: Option<&str>,
    confirmed: Option<&str>,
) -> Result<bool, ApiError> {
    match (review, confirmed) {
        (None, None) => Ok(true),
        (Some(_), None) => Ok(false),
        (Some(review), Some(value)) if !review.contains_vba && digest == Some(value) => Ok(true),
        _ => Err(ApiError::Conflict(
            "workbook review does not match an eligible source".into(),
        )),
    }
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/import/inspect-file", post(inspect_file))
        .layer(DefaultBodyLimit::max(MAX_WORKBOOK_BYTES))
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InspectionQuery {
    company_id: Option<String>,
    csv_delimiter: Option<CsvDelimiter>,
    worksheet_index: Option<usize>,
    workbook_review: Option<String>,
    reviewed_workbook_sha256: Option<String>,
}

impl InspectionQuery {
    fn company_id(&self) -> Result<Option<u64>, ApiError> {
        self.company_id
            .as_deref()
            .map(|raw| {
                raw.parse::<u64>()
                    .ok()
                    .filter(|id| *id > 0 && id.to_string() == raw)
                    .ok_or_else(|| ApiError::BadRequest("invalid companyId".into()))
            })
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn original_file_inspection_requires_an_authenticated_session_before_body_work() {
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;
        use tower_cookies::CookieManagerLayer;
        let app = router()
            .layer(CookieManagerLayer::new())
            .with_state(Arc::new(AppState::new(
                crate::session::test_support::test_config(Some("authority-token")),
            )));
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/import/inspect-file?companyId=42")
                    .header("x-file-name", "book.xlsx")
                    .body(Body::from(vec![0u8; MAX_WORKBOOK_BYTES + 1]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn workbook_confirmation_is_bound_to_source_dataset_and_complete_review() {
        let mut review = WorkbookReview {
            formulas: vec![],
            contains_vba: false,
        };
        let digest = workbook_review_digest(
            (None, Some("Sheet")),
            "xlsm",
            "source",
            "policy",
            "dataset",
            &review,
        )
        .unwrap();
        assert!(!workbook_ready(Some(&review), Some(&digest), None).unwrap());
        assert!(workbook_ready(Some(&review), Some(&digest), Some(&digest)).unwrap());
        let changed = workbook_review_digest(
            (None, Some("Sheet")),
            "xlsm",
            "changed",
            "policy",
            "dataset",
            &review,
        )
        .unwrap();
        assert!(workbook_ready(Some(&review), Some(&changed), Some(&digest)).is_err());
        assert!(workbook_ready(None, None, Some(&digest)).is_err());
        review.contains_vba = true;
        assert!(workbook_ready(Some(&review), Some(&digest), Some(&digest)).is_err());
    }

    #[test]
    fn requested_company_ids_are_canonical_and_bounded() {
        for value in ["0", "-1", "01", "18446744073709551616"] {
            assert!(InspectionQuery {
                company_id: Some(value.into()),
                ..InspectionQuery::default()
            }
            .company_id()
            .is_err());
        }
        assert_eq!(
            InspectionQuery {
                company_id: Some("42".into()),
                ..InspectionQuery::default()
            }
            .company_id()
            .unwrap(),
            Some(42)
        );
    }

    #[test]
    fn uploaded_names_are_bounded_metadata_never_paths() {
        let mut headers = HeaderMap::new();
        assert!(file_name(&headers).is_err());
        for value in ["..%2Fsecret.xlsx", "bad%00.csv", "bad%5Cfile.xlsx"] {
            headers.insert("x-file-name", value.parse().unwrap());
            assert!(file_name(&headers).is_err());
        }
        headers.insert("x-file-name", "Farm%20ledger.xlsx".parse().unwrap());
        assert_eq!(file_name(&headers).unwrap(), "Farm ledger.xlsx");
    }
}
