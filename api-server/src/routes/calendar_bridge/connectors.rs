//! Self-service calendar connector lifecycle (Google OAuth PKCE, Microsoft Graph
//! OAuth PKCE, iCloud CalDAV), revocation guard, audit trail, two-way background
//! sync orchestration, and conflict review endpoints.

use super::{
    conflict_review::{
        detect_sync_decision, resolve_conflict, ConflictCase, ConflictResolution, LocalEventState,
        RemoteEventState, ResolvedSyncAction, SyncBaseline, SyncDecision, TimeSpan,
    },
    denied,
    icloud_caldav::{discover_icloud_calendars, validate_icloud_calendar_url, IcloudCredentials},
    id, invalid,
    oauth_pkce::{
        build_authorization_url, exchange_code_for_tokens, refresh_oauth_tokens,
        resolve_credential_key, revoke_oauth_provider_tokens, CalendarProvider, OAuthClientConfig,
        OAuthProvider, OAuthTokenBundle, PendingOAuthState, PkcePair, RevocationReport,
    },
    work_store::{self, db_error},
};
use crate::{error::ApiError, state::AppState, trusted_context::opaque_correlation_id};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue},
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, future::Future, pin::Pin, sync::Arc};
use tower_cookies::Cookies;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/calendar/connectors/status", post(connector_status))
        .route("/calendar/connectors/oauth/start", post(oauth_start))
        .route("/calendar/connectors/oauth/callback", post(oauth_callback))
        .route("/calendar/connectors/icloud/connect", post(icloud_connect))
        .route("/calendar/connectors/disconnect", post(disconnect))
        .route(
            "/calendar/connectors/conflicts/resolve",
            post(resolve_conflict_route),
        )
}

/// Scope tuple identifying a single user's connector within an org + company.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorScope {
    pub organization_id: String,
    pub company_id: String,
    pub actor_id: String,
}

impl ConnectorScope {
    pub fn validate(&self) -> Result<(u64, u64), ApiError> {
        let org = id(&self.organization_id)?;
        let company = id(&self.company_id)?;
        if crate::session::parse_stdb_identity_hex(&self.actor_id).as_ref() != Some(&self.actor_id)
        {
            return Err(denied());
        }
        Ok((org, company))
    }
}

/// Connection lifecycle state.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus {
    Active,
    Revoked,
}

impl ConnectionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Revoked => "revoked",
        }
    }
}

/// Public (secret-free) view of a calendar connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSummary {
    pub id: String,
    pub provider: CalendarProvider,
    pub connection_key: String,
    pub status: ConnectionStatus,
    pub account_label: String,
    pub calendar_id: Option<String>,
    pub tenant_id: Option<String>,
    pub time_zone: Option<String>,
    pub sync_token: Option<String>,
    pub token_version: u64,
    pub connected_at: DateTime<Utc>,
    pub token_rotated_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
}

/// Immutable audit record for connection lifecycle & sync guard events.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorAuditEntry {
    pub connection_id: String,
    pub scope: ConnectorScope,
    pub provider: CalendarProvider,
    pub event_type: String,
    pub detail: Value,
    pub created_at: DateTime<Utc>,
}

/// Derives the 64-char hex `connection_key` shared with `work.calendar_bindings`.
/// Reconnection generates a fresh `connection_id`, producing a fresh `connection_key`
/// so revoked consent tokens and old leases can never be replayed.
pub fn derive_connection_key(
    scope: &ConnectorScope,
    connection_id: &str,
    provider: CalendarProvider,
    account_anchor: &str,
) -> String {
    let parts = json!([
        scope.organization_id,
        scope.company_id,
        scope.actor_id,
        connection_id,
        provider.as_str(),
        account_anchor,
    ]);
    hex::encode(Sha256::digest(parts.to_string().as_bytes()))
}

/// Internal connection record with encrypted credentials.
#[derive(Clone)]
pub struct ConnectionRecord {
    pub id: String,
    pub scope: ConnectorScope,
    pub provider: CalendarProvider,
    pub connection_key: String,
    pub status: ConnectionStatus,
    pub account_label: String,
    pub calendar_id: Option<String>,
    pub tenant_id: Option<String>,
    pub time_zone: Option<String>,
    pub credentials_enc: Option<String>,
    pub sync_token: Option<String>,
    pub token_version: u64,
    pub connected_at: DateTime<Utc>,
    pub token_rotated_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub revoked_reason: Option<String>,
}

impl ConnectionRecord {
    pub fn summary(&self) -> ConnectionSummary {
        ConnectionSummary {
            id: self.id.clone(),
            provider: self.provider,
            connection_key: self.connection_key.clone(),
            status: self.status,
            account_label: self.account_label.clone(),
            calendar_id: self.calendar_id.clone(),
            tenant_id: self.tenant_id.clone(),
            time_zone: self.time_zone.clone(),
            sync_token: self.sync_token.clone(),
            token_version: self.token_version,
            connected_at: self.connected_at,
            token_rotated_at: self.token_rotated_at,
            revoked_at: self.revoked_at,
        }
    }

    pub fn is_active(&self) -> bool {
        self.status == ConnectionStatus::Active
            && self.revoked_at.is_none()
            && self.credentials_enc.is_some()
    }
}

/// Delta snapshot returned by a provider transport during a background sync cycle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderDelta {
    pub events: BTreeMap<String, RemoteEventState>,
    pub next_sync_token: String,
}

/// Provider-agnostic async transport used by the background two-way sync runner.
/// Production implementations wrap Google Calendar REST, Microsoft Graph, and iCloud CalDAV;
/// automated tests supply deterministic provider fakes with full call accounting.
pub trait CalendarProviderTransport: Send + Sync {
    fn provider(&self) -> CalendarProvider;

    fn fetch_delta<'a>(
        &'a self,
        sync_token: Option<&'a str>,
    ) -> Pin<Box<dyn Future<Output = Result<ProviderDelta, ApiError>> + Send + 'a>>;

    fn create_event<'a>(
        &'a self,
        local_id: &'a str,
        span: TimeSpan,
    ) -> Pin<Box<dyn Future<Output = Result<(String, String), ApiError>> + Send + 'a>>;

    fn reschedule_event<'a>(
        &'a self,
        remote_id: &'a str,
        expected_version: Option<&'a str>,
        span: TimeSpan,
    ) -> Pin<Box<dyn Future<Output = Result<String, ApiError>> + Send + 'a>>;

    fn cancel_event<'a>(
        &'a self,
        remote_id: &'a str,
        expected_version: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), ApiError>> + Send + 'a>>;

    fn revoke_credentials<'a>(
        &'a self,
    ) -> Pin<Box<dyn Future<Output = Result<bool, ApiError>> + Send + 'a>>;
}

/// Summary of a single closed-browser background sync cycle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BackgroundSyncReport {
    pub created: usize,
    pub pushed: usize,
    pub applied_remote: usize,
    pub cancelled_remote: usize,
    pub cancelled_local: usize,
    pub conflicts_queued: usize,
    pub sync_token: String,
}

/// Stateful, scope-isolated calendar connector & two-way sync engine.
/// Enforces:
/// - OAuth 2.0 PKCE + single-use state nonces for Google & Microsoft
/// - CalDAV app-specific password encrypted storage for iCloud
/// - Zero duplicate active connections per `(org, company, actor, provider)`
/// - Immediate credential purge & worker block on disconnect/revocation
/// - Fresh connection token on reconnect while preserving audit history
/// - Explicit conflict review (never silent overwrite) with `keep_local` / `keep_remote` / `merge`
pub struct CalendarConnectorEngine {
    encryption_key: [u8; 32],
    oauth_states: BTreeMap<String, PendingOAuthState>,
    connections: Vec<ConnectionRecord>,
    baselines: BTreeMap<String, BTreeMap<String, SyncBaseline>>,
    conflicts: BTreeMap<String, BTreeMap<String, ConflictCase>>,
    audit_log: Vec<ConnectorAuditEntry>,
}

impl CalendarConnectorEngine {
    pub fn new(encryption_key: [u8; 32]) -> Result<Self, ApiError> {
        if encryption_key == [0u8; 32] {
            return Err(ApiError::BadRequest("Invalid encryption key".into()));
        }
        Ok(Self {
            encryption_key,
            oauth_states: BTreeMap::new(),
            connections: Vec::new(),
            baselines: BTreeMap::new(),
            conflicts: BTreeMap::new(),
            audit_log: Vec::new(),
        })
    }

    pub fn active_connection(
        &self,
        scope: &ConnectorScope,
        provider: CalendarProvider,
    ) -> Option<&ConnectionRecord> {
        self.connections
            .iter()
            .find(|c| c.scope == *scope && c.provider == provider && c.is_active())
    }

    pub fn active_connections_count(
        &self,
        scope: &ConnectorScope,
        provider: CalendarProvider,
    ) -> usize {
        self.connections
            .iter()
            .filter(|c| c.scope == *scope && c.provider == provider && c.is_active())
            .count()
    }

    pub fn connection_by_id(&self, id: &str) -> Option<&ConnectionRecord> {
        self.connections.iter().find(|c| c.id == id)
    }

    pub fn audit_history(&self, scope: &ConnectorScope) -> Vec<&ConnectorAuditEntry> {
        self.audit_log
            .iter()
            .filter(|entry| entry.scope == *scope)
            .collect()
    }

    pub fn open_conflicts(&self, connection_key: &str) -> Vec<&ConflictCase> {
        self.conflicts
            .get(connection_key)
            .map(|m| m.values().collect())
            .unwrap_or_default()
    }

    pub fn baseline(&self, connection_key: &str, local_id: &str) -> Option<&SyncBaseline> {
        self.baselines
            .get(connection_key)
            .and_then(|m| m.get(local_id))
    }

    /// Starts an OAuth 2.0 PKCE authorization flow for Google or Microsoft.
    pub fn start_oauth_connect(
        &mut self,
        scope: &ConnectorScope,
        config: &OAuthClientConfig,
        redirect_uri: &str,
        now: DateTime<Utc>,
    ) -> Result<(String, String, DateTime<Utc>), ApiError> {
        scope.validate()?;
        let pkce = PkcePair::generate();
        let pending = PendingOAuthState::create(
            &self.encryption_key,
            scope.organization_id.clone(),
            scope.company_id.clone(),
            scope.actor_id.clone(),
            config.provider,
            redirect_uri.to_owned(),
            &pkce,
            now,
        )?;
        let auth_url = build_authorization_url(config, redirect_uri, &pending.state_nonce, &pkce)?;
        let state = pending.state_nonce.clone();
        let expires_at = pending.expires_at;
        self.oauth_states.insert(state.clone(), pending);
        Ok((auth_url, state, expires_at))
    }

    /// Consumes the single-use state nonce and verifies PKCE + scope binding,
    /// returning the decrypted PKCE code verifier for token exchange.
    pub fn consume_oauth_state(
        &mut self,
        scope: &ConnectorScope,
        provider: OAuthProvider,
        state_nonce: &str,
        redirect_uri: &str,
        now: DateTime<Utc>,
    ) -> Result<String, ApiError> {
        scope.validate()?;
        let pending = self
            .oauth_states
            .get_mut(state_nonce)
            .ok_or_else(|| ApiError::Forbidden("Unknown OAuth state".into()))?;
        pending.verify_and_consume(
            &self.encryption_key,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            provider,
            state_nonce,
            redirect_uri,
            now,
        )
    }

    /// Finalizes a Google or Microsoft OAuth connection after code exchange.
    /// Prevents duplicate active connections per `(org, company, actor, provider)`.
    pub fn finalize_oauth_connection(
        &mut self,
        scope: &ConnectorScope,
        bundle: OAuthTokenBundle,
        now: DateTime<Utc>,
    ) -> Result<ConnectionSummary, ApiError> {
        scope.validate()?;
        let provider = bundle.provider.as_provider();
        let had_prior = self
            .connections
            .iter()
            .any(|c| c.scope == *scope && c.provider == provider);

        // Supersede any existing active connection atomically so duplicates can never exist.
        self.revoke_existing_active_locally(scope, provider, "superseded_by_reconnect", now);

        let connection_id = format!("cal_{}", opaque_correlation_id());
        let anchor = format!(
            "{}:{}",
            bundle.tenant_id.as_deref().unwrap_or(""),
            bundle.calendar_id
        );
        let connection_key = derive_connection_key(scope, &connection_id, provider, &anchor);
        let encrypted = bundle.encrypt(&self.encryption_key)?;
        let record = ConnectionRecord {
            id: connection_id.clone(),
            scope: scope.clone(),
            provider,
            connection_key,
            status: ConnectionStatus::Active,
            account_label: bundle.account_label.clone(),
            calendar_id: Some(bundle.calendar_id.clone()),
            tenant_id: bundle.tenant_id.clone(),
            time_zone: None,
            credentials_enc: Some(encrypted),
            sync_token: None,
            token_version: bundle.token_version,
            connected_at: now,
            token_rotated_at: Some(now),
            revoked_at: None,
            revoked_reason: None,
        };
        let summary = record.summary();
        self.connections.push(record);
        self.audit_log.push(ConnectorAuditEntry {
            connection_id,
            scope: scope.clone(),
            provider,
            event_type: if had_prior {
                "reconnected".into()
            } else {
                "connected".into()
            },
            detail: json!({
                "authMethod": "oauth2_pkce",
                "calendarId": summary.calendar_id,
            }),
            created_at: now,
        });
        Ok(summary)
    }

    /// Rotates encrypted OAuth tokens in place for an active connection while preserving
    /// its stable `connection_key` and incrementing `token_version`.
    pub fn rotate_oauth_connection_tokens(
        &mut self,
        connection_id: &str,
        new_access_token: String,
        new_refresh_token: Option<String>,
        expires_in_secs: i64,
        now: DateTime<Utc>,
    ) -> Result<ConnectionSummary, ApiError> {
        let record = self
            .connections
            .iter_mut()
            .find(|c| c.id == connection_id)
            .ok_or_else(|| ApiError::NotFound("Calendar connection not found".into()))?;
        if !record.is_active() {
            return Err(ApiError::Forbidden(
                "Cannot rotate credentials on a revoked calendar connection".into(),
            ));
        }
        let enc = record
            .credentials_enc
            .as_deref()
            .ok_or(ApiError::Unauthorized)?;
        let bundle = OAuthTokenBundle::decrypt(&self.encryption_key, enc)?;
        let rotated = bundle.rotate(new_access_token, new_refresh_token, expires_in_secs, now)?;
        record.credentials_enc = Some(rotated.encrypt(&self.encryption_key)?);
        record.token_version = rotated.token_version;
        record.token_rotated_at = Some(now);
        let summary = record.summary();
        self.audit_log.push(ConnectorAuditEntry {
            connection_id: record.id.clone(),
            scope: record.scope.clone(),
            provider: record.provider,
            event_type: "token_rotated".into(),
            detail: json!({ "tokenVersion": rotated.token_version }),
            created_at: now,
        });
        Ok(summary)
    }

    /// Connects Apple iCloud Calendar using Apple ID + app-specific password (CalDAV).
    pub fn connect_icloud(
        &mut self,
        scope: &ConnectorScope,
        creds: IcloudCredentials,
        now: DateTime<Utc>,
    ) -> Result<ConnectionSummary, ApiError> {
        scope.validate()?;
        let provider = CalendarProvider::Icloud;
        let had_prior = self
            .connections
            .iter()
            .any(|c| c.scope == *scope && c.provider == provider);

        self.revoke_existing_active_locally(scope, provider, "superseded_by_reconnect", now);

        let connection_id = format!("cal_{}", opaque_correlation_id());
        let anchor = format!("{}:{}", creds.apple_id, creds.calendar_url);
        let connection_key = derive_connection_key(scope, &connection_id, provider, &anchor);
        let encrypted = creds.encrypt(&self.encryption_key)?;
        let record = ConnectionRecord {
            id: connection_id.clone(),
            scope: scope.clone(),
            provider,
            connection_key,
            status: ConnectionStatus::Active,
            account_label: creds.apple_id.clone(),
            calendar_id: Some(creds.calendar_url.clone()),
            tenant_id: None,
            time_zone: Some(creds.time_zone.clone()),
            credentials_enc: Some(encrypted),
            sync_token: None,
            token_version: 1,
            connected_at: now,
            token_rotated_at: None,
            revoked_at: None,
            revoked_reason: None,
        };
        let summary = record.summary();
        self.connections.push(record);
        self.audit_log.push(ConnectorAuditEntry {
            connection_id,
            scope: scope.clone(),
            provider,
            event_type: if had_prior {
                "reconnected".into()
            } else {
                "connected".into()
            },
            detail: json!({
                "authMethod": "caldav_app_password",
                "calendarName": creds.calendar_name,
            }),
            created_at: now,
        });
        Ok(summary)
    }

    fn revoke_existing_active_locally(
        &mut self,
        scope: &ConnectorScope,
        provider: CalendarProvider,
        reason: &str,
        now: DateTime<Utc>,
    ) -> Vec<String> {
        let mut revoked_ids = Vec::new();
        for conn in &mut self.connections {
            if conn.scope == *scope
                && conn.provider == provider
                && conn.status == ConnectionStatus::Active
            {
                conn.status = ConnectionStatus::Revoked;
                conn.credentials_enc = None;
                conn.sync_token = None;
                conn.revoked_at = Some(now);
                conn.revoked_reason = Some(reason.to_owned());
                revoked_ids.push(conn.id.clone());
            }
        }
        for cid in &revoked_ids {
            self.audit_log.push(ConnectorAuditEntry {
                connection_id: cid.clone(),
                scope: scope.clone(),
                provider,
                event_type: "revoked".into(),
                detail: json!({ "reason": reason, "credentialsPurged": true }),
                created_at: now,
            });
        }
        revoked_ids
    }

    /// Disconnects and immediately revokes an active connection: calls provider revocation,
    /// purges encrypted credentials, marks status `revoked`, and preserves audit history.
    pub async fn disconnect_connection(
        &mut self,
        scope: &ConnectorScope,
        provider: CalendarProvider,
        transport: &dyn CalendarProviderTransport,
        reason: &str,
        now: DateTime<Utc>,
    ) -> Result<RevocationReport, ApiError> {
        scope.validate()?;
        let exists_active = self.active_connection(scope, provider).is_some();
        if !exists_active {
            return Err(ApiError::NotFound(
                "No active calendar connection for this provider".into(),
            ));
        }
        let remote_revoked = transport.revoke_credentials().await.unwrap_or(false);
        self.revoke_existing_active_locally(scope, provider, reason, now);
        Ok(RevocationReport {
            provider,
            remote_revoked,
            credentials_purged: true,
        })
    }

    /// Executes a closed-browser background two-way sync cycle for `connection_id`.
    ///
    /// **Revocation guard:** If the connection is `revoked` or missing encrypted credentials,
    /// this refuses IMMEDIATELY before touching `transport` (zero provider reads or writes)
    /// and logs `sync_blocked_revoked`.
    pub async fn run_background_sync(
        &mut self,
        connection_id: &str,
        transport: &dyn CalendarProviderTransport,
        local_events: &mut BTreeMap<String, LocalEventState>,
        now: DateTime<Utc>,
    ) -> Result<BackgroundSyncReport, ApiError> {
        let Some(conn_idx) = self.connections.iter().position(|c| c.id == connection_id) else {
            return Err(ApiError::NotFound("Calendar connection not found".into()));
        };
        let conn = &self.connections[conn_idx];
        if !conn.is_active() {
            self.audit_log.push(ConnectorAuditEntry {
                connection_id: conn.id.clone(),
                scope: conn.scope.clone(),
                provider: conn.provider,
                event_type: "sync_blocked_revoked".into(),
                detail: json!({ "status": conn.status.as_str() }),
                created_at: now,
            });
            return Err(ApiError::Forbidden(
                "Calendar connection is revoked; background sync refused".into(),
            ));
        }
        if transport.provider() != conn.provider {
            return Err(ApiError::BadRequest("Provider transport mismatch".into()));
        }

        let connection_key = conn.connection_key.clone();
        let prev_sync_token = conn.sync_token.clone();
        let scope = conn.scope.clone();
        let provider = conn.provider;

        let delta = transport.fetch_delta(prev_sync_token.as_deref()).await?;

        let mut report = BackgroundSyncReport {
            created: 0,
            pushed: 0,
            applied_remote: 0,
            cancelled_remote: 0,
            cancelled_local: 0,
            conflicts_queued: 0,
            sync_token: delta.next_sync_token.clone(),
        };

        let existing_baselines = self
            .baselines
            .get(&connection_key)
            .cloned()
            .unwrap_or_default();

        // 1. Reconcile all existing linked events.
        let mut next_baselines = existing_baselines.clone();
        for (local_id, baseline) in &existing_baselines {
            let Some(local) = local_events.get(local_id).cloned() else {
                continue;
            };
            let remote =
                delta
                    .events
                    .get(&baseline.remote_id)
                    .cloned()
                    .unwrap_or(RemoteEventState {
                        remote_id: baseline.remote_id.clone(),
                        span: None,
                        version: None,
                        cancelled: true,
                    });

            match detect_sync_decision(baseline, &local, &remote) {
                SyncDecision::NoOp => {}
                SyncDecision::PushLocal {
                    local_id,
                    remote_id,
                    expected_version,
                    target,
                } => {
                    let new_ver = transport
                        .reschedule_event(&remote_id, Some(&expected_version), target)
                        .await?;
                    next_baselines.insert(
                        local_id,
                        SyncBaseline {
                            remote_id,
                            version: new_ver,
                            span: target,
                        },
                    );
                    report.pushed += 1;
                }
                SyncDecision::CancelRemote {
                    local_id,
                    remote_id,
                    expected_version,
                } => {
                    transport
                        .cancel_event(&remote_id, &expected_version)
                        .await?;
                    next_baselines.remove(&local_id);
                    report.cancelled_remote += 1;
                }
                SyncDecision::ApplyRemote {
                    local_id,
                    remote_id,
                    new_version,
                    target,
                } => {
                    if let Some(local_mut) = local_events.get_mut(&local_id) {
                        local_mut.span = Some(target);
                        local_mut.cancelled = false;
                    }
                    next_baselines.insert(
                        local_id,
                        SyncBaseline {
                            remote_id,
                            version: new_version,
                            span: target,
                        },
                    );
                    report.applied_remote += 1;
                }
                SyncDecision::CancelLocal { local_id } => {
                    if let Some(local_mut) = local_events.get_mut(&local_id) {
                        local_mut.cancelled = true;
                    }
                    next_baselines.remove(&local_id);
                    report.cancelled_local += 1;
                }
                SyncDecision::AdvanceBaseline {
                    local_id,
                    remote_id,
                    new_version,
                    span,
                } => {
                    if let (Some(ver), Some(s)) = (new_version, span) {
                        next_baselines.insert(
                            local_id,
                            SyncBaseline {
                                remote_id,
                                version: ver,
                                span: s,
                            },
                        );
                    } else {
                        next_baselines.remove(&local_id);
                    }
                }
                SyncDecision::ConflictReview(conflict) => {
                    // NEVER silently overwrite either side — queue for explicit review!
                    self.conflicts
                        .entry(connection_key.clone())
                        .or_default()
                        .insert(conflict.local_id.clone(), conflict.clone());
                    self.audit_log.push(ConnectorAuditEntry {
                        connection_id: connection_id.to_owned(),
                        scope: scope.clone(),
                        provider,
                        event_type: "conflict_detected".into(),
                        detail: json!({
                            "localId": conflict.local_id,
                            "remoteId": conflict.remote_id,
                            "reason": conflict.reason,
                        }),
                        created_at: now,
                    });
                    report.conflicts_queued += 1;
                }
            }
        }

        // 2. Publish brand-new local events that have no baseline yet.
        let horizon = now + Duration::days(30);
        for (local_id, local) in local_events.iter() {
            if next_baselines.contains_key(local_id) || local.cancelled {
                continue;
            }
            let Some(span) = local.span else {
                continue;
            };
            if span.start < now || span.stop > horizon {
                continue;
            }
            let (remote_id, version) = transport.create_event(local_id, span).await?;
            next_baselines.insert(
                local_id.clone(),
                SyncBaseline {
                    remote_id,
                    version,
                    span,
                },
            );
            report.created += 1;
        }

        self.baselines.insert(connection_key, next_baselines);
        if let Some(conn_mut) = self.connections.get_mut(conn_idx) {
            conn_mut.sync_token = Some(delta.next_sync_token);
        }

        Ok(report)
    }

    /// Applies an explicit operator conflict decision (`keep_local`, `keep_remote`, `merge`)
    /// deterministically across both local ERP state and remote provider state.
    pub async fn apply_conflict_resolution(
        &mut self,
        connection_id: &str,
        local_id: &str,
        resolution: &ConflictResolution,
        transport: &dyn CalendarProviderTransport,
        local_events: &mut BTreeMap<String, LocalEventState>,
        now: DateTime<Utc>,
    ) -> Result<(), ApiError> {
        let conn = self
            .connections
            .iter()
            .find(|c| c.id == connection_id)
            .ok_or_else(|| ApiError::NotFound("Calendar connection not found".into()))?;
        if !conn.is_active() {
            return Err(ApiError::Forbidden(
                "Cannot resolve conflict on a revoked connection".into(),
            ));
        }
        let connection_key = conn.connection_key.clone();
        let scope = conn.scope.clone();
        let provider = conn.provider;

        let conflict = self
            .conflicts
            .get(&connection_key)
            .and_then(|m| m.get(local_id))
            .cloned()
            .ok_or_else(|| ApiError::NotFound("Open calendar conflict not found".into()))?;

        let action = resolve_conflict(&conflict, resolution, now)?;
        let baselines = self.baselines.entry(connection_key.clone()).or_default();

        match action {
            ResolvedSyncAction::PushLocal {
                local_id,
                remote_id,
                expected_remote_version,
                target,
            } => {
                let new_ver = if expected_remote_version.is_some() {
                    transport
                        .reschedule_event(&remote_id, expected_remote_version.as_deref(), target)
                        .await?
                } else {
                    let (_, ver) = transport.create_event(&local_id, target).await?;
                    ver
                };
                baselines.insert(
                    local_id,
                    SyncBaseline {
                        remote_id,
                        version: new_ver,
                        span: target,
                    },
                );
            }
            ResolvedSyncAction::CancelRemote {
                local_id,
                remote_id,
                expected_remote_version,
            } => {
                transport
                    .cancel_event(&remote_id, &expected_remote_version)
                    .await?;
                baselines.remove(&local_id);
            }
            ResolvedSyncAction::ApplyRemote {
                local_id,
                remote_id,
                new_version,
                target,
            } => {
                if let Some(local_mut) = local_events.get_mut(&local_id) {
                    local_mut.span = Some(target);
                    local_mut.cancelled = false;
                }
                baselines.insert(
                    local_id,
                    SyncBaseline {
                        remote_id,
                        version: new_version,
                        span: target,
                    },
                );
            }
            ResolvedSyncAction::CancelLocal { local_id } => {
                if let Some(local_mut) = local_events.get_mut(&local_id) {
                    local_mut.cancelled = true;
                }
                baselines.remove(&local_id);
            }
            ResolvedSyncAction::ApplyMerged {
                local_id,
                remote_id,
                expected_remote_version,
                merged,
            } => {
                if let Some(local_mut) = local_events.get_mut(&local_id) {
                    local_mut.span = Some(merged);
                    local_mut.cancelled = false;
                }
                let new_ver = if expected_remote_version.is_some() {
                    transport
                        .reschedule_event(&remote_id, expected_remote_version.as_deref(), merged)
                        .await?
                } else {
                    let (_, ver) = transport.create_event(&local_id, merged).await?;
                    ver
                };
                baselines.insert(
                    local_id,
                    SyncBaseline {
                        remote_id,
                        version: new_ver,
                        span: merged,
                    },
                );
            }
        }

        if let Some(map) = self.conflicts.get_mut(&connection_key) {
            map.remove(local_id);
        }
        self.audit_log.push(ConnectorAuditEntry {
            connection_id: connection_id.to_owned(),
            scope,
            provider,
            event_type: "conflict_resolved".into(),
            detail: json!({ "localId": local_id, "resolution": resolution }),
            created_at: now,
        });
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// HTTP Route Handlers backed by PostgreSQL `work.calendar_*` tables
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScopeRequest {
    organization_id: String,
    company_id: String,
    actor: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OAuthStartRequest {
    organization_id: String,
    company_id: String,
    actor: String,
    provider: CalendarProvider,
    redirect_uri: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OAuthCallbackRequest {
    organization_id: String,
    company_id: String,
    actor: String,
    provider: CalendarProvider,
    code: String,
    state: String,
    redirect_uri: String,
    #[serde(default)]
    account_label: Option<String>,
    #[serde(default)]
    calendar_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IcloudConnectRequest {
    organization_id: String,
    company_id: String,
    actor: String,
    apple_id: String,
    app_password: String,
    #[serde(default)]
    calendar_url: Option<String>,
    #[serde(default)]
    calendar_name: Option<String>,
    #[serde(default)]
    time_zone: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DisconnectRequest {
    organization_id: String,
    company_id: String,
    actor: String,
    provider: CalendarProvider,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResolveConflictRequest {
    organization_id: String,
    company_id: String,
    actor: String,
    provider: CalendarProvider,
    local_id: String,
    resolution: ConflictResolution,
}

fn no_store_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    headers
}

async fn authorize_connector_scope(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    cookies: &Cookies,
    organization_id: &str,
    company_id: &str,
    actor: &str,
) -> Result<ConnectorScope, ApiError> {
    work_store::require_bridge(headers)?;
    let scope = ConnectorScope {
        organization_id: organization_id.to_owned(),
        company_id: company_id.to_owned(),
        actor_id: actor.to_owned(),
    };
    let (org, company) = scope.validate()?;
    let context = work_store::authorize(state, headers, cookies, org, company).await?;
    if context.actor_identity() != actor {
        return Err(denied());
    }
    Ok(scope)
}

async fn connector_status(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<ScopeRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let db = work_store::connection().await?;
    let rows = db
        .query(
            "SELECT id, provider, connection_key, status, account_label, calendar_id, tenant_id, time_zone,
                    token_version,
                    to_char(connected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    to_char(token_rotated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    to_char(revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
             FROM work.calendar_connections
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3
             ORDER BY connected_at DESC
             LIMIT 25",
            &[&scope.organization_id, &scope.company_id, &scope.actor_id],
        )
        .await
        .map_err(db_error)?;
    let connections: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<_, String>(0),
                "provider": row.get::<_, String>(1),
                "connectionKey": row.get::<_, String>(2),
                "status": row.get::<_, String>(3),
                "accountLabel": row.get::<_, String>(4),
                "calendarId": row.get::<_, Option<String>>(5),
                "tenantId": row.get::<_, Option<String>>(6),
                "timeZone": row.get::<_, Option<String>>(7),
                "tokenVersion": row.get::<_, i64>(8),
                "connectedAt": row.get::<_, Option<String>>(9),
                "tokenRotatedAt": row.get::<_, Option<String>>(10),
                "revokedAt": row.get::<_, Option<String>>(11),
            })
        })
        .collect();
    let conflict_rows = db
        .query(
            "SELECT id, connection_key, local_id, remote_id, baseline_version,
                    to_char(local_start AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    to_char(local_stop AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    local_cancelled,
                    to_char(remote_start AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    to_char(remote_stop AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    remote_version, remote_cancelled
             FROM work.calendar_conflicts
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3 AND status='open'
             ORDER BY detected_at ASC",
            &[&scope.organization_id, &scope.company_id, &scope.actor_id],
        )
        .await
        .map_err(db_error)?;
    let conflicts: Vec<Value> = conflict_rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<_, String>(0),
                "connectionKey": row.get::<_, String>(1),
                "localId": row.get::<_, String>(2),
                "remoteId": row.get::<_, Option<String>>(3),
                "baselineVersion": row.get::<_, String>(4),
                "localStart": row.get::<_, Option<String>>(5),
                "localStop": row.get::<_, Option<String>>(6),
                "localCancelled": row.get::<_, bool>(7),
                "remoteStart": row.get::<_, Option<String>>(8),
                "remoteStop": row.get::<_, Option<String>>(9),
                "remoteVersion": row.get::<_, Option<String>>(10),
                "remoteCancelled": row.get::<_, bool>(11),
            })
        })
        .collect();
    Ok((
        no_store_headers(),
        Json(json!({
            "connections": connections,
            "conflicts": conflicts,
        })),
    ))
}

async fn oauth_start(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<OAuthStartRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let oauth_provider = OAuthProvider::try_from(req.provider)?;
    let config = OAuthClientConfig::from_env(oauth_provider)?;
    let key = resolve_credential_key(state.config.stdb_credential_encryption_key.as_ref())?;
    let now = Utc::now();
    let pkce = PkcePair::generate();
    let pending = PendingOAuthState::create(
        &key,
        scope.organization_id.clone(),
        scope.company_id.clone(),
        scope.actor_id.clone(),
        oauth_provider,
        req.redirect_uri.clone(),
        &pkce,
        now,
    )?;
    let auth_url =
        build_authorization_url(&config, &req.redirect_uri, &pending.state_nonce, &pkce)?;
    let db = work_store::connection().await?;
    let expires_iso = pending
        .expires_at
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    db.execute(
        "INSERT INTO work.calendar_oauth_states
            (state_nonce, organization_id, company_id, actor_id, provider, pkce_verifier_enc, redirect_uri, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)",
        &[
            &pending.state_nonce,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &oauth_provider.as_str(),
            &pending.pkce_verifier_enc,
            &pending.redirect_uri,
            &expires_iso,
        ],
    )
    .await
    .map_err(db_error)?;
    Ok((
        no_store_headers(),
        Json(json!({
            "provider": oauth_provider.as_str(),
            "authorizationUrl": auth_url,
            "state": pending.state_nonce,
            "expiresAt": expires_iso,
        })),
    ))
}

async fn oauth_callback(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<OAuthCallbackRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let oauth_provider = OAuthProvider::try_from(req.provider)?;
    let config = OAuthClientConfig::from_env(oauth_provider)?;
    let key = resolve_credential_key(state.config.stdb_credential_encryption_key.as_ref())?;

    let db = work_store::connection().await?;
    let state_row = db
        .query_opt(
            "UPDATE work.calendar_oauth_states
             SET consumed_at = now()
             WHERE state_nonce=$1 AND organization_id=$2 AND company_id=$3
               AND actor_id=$4 AND provider=$5 AND redirect_uri=$6
               AND consumed_at IS NULL AND expires_at > now()
             RETURNING pkce_verifier_enc",
            &[
                &req.state,
                &scope.organization_id,
                &scope.company_id,
                &scope.actor_id,
                &oauth_provider.as_str(),
                &req.redirect_uri,
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| ApiError::Forbidden("Invalid or expired OAuth state".into()))?;
    let verifier_enc: String = state_row.get(0);
    drop(db);

    let verifier = crate::auth_password::decrypt_token(&key, &verifier_enc)
        .map_err(|_| ApiError::Unauthorized)?;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(ApiError::internal)?;
    let token_resp =
        exchange_code_for_tokens(&http, &config, &req.code, &req.redirect_uri, &verifier).await?;
    let refresh_token = token_resp
        .refresh_token
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| {
            ApiError::BadRequest("Provider did not return an offline refresh token".into())
        })?;
    let now = Utc::now();
    let calendar_id = req
        .calendar_id
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| "primary".into());
    let bundle = OAuthTokenBundle {
        provider: oauth_provider,
        access_token: token_resp.access_token,
        refresh_token,
        expires_at: now + Duration::seconds(token_resp.expires_in.clamp(60, 86_400 * 7)),
        scope: token_resp
            .scope
            .unwrap_or_else(|| oauth_provider.default_scopes().into()),
        token_version: 1,
        calendar_id: calendar_id.clone(),
        tenant_id: (!config.tenant_id.is_empty()).then_some(config.tenant_id.clone()),
        account_label: req.account_label.unwrap_or_default(),
    };
    let credentials_enc = bundle.encrypt(&key)?;
    let connection_id = format!("cal_{}", opaque_correlation_id());
    let anchor = format!(
        "{}:{}",
        bundle.tenant_id.as_deref().unwrap_or(""),
        bundle.calendar_id
    );
    let connection_key = derive_connection_key(&scope, &connection_id, req.provider, &anchor);

    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    let superseded = tx
        .execute(
            "UPDATE work.calendar_connections
             SET status='revoked', credentials_enc=NULL, sync_token=NULL,
                 revoked_at=now(), revoked_reason='superseded_by_reconnect', updated_at=now()
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3
               AND provider=$4 AND status='active'",
            &[
                &scope.organization_id,
                &scope.company_id,
                &scope.actor_id,
                &req.provider.as_str(),
            ],
        )
        .await
        .map_err(db_error)?;
    tx.execute(
        "INSERT INTO work.calendar_connections
            (id, organization_id, company_id, actor_id, provider, connection_key, status,
             account_label, calendar_id, tenant_id, credentials_enc, token_version, token_rotated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10,1,now())",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &req.provider.as_str(),
            &connection_key,
            &bundle.account_label,
            &calendar_id,
            &bundle.tenant_id,
            &credentials_enc,
        ],
    )
    .await
    .map_err(db_error)?;
    let event_type = if superseded > 0 {
        "reconnected"
    } else {
        "connected"
    };
    tx.execute(
        "INSERT INTO work.calendar_connection_audit
            (connection_id, organization_id, company_id, actor_id, provider, event_type, detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &req.provider.as_str(),
            &event_type,
            &json!({"authMethod": "oauth2_pkce", "calendarId": calendar_id}),
        ],
    )
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok((
        no_store_headers(),
        Json(json!({
            "connected": true,
            "id": connection_id,
            "provider": req.provider.as_str(),
            "connectionKey": connection_key,
            "status": "active",
            "calendarId": calendar_id,
            "accountLabel": bundle.account_label,
        })),
    ))
}

async fn icloud_connect(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<IcloudConnectRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let key = resolve_credential_key(state.config.stdb_credential_encryption_key.as_ref())?;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(ApiError::internal)?;

    let (calendar_url, calendar_name) = match req.calendar_url.as_deref() {
        Some(url) if !url.trim().is_empty() => (
            validate_icloud_calendar_url(url)?,
            req.calendar_name
                .unwrap_or_else(|| "iCloud Calendar".into()),
        ),
        _ => {
            let discovered =
                discover_icloud_calendars(&http, &req.apple_id, &req.app_password).await?;
            let chosen = discovered
                .into_iter()
                .next()
                .ok_or_else(|| ApiError::NotFound("No iCloud VEVENT calendar found".into()))?;
            (chosen.calendar_url, chosen.display_name)
        }
    };
    let creds = IcloudCredentials::new(
        req.apple_id,
        req.app_password,
        calendar_url,
        calendar_name,
        req.time_zone.unwrap_or_else(|| "UTC".into()),
    )?;
    let credentials_enc = creds.encrypt(&key)?;
    let connection_id = format!("cal_{}", opaque_correlation_id());
    let anchor = format!("{}:{}", creds.apple_id, creds.calendar_url);
    let connection_key =
        derive_connection_key(&scope, &connection_id, CalendarProvider::Icloud, &anchor);

    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    let superseded = tx
        .execute(
            "UPDATE work.calendar_connections
             SET status='revoked', credentials_enc=NULL, sync_token=NULL,
                 revoked_at=now(), revoked_reason='superseded_by_reconnect', updated_at=now()
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3
               AND provider='icloud' AND status='active'",
            &[&scope.organization_id, &scope.company_id, &scope.actor_id],
        )
        .await
        .map_err(db_error)?;
    tx.execute(
        "INSERT INTO work.calendar_connections
            (id, organization_id, company_id, actor_id, provider, connection_key, status,
             account_label, calendar_id, time_zone, credentials_enc, token_version)
         VALUES ($1,$2,$3,$4,'icloud',$5,'active',$6,$7,$8,$9,1)",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &connection_key,
            &creds.apple_id,
            &creds.calendar_url,
            &creds.time_zone,
            &credentials_enc,
        ],
    )
    .await
    .map_err(db_error)?;
    let event_type = if superseded > 0 {
        "reconnected"
    } else {
        "connected"
    };
    tx.execute(
        "INSERT INTO work.calendar_connection_audit
            (connection_id, organization_id, company_id, actor_id, provider, event_type, detail)
         VALUES ($1,$2,$3,$4,'icloud',$5,$6)",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &event_type,
            &json!({"authMethod": "caldav_app_password", "calendarName": creds.calendar_name}),
        ],
    )
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok((
        no_store_headers(),
        Json(json!({
            "connected": true,
            "id": connection_id,
            "provider": "icloud",
            "connectionKey": connection_key,
            "status": "active",
            "accountLabel": creds.apple_id,
            "calendarUrl": creds.calendar_url,
            "calendarName": creds.calendar_name,
            "timeZone": creds.time_zone,
        })),
    ))
}

async fn disconnect(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<DisconnectRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let key = resolve_credential_key(state.config.stdb_credential_encryption_key.as_ref()).ok();
    let db = work_store::connection().await?;
    let existing = db
        .query_opt(
            "SELECT id, connection_key, credentials_enc
             FROM work.calendar_connections
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3
               AND provider=$4 AND status='active'",
            &[
                &scope.organization_id,
                &scope.company_id,
                &scope.actor_id,
                &req.provider.as_str(),
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| ApiError::NotFound("No active calendar connection found".into()))?;
    let connection_id: String = existing.get(0);
    let connection_key: String = existing.get(1);
    let credentials_enc: Option<String> = existing.get(2);
    drop(db);

    let mut remote_revoked = false;
    if let (Ok(oauth_provider), Some(enc), Some(k)) = (
        OAuthProvider::try_from(req.provider),
        credentials_enc.as_deref(),
        key.as_ref(),
    ) {
        if let (Ok(config), Ok(bundle)) = (
            OAuthClientConfig::from_env(oauth_provider),
            OAuthTokenBundle::decrypt(k, enc),
        ) {
            if let Ok(http) = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(std::time::Duration::from_secs(10))
                .build()
            {
                let report = revoke_oauth_provider_tokens(&http, &config, &bundle).await;
                remote_revoked = report.remote_revoked;
            }
        }
    }

    let reason = req.reason.unwrap_or_else(|| "user_disconnected".into());
    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    tx.execute(
        "UPDATE work.calendar_connections
         SET status='revoked', credentials_enc=NULL, sync_token=NULL,
             revoked_at=now(), revoked_reason=$5, updated_at=now()
         WHERE id=$1 AND organization_id=$2 AND company_id=$3 AND actor_id=$4",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &reason,
        ],
    )
    .await
    .map_err(db_error)?;
    // Immediately revoke background sync grants & leases for this connection_key.
    tx.execute(
        "UPDATE work.calendar_bindings
         SET enabled=FALSE, background_grant=NULL, job_token=NULL, job_until=NULL, revoked_at=now()
         WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3 AND connection_key=$4",
        &[
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &connection_key,
        ],
    )
    .await
    .map_err(db_error)?;
    tx.execute(
        "INSERT INTO work.calendar_connection_audit
            (connection_id, organization_id, company_id, actor_id, provider, event_type, detail)
         VALUES ($1,$2,$3,$4,$5,'revoked',$6)",
        &[
            &connection_id,
            &scope.organization_id,
            &scope.company_id,
            &scope.actor_id,
            &req.provider.as_str(),
            &json!({
                "reason": reason,
                "remoteRevoked": remote_revoked,
                "credentialsPurged": true,
            }),
        ],
    )
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    Ok((
        no_store_headers(),
        Json(json!({
            "disconnected": true,
            "id": connection_id,
            "provider": req.provider.as_str(),
            "status": "revoked",
            "remoteRevoked": remote_revoked,
            "credentialsPurged": true,
        })),
    ))
}

async fn resolve_conflict_route(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<ResolveConflictRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let scope = authorize_connector_scope(
        &state,
        &headers,
        &cookies,
        &req.organization_id,
        &req.company_id,
        &req.actor,
    )
    .await?;
    let _ = id(&req.local_id)?;
    let (strategy_name, merged_start, merged_stop) = match &req.resolution {
        ConflictResolution::KeepLocal => ("keep_local", None, None),
        ConflictResolution::KeepRemote => ("keep_remote", None, None),
        ConflictResolution::Merge { start, stop } => {
            let valid = TimeSpan::new(*start, *stop)?;
            (
                "merge",
                Some(valid.start.to_rfc3339_opts(SecondsFormat::Millis, true)),
                Some(valid.stop.to_rfc3339_opts(SecondsFormat::Millis, true)),
            )
        }
    };
    let db = work_store::connection().await?;
    let updated = db
        .query_opt(
            "UPDATE work.calendar_conflicts
             SET status='resolved', resolution=$5,
                 merged_start=$6::timestamptz, merged_stop=$7::timestamptz, resolved_at=now()
             WHERE organization_id=$1 AND company_id=$2 AND actor_id=$3
               AND local_id=$4 AND status='open'
             RETURNING id",
            &[
                &scope.organization_id,
                &scope.company_id,
                &scope.actor_id,
                &req.local_id,
                &strategy_name,
                &merged_start,
                &merged_stop,
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| ApiError::NotFound("Open calendar conflict not found".into()))?;
    let conflict_id: String = updated.get(0);
    Ok((
        no_store_headers(),
        Json(json!({
            "resolved": true,
            "conflictId": conflict_id,
            "localId": req.local_id,
            "provider": req.provider.as_str(),
            "strategy": strategy_name,
        })),
    ))
}

/// Ensures helper functions stay reachable when feature combinations vary.
#[allow(dead_code)]
pub async fn refresh_connection_tokens_http(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    bundle: &OAuthTokenBundle,
    now: DateTime<Utc>,
) -> Result<OAuthTokenBundle, ApiError> {
    refresh_oauth_tokens(http, config, bundle, now).await
}

/// Validates a non-empty, non-whitespace string identifier.
#[allow(dead_code)]
pub fn require_non_empty(raw: &str) -> Result<&str, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid());
    }
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Deterministic fake provider transport that records every provider read/write/revoke
    /// call and enforces ETag preconditions just like Google, Microsoft Graph, and iCloud CalDAV.
    struct FakeProviderTransport {
        provider: CalendarProvider,
        state: Mutex<FakeProviderState>,
    }

    struct FakeProviderState {
        events: BTreeMap<String, RemoteEventState>,
        seq: u64,
        read_calls: usize,
        write_calls: usize,
        revoke_calls: usize,
    }

    impl FakeProviderTransport {
        fn new(provider: CalendarProvider) -> Self {
            Self {
                provider,
                state: Mutex::new(FakeProviderState {
                    events: BTreeMap::new(),
                    seq: 0,
                    read_calls: 0,
                    write_calls: 0,
                    revoke_calls: 0,
                }),
            }
        }

        fn counts(&self) -> (usize, usize, usize) {
            let g = self.state.lock().unwrap();
            (g.read_calls, g.write_calls, g.revoke_calls)
        }

        fn remote_event(&self, remote_id: &str) -> Option<RemoteEventState> {
            self.state.lock().unwrap().events.get(remote_id).cloned()
        }

        fn simulate_remote_move(&self, remote_id: &str, new_span: TimeSpan) -> String {
            let mut g = self.state.lock().unwrap();
            g.seq += 1;
            let ver = format!("\"rev-{}\"", g.seq);
            g.events.insert(
                remote_id.to_owned(),
                RemoteEventState {
                    remote_id: remote_id.to_owned(),
                    span: Some(new_span),
                    version: Some(ver.clone()),
                    cancelled: false,
                },
            );
            ver
        }

        fn simulate_remote_cancel(&self, remote_id: &str) {
            let mut g = self.state.lock().unwrap();
            g.events.remove(remote_id);
        }
    }

    impl CalendarProviderTransport for FakeProviderTransport {
        fn provider(&self) -> CalendarProvider {
            self.provider
        }

        fn fetch_delta<'a>(
            &'a self,
            _sync_token: Option<&'a str>,
        ) -> Pin<Box<dyn Future<Output = Result<ProviderDelta, ApiError>> + Send + 'a>> {
            Box::pin(async move {
                let mut g = self.state.lock().unwrap();
                g.read_calls += 1;
                g.seq += 1;
                let token = format!("{}-delta-{}", self.provider.as_str(), g.seq);
                Ok(ProviderDelta {
                    events: g.events.clone(),
                    next_sync_token: token,
                })
            })
        }

        fn create_event<'a>(
            &'a self,
            local_id: &'a str,
            span: TimeSpan,
        ) -> Pin<Box<dyn Future<Output = Result<(String, String), ApiError>> + Send + 'a>> {
            Box::pin(async move {
                let mut g = self.state.lock().unwrap();
                g.write_calls += 1;
                g.seq += 1;
                let remote_id = format!("{}-evt-{local_id}", self.provider.as_str());
                let ver = format!("\"rev-{}\"", g.seq);
                g.events.insert(
                    remote_id.clone(),
                    RemoteEventState {
                        remote_id: remote_id.clone(),
                        span: Some(span),
                        version: Some(ver.clone()),
                        cancelled: false,
                    },
                );
                Ok((remote_id, ver))
            })
        }

        fn reschedule_event<'a>(
            &'a self,
            remote_id: &'a str,
            expected_version: Option<&'a str>,
            span: TimeSpan,
        ) -> Pin<Box<dyn Future<Output = Result<String, ApiError>> + Send + 'a>> {
            Box::pin(async move {
                let mut g = self.state.lock().unwrap();
                g.write_calls += 1;
                if let Some(expected) = expected_version {
                    let current = g.events.get(remote_id).and_then(|e| e.version.as_deref());
                    if current != Some(expected) {
                        return Err(ApiError::Conflict("ETag mismatch".into()));
                    }
                }
                g.seq += 1;
                let ver = format!("\"rev-{}\"", g.seq);
                g.events.insert(
                    remote_id.to_owned(),
                    RemoteEventState {
                        remote_id: remote_id.to_owned(),
                        span: Some(span),
                        version: Some(ver.clone()),
                        cancelled: false,
                    },
                );
                Ok(ver)
            })
        }

        fn cancel_event<'a>(
            &'a self,
            remote_id: &'a str,
            expected_version: &'a str,
        ) -> Pin<Box<dyn Future<Output = Result<(), ApiError>> + Send + 'a>> {
            Box::pin(async move {
                let mut g = self.state.lock().unwrap();
                g.write_calls += 1;
                let current = g.events.get(remote_id).and_then(|e| e.version.as_deref());
                if current != Some(expected_version) {
                    return Err(ApiError::Conflict("ETag mismatch".into()));
                }
                g.events.remove(remote_id);
                Ok(())
            })
        }

        fn revoke_credentials<'a>(
            &'a self,
        ) -> Pin<Box<dyn Future<Output = Result<bool, ApiError>> + Send + 'a>> {
            Box::pin(async move {
                let mut g = self.state.lock().unwrap();
                g.revoke_calls += 1;
                Ok(true)
            })
        }
    }

    fn ts(s: &str) -> DateTime<Utc> {
        s.parse::<DateTime<Utc>>().unwrap()
    }

    fn span(a: &str, b: &str) -> TimeSpan {
        TimeSpan::new(ts(a), ts(b)).unwrap()
    }

    fn test_scope() -> ConnectorScope {
        ConnectorScope {
            organization_id: "7".into(),
            company_id: "2".into(),
            actor_id: "ab".repeat(32),
        }
    }

    fn connect_provider(
        engine: &mut CalendarConnectorEngine,
        scope: &ConnectorScope,
        provider: CalendarProvider,
        now: DateTime<Utc>,
    ) -> ConnectionSummary {
        match provider {
            CalendarProvider::Google | CalendarProvider::Microsoft => {
                let oauth_provider = OAuthProvider::try_from(provider).unwrap();
                let cfg = match oauth_provider {
                    OAuthProvider::Google => {
                        OAuthClientConfig::google("google-cid", Some("google-csec".into())).unwrap()
                    }
                    OAuthProvider::Microsoft => OAuthClientConfig::microsoft(
                        "ms-cid",
                        Some("ms-csec".into()),
                        Some("common".into()),
                    )
                    .unwrap(),
                };
                let redirect = "https://erp.example.test/api/calendar/connectors/oauth/callback";
                let (auth_url, state, _exp) = engine
                    .start_oauth_connect(scope, &cfg, redirect, now)
                    .unwrap();
                assert!(auth_url.contains("code_challenge_method=S256"));
                let verifier = engine
                    .consume_oauth_state(scope, oauth_provider, &state, redirect, now)
                    .unwrap();
                assert!(verifier.len() >= 43);
                // Replaying the same state nonce must fail.
                assert!(engine
                    .consume_oauth_state(scope, oauth_provider, &state, redirect, now)
                    .is_err());

                let bundle = OAuthTokenBundle {
                    provider: oauth_provider,
                    access_token: format!("acc-{}", provider.as_str()),
                    refresh_token: format!("ref-{}", provider.as_str()),
                    expires_at: now + Duration::hours(1),
                    scope: oauth_provider.default_scopes().into(),
                    token_version: 1,
                    calendar_id: "primary".into(),
                    tenant_id: (oauth_provider == OAuthProvider::Microsoft)
                        .then_some("common".into()),
                    account_label: format!("user@{}.example.test", provider.as_str()),
                };
                engine
                    .finalize_oauth_connection(scope, bundle, now)
                    .unwrap()
            }
            CalendarProvider::Icloud => {
                let creds = IcloudCredentials::new(
                    "ops@icloud.com",
                    "abcd-efgh-ijkl-mnop",
                    "https://p11-caldav.icloud.com/987654/calendars/home/",
                    "Work",
                    "Africa/Kigali",
                )
                .unwrap();
                engine.connect_icloud(scope, creds, now).unwrap()
            }
        }
    }

    #[tokio::test]
    async fn acceptance_1_all_three_providers_connect_background_create_reschedule_cancel() {
        let now = ts("2030-06-01T08:00:00Z");
        let slot1 = span("2030-06-02T09:00:00Z", "2030-06-02T10:00:00Z");
        let slot2 = span("2030-06-02T11:00:00Z", "2030-06-02T12:00:00Z");
        let slot3 = span("2030-06-02T14:00:00Z", "2030-06-02T15:00:00Z");

        for provider in [
            CalendarProvider::Google,
            CalendarProvider::Microsoft,
            CalendarProvider::Icloud,
        ] {
            let mut engine = CalendarConnectorEngine::new([42u8; 32]).unwrap();
            let scope = test_scope();
            let transport = FakeProviderTransport::new(provider);

            // 1. Self-service connect
            let conn = connect_provider(&mut engine, &scope, provider, now);
            assert_eq!(conn.status, ConnectionStatus::Active);
            assert_eq!(engine.active_connections_count(&scope, provider), 1);

            // 2. Background CREATE with browser closed
            let mut locals = BTreeMap::new();
            locals.insert(
                "101".into(),
                LocalEventState {
                    local_id: "101".into(),
                    span: Some(slot1),
                    cancelled: false,
                },
            );
            let r1 = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(r1.created, 1);
            let remote_id = format!("{}-evt-101", provider.as_str());
            assert_eq!(
                transport.remote_event(&remote_id).unwrap().span,
                Some(slot1)
            );
            assert!(engine
                .connection_by_id(&conn.id)
                .unwrap()
                .sync_token
                .is_some());

            // 3a. Background RESCHEDULE (outbound local -> remote)
            locals.get_mut("101").unwrap().span = Some(slot2);
            let r2 = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(r2.pushed, 1);
            assert_eq!(
                transport.remote_event(&remote_id).unwrap().span,
                Some(slot2)
            );

            // 3b. Background RESCHEDULE (inbound remote -> local)
            transport.simulate_remote_move(&remote_id, slot3);
            let r3 = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(r3.applied_remote, 1);
            assert_eq!(locals["101"].span, Some(slot3));

            // 4. Background CANCEL (outbound local -> remote)
            locals.get_mut("101").unwrap().cancelled = true;
            let r4 = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(r4.cancelled_remote, 1);
            assert!(transport.remote_event(&remote_id).is_none());

            // 4b. Background CANCEL (inbound remote delete -> local cancel)
            locals.insert(
                "102".into(),
                LocalEventState {
                    local_id: "102".into(),
                    span: Some(slot1),
                    cancelled: false,
                },
            );
            engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            let remote_102 = format!("{}-evt-102", provider.as_str());
            transport.simulate_remote_cancel(&remote_102);
            let r5 = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(r5.cancelled_local, 1);
            assert!(locals["102"].cancelled);
        }
    }

    #[tokio::test]
    async fn acceptance_2_simultaneous_edits_queue_conflict_review_and_resolve_all_three_strategies(
    ) {
        let now = ts("2030-06-01T08:00:00Z");
        let base_slot = span("2030-06-02T09:00:00Z", "2030-06-02T10:00:00Z");
        let local_slot = span("2030-06-02T11:00:00Z", "2030-06-02T12:00:00Z");
        let remote_slot = span("2030-06-02T11:30:00Z", "2030-06-02T12:30:00Z");
        let merged_slot = span("2030-06-02T11:00:00Z", "2030-06-02T12:30:00Z");

        for (strategy, expected_final) in [
            (ConflictResolution::KeepLocal, local_slot),
            (ConflictResolution::KeepRemote, remote_slot),
            (
                ConflictResolution::Merge {
                    start: merged_slot.start,
                    stop: merged_slot.stop,
                },
                merged_slot,
            ),
        ] {
            let mut engine = CalendarConnectorEngine::new([43u8; 32]).unwrap();
            let scope = test_scope();
            let transport = FakeProviderTransport::new(CalendarProvider::Google);
            let conn = connect_provider(&mut engine, &scope, CalendarProvider::Google, now);

            let mut locals = BTreeMap::new();
            locals.insert(
                "200".into(),
                LocalEventState {
                    local_id: "200".into(),
                    span: Some(base_slot),
                    cancelled: false,
                },
            );
            engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();

            // Simultaneous edit on BOTH local ERP and remote provider!
            locals.get_mut("200").unwrap().span = Some(local_slot);
            let remote_id = "google-evt-200";
            transport.simulate_remote_move(remote_id, remote_slot);

            let report = engine
                .run_background_sync(&conn.id, &transport, &mut locals, now)
                .await
                .unwrap();
            assert_eq!(report.conflicts_queued, 1);
            assert_eq!(report.pushed, 0);
            assert_eq!(report.applied_remote, 0);
            // Neither side was silently overwritten!
            assert_eq!(locals["200"].span, Some(local_slot));
            assert_eq!(
                transport.remote_event(remote_id).unwrap().span,
                Some(remote_slot)
            );
            assert_eq!(engine.open_conflicts(&conn.connection_key).len(), 1);

            // Resolve deterministically.
            engine
                .apply_conflict_resolution(&conn.id, "200", &strategy, &transport, &mut locals, now)
                .await
                .unwrap();

            assert!(engine.open_conflicts(&conn.connection_key).is_empty());
            assert_eq!(locals["200"].span, Some(expected_final));
            assert_eq!(
                transport.remote_event(remote_id).unwrap().span,
                Some(expected_final)
            );
            assert_eq!(
                engine.baseline(&conn.connection_key, "200").unwrap().span,
                expected_final
            );
        }
    }

    #[tokio::test]
    async fn acceptance_3_disconnect_revokes_and_blocks_sync_and_reconnect_restores_without_duplicates(
    ) {
        let now = ts("2030-06-01T08:00:00Z");
        let slot1 = span("2030-06-03T09:00:00Z", "2030-06-03T10:00:00Z");

        for provider in [
            CalendarProvider::Google,
            CalendarProvider::Microsoft,
            CalendarProvider::Icloud,
        ] {
            let mut engine = CalendarConnectorEngine::new([44u8; 32]).unwrap();
            let scope = test_scope();
            let transport = FakeProviderTransport::new(provider);

            let first = connect_provider(&mut engine, &scope, provider, now);
            assert_eq!(engine.active_connections_count(&scope, provider), 1);

            // Token rotation on OAuth providers preserves stable connection_key.
            if provider.supports_oauth() {
                let rotated = engine
                    .rotate_oauth_connection_tokens(
                        &first.id,
                        "new-access".into(),
                        Some("new-refresh".into()),
                        3600,
                        now + Duration::minutes(5),
                    )
                    .unwrap();
                assert_eq!(rotated.connection_key, first.connection_key);
                assert_eq!(rotated.token_version, 2);
            }

            // Disconnect / revoke immediately purges credentials & marks revoked.
            let rev = engine
                .disconnect_connection(
                    &scope,
                    provider,
                    &transport,
                    "user_disconnected",
                    now + Duration::minutes(10),
                )
                .await
                .unwrap();
            assert!(rev.credentials_purged);
            assert!(rev.remote_revoked);
            assert_eq!(engine.active_connections_count(&scope, provider), 0);
            let revoked_record = engine.connection_by_id(&first.id).unwrap();
            assert_eq!(revoked_record.status, ConnectionStatus::Revoked);
            assert!(revoked_record.credentials_enc.is_none());

            // Snapshot provider call counts BEFORE attempting sync on revoked connection.
            let (reads_before, writes_before, _) = transport.counts();
            let mut locals = BTreeMap::new();
            locals.insert(
                "300".into(),
                LocalEventState {
                    local_id: "300".into(),
                    span: Some(slot1),
                    cancelled: false,
                },
            );
            let blocked = engine
                .run_background_sync(
                    &first.id,
                    &transport,
                    &mut locals,
                    now + Duration::minutes(15),
                )
                .await;
            assert!(blocked.is_err());
            // ZERO provider reads or writes occurred while revoked!
            let (reads_after, writes_after, _) = transport.counts();
            assert_eq!(reads_after, reads_before);
            assert_eq!(writes_after, writes_before);

            // Reconnect generates a FRESH connection id & key, zero duplicate active connections,
            // and preserves audit history.
            let second =
                connect_provider(&mut engine, &scope, provider, now + Duration::minutes(20));
            assert_ne!(second.id, first.id);
            assert_ne!(second.connection_key, first.connection_key);
            assert_eq!(engine.active_connections_count(&scope, provider), 1);

            let history: Vec<&str> = engine
                .audit_history(&scope)
                .into_iter()
                .map(|e| e.event_type.as_str())
                .collect();
            assert!(history.contains(&"connected"));
            assert!(history.contains(&"revoked"));
            assert!(history.contains(&"sync_blocked_revoked"));
            assert!(history.contains(&"reconnected"));

            // Old revoked connection ID is STILL blocked even after reconnecting!
            assert!(engine
                .run_background_sync(
                    &first.id,
                    &transport,
                    &mut locals,
                    now + Duration::minutes(21),
                )
                .await
                .is_err());

            // Fresh reconnected connection syncs cleanly.
            let resumed = engine
                .run_background_sync(
                    &second.id,
                    &transport,
                    &mut locals,
                    now + Duration::minutes(22),
                )
                .await
                .unwrap();
            assert_eq!(resumed.created, 1);
        }
    }
}
