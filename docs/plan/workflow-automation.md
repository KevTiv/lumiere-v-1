# Workflow builder and schedules

## Set up a workflow

1. Select the operating company. Open **Workflows → Dashboard → Workflow builder**.
2. Choose a template or start with a manual workflow. Select the start card to set the record type and trigger. Manual workflows support purchase orders, sales orders, journal entries and payments.
3. Assign an active role to each task and approval. Drag cards to arrange them. Connect the success path to reorder steps. An approval can send rejection to a later step or finish the run. Rejections require a comment.
4. Use **Preview** to walk through the choices without writing records or waiting for timers. **Save draft** persists the graph and layout together. If another editor saved first, reopen the current revision in **Versions**.
5. Review the saved version before publishing. Publishing activates an automated trigger. Manual versions can be started against a selected record. Check **Instances** for the execution path and **Approvals** for tasks you can act on.

Manual and scheduled workflows support 1–32 ordered steps. A delay lasts from one minute to one year. The two event templates have fixed paths. The builder preserves existing definitions it cannot edit.

## Templates

| Template | Trigger and result |
| --- | --- |
| Purchase order approval | On confirmation, a total above the threshold or an order in another currency requires one approval. Equal or lower totals in the chosen currency follow the existing confirmation checks. Rejection leaves the order unconfirmed. |
| Warehouse shortfall | When a sales order uses a resupply warehouse because the primary warehouse lacks stock, create one role task. Existing sales checks still block orders the network cannot supply. The task is created in the confirmation transaction, so a failed workflow start also blocks that confirmation. |
| Overdue invoices | At the scheduled local time, start a separate review for each eligible invoice. The invoice must be posted, unpaid or partially paid, have a positive balance, and be due before the local date. The default runs on weekdays at 08:00 UTC. |

## Operate schedules

**Workflows → Schedules** shows workflow schedules, scheduled reports and accessible inventory replenishment, sales SLA, tax deadline, helpdesk SLA and retention jobs. Native jobs link to their owning modules for changes. The inventory reads up to 250 jobs per native source. Forecast and history columns use UTC. The builder previews three occurrences in the selected time zone.

Select a published workflow schedule to pause, resume or run it immediately. Pausing prevents new starts and leaves existing instances and their timers running. **Run now** starts one live batch and is unavailable while paused. The latest run reflects a workflow instance, so an empty poll has no entry.

- Use a numeric five-field cron expression and an IANA time zone. `15 8 * * 1-5` runs at 08:15 on weekdays. A nonexistent local minute is skipped. A repeated minute runs on the first occurrence.
- A schedule targets one selected record or searches for overdue customer invoices. Each poll starts up to 32 eligible records. Further polls in the same minute can process more records. Open instances of the same workflow and starts already recorded in that minute are skipped.
- The worker checks the current minute. It does not replay missed minutes after downtime. Check the backlog after an interruption or when the volume exceeds the available polls.

## Access and rollout

Access uses the existing organization, company and role permissions. The builder requires workflow read and write access, record read access and workflow creation rights for a new definition. Automated triggers and schedule controls also require workflow instance creation. Purchase approval requires purchase order write access. Warehouse shortfall requires stock quantity read access. Scheduled starts and warehouse follow-ups recheck the publisher's authority. Native jobs retain their module permissions and field restrictions.

Before rollout, generate and release the updated contracts from a production build, update the consumer pin, and apply the release migration catalog through **0041**. The new schedule control table stores pause state and revision separately from immutable published versions.

Run the dedicated `workflow-worker` with its registered service identity, `STDB_WORKFLOW_WORKER_TOKEN` and the private read credential `STDB_SERVER_TOKEN`. Scope the organizations with `LUMIERE_WORKFLOW_WORKER_ORG_IDS`. The default `LUMIERE_WORKFLOW_WORKER_POLL_SECS` is 15. Internal schedules and delays work independently of external dispatch.

Verify in a test company with a draft scheduled for one record. Publish, check that one instance starts, pause and verify that the open task can still complete. Resume, trigger a new run in a later minute, and verify that repeating the request cannot duplicate that run. Retire active automated versions before publishing their replacements.
