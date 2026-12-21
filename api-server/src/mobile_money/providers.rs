//! Unified mobile-money collection adapter interface, provider capability registry,
//! market/currency validation, and shared collection contract test suite (PAY-05).
//!
//! All mobile-money providers (MTN MoMo, Airtel Money, M-Pesa) implement
//! [`MobileMoneyCollectionAdapter`] behind a single capability-aware interface.
//! Unsupported markets, currencies, market-currency pairs, and unauthorized live
//! executions are rejected fail-closed before any outbound network request.

use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::mobile_money::crypto::{
    is_airtel_live_collection_enabled, is_momo_live_collection_enabled,
    is_mpesa_live_collection_enabled, is_payouts_live_enabled, sha256_hex,
    verify_hmac_sha256_signature, AirtelMoneySecrets, MpesaSecrets, MtnMomoSecrets,
    AIRTEL_LIVE_COLLECTION_ENABLED_ENV, MOMO_LIVE_COLLECTION_ENABLED_ENV,
    MPESA_LIVE_COLLECTION_ENABLED_ENV,
};
use crate::mobile_money::{
    CollectionRequest, CollectionSubmission, HealthCheckResult, MobileMoneyError,
    VerifiedCollectionStatus,
};

/// Default allowed clock skew for signed callback replay protection (5 minutes).
pub const DEFAULT_CALLBACK_MAX_SKEW_SECS: i64 = 300;

/// Supported mobile-money providers behind the unified collection interface.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MobileMoneyProvider {
    MtnMomo,
    AirtelMoney,
    Mpesa,
}

impl MobileMoneyProvider {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MtnMomo => "mtn_momo",
            Self::AirtelMoney => "airtel_money",
            Self::Mpesa => "mpesa",
        }
    }

    /// Canonical private-Postgres `lumiere_payments` provider label (matches `schema.sql`).
    #[must_use]
    pub const fn storage_key(self) -> &'static str {
        match self {
            Self::MtnMomo => "mtn_momo",
            Self::AirtelMoney => "airtel_money",
            Self::Mpesa => "mpesa_daraja",
        }
    }

    /// Canonical SpacetimeDB `PaymentProviderCode` variant name.
    #[must_use]
    pub const fn stdb_variant(self) -> &'static str {
        match self {
            Self::MtnMomo => "Mtn",
            Self::AirtelMoney => "Airtel",
            Self::Mpesa => "Mpesa",
        }
    }

    #[must_use]
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::MtnMomo => "MTN MoMo",
            Self::AirtelMoney => "Airtel Money",
            Self::Mpesa => "M-Pesa",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mtn" | "mtn_momo" | "mtn-momo" | "momo" => Some(Self::MtnMomo),
            "airtel" | "airtel_money" | "airtel-money" => Some(Self::AirtelMoney),
            "mpesa" | "m-pesa" | "m_pesa" | "mpesa_daraja" | "mpesa-daraja" => Some(Self::Mpesa),
            _ => None,
        }
    }

    #[must_use]
    pub const fn all() -> [Self; 3] {
        [Self::MtnMomo, Self::AirtelMoney, Self::Mpesa]
    }
}

/// Explicit market + currency pair supported by a provider.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCurrencyPair {
    pub market: String,
    pub currency: String,
    pub sandbox_only: bool,
}

impl MarketCurrencyPair {
    #[must_use]
    pub fn live_and_sandbox(market: &str, currency: &str) -> Self {
        Self {
            market: market.to_ascii_uppercase(),
            currency: currency.to_ascii_uppercase(),
            sandbox_only: false,
        }
    }

    #[must_use]
    pub fn sandbox_only(market: &str, currency: &str) -> Self {
        Self {
            market: market.to_ascii_uppercase(),
            currency: currency.to_ascii_uppercase(),
            sandbox_only: true,
        }
    }
}

/// Explicit capability descriptor exposed to backend validation and UI projection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub provider: MobileMoneyProvider,
    pub storage_key: String,
    pub stdb_provider_code: String,
    pub display_name: String,
    pub supported_markets: Vec<String>,
    pub supported_currencies: Vec<String>,
    pub supported_pairs: Vec<MarketCurrencyPair>,
    pub collections_supported: bool,
    pub status_inquiry_supported: bool,
    pub signed_callbacks_supported: bool,
    pub payouts_sandbox_supported: bool,
    pub payouts_live_enabled: bool,
    pub live_execution_enabled: bool,
    pub live_field_test_required: bool,
    pub live_gate_env_var: String,
}

impl ProviderCapabilities {
    /// Returns `true` iff `(market, currency)` is explicitly supported for the requested environment.
    #[must_use]
    pub fn supports_market_currency(&self, market: &str, currency: &str, sandbox: bool) -> bool {
        let m = market.trim().to_ascii_uppercase();
        let c = currency.trim().to_ascii_uppercase();
        self.supported_pairs
            .iter()
            .any(|pair| pair.market == m && pair.currency == c && (sandbox || !pair.sandbox_only))
    }

    /// Returns `true` iff a payout operation is supported for `(market, currency, sandbox)`.
    #[must_use]
    pub fn supports_payout(&self, market: &str, currency: &str, sandbox: bool) -> bool {
        if !self.supports_market_currency(market, currency, sandbox) {
            return false;
        }
        if sandbox {
            self.payouts_sandbox_supported
        } else {
            self.payouts_live_enabled && self.live_execution_enabled
        }
    }
}

/// Build the canonical capability descriptor for a provider using current env flags.
#[must_use]
pub fn capabilities_for(provider: MobileMoneyProvider) -> ProviderCapabilities {
    let payouts_live = is_payouts_live_enabled();
    match provider {
        MobileMoneyProvider::MtnMomo => ProviderCapabilities {
            provider,
            storage_key: provider.storage_key().to_string(),
            stdb_provider_code: provider.stdb_variant().to_string(),
            display_name: provider.display_name().to_string(),
            supported_markets: vec![
                "RW".into(),
                "UG".into(),
                "GH".into(),
                "CM".into(),
                "ZA".into(),
            ],
            supported_currencies: vec![
                "RWF".into(),
                "UGX".into(),
                "GHS".into(),
                "XAF".into(),
                "ZAR".into(),
            ],
            supported_pairs: vec![
                MarketCurrencyPair::live_and_sandbox("RW", "RWF"),
                MarketCurrencyPair::live_and_sandbox("UG", "UGX"),
                MarketCurrencyPair::live_and_sandbox("GH", "GHS"),
                MarketCurrencyPair::live_and_sandbox("CM", "XAF"),
                MarketCurrencyPair::live_and_sandbox("ZA", "ZAR"),
                // MTN sandbox simulator settles exclusively in EUR across test markets.
                MarketCurrencyPair::sandbox_only("RW", "EUR"),
                MarketCurrencyPair::sandbox_only("UG", "EUR"),
                MarketCurrencyPair::sandbox_only("GH", "EUR"),
                MarketCurrencyPair::sandbox_only("CM", "EUR"),
                MarketCurrencyPair::sandbox_only("ZA", "EUR"),
            ],
            collections_supported: true,
            status_inquiry_supported: true,
            signed_callbacks_supported: true,
            payouts_sandbox_supported: true,
            payouts_live_enabled: payouts_live && is_momo_live_collection_enabled(),
            live_execution_enabled: is_momo_live_collection_enabled(),
            live_field_test_required: true,
            live_gate_env_var: MOMO_LIVE_COLLECTION_ENABLED_ENV.to_string(),
        },
        MobileMoneyProvider::AirtelMoney => ProviderCapabilities {
            provider,
            storage_key: provider.storage_key().to_string(),
            stdb_provider_code: provider.stdb_variant().to_string(),
            display_name: provider.display_name().to_string(),
            supported_markets: vec![
                "RW".into(),
                "UG".into(),
                "KE".into(),
                "TZ".into(),
                "ZM".into(),
            ],
            supported_currencies: vec![
                "RWF".into(),
                "UGX".into(),
                "KES".into(),
                "TZS".into(),
                "ZMW".into(),
            ],
            supported_pairs: vec![
                MarketCurrencyPair::live_and_sandbox("RW", "RWF"),
                MarketCurrencyPair::live_and_sandbox("UG", "UGX"),
                MarketCurrencyPair::live_and_sandbox("KE", "KES"),
                MarketCurrencyPair::live_and_sandbox("TZ", "TZS"),
                MarketCurrencyPair::live_and_sandbox("ZM", "ZMW"),
            ],
            collections_supported: true,
            status_inquiry_supported: true,
            signed_callbacks_supported: true,
            payouts_sandbox_supported: true,
            payouts_live_enabled: false, // Explicitly gated off until separately authorized field tests.
            live_execution_enabled: is_airtel_live_collection_enabled(),
            live_field_test_required: true,
            live_gate_env_var: AIRTEL_LIVE_COLLECTION_ENABLED_ENV.to_string(),
        },
        MobileMoneyProvider::Mpesa => ProviderCapabilities {
            provider,
            storage_key: provider.storage_key().to_string(),
            stdb_provider_code: provider.stdb_variant().to_string(),
            display_name: provider.display_name().to_string(),
            supported_markets: vec!["KE".into(), "TZ".into()],
            supported_currencies: vec!["KES".into(), "TZS".into()],
            supported_pairs: vec![
                MarketCurrencyPair::live_and_sandbox("KE", "KES"),
                MarketCurrencyPair::live_and_sandbox("TZ", "TZS"),
            ],
            collections_supported: true,
            status_inquiry_supported: true,
            signed_callbacks_supported: true,
            payouts_sandbox_supported: true,
            payouts_live_enabled: false, // Explicitly gated off until separately authorized field tests.
            live_execution_enabled: is_mpesa_live_collection_enabled(),
            live_field_test_required: true,
            live_gate_env_var: MPESA_LIVE_COLLECTION_ENABLED_ENV.to_string(),
        },
    }
}

/// Return capability metadata for all registered mobile-money providers.
#[must_use]
pub fn all_provider_capabilities() -> Vec<ProviderCapabilities> {
    MobileMoneyProvider::all()
        .into_iter()
        .map(capabilities_for)
        .collect()
}

/// Provider-specific credentials passed into [`ProviderExecutionContext`].
#[derive(Clone, Debug)]
pub enum ProviderCredentials {
    Mtn(MtnMomoSecrets),
    Airtel(AirtelMoneySecrets),
    Mpesa(MpesaSecrets),
}

/// Unified execution context for any [`MobileMoneyCollectionAdapter`] call.
#[derive(Clone, Debug)]
pub struct ProviderExecutionContext<'a> {
    pub cache_key: &'a str,
    pub market: &'a str,
    pub currency: &'a str,
    pub sandbox: bool,
    pub target_environment: &'a str,
    /// Must be `true` (backed by recorded field test evidence) before live execution is permitted.
    pub live_field_test_recorded: bool,
    pub credentials: &'a ProviderCredentials,
}

/// Incoming callback authentication headers.
#[derive(Clone, Debug, Default)]
pub struct CallbackHeaders {
    pub signature: Option<String>,
    pub timestamp_secs: Option<i64>,
    pub nonce: Option<String>,
}

/// Verified callback metadata ready for idempotent active status confirmation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallbackVerification {
    pub reference_hint: String,
    pub signature_verified: bool,
    pub event_key: String,
}

/// Validate HMAC-SHA256 callback signature, replay timestamp window, and extract reference hint.
pub fn verify_signed_callback_envelope(
    provider: MobileMoneyProvider,
    webhook_secret: &str,
    headers: &CallbackHeaders,
    raw_body: &[u8],
    now_unix_secs: i64,
    max_skew_secs: i64,
    extract_reference: fn(&Value) -> Option<String>,
) -> Result<CallbackVerification, MobileMoneyError> {
    let sig = headers
        .signature
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            MobileMoneyError::CallbackVerificationFailed(format!(
                "{} callback missing required HMAC signature header",
                provider.display_name()
            ))
        })?;

    if let Some(ts) = headers.timestamp_secs {
        let skew = (now_unix_secs - ts).abs();
        if skew > max_skew_secs.max(0) {
            return Err(MobileMoneyError::CallbackVerificationFailed(format!(
                "{} callback timestamp outside allowed replay window (skew={}s > {}s)",
                provider.display_name(),
                skew,
                max_skew_secs
            )));
        }
        // Signed payload format when timestamp header is present: "<timestamp>.<raw_body>".
        let mut signed_bytes = Vec::with_capacity(24 + raw_body.len());
        signed_bytes.extend_from_slice(ts.to_string().as_bytes());
        signed_bytes.push(b'.');
        signed_bytes.extend_from_slice(raw_body);
        if !verify_hmac_sha256_signature(webhook_secret, &signed_bytes, sig) {
            return Err(MobileMoneyError::CallbackVerificationFailed(format!(
                "{} callback HMAC-SHA256 signature verification failed",
                provider.display_name()
            )));
        }
    } else if !verify_hmac_sha256_signature(webhook_secret, raw_body, sig) {
        return Err(MobileMoneyError::CallbackVerificationFailed(format!(
            "{} callback HMAC-SHA256 signature verification failed",
            provider.display_name()
        )));
    }

    let payload: Value = serde_json::from_slice(raw_body).map_err(|e| {
        MobileMoneyError::CallbackVerificationFailed(format!("invalid callback json: {e}"))
    })?;
    let reference_hint = extract_reference(&payload).ok_or_else(|| {
        MobileMoneyError::CallbackVerificationFailed(format!(
            "{} callback payload missing transaction reference",
            provider.display_name()
        ))
    })?;

    // Canonical event key ignores volatile delivery headers so duplicate deliveries dedupe cleanly.
    let mut key_material = Vec::with_capacity(64 + raw_body.len());
    key_material.extend_from_slice(provider.as_str().as_bytes());
    key_material.push(b':');
    key_material.extend_from_slice(reference_hint.as_bytes());
    key_material.push(b':');
    key_material.extend_from_slice(raw_body);
    let event_key = sha256_hex(&key_material);

    Ok(CallbackVerification {
        reference_hint,
        signature_verified: true,
        event_key,
    })
}

/// Unified collection adapter trait implemented by MTN MoMo, Airtel Money, and M-Pesa (PAY-05).
pub trait MobileMoneyCollectionAdapter: Send + Sync {
    fn provider(&self) -> MobileMoneyProvider;

    fn capabilities(&self) -> ProviderCapabilities {
        capabilities_for(self.provider())
    }

    /// Fail-closed validation of market, currency, capabilities, and live execution gate.
    fn validate_collection_scope(
        &self,
        ctx: &ProviderExecutionContext<'_>,
        request_currency: Option<&str>,
    ) -> Result<(), MobileMoneyError> {
        let caps = self.capabilities();
        if !caps.collections_supported {
            return Err(MobileMoneyError::UnsupportedOperation(format!(
                "{} does not support collections",
                caps.display_name
            )));
        }
        let currency = request_currency.unwrap_or(ctx.currency);
        if !caps.supports_market_currency(ctx.market, currency, ctx.sandbox) {
            return Err(MobileMoneyError::UnsupportedOperation(format!(
                "{} does not support market '{}' with currency '{}' in {} mode",
                caps.display_name,
                ctx.market.trim().to_ascii_uppercase(),
                currency.trim().to_ascii_uppercase(),
                if ctx.sandbox { "sandbox" } else { "live" }
            )));
        }
        if !ctx.sandbox {
            if !caps.live_execution_enabled {
                return Err(MobileMoneyError::LiveExecutionBlocked(format!(
                    "{} live execution is gated off by default (set {}=1 after field-test authorization)",
                    caps.display_name, caps.live_gate_env_var
                )));
            }
            if caps.live_field_test_required && !ctx.live_field_test_recorded {
                return Err(MobileMoneyError::LiveExecutionBlocked(format!(
                    "{} live execution requires recorded field-test authorization evidence",
                    caps.display_name
                )));
            }
        }
        Ok(())
    }

    fn verify_credentials<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
    ) -> BoxFuture<'a, Result<HealthCheckResult, MobileMoneyError>>;

    fn request_collection<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        req: &'a CollectionRequest<'a>,
    ) -> BoxFuture<'a, Result<CollectionSubmission, MobileMoneyError>>;

    fn query_status<'a>(
        &'a self,
        ctx: &'a ProviderExecutionContext<'a>,
        reference_id: &'a str,
    ) -> BoxFuture<'a, Result<VerifiedCollectionStatus, MobileMoneyError>>;

    fn verify_callback(
        &self,
        webhook_secret: &str,
        headers: &CallbackHeaders,
        raw_body: &[u8],
        now_unix_secs: i64,
        max_skew_secs: i64,
    ) -> Result<CallbackVerification, MobileMoneyError>;
}

#[cfg(test)]
pub(crate) mod contract_tests {
    use super::*;
    use crate::mobile_money::airtel_money::AirtelMoneyClient;
    use crate::mobile_money::crypto::compute_hmac_sha256_hex;
    use crate::mobile_money::mpesa::MpesaClient;
    use crate::mobile_money::mtn_momo::MtnMomoClient;
    use crate::mobile_money::VerifiedState;
    use axum::{
        extract::Path,
        http::{HeaderMap, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use serde_json::json;
    use tokio::net::TcpListener;

    /// Shared collection contract test suite executed identically against MTN MoMo,
    /// Airtel Money, and M-Pesa adapters.
    async fn run_shared_collection_contract(
        adapter: &dyn MobileMoneyCollectionAdapter,
        valid_ctx: &ProviderExecutionContext<'_>,
        invalid_auth_ctx: &ProviderExecutionContext<'_>,
        unsupported_market: &str,
        unsupported_currency: &str,
        sample_callback_body: &[u8],
    ) {
        let caps = adapter.capabilities();
        assert!(caps.collections_supported);
        assert!(caps.status_inquiry_supported);
        assert!(caps.signed_callbacks_supported);
        assert!(caps.supports_market_currency(
            valid_ctx.market,
            valid_ctx.currency,
            valid_ctx.sandbox
        ));
        assert!(!caps.supports_market_currency(
            unsupported_market,
            unsupported_currency,
            valid_ctx.sandbox
        ));

        // 1. Live execution gated off by default (fail-closed even with valid market/currency).
        let live_ctx = ProviderExecutionContext {
            sandbox: false,
            live_field_test_recorded: false,
            ..valid_ctx.clone()
        };
        let live_err = adapter
            .request_collection(
                &live_ctx,
                &CollectionRequest {
                    reference_id: "ref-live-blocked",
                    external_id: "EXT-LIVE",
                    amount_text: "100",
                    currency_code: valid_ctx.currency,
                    payer_msisdn: "250788123456",
                    payer_message: "Pay INV-LIVE",
                    payee_note: "Lumiere",
                    callback_url: None,
                },
            )
            .await;
        assert!(
            matches!(
                live_err,
                Err(MobileMoneyError::LiveExecutionBlocked(_))
                    | Err(MobileMoneyError::UnsupportedOperation(_))
            ),
            "expected live execution or sandbox-only currency to be blocked for {:?}, got {:?}",
            adapter.provider(),
            live_err
        );

        // 2. Unsupported market / currency pair rejected fail-closed before HTTP call.
        let bad_scope_ctx = ProviderExecutionContext {
            market: unsupported_market,
            currency: unsupported_currency,
            ..valid_ctx.clone()
        };
        let bad_scope = adapter
            .request_collection(
                &bad_scope_ctx,
                &CollectionRequest {
                    reference_id: "ref-bad-market",
                    external_id: "EXT-BAD",
                    amount_text: "100",
                    currency_code: unsupported_currency,
                    payer_msisdn: "250788123456",
                    payer_message: "Pay INV-BAD",
                    payee_note: "Lumiere",
                    callback_url: None,
                },
            )
            .await;
        assert!(
            matches!(bad_scope, Err(MobileMoneyError::UnsupportedOperation(_))),
            "expected UnsupportedOperation for {:?} ({unsupported_market}/{unsupported_currency}), got {:?}",
            adapter.provider(),
            bad_scope
        );

        // 3. Credentials health check passes on valid creds and fails on invalid creds.
        let health = adapter
            .verify_credentials(valid_ctx)
            .await
            .expect("valid credentials must pass health check");
        assert!(!health.target_environment.is_empty());
        assert!(matches!(
            adapter.verify_credentials(invalid_auth_ctx).await,
            Err(MobileMoneyError::AuthFailed(_))
        ));

        // 4. Request-to-pay: accepted, idempotent duplicate (AlreadyExists), rejected, and 500 -> Unknown.
        let mk_req = |reference_id: &'static str| CollectionRequest {
            reference_id,
            external_id: reference_id,
            amount_text: "100",
            currency_code: valid_ctx.currency,
            payer_msisdn: "254712345678",
            payer_message: "Pay INV-100",
            payee_note: "Lumiere ERP",
            callback_url: Some("https://api.example.com/v1/webhooks/cb"),
        };

        assert_eq!(
            adapter
                .request_collection(valid_ctx, &mk_req("ref-ok-1234567890"))
                .await
                .expect("accepted"),
            CollectionSubmission::Accepted
        );
        assert_eq!(
            adapter
                .request_collection(valid_ctx, &mk_req("ref-conflict-123456"))
                .await
                .expect("already exists"),
            CollectionSubmission::AlreadyExists
        );
        assert!(matches!(
            adapter
                .request_collection(valid_ctx, &mk_req("ref-bad-1234567890"))
                .await
                .expect("rejected"),
            CollectionSubmission::Rejected { .. }
        ));
        assert!(matches!(
            adapter
                .request_collection(valid_ctx, &mk_req("ref-500-1234567890"))
                .await
                .expect("unknown"),
            CollectionSubmission::Unknown { .. }
        ));

        // 5. Status inquiry: Confirmed, Failed, Expired, Pending, and NotFound.
        let confirmed = adapter
            .query_status(valid_ctx, "ref-ok-1234567890")
            .await
            .expect("confirmed status");
        assert_eq!(confirmed.state, VerifiedState::Confirmed);
        assert!(confirmed.financial_transaction_id.is_some());

        let failed = adapter
            .query_status(valid_ctx, "ref-fail-123456789")
            .await
            .expect("failed status");
        assert_eq!(failed.state, VerifiedState::Failed);

        let expired = adapter
            .query_status(valid_ctx, "ref-expired-123456")
            .await
            .expect("expired status");
        assert_eq!(expired.state, VerifiedState::Expired);

        let pending = adapter
            .query_status(valid_ctx, "ref-pending-123456")
            .await
            .expect("pending status");
        assert_eq!(pending.state, VerifiedState::Pending);

        assert!(matches!(
            adapter.query_status(valid_ctx, "ref-missing-404").await,
            Err(MobileMoneyError::NotFound(_))
        ));

        // 6. Signed callback verification: valid HMAC succeeds, tampered & stale timestamps fail closed.
        let secret = "contract-test-webhook-secret";
        let now_secs: i64 = 1_750_000_000;
        let mut signed = format!("{now_secs}.").into_bytes();
        signed.extend_from_slice(sample_callback_body);
        let valid_sig = format!("sha256={}", compute_hmac_sha256_hex(secret, &signed));
        let verified_cb = adapter
            .verify_callback(
                secret,
                &CallbackHeaders {
                    signature: Some(valid_sig.clone()),
                    timestamp_secs: Some(now_secs),
                    nonce: None,
                },
                sample_callback_body,
                now_secs + 15,
                DEFAULT_CALLBACK_MAX_SKEW_SECS,
            )
            .expect("valid signed callback must verify");
        assert_eq!(verified_cb.reference_hint, "ref-ok-1234567890");
        assert!(verified_cb.signature_verified);

        // Tampered body must be rejected.
        assert!(matches!(
            adapter.verify_callback(
                secret,
                &CallbackHeaders {
                    signature: Some(valid_sig.clone()),
                    timestamp_secs: Some(now_secs),
                    nonce: None,
                },
                br#"{"tampered":true}"#,
                now_secs + 15,
                DEFAULT_CALLBACK_MAX_SKEW_SECS,
            ),
            Err(MobileMoneyError::CallbackVerificationFailed(_))
        ));

        // Stale replay timestamp must be rejected.
        assert!(matches!(
            adapter.verify_callback(
                secret,
                &CallbackHeaders {
                    signature: Some(valid_sig),
                    timestamp_secs: Some(now_secs),
                    nonce: None,
                },
                sample_callback_body,
                now_secs + DEFAULT_CALLBACK_MAX_SKEW_SECS + 60,
                DEFAULT_CALLBACK_MAX_SKEW_SECS,
            ),
            Err(MobileMoneyError::CallbackVerificationFailed(_))
        ));
    }

    async fn spawn_mock_mtn_server() -> String {
        let app = Router::new()
            .route(
                "/collection/token/",
                post(|headers: HeaderMap| async move {
                    let sub = headers
                        .get("Ocp-Apim-Subscription-Key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if sub != "mtn-sub-ok" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"message": "invalid key"})),
                        );
                    }
                    (
                        StatusCode::OK,
                        Json(json!({"access_token": "mtn-tok-1", "expires_in": 3600})),
                    )
                }),
            )
            .route(
                "/collection/v1_0/account/balance",
                get(|| async {
                    (
                        StatusCode::OK,
                        Json(json!({"availableBalance": "10000", "currency": "EUR"})),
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
                            Json(json!({"message": "upstream outage"})),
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
                                "financialTransactionId": "MTN-FIN-1",
                                "externalId": "ref-ok-1234567890",
                                "status": "SUCCESSFUL"
                            })),
                        ),
                        "ref-fail-123456789" => (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "100",
                                "currency": "EUR",
                                "status": "FAILED",
                                "reason": {"code": "APPROVAL_REJECTED", "message": "Declined"}
                            })),
                        ),
                        "ref-expired-123456" => (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "100",
                                "currency": "EUR",
                                "status": "EXPIRED"
                            })),
                        ),
                        "ref-missing-404" => {
                            (StatusCode::NOT_FOUND, Json(json!({"message": "not found"})))
                        }
                        _ => (
                            StatusCode::OK,
                            Json(json!({"amount": "100", "currency": "EUR", "status": "PENDING"})),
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

    async fn spawn_mock_airtel_server() -> String {
        let app = Router::new()
            .route(
                "/auth/oauth2/token",
                post(|Json(body): Json<Value>| async move {
                    if body.get("client_secret").and_then(Value::as_str) != Some("airtel-sec-ok") {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"error": "invalid_client"})),
                        );
                    }
                    (
                        StatusCode::OK,
                        Json(json!({"access_token": "airtel-tok-1", "expires_in": 3600})),
                    )
                }),
            )
            .route(
                "/merchant/v1/payments/",
                post(|Json(body): Json<Value>| async move {
                    let id = body
                        .get("transaction")
                        .and_then(|t| t.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    match id {
                        "ref-conflict-123456" => (
                            StatusCode::CONFLICT,
                            Json(json!({"status": {"code": "DP00800001007", "message": "Duplicate"}})),
                        ),
                        "ref-bad-1234567890" => (
                            StatusCode::BAD_REQUEST,
                            Json(json!({"status": {"code": "DP00800001005", "message": "Invalid msisdn"}})),
                        ),
                        "ref-500-1234567890" => (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"status": {"message": "temporary error"}})),
                        ),
                        _ => (
                            StatusCode::OK,
                            Json(json!({
                                "data": {"transaction": {"id": id, "status": "TIP"}},
                                "status": {"code": "200", "message": "SUCCESS", "success": true}
                            })),
                        ),
                    }
                }),
            )
            .route(
                "/standard/v1/payments/:id",
                get(|Path(id): Path<String>| async move {
                    match id.as_str() {
                        "ref-ok-1234567890" => (
                            StatusCode::OK,
                            Json(json!({
                                "data": {
                                    "transaction": {
                                        "id": id,
                                        "airtel_money_id": "AIRTEL-FIN-1",
                                        "status": "TS",
                                        "amount": "100",
                                        "currency": "RWF",
                                        "message": "Success"
                                    }
                                },
                                "status": {"code": "200", "success": true}
                            })),
                        ),
                        "ref-fail-123456789" => (
                            StatusCode::OK,
                            Json(json!({
                                "data": {
                                    "transaction": {
                                        "id": id,
                                        "status": "TF",
                                        "amount": "100",
                                        "currency": "RWF",
                                        "message": "Insufficient funds"
                                    }
                                },
                                "status": {"code": "200", "success": true}
                            })),
                        ),
                        "ref-expired-123456" => (
                            StatusCode::OK,
                            Json(json!({
                                "data": {
                                    "transaction": {
                                        "id": id,
                                        "status": "TE",
                                        "amount": "100",
                                        "currency": "RWF",
                                        "message": "Expired"
                                    }
                                },
                                "status": {"code": "200", "success": true}
                            })),
                        ),
                        "ref-missing-404" => {
                            (StatusCode::NOT_FOUND, Json(json!({"message": "not found"})))
                        }
                        _ => (
                            StatusCode::OK,
                            Json(json!({
                                "data": {
                                    "transaction": {
                                        "id": id,
                                        "status": "TIP",
                                        "amount": "100",
                                        "currency": "RWF"
                                    }
                                },
                                "status": {"code": "200", "success": true}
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

    async fn spawn_mock_mpesa_server(credentials: &MpesaSecrets) -> String {
        let expected_auth = format!(
            "Basic {}",
            STANDARD.encode(format!(
                "{}:{}",
                credentials.consumer_key, credentials.consumer_secret
            ))
        );
        let app = Router::new()
            .route(
                "/oauth/v1/generate",
                get(move |headers: HeaderMap| async move {
                    let auth = headers
                        .get("Authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if auth != expected_auth {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"errorMessage": "Invalid credentials"})),
                        );
                    }
                    (
                        StatusCode::OK,
                        Json(json!({"access_token": "mpesa-tok-1", "expires_in": "3599"})),
                    )
                }),
            )
            .route(
                "/mpesa/stkpush/v1/processrequest",
                post(|Json(body): Json<Value>| async move {
                    let acct_ref = body
                        .get("AccountReference")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    match acct_ref {
                        "ref-conflict-123456" => (
                            StatusCode::CONFLICT,
                            Json(json!({"errorCode": "500.001.1001", "errorMessage": "Duplicate request"})),
                        ),
                        "ref-bad-1234567890" => (
                            StatusCode::BAD_REQUEST,
                            Json(json!({"errorCode": "400.002.02", "errorMessage": "Invalid PhoneNumber"})),
                        ),
                        "ref-500-1234567890" => (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"errorMessage": "Gateway outage"})),
                        ),
                        _ => (
                            StatusCode::OK,
                            Json(json!({
                                "MerchantRequestID": "MR-1",
                                "CheckoutRequestID": acct_ref,
                                "ResponseCode": "0",
                                "ResponseDescription": "Success. Request accepted for processing"
                            })),
                        ),
                    }
                }),
            )
            .route(
                "/mpesa/stkpushquery/v1/query",
                post(|Json(body): Json<Value>| async move {
                    let ref_id = body
                        .get("CheckoutRequestID")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    match ref_id {
                        "ref-ok-1234567890" => (
                            StatusCode::OK,
                            Json(json!({
                                "ResponseCode": "0",
                                "CheckoutRequestID": ref_id,
                                "ResultCode": "0",
                                "ResultDesc": "The service request is processed successfully.",
                                "MpesaReceiptNumber": "QWE123RTY",
                                "Amount": "100"
                            })),
                        ),
                        "ref-fail-123456789" => (
                            StatusCode::OK,
                            Json(json!({
                                "ResponseCode": "0",
                                "CheckoutRequestID": ref_id,
                                "ResultCode": "1032",
                                "ResultDesc": "Request cancelled by user"
                            })),
                        ),
                        "ref-expired-123456" => (
                            StatusCode::OK,
                            Json(json!({
                                "ResponseCode": "0",
                                "CheckoutRequestID": ref_id,
                                "ResultCode": "1037",
                                "ResultDesc": "DS timeout user cannot be reached"
                            })),
                        ),
                        "ref-missing-404" => (
                            StatusCode::NOT_FOUND,
                            Json(json!({"errorCode": "404.001.03", "errorMessage": "Transaction not found"})),
                        ),
                        _ => (
                            StatusCode::OK,
                            Json(json!({
                                "ResponseCode": "0",
                                "CheckoutRequestID": ref_id,
                                "ResultCode": "500.001.1001",
                                "ResultDesc": "Transaction is still being processed"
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

    #[tokio::test]
    async fn shared_collection_contract_passes_for_mtn_airtel_and_mpesa() {
        // 1. MTN MoMo
        let mtn_base = spawn_mock_mtn_server().await;
        let mtn_adapter = MtnMomoClient::with_base_url(mtn_base);
        let mtn_ok = ProviderCredentials::Mtn(MtnMomoSecrets {
            api_user: "mtn-user".into(),
            api_key: "mtn-key".into(),
            subscription_key: "mtn-sub-ok".into(),
        });
        let mtn_bad = ProviderCredentials::Mtn(MtnMomoSecrets {
            api_user: "mtn-user".into(),
            api_key: "mtn-key".into(),
            subscription_key: "wrong".into(),
        });
        run_shared_collection_contract(
            &mtn_adapter,
            &ProviderExecutionContext {
                cache_key: "mtn-contract-ok",
                market: "RW",
                currency: "EUR",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &mtn_ok,
            },
            &ProviderExecutionContext {
                cache_key: "mtn-contract-bad",
                market: "RW",
                currency: "EUR",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &mtn_bad,
            },
            "KE",
            "KES",
            br#"{"referenceId":"ref-ok-1234567890","status":"SUCCESSFUL"}"#,
        )
        .await;

        // 2. Airtel Money
        let airtel_base = spawn_mock_airtel_server().await;
        let airtel_adapter = AirtelMoneyClient::with_base_url(airtel_base);
        let airtel_ok = ProviderCredentials::Airtel(AirtelMoneySecrets {
            client_id: "airtel-id-ok".into(),
            client_secret: "airtel-sec-ok".into(),
        });
        let airtel_bad = ProviderCredentials::Airtel(AirtelMoneySecrets {
            client_id: "airtel-id-ok".into(),
            client_secret: "wrong".into(),
        });
        run_shared_collection_contract(
            &airtel_adapter,
            &ProviderExecutionContext {
                cache_key: "airtel-contract-ok",
                market: "RW",
                currency: "RWF",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &airtel_ok,
            },
            &ProviderExecutionContext {
                cache_key: "airtel-contract-bad",
                market: "RW",
                currency: "RWF",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &airtel_bad,
            },
            "ZA",
            "ZAR",
            br#"{"transaction":{"id":"ref-ok-1234567890","status_code":"TS"}}"#,
        )
        .await;

        // 3. M-Pesa
        let credentials = MpesaSecrets {
            consumer_key: uuid::Uuid::new_v4().to_string(),
            consumer_secret: uuid::Uuid::new_v4().to_string(),
            passkey: "test-passkey".into(),
            short_code: "174379".into(),
        };
        let mpesa_base = spawn_mock_mpesa_server(&credentials).await;
        let mpesa_adapter = MpesaClient::with_base_url(mpesa_base);
        let mpesa_ok = ProviderCredentials::Mpesa(credentials.clone());
        let mpesa_bad = ProviderCredentials::Mpesa(MpesaSecrets {
            consumer_secret: "wrong".into(),
            ..credentials
        });
        run_shared_collection_contract(
            &mpesa_adapter,
            &ProviderExecutionContext {
                cache_key: "mpesa-contract-ok",
                market: "KE",
                currency: "KES",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &mpesa_ok,
            },
            &ProviderExecutionContext {
                cache_key: "mpesa-contract-bad",
                market: "KE",
                currency: "KES",
                sandbox: true,
                target_environment: "sandbox",
                live_field_test_recorded: false,
                credentials: &mpesa_bad,
            },
            "RW",
            "RWF",
            br#"{"Body":{"stkCallback":{"CheckoutRequestID":"ref-ok-1234567890","ResultCode":0}}}"#,
        )
        .await;
    }

    #[test]
    fn provider_capability_matrix_enforces_markets_currencies_and_live_gates() {
        let mtn = capabilities_for(MobileMoneyProvider::MtnMomo);
        assert!(mtn.supports_market_currency("RW", "RWF", false));
        assert!(mtn.supports_market_currency("UG", "UGX", false));
        assert!(mtn.supports_market_currency("GH", "GHS", false));
        assert!(mtn.supports_market_currency("CM", "XAF", false));
        assert!(mtn.supports_market_currency("ZA", "ZAR", false));
        assert!(!mtn.supports_market_currency("RW", "EUR", false));
        assert!(mtn.supports_market_currency("RW", "EUR", true));
        assert!(!mtn.supports_market_currency("KE", "KES", true));

        let airtel = capabilities_for(MobileMoneyProvider::AirtelMoney);
        assert!(airtel.supports_market_currency("RW", "RWF", false));
        assert!(airtel.supports_market_currency("UG", "UGX", false));
        assert!(airtel.supports_market_currency("KE", "KES", false));
        assert!(airtel.supports_market_currency("TZ", "TZS", false));
        assert!(airtel.supports_market_currency("ZM", "ZMW", false));
        assert!(!airtel.supports_market_currency("RW", "KES", false));
        assert!(!airtel.supports_market_currency("GH", "GHS", true));
        assert!(!airtel.payouts_live_enabled);

        let mpesa = capabilities_for(MobileMoneyProvider::Mpesa);
        assert!(mpesa.supports_market_currency("KE", "KES", false));
        assert!(mpesa.supports_market_currency("TZ", "TZS", false));
        assert!(!mpesa.supports_market_currency("KE", "TZS", false));
        assert!(!mpesa.supports_market_currency("RW", "RWF", true));
        assert!(!mpesa.payouts_live_enabled);
    }
}
