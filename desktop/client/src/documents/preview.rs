//! Bounded display data from the authenticated Office extraction endpoint.

use serde::Deserialize;

use crate::{ClientError, DesktopClient, Scoped};

use super::{DOCX_MIME, MAX_OFFICE_SOURCE_BYTES, XLSX_MIME, has_content_type, read_bounded_body};

const OFFICE_PREVIEW_POLICY: &str = "office-static-seccomp-v1";
const MAX_RESPONSE_BYTES: usize = 2_000_000;
const MAX_SHEETS: usize = 24;
const MAX_ROWS: usize = 100;
const MAX_COLUMNS: usize = 20;
const MAX_CELL_BYTES: usize = 500;
const MAX_WORD_BLOCKS: usize = 200;
const MAX_PARAGRAPH_BYTES: usize = 4_000;

/// Display-only Office content bound to an authorized document and version.
#[derive(Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum OfficeDocumentPreview {
    /// Workbook sheets in their original order.
    #[serde(rename = "xlsx")]
    Workbook { sheets: Vec<OfficePreviewSheet> },
    /// Paragraphs and tables in document order.
    #[serde(rename = "docx")]
    Word {
        blocks: Vec<OfficeWordBlock>,
        truncated: bool,
    },
}

/// A bounded snapshot of a worksheet's display values.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OfficePreviewSheet {
    pub name: String,
    pub columns: usize,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
}

/// A rendered Word paragraph or table, without styles or an editable source file.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase", tag = "kind", deny_unknown_fields)]
pub enum OfficeWordBlock {
    Paragraph { text: String },
    Table { rows: Vec<Vec<String>> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewResponse {
    preview: OfficeDocumentPreview,
    source_sha256: String,
    source_size: usize,
    policy_version: String,
}

impl DesktopClient {
    /// Extract structured display data for the exact authorized Office file.
    ///
    /// An omitted version selects the live document. An explicit ID selects
    /// that version through its separate history policy.
    pub async fn preview_document_office(
        &self,
        id: u64,
        version_id: Option<u64>,
    ) -> Result<Scoped<OfficeDocumentPreview>, ClientError> {
        if id == 0 || version_id == Some(0) {
            return Err(ClientError::InvalidRecordId);
        }

        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = async {
            let document = self
                .read_document(&bearer, &session, company_id, id)
                .await?;
            let source = document
                .files
                .get(&version_id)
                .ok_or(ClientError::Http(404))?;
            if !self.is_current(session.scope) {
                return Err(ClientError::Stale);
            }
            if source.size > MAX_OFFICE_SOURCE_BYTES
                || !(source.mime_type.eq_ignore_ascii_case(XLSX_MIME)
                    || source.mime_type.eq_ignore_ascii_case(DOCX_MIME))
            {
                return Err(ClientError::Http(422));
            }

            let mut parameters = vec![
                ("preview", "true".into()),
                ("documentId", id.to_string()),
                ("companyId", company_id.to_string()),
            ];
            if let Some(version) = version_id {
                parameters.push(("versionId", version.to_string()));
            }
            let response = self
                .get_document_blob(&bearer, source, "application/json", &parameters)
                .await?;
            if !has_content_type(&response, "application/json") {
                return Err(ClientError::InvalidResponse);
            }
            let body = read_bounded_body(response, MAX_RESPONSE_BYTES).await?;
            let response: PreviewResponse =
                serde_json::from_slice(&body).map_err(|_| ClientError::InvalidResponse)?;
            if response.source_sha256 != source.checksum
                || response.source_size != source.size
                || response.policy_version != OFFICE_PREVIEW_POLICY
                || !response.preview.matches_type_and_bounds(&source.mime_type)
            {
                return Err(ClientError::InvalidResponse);
            }

            if !self.is_current(session.scope) {
                return Err(ClientError::Stale);
            }
            let refreshed = self
                .read_document(&bearer, &session, company_id, id)
                .await?;
            if !document.same_selection(&refreshed, version_id) {
                return Err(ClientError::InvalidResponse);
            }
            Ok(response.preview)
        }
        .await;
        self.finish_read(session.scope, result)
    }
}

impl OfficeDocumentPreview {
    fn matches_type_and_bounds(&self, mime: &str) -> bool {
        match self {
            Self::Workbook { sheets } => {
                mime.eq_ignore_ascii_case(XLSX_MIME)
                    && !sheets.is_empty()
                    && sheets.len() <= MAX_SHEETS
                    && sheets.iter().all(|sheet| {
                        !sheet.name.trim().is_empty()
                            && sheet.name.len() <= 255
                            && sheet.columns <= MAX_COLUMNS
                            && rows_fit(&sheet.rows, Some(sheet.columns))
                    })
            }
            Self::Word { blocks, .. } => {
                mime.eq_ignore_ascii_case(DOCX_MIME)
                    && blocks.len() <= MAX_WORD_BLOCKS
                    && blocks.iter().all(|block| match block {
                        OfficeWordBlock::Paragraph { text } => text.len() <= MAX_PARAGRAPH_BYTES,
                        OfficeWordBlock::Table { rows } => rows_fit(rows, None),
                    })
            }
        }
    }
}

fn rows_fit(rows: &[Vec<String>], columns: Option<usize>) -> bool {
    rows.len() <= MAX_ROWS
        && rows.iter().all(|row| {
            columns.map_or_else(
                || (1..=MAX_COLUMNS).contains(&row.len()),
                |columns| row.len() == columns,
            ) && row.iter().all(|cell| cell.len() <= MAX_CELL_BYTES)
        })
}
