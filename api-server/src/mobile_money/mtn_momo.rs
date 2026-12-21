//! Official MTN MoMo Collections v1_0 REST API client (sandbox & `mtnrwanda`).
//!
//! Uses a dedicated `reqwest::Client` with redirects disabled, strict timeouts,
//! and bounded response sizes (mirroring `api-server/src/rwanda_vsdc/client.rs`).
//! Never trusts unsigned `PUT` callbacks directly — `query_status` is the sole
//! source of verified payment status.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::future::BoxFuture;
use reqwest::{redirect, Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::mobile_money::crypto::MtnMomoSecrets;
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

pub const SANDBOX_BASE_URL: &str = "https://sandbox.momodeveloper.mtn.com";
pub const LIVE_BASE_URL: &str = "https://proxy.momoapi.mtn.com";
pub const BASE_URL_OVERRIDE_ENV: &str = "LUMIERE_MOMO_BASE_URL_OVERRIDE";
pub const RWANDA_LIVE_TARGET_ENV: &str = "mtnrwanda";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct MtnMomoClient {
    http: Client,
    base_url: String,
    cache: Arc<TokenCache>,
}

#[derive(Clone, Debug)]
pub struct MtnMomoContext<'a> {
    pub cache_key: &'a str,
    pub target_environment: &'a str,
    pub secrets: &'a MtnMomoSecrets,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default = "default_expires_in")]
    expires_in: u64,
}

const fn default_expires_in() -> u64 {
    3600
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestToPayBody<'a> {
    amount: &'a str,
    currency: &'a str,
    external_id: &'a str,
    payer: Payer<'a>,
    payer_message: &'a str,
    payee_note: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Payer<'a> {
    party_id_type: &'static str,
    party_id: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestToPayStatusResponse {
    #[serde(default)]
    amount: String,
    #[serde(default)]
    currency: String,
    #[serde(default)]
    financial_transaction_id: Option<String>,
    #[serde(default)]
    external_id: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    reason: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BalanceResponse {
    #[serde(default)]
    available_balance: Option<String>,
    #[serde(default)]
    currency: Option<String>,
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
                "provider response exceeded size limit".to_string(),
            ));
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| MobileMoneyError::Transport(format!("failed reading response body: {e}")))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(MobileMoneyError::InvalidResponse(
            "provider response exceeded size limit".to_string(),
        ));
    }
    Ok(bytes.to_vec())
}

fn extract_reason(value: &Option<Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Object(map)) => map
            .get("message")
            .or_else(|| map.get("code"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| Some(Value::Object(map.clone()).to_string())),
        Some(other) if !other.is_null() => Some(other.to_string()),
        _ => None,
    }
}

fn parse_error_summary(bytes: &[u8], status: StatusCode) -> String {
    if let Ok(val) = serde_json::from_slice::<Value>(bytes) {
        if let Some(msg) = val
            .get("message")
            .or_else(|| val.get("code"))
            .or_else(|| val.get("error"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            return format!("HTTP {}: {}", status.as_u16(), msg.trim());
        }
    }
    format!("HTTP {}", status.as_u16())
}

impl MtnMomoClient {
    pub fn for_environment(sandbox: bool) -> Result<Self, MobileMoneyError> {
        Ok(Self {
            http: build_http_client()?,
            base_url: default_base_url(sandbox),
            cache: shared_cache(),
        })
    }

    #[cfg(test)]
    pub fn with_base_url(base_url: String) -> Self {
        Self {
            http: build_http_client().expect("http client"),
            base_url: base_url.trim_end_matches('/').to_string(),
            cache: Arc::new(TokenCache::default()),
        }
    }

    async fn get_bearer_token(&self, ctx: &MtnMomoContext<'_>) -> Result<String, MobileMoneyError> {
        if let Some(cached) = self.cache.get(ctx.cache_key).await {
            return Ok(cached);
        }
        self.fetch_fresh_token(ctx).await
    }

    async fn fetch_fresh_token(
        &self,
        ctx: &MtnMomoContext<'_>,
    ) -> Result<String, MobileMoneyError> {
        let basic = STANDARD.encode(format!("{}:{}", ctx.secrets.api_user, ctx.secrets.api_key));
        let url = format!("{}/collection/token/", self.base_url);
        let resp = self
            .http
            .post(&url)
            .header("Authorization", format!("Basic {basic}"))
            .header("Ocp-Apim-Subscription-Key", &ctx.secrets.subscription_key)
            .header("Content-Length", "0")
            .send()
            .await
            .map_err(|e| MobileMoneyError::Transport(format!("token request failed: {e}")))?;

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
        let parsed: TokenResponse = serde_json::from_slice(&body)
            .map_err(|e| MobileMoneyError::InvalidResponse(format!("invalid token json: {e}")))?;
        if parsed.access_token.trim().is_empty() {
            return Err(MobileMoneyError::InvalidResponse(
                "provider returned empty access_token".to_string(),
            ));
        }
        self.cache
            .put(
                ctx.cache_key.to_string(),
                parsed.access_token.clone(),
                parsed.expires_in,
            )
            .await;
        Ok(parsed.access_token)
    }

    /// Provision a new MTN MoMo Sandbox API User (UUID v4) and API Key using
    /// only the tenant's sandbox Collections `Ocp-Apim-Subscription-Key`.
    ///
    /// Note: MTN only exposes `/v1_0/apiuser` in the sandbox environment.
    pub async fn provision_sandbox_credentials(
        &self,
        subscription_key: &str,
        callback_host: &str,
    ) -> Result<MtnMomoSecrets, MobileMoneyError> {
        let sub = subscription_key.trim();
        if sub.is_empty() {
            return Err(MobileMoneyError::AuthFailed(
                "subscription_key is required".to_string(),
            ));
        }
        let host = callback_host.trim();
        let host = if host.is_empty() { "localhost" } else { host };
        let api_user = crate::mobile_money::crypto::new_uuid_v4();

        // 1. Create API user.
        let create_url = format!("{}/v1_0/apiuser", self.base_url);
        let resp = self
            .http
            .post(&create_url)
            .header("X-Reference-Id", &api_user)
            .header("Ocp-Apim-Subscription-Key", sub)
            .json(&serde_json::json!({ "providerCallbackHost": host }))
            .send()
            .await
            .map_err(|e| {
                MobileMoneyError::Transport(format!("sandbox apiuser create failed: {e}"))
            })?;
        let status = resp.status();
        let body = read_bounded_body(resp).await.unwrap_or_default();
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

        // 2. Generate API key for that API user.
        let key_url = format!("{}/v1_0/apiuser/{api_user}/apikey", self.base_url);
        let resp = self
            .http
            .post(&key_url)
            .header("Ocp-Apim-Subscription-Key", sub)
            .header("Content-Length", "0")
            .send()
            .await
            .map_err(|e| {
                MobileMoneyError::Transport(format!("sandbox apikey create failed: {e}"))
            })?;
        let status = resp.status();
        let body = read_bounded_body(resp).await?;
        if !status.is_success() {
            return Err(MobileMoneyError::Upstream(parse_error_summary(
                &body, status,
            )));
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ApiKeyResp {
            api_key: String,
        }
        let parsed: ApiKeyResp = serde_json::from_slice(&body)
            .map_err(|e| MobileMoneyError::InvalidResponse(format!("invalid apikey json: {e}")))?;
        if parsed.api_key.trim().is_empty() {
            return Err(MobileMoneyError::InvalidResponse(
                "sandbox returned empty apiKey".to_string(),
            ));
        }
        Ok(MtnMomoSecrets {
            api_user,
            api_key: parsed.api_key.trim().to_string(),
            subscription_key: sub.to_string(),
        })
    }

    /// Verify credentials by fetching a fresh OAuth token and querying the
    /// collection account balance.
    pub async fn verify_credentials(
        &self,
        ctx: &MtnMomoContext<'_>,
    ) -> Result<HealthCheckResult, MobileMoneyError> {
        self.cache.invalidate(ctx.cache_key).await;
        let token = self.fetch_fresh_token(ctx).await?;
        let url = format!("{}/collection/v1_0/account/balance", self.base_url);
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .header("X-Target-Environment", ctx.target_environment)
            .header("Ocp-Apim-Subscription-Key", &ctx.secrets.subscription_key)
            .send()
            .await
            .map_err(|e| MobileMoneyError::Transport(format!("balance check failed: {e}")))?;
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
        let parsed: BalanceResponse = serde_json::from_slice(&body).unwrap_or(BalanceResponse {
            available_balance: None,
            currency: None,
        });
        Ok(HealthCheckResult {
            target_environment: ctx.target_environment.to_string(),
            currency: parsed.currency,
            available_balance: parsed.available_balance,
        })
    }

    /// Initiate an MTN MoMo `requesttopay` collection prompt.
    pub async fn request_collection(
        &self,
        ctx: &MtnMomoContext<'_>,
        req: &CollectionRequest<'_>,
    ) -> Result<CollectionSubmission, MobileMoneyError> {
        let mut token = self.get_bearer_token(ctx).await?;
        for attempt in 0..2 {
            let url = format!("{}/collection/v1_0/requesttopay", self.base_url);
            let payload = RequestToPayBody {
                amount: req.amount_text,
                currency: req.currency_code,
                external_id: req.external_id,
                payer: Payer {
                    party_id_type: "MSISDN",
                    party_id: req.payer_msisdn,
                },
                payer_message: req.payer_message,
                payee_note: req.payee_note,
            };
            let mut builder = self
                .http
                .post(&url)
                .bearer_auth(&token)
                .header("X-Reference-Id", req.reference_id)
                .header("X-Target-Environment", ctx.target_environment)
                .header("Ocp-Apim-Subscription-Key", &ctx.secrets.subscription_key)
                .json(&payload);
            if let Some(cb) = req.callback_url.filter(|u| !u.trim().is_empty()) {
                builder = builder.header("X-Callback-Url", cb);
            }
            let resp = match builder.send().await {
                Ok(r) => r,
                Err(e) => {
                    return Ok(CollectionSubmission::Unknown {
                        reason: format!("transport error (will poll): {e}"),
                    });
                }
            };
            let status = resp.status();
            let body = read_bounded_body(resp).await.unwrap_or_default();
            if status == StatusCode::UNAUTHORIZED && attempt == 0 {
                self.cache.invalidate(ctx.cache_key).await;
                token = self.fetch_fresh_token(ctx).await?;
                continue;
            }
            return match status {
                StatusCode::ACCEPTED | StatusCode::OK | StatusCode::CREATED => {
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
            "token refresh exhausted".to_string(),
        ))
    }

    /// Actively verify a `requesttopay` transaction status from MTN MoMo.
    pub async fn query_status(
        &self,
        ctx: &MtnMomoContext<'_>,
        reference_id: &str,
    ) -> Result<VerifiedCollectionStatus, MobileMoneyError> {
        let mut token = self.get_bearer_token(ctx).await?;
        for attempt in 0..2 {
            let encoded_ref = urlencoding::encode(reference_id);
            let url = format!(
                "{}/collection/v1_0/requesttopay/{encoded_ref}",
                self.base_url
            );
            let resp = self
                .http
                .get(&url)
                .bearer_auth(&token)
                .header("X-Target-Environment", ctx.target_environment)
                .header("Ocp-Apim-Subscription-Key", &ctx.secrets.subscription_key)
                .send()
                .await
                .map_err(|e| MobileMoneyError::Transport(format!("status query failed: {e}")))?;
            let status = resp.status();
            let body = read_bounded_body(resp).await?;
            if status == StatusCode::UNAUTHORIZED && attempt == 0 {
                self.cache.invalidate(ctx.cache_key).await;
                token = self.fetch_fresh_token(ctx).await?;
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
            let parsed: RequestToPayStatusResponse =
                serde_json::from_slice(&body).map_err(|e| {
                    MobileMoneyError::InvalidResponse(format!("invalid status json: {e}"))
                })?;
            let state = match parsed.status.trim().to_ascii_uppercase().as_str() {
                "SUCCESSFUL" => VerifiedState::Confirmed,
                "FAILED" | "REJECTED" => VerifiedState::Failed,
                "EXPIRED" | "TIMEOUT" => VerifiedState::Expired,
                "PENDING" | "ONGOING" => VerifiedState::Pending,
                _ => VerifiedState::Unknown,
            };
            return Ok(VerifiedCollectionStatus {
                state,
                raw_status: parsed.status,
                financial_transaction_id: parsed
                    .financial_transaction_id
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                external_id: parsed.external_id,
                amount_text: parsed.amount,
                currency_code: parsed.currency,
                failure_reason: extract_reason(&parsed.reason),
                raw_body,
            });
        }
        Err(MobileMoneyError::AuthFailed(
            "token refresh exhausted".to_string(),
        ))
    }
}

/// Extract a candidate `intent_key` (`X-Reference-Id`) or `externalId` hint from
/// an unsigned MTN MoMo callback payload. Used only to locate which intent to
/// verify via `query_status`.
#[must_use]
pub fn extract_webhook_reference_hint(payload: &Value) -> Option<String> {
    for key in ["referenceId", "reference_id", "externalId", "external_id"] {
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

fn require_mtn_secrets<'a>(
    ctx: &'a ProviderExecutionContext<'a>,
) -> Result<&'a MtnMomoSecrets, MobileMoneyError> {
    match ctx.credentials {
        ProviderCredentials::Mtn(s) => Ok(s),
        _ => Err(MobileMoneyError::AuthFailed(
            "mtn momo adapter requires mtn credentials".to_string(),
        )),
    }
}

impl MobileMoneyCollectionAdapter for MtnMomoClient {
    fn provider(&self) -> MobileMoneyProvider {
        MobileMoneyProvider::MtnMomo
    }

    fn verify_credentials<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
    ) -> BoxFuture<'a, Result<HealthCheckResult, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, None)?;
            let secrets = require_mtn_secrets(ctx)?;
            let mtn_ctx = MtnMomoContext {
                cache_key: ctx.cache_key,
                target_environment: ctx.target_environment,
                secrets,
            };
            MtnMomoClient::verify_credentials(self, &mtn_ctx).await
        })
    }

    fn request_collection<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        req: &'a CollectionRequest<'a>,
    ) -> BoxFuture<'a, Result<CollectionSubmission, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, Some(req.currency_code))?;
            let secrets = require_mtn_secrets(ctx)?;
            let mtn_ctx = MtnMomoContext {
                cache_key: ctx.cache_key,
                target_environment: ctx.target_environment,
                secrets,
            };
            MtnMomoClient::request_collection(self, &mtn_ctx, req).await
        })
    }

    fn query_status<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        reference_id: &'a str,
    ) -> BoxFuture<'a, Result<VerifiedCollectionStatus, MobileMoneyError>> {
        Box::pin(async move {
            self.validate_collection_scope(ctx, None)?;
            let secrets = require_mtn_secrets(ctx)?;
            let mtn_ctx = MtnMomoContext {
                cache_key: ctx.cache_key,
                target_environment: ctx.target_environment,
                secrets,
            };
            MtnMomoClient::query_status(self, &mtn_ctx, reference_id).await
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
            MobileMoneyProvider::MtnMomo,
            webhook_secret,
            headers,
            raw_body,
            now_unix_secs,
            max_skew_secs,
            extract_webhook_reference_hint,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::Path,
        http::HeaderMap,
        routing::{get, post},
        Json, Router,
    };
    use serde_json::json;
    use tokio::net::TcpListener;

    async fn spawn_mock_mtn() -> String {
        let app = Router::new()
            .route(
                "/v1_0/apiuser",
                post(|headers: HeaderMap| async move {
                    let sub = headers
                        .get("Ocp-Apim-Subscription-Key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if sub != "sub-ok" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"message": "invalid subscription key"})),
                        );
                    }
                    (StatusCode::CREATED, Json(json!({})))
                }),
            )
            .route(
                "/v1_0/apiuser/:id/apikey",
                post(|| async { (StatusCode::CREATED, Json(json!({"apiKey": "gen-key-123"}))) }),
            )
            .route(
                "/collection/token/",
                post(|headers: HeaderMap| async move {
                    let sub = headers
                        .get("Ocp-Apim-Subscription-Key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if sub != "sub-ok" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"message": "invalid subscription key"})),
                        );
                    }
                    (
                        StatusCode::OK,
                        Json(json!({"access_token": "tok-abc", "token_type": "access_token", "expires_in": 3600})),
                    )
                }),
            )
            .route(
                "/collection/v1_0/account/balance",
                get(|| async {
                    (
                        StatusCode::OK,
                        Json(json!({"availableBalance": "50000", "currency": "EUR"})),
                    )
                }),
            )
            .route(
                "/collection/v1_0/requesttopay",
                post(|headers: HeaderMap| async move {
                    let ref_id = headers
                        .get("X-Reference-Id")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    match ref_id {
                        "ref-conflict-123456" => (
                            StatusCode::CONFLICT,
                            Json(json!({"code": "RESOURCE_ALREADY_EXIST"})),
                        ),
                        "ref-bad-1234567890" => (
                            StatusCode::BAD_REQUEST,
                            Json(json!({"message": "invalid payer"})),
                        ),
                        "ref-500-1234567890" => (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"message": "temporary outage"})),
                        ),
                        _ => (StatusCode::ACCEPTED, Json(json!({}))),
                    }
                }),
            )
            .route(
                "/collection/v1_0/requesttopay/:id",
                get(|Path(id): Path<String>| async move {
                    match id.as_str() {
                        "ref-ok-1234567890" => (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "100",
                                "currency": "EUR",
                                "financialTransactionId": "FIN-999",
                                "externalId": "INV-1",
                                "status": "SUCCESSFUL"
                            })),
                        ),
                        "ref-fail-123456789" => (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "100",
                                "currency": "EUR",
                                "status": "FAILED",
                                "reason": {"code": "APPROVAL_REJECTED", "message": "User rejected"}
                            })),
                        ),
                        _ => (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "100",
                                "currency": "EUR",
                                "status": "PENDING"
                            })),
                        ),
                    }
                }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        format!("http://{addr}")
    }

    fn ok_secrets() -> MtnMomoSecrets {
        MtnMomoSecrets {
            api_user: "user-1".into(),
            api_key: "key-1".into(),
            subscription_key: "sub-ok".into(),
        }
    }

    #[tokio::test]
    async fn verify_request_and_query_status_against_mock() {
        let base = spawn_mock_mtn().await;
        let client = MtnMomoClient::with_base_url(base);
        let secrets = ok_secrets();
        let ctx = MtnMomoContext {
            cache_key: "conn-1",
            target_environment: "sandbox",
            secrets: &secrets,
        };

        let health = client.verify_credentials(&ctx).await.expect("health");
        assert_eq!(health.currency.as_deref(), Some("EUR"));

        let base_req = |reference_id: &'static str| CollectionRequest {
            reference_id,
            external_id: reference_id,
            amount_text: "100",
            currency_code: "EUR",
            payer_msisdn: "46733123450",
            payer_message: "Pay INV-1",
            payee_note: "Lumiere",
            callback_url: None,
        };

        assert_eq!(
            client
                .request_collection(&ctx, &base_req("ref-ok-1234567890"))
                .await
                .unwrap(),
            CollectionSubmission::Accepted
        );
        assert_eq!(
            client
                .request_collection(&ctx, &base_req("ref-conflict-123456"))
                .await
                .unwrap(),
            CollectionSubmission::AlreadyExists
        );
        assert!(matches!(
            client
                .request_collection(&ctx, &base_req("ref-bad-1234567890"))
                .await
                .unwrap(),
            CollectionSubmission::Rejected { .. }
        ));
        assert!(matches!(
            client
                .request_collection(&ctx, &base_req("ref-500-1234567890"))
                .await
                .unwrap(),
            CollectionSubmission::Unknown { .. }
        ));

        let ok = client
            .query_status(&ctx, "ref-ok-1234567890")
            .await
            .unwrap();
        assert_eq!(ok.state, VerifiedState::Confirmed);
        assert_eq!(ok.financial_transaction_id.as_deref(), Some("FIN-999"));

        let fail = client
            .query_status(&ctx, "ref-fail-123456789")
            .await
            .unwrap();
        assert_eq!(fail.state, VerifiedState::Failed);
        assert_eq!(fail.failure_reason.as_deref(), Some("User rejected"));
    }

    #[tokio::test]
    async fn bad_subscription_key_returns_auth_failed() {
        let base = spawn_mock_mtn().await;
        let client = MtnMomoClient::with_base_url(base);
        let secrets = MtnMomoSecrets {
            subscription_key: "wrong".into(),
            ..ok_secrets()
        };
        let ctx = MtnMomoContext {
            cache_key: "conn-bad",
            target_environment: "sandbox",
            secrets: &secrets,
        };
        assert!(matches!(
            client.verify_credentials(&ctx).await,
            Err(MobileMoneyError::AuthFailed(_))
        ));
    }

    #[tokio::test]
    async fn provisions_sandbox_api_user_and_key() {
        let base = spawn_mock_mtn().await;
        let client = MtnMomoClient::with_base_url(base);
        let creds = client
            .provision_sandbox_credentials("sub-ok", "api.example.com")
            .await
            .expect("provision");
        assert_eq!(creds.api_user.len(), 36);
        assert_eq!(creds.api_key, "gen-key-123");
        assert_eq!(creds.subscription_key, "sub-ok");
        assert!(matches!(
            client
                .provision_sandbox_credentials("wrong", "localhost")
                .await,
            Err(MobileMoneyError::AuthFailed(_))
        ));
    }
}
