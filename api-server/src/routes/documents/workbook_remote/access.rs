use super::drive::{valid_file_id, Credentials, Drive, XLSX};
use crate::{
    error::ApiError,
    query_exec::{read_spreadsheet_document_rows, row_u64},
    session::ApiSession,
    state::AppState,
    trusted_context::TrustedOperationContext,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProvisionedFile {
    organization_id: String,
    company_id: String,
    document_id: String,
    connection_id: String,
    file_id: String,
    credentials_reference: String,
    credentials: Credentials,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Target {
    pub document: u64,
    pub connection: u64,
    pub file: String,
}
fn denied() -> ApiError {
    ApiError::Forbidden(
        "No enabled Google Drive connection for this workbook document and company.".into(),
    )
}

async fn configuration(org: u64, company: u64, document: u64) -> Result<ProvisionedFile, ApiError> {
    let path = std::env::var_os("LUMIERE_WORKBOOK_DRIVE_CONFIG").ok_or_else(denied)?;
    let data = tokio::fs::read(path).await.map_err(|_| denied())?;
    let files: Vec<ProvisionedFile> = serde_json::from_slice(&data).map_err(|_| denied())?;
    let mut matched = files.into_iter().filter(|s| {
        s.organization_id == org.to_string()
            && s.company_id == company.to_string()
            && s.document_id == document.to_string()
    });
    let file = matched.next().ok_or_else(denied)?;
    if matched.next().is_some() || !valid_file_id(&file.file_id) {
        return Err(denied());
    }
    Ok(file)
}

fn can_sync(
    row: &Value,
    config: &ProvisionedFile,
    company: u64,
    writing: bool,
) -> Result<usize, ApiError> {
    let direction = row["syncDirection"].as_str().ok_or_else(denied)?;
    let types = row["allowedFileTypes"].as_array().ok_or_else(denied)?;
    if row_u64(row, "companyId", "company_id")
        .map_err(|_| denied())?
        .is_some_and(|id| id != company)
        || row["credentialsReference"].as_str() != Some(&config.credentials_reference)
        || row["isActive"] != true
        || row["syncEnabled"] != true
        || row["status"] != "Active"
        || !matches!(
            row["conflictPolicy"].as_str(),
            Some("Manual" | "PreferRemote" | "PreferLocal")
        )
        || (!row["sharedDriveId"].is_null() && row["sharedDriveId"].as_str().is_none())
        || !row["deletedAt"].is_null()
        || (direction != "Bidirectional" && (writing || direction != "DownloadOnly"))
        || (!types.is_empty()
            && !types
                .iter()
                .filter_map(Value::as_str)
                .any(|s| s.trim_start_matches('.').eq_ignore_ascii_case("xlsx") || s == XLSX))
    {
        return Err(denied());
    }
    let size = row_u64(row, "maxFileSizeMb", "max_file_size_mb")
        .map_err(|_| denied())?
        .filter(|s| *s > 0)
        .ok_or_else(denied)?;
    Ok(size.min(5) as usize * 1_000_000)
}

pub(crate) async fn require_document(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    document: u64,
) -> Result<TrustedOperationContext, ApiError> {
    let context = TrustedOperationContext::for_resource_read(state, session)?;
    context.require_current_placement(&state.organization_placements)?;
    let (parent, _) =
        read_spreadsheet_document_rows(&context, Some(company), document, None).await?;
    if row_u64(&parent, "companyId", "company_id").map_err(|_| denied())? != Some(company) {
        return Err(denied());
    }
    Ok(context)
}

/// Resolve both tenant authority and a secret-manager-provisioned file grant.
/// A user-supplied DMS external ID alone cannot select an OAuth token or target.
pub(super) async fn open(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    document: u64,
    expected: Option<&Target>,
    writing: bool,
) -> Result<(Target, Drive), ApiError> {
    let context = require_document(state, session, company, document).await?;
    let org = context.organization_id();
    let config = configuration(org, company, document).await?;
    let connection = config
        .connection_id
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == config.connection_id)
        .ok_or_else(denied)?;
    let target = Target {
        document,
        connection,
        file: config.file_id.clone(),
    };
    if expected.is_some_and(|e| e != &target) {
        return Err(denied());
    }
    let ref_query = format!(
        "SELECT connection_id, external_id FROM document_external_ref
        WHERE organization_id={org} AND document_id={document} AND provider='google_drive' LIMIT 2"
    );
    let refs = context
        .client()
        .query_sql(&ref_query)
        .await
        .map_err(ApiError::internal)?;
    if refs.len() != 1
        || row_u64(&refs[0], "connectionId", "connection_id").map_err(|_| denied())?
            != Some(connection)
        || refs[0]["externalId"].as_str() != Some(&target.file)
    {
        return Err(denied());
    }
    let connection_query = format!(
        "SELECT company_id, credentials_reference, sync_enabled,
        sync_direction, is_active, status, conflict_policy, deleted_at,
        allowed_file_types, max_file_size_mb, shared_drive_id
        FROM google_drive_connection WHERE organization_id={org} AND id={connection}"
    );
    let connections = context
        .client()
        .query_sql(&connection_query)
        .await
        .map_err(ApiError::internal)?;
    let [row] = connections.as_slice() else {
        return Err(denied());
    };
    let limit = can_sync(row, &config, company, writing)?;
    if writing {
        let docs = context
            .client()
            .query_sql(&format!(
                "SELECT is_locked
             FROM document
             WHERE organization_id={org} AND id={document} AND is_deleted=false"
            ))
            .await
            .map_err(ApiError::internal)?;
        if docs.len() != 1 || docs[0]["isLocked"] != false {
            return Err(ApiError::Conflict(
                "Unlock the document before writing to its source.".into(),
            ));
        }
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok((
        target,
        Drive::connect(
            &config.file_id,
            &config.credentials,
            limit,
            row["sharedDriveId"].as_str(),
        )
        .await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn connection_must_be_scoped_active_and_allow_the_requested_direction_and_type() {
        let config:ProvisionedFile=serde_json::from_value(json!({"organizationId":"1","companyId":"2","documentId":"3","connectionId":"4","fileId":"Sales","credentialsReference":"fixture","credentials":{"clientId":"test","clientSecret":"test","refreshToken":"test"}})).unwrap();
        let row = json!({"companyId":2,"isActive":true,"status":"Active","syncEnabled":true,"syncDirection":"Bidirectional","conflictPolicy":"Manual","credentialsReference":"fixture","allowedFileTypes":["xlsx"],"maxFileSizeMb":10});
        assert_eq!(can_sync(&row, &config, 2, true).unwrap(), 5_000_000);
        for (field, val) in [
            ("companyId", json!(7)),
            ("isActive", json!(false)),
            ("status", json!("Suspended")),
            ("credentialsReference", json!("other")),
            ("syncEnabled", json!(false)),
            ("conflictPolicy", json!("Skip")),
            ("conflictPolicy", Value::Null),
            ("allowedFileTypes", json!(["pdf"])),
            ("maxFileSizeMb", json!(0)),
            ("deletedAt", json!(1)),
        ] {
            let mut denied = row.clone();
            denied[field] = val;
            assert!(can_sync(&denied, &config, 2, false).is_err());
        }
        let mut download = row;
        download["syncDirection"] = json!("DownloadOnly");
        assert!(can_sync(&download, &config, 2, false).is_ok());
        assert!(can_sync(&download, &config, 2, true).is_err());
    }
}
