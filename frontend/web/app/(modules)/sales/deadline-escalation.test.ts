import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildEscalationDedupKey,
  evaluateDeadlineWatchlist,
  formatUtcMsInTimezone,
  isValidEscalationTimezone,
  parseFixedOffsetMinutes,
  parseOrderDeadlineEscalation,
} from './deadline-escalation';

test('validates IANA timezones and fixed offsets without naive-local bugs', () => {
  assert.equal(isValidEscalationTimezone('UTC'), true);
  assert.equal(isValidEscalationTimezone('Africa/Kigali'), true);
  assert.equal(isValidEscalationTimezone('America/New_York'), true);
  assert.equal(isValidEscalationTimezone('+02:00'), true);
  assert.equal(isValidEscalationTimezone('-05:00'), true);
  assert.equal(isValidEscalationTimezone('UTC+2'), true);
  assert.equal(isValidEscalationTimezone('Mars/Olympus_Mons'), false);
  assert.equal(isValidEscalationTimezone('+25:00'), false);

  assert.equal(parseFixedOffsetMinutes('+02:00'), 120);
  assert.equal(parseFixedOffsetMinutes('-05:30'), -330);
  assert.equal(parseFixedOffsetMinutes('Z'), 0);

  const utcInstant = Date.parse('2026-05-15T15:00:00Z');
  assert.equal(formatUtcMsInTimezone(utcInstant, '+02:00'), '2026-05-15T17:00:00+02:00');
  assert.match(formatUtcMsInTimezone(utcInstant, 'Africa/Kigali'), /2026-05-15 17:00:00/);
  assert.match(formatUtcMsInTimezone(utcInstant, 'America/New_York'), /2026-05-15 11:00:00/);
});

test('parses persisted Rust escalation state with notification receipt and resolution history', () => {
  const cutoffMs = Date.parse('2026-06-10T15:00:00Z');
  const cutoffMicros = cutoffMs * 1000;
  const dedupKey = buildEscalationDedupKey('1', '10', '701', cutoffMicros, 1);
  assert.equal(dedupKey, `sales-sla:1:10:701:${cutoffMicros}:L1`);

  const metadata = JSON.stringify({
    deadline_escalation: {
      schema_version: 1,
      organization_id: 1,
      company_id: 10,
      order_id: 701,
      order_reference: 'SO/2026/0701',
      policy: {
        owner_id: 'manager:ops',
        owner_label: 'Ops Manager',
        timezone: 'Africa/Kigali',
        cutoff_local: '2026-06-10T17:00:00+02:00',
        cutoff_utc_micros: cutoffMicros,
        escalation_level: 1,
        notification_channel: 'in_app',
      },
      status: 'resolved',
      dedup_key: dedupKey,
      escalated_at_utc_micros: cutoffMicros,
      suppressed_at_utc_micros: null,
      resolved_at_utc_micros: (cutoffMs + 3_600_000) * 1000,
      notification: {
        dedup_key: dedupKey,
        order_id: 701,
        order_reference: 'SO/2026/0701',
        recipient_owner_id: 'owner:1',
        channel: 'in_app',
        subject: '[SLA Escalation L1] Sales order SO/2026/0701 missed deadline',
        body: 'Escalated once.',
        timezone: 'Africa/Kigali',
        cutoff_local: '2026-06-10T17:00:00+02:00',
        cutoff_utc_micros: cutoffMicros,
        evaluated_at_utc_micros: cutoffMicros,
        dispatched_at_utc_micros: cutoffMicros,
        status: 'dispatched',
        attempt_count: 1,
        delivery_ref: 'mail_message:42',
      },
      history: [
        {
          seq: 1,
          at_utc_micros: (cutoffMs - 3_600_000) * 1000,
          at_local: '2026-06-10T16:00:00+02:00',
          from_status: 'scheduled',
          to_status: 'scheduled',
          actor: 'system',
          owner_id: 'owner:1',
          reason: 'Deadline armed',
          dedup_key: null,
        },
        {
          seq: 2,
          at_utc_micros: cutoffMicros,
          at_local: '2026-06-10T17:00:00+02:00',
          from_status: 'scheduled',
          to_status: 'escalated',
          actor: 'worker-a',
          owner_id: 'owner:1',
          reason: 'Deadline breached',
          dedup_key: dedupKey,
        },
        {
          seq: 3,
          at_utc_micros: (cutoffMs + 1_800_000) * 1000,
          at_local: '2026-06-10T17:30:00+02:00',
          from_status: 'escalated',
          to_status: 'acknowledged',
          actor: 'owner:1',
          owner_id: 'owner:1',
          reason: 'Investigating',
          dedup_key: dedupKey,
        },
        {
          seq: 4,
          at_utc_micros: (cutoffMs + 3_600_000) * 1000,
          at_local: '2026-06-10T18:00:00+02:00',
          from_status: 'acknowledged',
          to_status: 'resolved',
          actor: 'manager:ops',
          owner_id: 'manager:ops',
          reason: 'Shipped',
          dedup_key: dedupKey,
        },
      ],
    },
  });

  const view = parseOrderDeadlineEscalation(
    { id: '701', reference: 'SO/2026/0701', state: 'Done', metadata },
    cutoffMs + 7_200_000,
  );
  assert.ok(view);
  assert.equal(view.source, 'persisted');
  assert.equal(view.status, 'resolved');
  assert.equal(view.severity, 'resolved');
  assert.equal(view.notification?.deliveryRef, 'mail_message:42');
  assert.deepEqual(
    view.history.map((h) => h.toStatus),
    ['scheduled', 'escalated', 'acknowledged', 'resolved'],
  );
});

test('early completed or cancelled orders are suppressed even when evaluated after cutoff', () => {
  const cutoffMs = Date.parse('2026-06-10T15:00:00Z');
  const afterCutoffMs = Date.parse('2026-06-10T18:00:00Z');

  const watchlist = evaluateDeadlineWatchlist(
    [
      {
        id: '10',
        reference: 'SO/DONE',
        state: 'Done',
        ownerId: 'alice',
        commitmentDateMs: cutoffMs,
      },
      {
        id: '11',
        reference: 'SO/CANCEL',
        state: 'Cancelled',
        ownerId: 'bob',
        commitmentDateMs: cutoffMs,
      },
      {
        id: '12',
        reference: 'SO/OPEN-OVERDUE',
        state: 'Sale',
        ownerId: 'carol',
        commitmentDateMs: cutoffMs,
      },
    ],
    afterCutoffMs,
  );

  assert.deepEqual(
    watchlist.map((item) => [item.orderId, item.status, item.severity, item.isOverdue]),
    [
      ['12', 'scheduled', 'overdue_pending', true],
      ['10', 'suppressed', 'suppressed', false],
      ['11', 'suppressed', 'suppressed', false],
    ],
  );
});
