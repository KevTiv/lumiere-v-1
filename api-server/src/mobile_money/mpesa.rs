//! M-Pesa Daraja Express (STK Push) adapter implementing [`MobileMoneyCollectionAdapter`] (PAY-05).
//!
//! Supported markets & currencies:
//! - KE (KES), TZ (TZS)
//!
//! Live execution is gated OFF by default (`LUMIERE_MPESA_LIVE_COLLECTION_ENABLED=1`
//! plus recorded field-test authorization evidence are required before live dispatch).

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Utc;
use futures_util::future::BoxFuture;
use reqwest::{redirect, Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::mobile_money::crypto::MpesaSecrets;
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

pub const SANDBOX_BASE_URL: &str = "https://sandbox.safaricom.co.ke";
pub const LIVE_BASE_URL: &str = "https://api.safaricom.co.ke";
pub const BASE_URL_OVERRIDE_ENV: &str = "LUMIERE_MPESA_BASE_URL_OVERRIDE";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct MpesaClient {
    http: Client,
    base_url: String,
    cache: Arc<TokenCache>,
}

#[derive(Deserialize)]
struct MpesaTokenResponse {
    access_token: String,
    #[serde(default)]
    expires_in: Option<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "PascalCase")]
struct StkPushRequestBody<'a> {
    business_short_code: &'a str,
    password: String,
    timestamp: String,
    transaction_type: &'static str,
    amount: &'a str,
    #[serde(rename = "PartyA")]
    party_a: &'a str,
    #[serde(rename = "PartyB")]
    party_b: &'a str,
    phone_number: &'a str,
    #[serde(rename = "CallBackURL")]
    callback_url: &'a str,
    account_reference: &'a str,
    transaction_desc: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "PascalCase")]
struct StkQueryRequestBody<'a> {
    business_short_code: &'a str,
    password: String,
    timestamp: String,
    #[serde(rename = "CheckoutRequestID")]
    checkout_request_id: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct StkQueryResponse {
    #[serde(default)]
    result_code: Option<Value>,
    #[serde(default)]
    result_desc: Option<String>,
    #[serde(default, rename = "CheckoutRequestID")]
    checkout_request_id: Option<String>,
    #[serde(default)]
    mpesa_receipt_number: Option<String>,
    #[serde(default)]
    amount: Option<Value>,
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
                "mpesa response exceeded size limit".to_string(),
            ));
        }
    }
    let bytes = resp.bytes().await.map_err(|e| {
        MobileMoneyError::Transport(format!("failed reading mpesa response body: {e}"))
    })?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(MobileMoneyError::InvalidResponse(
            "mpesa response exceeded size limit".to_string(),
        ));
    }
    Ok(bytes.to_vec())
}

fn parse_error_summary(bytes: &[u8], status: StatusCode) -> String {
    if let Ok(val) = serde_json::from_slice::<Value>(bytes) {
        if let Some(msg) = val
            .get("errorMessage")
            .or_else(|| val.get("ResponseDescription"))
            .or_else(|| val.get("message"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            return format!("HTTP {}: {}", status.as_u16(), msg.trim());
        }
    }
    format!("HTTP {}", status.as_u16())
}

fn value_as_string(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn parse_expires_in(val: Option<&Value>) -> u64 {
    match val {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(3599),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(3599),
        _ => 3599,
    }
}

fn build_stk_password(short_code: &str, passkey: &str) -> (String, String) {
    let timestamp = Utc::now().format("%Y%m%d%H%M%S").to_string();
    let password = STANDARD.encode(format!("{short_code}{passkey}{timestamp}"));
    (timestamp, password)
}

fn require_mpesa_secrets<'a>(
    ctx: &'a ProviderExecutionContext<'a>,
) -> Result<&'a MpesaSecrets, MobileMoneyError> {
    match ctx.credentials {
        ProviderCredentials::Mpesa(s) => Ok(s),
        _ => Err(MobileMoneyError::AuthFailed(
            "m-pesa adapter requires m-pesa credentials".to_string(),
        )),
    }
}

/// Extract candidate transaction reference from an M-Pesa STK Push callback payload.
#[must_use]
pub fn extract_mpesa_callback_reference(payload: &Value) -> Option<String> {
    if let Some(stk) = payload.get("Body").and_then(|b| b.get("stkCallback")) {
        for key in ["CheckoutRequestID", "AccountReference", "MerchantRequestID"] {
            if let Some(s) = stk
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(s.to_string());
            }
        }
    }
    for key in [
        "CheckoutRequestID",
        "AccountReference",
        "referenceId",
        "reference_id",
    ] {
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

impl MpesaClient {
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
        secrets: &MpesaSecrets,
    ) -> Result<String, MobileMoneyError> {
        if let Some(cached) = self.cache.get(cache_key).await {
            return Ok(cached);
        }
        self.fetch_fresh_token(cache_key, secrets).await
    }

    async fn fetch_fresh_token(
        &self,
        cache_key: &str,
        secrets: &MpesaSecrets,
    ) -> Result<String, MobileMoneyError> {
        let basic = STANDARD.encode(format!(
            "{}:{}",
            secrets.consumer_key, secrets.consumer_secret
        ));
        let url = format!(
            "{}/oauth/v1/generate?grant_type=client_credentials",
            self.base_url
        );
        let resp = self
            .http
            .get(&url)
            .header("Authorization", format!("Basic {basic}"))
            .send()
            .await
            .map_err(|e| MobileMoneyError::Transport(format!("mpesa token request failed: {e}")))?;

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
        let parsed: MpesaTokenResponse = serde_json::from_slice(&body).map_err(|e| {
            MobileMoneyError::InvalidResponse(format!("invalid mpesa token json: {e}"))
        })?;
        if parsed.access_token.trim().is_empty() {
            return Err(MobileMoneyError::InvalidResponse(
                "mpesa returned empty access_token".to_string(),
            ));
        }
        let expires_in = parse_expires_in(parsed.expires_in.as_ref());
        self.cache
            .put(
                cache_key.to_string(),
                parsed.access_token.clone(),
                expires_in,
            )
            .await;
        Ok(parsed.access_token)
    }
}

impl MobileMoneyCollectionAdapter for MpesaClient {
    fn provider(&self) -> MobileMoneyProvider {
        MobileMoneyProvider::Mpesa
    }

    fn verify_credentials<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
    ) -> BoxFuture<'a, Result<HealthCheckResult, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, None)?;
            let secrets = require_mpesa_secrets(ctx)?;
            self.cache.invalidate(ctx.cache_key).await;
            let _token = self.fetch_fresh_token(ctx.cache_key, secrets).await?;
            Ok(HealthCheckResult {
                target_environment: format!(
                    "mpesa-{}-{}",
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
            let secrets = require_mpesa_secrets(ctx)?;
            let mut token = self.get_bearer_token(ctx.cache_key, secrets).await?;

            for attempt in 0..2 {
                let (timestamp, password) =
                    build_stk_password(&secrets.short_code, &secrets.passkey);
                let url = format!("{}/mpesa/stkpush/v1/processrequest", self.base_url);
                let payload = StkPushRequestBody {
                    business_short_code: &secrets.short_code,
                    password,
                    timestamp,
                    transaction_type: "CustomerPayBillOnline",
                    amount: req.amount_text,
                    party_a: req.payer_msisdn,
                    party_b: &secrets.short_code,
                    phone_number: req.payer_msisdn,
                    callback_url: req.callback_url.unwrap_or("https://localhost/callback"),
                    account_reference: req.reference_id,
                    transaction_desc: req.payer_message,
                };
                let resp = match self
                    .http
                    .post(&url)
                    .bearer_auth(&token)
                    .json(&payload)
                    .send()
                    .await
                {
                    Ok(r) => r,
                    Err(e) => {
                        return Ok(CollectionSubmission::Unknown {
                            reason: format!("mpesa transport error (will poll): {e}"),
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
                "mpesa token refresh exhausted".to_string(),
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
            let secrets = require_mpesa_secrets(ctx)?;
            let mut token = self.get_bearer_token(ctx.cache_key, secrets).await?;

            for attempt in 0..2 {
                let (timestamp, password) =
                    build_stk_password(&secrets.short_code, &secrets.passkey);
                let url = format!("{}/mpesa/stkpushquery/v1/query", self.base_url);
                let payload = StkQueryRequestBody {
                    business_short_code: &secrets.short_code,
                    password,
                    timestamp,
                    checkout_request_id: reference_id,
                };
                let resp = self
                    .http
                    .post(&url)
                    .bearer_auth(&token)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|e| {
                        MobileMoneyError::Transport(format!("mpesa status query failed: {e}"))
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
                let parsed: StkQueryResponse = serde_json::from_slice(&body).map_err(|e| {
                    MobileMoneyError::InvalidResponse(format!("invalid mpesa status json: {e}"))
                })?;
                let raw_code = value_as_string(parsed.result_code.as_ref());
                let state = match raw_code.as_str() {
                    "0" => VerifiedState::Confirmed,
                    "1037" => VerifiedState::Expired,
                    "1" | "1032" | "2001" | "1019" | "1025" => VerifiedState::Failed,
                    "500.001.1001" | "" => VerifiedState::Pending,
                    _ => VerifiedState::Unknown,
                };
                let failure_reason =
                    if matches!(state, VerifiedState::Failed | VerifiedState::Expired) {
                        parsed.result_desc.filter(|m| !m.trim().is_empty())
                    } else {
                        None
                    };
                return Ok(VerifiedCollectionStatus {
                    state,
                    raw_status: if raw_code.is_empty() {
                        "PENDING".to_string()
                    } else {
                        raw_code
                    },
                    financial_transaction_id: parsed
                        .mpesa_receipt_number
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()),
                    external_id: parsed.checkout_request_id,
                    amount_text: value_as_string(parsed.amount.as_ref()),
                    currency_code: ctx.currency.to_ascii_uppercase(),
                    failure_reason,
                    raw_body,
                });
            }
            Err(MobileMoneyError::AuthFailed(
                "mpesa token refresh exhausted".to_string(),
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
            MobileMoneyProvider::Mpesa,
            webhook_secret,
            headers,
            raw_body,
            now_unix_secs,
            max_skew_secs,
            extract_mpesa_callback_reference,
        )
    }
}
