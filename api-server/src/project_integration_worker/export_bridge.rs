//! Transport for explicitly queued, pre-staged project documents.
//! See docs/project-export-bridge.md for the receiving gateway's contract.
//! The operator configures destinations. An intent can never supply a URL,
//! credentials, payroll values, invoice contents, or an acceptance receipt.

use std::{env, ffi::OsString, time::Duration};

use anyhow::{bail, ensure, Context, Result};
use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::Delivery;

const MAX_REPLY: usize = 8 * 1024;
const TIMEOUT: Duration = Duration::from_secs(8);
const REVIEW: &str = "Project document delivery requires provider review";

#[derive(Clone, Copy)]
enum Operation {
    Payroll,
    EInvoice,
}

pub(super) struct ExportBridge {
    operation: Operation,
    organization_id: u64,
    company_id: u64,
    origin: Url,
    client: Client,
    submit_timeout: Duration,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Artifact {
    provider: String,
    document_id: String,
    document_sha256: String,
}

/// String IDs preserve the full u64 range through JSON gateways.
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Submission {
    delivery_id: String,
    provider: String,
    operation: String,
    organization_id: String,
    company_id: String,
    project_id: String,
    intent_id: String,
    document_id: String,
    document_sha256: String,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", deny_unknown_fields)]
enum Lookup {
    NotFound {
        delivery_id: String,
    },
    Verified {
        submission: Box<Submission>,
        provider_reference: String,
    },
}

impl ExportBridge {
    pub(super) fn from_env() -> Result<Vec<Self>> {
        let mut adapters = Vec::new();
        for operation in [Operation::Payroll, Operation::EInvoice] {
            if let Some(adapter) = Self::configured(operation, |key| env::var_os(key))? {
                adapters.push(adapter);
            }
        }
        Ok(adapters)
    }

    fn configured(
        operation: Operation,
        read: impl Fn(&str) -> Option<OsString>,
    ) -> Result<Option<Self>> {
        let prefix = match operation {
            Operation::Payroll => "LUMIERE_PROJECT_PAYROLL_BRIDGE",
            Operation::EInvoice => "LUMIERE_PROJECT_EINVOICE_BRIDGE",
        };
        let values = ["ORGANIZATION_ID", "COMPANY_ID", "URL", "TOKEN"]
            .map(|field| read(&format!("{prefix}_{field}")));
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        // Never attach a token, URL, response body, or raw HTTP error to logs.
        let [Some(org), Some(company), Some(url), Some(token)] = values
            .each_ref()
            .map(|value| value.as_ref().and_then(|v| v.to_str()))
        else {
            bail!("{prefix} requires organization, company, HTTPS origin and token");
        };
        let scope = |value: &str| {
            value
                .parse::<u64>()
                .ok()
                .filter(|id| *id != 0 && id.to_string() == value)
                .with_context(|| format!("{prefix} requires positive decimal scope IDs"))
        };
        let organization_id = scope(org)?;
        let company_id = scope(company)?;
        let origin = Url::parse(url)
            .ok()
            .filter(|url| {
                url.scheme() == "https" && url.host_str().is_some() && url.port() != Some(0)
            })
            .context("Project export bridge requires an HTTPS origin")?;
        let canonical = origin.origin().ascii_serialization();
        ensure!(
            url == canonical || url == format!("{canonical}/"),
            "Project export bridge requires a bare HTTPS origin without path or credentials"
        );
        ensure!(
            !token.is_empty() && token.len() <= 4096 && token.bytes().all(|b| b.is_ascii_graphic()),
            "Invalid project export bridge credential"
        );
        let mut bearer = header::HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| anyhow::anyhow!("Invalid project export bridge credential"))?;
        bearer.set_sensitive(true);
        let mut headers = header::HeaderMap::new();
        headers.insert(header::AUTHORIZATION, bearer);
        headers.insert(
            header::ACCEPT,
            header::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
        crate::install_rustls_crypto_provider();
        let client = Client::builder()
            .default_headers(headers)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(TIMEOUT)
            .build()
            .map_err(|_| anyhow::anyhow!("Cannot initialize project export bridge"))?;
        Ok(Some(Self {
            operation,
            organization_id,
            company_id,
            origin,
            client,
            submit_timeout: TIMEOUT,
        }))
    }

    pub(super) fn organization_id(&self) -> u64 {
        self.organization_id
    }
    pub(super) fn company_id(&self) -> u64 {
        self.company_id
    }
    pub(super) fn intent_type(&self) -> &'static str {
        match self.operation {
            Operation::Payroll => "payroll_export",
            Operation::EInvoice => "e_invoice",
        }
    }

    pub(super) fn provider_key(&self) -> &'static str {
        match self.operation {
            Operation::Payroll => "payroll_bridge",
            Operation::EInvoice => "einvoice_bridge",
        }
    }

    pub(super) fn delivery_id(&self, intent: &Delivery) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!(
                "lumiere:project:{}:v1:{}:{}:{}",
                self.intent_type(),
                self.organization_id,
                self.company_id,
                intent.id
            ))
        )
    }

    fn submission(&self, intent: &Delivery, delivery_id: &str) -> Result<Submission> {
        ensure!(
            intent.organization_id == self.organization_id
                && intent.company_id == self.company_id
                && intent.id > 0
                && intent.project_id > 0
                && intent.intent_type == self.intent_type()
                && self.delivery_id(intent) == delivery_id
                && intent.payload.len() <= 1024,
            REVIEW
        );
        let artifact: Artifact =
            serde_json::from_str(&intent.payload).map_err(|_| anyhow::anyhow!(REVIEW))?;
        ensure!(
            artifact.provider == self.provider_key()
                && (1..=128).contains(&artifact.document_id.len())
                && !matches!(artifact.document_id.as_str(), "." | "..")
                && artifact
                    .document_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
                && artifact.document_sha256.len() == 64
                && artifact
                    .document_sha256
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
            REVIEW
        );
        Ok(Submission {
            delivery_id: delivery_id.to_owned(),
            provider: artifact.provider,
            operation: self.intent_type().into(),
            organization_id: self.organization_id.to_string(),
            company_id: self.company_id.to_string(),
            project_id: intent.project_id.to_string(),
            intent_id: intent.id.to_string(),
            document_id: artifact.document_id,
            document_sha256: artifact.document_sha256,
        })
    }

    async fn lookup(&self, url: &Url, expected: &Submission) -> Result<Option<String>> {
        let mut response = self
            .client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| anyhow::anyhow!(REVIEW))?;
        let status = response.status();
        ensure!(
            matches!(status, StatusCode::OK | StatusCode::NOT_FOUND),
            REVIEW
        );
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| anyhow::anyhow!(REVIEW))?
        {
            ensure!(chunk.len() <= MAX_REPLY - body.len(), REVIEW);
            body.extend_from_slice(&chunk);
        }
        let reply: Lookup = serde_json::from_slice(&body).map_err(|_| anyhow::anyhow!(REVIEW))?;
        match reply {
            Lookup::NotFound { delivery_id }
                if status == StatusCode::NOT_FOUND && delivery_id == expected.delivery_id =>
            {
                Ok(None)
            }
            Lookup::Verified {
                submission,
                provider_reference,
            } if status == StatusCode::OK
                && submission.as_ref() == expected
                && valid_reference(&provider_reference, expected) =>
            {
                Ok(Some(provider_reference))
            }
            _ => bail!(REVIEW),
        }
    }

    /// The caller must win the durable claim before passing a fresh queued row.
    /// On recovery only a lookup is permitted, even when the provider returns 404.
    pub(super) async fn deliver(
        &self,
        intent: &Delivery,
        delivery_id: &str,
        claimed_before: bool,
    ) -> Result<String> {
        ensure!(
            matches!(
                (intent.status.as_str(), claimed_before),
                ("delivery_queued", false) | ("delivery_claimed", true)
            ),
            REVIEW
        );
        let submission = self.submission(intent, delivery_id)?;
        let mut url = self.origin.clone();
        url.set_path(&format!("/v1/project-deliveries/{delivery_id}"));
        if let Some(reference) = self.lookup(&url, &submission).await? {
            return Ok(reference);
        }
        ensure!(!claimed_before, REVIEW);
        // Even a 2xx, timeout or conflict is uncertain. Only a separate read
        // proving the exact request and final provider acceptance can complete.
        let _ = self
            .client
            .post(url.clone())
            .header("Idempotency-Key", delivery_id)
            .timeout(self.submit_timeout)
            .json(&submission)
            .send()
            .await;
        self.lookup(&url, &submission).await?.context(REVIEW)
    }
}

fn valid_reference(value: &str, submission: &Submission) -> bool {
    if value.is_empty()
        || value.trim() != value
        || value.chars().count() > 200
        || value.chars().any(char::is_control)
        || value.eq_ignore_ascii_case(&submission.delivery_id)
        || value.eq_ignore_ascii_case(&submission.document_id)
        || value.eq_ignore_ascii_case(&submission.document_sha256)
    {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    let prefix = lower
        .split([':', '-', '_', '/', ' '])
        .next()
        .unwrap_or_default();
    !matches!(
        prefix,
        "stub"
            | "mock"
            | "fake"
            | "simulated"
            | "synthetic"
            | "placeholder"
            | "pending"
            | "queued"
            | "accepted"
            | "verified"
            | "test"
            | "unknown"
            | "null"
            | "none"
            | "unavailable"
            | "review"
    )
}

#[cfg(test)]
#[path = "export_bridge/tests.rs"]
mod tests;
