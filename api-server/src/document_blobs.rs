//! Private local/S3 object-store boundary for managed DMS uploads.
//!
//! Flow: reserve → stage immutable bytes → inspect + verify → register via reducer.
//! Inspection is scoped structural admission, never proof of benign intent.
//! Stable managed URLs keep storage credentials and object keys behind authorization.

#[allow(unused_imports)]
use std::path::Path;
use std::sync::Arc;
#[cfg(test)]
use std::{fs, path::PathBuf};

#[cfg(test)]
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
#[cfg(test)]
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tower_cookies::Cookies;

use crate::document_blob_store::{self as storage, DocumentBlobStoreConfig};
use crate::error::ApiError;
use crate::query_exec::{execute_resource_query_for_company, resolve_membership_company_id};
use crate::session::ApiSession;
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::{require_org, resolve_session, OrgSession};

#[path = "document_blob_access.rs"]
mod generated_access;
use generated_access::{
    branding_blob_is_visible, document_blob_is_visible, document_version_blob_is_visible,
    expense_receipt_blob_is_visible, DocumentBlobScope,
};

#[path = "document_blob_policy.rs"]
mod upload_policy;
use upload_policy::{
    creator_matches, require_upload_permission, validate_upload_purpose, BlobPurpose,
};

#[path = "document_blob_inspection.rs"]
mod inspection;
use inspection::{
    ensure_inspected_blob, inspect_blob, maximum_profile_bytes, require_ai_eligibility,
    validate_file_declaration,
};
pub(crate) use inspection::{validate_receipt_profile, BlobInspectionReceipt};

#[cfg(test)]
#[path = "document_blob_route_tests.rs"]
mod route_tests;

#[path = "document_archive.rs"]
mod archive;

#[path = "document_publications.rs"]
pub(crate) mod publications;

#[path = "document_upload_receipts.rs"]
pub(crate) mod upload_receipts;
pub(crate) use upload_receipts::record_indexing_receipt;
use upload_receipts::{receipt, submission_object_id, UploadRegistration};

mod access;
mod authorized_reads;
mod raster;
mod routes;
mod types;

#[cfg(test)]
#[path = "document_blobs_tests.rs"]
mod tests;

use access::{require_blob_company, require_blob_read, require_blob_upload};
#[cfg(test)]
use authorized_reads::read_completed_blob;
pub(crate) use authorized_reads::{
    authorized_spreadsheet_version_company, read_authorized_document_blob,
    read_authorized_review_receipt, read_authorized_spreadsheet,
    read_authorized_spreadsheet_source, read_completed_branding_blob, store_generated_pdf,
};
#[cfg(test)]
use raster::jpeg_dimensions;
use raster::{png_or_jpeg_dimensions, validate_branding_raster};
pub use routes::blob_router;
#[cfg(test)]
use types::object_paths;
use types::{
    completed_blob_key, create_meta, normalize_checksum, object_keys, parse_object_key,
    pinned_branding_reference, read_meta, residency_segment, sanitize_file_name,
    validate_pinned_checksum, verify_pinned_download, write_meta, BlobDownloadQuery, BlobMeta,
    BlobReadSelection, CompleteBody, CompleteResponse, NetworkImportBody, ObjectPath, PresignBody,
    PresignResponse, MAX_UPLOAD_BYTES,
};
pub(crate) use types::{managed_blob_url, CompletedBlob, GeneratedPdfBlob};
