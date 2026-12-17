//! Only a confirmed response from an allowlisted webhook is a delivery proof.
use super::record_reference::RECORD_REFERENCE;
use crate::{config::Config, state::AppState};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;

#[derive(Debug, Deserialize, Clone)]
pub(super) struct OutboxPayload {
    #[serde(alias = "outboxId", default)]
    pub(super) outbox_id: Option<u64>,
    #[serde(alias = "companyId")]
    pub(super) company_id: u64,
    #[serde(alias = "actionKey", default)]
    pub(super) action_key: Option<String>,
    #[serde(alias = "effectKey", default)]
    pub(super) effect_key: Option<String>,
    #[serde(default)]
    pub(super) payload: Option<Value>,
}

pub(super) fn dispatch_allowlisted(
    config: &Config,
    company_id: u64,
    action_key: Option<&str>,
) -> bool {
    if action_key == Some(RECORD_REFERENCE)
        && !config
            .workflow_external_webhook_url
            .as_deref()
            .and_then(|url| reqwest::Url::parse(url).ok())
            .is_some_and(|url| {
                url.scheme() == "https"
                    && url.has_host()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
    {
        return false;
    }
    if (action_key == Some(RECORD_REFERENCE)
        || !config.workflow_external_dispatch_company_ids.is_empty())
        && !config
            .workflow_external_dispatch_company_ids
            .contains(&company_id)
    {
        return false;
    }
    config.workflow_external_dispatch_enabled
        && config.workflow_external_webhook_url.is_some()
        && action_key.is_some_and(|key| {
            config
                .workflow_external_dispatch_action_keys
                .iter()
                .any(|allowed| allowed == key)
        })
}

pub(super) async fn run_external_adapter(
    state: &AppState,
    payload: &OutboxPayload,
) -> anyhow::Result<String> {
    let outbox_id = payload
        .outbox_id
        .ok_or_else(|| anyhow::anyhow!("outbox id required for adapter"))?;
    let key = payload
        .action_key
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("missing action key"))?;
    anyhow::ensure!(
        dispatch_allowlisted(&state.config, payload.company_id, Some(key)),
        "external action is not enabled for delivery"
    );
    let effect = outbox_record_idempotency_key(payload);

    let url = state
        .config
        .workflow_external_webhook_url
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("missing webhook endpoint"))?;
    let body = json!({
        "outboxId": outbox_id,
        "companyId": payload.company_id,
        "actionKey": key,
        "effectKey": effect,
        "payload": payload.payload.clone().unwrap_or(Value::Null),
    });
    let mut response = state
        .http
        .post(url)
        .header("Idempotency-Key", &effect)
        .timeout(Duration::from_millis(
            state.config.workflow_external_webhook_timeout_ms,
        ))
        .json(&body)
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("webhook delivery unconfirmed"))?;
    let status = response.status().as_u16();
    anyhow::ensure!(
        (200..300).contains(&status),
        "webhook returned HTTP {status}"
    );
    let mut hasher = Sha256::new();
    hasher.update(status.to_le_bytes());
    // Bound response consumption and keep provider URLs and bodies out of logs.
    let mut remaining = 512;
    while remaining > 0 {
        let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| anyhow::anyhow!("webhook response interrupted"))?
        else {
            break;
        };
        let len = remaining.min(chunk.len());
        hasher.update(&chunk[..len]);
        remaining -= len;
    }
    Ok(format!("sha256:{:x}", hasher.finalize()))
}

pub(super) fn outbox_record_idempotency_key(payload: &OutboxPayload) -> String {
    if let Some(key) = payload.effect_key.clone() {
        return key;
    }
    match payload.outbox_id {
        Some(id) => format!("outbox-result:{id}"),
        None => "outbox-result:unknown".to_string(),
    }
}
