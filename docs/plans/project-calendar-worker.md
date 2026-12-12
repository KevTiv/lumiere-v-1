# Google Calendar delivery for projects

Calendar delivery is **off by default**. An authorized operator must queue each new project delivery. Saving a request or enabling a binding alone never sends an event. The worker leaves legacy results and ambiguous requests out of the send queue.

## Bind a dedicated company calendar

1. Run the `project-integration-worker` service under its dedicated `STDB_PROJECT_WORKER_TOKEN`. Register this identity as the active `project_integration_worker` for the organization. The optional `LUMIERE_PROJECT_WORKER_ORG_IDS` restriction further limits which registered organizations the worker polls.
2. Provision one private Google secondary calendar per company. Keep write access limited to the integration. Record its exact title and ID. IDs must have a lowercase alphanumeric local part and end in `@group.calendar.google.com`. Primary calendars are excluded.
3. Set the Google calendar **description** to `lumiere:project:calendar:v1:<organization_id>:<company_id>` using decimal IDs. For organization 17, company 9, use `lumiere:project:calendar:v1:17:9`. The worker reads back the ID, title and description before every operation. Keep the calendar assigned to that company permanently, even after disabling the integration.
4. Set `LUMIERE_PROJECT_GOOGLE_CALENDARS` on the worker to a JSON array. The example uses a fictitious ID. Duplicate calendars or duplicate organization and company pairs fail startup.

```json
[
  {
    "organization_id": 17,
    "company_id": 9,
    "calendar_id": "example17company9@group.calendar.google.com",
    "calendar_name": "Studio schedule"
  }
]
```

5. Configure exactly one credential source per binding. Use an isolated OAuth access token with permission to read the calendar and read and insert events. Prefer the [calendar.app.created scope](https://developers.google.com/workspace/calendar/api/auth) for a calendar created by that app. Keep tokens out of organization metadata, project payloads, logs and client settings.

| Worker secret setting for the example | Rotation |
| --- | --- |
| `LUMIERE_PROJECT_CALENDAR_TOKEN_FILE_17_9` | Absolute path to a mounted token file. A secret manager must refresh it before expiration. The worker reads it per delivery. |
| `LUMIERE_PROJECT_CALENDAR_TOKEN_17_9` | Access token injected into the worker environment. Restart the worker when it changes. |

The worker does not renew tokens. Missing configuration leaves the operation unsent. An unreadable or expired token during delivery requires review. To disable new calendar processing, remove the binding and restart the worker. Check any in-flight operations before changing credentials.

## Authorize one request

Queue the request through `queue_project_delivery` with create permission for project integration intents and write permission for projects in that company. Use a company-owned project, intent type `calendar_sync`, and a stable idempotency key of 1–128 characters. Keep the payload within 4096 UTF-8 bytes. Supply only a plain summary of 1–256 characters and a strictly increasing UTC start and end at whole-second precision.

```json
{
  "summary": "Project milestone",
  "start": "2030-01-15T10:00:00Z",
  "end": "2030-01-15T10:15:00Z"
}
```

The event is private, shows the time as available, and has no guests, recurrence or reminders. New dispatch requires a recent `delivery_queued` row and a successful atomic claim. The worker rechecks the registered service identity and tenant placement before calling Google. Queued approvals expire after 15 minutes.

## Reconcile a timeout

The worker computes a stable Google event ID from the organization, company and intent ID. It looks up that ID before inserting. Only a missing event on a freshly claimed request permits one insert. A timeout, duplicate response or successful insert all lead to a separate lookup. Verification requires a confirmed event on the bound calendar with matching ID, request fingerprint, summary, times, privacy settings and a usable ETag.

If the worker stops after claiming a request, a later poll can look it up after two minutes. This recovery path cannot insert. The operator should compare any `review_required` outcome against the original Google event and confirm its disposition before authorizing a replacement. Never replay a historical request from a synthetic receipt.

## Verify the deployment

Run `cargo test -p api-server --lib project_integration_worker::` for offline coverage. The separately ignored `google_calendar_sandbox::probe` requires its own test calendar and credentials and can create a synthetic event. Its configuration is independent of the worker bindings. Use its read-only lookup mode for uncertain outcomes.

Google Calendar v3 reference material covers [calendar metadata](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/get), [event insertion](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) and [event lookup](https://developers.google.com/workspace/calendar/api/v3/reference/events/get).
