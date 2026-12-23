import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeHelpdeskTicketRow, ticketIsClosable, ticketIsReopenable } from '../../../lib/helpdesk-display';
import { isSlaBreached, ticketKpis } from './ticket-kpis';

const t = (_key: string, options?: Record<string, unknown>) => String(options?.defaultValue ?? _key);
const now = new Date(2026, 9, 15, 12);
const past = { microsSinceUnixEpoch: BigInt(new Date(2026, 9, 1).getTime()) * 1000n };
const future = { microsSinceUnixEpoch: BigInt(new Date(2026, 10, 20).getTime()) * 1000n };
const ctx = { t, now, currencyCodeById: new Map([['1', 'USD'], ['2', 'EUR']]) };
const tile = (tiles: ReturnType<typeof ticketKpis>, key: string) => tiles.find((k) => k.key === key)!;

const rows = [
  { id: 1, state: { tag: 'New' }, slaDeadline: past, slaReached: false },
  { id: 2, state: { tag: 'InProgress' }, slaDeadline: future, slaReached: false },
  { id: 3, state: { tag: 'OnHold' }, slaDeadline: past, slaReached: true },
  { id: 4, state: { tag: 'Closed' }, slaDeadline: past, slaReached: false },
  { id: 5, state: { tag: 'Cancelled' } },
  { id: 6, state: { tag: 'New' } },
];
const ids = (key: string) => rows.filter(tile(ticketKpis(rows, ctx), key).matches!).map((r) => r.id);

test('open tickets exclude closed and cancelled ones', () => {
  assert.deepEqual(ids('open'), [1, 2, 3, 6]);
});

test('the SLA tile and filter retain overdue open tickets after the scheduler runs', () => {
  assert.deepEqual(ids('slaBreached'), [1, 3]);
  assert.equal(tile(ticketKpis(rows, ctx), 'slaBreached').value, 2);
});

test('count a reached deadline or recorded breach only on open tickets', () => {
  assert.equal(isSlaBreached({ state: 'New', sla_deadline: now, sla_reached: false }, now), true);
  assert.equal(isSlaBreached({ state: 'New', sla_reached: true }, now), true);
  assert.equal(isSlaBreached({ state: 'New', sla_reached: 'false' }, now), false);
  for (const state of ['Closed', 'Cancelled', 'Unknown']) {
    assert.equal(isSlaBreached({ state, sla_reached: true, sla_deadline: past }, now), false);
  }
});

test('tickets retain legacy priority keys and require a known state for actions', () => {
  assert.deepEqual(normalizeHelpdeskTicketRow({ state: { tag: 'InProgress' }, priority: { high: [] } }), {
    state: 'InProgress', priority: 'high',
  });
  assert.equal(ticketIsClosable({ state: { on_hold: [] } }), true);
  assert.equal(ticketIsReopenable({ state: { tag: 'Closed' } }), true);
  for (const state of [null, 'Future', { tag: 'New', Closed: [] }, { Closed: [1] }]) {
    assert.equal(ticketIsClosable({ state }), false);
    assert.equal(ticketIsReopenable({ state }), false);
  }
});
