use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::watch;
use tokio::time::{Instant, sleep, timeout, timeout_at};
use tokio_tungstenite::connect_async_with_config;
use tokio_tungstenite::tungstenite::{
    Error, Message, client::IntoClientRequest, protocol::WebSocketConfig,
};

use crate::{ClientError, DesktopClient, Scope};

const RESOURCE: &str = "account-move-lines";
const RETRY_DELAY_SECONDS: [u64; 3] = [1, 2, 4];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RealtimeStatus {
    Connecting,
    Live,
    Reconnecting,
    Offline,
    Denied,
    SessionExpired,
}

#[derive(Clone, Copy, Debug)]
pub struct LedgerUpdate {
    pub status: RealtimeStatus,
    /// Increments when an authoritative ledger read is needed. The channel coalesces updates.
    pub revision: u64,
    pub scope: Scope,
}

pub type LedgerFeed = watch::Receiver<LedgerUpdate>;

impl DesktopClient {
    /// Watches invalidations for the current company while the ledger view is open.
    /// Drop the feed on leaving the view. Start a new feed after changing scope.
    pub fn watch_ledger(&self) -> Result<LedgerFeed, ClientError> {
        let handle = tokio::runtime::Handle::try_current().map_err(|_| ClientError::Transport)?;
        let (bearer, snapshot) = self.request_session()?;
        let company_id = snapshot.active_company_id.ok_or(ClientError::NoCompany)?;
        let scope = snapshot.scope;
        let mut scope_changes = self.state().scope_changes.subscribe();
        if *scope_changes.borrow_and_update() != scope {
            return Err(ClientError::Stale);
        }
        let (sender, receiver) = watch::channel(LedgerUpdate {
            status: RealtimeStatus::Connecting,
            revision: 0,
            scope,
        });
        let mut url = self.origin.clone();
        let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        url.set_scheme(scheme)
            .map_err(|_| ClientError::InvalidOrigin)?;
        url.set_path("/v1/realtime/native/ws");
        let subscribe = json!({
            "resources": [RESOURCE],
            "organizationId": snapshot.organization_id,
            "activeCompanyId": company_id,
            "companyIds": [company_id],
        })
        .to_string();
        let client = self.clone();
        handle.spawn(async move {
            let expiration = tokio::select! {
                biased;
                _ = scope_changes.changed() => false,
                _ = sender.closed() => false,
                expiration = listen(&sender, url.as_str(), &bearer, &subscribe) => expiration,
            };
            if expiration {
                let _ = client.finish_read::<()>(scope, Err(ClientError::Unauthenticated));
            }
        });
        Ok(receiver)
    }
}

enum End {
    Disconnected { healthy: bool },
    Expired,
    Denied,
}

async fn listen(
    sender: &watch::Sender<LedgerUpdate>,
    url: &str,
    bearer: &str,
    subscribe: &str,
) -> bool {
    let mut retries = 0;
    loop {
        match listen_once(sender, url, bearer, subscribe).await {
            End::Expired => {
                sender.send_modify(|update| update.status = RealtimeStatus::SessionExpired);
                return true;
            }
            End::Denied => {
                sender.send_modify(|update| update.status = RealtimeStatus::Denied);
                return false;
            }
            End::Disconnected { healthy } => {
                if healthy {
                    retries = 0;
                }
                let Some(seconds) = RETRY_DELAY_SECONDS.get(retries) else {
                    sender.send_modify(|update| update.status = RealtimeStatus::Offline);
                    return false;
                };
                retries += 1;
                sender.send_modify(|update| update.status = RealtimeStatus::Reconnecting);
                sleep(Duration::from_secs(*seconds)).await;
            }
        }
    }
}

#[derive(Deserialize)]
struct MessageNotice {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    resources: Vec<String>,
}

async fn listen_once(
    sender: &watch::Sender<LedgerUpdate>,
    url: &str,
    bearer: &str,
    subscribe: &str,
) -> End {
    let handshake_failed = End::Disconnected { healthy: false };
    let Ok(mut request) = url.into_client_request() else {
        return End::Denied;
    };
    let Ok(mut header) = format!("Bearer {bearer}").parse::<reqwest::header::HeaderValue>() else {
        return End::Denied;
    };
    header.set_sensitive(true);
    request
        .headers_mut()
        .insert(reqwest::header::AUTHORIZATION, header);
    let config = WebSocketConfig::default().max_message_size(Some(32 * 1024));
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut socket = match timeout_at(
        deadline,
        connect_async_with_config(request, Some(config), false),
    )
    .await
    {
        Ok(Ok((socket, _))) => socket,
        Ok(Err(Error::Http(response))) => match response.status() {
            StatusCode::UNAUTHORIZED => return End::Expired,
            StatusCode::BAD_REQUEST | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                return End::Denied;
            }
            _ => return handshake_failed,
        },
        _ => return handshake_failed,
    };

    if !matches!(
        timeout_at(
            deadline,
            socket.send(Message::Text(subscribe.to_owned().into()))
        )
        .await,
        Ok(Ok(())),
    ) {
        return handshake_failed;
    }

    let mut subscribed_at: Option<Instant> = None;
    loop {
        let message = if subscribed_at.is_some() {
            // The server leases native sockets for at most 60 seconds. Guard
            // against silent transport loss if the close frame never arrives.
            timeout(Duration::from_secs(70), socket.next()).await
        } else {
            timeout_at(deadline, socket.next()).await
        };
        match message {
            Ok(Some(Ok(Message::Text(text)))) => {
                let Ok(notice) = serde_json::from_str::<MessageNotice>(&text) else {
                    return End::Denied;
                };
                let includes_ledger = notice.resources.iter().any(|resource| resource == RESOURCE);
                if notice.kind == "error" {
                    return End::Denied;
                }
                if notice.kind == "subscribed" && includes_ledger && subscribed_at.is_none() {
                    subscribed_at = Some(Instant::now());
                    sender.send_modify(|update| {
                        update.status = RealtimeStatus::Live;
                        update.revision += 1;
                    });
                } else if notice.kind == "change" && includes_ledger && subscribed_at.is_some() {
                    sender.send_modify(|update| update.revision += 1);
                }
            }
            Ok(Some(Ok(Message::Ping(_)))) => {
                // Tungstenite queues the reply automatically when reading the ping.
                if !matches!(
                    timeout(Duration::from_secs(5), socket.flush()).await,
                    Ok(Ok(()))
                ) {
                    break;
                }
            }
            Ok(Some(Ok(Message::Pong(_)))) => {}
            _ => break,
        }
    }

    End::Disconnected {
        healthy: subscribed_at.is_some_and(|started| started.elapsed() >= Duration::from_secs(15)),
    }
}
