//! Private immutable source receipts. Admission is provenance, never authority.

use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    document_blob_store::{self as storage, DocumentBlobStoreConfig},
    error::ApiError,
    file_extraction::{MAX_WORKBOOK_BYTES, SALES_WORKBOOK_POLICY_VERSION, XLSX_POLICY_VERSION},
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SourceAdmission {
    organization_id: u64,
    company_id: u64,
    actor: String,
    pub(crate) source_sha256: String,
    source_size: usize,
    pub(crate) dataset_sha256: String,
    pub(crate) format: String,
    #[serde(default)]
    pub(crate) worksheet_index: Option<usize>,
    #[serde(default)]
    pub(crate) sheet_name: Option<String>,
    #[serde(default)]
    reviewed_workbook_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workbook_approval: Option<WorkbookApproval>,
    pub(crate) policy_version: String,
    content_policy_version: String,
    instruction_trust: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkbookApproval {
    proposal_id: String,
    payload_sha256: String,
}

fn keys(org: u64, id: &str) -> Result<(String, String), ApiError> {
    if org == 0
        || id.len() != 32
        || !id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(ApiError::BadRequest(
            "invalid source admission identity".into(),
        ));
    }
    let base = format!("org-{org}/import-admissions/{id}");
    Ok((format!("{base}.bin"), format!("{base}.meta.json")))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn record_source_admission(
    store: &DocumentBlobStoreConfig,
    org: u64,
    company: u64,
    actor: &str,
    bytes: &[u8],
    format: &str,
    dataset_sha256: &str,
    policy_version: &str,
    worksheet_index: Option<usize>,
    sheet_name: Option<&str>,
    reviewed_workbook_sha256: Option<&str>,
) -> Result<String, ApiError> {
    let receipt = source_receipt(
        org,
        company,
        actor,
        bytes,
        format,
        dataset_sha256,
        policy_version,
        worksheet_index,
        sheet_name,
        reviewed_workbook_sha256,
        None,
    )?;
    let mut random = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut random);
    persist_receipt(store, bytes, receipt, hex::encode(random)).await
}

/// Admit the snapshot approved by the reviewer for exactly this Sales proposal.
/// Repeating the approval can reuse the same receipt and native request.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn record_workbook_approval_admission(
    store: &DocumentBlobStoreConfig,
    org: u64,
    company: u64,
    actor: &str,
    bytes: &[u8],
    format: &str,
    dataset_sha256: &str,
    policy_version: &str,
    worksheet_index: Option<usize>,
    sheet_name: Option<&str>,
    reviewed_workbook_sha256: Option<&str>,
    proposal_id: &str,
    payload_sha256: &str,
) -> Result<String, ApiError> {
    let receipt = source_receipt(
        org,
        company,
        actor,
        bytes,
        format,
        dataset_sha256,
        policy_version,
        worksheet_index,
        sheet_name,
        reviewed_workbook_sha256,
        Some(WorkbookApproval {
            proposal_id: proposal_id.into(),
            payload_sha256: payload_sha256.into(),
        }),
    )?;
    let encoded = serde_json::to_vec(&receipt).map_err(ApiError::internal)?;
    let mut hash = Sha256::new();
    hash.update(b"workbook-review-admission-v1\n");
    hash.update(encoded);
    persist_receipt(store, bytes, receipt, hex::encode(&hash.finalize()[..16])).await
}

#[allow(clippy::too_many_arguments)]
fn source_receipt(
    org: u64,
    company: u64,
    actor: &str,
    bytes: &[u8],
    format: &str,
    dataset_sha256: &str,
    policy_version: &str,
    worksheet_index: Option<usize>,
    sheet_name: Option<&str>,
    reviewed_workbook_sha256: Option<&str>,
    workbook_approval: Option<WorkbookApproval>,
) -> Result<SourceAdmission, ApiError> {
    if bytes.is_empty() || bytes.len() > MAX_WORKBOOK_BYTES || org == 0 || company == 0 {
        return Err(ApiError::BadRequest("invalid source admission".into()));
    }
    let receipt = SourceAdmission {
        organization_id: org,
        company_id: company,
        actor: actor.into(),
        source_sha256: hex::encode(Sha256::digest(bytes)),
        source_size: bytes.len(),
        dataset_sha256: dataset_sha256.into(),
        format: format.into(),
        worksheet_index,
        sheet_name: sheet_name.map(str::to_owned),
        reviewed_workbook_sha256: reviewed_workbook_sha256.map(str::to_owned),
        workbook_approval,
        policy_version: policy_version.into(),
        content_policy_version: lumiere_file_inspection::INSPECTION_POLICY_VERSION.into(),
        instruction_trust: "untrusted".into(),
    };
    validate_scope(&receipt, org, company, actor)?;
    Ok(receipt)
}

async fn persist_receipt(
    store: &DocumentBlobStoreConfig,
    bytes: &[u8],
    receipt: SourceAdmission,
    id: String,
) -> Result<String, ApiError> {
    let (data_key, meta_key) = keys(receipt.organization_id, &id)?;
    let metadata = serde_json::to_vec(&receipt).map_err(ApiError::internal)?;
    // Only this metadata makes the source resolvable. A failed second write can
    // leave a private orphan, never an admitted or public file.
    storage::put_immutable(store, &data_key, bytes, "application/octet-stream").await?;
    storage::put_immutable(store, &meta_key, &metadata, "application/json").await?;
    Ok(id)
}

fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn validate_scope(
    receipt: &SourceAdmission,
    org: u64,
    company: u64,
    actor: &str,
) -> Result<(), ApiError> {
    if receipt.organization_id != org || receipt.company_id != company || receipt.actor != actor {
        return Err(ApiError::Forbidden(
            "source admission does not belong to this import scope".into(),
        ));
    }
    let expected_policy = match receipt.format.as_str() {
        "csv" => lumiere_file_inspection::INSPECTION_POLICY_VERSION,
        "xlsx" | "xlsm" if receipt.policy_version == SALES_WORKBOOK_POLICY_VERSION => {
            SALES_WORKBOOK_POLICY_VERSION
        }
        "xlsx" => XLSX_POLICY_VERSION,
        _ => {
            return Err(ApiError::Conflict(
                "source admission format is unsupported".into(),
            ))
        }
    };
    if receipt
        .worksheet_index
        .is_some_and(|index| index >= 24 || receipt.policy_version != SALES_WORKBOOK_POLICY_VERSION)
        || (receipt.policy_version == SALES_WORKBOOK_POLICY_VERSION)
            != receipt.reviewed_workbook_sha256.is_some()
        || receipt
            .reviewed_workbook_sha256
            .as_ref()
            .is_some_and(|digest| {
                digest.len() != 64
                    || !digest
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
        || receipt.policy_version != expected_policy
        || receipt.workbook_approval.as_ref().is_some_and(|approval| {
            !is_hex(&approval.proposal_id, 32) || !is_hex(&approval.payload_sha256, 64)
        })
        || receipt.content_policy_version != lumiere_file_inspection::INSPECTION_POLICY_VERSION
        || receipt.instruction_trust != "untrusted"
        || receipt.source_size == 0
        || receipt.source_size > MAX_WORKBOOK_BYTES
        || ![&receipt.source_sha256, &receipt.dataset_sha256]
            .iter()
            .all(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    {
        return Err(ApiError::Conflict(
            "source admission policy changed; inspect the source again".into(),
        ));
    }
    Ok(())
}

pub(crate) async fn read_admitted_source(
    store: &DocumentBlobStoreConfig,
    organization_id: u64,
    company_id: u64,
    actor: &str,
    admission_id: &str,
) -> Result<(SourceAdmission, Vec<u8>), ApiError> {
    let (data_key, meta_key) = keys(organization_id, admission_id)?;
    let metadata = storage::read(store, &meta_key, 4096)
        .await?
        .ok_or_else(|| {
            ApiError::Conflict("source admission is unavailable; inspect again".into())
        })?;
    let receipt: SourceAdmission = serde_json::from_slice(&metadata)
        .map_err(|_| ApiError::Conflict("source admission is invalid".into()))?;
    validate_scope(&receipt, organization_id, company_id, actor)?;
    let bytes = storage::read(store, &data_key, MAX_WORKBOOK_BYTES as u64)
        .await?
        .ok_or_else(|| ApiError::Conflict("admitted source bytes are unavailable".into()))?;
    if bytes.len() != receipt.source_size
        || hex::encode(Sha256::digest(&bytes)) != receipt.source_sha256
    {
        return Err(ApiError::Conflict(
            "admitted source identity changed".into(),
        ));
    }
    Ok((receipt, bytes))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn verify_import_source(
    store: &DocumentBlobStoreConfig,
    organization_id: u64,
    company_id: u64,
    actor: &str,
    admission_id: &str,
    request_id: &str,
    entity: &str,
    final_content_sha256: &str,
) -> Result<Value, ApiError> {
    let (receipt, _) =
        read_admitted_source(store, organization_id, company_id, actor, admission_id).await?;
    if receipt.policy_version == SALES_WORKBOOK_POLICY_VERSION && entity != "sale_order" {
        return Err(ApiError::Conflict(
            "workbook review applies only to sale orders".into(),
        ));
    }
    if receipt.workbook_approval.as_ref().is_some_and(|approval| {
        entity != "sale_order"
            || request_id != approval.proposal_id
            || final_content_sha256 != approval.payload_sha256
    }) {
        return Err(ApiError::Conflict(
            "workbook approval does not match the prepared Sales proposal".into(),
        ));
    }
    let mut audit = json!({"organizationId":organization_id.to_string(),"companyId":company_id.to_string(),
        "actor":actor,"sourceAdmissionId":admission_id,"sourceSha256":receipt.source_sha256,
        "sourceDatasetSha256":receipt.dataset_sha256,"sourcePolicyVersion":receipt.policy_version,
        "contentPolicyVersion":receipt.content_policy_version,"instructionTrust":"untrusted",
        "derivation":"user_prepared_derivative","finalContentSha256":final_content_sha256,
        "requestId":request_id,"entity":entity});
    if let Some(review_digest) = receipt.reviewed_workbook_sha256 {
        audit["reviewedWorkbookSha256"] = json!(review_digest);
        audit["worksheet"] = json!(receipt.sheet_name);
    }
    let digest = hex::encode(Sha256::digest(format!(
        "import-preparation-v1:{organization_id}:{company_id}:{actor}:{request_id}"
    )));
    let key = format!(
        "org-{organization_id}/import-preparations/{}.meta.json",
        &digest[..32]
    );
    storage::put_immutable(
        store,
        &key,
        &serde_json::to_vec(&audit).map_err(ApiError::internal)?,
        "application/json",
    )
    .await?;
    Ok(audit)
}

/// Read the immutable source-to-submission binding after an exact native import
/// receipt has been authorized. This does not authorize access to file bytes or
/// establish an original row/review revision. `actor` is the importing principal
/// retained by that receipt, not an identity supplied by the history caller.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn read_import_source_binding(
    store: &DocumentBlobStoreConfig,
    organization_id: u64,
    company_id: u64,
    actor: &str,
    request_id: &str,
    entity: &str,
    final_content_sha256: &str,
) -> Result<Option<Value>, ApiError> {
    let hex = |value: &str, length: usize| {
        value.len() == length
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    };
    if organization_id == 0
        || company_id == 0
        || actor.is_empty()
        || !hex(request_id, 32)
        || !hex(final_content_sha256, 64)
    {
        return Err(ApiError::BadRequest(
            "invalid recorded import source identity".into(),
        ));
    }
    let digest = hex::encode(Sha256::digest(format!(
        "import-preparation-v1:{organization_id}:{company_id}:{actor}:{request_id}"
    )));
    let key = format!(
        "org-{organization_id}/import-preparations/{}.meta.json",
        &digest[..32]
    );
    let Some(bytes) = storage::read(store, &key, 4096).await? else {
        return Ok(None);
    };
    let binding: Value = serde_json::from_slice(&bytes)
        .map_err(|_| ApiError::Conflict("recorded import source is invalid".into()))?;
    if binding.get("organizationId").and_then(Value::as_str)
        != Some(organization_id.to_string().as_str())
        || binding.get("companyId").and_then(Value::as_str) != Some(company_id.to_string().as_str())
        || binding.get("actor").and_then(Value::as_str) != Some(actor)
        || binding.get("requestId").and_then(Value::as_str) != Some(request_id)
        || binding.get("entity").and_then(Value::as_str) != Some(entity)
        || binding.get("finalContentSha256").and_then(Value::as_str) != Some(final_content_sha256)
        || binding.get("derivation").and_then(Value::as_str) != Some("user_prepared_derivative")
    {
        return Err(ApiError::Conflict(
            "recorded import source does not match its native receipt".into(),
        ));
    }
    let admission_id = binding
        .get("sourceAdmissionId")
        .and_then(Value::as_str)
        .filter(|value| hex(value, 32))
        .ok_or_else(|| ApiError::Conflict("recorded source admission is invalid".into()))?;
    let (_, metadata_key) = keys(organization_id, admission_id)?;
    let Some(metadata) = storage::read(store, &metadata_key, 4096).await? else {
        return Ok(None);
    };
    let source: SourceAdmission = serde_json::from_slice(&metadata)
        .map_err(|_| ApiError::Conflict("recorded source admission is invalid".into()))?;
    // Historical inspection verifies the retained relationship, not today's
    // re-import policy. It does not relabel a derivative's row as an original row.
    if source.organization_id != organization_id
        || source.company_id != company_id
        || source.actor != actor
        || !hex(&source.source_sha256, 64)
        || binding.get("sourceSha256").and_then(Value::as_str)
            != Some(source.source_sha256.as_str())
        || binding.get("sourceDatasetSha256").and_then(Value::as_str)
            != Some(source.dataset_sha256.as_str())
        || binding.get("sourcePolicyVersion").and_then(Value::as_str)
            != Some(source.policy_version.as_str())
    {
        return Err(ApiError::Conflict(
            "recorded source admission scope or identity changed".into(),
        ));
    }
    Ok(Some(
        json!({"sourceAdmissionId":admission_id,"sourceSha256":source.source_sha256,
        "sourceRelationship":"user_prepared_derivative"}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn workbook_approval_admission_is_reusable_only_for_the_exact_review() {
        let root =
            std::env::temp_dir().join(format!("workbook-approval-{}", rand::random::<u64>()));
        let store = DocumentBlobStoreConfig::Local { root: root.clone() };
        let proposal = "ab".repeat(16);
        let payload = "cd".repeat(32);
        let review = "ef".repeat(32);
        let dataset = "01".repeat(32);
        let admit = || {
            record_workbook_approval_admission(
                &store,
                7,
                42,
                "reviewer",
                b"approved snapshot",
                "xlsx",
                &dataset,
                SALES_WORKBOOK_POLICY_VERSION,
                Some(0),
                Some("Sales"),
                Some(&review),
                &proposal,
                &payload,
            )
        };
        let id = admit().await.unwrap();
        assert_eq!(id, admit().await.unwrap());
        let verify = |actor, company, request, entity, hash| {
            verify_import_source(&store, 7, company, actor, &id, request, entity, hash)
        };
        assert!(verify("reviewer", 42, &proposal, "sale_order", &payload)
            .await
            .is_ok());
        assert!(verify("reviewer", 42, "other", "sale_order", &payload)
            .await
            .is_err());
        assert!(verify("reviewer", 42, &proposal, "sale_order", &review)
            .await
            .is_err());
        assert!(verify("other", 42, &proposal, "sale_order", &payload)
            .await
            .is_err());
        assert!(verify("reviewer", 41, &proposal, "sale_order", &payload)
            .await
            .is_err());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[tokio::test]
    async fn history_source_binding_requires_exact_native_submission_and_original_admission() {
        let root =
            std::env::temp_dir().join(format!("history-admission-test-{}", rand::random::<u64>()));
        let store = DocumentBlobStoreConfig::Local { root: root.clone() };
        let original = "Original source bytes";
        let content = "name\nPrepared derivative\n";
        let hash = hex::encode(Sha256::digest(content));
        let actor = "ab".repeat(32);
        let request = "cd".repeat(16);
        let id = record_source_admission(
            &store,
            7,
            42,
            &actor,
            original.as_bytes(),
            "csv",
            &"f".repeat(64),
            lumiere_file_inspection::INSPECTION_POLICY_VERSION,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        verify_import_source(&store, 7, 42, &actor, &id, &request, "product", &hash)
            .await
            .unwrap();
        let source = read_import_source_binding(&store, 7, 42, &actor, &request, "product", &hash)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(source["sourceAdmissionId"], id);
        assert_eq!(
            source["sourceSha256"],
            hex::encode(Sha256::digest(original))
        );
        assert_eq!(source["sourceRelationship"], "user_prepared_derivative");
        assert!(
            read_import_source_binding(&store, 7, 42, &actor, &request, "contact", &hash)
                .await
                .is_err()
        );
        assert!(read_import_source_binding(
            &store,
            7,
            42,
            &actor,
            &request,
            "product",
            &"e".repeat(64)
        )
        .await
        .is_err());
        assert!(
            read_import_source_binding(&store, 8, 42, &actor, &request, "product", &hash)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            read_import_source_binding(&store, 7, 43, &actor, &request, "product", &hash)
                .await
                .unwrap()
                .is_none()
        );
        assert!(read_import_source_binding(
            &store,
            7,
            42,
            &"de".repeat(32),
            &request,
            "product",
            &hash
        )
        .await
        .unwrap()
        .is_none());
        let (_, key) = keys(7, &id).unwrap();
        tokio::fs::remove_file(root.join(key)).await.unwrap();
        assert!(
            read_import_source_binding(&store, 7, 42, &actor, &request, "product", &hash)
                .await
                .unwrap()
                .is_none()
        );
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[tokio::test]
    async fn admission_binds_bytes_scope_policy_and_exact_preparation() {
        let root = std::env::temp_dir().join(format!("admission-test-{}", rand::random::<u64>()));
        let store = DocumentBlobStoreConfig::Local { root: root.clone() };
        let csv = "name\nAcme\n";
        let inspected = lumiere_file_inspection::inspect_csv(csv).unwrap();
        let id = record_source_admission(
            &store,
            7,
            42,
            "actor",
            csv.as_bytes(),
            "csv",
            &inspected.dataset_sha256,
            lumiere_file_inspection::INSPECTION_POLICY_VERSION,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let hash = &inspected.content_sha256;
        let audit = verify_import_source(&store, 7, 42, "actor", &id, "request", "product", hash)
            .await
            .unwrap();
        assert_eq!(audit["instructionTrust"], "untrusted");
        assert!(
            verify_import_source(&store, 7, 43, "actor", &id, "request", "product", hash)
                .await
                .is_err()
        );
        assert!(
            verify_import_source(&store, 7, 42, "other", &id, "request", "product", hash)
                .await
                .is_err()
        );
        assert!(
            verify_import_source(&store, 8, 42, "actor", &id, "request", "product", hash)
                .await
                .is_err()
        );
        assert!(verify_import_source(
            &store,
            7,
            42,
            "actor",
            &id,
            "request",
            "product",
            &"b".repeat(64)
        )
        .await
        .is_err());
        let (data_key, meta_key) = keys(7, &id).unwrap();
        tokio::fs::write(root.join(&data_key), b"substituted")
            .await
            .unwrap();
        assert!(verify_import_source(
            &store,
            7,
            42,
            "actor",
            &id,
            "other-request",
            "product",
            hash
        )
        .await
        .is_err());
        tokio::fs::write(root.join(data_key), csv).await.unwrap();
        let mut receipt: SourceAdmission =
            serde_json::from_slice(&tokio::fs::read(root.join(&meta_key)).await.unwrap()).unwrap();
        receipt.policy_version = "stale-policy".into();
        tokio::fs::write(root.join(meta_key), serde_json::to_vec(&receipt).unwrap())
            .await
            .unwrap();
        assert!(
            verify_import_source(&store, 7, 42, "actor", &id, "new-request", "product", hash)
                .await
                .is_err()
        );
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
}
