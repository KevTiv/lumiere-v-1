//! Internal Pilot activation preflight validation and operator maintenance
//! helpers for protected symbolic expense reports.
//!
//! All diagnostic output, `Debug` representations, and JSON reports strictly
//! redact credentials and never echo raw secret material or private artifact
//! bytes.

use std::{
    collections::BTreeSet,
    fmt,
    path::{Path, PathBuf},
};

use serde::Serialize;

use crate::{
    config::{ReportArtifactS3Config, ReportArtifactStoreConfig},
    error::ApiError,
    reports::{
        artifacts::{
            delete_symbolic_artifact_pair, reconcile_symbolic_orphans,
            verify_symbolic_artifact_pair, OrphanReconciliationMode,
        },
        common::GeneratedOwnerReportArtifactRow,
        symbolic::program::{Receipt, RunBinding},
    },
};

/// Environment configuration evaluated before activating the Internal Pilot.
///
/// `Debug` redacts every credential field and `Serialize` is intentionally not
/// implemented so raw tokens cannot be serialized into logs or reports.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct PilotPreflightInput {
    pub api_pilot_enabled: bool,
    pub gateway_pilot_enabled: Option<bool>,
    pub gateway_internal_secret: Option<String>,
    pub report_writer_token: Option<String>,
    pub spend_read_token: Option<String>,
    pub api_stdb_token: Option<String>,
    pub intake_token: Option<String>,
    pub ai_gateway_url: Option<String>,
    pub api_server_url: Option<String>,
    pub report_renderer_url: Option<String>,
    pub api_placement_generation: Option<u64>,
    pub gateway_placement_generation: Option<u64>,
    pub api_contract_version: Option<String>,
    pub gateway_contract_version: Option<String>,
}

impl fmt::Debug for PilotPreflightInput {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PilotPreflightInput")
            .field("api_pilot_enabled", &self.api_pilot_enabled)
            .field("gateway_pilot_enabled", &self.gateway_pilot_enabled)
            .field(
                "gateway_internal_secret",
                &redacted_option(&self.gateway_internal_secret),
            )
            .field(
                "report_writer_token",
                &redacted_option(&self.report_writer_token),
            )
            .field("spend_read_token", &redacted_option(&self.spend_read_token))
            .field("api_stdb_token", &redacted_option(&self.api_stdb_token))
            .field("intake_token", &redacted_option(&self.intake_token))
            .field(
                "ai_gateway_url",
                &self.ai_gateway_url.as_ref().map(|_| "<configured>"),
            )
            .field(
                "api_server_url",
                &self.api_server_url.as_ref().map(|_| "<configured>"),
            )
            .field(
                "report_renderer_url",
                &self.report_renderer_url.as_ref().map(|_| "<configured>"),
            )
            .field("api_placement_generation", &self.api_placement_generation)
            .field(
                "gateway_placement_generation",
                &self.gateway_placement_generation,
            )
            .field("api_contract_version", &self.api_contract_version)
            .field("gateway_contract_version", &self.gateway_contract_version)
            .finish()
    }
}

fn redacted_option(value: &Option<String>) -> &'static str {
    match value {
        Some(_) => "<redacted>",
        None => "<unset>",
    }
}

fn parse_generation_or_zero(raw: String) -> u64 {
    if raw.trim() != raw {
        return 0;
    }
    raw.parse::<u64>().unwrap_or(0)
}

impl PilotPreflightInput {
    /// Read preflight inputs from the current process environment.
    ///
    /// `LUMIERE_SYMBOLIC_EXPENSE_PILOT` strictly defaults to `false` unless set
    /// to the exact literal `"true"`.
    #[must_use]
    pub fn from_env() -> Self {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Pure testable constructor backed by an arbitrary key-value lookup.
    #[must_use]
    pub fn from_lookup<F>(lookup: F) -> Self
    where
        F: Fn(&str) -> Option<String>,
    {
        let api_pilot_enabled = lookup("LUMIERE_SYMBOLIC_EXPENSE_PILOT").as_deref() == Some("true");
        let gateway_pilot_enabled =
            lookup("LUMIERE_GATEWAY_SYMBOLIC_EXPENSE_PILOT").map(|value| value == "true");
        let gateway_internal_secret = lookup("LUMIERE_AI_GATEWAY_INTERNAL_SECRET");
        let report_writer_token = lookup("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN");
        let spend_read_token = lookup("AI_SPEND_READ_STDB_TOKEN");
        let api_stdb_token = lookup("STDB_TOKEN")
            .or_else(|| lookup("LUMIERE_STDB_TOKEN"))
            .or_else(|| lookup("STDB_SERVER_TOKEN"));
        let intake_token = lookup("LUMIERE_SYMBOLIC_INTAKE_TOKEN");
        let ai_gateway_url = lookup("AI_GATEWAY_URL");
        let api_server_url = lookup("LUMIERE_API_SERVER_URL");
        let report_renderer_url =
            lookup("REPORT_RENDERER_URL").or_else(|| lookup("LUMIERE_REPORT_RENDERER_URL"));
        let api_placement_generation = lookup("LUMIERE_API_PLACEMENT_GENERATION")
            .or_else(|| lookup("LUMIERE_PLACEMENT_GENERATION"))
            .map(parse_generation_or_zero);
        let gateway_placement_generation =
            lookup("LUMIERE_GATEWAY_PLACEMENT_GENERATION").map(parse_generation_or_zero);
        let api_contract_version =
            lookup("LUMIERE_API_CONTRACT_VERSION").or_else(|| lookup("LUMIERE_CONTRACT_VERSION"));
        let gateway_contract_version = lookup("LUMIERE_GATEWAY_CONTRACT_VERSION");

        Self {
            api_pilot_enabled,
            gateway_pilot_enabled,
            gateway_internal_secret,
            report_writer_token,
            spend_read_token,
            api_stdb_token,
            intake_token,
            ai_gateway_url,
            api_server_url,
            report_renderer_url,
            api_placement_generation,
            gateway_placement_generation,
            api_contract_version,
            gateway_contract_version,
        }
    }
}

/// Typed preflight validation failures. Error messages never include secret
/// values or raw URLs that could embed credentials.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PilotPreflightError {
    #[error("pilot switch is disabled on {service}; set LUMIERE_SYMBOLIC_EXPENSE_PILOT=true")]
    PilotDisabled { service: &'static str },
    #[error("required credential {name} is missing")]
    MissingSecret { name: &'static str },
    #[error("credential {name} must not be empty")]
    EmptySecret { name: &'static str },
    #[error("credential {name} must not contain leading or trailing whitespace")]
    WhitespacePaddedSecret { name: &'static str },
    #[error("credentials {first} and {second} must use distinct service principals")]
    DuplicateCredential {
        first: &'static str,
        second: &'static str,
    },
    #[error("required service URL {name} is missing")]
    MissingUrl { name: &'static str },
    #[error("service URL {name} must not be empty or whitespace-padded")]
    MalformedUrlWhitespace { name: &'static str },
    #[error("service URL {name} is not a valid URL")]
    InvalidUrl { name: &'static str },
    #[error("service URL {name} must use http or https scheme")]
    UnsupportedUrlScheme { name: &'static str },
    #[error("service URL {name} must include a non-empty host")]
    MissingUrlHost { name: &'static str },
    #[error("service URL {name} must not contain userinfo credentials")]
    UrlContainsUserinfo { name: &'static str },
    #[error("service URL {name} must be origin-only without a path")]
    UrlContainsPath { name: &'static str },
    #[error("service URL {name} must not contain a query string")]
    UrlContainsQuery { name: &'static str },
    #[error("service URL {name} must not contain a fragment")]
    UrlContainsFragment { name: &'static str },
    #[error("placement generation on {service} must be a positive integer")]
    InvalidPlacementGeneration { service: &'static str },
    #[error("placement generation mismatch between api-server ({api_generation}) and ai-gateway ({gateway_generation})")]
    PlacementGenerationMismatch {
        api_generation: u64,
        gateway_generation: u64,
    },
    #[error("contract version on {service} must be non-empty without surrounding whitespace")]
    InvalidContractVersion { service: &'static str },
    #[error("contract version mismatch between api-server ({api_version}) and ai-gateway ({gateway_version})")]
    ContractVersionMismatch {
        api_version: String,
        gateway_version: String,
    },
}

impl PilotPreflightError {
    /// Machine-readable error code suitable for JSON reports and automation.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::PilotDisabled { .. } => "pilot_disabled",
            Self::MissingSecret { .. } => "missing_secret",
            Self::EmptySecret { .. } => "empty_secret",
            Self::WhitespacePaddedSecret { .. } => "whitespace_padded_secret",
            Self::DuplicateCredential { .. } => "duplicate_credential",
            Self::MissingUrl { .. } => "missing_url",
            Self::MalformedUrlWhitespace { .. } => "malformed_url_whitespace",
            Self::InvalidUrl { .. } => "invalid_url",
            Self::UnsupportedUrlScheme { .. } => "unsupported_url_scheme",
            Self::MissingUrlHost { .. } => "missing_url_host",
            Self::UrlContainsUserinfo { .. } => "url_contains_userinfo",
            Self::UrlContainsPath { .. } => "url_contains_path",
            Self::UrlContainsQuery { .. } => "url_contains_query",
            Self::UrlContainsFragment { .. } => "url_contains_fragment",
            Self::InvalidPlacementGeneration { .. } => "invalid_placement_generation",
            Self::PlacementGenerationMismatch { .. } => "placement_generation_mismatch",
            Self::InvalidContractVersion { .. } => "invalid_contract_version",
            Self::ContractVersionMismatch { .. } => "contract_version_mismatch",
        }
    }
}

/// Redacted, JSON-serializable finding recorded in [`PilotPreflightReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotPreflightIssue {
    pub code: &'static str,
    pub message: String,
}

impl From<&PilotPreflightError> for PilotPreflightIssue {
    fn from(error: &PilotPreflightError) -> Self {
        Self {
            code: error.code(),
            message: error.to_string(),
        }
    }
}

/// Redacted preflight validation outcome for Internal Pilot activation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotPreflightReport {
    pub ok: bool,
    pub api_pilot_enabled: bool,
    pub gateway_pilot_enabled: Option<bool>,
    pub configured_principals: Vec<&'static str>,
    pub validated_urls: Vec<&'static str>,
    pub api_placement_generation: Option<u64>,
    pub gateway_placement_generation: Option<u64>,
    pub api_contract_version: Option<String>,
    pub gateway_contract_version: Option<String>,
    pub issues: Vec<PilotPreflightIssue>,
}

/// Validate all deployment prerequisites required to enable the Internal Pilot.
#[must_use]
pub fn validate_pilot_preflight(input: &PilotPreflightInput) -> PilotPreflightReport {
    let mut errors: Vec<PilotPreflightError> = Vec::new();
    let mut configured_principals: Vec<&'static str> = Vec::with_capacity(5);
    let mut validated_urls: Vec<&'static str> = Vec::with_capacity(3);

    if !input.api_pilot_enabled {
        errors.push(PilotPreflightError::PilotDisabled {
            service: "api-server",
        });
    }
    if input.gateway_pilot_enabled == Some(false) {
        errors.push(PilotPreflightError::PilotDisabled {
            service: "ai-gateway",
        });
    }

    let principals: [(&'static str, Option<&str>, bool); 5] = [
        (
            "LUMIERE_AI_GATEWAY_INTERNAL_SECRET",
            input.gateway_internal_secret.as_deref(),
            true,
        ),
        (
            "LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN",
            input.report_writer_token.as_deref(),
            true,
        ),
        (
            "AI_SPEND_READ_STDB_TOKEN",
            input.spend_read_token.as_deref(),
            true,
        ),
        ("STDB_TOKEN", input.api_stdb_token.as_deref(), true),
        (
            "LUMIERE_SYMBOLIC_INTAKE_TOKEN",
            input.intake_token.as_deref(),
            false,
        ),
    ];

    let mut non_empty_principals: Vec<(&'static str, &str)> = Vec::with_capacity(5);
    for (name, value, required) in principals {
        match value {
            None if required => errors.push(PilotPreflightError::MissingSecret { name }),
            None => {}
            Some(raw) => {
                configured_principals.push(name);
                if raw.is_empty() {
                    errors.push(PilotPreflightError::EmptySecret { name });
                } else {
                    if raw.trim() != raw {
                        errors.push(PilotPreflightError::WhitespacePaddedSecret { name });
                    }
                    let normalized = raw.trim();
                    if normalized.is_empty() {
                        errors.push(PilotPreflightError::EmptySecret { name });
                    } else {
                        non_empty_principals.push((name, normalized));
                    }
                }
            }
        }
    }

    for (index, &(left_name, left_val)) in non_empty_principals.iter().enumerate() {
        for &(right_name, right_val) in &non_empty_principals[index + 1..] {
            if left_val == right_val {
                errors.push(PilotPreflightError::DuplicateCredential {
                    first: left_name,
                    second: right_name,
                });
            }
        }
    }

    let urls: [(&'static str, Option<&str>, bool); 3] = [
        ("AI_GATEWAY_URL", input.ai_gateway_url.as_deref(), true),
        (
            "LUMIERE_API_SERVER_URL",
            input.api_server_url.as_deref(),
            true,
        ),
        (
            "REPORT_RENDERER_URL",
            input.report_renderer_url.as_deref(),
            false,
        ),
    ];

    for (name, value, required) in urls {
        match value {
            None if required => errors.push(PilotPreflightError::MissingUrl { name }),
            None => {}
            Some(raw) => match validate_origin_url(name, raw) {
                Ok(()) => validated_urls.push(name),
                Err(error) => errors.push(error),
            },
        }
    }

    if input.api_placement_generation == Some(0) {
        errors.push(PilotPreflightError::InvalidPlacementGeneration {
            service: "api-server",
        });
    }
    if input.gateway_placement_generation == Some(0) {
        errors.push(PilotPreflightError::InvalidPlacementGeneration {
            service: "ai-gateway",
        });
    }
    if let (Some(api_generation), Some(gateway_generation)) = (
        input.api_placement_generation,
        input.gateway_placement_generation,
    ) {
        if api_generation > 0 && gateway_generation > 0 && api_generation != gateway_generation {
            errors.push(PilotPreflightError::PlacementGenerationMismatch {
                api_generation,
                gateway_generation,
            });
        }
    }

    let api_contract_valid = validate_contract_version(
        "api-server",
        input.api_contract_version.as_deref(),
        &mut errors,
    );
    let gateway_contract_valid = validate_contract_version(
        "ai-gateway",
        input.gateway_contract_version.as_deref(),
        &mut errors,
    );
    if let (Some(api_version), Some(gateway_version)) = (api_contract_valid, gateway_contract_valid)
    {
        if api_version != gateway_version {
            errors.push(PilotPreflightError::ContractVersionMismatch {
                api_version: api_version.to_owned(),
                gateway_version: gateway_version.to_owned(),
            });
        }
    }

    let issues: Vec<PilotPreflightIssue> = errors.iter().map(PilotPreflightIssue::from).collect();
    PilotPreflightReport {
        ok: issues.is_empty(),
        api_pilot_enabled: input.api_pilot_enabled,
        gateway_pilot_enabled: input.gateway_pilot_enabled,
        configured_principals,
        validated_urls,
        api_placement_generation: input.api_placement_generation,
        gateway_placement_generation: input.gateway_placement_generation,
        api_contract_version: api_contract_valid.map(str::to_owned),
        gateway_contract_version: gateway_contract_valid.map(str::to_owned),
        issues,
    }
}

fn validate_contract_version<'a>(
    service: &'static str,
    raw: Option<&'a str>,
    errors: &mut Vec<PilotPreflightError>,
) -> Option<&'a str> {
    let value = raw?;
    if value.is_empty() || value.trim() != value {
        errors.push(PilotPreflightError::InvalidContractVersion { service });
        None
    } else {
        Some(value)
    }
}

/// Validate that a service URL is strictly origin-only (`http` or `https`,
/// non-empty host, no userinfo, no path beyond empty/`/`, no query, no fragment).
///
/// # Errors
///
/// Returns a [`PilotPreflightError`] variant describing the structural violation
/// without echoing the raw URL string.
pub fn validate_origin_url(name: &'static str, raw: &str) -> Result<(), PilotPreflightError> {
    if raw.is_empty() || raw.trim() != raw {
        return Err(PilotPreflightError::MalformedUrlWhitespace { name });
    }
    let parsed = url::Url::parse(raw).map_err(|_| PilotPreflightError::InvalidUrl { name })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(PilotPreflightError::UnsupportedUrlScheme { name });
    }
    if matches!(parsed.host_str(), None | Some("")) {
        return Err(PilotPreflightError::MissingUrlHost { name });
    }
    let authority_has_at = raw
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
        .is_some_and(|authority| authority.contains('@'));
    if !parsed.username().is_empty() || parsed.password().is_some() || authority_has_at {
        return Err(PilotPreflightError::UrlContainsUserinfo { name });
    }
    if parsed.query().is_some() || raw.contains('?') {
        return Err(PilotPreflightError::UrlContainsQuery { name });
    }
    if parsed.fragment().is_some() || raw.contains('#') {
        return Err(PilotPreflightError::UrlContainsFragment { name });
    }
    if !matches!(parsed.path(), "" | "/") {
        return Err(PilotPreflightError::UrlContainsPath { name });
    }
    Ok(())
}

/// Errors returned by operator maintenance commands (`symbolic_pilot_ops`).
#[derive(Debug, thiserror::Error)]
pub enum PilotOpsError {
    #[error("invalid report artifact store configuration: {0}")]
    InvalidStoreConfig(String),
    #[error("failed to read input file {path}: {source}")]
    ReadInputFile {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("invalid JSON in {label}: {source}")]
    InvalidJson {
        label: &'static str,
        #[source]
        source: serde_json::Error,
    },
    #[error("artifact operation failed: {0}")]
    Artifact(String),
}

impl From<ApiError> for PilotOpsError {
    fn from(error: ApiError) -> Self {
        match error {
            ApiError::Internal(detail) => Self::Artifact(detail),
            other => Self::Artifact(other.to_string()),
        }
    }
}

/// Load a report artifact store configuration from environment variables for
/// operator maintenance commands.
///
/// Accepts either local directory variables (`REPORT_ARTIFACT_STORE_DIR` or
/// `LUMIERE_REPORT_ARTIFACT_DIR`) or S3 variables matching `api-server/src/config.rs`
/// (`LUMIERE_REPORT_ARTIFACT_BACKEND=s3` + `LUMIERE_REPORT_S3_*`). Plaintext
/// `http://` S3 endpoints are permitted only in non-production environments when
/// the effective request host resolves to loopback (`127.0.0.1`, `localhost`,
/// or `[::1]`).
///
/// # Errors
///
/// Returns [`PilotOpsError::InvalidStoreConfig`] if required storage settings
/// are missing or invalid.
pub fn load_report_artifact_store_from_env() -> Result<ReportArtifactStoreConfig, PilotOpsError> {
    load_report_artifact_store_from_lookup(stdb_config::runtime_is_production(), |name| {
        std::env::var(name).ok()
    })
}

/// Pure testable store configuration loader.
///
/// # Errors
///
/// Returns [`PilotOpsError::InvalidStoreConfig`] if required storage settings
/// are missing or invalid.
pub fn load_report_artifact_store_from_lookup<F>(
    production: bool,
    lookup: F,
) -> Result<ReportArtifactStoreConfig, PilotOpsError>
where
    F: Fn(&str) -> Option<String>,
{
    let explicit_backend = lookup("LUMIERE_REPORT_ARTIFACT_BACKEND")
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let has_s3_hints = lookup("LUMIERE_REPORT_S3_ENDPOINT")
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
        || lookup("LUMIERE_REPORT_S3_BUCKET")
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());

    let backend = match explicit_backend.as_deref() {
        Some(value) => value,
        None if has_s3_hints => "s3",
        None if production => {
            return Err(PilotOpsError::InvalidStoreConfig(
                "LUMIERE_REPORT_ARTIFACT_BACKEND=s3 is required in production".into(),
            ));
        }
        None => "local",
    };

    match backend {
        "local" if production => Err(PilotOpsError::InvalidStoreConfig(
            "local report artifact backend is not allowed in production".into(),
        )),
        "local" => {
            let dir = lookup("REPORT_ARTIFACT_STORE_DIR")
                .or_else(|| lookup("LUMIERE_REPORT_ARTIFACT_DIR"))
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    PilotOpsError::InvalidStoreConfig(
                        "REPORT_ARTIFACT_STORE_DIR or LUMIERE_REPORT_ARTIFACT_DIR is required for local backend".into(),
                    )
                })?;
            Ok(ReportArtifactStoreConfig::Local {
                root: PathBuf::from(dir),
            })
        }
        "s3" => {
            let required = |name: &'static str| -> Result<String, PilotOpsError> {
                let value = lookup(name).ok_or_else(|| {
                    PilotOpsError::InvalidStoreConfig(format!(
                        "{name} is required when report artifact backend is s3"
                    ))
                })?;
                let trimmed = value.trim();
                if trimmed.is_empty() || trimmed != value {
                    return Err(PilotOpsError::InvalidStoreConfig(format!(
                        "{name} must be non-empty without surrounding whitespace"
                    )));
                }
                Ok(value)
            };

            let endpoint_raw = required("LUMIERE_REPORT_S3_ENDPOINT")?;
            validate_origin_url("LUMIERE_REPORT_S3_ENDPOINT", &endpoint_raw)
                .map_err(|error| PilotOpsError::InvalidStoreConfig(error.to_string()))?;
            let endpoint = endpoint_raw.trim_end_matches('/').to_owned();
            let bucket = required("LUMIERE_REPORT_S3_BUCKET")?;
            let region = required("LUMIERE_REPORT_S3_REGION")?;
            let access_key_id = required("LUMIERE_REPORT_S3_ACCESS_KEY_ID")?;
            let secret_access_key = required("LUMIERE_REPORT_S3_SECRET_ACCESS_KEY")?;

            if !endpoint.starts_with("https://")
                && (production || !is_loopback_s3_endpoint(&endpoint, &bucket))
            {
                return Err(PilotOpsError::InvalidStoreConfig(
                    "LUMIERE_REPORT_S3_ENDPOINT must use https outside non-production loopback testing".into(),
                ));
            }

            let prefix = lookup("LUMIERE_REPORT_S3_PREFIX")
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or("owner-reports")
                .trim_matches('/')
                .to_owned();
            if prefix.is_empty()
                || prefix.contains('\\')
                || prefix
                    .split('/')
                    .any(|segment| segment.is_empty() || segment == "." || segment == "..")
            {
                return Err(PilotOpsError::InvalidStoreConfig(
                    "LUMIERE_REPORT_S3_PREFIX must be a safe object-key prefix".into(),
                ));
            }

            Ok(ReportArtifactStoreConfig::S3(ReportArtifactS3Config {
                endpoint,
                bucket,
                region,
                access_key_id,
                secret_access_key,
                prefix,
            }))
        }
        other => Err(PilotOpsError::InvalidStoreConfig(format!(
            "unsupported LUMIERE_REPORT_ARTIFACT_BACKEND '{other}' (expected local or s3)"
        ))),
    }
}

fn is_loopback_s3_endpoint(endpoint: &str, bucket: &str) -> bool {
    let Some(rest) = endpoint.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = if authority.starts_with('[') {
        authority
            .split_once(']')
            .map(|(ipv6, _)| format!("{ipv6}]"))
            .unwrap_or_default()
    } else {
        authority
            .split_once(':')
            .map_or(authority, |(host_part, _)| host_part)
            .to_owned()
    };
    let virtual_hosted = format!("{bucket}.{host}");
    matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]")
        || matches!(virtual_hosted.as_str(), "127.0.0.1" | "localhost")
}

/// Redacted summary returned by `verify-pair`. Never includes PDF bytes or
/// private context fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyPairOutcome {
    pub ok: bool,
    pub artifact_key: String,
    pub pdf_bytes: usize,
    pub is_work_program: bool,
}

/// Verify a symbolic PDF and its `.pdf.private.json` sidecar from JSON inputs.
///
/// # Errors
///
/// Returns [`PilotOpsError`] if input files cannot be read/parsed or if pair
/// verification fails closed.
pub async fn verify_pair_from_files(
    store: &ReportArtifactStoreConfig,
    row_json_path: &Path,
    organization_id: u64,
    actor: &str,
    program_paths: Option<(&Path, &Path)>,
) -> Result<VerifyPairOutcome, PilotOpsError> {
    crate::install_rustls_crypto_provider();
    let row_raw = read_text_file(row_json_path).await?;
    let row: GeneratedOwnerReportArtifactRow =
        serde_json::from_str(&row_raw).map_err(|source| PilotOpsError::InvalidJson {
            label: "row-json",
            source,
        })?;
    let expected_program = match program_paths {
        Some((run_path, receipt_path)) => {
            let run_raw = read_text_file(run_path).await?;
            let receipt_raw = read_text_file(receipt_path).await?;
            let run: RunBinding =
                serde_json::from_str(&run_raw).map_err(|source| PilotOpsError::InvalidJson {
                    label: "run-json",
                    source,
                })?;
            let receipt: Receipt = serde_json::from_str(&receipt_raw).map_err(|source| {
                PilotOpsError::InvalidJson {
                    label: "receipt-json",
                    source,
                }
            })?;
            Some((run, receipt))
        }
        None => None,
    };
    let verified = verify_symbolic_artifact_pair(
        store,
        &row,
        organization_id,
        actor,
        expected_program
            .as_ref()
            .map(|(run, receipt)| (run, receipt)),
    )
    .await?;
    Ok(VerifyPairOutcome {
        ok: true,
        artifact_key: row.artifact_key,
        pdf_bytes: verified.pdf_bytes.len(),
        is_work_program: verified.is_work_program,
    })
}

/// Structured JSON report returned by `reconcile-orphans`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileOrphansReport {
    pub ok: bool,
    pub mode: &'static str,
    pub grace_seconds: u64,
    pub referenced_count: usize,
    pub unreferenced_pairs: Vec<String>,
    pub unreferenced_half_orphans: Vec<String>,
    pub corrupted_referenced_pairs: Vec<String>,
    pub skipped_within_grace: Vec<String>,
    pub deleted_objects: Vec<String>,
}

/// Reconcile symbolic report orphans against a JSON array of persisted
/// referenced artifact keys.
///
/// # Errors
///
/// Returns [`PilotOpsError`] if the referenced-keys file cannot be read/parsed
/// or if object-store listing/deletion fails.
pub async fn reconcile_orphans_from_file(
    store: &ReportArtifactStoreConfig,
    referenced_keys_path: &Path,
    now_unix: i64,
    grace_seconds: u64,
    execute: bool,
) -> Result<ReconcileOrphansReport, PilotOpsError> {
    crate::install_rustls_crypto_provider();
    let raw = read_text_file(referenced_keys_path).await?;
    let keys: Vec<String> =
        serde_json::from_str(&raw).map_err(|source| PilotOpsError::InvalidJson {
            label: "referenced-keys-file",
            source,
        })?;
    let referenced: BTreeSet<String> = keys.into_iter().collect();
    let mode = if execute {
        OrphanReconciliationMode::Delete
    } else {
        OrphanReconciliationMode::DryRun
    };
    let plan =
        reconcile_symbolic_orphans(store, &referenced, now_unix, grace_seconds, mode).await?;
    Ok(ReconcileOrphansReport {
        ok: true,
        mode: if execute { "execute" } else { "dry_run" },
        grace_seconds,
        referenced_count: referenced.len(),
        unreferenced_pairs: plan.unreferenced_pairs,
        unreferenced_half_orphans: plan.unreferenced_half_orphans,
        corrupted_referenced_pairs: plan.corrupted_referenced_pairs,
        skipped_within_grace: plan.skipped_within_grace,
        deleted_objects: plan.deleted_objects,
    })
}

/// Structured JSON outcome returned by `delete-pair`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletePairOutcome {
    pub ok: bool,
    pub artifact_key: String,
    pub pdf_deleted: bool,
    pub sidecar_deleted: bool,
}

/// Explicitly delete a symbolic PDF and its `.pdf.private.json` sibling.
///
/// # Errors
///
/// Returns [`PilotOpsError`] if the key is not a valid symbolic PDF key or if
/// the object store returns an error.
pub async fn delete_pair_by_key(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<DeletePairOutcome, PilotOpsError> {
    crate::install_rustls_crypto_provider();
    let outcome = delete_symbolic_artifact_pair(store, artifact_key).await?;
    Ok(DeletePairOutcome {
        ok: true,
        artifact_key: artifact_key.to_owned(),
        pdf_deleted: outcome.pdf_deleted,
        sidecar_deleted: outcome.sidecar_deleted,
    })
}

async fn read_text_file(path: &Path) -> Result<String, PilotOpsError> {
    tokio::fs::read_to_string(path)
        .await
        .map_err(|source| PilotOpsError::ReadInputFile {
            path: path.to_path_buf(),
            source,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn valid_input() -> PilotPreflightInput {
        PilotPreflightInput {
            api_pilot_enabled: true,
            gateway_pilot_enabled: Some(true),
            gateway_internal_secret: Some("gw-internal-secret-alpha-01".into()),
            report_writer_token: Some("writer-token-beta-02".into()),
            spend_read_token: Some("spend-reader-gamma-03".into()),
            api_stdb_token: Some("api-stdb-delta-04".into()),
            intake_token: Some("intake-token-epsilon-05".into()),
            ai_gateway_url: Some("https://ai-gateway.internal:3001".into()),
            api_server_url: Some("https://api-server.internal:8082".into()),
            report_renderer_url: Some("http://127.0.0.1:8090/".into()),
            api_placement_generation: Some(4),
            gateway_placement_generation: Some(4),
            api_contract_version: Some("v0.3.197".into()),
            gateway_contract_version: Some("v0.3.197".into()),
        }
    }

    #[test]
    fn valid_distinct_principals_and_origin_urls_pass_preflight() {
        let input = valid_input();
        let report = validate_pilot_preflight(&input);
        assert!(report.ok, "unexpected issues: {:?}", report.issues);
        assert!(report.issues.is_empty());
        assert_eq!(report.configured_principals.len(), 5);
        assert_eq!(report.validated_urls.len(), 3);
    }

    #[test]
    fn pilot_defaults_to_disabled_and_fails_when_unset() {
        let empty = PilotPreflightInput::from_lookup(|_| None);
        assert!(!empty.api_pilot_enabled);
        assert_eq!(empty.gateway_pilot_enabled, None);

        let mut input = valid_input();
        input.api_pilot_enabled = false;
        let report = validate_pilot_preflight(&input);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "pilot_disabled" && issue.message.contains("api-server")));

        let mut gw_disabled = valid_input();
        gw_disabled.gateway_pilot_enabled = Some(false);
        let gw_report = validate_pilot_preflight(&gw_disabled);
        assert!(!gw_report.ok);
        assert!(gw_report
            .issues
            .iter()
            .any(|issue| issue.code == "pilot_disabled" && issue.message.contains("ai-gateway")));
    }

    #[test]
    fn intake_token_and_renderer_url_are_optional_when_unset() {
        let mut input = valid_input();
        input.intake_token = None;
        input.report_renderer_url = None;
        input.gateway_pilot_enabled = None;
        input.api_placement_generation = None;
        input.gateway_placement_generation = None;
        input.api_contract_version = None;
        input.gateway_contract_version = None;
        let report = validate_pilot_preflight(&input);
        assert!(report.ok, "unexpected issues: {:?}", report.issues);
        assert_eq!(report.configured_principals.len(), 4);
        assert_eq!(report.validated_urls.len(), 2);
    }

    #[test]
    fn every_pairwise_secret_collision_is_rejected_without_leaking_secret() {
        let shared = "SUPER-SECRET-COLLISION-VALUE-9999";
        let set_field = |input: &mut PilotPreflightInput, idx: usize, val: &str| match idx {
            0 => input.gateway_internal_secret = Some(val.into()),
            1 => input.report_writer_token = Some(val.into()),
            2 => input.spend_read_token = Some(val.into()),
            3 => input.api_stdb_token = Some(val.into()),
            4 => input.intake_token = Some(val.into()),
            _ => unreachable!(),
        };

        for left in 0..5 {
            for right in (left + 1)..5 {
                let mut input = valid_input();
                set_field(&mut input, left, shared);
                set_field(&mut input, right, shared);
                let report = validate_pilot_preflight(&input);
                assert!(
                    !report.ok,
                    "collision between principal {left} and {right} should fail"
                );
                assert!(
                    report
                        .issues
                        .iter()
                        .any(|issue| issue.code == "duplicate_credential"),
                    "expected duplicate_credential for ({left}, {right}), got {:?}",
                    report.issues
                );
                let json = serde_json::to_string(&report).expect("serialize report");
                assert!(
                    !json.contains(shared),
                    "preflight JSON must never leak secret material"
                );
                let debug_input = format!("{input:?}");
                assert!(
                    !debug_input.contains(shared),
                    "Debug output must redact secret material"
                );
            }
        }
    }

    #[test]
    fn empty_and_whitespace_padded_secrets_are_rejected() {
        for bad in [
            "",
            "   ",
            " UNIQUE-RAW-TOK-777",
            "UNIQUE-RAW-TOK-777 ",
            "\tUNIQUE-RAW-TOK-777\n",
        ] {
            let mut input = valid_input();
            input.report_writer_token = Some(bad.into());
            let report = validate_pilot_preflight(&input);
            assert!(!report.ok, "bad secret '{bad}' should fail");
            assert!(report
                .issues
                .iter()
                .any(|issue| matches!(issue.code, "empty_secret" | "whitespace_padded_secret")));
            let json = serde_json::to_string(&report).expect("serialize report");
            assert!(!json.contains("UNIQUE-RAW-TOK-777"));
        }

        let mut empty_intake = valid_input();
        empty_intake.intake_token = Some("".into());
        assert!(!validate_pilot_preflight(&empty_intake).ok);

        let mut padded_intake = valid_input();
        padded_intake.intake_token = Some(" intake-padded ".into());
        let report = validate_pilot_preflight(&padded_intake);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "whitespace_padded_secret"));
    }

    #[test]
    fn non_origin_urls_are_rejected_and_userinfo_is_never_leaked() {
        let bad_cases = [
            ("https://gateway.internal/v1", "url_contains_path"),
            ("https://gateway.internal//", "url_contains_path"),
            ("https://gateway.internal?foo=bar", "url_contains_query"),
            ("https://gateway.internal?", "url_contains_query"),
            ("https://gateway.internal#section", "url_contains_fragment"),
            ("https://gateway.internal#", "url_contains_fragment"),
            (
                "https://topsecretuser:topsecretpass@gateway.internal",
                "url_contains_userinfo",
            ),
            ("https://@gateway.internal", "url_contains_userinfo"),
            ("ftp://gateway.internal", "unsupported_url_scheme"),
            (" https://gateway.internal ", "malformed_url_whitespace"),
            ("", "malformed_url_whitespace"),
            ("not-a-url", "invalid_url"),
        ];

        for (bad_url, expected_code) in bad_cases {
            let mut input = valid_input();
            input.ai_gateway_url = Some(bad_url.into());
            let report = validate_pilot_preflight(&input);
            assert!(!report.ok, "URL '{bad_url}' should fail");
            assert!(
                report
                    .issues
                    .iter()
                    .any(|issue| issue.code == expected_code),
                "URL '{bad_url}' expected {expected_code}, got {:?}",
                report.issues
            );
            let json = serde_json::to_string(&report).expect("serialize report");
            assert!(!json.contains("topsecretuser"));
            assert!(!json.contains("topsecretpass"));
        }
    }

    #[test]
    fn mismatched_or_invalid_placement_and_contract_versions_fail() {
        let mut mismatch_placement = valid_input();
        mismatch_placement.gateway_placement_generation = Some(5);
        let report = validate_pilot_preflight(&mismatch_placement);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "placement_generation_mismatch"));

        let mut zero_placement = valid_input();
        zero_placement.api_placement_generation = Some(0);
        let report = validate_pilot_preflight(&zero_placement);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "invalid_placement_generation"));

        let mut mismatch_contract = valid_input();
        mismatch_contract.gateway_contract_version = Some("v0.3.198".into());
        let report = validate_pilot_preflight(&mismatch_contract);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "contract_version_mismatch"));

        let mut padded_contract = valid_input();
        padded_contract.api_contract_version = Some(" v0.3.197 ".into());
        let report = validate_pilot_preflight(&padded_contract);
        assert!(!report.ok);
        assert!(report
            .issues
            .iter()
            .any(|issue| issue.code == "invalid_contract_version"));
    }

    #[test]
    fn from_lookup_and_secret_redaction_hold_across_debug_and_json() {
        let env: HashMap<&str, &str> = HashMap::from([
            ("LUMIERE_SYMBOLIC_EXPENSE_PILOT", "true"),
            ("LUMIERE_GATEWAY_SYMBOLIC_EXPENSE_PILOT", "true"),
            ("LUMIERE_AI_GATEWAY_INTERNAL_SECRET", "s-gw-11111"),
            ("LUMIERE_SYMBOLIC_REPORT_WRITER_TOKEN", "s-writer-22222"),
            ("AI_SPEND_READ_STDB_TOKEN", "s-reader-33333"),
            ("LUMIERE_STDB_TOKEN", "s-api-44444"),
            ("LUMIERE_SYMBOLIC_INTAKE_TOKEN", "s-intake-55555"),
            ("AI_GATEWAY_URL", "https://gw.example.test"),
            ("LUMIERE_API_SERVER_URL", "https://api.example.test"),
            ("REPORT_RENDERER_URL", "http://127.0.0.1:8090"),
            ("LUMIERE_API_PLACEMENT_GENERATION", "7"),
            ("LUMIERE_GATEWAY_PLACEMENT_GENERATION", "7"),
            ("LUMIERE_API_CONTRACT_VERSION", "v0.3.197"),
            ("LUMIERE_GATEWAY_CONTRACT_VERSION", "v0.3.197"),
        ]);
        let input = PilotPreflightInput::from_lookup(|key| env.get(key).map(|v| (*v).to_owned()));
        let report = validate_pilot_preflight(&input);
        assert!(report.ok, "unexpected issues: {:?}", report.issues);

        let serialized = format!(
            "{:?}\n{:?}\n{}",
            input,
            report,
            serde_json::to_string(&report).expect("serialize report")
        );
        for secret in [
            "s-gw-11111",
            "s-writer-22222",
            "s-reader-33333",
            "s-api-44444",
            "s-intake-55555",
        ] {
            assert!(
                !serialized.contains(secret),
                "secret {secret} leaked into output"
            );
        }
    }

    #[test]
    fn store_loader_enforces_https_in_prod_and_allows_nonprod_loopback_s3() {
        let base: HashMap<&str, &str> = HashMap::from([
            ("LUMIERE_REPORT_ARTIFACT_BACKEND", "s3"),
            ("LUMIERE_REPORT_S3_ENDPOINT", "http://0.0.1:19999"),
            ("LUMIERE_REPORT_S3_BUCKET", "127"),
            ("LUMIERE_REPORT_S3_REGION", "us-east-1"),
            ("LUMIERE_REPORT_S3_ACCESS_KEY_ID", "fixture"),
            ("LUMIERE_REPORT_S3_SECRET_ACCESS_KEY", "test-secret"),
            ("LUMIERE_REPORT_S3_PREFIX", "reports"),
        ]);

        let nonprod = load_report_artifact_store_from_lookup(false, |key| {
            base.get(key).map(|value| (*value).to_owned())
        });
        assert!(matches!(nonprod, Ok(ReportArtifactStoreConfig::S3(_))));

        let prod = load_report_artifact_store_from_lookup(true, |key| {
            base.get(key).map(|value| (*value).to_owned())
        });
        assert!(prod.is_err());

        let mut remote_http = base.clone();
        remote_http.insert("LUMIERE_REPORT_S3_ENDPOINT", "http://objects.example.test");
        assert!(load_report_artifact_store_from_lookup(false, |key| {
            remote_http.get(key).map(|value| (*value).to_owned())
        })
        .is_err());
    }
}
