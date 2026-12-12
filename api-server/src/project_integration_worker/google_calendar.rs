//! Google Calendar v3, restricted to operator-bound secondary calendars.
//! See docs/plans/project-calendar-worker.md for the deployment contract.

use std::{collections::HashSet, path::PathBuf, time::Duration};

use chrono::{DateTime, SecondsFormat};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::Delivery;

const API: &str = "https://www.googleapis.com/calendar/v3/calendars";
const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    organization_id: u64,
    company_id: u64,
    calendar_id: String,
    calendar_name: String,
}

enum Token {
    Inline(String),
    File(PathBuf),
}

impl Token {
    fn configured(org: u64, company: u64) -> anyhow::Result<Self> {
        let direct = std::env::var_os(format!("LUMIERE_PROJECT_CALENDAR_TOKEN_{org}_{company}"));
        let file = std::env::var_os(format!(
            "LUMIERE_PROJECT_CALENDAR_TOKEN_FILE_{org}_{company}"
        ));
        match (direct, file) {
            (Some(value), None) => {
                let value = value
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("invalid calendar token"))?;
                anyhow::ensure!(valid_token(&value), "invalid calendar token");
                Ok(Self::Inline(value))
            }
            (None, Some(value)) if std::path::Path::new(&value).is_absolute() => {
                Ok(Self::File(value.into()))
            }
            _ => anyhow::bail!("configure exactly one server credential per calendar binding"),
        }
    }

    async fn read(&self) -> anyhow::Result<String> {
        match self {
            Self::Inline(value) => Ok(value.clone()),
            Self::File(path) => {
                use tokio::io::AsyncReadExt;
                let file = tokio::fs::File::open(path)
                    .await
                    .map_err(|_| anyhow::anyhow!("calendar token unavailable"))?;
                let mut value = String::new();
                file.take(8193)
                    .read_to_string(&mut value)
                    .await
                    .map_err(|_| anyhow::anyhow!("calendar token unavailable"))?;
                anyhow::ensure!(value.len() <= 8192, "invalid calendar token");
                Ok(value.trim_end_matches(['\r', '\n']).to_owned())
            }
        }
    }
}

fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && value.bytes().all(|c| c.is_ascii_graphic())
}

fn valid_etag(etag: &str, event_id: &str) -> bool {
    if etag.len() > 200 || etag.trim() != etag || etag.chars().any(char::is_control) {
        return false;
    }
    let opaque = etag.trim_matches('"').trim().to_ascii_lowercase();
    !opaque.is_empty()
        && !opaque.eq_ignore_ascii_case(event_id)
        && !matches!(
            opaque.split([':', '-', '_', '/', ' ']).next(),
            Some("stub" | "mock" | "fake" | "simulated" | "synthetic" | "placeholder")
        )
}

fn valid_calendar_id(id: &str) -> bool {
    id.strip_suffix("@group.calendar.google.com")
        .is_some_and(|local| {
            !local.is_empty()
                && local.len() <= 128
                && local
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.trim() == label
        && label.chars().count() <= 256
        && !label.chars().any(char::is_control)
}

fn bindings(raw: &str) -> anyhow::Result<Vec<Binding>> {
    let rows: Vec<Binding> = serde_json::from_str(raw)
        .map_err(|_| anyhow::anyhow!("invalid project calendar bindings"))?;
    let mut scopes = HashSet::new();
    let mut calendars = HashSet::new();
    for row in &rows {
        anyhow::ensure!(
            row.organization_id != 0
                && row.company_id != 0
                && valid_calendar_id(&row.calendar_id)
                && valid_label(&row.calendar_name)
                && scopes.insert((row.organization_id, row.company_id))
                && calendars.insert(&row.calendar_id),
            "invalid or duplicate project calendar binding"
        );
    }
    Ok(rows)
}

pub(super) struct GoogleCalendar {
    binding: Binding,
    token: Token,
}

impl GoogleCalendar {
    pub(super) fn from_env() -> anyhow::Result<Vec<Self>> {
        let raw = match std::env::var("LUMIERE_PROJECT_GOOGLE_CALENDARS") {
            Ok(raw) => raw,
            Err(std::env::VarError::NotPresent) => return Ok(Vec::new()),
            Err(_) => anyhow::bail!("invalid project calendar bindings"),
        };
        bindings(&raw)?
            .into_iter()
            .map(|binding| {
                let token = Token::configured(binding.organization_id, binding.company_id)?;
                Ok(Self { binding, token })
            })
            .collect()
    }

    pub(super) fn organization_id(&self) -> u64 {
        self.binding.organization_id
    }
    pub(super) fn company_id(&self) -> u64 {
        self.binding.company_id
    }

    pub(super) fn delivery_id(&self, intent: &Delivery) -> String {
        let scope = self.description();
        format!("{:x}", Sha256::digest(format!("{scope}:{}", intent.id)))
    }

    fn description(&self) -> String {
        format!(
            "lumiere:project:calendar:v1:{}:{}",
            self.organization_id(),
            self.company_id()
        )
    }

    async fn request(
        &self,
        intent: &Delivery,
        delivery_id: &str,
    ) -> anyhow::Result<CalendarRequest> {
        anyhow::ensure!(
            intent.organization_id == self.organization_id()
                && intent.company_id == self.company_id()
                && intent.intent_type == "calendar_sync"
                && intent.project_id != 0
                && intent.id != 0
                && self.delivery_id(intent) == delivery_id,
            "project calendar scope mismatch"
        );
        let event = Event::parse(&intent.payload)?;
        let token = self.token.read().await?;
        CalendarRequest::new(
            self.binding.calendar_id.clone(),
            self.binding.calendar_name.clone(),
            Some(self.description()),
            &token,
            delivery_id.to_owned(),
            event,
            intent.project_id,
        )
        .map_err(|_| anyhow::anyhow!("calendar request unavailable"))
    }

    pub(super) async fn deliver(
        &self,
        intent: &Delivery,
        delivery_id: &str,
        claimed_before: bool,
    ) -> anyhow::Result<String> {
        let action = match (intent.status.as_str(), claimed_before) {
            ("delivery_claimed", true) => Action::Lookup,
            ("delivery_queued", false) => Action::CreateOnce,
            _ => anyhow::bail!("invalid calendar delivery state"),
        };
        let request = self.request(intent, delivery_id).await?;
        let receipt = request
            .run(action)
            .await
            .map_err(|_| anyhow::anyhow!("calendar delivery requires review"))?;
        anyhow::ensure!(receipt.event_id == delivery_id, "calendar receipt mismatch");
        Ok(receipt.etag)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    summary: String,
    start: String,
    end: String,
}

impl Event {
    fn parse(payload: &str) -> anyhow::Result<Self> {
        anyhow::ensure!(payload.len() <= 4096, "invalid calendar event");
        let event: Self =
            serde_json::from_str(payload).map_err(|_| anyhow::anyhow!("invalid calendar event"))?;
        let utc = |value: &str| {
            DateTime::parse_from_rfc3339(value)
                .ok()
                .filter(|time| time.to_rfc3339_opts(SecondsFormat::Secs, true) == value)
        };
        anyhow::ensure!(
            valid_label(&event.summary)
                && matches!((utc(&event.start), utc(&event.end)), (Some(start), Some(end)) if start < end),
            "invalid calendar event"
        );
        Ok(event)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Action {
    CreateOnce,
    Lookup,
}

// Never include provider response bodies, request data, URLs or token values.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Failure {
    Configuration,
    WrongCalendar,
    ReviewRequired,
}

pub(super) struct Receipt {
    event_id: String,
    etag: String,
}

pub(super) struct CalendarRequest {
    calendar_name: String,
    description: Option<String>,
    data: Event,
    client: Client,
    calendar_id: String,
    calendar_url: String,
    event_id: String,
    fingerprint: String,
    insert_timeout: Duration,
}

impl CalendarRequest {
    fn new(
        calendar_id: String,
        calendar_name: String,
        description: Option<String>,
        token: &str,
        event_id: String,
        data: Event,
        project_id: u64,
    ) -> Result<Self, Failure> {
        if !valid_calendar_id(&calendar_id) || !valid_token(token) {
            return Err(Failure::Configuration);
        }
        let mut authorization = reqwest::header::HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| Failure::Configuration)?;
        authorization.set_sensitive(true);
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(reqwest::header::AUTHORIZATION, authorization);
        crate::install_rustls_crypto_provider();
        let client = Client::builder()
            .default_headers(headers)
            .timeout(TIMEOUT)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| Failure::Configuration)?;

        let fingerprint = format!(
            "{:x}",
            Sha256::digest(
                json!([
                    calendar_id,
                    event_id,
                    project_id,
                    data.summary,
                    data.start,
                    data.end
                ])
                .to_string()
            )
        );
        Ok(Self {
            calendar_name,
            description,
            data,
            client,
            calendar_url: format!("{API}/{calendar_id}"),
            calendar_id,
            event_id,
            fingerprint,
            insert_timeout: TIMEOUT,
        })
    }

    fn event(&self) -> Value {
        json!({
            "id": self.event_id,
            "summary": self.data.summary,
            "start": { "dateTime": self.data.start },
            "end": { "dateTime": self.data.end },
            "visibility": "private",
            "transparency": "transparent",
            "reminders": { "useDefault": false },
            "extendedProperties": { "private": { "lumiereProject": self.fingerprint } },
        })
    }

    fn verify(&self, event: &Value) -> Result<Receipt, Failure> {
        let same_instant = |field: &str, expected: &str| {
            event[field]["dateTime"]
                .as_str()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .is_some_and(|actual| {
                    DateTime::parse_from_rfc3339(expected).is_ok_and(|time| actual == time)
                })
        };
        let etag = event["etag"].as_str().unwrap_or_default();
        let omitted_or_empty =
            |value: &Value| value.is_null() || value.as_array().is_some_and(Vec::is_empty);
        if event["kind"] != "calendar#event"
            || event["id"] != self.event_id
            || event["status"] != "confirmed"
            || !valid_etag(etag, &self.event_id)
            || event["summary"] != self.data.summary
            || event["visibility"] != "private"
            || event["transparency"] != "transparent"
            || event["reminders"]["useDefault"] != false
            || !omitted_or_empty(&event["reminders"]["overrides"])
            || !omitted_or_empty(&event["attendees"])
            || event.get("recurrence").is_some()
            || event.get("recurringEventId").is_some()
            || !same_instant("start", &self.data.start)
            || !same_instant("end", &self.data.end)
            || event["extendedProperties"]["private"]["lumiereProject"] != self.fingerprint
        {
            return Err(Failure::ReviewRequired);
        }
        Ok(Receipt {
            event_id: self.event_id.clone(),
            etag: etag.to_owned(),
        })
    }

    async fn lookup(&self) -> Result<Option<Receipt>, Failure> {
        let url = format!("{}/events/{}", self.calendar_url, self.event_id);
        let response = self
            .client
            .get(url)
            .query(&[(
                "fields",
                "kind,id,status,etag,summary,start,end,visibility,transparency,reminders,attendees,recurrence,recurringEventId,extendedProperties",
            )])
            .send()
            .await
            .map_err(|_| Failure::ReviewRequired)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        self.verify(&read_json(response).await?).map(Some)
    }

    pub(super) async fn run(&self, action: Action) -> Result<Receipt, Failure> {
        let response = self
            .client
            .get(&self.calendar_url)
            .query(&[("fields", "kind,id,summary,description")])
            .send()
            .await
            .map_err(|_| Failure::WrongCalendar)?;
        let calendar = read_json(response)
            .await
            .map_err(|_| Failure::WrongCalendar)?;
        if calendar["kind"] != "calendar#calendar"
            || calendar["id"] != self.calendar_id
            || calendar["summary"] != self.calendar_name
            || self
                .description
                .as_ref()
                .is_some_and(|expected| calendar["description"].as_str() != Some(expected.as_str()))
        {
            return Err(Failure::WrongCalendar);
        }

        if let Some(receipt) = self.lookup().await? {
            return Ok(receipt);
        }
        if matches!(action, Action::Lookup) {
            return Err(Failure::ReviewRequired);
        }

        // Even a timeout, duplicate-ID conflict or 2xx is resolved solely by
        // reading back the deterministic ID. Never resend in this invocation.
        let _ = self
            .client
            .post(format!("{}/events", self.calendar_url))
            .query(&[("sendUpdates", "none")])
            .json(&self.event())
            .timeout(self.insert_timeout)
            .send()
            .await;
        self.lookup().await?.ok_or(Failure::ReviewRequired)
    }
}

async fn read_json(mut response: reqwest::Response) -> Result<Value, Failure> {
    if response.status() != StatusCode::OK {
        return Err(Failure::ReviewRequired);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Failure::ReviewRequired)?
    {
        if body.len() + chunk.len() > 16 * 1024 {
            return Err(Failure::ReviewRequired);
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| Failure::ReviewRequired)
}

#[cfg(test)]
pub(super) fn sandbox_request(
    calendar_id: String,
    token: &str,
) -> Result<CalendarRequest, Failure> {
    let event_id = format!(
        "{:x}",
        Sha256::digest(format!("lumiere:project:sandbox:v1:{calendar_id}"))
    );
    let event = Event {
        summary: "Lumiere sandbox project sync check".into(),
        start: "2030-01-15T10:00:00Z".into(),
        end: "2030-01-15T10:15:00Z".into(),
    };
    CalendarRequest::new(
        calendar_id,
        "Lumiere project integration sandbox".into(),
        None,
        token,
        event_id,
        event,
        0,
    )
}

#[cfg(test)]
#[path = "google_calendar_sandbox/tests.rs"]
mod tests;
