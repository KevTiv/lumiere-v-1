# Workflow builder and schedules

## Set up a workflow

1. Select the operating company. Open **Workflows → Dashboard → New automation**. The **Builder** tab also offers **New automation** alongside the existing editor for signal-based workflows and automatic graphs.
2. Choose a template or start with a manual workflow. Select the start card to set the record type and trigger. Manual workflows support purchase orders, sales orders, journal entries and payments.
3. Assign an active role to each task and approval. Drag cards to arrange them. Connect the success path to reorder steps. An approval can send rejection to a later step or finish the run. Rejections require a comment.
4. Use **Preview** to walk through the choices without writing records or waiting for timers. The browser keeps a recovery copy for this tab, user, company and draft revision. **Save draft** persists the graph and layout together on the server. If another editor saved first, reopen the current revision in **Versions**.
5. Review the saved version before publishing. Publishing activates an automated trigger. Manual versions can be started against a selected record. Check **Instances** for the execution path and **Approvals** for tasks you can act on.

Manual, scheduled and record-triggered automations support 1–32 ordered steps. A delay lasts from one minute to one year. The purchase approval and warehouse shortfall templates have fixed paths. Existing definitions stay in their original editor.

## Build a record-triggered automation

For example, select **Purchase order** and start on confirmation. Compare the order total with a threshold in the chosen currency. On the matching path, assign a task to both the receiving and purchasing roles. Add a subsequent approval with a deadline. Send the other path to the end of the run. Preview both amounts and the rejection path before publishing.

- Record events run on sales order confirmation, purchase order confirmation or posting a customer invoice. Each version starts at most once per source record. A revoked permission skips the follow-up and records an `EVENT_SKIPPED` audit entry. The separate purchase approval rule still guards confirmation.
- Conditions compare the current ERP state or monetary amount. A currency mismatch takes the false path. A false condition can skip forward or finish. The fixed purchase approval rule treats a mismatched currency as requiring approval.
- Assign two to four distinct roles to a task to create concurrent assignments. The next step waits until every assignment completes. An escalation deadline adds the configured role to each unfinished assignment and releases its current claim. Deadlines use elapsed minutes and include nights and weekends.
- The webhook action maps a record reference and optionally state and amount. Amounts include currency and integer minor units. The private outbox retains the authorized values for retries. Each attempt uses the same idempotency key. A receiving service must deduplicate repeated delivery of that key.

## Configure optional webhook delivery

The worker requires a preconfigured HTTPS endpoint and explicit allowlists. No workflow author can supply a destination URL. Keep dispatch disabled until the receiving service and access rules have been reviewed.

| Worker setting | Purpose |
| --- | --- |
| `LUMIERE_WORKFLOW_EXTERNAL_DISPATCH_ENABLED` | Set to `true` only when ready to deliver. |
| `LUMIERE_WORKFLOW_EXTERNAL_DISPATCH_COMPANY_IDS` | Allow the specific company IDs. |
| `LUMIERE_WORKFLOW_EXTERNAL_DISPATCH_ACTION_KEYS` | Include `workflow.record_reference`. |
| `LUMIERE_WORKFLOW_EXTERNAL_WEBHOOK_URL` | Set the approved HTTPS endpoint. Redirects are disabled. |

External steps require workflow instance and workflow outbox creation rights. Field restrictions also apply to mapped inputs. Delivery allows up to three attempts for retryable failures. Review exhausted deliveries in the workflow operations area.

## Templates

| Template | Trigger and result |
| --- | --- |
| Purchase order approval | On confirmation, a total above the threshold or an order in another currency requires one approval. Equal or lower totals in the chosen currency follow the existing confirmation checks. Rejection leaves the order unconfirmed. |
| Warehouse shortfall | When a sales order uses a resupply warehouse because the primary warehouse lacks stock, create one role task. Existing sales checks still block orders the network cannot supply. The follow-up runs in the confirmation transaction. A failure during task creation rolls back the confirmation. |
| Overdue invoices | At the scheduled local time, start a separate review for each eligible invoice. The invoice must be posted, unpaid or partially paid, have a positive balance, and be due before the local date. The default runs on weekdays at 08:00 UTC. |

## Operate schedules

**Workflows → Schedules** shows workflow schedules, scheduled reports and accessible inventory replenishment, sales SLA, tax deadline, helpdesk SLA and retention jobs. Native jobs link to their owning modules for changes. The inventory reads up to 250 jobs per native source. Forecast and history columns use UTC. The builder previews three occurrences in the selected time zone.

Select a published workflow schedule to pause, resume or run it immediately. Pausing prevents new starts and leaves existing instances and their timers running. **Run now** starts one live batch and is unavailable while paused. The latest run reflects a workflow instance, so an empty poll has no entry.

- Use a numeric five-field cron expression and an IANA time zone. `15 8 * * 1-5` runs at 08:15 on weekdays. A nonexistent local minute is skipped. A repeated minute runs on the first occurrence.
- A schedule targets one selected record or searches for overdue customer invoices. Each poll starts up to 32 eligible records. Further polls in the same minute can process more records. Open instances of the same workflow and starts already recorded in that minute are skipped.
- The worker checks the current minute. It does not replay missed minutes after downtime. Check the backlog after an interruption or when the volume exceeds the available polls.

## Access and rollout

Access uses the existing organization, company and role permissions. The builder requires workflow read and write access, record read access and workflow creation rights for a new definition. Automated triggers and schedule controls also require workflow instance creation. Purchase approval requires purchase order write access. Warehouse shortfall requires stock quantity read access. Scheduled starts and warehouse follow-ups recheck the publisher's authority. Native jobs retain their module permissions and field restrictions.

Before rollout, generate and release the updated contracts from a production build, update the consumer pin, and apply the release migration catalog through **0068**. The new schedule control table stores pause state and revision separately from immutable published versions.

Run the dedicated `workflow-worker` with its registered service identity, `STDB_WORKFLOW_WORKER_TOKEN` and the private read credential `STDB_SERVER_TOKEN`. Scope the organizations with `LUMIERE_WORKFLOW_WORKER_ORG_IDS`. The default `LUMIERE_WORKFLOW_WORKER_POLL_SECS` is 15. Internal schedules and delays work independently of external dispatch.

Verify in a test company with a draft scheduled for one record. Publish, check that one instance starts, pause and verify that the open task can still complete. Resume, trigger a new run in a later minute, and verify that repeating the request cannot duplicate that run. Retire active automated versions before publishing their replacements.
