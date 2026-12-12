//! Prepare a review of the exact bound Drive source. Source admission is deferred
//! until a reviewer approves the immutable proposal and its worksheet evidence.

use super::*;
use crate::{
    document_blob_store as blobs,
    file_extraction::{
        inspect_sales_workbook_source, ExtractedWorkbook, SalesWorkbookInspection,
        MAX_WORKBOOK_BYTES,
    },
    routes::{
        documents::workbook_remote::pull_bound_snapshot, import_inspection::workbook_review_digest,
    },
};

pub(super) async fn prepare(
    State(state): State<Arc<AppState>>,
    Path(workbook_id): Path<String>,
    Query(query): Query<super::super::Scope>,
    session: OrgSession,
) -> Result<Json<Value>, ApiError> {
    prepare_latest(&state, &session, query.company_id, &workbook_id, None)
        .await
        .map(Json)
}

pub(crate) async fn prepare_latest(
    state: &AppState,
    session: &OrgSession,
    company: u64,
    workbook_id: &str,
    grant_lease: Option<&str>,
) -> Result<Value, ApiError> {
    let (revision, document, snapshot) =
        pull_bound_snapshot(state, session, company, workbook_id, grant_lease).await?;
    prepare_snapshot(
        state,
        session,
        company,
        workbook_id,
        revision,
        document,
        &snapshot.name,
        &snapshot.bytes,
        grant_lease,
    )
    .await
}

pub(super) fn linked_proposal_id(
    org: &str,
    company: &str,
    workbook_id: &str,
    revision: i32,
    source: &Value,
) -> String {
    digest(format!(
        "drive-workbook-review-v1\n{org}\n{company}\n{workbook_id}\n{revision}\n{}",
        source["sourceSha256"]
    ))[..32]
        .to_owned()
}

fn draft_key(org: u64, company: u64, workbook_id: &str, sha: &str) -> String {
    let id = digest(format!(
        "drive-workbook-draft-v1\n{org}\n{company}\n{workbook_id}\n{sha}"
    ));
    format!("org-{org}/workbook-drafts/{}.bin", &id[..32])
}

async fn inspect_sheet(
    bytes: &[u8],
    sheet: &str,
) -> Result<(ExtractedWorkbook, Option<usize>), ApiError> {
    let (workbook, index) = match inspect_sales_workbook_source(bytes, "xlsx", None).await? {
        SalesWorkbookInspection::Workbook(workbook) => (workbook, None),
        SalesWorkbookInspection::Selection(choice) => {
            let index = choice
                .worksheet_names
                .iter()
                .position(|name| name == sheet)
                .ok_or_else(|| changed("The worksheet recorded for this workbook is missing"))?;
            (
                inspect_sales_workbook(bytes, "xlsx", Some(index)).await?,
                Some(index),
            )
        }
    };
    if workbook.sheet_name != sheet {
        return Err(changed(
            "The worksheet recorded for this workbook is missing",
        ));
    }
    Ok((workbook, index))
}

fn review_evidence(
    extracted: &ExtractedWorkbook,
    inspected: &InspectedCsv,
    index: Option<usize>,
) -> Result<Option<String>, ApiError> {
    extracted
        .workbook_review
        .as_ref()
        .map(|review| {
            if review.contains_vba {
                return Err(bad("A macro-bearing source requires manual review"));
            }
            workbook_review_digest(
                (index, Some(&extracted.sheet_name)),
                "xlsx",
                &extracted.source_sha256,
                &extracted.policy_version,
                &inspected.dataset_sha256,
                review,
            )
        })
        .transpose()
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn prepare_snapshot(
    state: &AppState,
    session: &OrgSession,
    company: u64,
    workbook_id: &str,
    revision: i32,
    document: u64,
    name: &str,
    bytes: &[u8],
    grant_lease: Option<&str>,
) -> Result<Value, ApiError> {
    if !file_name(name) {
        return Err(bad("The original workbook has an invalid file name"));
    }
    let book = authorized_workbook(state, &session.session, company, workbook_id).await?;
    if book["revision"] != revision {
        return Err(changed("The workbook revision changed during the pull"));
    }
    let context = super::super::scope(state, &session.session, company).await?;
    let org = context.organization_id();
    let sha = digest(bytes);
    let mut result = json!({"organizationId":org.to_string(), "companyId":company.to_string(),
        "workbookId":workbook_id, "expectedRevision":revision, "sourceSha256":sha, "status":"unchanged"});
    if book["sourceSha256"] == sha {
        return Ok(result);
    }
    let sheet = book["sheetName"]
        .as_str()
        .ok_or_else(|| changed("The approved workbook has no recorded worksheet"))?;
    let (extracted, index) = inspect_sheet(bytes, sheet).await?;
    let inspected = inspect_csv(&extracted.csv_text).map_err(|error| bad(&error.to_string()))?;
    let evidence = review_evidence(&extracted, &inspected, index)?;
    blobs::put_immutable(
        &state.config.document_blob_store,
        &draft_key(org, company, workbook_id, &sha),
        bytes,
        "application/octet-stream",
    )
    .await?;
    let source = json!({
        "preparation":"linked_drive", "documentId":document.to_string(), "sourceSha256":sha, "fileName":name,
        "sheetName":sheet, "worksheetIndex":index, "format":"xlsx",
        "sourceVersion":format!("0:0:{sha}"), "workbookReview":extracted.workbook_review,
        "workbookReviewSha256":evidence,
    });
    let body = Preview {
        company_id: company,
        workbook_id: Some(workbook_id.to_owned()),
        expected_revision: revision,
        name: None,
        file_name: name.to_owned(),
        source_admission_id: String::new(),
        row_key_column: book["rowKeyColumn"]
            .as_str()
            .ok_or_else(|| changed("Missing workbook key column"))?
            .to_owned(),
        mapping: serde_json::from_value(book["mapping"].clone()).map_err(ApiError::internal)?,
    };
    result["proposal"] = save_proposal(
        &context,
        body,
        inspected,
        source,
        &extracted.source_rows,
        grant_lease,
    )
    .await?;
    result["status"] = json!("prepared");
    Ok(result)
}

pub(super) async fn require_review_access(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    source: &Value,
) -> Result<(), ApiError> {
    if source["preparation"] == "linked_drive" {
        let document = source["documentId"].as_str().ok_or_else(not_found)?;
        require_review_document(state, session, company, document).await?;
    }
    Ok(())
}

pub(in crate::routes::import_reviews) async fn require_review_document(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    document: &str,
) -> Result<(), ApiError> {
    let id = document
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(not_found)?;
    crate::routes::documents::workbook_remote::require_document(state, session, company, id)
        .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn admit_approved_snapshot(
    state: &AppState,
    org: u64,
    company: u64,
    actor: &str,
    workbook_id: &str,
    proposal_id: &str,
    source: &mut Value,
    acknowledged: Option<&str>,
    payload_sha256: &str,
) -> Result<(), ApiError> {
    let mismatch = || changed("The workbook evidence changed. Review the exact saved proposal.");
    let sha = source["sourceSha256"].as_str().ok_or_else(mismatch)?;
    let bytes = blobs::read(
        &state.config.document_blob_store,
        &draft_key(org, company, workbook_id, sha),
        MAX_WORKBOOK_BYTES as u64,
    )
    .await?
    .ok_or_else(mismatch)?;
    if digest(&bytes) != sha {
        return Err(mismatch());
    }
    let sheet = source["sheetName"].as_str().ok_or_else(mismatch)?;
    let (extracted, index) = inspect_sheet(&bytes, sheet).await?;
    let inspected = inspect_csv(&extracted.csv_text).map_err(|error| bad(&error.to_string()))?;
    let evidence = review_evidence(&extracted, &inspected, index)?;
    if source["worksheetIndex"] != json!(index)
        || source["workbookReviewSha256"] != json!(evidence)
        || evidence.as_deref() != acknowledged
    {
        return Err(changed(
            "Review and confirm the saved worksheet evidence before applying this proposal",
        ));
    }
    let admission = crate::import_admissions::record_workbook_approval_admission(
        &state.config.document_blob_store,
        org,
        company,
        actor,
        &bytes,
        "xlsx",
        &inspected.dataset_sha256,
        &extracted.policy_version,
        index,
        Some(sheet),
        evidence.as_deref(),
        proposal_id,
        payload_sha256,
    )
    .await?;
    source["sourceActor"] = json!(actor);
    source["sourceAdmissionId"] = json!(admission);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn rich_remote_revision_uses_saved_sheet_name_and_reproducible_evidence() {
        let bytes = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/sales-formula-sheets.xlsx"
        ));
        assert!(inspect_sheet(bytes, "Removed sheet").await.is_err());
        let (sheet, position) = inspect_sheet(bytes, "Orders").await.unwrap();
        assert_eq!(position, Some(1));
        assert_eq!(sheet.source_rows, [3, 8]);
        let inspected = inspect_csv(&sheet.csv_text).unwrap();
        let evidence = review_evidence(&sheet, &inspected, position)
            .unwrap()
            .unwrap();
        let (again, position) = inspect_sheet(bytes, "Orders").await.unwrap();
        assert_eq!(
            review_evidence(&again, &inspected, position).unwrap(),
            Some(evidence)
        );
    }

    #[test]
    fn scoped_review_identity_survives_restarts_and_changes_with_the_revision() {
        let input = json!({"sourceSha256":digest("new bytes"), "fileName":"sales.xlsx"});
        let first = linked_proposal_id("1", "2", "register", 3, &input);
        let same_bytes = json!({"sourceSha256":digest("new bytes"), "fileName":"renamed.xlsx"});
        assert_eq!(
            first,
            linked_proposal_id("1", "2", "register", 3, &same_bytes)
        );
        assert_ne!(first, linked_proposal_id("1", "2", "register", 4, &input));
        assert_ne!(first, linked_proposal_id("1", "3", "register", 3, &input));
        assert_ne!(first, linked_proposal_id("1", "2", "another", 3, &input));
        assert_ne!(
            first,
            linked_proposal_id(
                "1",
                "2",
                "register",
                3,
                &json!({"sourceSha256":digest("different")})
            )
        );
    }
}
