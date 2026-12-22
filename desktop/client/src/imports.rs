//! Read-only import history and exact diagnostics through the Alpha gateway.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Value;

use crate::wire::{Data, deserialize_id, option_id, row_id};
use crate::{ClientError, DesktopClient, Scoped, SessionSnapshot};

const JOBS: &str = "/api/query/import-jobs";
const ERRORS: &str = "/api/query/import-job-errors";
const ASSESSMENTS: &str = "/api/import-tasks";
const MAX_PAGE: u32 = 100;
const ASSESSMENT_PAGE: usize = 20;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ImportAssessmentStatus {
    AwaitingDecision,
    Saved,
    NeedsReview,
    InspectionReady,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ImportAssessmentPurpose {
    PrepareImport,
    InspectOnly,
    Other,
}

#[derive(Clone, Debug)]
pub struct ImportAssessment {
    pub request_id: String,
    pub status: ImportAssessmentStatus,
    pub created_at: String,
    pub files: Vec<ImportAssessmentFile>,
    pub reviews: Vec<ImportAssessmentReview>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
    pub purpose: Option<ImportAssessmentPurpose>,
}

#[derive(Clone, Debug)]
pub struct ImportAssessmentFile {
    pub file_name: String,
    pub size: u32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportAssessmentReview {
    #[serde(deserialize_with = "deserialize_id")]
    pub id: u64,
    pub title: String,
    pub target_entity: String,
    pub total: u32,
    pub pending: u32,
    pub confirmed: u32,
    pub excluded: u32,
}

#[derive(Clone, Debug)]
pub struct ImportAssessmentPage {
    pub assessments: Vec<ImportAssessment>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ImportJob {
    pub id: u64,
    /// Present when the authorized job metadata records the operating company.
    pub company_id: Option<u64>,
    pub table_name: String,
    pub file_name: Option<String>,
    pub status: String,
    pub total_rows: u32,
    pub imported_rows: u32,
    pub error_rows: u32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportJobError {
    #[serde(deserialize_with = "deserialize_id")]
    pub id: u64,
    #[serde(alias = "job_id", deserialize_with = "deserialize_id")]
    pub job_id: u64,
    #[serde(alias = "row_number")]
    pub row_number: u32,
    #[serde(alias = "field_name")]
    pub field_name: Option<String>,
    #[serde(alias = "raw_value")]
    pub raw_value: Option<String>,
    #[serde(alias = "error_message")]
    pub error_message: String,
}

#[derive(Clone, Debug)]
pub struct ImportJobErrorPage {
    pub errors: Vec<ImportJobError>,
    pub next_cursor: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobWire {
    #[serde(deserialize_with = "deserialize_id")]
    id: u64,
    #[serde(alias = "table_name")]
    table_name: String,
    #[serde(alias = "file_name")]
    file_name: Option<String>,
    status: String,
    #[serde(alias = "total_rows")]
    total_rows: u32,
    #[serde(alias = "imported_rows")]
    imported_rows: u32,
    #[serde(alias = "error_rows")]
    error_rows: u32,
    metadata: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErrorPageWire {
    data: Vec<ImportJobError>,
    next_cursor: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssessmentPageWire {
    tasks: Vec<AssessmentWire>,
    next_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssessmentWire {
    #[serde(deserialize_with = "deserialize_id")]
    organization_id: u64,
    #[serde(deserialize_with = "deserialize_id")]
    company_id: u64,
    request_id: String,
    status: ImportAssessmentStatus,
    created_at: String,
    files: Vec<AssessmentFileWire>,
    reviews: Vec<ImportAssessmentReview>,
    warnings: Vec<String>,
    error: Option<String>,
    decision: AssessmentDecisionWire,
    handoff: AssessmentHandoffWire,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssessmentFileWire {
    ordinal: usize,
    file_name: String,
    size: u32,
    sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssessmentDecisionWire {
    id: String,
    status: AssessmentDecisionStatus,
    selected_option_id: Option<ImportAssessmentPurpose>,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
enum AssessmentDecisionStatus {
    Pending,
    Approved,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssessmentHandoffWire {
    creator: String,
    recipient: Option<String>,
    can_manage: bool,
    can_review: bool,
}

impl DesktopClient {
    /// Loads the active company's available saved assessments for the signed-in actor.
    pub async fn read_import_assessments(
        &self,
        cursor: Option<&str>,
    ) -> Result<Scoped<ImportAssessmentPage>, ClientError> {
        if cursor.is_some_and(|cursor| !valid_assessment_cursor(cursor)) {
            return Err(ClientError::InvalidRecordId);
        }
        let (bearer, session) = self.request_session()?;
        let company = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let mut query = vec![("companyId", company.to_string())];
        if let Some(cursor) = cursor {
            query.push(("cursor", cursor.to_owned()));
        }
        let result =
            self.get::<AssessmentPageWire>(&bearer, ASSESSMENTS, &query)
                .await
                .and_then(|page| {
                    if page.tasks.len() > ASSESSMENT_PAGE
                        || page.next_cursor.as_deref().is_some_and(|next| {
                            !valid_assessment_cursor(next) || Some(next) == cursor
                        })
                    {
                        return Err(ClientError::InvalidResponse);
                    }
                    let mut ids = HashSet::new();
                    if page.tasks.iter().any(|task| !ids.insert(&task.request_id)) {
                        return Err(ClientError::InvalidResponse);
                    }
                    let assessments = page
                        .tasks
                        .into_iter()
                        .map(|wire| wire.verify_scope(&session, company))
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok(ImportAssessmentPage {
                        assessments,
                        next_cursor: page.next_cursor,
                    })
                });
        self.finish_read(session.scope, result)
    }

    pub async fn read_import_assessment(
        &self,
        request_id: &str,
    ) -> Result<Scoped<ImportAssessment>, ClientError> {
        if !lower_hex(request_id, 32) {
            return Err(ClientError::InvalidRecordId);
        }
        let (bearer, session) = self.request_session()?;
        let company = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .get::<AssessmentWire>(
                &bearer,
                &format!("{ASSESSMENTS}/{request_id}"),
                &[("companyId", company.to_string())],
            )
            .await
            .and_then(|wire| {
                if wire.request_id != request_id {
                    return Err(ClientError::InvalidResponse);
                }
                wire.verify_scope(&session, company)
            });
        self.finish_read(session.scope, result)
    }

    /// Loads the latest authorized jobs. The gateway caps history at 100 rows.
    pub async fn read_import_jobs(
        &self,
        limit: u32,
    ) -> Result<Scoped<Vec<ImportJob>>, ClientError> {
        self.read_import_job_rows(limit, None).await
    }

    pub async fn read_import_job(&self, id: u64) -> Result<Scoped<ImportJob>, ClientError> {
        if id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        let Scoped { mut data, scope } = self.read_import_job_rows(1, Some(id)).await?;
        Ok(Scoped {
            data: data.pop().ok_or(ClientError::Http(404))?,
            scope,
        })
    }

    /// Gets diagnostics for a single job, using the gateway's exclusive cursor.
    pub async fn read_import_job_errors(
        &self,
        id: u64,
        limit: u32,
        before: Option<u64>,
    ) -> Result<Scoped<ImportJobErrorPage>, ClientError> {
        if id == 0 || before == Some(0) {
            return Err(ClientError::InvalidRecordId);
        }
        if !(1..=MAX_PAGE).contains(&limit) {
            return Err(ClientError::InvalidLimit);
        }
        let (bearer, session) = self.request_session()?;
        let company = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let mut query = vec![
            ("organizationId", session.organization_id.to_string()),
            ("companyId", company.to_string()),
            ("jobId", id.to_string()),
            ("limit", limit.to_string()),
        ];
        if let Some(before) = before {
            query.push(("before", before.to_string()));
        }
        let result = self
            .get::<ErrorPageWire>(&bearer, ERRORS, &query)
            .await
            .and_then(|page| {
                let next_cursor = option_id(&page.next_cursor)?;
                let mut upper = before;
                for error in &page.data {
                    if error.job_id != id || upper.is_some_and(|upper| error.id >= upper) {
                        return Err(ClientError::InvalidResponse);
                    }
                    upper = Some(error.id);
                }
                let count = page.data.len();
                if count > limit as usize
                    || next_cursor.is_some() && (count != limit as usize || next_cursor != upper)
                {
                    return Err(ClientError::InvalidResponse);
                }
                Ok(ImportJobErrorPage {
                    errors: page.data,
                    next_cursor,
                })
            });
        self.finish_read(session.scope, result)
    }

    async fn read_import_job_rows(
        &self,
        limit: u32,
        expected_id: Option<u64>,
    ) -> Result<Scoped<Vec<ImportJob>>, ClientError> {
        if !(1..=MAX_PAGE).contains(&limit) {
            return Err(ClientError::InvalidLimit);
        }
        let (bearer, session) = self.request_session()?;
        let company = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let mut query = vec![
            ("organizationId", session.organization_id.to_string()),
            ("companyId", company.to_string()),
            ("limit", limit.to_string()),
        ];
        if let Some(id) = expected_id {
            query.push(("jobId", id.to_string()));
        }
        let result = self
            .get::<Data<Vec<JobWire>>>(&bearer, JOBS, &query)
            .await
            .and_then(|Data { data }| {
                if data.len() > limit as usize
                    || data.windows(2).any(|pair| pair[0].id <= pair[1].id)
                    || expected_id.is_some_and(|id| data.first().is_some_and(|row| row.id != id))
                {
                    return Err(ClientError::InvalidResponse);
                }
                data.into_iter()
                    .map(|wire| wire.verify_company(company))
                    .collect()
            });
        self.finish_read(session.scope, result)
    }
}

impl AssessmentWire {
    fn verify_scope(
        self,
        session: &SessionSnapshot,
        company: u64,
    ) -> Result<ImportAssessment, ClientError> {
        let owned = self
            .handoff
            .creator
            .eq_ignore_ascii_case(&session.identity_hex);
        let received = self.handoff.can_review
            && self
                .handoff
                .recipient
                .as_deref()
                .is_some_and(|identity| identity.eq_ignore_ascii_case(&session.identity_hex));
        if self.organization_id != session.organization_id
            || self.company_id != company
            || !lower_hex(&self.request_id, 32)
            || owned != self.handoff.can_manage
            || !(owned || received)
        {
            return Err(ClientError::InvalidResponse);
        }

        let pending = self.decision.status == AssessmentDecisionStatus::Pending;
        let purpose = self.decision.selected_option_id;
        if self.created_at.is_empty()
            || self.decision.id != format!("{}:purpose", self.request_id)
            || pending != (self.status == ImportAssessmentStatus::AwaitingDecision)
            || pending != matches!(purpose, None | Some(ImportAssessmentPurpose::Other))
            || (pending && !self.reviews.is_empty())
            || !(1..=20).contains(&self.files.len())
            || self.files.iter().enumerate().any(|(ordinal, file)| {
                file.ordinal != ordinal
                    || file.file_name.is_empty()
                    || file.file_name.len() > 255
                    || file.size == 0
                    || !lower_hex(&file.sha256, 64)
            })
        {
            return Err(ClientError::InvalidResponse);
        }

        let mut review_ids = HashSet::new();
        if self.reviews.iter().any(|review| {
            !review_ids.insert(review.id)
                || u64::from(review.total)
                    != u64::from(review.pending)
                        + u64::from(review.confirmed)
                        + u64::from(review.excluded)
        }) {
            return Err(ClientError::InvalidResponse);
        }

        Ok(ImportAssessment {
            request_id: self.request_id,
            status: self.status,
            created_at: self.created_at,
            files: self
                .files
                .into_iter()
                .map(|file| ImportAssessmentFile {
                    file_name: file.file_name,
                    size: file.size,
                })
                .collect(),
            reviews: self.reviews,
            warnings: self.warnings,
            error: self.error,
            purpose,
        })
    }
}

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn valid_assessment_cursor(cursor: &str) -> bool {
    !cursor.is_empty()
        && cursor.len() <= 4096
        && cursor
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

impl JobWire {
    fn verify_company(self, company: u64) -> Result<ImportJob, ClientError> {
        let metadata = self
            .metadata
            .map(|raw| serde_json::from_str::<Value>(&raw))
            .transpose()
            .map_err(|_| ClientError::InvalidResponse)?;
        let company_id = match metadata {
            Some(metadata) => {
                let id = row_id(&metadata, "company_id", "company_id")?;
                if id.is_some_and(|id| id != company)
                    || id.is_none() && metadata.get("correlation_version").is_some()
                {
                    return Err(ClientError::InvalidResponse);
                }
                id
            }
            None => None,
        };
        Ok(ImportJob {
            id: self.id,
            company_id,
            table_name: self.table_name,
            file_name: self.file_name,
            status: self.status,
            total_rows: self.total_rows,
            imported_rows: self.imported_rows,
            error_rows: self.error_rows,
        })
    }
}
