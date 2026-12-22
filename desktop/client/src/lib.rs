//! Native HTTP session and scoped reads through the Lumiere API gateway.

mod realtime;
mod references;
mod wire;

pub mod accounting_documents;
pub mod approvals;
pub mod catalog;
pub mod documents;
pub mod expense_reports;
pub mod expenses;
pub mod imports;
pub mod ledger;
pub mod payments;
pub mod purchase_orders;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::{Client, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::Value;
use thiserror::Error;
use tokio::sync::watch;
use url::{Host, Url};
use zeroize::Zeroizing;

pub use realtime::{LedgerFeed, LedgerUpdate, RealtimeStatus};
pub use wire::{Company, FieldRule, Permission, Profile};
use wire::{CompanyRow, Data, SessionAccess, allowed_companies, read_scope_matches};

const MAX_JSON_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ClientError {
    #[error("use a Lumiere HTTPS origin or an HTTP loopback address for a local fixture")]
    InvalidOrigin,
    #[error("a valid bearer credential is required")]
    InvalidCredential,
    #[error("the session has expired or sign-in is required")]
    Unauthenticated,
    #[error("the server denied access")]
    Denied,
    #[error("the session has no organization membership")]
    NoOrganization,
    #[error("select a company to continue")]
    NoCompany,
    #[error("the requested company is outside the current company list")]
    InvalidCompany,
    #[error("choose a row limit between 1 and 500")]
    InvalidLimit,
    #[error("choose a valid record")]
    InvalidRecordId,
    #[error("the session or active company changed during the request")]
    Stale,
    #[error("the Lumiere server is unreachable")]
    Transport,
    #[error("the Lumiere server returned HTTP {0}")]
    Http(u16),
    #[error("the Lumiere server returned invalid session or record data")]
    InvalidResponse,
}

/// Compare the scope immediately before applying an asynchronous result to a view.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Scope {
    client: u64,
    revision: u64,
}

#[derive(Clone, Debug)]
pub struct Scoped<T> {
    pub data: T,
    pub scope: Scope,
}

#[derive(Clone, Debug)]
pub struct SessionSnapshot {
    pub identity_hex: String,
    pub organization_id: u64,
    pub role_name: String,
    pub role_ids: Vec<u64>,
    pub role_permissions: Vec<String>,
    pub org_permissions: Vec<Permission>,
    pub field_permissions: Vec<FieldRule>,
    pub is_superuser: bool,
    pub companies: Vec<Company>,
    pub active_company_id: Option<u64>,
    pub scope: Scope,
}

#[derive(Clone)]
pub struct DesktopClient {
    http: Client,
    origin: Url,
    state: Arc<Mutex<SessionState>>,
}

struct SessionState {
    scope: Scope,
    scope_changes: watch::Sender<Scope>,
    session: Option<Session>,
}

struct Session {
    bearer: Arc<Zeroizing<String>>,
    snapshot: SessionSnapshot,
}

impl SessionState {
    fn advance(&mut self) -> Scope {
        self.scope.revision += 1;
        self.scope_changes.send_replace(self.scope);
        self.scope
    }

    fn invalidate(&mut self) -> Scope {
        self.session = None;
        self.advance()
    }
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        _ => false,
    }
}

impl DesktopClient {
    /// Validate a Lumiere deployment origin without opening a connection.
    pub fn parse_origin(origin: &str) -> Result<Url, ClientError> {
        let origin = Url::parse(origin).map_err(|_| ClientError::InvalidOrigin)?;
        if origin.host().is_none()
            || !(origin.scheme() == "https" || (origin.scheme() == "http" && is_loopback(&origin)))
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err(ClientError::InvalidOrigin);
        }
        Ok(origin)
    }

    /// Connects to the public gateway, which forwards API requests to the Rust server.
    pub fn new(origin: &str) -> Result<Self, ClientError> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT_CLIENT: AtomicU64 = AtomicU64::new(1);

        let origin = Self::parse_origin(origin)?;
        let mut builder = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(20));
        if is_loopback(&origin) {
            builder = builder.no_proxy();
        }
        let http = builder.build().map_err(|_| ClientError::Transport)?;
        let scope = Scope {
            client: NEXT_CLIENT.fetch_add(1, Ordering::Relaxed),
            revision: 0,
        };
        Ok(Self {
            http,
            origin,
            state: Arc::new(Mutex::new(SessionState {
                scope,
                scope_changes: watch::Sender::new(scope),
                session: None,
            })),
        })
    }

    /// Verifies a provider-issued access token and loads the user's available company choices.
    pub async fn connect(&self, bearer: String) -> Result<SessionSnapshot, ClientError> {
        self.connect_if_current(None, bearer).await
    }

    /// Applies a provider token rotation only to the session that requested it.
    pub async fn replace_bearer(
        &self,
        scope: Scope,
        bearer: String,
    ) -> Result<SessionSnapshot, ClientError> {
        self.connect_if_current(Some(scope), bearer).await
    }

    async fn connect_if_current(
        &self,
        expected_scope: Option<Scope>,
        bearer: String,
    ) -> Result<SessionSnapshot, ClientError> {
        let bearer = Arc::new(Zeroizing::new(bearer));
        if bearer.is_empty()
            || bearer.len() > 16_384
            || !bearer.bytes().all(|b| b.is_ascii_graphic() && b != b',')
        {
            return Err(ClientError::InvalidCredential);
        }
        let (scope, previous) = {
            let mut state = self.state();
            if expected_scope.is_some_and(|scope| scope != state.scope || state.session.is_none()) {
                return Err(ClientError::Stale);
            }
            let previous = state.session.take().map(|session| session.snapshot);
            (state.invalidate(), previous)
        };
        self.bootstrap(bearer, scope, previous).await
    }

    /// Refreshes server-side role, field and company authority using the current access token.
    pub async fn refresh(&self) -> Result<SessionSnapshot, ClientError> {
        let (session, scope) = {
            let mut state = self.state();
            let session = state.session.take().ok_or(ClientError::Unauthenticated)?;
            (session, state.invalidate())
        };
        self.bootstrap(session.bearer, scope, Some(session.snapshot))
            .await
    }

    pub fn snapshot(&self) -> Option<SessionSnapshot> {
        self.state()
            .session
            .as_ref()
            .map(|session| session.snapshot.clone())
    }

    pub fn is_current(&self, scope: Scope) -> bool {
        self.state().scope == scope
    }

    /// Discards locally held credentials and invalidates outstanding results.
    pub fn sign_out(&self) {
        self.state().invalidate();
    }

    pub fn select_company(&self, id: u64) -> Result<SessionSnapshot, ClientError> {
        let mut state = self.state();
        let session = state.session.as_ref().ok_or(ClientError::Unauthenticated)?;
        if !session
            .snapshot
            .companies
            .iter()
            .any(|company| company.id == id)
        {
            return Err(ClientError::InvalidCompany);
        }
        if session.snapshot.active_company_id == Some(id) {
            return Ok(session.snapshot.clone());
        }
        let scope = state.advance();
        let session = state
            .session
            .as_mut()
            .expect("authenticated session checked above");
        session.snapshot.active_company_id = Some(id);
        session.snapshot.scope = scope;
        Ok(session.snapshot.clone())
    }

    pub async fn load_profile(&self) -> Result<Scoped<Profile>, ClientError> {
        let (bearer, snapshot) = self.request_session()?;
        let result = self
            .get::<Data<Profile>>(&bearer, "/api/auth/profile", &[])
            .await;
        self.finish_read(snapshot.scope, result.map(|response| response.data))
    }

    /// Reads a bounded sample of General Ledger lines. The API owns field masking and company scope.
    pub async fn read_ledger_lines(&self, limit: u32) -> Result<Scoped<Vec<Value>>, ClientError> {
        if !(1..=500).contains(&limit) {
            return Err(ClientError::InvalidLimit);
        }
        let (bearer, snapshot) = self.request_session()?;
        let organization_id = snapshot.organization_id;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .get::<Data<Vec<Value>>>(
                &bearer,
                "/api/query/account-move-lines",
                &[
                    ("organizationId", organization_id.to_string()),
                    ("companyId", company_id.to_string()),
                    ("limit", limit.to_string()),
                ],
            )
            .await
            .and_then(|response| {
                if response.data.len() > limit as usize
                    || !response
                        .data
                        .iter()
                        .all(|row| read_scope_matches(row, organization_id, company_id))
                {
                    return Err(ClientError::InvalidResponse);
                }
                Ok(response.data)
            });
        self.finish_read(snapshot.scope, result)
    }

    async fn bootstrap(
        &self,
        bearer: Arc<Zeroizing<String>>,
        scope: Scope,
        previous: Option<SessionSnapshot>,
    ) -> Result<SessionSnapshot, ClientError> {
        let result = self.load_session(&bearer, scope, previous).await;
        let mut state = self.state();
        if state.scope != scope {
            return Err(ClientError::Stale);
        }
        let snapshot = result?;
        state.session = Some(Session {
            bearer,
            snapshot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    async fn load_session(
        &self,
        bearer: &str,
        scope: Scope,
        previous: Option<SessionSnapshot>,
    ) -> Result<SessionSnapshot, ClientError> {
        let authority: SessionAccess = self.get(bearer, "/api/session/field-access", &[]).await?;
        let (identity_hex, organization_id, access) = authority.verified()?;
        let organization = [("organizationId", organization_id.to_string())];
        let (companies, memberships) = tokio::try_join!(
            self.get::<Data<Vec<CompanyRow>>>(bearer, "/api/query/companies", &organization),
            self.get::<Data<Vec<Value>>>(bearer, "/api/query/user-organization", &organization),
        )?;
        let organization_wide =
            access.is_superuser || access.role_permissions.iter().any(|item| item == "*:*");
        let companies = allowed_companies(
            companies.data,
            &memberships.data,
            organization_id,
            organization_wide,
        )?;
        let active_company_id = previous
            .filter(|previous| {
                previous.organization_id == organization_id && previous.identity_hex == identity_hex
            })
            .and_then(|previous| previous.active_company_id)
            .filter(|previous| companies.iter().any(|company| company.id == *previous))
            .or_else(|| companies.first().map(|company| company.id));
        Ok(SessionSnapshot {
            identity_hex,
            organization_id,
            role_name: access.role_name,
            role_ids: access.role_ids,
            role_permissions: access.role_permissions,
            org_permissions: access.org_permissions,
            field_permissions: access.field_permissions,
            is_superuser: access.is_superuser,
            companies,
            active_company_id,
            scope,
        })
    }

    fn request_session(&self) -> Result<(Arc<Zeroizing<String>>, SessionSnapshot), ClientError> {
        let state = self.state();
        let session = state.session.as_ref().ok_or(ClientError::Unauthenticated)?;
        Ok((Arc::clone(&session.bearer), session.snapshot.clone()))
    }

    fn finish_read<T>(
        &self,
        scope: Scope,
        result: Result<T, ClientError>,
    ) -> Result<Scoped<T>, ClientError> {
        let mut state = self.state();
        if state.scope != scope {
            return Err(ClientError::Stale);
        }
        if matches!(&result, Err(ClientError::Unauthenticated)) {
            state.invalidate();
        }
        result.map(|data| Scoped { data, scope })
    }

    fn state(&self) -> MutexGuard<'_, SessionState> {
        self.state
            .lock()
            .expect("desktop session state lock poisoned")
    }

    async fn post_operation(
        &self,
        bearer: &str,
        path: &str,
        body: &Value,
    ) -> Result<(), ClientError> {
        let mut url = self.origin.clone();
        url.set_path(path);
        let mut authorization = HeaderValue::from_maybe_shared(format!("Bearer {bearer}"))
            .map_err(|_| ClientError::InvalidCredential)?;
        authorization.set_sensitive(true);
        let response = self
            .http
            .post(url)
            .header(AUTHORIZATION, authorization)
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| ClientError::Transport)?;
        match response.status().as_u16() {
            200..=299 => Ok(()),
            401 => Err(ClientError::Unauthenticated),
            403 => Err(ClientError::Denied),
            status => Err(ClientError::Http(status)),
        }
    }

    async fn get<T: DeserializeOwned>(
        &self,
        bearer: &str,
        path: &str,
        parameters: &[(&str, String)],
    ) -> Result<T, ClientError> {
        let mut url = self.origin.clone();
        url.set_path(path);
        if !parameters.is_empty() {
            url.query_pairs_mut().extend_pairs(parameters);
        }

        let mut authorization = HeaderValue::from_maybe_shared(format!("Bearer {bearer}"))
            .map_err(|_| ClientError::InvalidCredential)?;
        authorization.set_sensitive(true);
        let mut response = self
            .http
            .get(url)
            .header(AUTHORIZATION, authorization)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(|_| ClientError::Transport)?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED => return Err(ClientError::Unauthenticated),
            StatusCode::FORBIDDEN => return Err(ClientError::Denied),
            other => return Err(ClientError::Http(other.as_u16())),
        }

        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ClientError::Transport)? {
            if chunk.len() > MAX_JSON_BYTES - body.len() {
                return Err(ClientError::InvalidResponse);
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| ClientError::InvalidResponse)
    }
}
