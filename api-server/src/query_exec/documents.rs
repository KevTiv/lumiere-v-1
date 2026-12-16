//! Document child and template resource reads.

use crate::error::ApiError;
use serde_json::Value;
use std::collections::BTreeSet;
use stdb_auth::{
    has_resource_field_read_permission, has_resource_read_permission, identity_sql_literal,
    resolve_http_sql_columns, FieldAccessContext,
};
use stdb_client::StdbClient;

use super::row_values::sort_rows_by_id_desc;

#[cfg(test)]
#[path = "documents_tests.rs"]
mod tests;

#[path = "document_tree.rs"]
mod tree;
pub(crate) use tree::publication_folders;

pub(crate) enum DocumentReadProjection {
    List,
    UploadReceipt,
}

fn document_read_columns(
    resource: &str,
    field_access: Option<&FieldAccessContext>,
    projection: DocumentReadProjection,
) -> Result<Vec<String>, ApiError> {
    if matches!(projection, DocumentReadProjection::List) {
        let mut columns =
            resolve_http_sql_columns(resource, field_access).map_err(ApiError::Internal)?;
        if resource == "documents" {
            // The viewer validates the live row and its current version before fetching bytes.
            for field in ["is_deleted", "current_version_id"] {
                if has_resource_field_read_permission(field_access, resource, field)
                    && !columns.iter().any(|column| column == field)
                {
                    columns.push(field.into());
                }
            }
        }
        return Ok(columns);
    }
    // A receipt needs fields omitted by the public lists. Select only those
    // fields here and enforce the caller's field permissions before the read.
    let fields: &[&str] = match resource {
        "documents" => &[
            "id",
            "organization_id",
            "company_id",
            "owner_id",
            "is_deleted",
            "url",
            "checksum",
        ],
        "document-versions" => &[
            "id",
            "organization_id",
            "document_id",
            "version_number",
            "file_name",
            "file_size",
            "mimetype",
            "url",
            "checksum",
            "metadata",
            "created_by",
            "changes_description",
        ],
        _ => {
            return Err(ApiError::Internal(
                "Invalid document receipt resource".into(),
            ))
        }
    };
    if fields
        .iter()
        .any(|field| !has_resource_field_read_permission(field_access, resource, field))
    {
        return Err(ApiError::Forbidden(
            "Document receipt field access denied".into(),
        ));
    }
    Ok(fields.iter().map(|field| (*field).to_owned()).collect())
}

// These projections retain the existing owner-scoped document model. Parent
// membership/ACL/trash state is checked using internal columns, then only the
// caller's original field projection is returned.
fn require_read_context(
    resource: &str,
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<String, ApiError> {
    let identity = identity_sql_literal(identity_hex).map_err(ApiError::Internal)?;
    let access = field_access
        .filter(|access| access.organization_id == organization_id)
        .ok_or_else(|| {
            ApiError::Forbidden("Document read context does not match organization".into())
        })?;
    if organization_id == 0
        || identity_sql_literal(&access.identity_hex).map_err(ApiError::Internal)? != identity
        || stdb_auth::resource_read_denied(access, resource)
        || !has_resource_read_permission(Some(access), resource)
    {
        return Err(ApiError::Forbidden(
            "Document read permission denied".into(),
        ));
    }
    Ok(identity)
}

pub(super) async fn read_document_folders(
    client: &StdbClient,
    resource: &str,
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
    requested_company_id: Option<u64>,
) -> Result<Vec<Value>, ApiError> {
    let id = require_read_context(resource, organization_id, identity_hex, field_access)?;
    let cols = resolve_http_sql_columns(resource, field_access).map_err(ApiError::Internal)?;
    let sql = format!(
        "SELECT {} FROM doc_folder WHERE organization_id = {organization_id} AND (is_access_restricted = false OR owner_id = {id})", cols.join(", ")
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    if rows.is_empty() {
        return Ok(rows);
    }
    let tree = tree::read_tree(client, organization_id, identity_hex, requested_company_id).await?;
    rows.retain(|row| {
        document_row_id(row, "id", "id")
            .is_some_and(|id| tree.folder_visible(id, resource == "document-folders-deleted"))
    });
    // Persisted totals can include rows the actor cannot see. Never expose them.
    let needs_counts = rows.iter().any(|row| {
        row.get("documentCount")
            .or_else(|| row.get("document_count"))
            .is_some()
    });
    let counts = if resource != "document-folders-deleted"
        && needs_counts
        && has_document_read_permission(field_access)
    {
        Some(tree::visible_counts(
            &tree::visible_document_rows(client, organization_id, identity_hex, &tree, false)
                .await?,
        ))
    } else {
        None
    };
    for row in &mut rows {
        let id = document_row_id(row, "id", "id")
            .ok_or_else(|| ApiError::Internal("Visible folder ID is invalid".into()))?;
        if let Some(object) = row.as_object_mut() {
            for key in ["parentPath", "parent_path"] {
                if object.contains_key(key) {
                    match tree.parent_path(id) {
                        Some(path) => {
                            object.insert(key.to_string(), Value::String(path));
                        }
                        None => {
                            object.remove(key);
                        }
                    }
                }
            }
            for key in ["documentCount", "document_count"] {
                if object.contains_key(key) {
                    if let Some(counts) = &counts {
                        object.insert(
                            key.to_string(),
                            Value::from(counts.get(&id).copied().unwrap_or(0)),
                        );
                    } else {
                        object.remove(key);
                    }
                }
            }
        }
    }
    sort_rows_by_id_desc(&mut rows);
    Ok(rows)
}

pub(crate) async fn read_documents(
    client: &StdbClient,
    resource: &str,
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
    requested_company_id: Option<u64>,
    projection: DocumentReadProjection,
) -> Result<Vec<Value>, ApiError> {
    let id = require_read_context(resource, organization_id, identity_hex, field_access)?;
    let cols = document_read_columns(resource, field_access, projection)?;
    let deleted = resource == "documents-deleted";
    // The administrative discard view still applies company, folder and field policy.
    if deleted
        && !field_access
            .is_some_and(|access| stdb_auth::permission_allowed(access, "document", "admin"))
    {
        return Err(ApiError::Forbidden(
            "Document administration required".into(),
        ));
    }
    let owner_filter = if deleted {
        String::new()
    } else {
        format!(" AND owner_id = {id}")
    };
    let sql = format!(
        "SELECT {} FROM document WHERE organization_id = {organization_id} AND is_deleted = {deleted}{owner_filter}", cols.join(", ")
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    if rows.is_empty() {
        return Ok(rows);
    }
    let tree = tree::read_tree(client, organization_id, identity_hex, requested_company_id).await?;
    let visible =
        tree::visible_document_rows(client, organization_id, identity_hex, &tree, deleted).await?;
    let ids: BTreeSet<_> = visible
        .iter()
        .filter_map(|row| document_row_id(row, "id", "id"))
        .collect();
    rows.retain(|row| document_row_id(row, "id", "id").is_some_and(|id| ids.contains(&id)));
    sort_rows_by_id_desc(&mut rows);
    Ok(rows)
}

const DOCUMENT_METADATA_FIELDS: &[(&str, &str)] = &[
    ("name", "name"),
    ("file_name", "fileName"),
    ("file_size", "fileSize"),
    ("mimetype", "mimetype"),
];

/// Read an exact document's display metadata under its native owner and folder policy.
pub(crate) async fn read_authoritative_document_metadata(
    context: &crate::trusted_context::TrustedOperationContext,
    company_id: u64,
    document_id: u64,
) -> Result<Value, ApiError> {
    let organization_id = context.organization_id();
    let actor = context.actor_identity();
    let access = Some(context.field_access());
    let identity = require_read_context("documents", organization_id, actor, access)?;
    let unavailable = || ApiError::NotFound("Authoritative resource not found".into());
    if document_id == 0
        || ["id", "organization_id", "company_id"]
            .iter()
            .any(|field| !has_resource_field_read_permission(access, "documents", field))
    {
        return Err(unavailable());
    }
    context.require_company_scope(&[company_id])?;
    let fields: Vec<_> = DOCUMENT_METADATA_FIELDS
        .iter()
        .filter(|(field, _)| has_resource_field_read_permission(access, "documents", field))
        .collect();
    if fields.is_empty() {
        return Err(unavailable());
    }
    // Visibility columns are required for the owner check. Only the authorized
    // display projection is serialized in the response.
    let mut columns = vec![
        "id",
        "organization_id",
        "company_id",
        "folder_id",
        "owner_id",
        "is_deleted",
    ];
    columns.extend(fields.iter().map(|(field, _)| *field));
    let client = context.client();
    let rows = client
        .query_sql(&format!(
            "SELECT {} FROM document WHERE organization_id = {organization_id} AND id = {document_id} AND is_deleted = false AND owner_id = {identity}",
            columns.join(", ")
        ))
        .await
        .map_err(ApiError::internal)?;
    let [document] = rows.as_slice() else {
        return Err(unavailable());
    };
    let tree = tree::read_tree(client, organization_id, actor, Some(company_id)).await?;
    if document_row_id(document, "id", "id") != Some(document_id)
        || !tree.document_visible(document, false)
    {
        return Err(unavailable());
    }
    let mut result = serde_json::Map::from_iter([
        ("id".into(), Value::String(document_id.to_string())),
        (
            "organizationId".into(),
            Value::String(organization_id.to_string()),
        ),
        (
            "companyId".into(),
            document
                .get("companyId")
                .or_else(|| document.get("company_id"))
                .cloned()
                .ok_or_else(unavailable)?,
        ),
    ]);
    for (field, alias) in fields {
        if let Some(value) = document.get(*alias).or_else(|| document.get(*field)) {
            result.insert((*alias).into(), value.clone());
        }
    }
    Ok(Value::Object(result))
}

pub(crate) async fn read_document_versions(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
    requested_company_id: Option<u64>,
    projection: DocumentReadProjection,
) -> Result<Vec<Value>, ApiError> {
    let id = require_read_context(
        "document-versions",
        organization_id,
        identity_hex,
        field_access,
    )?;
    if !has_document_read_permission(field_access) {
        return Err(ApiError::Forbidden(
            "Document read permission denied".into(),
        ));
    }
    let mut cols = document_read_columns("document-versions", field_access, projection)?;
    let strip_document_id = !cols.iter().any(|column| column == "document_id");
    if strip_document_id {
        cols.push("document_id".into());
    }
    let sql = format!(
        "SELECT {} FROM document_version WHERE organization_id = {organization_id} AND created_by = {id}", cols.join(", ")
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    if rows.is_empty() {
        return Ok(rows);
    }
    let tree = tree::read_tree(client, organization_id, identity_hex, requested_company_id).await?;
    let parents =
        tree::visible_document_rows(client, organization_id, identity_hex, &tree, false).await?;
    let ids: BTreeSet<_> = parents
        .iter()
        .filter_map(|row| document_row_id(row, "id", "id"))
        .collect();
    filter_document_child_rows(&mut rows, organization_id, &ids, strip_document_id);
    sort_rows_by_id_desc(&mut rows);
    Ok(rows)
}

/// Resolve only the requested parent/version through the canonical document tree.
pub(crate) async fn read_spreadsheet_document_rows(
    context: &crate::trusted_context::TrustedOperationContext,
    requested_company_id: Option<u64>,
    document_id: u64,
    version_id: Option<u64>,
) -> Result<(Value, Option<Value>), ApiError> {
    let organization_id = context.organization_id();
    let field_access = Some(context.field_access());
    let actor = context.actor_identity();
    let identity = require_read_context("documents", organization_id, actor, field_access)?;
    let required = if version_id.is_some() {
        &["company_id", "owner_id"][..]
    } else {
        &[
            "company_id",
            "owner_id",
            "url",
            "checksum",
            "current_version_id",
        ][..]
    };
    require_spreadsheet_fields(field_access, "documents", required)?;
    let client = context.client();
    let source_columns = if version_id.is_none() {
        ", url, checksum, current_version_id"
    } else {
        ""
    };
    let mut parents = client.query_sql(&format!(
        "SELECT id, organization_id, company_id, folder_id, owner_id, is_deleted{source_columns} FROM document WHERE organization_id = {organization_id} AND id = {document_id} AND is_deleted = false AND owner_id = {identity}"
    )).await.map_err(ApiError::internal)?;
    let parent = take_exact_spreadsheet_row(&mut parents)?;
    let tree = tree::read_tree(client, organization_id, actor, requested_company_id).await?;
    if document_row_id(&parent, "id", "id") != Some(document_id)
        || !tree.document_visible(&parent, false)
    {
        return Err(spreadsheet_source_not_found());
    }
    let version = if let Some(version_id) = version_id {
        require_read_context("document-versions", organization_id, actor, field_access)?;
        require_spreadsheet_fields(field_access, "document-versions", &["url", "checksum"])?;
        let mut versions = client.query_sql(&format!(
            "SELECT id, organization_id, document_id, url, checksum, created_by FROM document_version WHERE organization_id = {organization_id} AND document_id = {document_id} AND id = {version_id} AND created_by = {identity}"
        )).await.map_err(ApiError::internal)?;
        let version = take_exact_spreadsheet_row(&mut versions)?;
        let creator = version
            .get("createdBy")
            .or_else(|| version.get("created_by"))
            .and_then(Value::as_str)
            .and_then(|value| identity_sql_literal(value).ok());
        if document_row_id(&version, "id", "id") != Some(version_id)
            || document_row_id(&version, "documentId", "document_id") != Some(document_id)
            || document_row_id(&version, "organizationId", "organization_id")
                != Some(organization_id)
            || creator.as_deref() != Some(identity.as_str())
        {
            return Err(spreadsheet_source_not_found());
        }
        Some(version)
    } else {
        None
    };
    Ok((parent, version))
}

fn require_spreadsheet_fields(
    access: Option<&FieldAccessContext>,
    resource: &str,
    fields: &[&str],
) -> Result<(), ApiError> {
    if fields
        .iter()
        .any(|field| !has_resource_field_read_permission(access, resource, field))
    {
        return Err(ApiError::Forbidden(
            "Spreadsheet source field access denied".into(),
        ));
    }
    Ok(())
}

fn take_exact_spreadsheet_row(rows: &mut Vec<Value>) -> Result<Value, ApiError> {
    if rows.len() != 1 {
        return Err(spreadsheet_source_not_found());
    }
    rows.pop().ok_or_else(spreadsheet_source_not_found)
}

fn spreadsheet_source_not_found() -> ApiError {
    ApiError::NotFound("spreadsheet version not found".into())
}

/// Child reads inherit the document permission, not a separately provisioned child grant.
pub(super) fn has_document_read_permission(field_access: Option<&FieldAccessContext>) -> bool {
    if field_access.is_some_and(|access| stdb_auth::resource_read_denied(access, "documents")) {
        return false;
    }
    has_resource_read_permission(field_access, "documents")
        || field_access.is_some_and(|access| {
            access.role_permissions.iter().any(|permission| {
                matches!(
                    permission.as_str(),
                    "doc_document:read"
                        | "doc_document:*"
                        | "module:documents:read"
                        | "module:documents:*"
                )
            })
        })
}

fn document_child_table(resource: &str) -> Result<&'static str, ApiError> {
    match resource {
        "document-signature-requests" => Ok("document_signature_request"),
        "document-legal-holds" => Ok("document_legal_hold"),
        "document-external-refs" => Ok("document_external_ref"),
        _ => Err(ApiError::NotFound(format!(
            "Unknown document child resource: {resource}"
        ))),
    }
}

fn document_parent_sql(
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<(String, String), ApiError> {
    if organization_id == 0 {
        return Err(ApiError::Unprocessable(
            "organization ID must be positive".into(),
        ));
    }
    let identity = identity_sql_literal(identity_hex).map_err(ApiError::Internal)?;
    let access = field_access
        .filter(|access| access.organization_id == organization_id)
        .ok_or_else(|| {
            ApiError::Forbidden("Document read context does not match organization".into())
        })?;
    let context_identity =
        identity_sql_literal(&access.identity_hex).map_err(ApiError::Internal)?;
    if context_identity != identity || !has_document_read_permission(Some(access)) {
        return Err(ApiError::Forbidden(
            "Document read permission denied".into(),
        ));
    }
    // Match query_exec's live `documents` ACL, not creator/folder/share permissions.
    let sql = format!(
        "SELECT id, organization_id, owner_id, is_deleted FROM document WHERE organization_id = {organization_id} AND is_deleted = false AND owner_id = {identity}"
    );
    Ok((sql, identity))
}

// These relation columns are non-optional u64s. Do not accept Option wrappers,
// nulls, zero, lossy numbers, or conflicting camelCase/snake_case values.
fn document_row_id(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    fn parse(value: &Value) -> Option<u64> {
        let id = value.as_u64().or_else(|| {
            value
                .as_str()
                .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))?
                .parse()
                .ok()
        })?;
        (id > 0).then_some(id)
    }
    match (row.get(camel), row.get(snake)) {
        (Some(a), Some(b)) => {
            let id = parse(a)?;
            (parse(b)? == id).then_some(id)
        }
        (Some(value), None) | (None, Some(value)) => parse(value),
        (None, None) => None,
    }
}

fn visible_document_ids(parents: &[Value], organization_id: u64, identity: &str) -> BTreeSet<u64> {
    parents
        .iter()
        .filter_map(|row| {
            if document_row_id(row, "organizationId", "organization_id") != Some(organization_id)
                || organization_id == 0
            {
                return None;
            }
            for key in ["isDeleted", "is_deleted"] {
                if row
                    .get(key)
                    .is_some_and(|value| value != &Value::Bool(false))
                {
                    return None;
                }
            }
            if row.get("isDeleted").or_else(|| row.get("is_deleted")) != Some(&Value::Bool(false)) {
                return None;
            }
            let owner = row
                .get("ownerId")
                .or_else(|| row.get("owner_id"))?
                .as_str()?;
            if identity_sql_literal(owner).ok().as_deref() != Some(identity) {
                return None;
            }
            if let Some(other) = row.get("owner_id") {
                if identity_sql_literal(other.as_str()?).ok().as_deref() != Some(identity) {
                    return None;
                }
            }
            document_row_id(row, "id", "id")
        })
        .collect()
}

fn document_child_sql(
    resource: &str,
    organization_id: u64,
    parent_ids: &[u64],
    field_access: Option<&FieldAccessContext>,
) -> Result<(String, bool), ApiError> {
    let table = document_child_table(resource)?;
    if organization_id == 0 || parent_ids.is_empty() || parent_ids.contains(&0) {
        return Err(ApiError::Unprocessable(
            "document child read requires positive organization and parent IDs".into(),
        ));
    }
    let mut columns =
        resolve_http_sql_columns(resource, field_access).map_err(ApiError::Internal)?;
    let strip_document_id = !columns.iter().any(|column| column == "document_id");
    if strip_document_id {
        // Internal relation validation must not override the browser's field projection.
        columns.push("document_id".into());
    }
    let parents = parent_ids
        .iter()
        .map(|id| format!("document_id = {id}"))
        .collect::<Vec<_>>()
        .join(" OR ");
    Ok((
        format!(
            "SELECT {} FROM {table} WHERE organization_id = {organization_id} AND ({parents})",
            columns.join(", ")
        ),
        strip_document_id,
    ))
}

fn filter_document_child_rows(
    rows: &mut Vec<Value>,
    organization_id: u64,
    parent_ids: &BTreeSet<u64>,
    strip_document_id: bool,
) {
    rows.retain(|row| {
        organization_id > 0
            && document_row_id(row, "organizationId", "organization_id") == Some(organization_id)
            && document_row_id(row, "documentId", "document_id")
                .is_some_and(|id| parent_ids.contains(&id))
    });
    if strip_document_id {
        for row in rows {
            if let Some(object) = row.as_object_mut() {
                object.remove("documentId");
                object.remove("document_id");
            }
        }
    }
}

/// Read child rows only for the actor's live documents in the selected organization.
/// No org-wide child query or full-row fallback is issued, including for superusers.
pub(super) async fn read_document_child_rows(
    client: &StdbClient,
    resource: &str,
    organization_id: u64,
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
    requested_company_id: Option<u64>,
) -> Result<Vec<Value>, ApiError> {
    document_child_table(resource)?;
    let (parent_sql, identity) = document_parent_sql(organization_id, identity_hex, field_access)?;
    let parents = client
        .query_sql(&parent_sql)
        .await
        .map_err(ApiError::internal)?;
    let mut visible_ids = visible_document_ids(&parents, organization_id, &identity);
    if visible_ids.is_empty() {
        return Ok(Vec::new());
    }
    let tree = tree::read_tree(client, organization_id, identity_hex, requested_company_id).await?;
    let live_parents =
        tree::visible_document_rows(client, organization_id, identity_hex, &tree, false).await?;
    let current_ids: BTreeSet<_> = live_parents
        .iter()
        .filter_map(|row| document_row_id(row, "id", "id"))
        .collect();
    visible_ids.retain(|id| current_ids.contains(id));
    let parent_ids: Vec<_> = visible_ids.iter().copied().collect();
    let mut rows = Vec::new();
    // Equality/OR predicates are supported by STDB, unlike parent subqueries.
    // Bound predicate size without truncating the authorized document set.
    for ids in parent_ids.chunks(128) {
        let (sql, strip_document_id) =
            document_child_sql(resource, organization_id, ids, field_access)?;
        let mut children = client.query_sql(&sql).await.map_err(ApiError::internal)?;
        let batch_ids = ids.iter().copied().collect();
        filter_document_child_rows(
            &mut children,
            organization_id,
            &batch_ids,
            strip_document_id,
        );
        rows.extend(children);
    }
    sort_rows_by_id_desc(&mut rows);
    Ok(rows)
}

pub(super) async fn read_document_templates(
    client: &StdbClient,
    organization_id: u64,
    company_ids: &[u64],
    field_access: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    let columns =
        resolve_http_sql_columns("document-templates", field_access).map_err(ApiError::Internal)?;
    let sql = format!(
        "SELECT {} FROM document_template WHERE organization_id = {organization_id}",
        columns.join(", ")
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    rows.retain(|row| template_row_in_company_scope(row, organization_id, company_ids));
    sort_rows_by_id_desc(&mut rows);
    return Ok(rows);
}

fn template_row_in_company_scope(row: &Value, organization_id: u64, company_ids: &[u64]) -> bool {
    if organization_id == 0
        || document_row_id(row, "organizationId", "organization_id") != Some(organization_id)
    {
        return false;
    }
    // Missing or conflicting fields are not an organization-wide template.
    match (row.get("companyId"), row.get("company_id")) {
        (Some(Value::Null), None)
        | (None, Some(Value::Null))
        | (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Null), Some(_)) | (Some(_), Some(Value::Null)) | (None, None) => false,
        _ => document_row_id(row, "companyId", "company_id")
            .is_some_and(|company_id| company_ids.contains(&company_id)),
    }
}

pub(super) async fn read_mail_templates(
    client: &StdbClient,
    organization_id: u64,
) -> Result<Vec<Value>, ApiError> {
    let sql = format!(
        "SELECT id, organization_id, company_id, name, model, subject, body_html, document_template_id, attach_document, is_default, is_active, create_date, write_date, metadata FROM mail_template WHERE organization_id = {organization_id}"
    );
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    sort_rows_by_id_desc(&mut rows);
    return Ok(rows);
}
