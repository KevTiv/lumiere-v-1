//! WorkOS AuthKit device authorization for a first-party public client.

use std::time::Duration;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Response, StatusCode, Url, redirect};
use serde::Deserialize;
use tokio::time::{Instant, sleep_until, timeout_at};
use zeroize::Zeroizing;

const WORKOS_ORIGIN: &str = "https://api.workos.com";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Clone)]
pub struct WorkOs {
    client: Client,
    origin: Url,
    client_id: String,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum AuthError {
    #[error("Configure a public WorkOS client ID for this Lumiere environment.")]
    InvalidClientId,
    #[error("Could not reach WorkOS. Check your connection and try again.")]
    Network,
    #[error("WorkOS returned an invalid sign-in response.")]
    InvalidResponse,
    #[error("The sign-in code expired. Start sign-in again.")]
    Expired,
    #[error("Sign-in was declined in the browser.")]
    Denied,
    #[error("The session expired or was revoked. Sign in again.")]
    InvalidGrant,
    #[error("WorkOS rejected the request ({0}). Check the client configuration.")]
    Rejected(StatusCode),
}

#[derive(Deserialize)]
pub struct Tokens {
    user: User,
    access_token: Zeroizing<String>,
    refresh_token: Zeroizing<String>,
}

#[derive(Deserialize)]
struct User {
    id: String,
}

impl Tokens {
    pub fn access_token(&self) -> &str {
        &self.access_token
    }

    pub fn refresh_token(&self) -> &str {
        &self.refresh_token
    }

    pub fn user_id(&self) -> &str {
        &self.user.id
    }

    /// Builds the WorkOS front-channel logout URL for tokens received directly from WorkOS.
    /// The decoded ID is used only at the fixed WorkOS logout endpoint.
    pub fn logout_url(&self) -> Option<Url> {
        #[derive(Deserialize)]
        struct Claims {
            sid: String,
        }

        let payload = self.access_token.split('.').nth(1)?;
        let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
        let claims: Claims = serde_json::from_slice(&bytes).ok()?;
        if !valid_id(&claims.sid, "session_") {
            return None;
        }
        let mut url = Url::parse(WORKOS_ORIGIN)
            .ok()?
            .join("/user_management/sessions/logout")
            .ok()?;
        url.query_pairs_mut().append_pair("session_id", &claims.sid);
        Some(url)
    }
}

pub struct DeviceAuthorization {
    device_code: Zeroizing<String>,
    user_code: String,
    verification_url: Url,
    deadline: Instant,
    interval: Duration,
    client_id: String,
}

impl DeviceAuthorization {
    pub fn user_code(&self) -> &str {
        &self.user_code
    }

    pub fn verification_url(&self) -> &str {
        self.verification_url.as_str()
    }
}

#[derive(Deserialize)]
struct DeviceResponse {
    device_code: Zeroizing<String>,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_in: u64,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct ErrorResponse {
    error: String,
}

impl WorkOs {
    /// Creates a client for the WorkOS public application registered for this deployment.
    pub fn new(client_id: &str) -> Result<Self, AuthError> {
        if !valid_id(client_id, "client_") {
            return Err(AuthError::InvalidClientId);
        }

        let client = Client::builder()
            .redirect(redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|_| AuthError::Network)?;
        let origin = Url::parse(WORKOS_ORIGIN).map_err(|_| AuthError::InvalidResponse)?;
        Ok(Self {
            client,
            origin,
            client_id: client_id.to_owned(),
        })
    }

    pub async fn start(&self) -> Result<DeviceAuthorization, AuthError> {
        let started = Instant::now();
        let response = self
            .post(
                "/user_management/authorize/device",
                &[("client_id", self.client_id.as_str())],
            )
            .await?;
        if !response.status().is_success() {
            return Err(rejection(response).await);
        }
        let response: DeviceResponse = response
            .json()
            .await
            .map_err(|_| AuthError::InvalidResponse)?;
        let verification_url = verification_url(
            &response.verification_uri,
            response.verification_uri_complete.as_deref(),
        )?;
        let deadline = started
            .checked_add(Duration::from_secs(response.expires_in))
            .filter(|deadline| *deadline > Instant::now())
            .ok_or(AuthError::Expired)?;
        if response.device_code.is_empty() || response.user_code.is_empty() {
            return Err(AuthError::InvalidResponse);
        }

        Ok(DeviceAuthorization {
            device_code: response.device_code,
            user_code: response.user_code,
            verification_url,
            deadline,
            interval: response
                .interval
                .filter(|interval| *interval > 0)
                .map_or(DEFAULT_INTERVAL, Duration::from_secs),
            client_id: self.client_id.clone(),
        })
    }

    /// Waits for consent or a terminal response. Dropping this future cancels polling.
    pub async fn complete(&self, authorization: DeviceAuthorization) -> Result<Tokens, AuthError> {
        if self.client_id != authorization.client_id {
            return Err(AuthError::InvalidClientId);
        }

        let fields = [
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("client_id", self.client_id.as_str()),
            ("device_code", authorization.device_code.as_str()),
        ];
        timeout_at(authorization.deadline, async {
            let mut interval = authorization.interval;
            let mut delay = interval;
            loop {
                let next_poll = Instant::now()
                    .checked_add(delay)
                    .ok_or(AuthError::Expired)?;
                if next_poll >= authorization.deadline {
                    return Err(AuthError::Expired);
                }
                sleep_until(next_poll).await;

                let response = match self.post("/user_management/authenticate", &fields).await {
                    Ok(response) if response.status().is_server_error() => {
                        delay = delay.saturating_mul(2);
                        continue;
                    }
                    Err(AuthError::Network) => {
                        delay = delay.saturating_mul(2);
                        continue;
                    }
                    other => other?,
                };
                if response.status().is_success() {
                    return tokens(response).await;
                }

                let status = response.status();
                match response
                    .json::<ErrorResponse>()
                    .await
                    .ok()
                    .as_ref()
                    .map(|body| body.error.as_str())
                {
                    Some("authorization_pending") => delay = interval,
                    Some("slow_down") => {
                        interval = interval.saturating_add(DEFAULT_INTERVAL);
                        delay = interval;
                    }
                    Some("access_denied") => return Err(AuthError::Denied),
                    Some("expired_token") => return Err(AuthError::Expired),
                    _ => return Err(AuthError::Rejected(status)),
                }
            }
        })
        .await
        .map_err(|_| AuthError::Expired)?
    }

    /// Exchanges the current refresh token. Persist the returned replacement upon success.
    pub async fn refresh(&self, refresh_token: &str) -> Result<Tokens, AuthError> {
        let response = self
            .post(
                "/user_management/authenticate",
                &[
                    ("grant_type", "refresh_token"),
                    ("client_id", self.client_id.as_str()),
                    ("refresh_token", refresh_token),
                ],
            )
            .await?;
        if response.status().is_success() {
            return tokens(response).await;
        }
        Err(rejection(response).await)
    }

    async fn post(&self, path: &str, fields: &[(&str, &str)]) -> Result<Response, AuthError> {
        let url = self
            .origin
            .join(path)
            .map_err(|_| AuthError::InvalidResponse)?;
        self.client
            .post(url)
            .form(fields)
            .send()
            .await
            .map_err(|_| AuthError::Network)
    }
}

async fn tokens(response: Response) -> Result<Tokens, AuthError> {
    let tokens: Tokens = response
        .json()
        .await
        .map_err(|_| AuthError::InvalidResponse)?;
    if tokens.user.id.is_empty()
        || tokens.access_token.is_empty()
        || tokens.refresh_token.is_empty()
    {
        return Err(AuthError::InvalidResponse);
    }
    Ok(tokens)
}

async fn rejection(response: Response) -> AuthError {
    let status = response.status();
    match response.json::<ErrorResponse>().await {
        Ok(body) if body.error == "invalid_grant" => AuthError::InvalidGrant,
        _ => AuthError::Rejected(status),
    }
}

fn valid_id(id: &str, prefix: &str) -> bool {
    id.starts_with(prefix)
        && id.len() > prefix.len()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn verification_url(uri: &str, complete: Option<&str>) -> Result<Url, AuthError> {
    fn https(uri: &str) -> Result<Url, AuthError> {
        let url = Url::parse(uri).map_err(|_| AuthError::InvalidResponse)?;
        if url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(AuthError::InvalidResponse);
        }
        Ok(url)
    }

    let base = https(uri)?;
    if let Some(complete) = complete {
        let complete = https(complete)?;
        if complete.origin() == base.origin() {
            return Ok(complete);
        }
    }
    Ok(base)
}

#[cfg(test)]
mod tests;
