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

use super::google_calendar::{sandbox_request, Action, Failure};

#[tokio::test]
#[ignore = "requires an explicitly selected Google Calendar sandbox and isolated access token"]
async fn probe() -> Result<(), Failure> {
    let setting = |name| std::env::var(name).map_err(|_| Failure::Configuration);
    let action = match setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_ACTION")?.as_str() {
        "create-once" => Action::CreateOnce,
        "lookup" => Action::Lookup,
        _ => return Err(Failure::Configuration),
    };
    let sandbox = sandbox_request(
        setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_ID")?,
        &setting("LUMIERE_PROJECT_CALENDAR_SANDBOX_TOKEN")?,
    )?;
    sandbox.run(action).await.map(|_| ())
}
