//! Airtel Money Collections Open API adapter implementing [`MobileMoneyCollectionAdapter`] (PAY-05).
//!
//! Supported markets & currencies:
//! - RW (RWF), UG (UGX), KE (KES), TZ (TZS), ZM (ZMW)
//!
//! Live execution is gated OFF by default (`LUMIERE_AIRTEL_LIVE_COLLECTION_ENABLED=1`
//! plus recorded field-test authorization evidence are required before live dispatch).

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures_util::future::BoxFuture;
use reqwest::{redirect, Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::mobile_money::crypto::AirtelMoneySecrets;
use crate::mobile_money::providers::{
    verify_signed_callback_envelope, CallbackHeaders, CallbackVerification,
    MobileMoneyCollectionAdapter, MobileMoneyProvider, ProviderCredentials,
    ProviderExecutionContext,
};
use crate::mobile_money::token_cache::TokenCache;
use crate::mobile_money::{
    CollectionRequest, CollectionSubmission, HealthCheckResult, MobileMoneyError,
    VerifiedCollectionStatus, VerifiedState,
};

pub const SANDBOX_BASE_URL: &str = "https://openapiuat.airtel.africa";
pub const LIVE_BASE_URL: &str = "https://openapi.airtel.africa";
pub const BASE_URL_OVERRIDE_ENV: &str = "LUMIERE_AIRTEL_BASE_URL_OVERRIDE";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct AirtelMoneyClient {
    http: Client,
    base_url: String,
    cache: Arc<TokenCache>,
}

#[derive(Deserialize)]
struct AirtelTokenResponse {
    access_token: String,
    #[serde(default = "default_expires_in")]
    expires_in: u64,
}

const fn default_expires_in() -> u64 {
    180
}

#[derive(Serialize)]
struct AirtelPaymentBody<'a> {
    reference: &'a str,
    subscriber: AirtelSubscriber<'a>,
    transaction: AirtelTransaction<'a>,
}

#[derive(Serialize)]
struct AirtelSubscriber<'a> {
    country: &'a str,
    currency: &'a str,
    msisdn: &'a str,
}

#[derive(Serialize)]
struct AirtelTransaction<'a> {
    amount: &'a str,
    country: &'a str,
    currency: &'a str,
    id: &'a str,
}

#[derive(Deserialize)]
struct AirtelStatusEnvelope {
    #[serde(default)]
    data: Option<AirtelStatusData>,
}

#[derive(Deserialize)]
struct AirtelStatusData {
    #[serde(default)]
    transaction: Option<AirtelStatusTransaction>,
}

#[derive(Deserialize)]
struct AirtelStatusTransaction {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    airtel_money_id: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    amount: Option<Value>,
    #[serde(default)]
    currency: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

fn shared_cache() -> Arc<TokenCache> {
    static CACHE: OnceLock<Arc<TokenCache>> = OnceLock::new();
    CACHE
        .get_or_init(|| Arc::new(TokenCache::default()))
        .clone()
}

fn build_http_client() -> Result<Client, MobileMoneyError> {
    Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| MobileMoneyError::Transport(format!("failed to build http client: {e}")))
}

#[must_use]
pub fn default_base_url(sandbox: bool) -> String {
    if let Ok(override_url) = std::env::var(BASE_URL_OVERRIDE_ENV) {
        let trimmed = override_url.trim().trim_end_matches('/');
        if !trimmed.is_empty()
            && (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        {
            return trimmed.to_string();
        }
    }
    if sandbox {
        SANDBOX_BASE_URL.to_string()
    } else {
        LIVE_BASE_URL.to_string()
    }
}

async fn read_bounded_body(resp: reqwest::Response) -> Result<Vec<u8>, MobileMoneyError> {
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_RESPONSE_BYTES {
            return Err(MobileMoneyError::InvalidResponse(
                "airtel response exceeded size limit".to_string(),
            ));
        }
    }
    let bytes = resp.bytes().await.map_err(|e| {
        MobileMoneyError::Transport(format!("failed reading airtel response body: {e}"))
    })?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(MobileMoneyError::InvalidResponse(
            "airtel response exceeded size limit".to_string(),
        ));
    }
    Ok(bytes.to_vec())
}

fn parse_error_summary(bytes: &[u8], status: StatusCode) -> String {
    if let Ok(val) = serde_json::from_slice::<Value>(bytes) {
        if let Some(msg) = val
            .get("status")
            .and_then(|s| s.get("message"))
            .or_else(|| val.get("message"))
            .or_else(|| val.get("error"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            return format!("HTTP {}: {}", status.as_u16(), msg.trim());
        }
    }
    format!("HTTP {}", status.as_u16())
}

fn value_to_amount_string(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn require_airtel_secrets<'a>(
    ctx: &'a ProviderExecutionContext<'a>,
) -> Result<&'a AirtelMoneySecrets, MobileMoneyError> {
    match ctx.credentials {
        ProviderCredentials::Airtel(s) => Ok(s),
        _ => Err(MobileMoneyError::AuthFailed(
            "airtel money adapter requires airtel credentials".to_string(),
        )),
    }
}

/// Extract candidate transaction reference from an Airtel Money callback payload.
#[must_use]
pub fn extract_airtel_callback_reference(payload: &Value) -> Option<String> {
    if let Some(id) = payload
        .get("transaction")
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(id.to_string());
    }
    for key in ["reference_id", "referenceId", "transaction_id", "id"] {
        if let Some(s) = payload
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

impl AirtelMoneyClient {
    pub fn for_environment(sandbox: bool) -> Result<Self, MobileMoneyError> {
        Ok(Self {
            http: build_http_client()?,
            base_url: default_base_url(sandbox),
            cache: shared_cache(),
        })
    }

    #[cfg(test)]
    #[must_use]
    pub fn with_base_url(base_url: String) -> Self {
        Self {
            http: build_http_client().expect("http client"),
            base_url: base_url.trim_end_matches('/').to_string(),
            cache: Arc::new(TokenCache::default()),
        }
    }

    async fn get_bearer_token(
        &self,
        cache_key: &str,
        secrets: &AirtelMoneySecrets,
    ) -> Result<String, MobileMoneyError> {
        if let Some(cached) = self.cache.get(cache_key).await {
            return Ok(cached);
        }
        self.fetch_fresh_token(cache_key, secrets).await
    }

    async fn fetch_fresh_token(
        &self,
        cache_key: &str,
        secrets: &AirtelMoneySecrets,
    ) -> Result<String, MobileMoneyError> {
        let url = format!("{}/auth/oauth2/token", self.base_url);
        let resp = self
            .http
            .post(&url)
            .json(&serde_json::json!({
                "client_id": secrets.client_id,
                "client_secret": secrets.client_secret,
                "grant_type": "client_credentials"
            }))
            .send()
            .await
            .map_err(|e| {
                MobileMoneyError::Transport(format!("airtel token request failed: {e}"))
            })?;

        let status = resp.status();
        let body = read_bounded_body(resp).await?;
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            return Err(MobileMoneyError::AuthFailed(parse_error_summary(
                &body, status,
            )));
        }
        if !status.is_success() {
            return Err(MobileMoneyError::Upstream(parse_error_summary(
                &body, status,
            )));
        }
        let parsed: AirtelTokenResponse = serde_json::from_slice(&body).map_err(|e| {
            MobileMoneyError::InvalidResponse(format!("invalid airtel token json: {e}"))
        })?;
        if parsed.access_token.trim().is_empty() {
            return Err(MobileMoneyError::InvalidResponse(
                "airtel returned empty access_token".to_string(),
            ));
        }
        self.cache
            .put(
                cache_key.to_string(),
                parsed.access_token.clone(),
                parsed.expires_in,
            )
            .await;
        Ok(parsed.access_token)
    }
}

impl MobileMoneyCollectionAdapter for AirtelMoneyClient {
    fn provider(&self) -> MobileMoneyProvider {
        MobileMoneyProvider::AirtelMoney
    }

    fn verify_credentials<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
    ) -> BoxFuture<'a, Result<HealthCheckResult, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, None)?;
            let secrets = require_airtel_secrets(ctx)?;
            self.cache.invalidate(ctx.cache_key).await;
            let _token = self.fetch_fresh_token(ctx.cache_key, secrets).await?;
            Ok(HealthCheckResult {
                target_environment: format!(
                    "airtel-{}-{}",
                    ctx.market.to_ascii_lowercase(),
                    if ctx.sandbox { "sandbox" } else { "live" }
                ),
                currency: Some(ctx.currency.to_ascii_uppercase()),
                available_balance: None,
            })
        })
    }

    fn request_collection<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        req: &'a CollectionRequest<'a>,
    ) -> BoxFuture<'a, Result<CollectionSubmission, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, Some(req.currency_code))?;
            let secrets = require_airtel_secrets(ctx)?;
            let market = ctx.market.trim().to_ascii_uppercase();
            let currency = req.currency_code.trim().to_ascii_uppercase();
            let mut token = self.get_bearer_token(ctx.cache_key, secrets).await?;

            for attempt in 0..2 {
                let url = format!("{}/merchant/v1/payments/", self.base_url);
                let payload = AirtelPaymentBody {
                    reference: req.payer_message,
                    subscriber: AirtelSubscriber {
                        country: &market,
                        currency: &currency,
                        msisdn: req.payer_msisdn,
                    },
                    transaction: AirtelTransaction {
                        amount: req.amount_text,
                        country: &market,
                        currency: &currency,
                        id: req.reference_id,
                    },
                };
                let resp = match self
                    .http
                    .post(&url)
                    .bearer_auth(&token)
                    .header("X-Country", &market)
                    .header("X-Currency", &currency)
                    .json(&payload)
                    .send()
                    .await
                {
                    Ok(r) => r,
                    Err(e) => {
                        return Ok(CollectionSubmission::Unknown {
                            reason: format!("airtel transport error (will poll): {e}"),
                        });
                    }
                };
                let status = resp.status();
                let body = read_bounded_body(resp).await.unwrap_or_default();
                if status == StatusCode::UNAUTHORIZED && attempt == 0 {
                    self.cache.invalidate(ctx.cache_key).await;
                    token = self.fetch_fresh_token(ctx.cache_key, secrets).await?;
                    continue;
                }
                return match status {
                    StatusCode::OK | StatusCode::ACCEPTED | StatusCode::CREATED => {
                        Ok(CollectionSubmission::Accepted)
                    }
                    StatusCode::CONFLICT => Ok(CollectionSubmission::AlreadyExists),
                    s if s.is_server_error() || s == StatusCode::TOO_MANY_REQUESTS => {
                        Ok(CollectionSubmission::Unknown {
                            reason: parse_error_summary(&body, s),
                        })
                    }
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(
                        MobileMoneyError::AuthFailed(parse_error_summary(&body, status)),
                    ),
                    other => Ok(CollectionSubmission::Rejected {
                        reason: parse_error_summary(&body, other),
                    }),
                };
            }
            Err(MobileMoneyError::AuthFailed(
                "airtel token refresh exhausted".to_string(),
            ))
        })
    }

    fn query_status<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        reference_id: &'a str,
    ) -> BoxFuture<'a, Result<VerifiedCollectionStatus, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, None)?;
            let secrets = require_airtel_secrets(ctx)?;
            let market = ctx.market.trim().to_ascii_uppercase();
            let currency = ctx.currency.trim().to_ascii_uppercase();
            let mut token = self.get_bearer_token(ctx.cache_key, secrets).await?;

            for attempt in 0..2 {
                let encoded_ref = urlencoding::encode(reference_id);
                let url = format!("{}/standard/v1/payments/{encoded_ref}", self.base_url);
                let resp = self
                    .http
                    .get(&url)
                    .bearer_auth(&token)
                    .header("X-Country", &market)
                    .header("X-Currency", &currency)
                    .send()
                    .await
                    .map_err(|e| {
                        MobileMoneyError::Transport(format!("airtel status query failed: {e}"))
                    })?;
                let status = resp.status();
                let body = read_bounded_body(resp).await?;
                if status == StatusCode::UNAUTHORIZED && attempt == 0 {
                    self.cache.invalidate(ctx.cache_key).await;
                    token = self.fetch_fresh_token(ctx.cache_key, secrets).await?;
                    continue;
                }
                if status == StatusCode::NOT_FOUND {
                    return Err(MobileMoneyError::NotFound(reference_id.to_string()));
                }
                if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                    return Err(MobileMoneyError::AuthFailed(parse_error_summary(
                        &body, status,
                    )));
                }
                if !status.is_success() {
                    return Err(MobileMoneyError::Upstream(parse_error_summary(
                        &body, status,
                    )));
                }
                let raw_body = String::from_utf8_lossy(&body).into_owned();
                let parsed: AirtelStatusEnvelope = serde_json::from_slice(&body).map_err(|e| {
                    MobileMoneyError::InvalidResponse(format!("invalid airtel status json: {e}"))
                })?;
                let tx = parsed.data.and_then(|d| d.transaction).ok_or_else(|| {
                    MobileMoneyError::InvalidResponse(
                        "airtel status missing data.transaction".to_string(),
                    )
                })?;
                let normalized_status = tx.status.trim().to_ascii_uppercase();
                let state = match normalized_status.as_str() {
                    "TS" | "SUCCESSFUL" => VerifiedState::Confirmed,
                    "TF" | "FAILED" | "REJECTED" => VerifiedState::Failed,
                    "TE" | "EXPIRED" | "TIMEOUT" => VerifiedState::Expired,
                    "TIP" | "TA" | "PENDING" => VerifiedState::Pending,
                    _ => VerifiedState::Unknown,
                };
                let failure_reason =
                    if matches!(state, VerifiedState::Failed | VerifiedState::Expired) {
                        tx.message.filter(|m| !m.trim().is_empty())
                    } else {
                        None
                    };
                return Ok(VerifiedCollectionStatus {
                    state,
                    raw_status: tx.status,
                    financial_transaction_id: tx
                        .airtel_money_id
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()),
                    external_id: tx.id,
                    amount_text: value_to_amount_string(tx.amount.as_ref()),
                    currency_code: tx.currency.unwrap_or_else(|| currency.clone()),
                    failure_reason,
                    raw_body,
                });
            }
            Err(MobileMoneyError::AuthFailed(
                "airtel token refresh exhausted".to_string(),
            ))
        })
    }

    fn verify_callback(
        &self,
        webhook_secret: &str,
        headers: &CallbackHeaders,
        raw_body: &[u8],
        now_unix_secs: i64,
        max_skew_secs: i64,
    ) -> Result<CallbackVerification, MobileMoneyError> {
        verify_signed_callback_envelope(
            MobileMoneyProvider::AirtelMoney,
            webhook_secret,
            headers,
            raw_body,
            now_unix_secs,
            max_skew_secs,
            extract_airtel_callback_reference,
        )
    }
}
