use lumiere_desktop_auth::{AuthError, WorkOs};
use lumiere_desktop_client::{ClientError, DesktopClient, Scope, SessionSnapshot};

use crate::window::workspace::WorkspaceEvent;
use lumiere_desktop_credentials::CredentialVault;
use std::sync::{Arc, Mutex, PoisonError};
use tokio::sync::mpsc;
use url::Url;
use zeroize::Zeroizing;

const ALPHA_ORIGIN: &str = "https://api-gateway-production-d680.up.railway.app";
const ALPHA_WEB_ORIGIN: &str = "https://web-production-f02fe.up.railway.app";
const ALPHA_CLIENT_ID: &str = "client_01KMT8XH1SA1219X73982GXEFF";
const VAULT_UNAVAILABLE: &str = "Secure storage unavailable. Sign-in is temporary.";

#[derive(Clone)]
pub(crate) struct SessionService {
    pub(crate) client: DesktopClient,
    workos: WorkOs,
    pub(crate) environment: String,
    pub(crate) origin: Url,
    pub(crate) web_origin: Option<Url>,
    vault: Arc<CredentialVault>,
    refresh_token: Arc<Mutex<Option<Zeroizing<String>>>>,
}

pub(crate) enum SessionEvent {
    Verify {
        code: String,
        url: String,
    },
    Connecting,
    Workspace {
        scope: Scope,
        event: WorkspaceEvent,
    },
    SignOutComplete {
        notice: Option<String>,
        logout_url: Option<Url>,
    },
    SignedIn {
        snapshot: SessionSnapshot,
        logout_url: Option<Url>,
        notice: Option<String>,
    },
    SignedOut(Option<String>),
    RetryRestore(String),
}

impl SessionService {
    pub(crate) fn from_env() -> Result<Self, String> {
        let origin = std::env::var("LUMIERE_API_ORIGIN").unwrap_or_else(|_| ALPHA_ORIGIN.into());
        let client = DesktopClient::new(&origin).map_err(|error| error.to_string())?;
        let url = DesktopClient::parse_origin(&origin)
            .map_err(|_| "Enter a valid Lumiere API origin.")?;
        let alpha = url.as_str().trim_end_matches('/') == ALPHA_ORIGIN;
        let web_origin = std::env::var("LUMIERE_WEB_ORIGIN")
            .ok()
            .or_else(|| alpha.then(|| ALPHA_WEB_ORIGIN.into()))
            .map(|origin| {
                DesktopClient::parse_origin(&origin)
                    .map_err(|_| "Enter a valid Lumiere web origin.")
            })
            .transpose()?;
        let client_id = std::env::var("LUMIERE_WORKOS_CLIENT_ID")
            .ok()
            .or_else(|| alpha.then(|| ALPHA_CLIENT_ID.into()))
            .ok_or(
                "Set LUMIERE_WORKOS_CLIENT_ID to the public WorkOS client ID for this environment.",
            )?;
        let workos = WorkOs::new(&client_id).map_err(|error| error.to_string())?;
        let vault = CredentialVault::new(&url, &format!("workos:{client_id}"))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            workos,
            environment: format!("{}|{client_id}", url.origin().ascii_serialization()),
            origin: url,
            web_origin,
            vault: Arc::new(vault),
            refresh_token: Arc::default(),
        })
    }

    pub(crate) async fn sign_in(&self, events: mpsc::Sender<SessionEvent>) {
        let result = async {
            let authorization = self
                .workos
                .start()
                .await
                .map_err(|error| error.to_string())?;
            if events
                .send(SessionEvent::Verify {
                    code: authorization.user_code().into(),
                    url: authorization.verification_url().into(),
                })
                .await
                .is_err()
            {
                return Ok(());
            }
            let tokens = self
                .workos
                .complete(authorization)
                .await
                .map_err(|error| error.to_string())?;
            if events.send(SessionEvent::Connecting).await.is_ok() {
                let snapshot = self
                    .connect(tokens.access_token(), None)
                    .await
                    .map_err(|error| error.to_string())?;
                let logout_url = tokens.logout_url();
                let notice = self.remember(tokens.refresh_token()).await;
                let _ = events
                    .send(SessionEvent::SignedIn {
                        snapshot,
                        logout_url,
                        notice,
                    })
                    .await;
            }
            Ok(())
        }
        .await;
        if let Err(error) = result {
            let _ = events.send(SessionEvent::SignedOut(Some(error))).await;
        }
    }

    async fn connect(
        &self,
        access_token: &str,
        previous: Option<SessionSnapshot>,
    ) -> Result<SessionSnapshot, ClientError> {
        let mut snapshot = self.client.connect(access_token.into()).await?;
        if let Some(previous) = previous
            && snapshot.identity_hex == previous.identity_hex
            && snapshot.organization_id == previous.organization_id
            && let Some(company) = previous.active_company_id
            && let Ok(previous) = self.client.select_company(company)
        {
            snapshot = previous;
        }
        Ok(snapshot)
    }

    async fn remember(&self, refresh_token: &str) -> Option<String> {
        let refresh_token = Zeroizing::new(refresh_token.to_owned());
        *self
            .refresh_token
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(refresh_token.clone());
        let vault = Arc::clone(&self.vault);
        let stored =
            tokio::task::spawn_blocking(move || vault.store_refresh_token(&refresh_token)).await;
        (!matches!(stored, Ok(Ok(())))).then(|| VAULT_UNAVAILABLE.into())
    }

    pub(crate) async fn restore(&self, previous: Option<SessionSnapshot>) -> SessionEvent {
        let memory = self
            .refresh_token
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let token = if let Some(token) = memory {
            token
        } else {
            let vault = Arc::clone(&self.vault);
            let stored = tokio::task::spawn_blocking(move || vault.load_refresh_token()).await;
            match stored {
                Ok(Ok(Some(token))) => Zeroizing::new(token.expose().into()),
                Ok(Ok(None)) => return SessionEvent::SignedOut(None),
                _ => return SessionEvent::SignedOut(Some(VAULT_UNAVAILABLE.into())),
            }
        };
        match self.workos.refresh(&token).await {
            Ok(tokens) => {
                let logout_url = tokens.logout_url();
                // Rotation invalidates the old token even if the gateway check fails.
                let notice = self.remember(tokens.refresh_token()).await;
                match self.connect(tokens.access_token(), previous).await {
                    Ok(snapshot) => SessionEvent::SignedIn {
                        snapshot,
                        logout_url,
                        notice,
                    },
                    Err(
                        error @ (ClientError::Denied
                        | ClientError::Unauthenticated
                        | ClientError::NoOrganization),
                    ) => {
                        let notice = match self.clear_saved_session().await {
                            Ok(()) => error.to_string(),
                            Err(cleanup) => format!("{error}. {cleanup}"),
                        };
                        SessionEvent::SignedOut(Some(notice))
                    }
                    Err(error) => SessionEvent::RetryRestore(error.to_string()),
                }
            }
            Err(AuthError::InvalidGrant) => {
                let notice = self
                    .clear_saved_session()
                    .await
                    .err()
                    .unwrap_or_else(|| AuthError::InvalidGrant.to_string());
                SessionEvent::SignedOut(Some(notice))
            }
            Err(error) => SessionEvent::RetryRestore(error.to_string()),
        }
    }

    pub(crate) async fn sign_out(&self, logout_url: Option<Url>) -> SessionEvent {
        let notice = self.clear_saved_session().await.err();
        SessionEvent::SignOutComplete { notice, logout_url }
    }

    async fn clear_saved_session(&self) -> Result<(), String> {
        *self
            .refresh_token
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
        let vault = Arc::clone(&self.vault);
        match tokio::task::spawn_blocking(move || vault.clear_refresh_token()).await {
            Ok(Ok(())) => Ok(()),
            _ => Err(
                "The app could not remove the saved session from your OS credential store.".into(),
            ),
        }
    }
}
