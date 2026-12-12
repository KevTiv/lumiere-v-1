//! Opt-in Google Calendar v3 integration probe. This talks to the real Google
//! endpoint using only a dedicated secondary calendar and a synthetic event.
//! No project rows, customer credentials or production results are involved.
//!
//! Create a separate test calendar named exactly "Lumiere project integration sandbox".
//! Supply its ID and a short-lived access token through the process environment
//! (`LUMIERE_PROJECT_CALENDAR_SANDBOX_ID`, `LUMIERE_PROJECT_CALENDAR_SANDBOX_TOKEN`).
//! Prefer the calendar.app.created scope for a calendar created by the sandbox app.
//! Set `LUMIERE_PROJECT_CALENDAR_SANDBOX_ACTION` to `create-once` for the first
//! run only. This leaves one private test event on that calendar. For subsequent
//! checks and any uncertain outcome, use `lookup`, which never inserts.
//!
//! `cargo test -p api-server --lib project_integration_worker::google_calendar_sandbox::probe -- --ignored --exact`
//!
//! Provider contracts:
//! <https://developers.google.com/workspace/calendar/api/v3/reference/calendars/get>
//! <https://developers.google.com/workspace/calendar/api/v3/reference/events/insert>
//! <https://developers.google.com/workspace/calendar/api/v3/reference/events/get>

use std::time::Duration;

use chrono::DateTime;
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const API: &str = "https://www.googleapis.com/calendar/v3/calendars";
const CALENDAR_NAME: &str = "Lumiere project integration sandbox";
const SUMMARY: &str = "Lumiere sandbox project sync check";
const START: &str = "2030-01-15T10:00:00Z";
const END: &str = "2030-01-15T10:15:00Z";
const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
enum Action {
    CreateOnce,
    Lookup,
}

// Never include provider response bodies, request data, URLs or token values.
#[derive(Debug, PartialEq, Eq)]
enum Failure {
    Configuration,
    WrongCalendar,
    ReviewRequired,
}

struct Receipt {
    event_id: String,
    etag: String,
}

struct Sandbox {
    client: Client,
    calendar_id: String,
    calendar_url: String,
    event_id: String,
    fingerprint: String,
    insert_timeout: Duration,
}

impl Sandbox {
    fn new(calendar_id: String, token: &str) -> Result<Self, Failure> {
        let local = calendar_id
            .strip_suffix("@group.calendar.google.com")
            .ok_or(Failure::Configuration)?;
        if local.is_empty()
            || local.len() > 128
            || !local
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            || token.is_empty()
            || !token.bytes().all(|c| c.is_ascii_graphic())
        {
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

        // Hex fits v3's base32hex ID alphabet. Changing the event content must
        // invalidate its fingerprint, never generate a second operation ID.
        let event_id = format!(
            "{:x}",
            Sha256::digest(format!("lumiere:project:sandbox:v1:{calendar_id}"))
        );
        let fingerprint = format!(
            "{:x}",
            Sha256::digest(format!("{event_id}:{SUMMARY}:{START}:{END}"))
        );
        Ok(Self {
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
            "summary": SUMMARY,
            "start": { "dateTime": START },
            "end": { "dateTime": END },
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
        if event["kind"] != "calendar#event"
            || event["id"] != self.event_id
            || event["status"] != "confirmed"
            || etag.trim().is_empty()
            || event["summary"] != SUMMARY
            || event["visibility"] != "private"
            || event["transparency"] != "transparent"
            || event["reminders"]["useDefault"] != false
            || event["attendees"]
                .as_array()
                .is_some_and(|guests| !guests.is_empty())
            || event.get("recurrence").is_some()
            || !same_instant("start", START)
            || !same_instant("end", END)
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
                "kind,id,status,etag,summary,start,end,visibility,transparency,reminders,attendees,recurrence,extendedProperties",
            )])
            .send()
            .await
            .map_err(|_| Failure::ReviewRequired)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        self.verify(&read_json(response).await?).map(Some)
    }

    async fn run(&self, action: Action) -> Result<Receipt, Failure> {
        let response = self
            .client
            .get(&self.calendar_url)
            .query(&[("fields", "kind,id,summary")])
            .send()
            .await
            .map_err(|_| Failure::WrongCalendar)?;
        let calendar = read_json(response)
            .await
            .map_err(|_| Failure::WrongCalendar)?;
        if calendar["kind"] != "calendar#calendar"
            || calendar["id"] != self.calendar_id
            || calendar["summary"] != CALENDAR_NAME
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

#[tokio::test]
#[ignore = "requires an explicitly selected Google Calendar sandbox and isolated access token"]
async fn probe() -> Result<(), Failure> {
    let setting = |name| std::env::var(name).map_err(|_| Failure::Configuration);
    let action = match setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_ACTION")?.as_str() {
        "create-once" => Action::CreateOnce,
        "lookup" => Action::Lookup,
        _ => return Err(Failure::Configuration),
    };
    let sandbox = Sandbox::new(
        setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_ID")?,
        &setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_TOKEN")?,
    )?;
    sandbox.run(action).await.map(|_| ())
}

#[path = "google_calendar_sandbox/tests.rs"]
mod tests;
