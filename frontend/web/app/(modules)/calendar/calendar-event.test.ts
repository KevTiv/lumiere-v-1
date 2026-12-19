import assert from 'node:assert/strict';
import test from 'node:test';

import { calendarEventCreationDefaults, calendarEventForView, calendarEventHref, calendarReturnHref, eventBoundaryLabel, eventInputValue, eventMicros, eventStatusBar, updateCalendarEventParams, eventStateActions, eventStateParams, eventAttendees, recurrenceParams } from './calendar-event';

const t = (_key: string, options?: Record<string, unknown>) => String(options?.defaultValue ?? _key);

test('new events keep a selected date and refuse invalid date defaults', () => {
  assert.deepEqual(calendarEventCreationDefaults('2026-10-28'), { start: '2026-10-28T09:00', stop: '2026-10-28T10:00' });
  assert.equal(calendarEventCreationDefaults('2026-02-29'), undefined);
});

test('an event links to its own page by id', () => {
  assert.equal(calendarEventHref({ id: 12 }), '/calendar/events/12');
  assert.equal(calendarEventHref({}), undefined);
  assert.equal(calendarEventHref({ id: '12/other' }), undefined);
  const href = calendarEventHref({ id: '9007199254740993' }, '/calendar?tab=events&filter=state%3Aconfirmed');
  const url = new URL(href!, 'https://fixture.invalid');
  assert.equal(url.pathname, '/calendar/events/9007199254740993');
  assert.equal(url.searchParams.get('returnTo'), '/calendar?tab=events&filter=state%3Aconfirmed');
});

test('timestamps read from micros, a bigint or a wrapped cell', () => {
  assert.equal(eventMicros(1_000_000), 1_000_000);
  assert.equal(eventMicros(5n), 5);
  assert.equal(eventMicros({ microsSinceUnixEpoch: 7n }), 7);
  assert.equal(eventMicros(null), 0);
  assert.equal(eventInputValue(Date.UTC(2026, 9, 6, 14, 30) * 1000, 'UTC'), '2026-10-06T14:30');
});

test('the edit form becomes update parameters, or nothing when it is incomplete', () => {
  const params = updateCalendarEventParams({
    name: ' Review ',
    start: '2026-10-06T09:00',
    stop: '2026-10-06T10:00',
    allday: false,
    privacy: 'private',
    location: 'Room 1',
  });

  assert.equal(params?.name, 'Review');
  assert.equal(typeof params?.start, 'bigint');
  assert.equal(params?.privacy, 'private');
  assert.equal(params?.location, 'Room 1');
  assert.equal(params?.description, undefined);
  assert.equal(updateCalendarEventParams({ name: '', start: '2026-10-06T09:00', stop: '2026-10-06T10:00' }), null);
  assert.equal(updateCalendarEventParams({ name: 'x', start: 'nope', stop: '2026-10-06T10:00' }), null);
});

test('status bar runs draft to confirmed, cancelled outside the flow', () => {
  assert.equal(eventStatusBar({ state: 'confirmed' }, t).current, 'confirmed');
  assert.equal(eventStatusBar({ state: { tag: 'draft' } }, t).current, 'draft');
  assert.equal(eventStatusBar({ state: 'cancelled' }, t).terminal?.label, 'Cancelled');
});

test('editing without privacy retains the original visibility or leaves hidden values untouched', () => {
  const form = { name: 'Review', start: '2026-10-06T09:00', stop: '2026-10-06T10:00' };
  assert.equal(updateCalendarEventParams(form, 'confirmed', 'UTC', { privacy: 'private' })?.privacy, 'private');
  assert.equal(updateCalendarEventParams({ ...form, privacy: '' }, 'confirmed', 'UTC', { privacy: 'confidential' })?.privacy, 'confidential');
  assert.equal(updateCalendarEventParams(form)?.privacy, undefined);
  assert.equal(updateCalendarEventParams({ ...form, privacy: 'public' }, 'confirmed', 'UTC', { privacy: 'private' })?.privacy, 'public');
});

test('the edit keeps the given state', () => {
  const form = { name: 'x', start: '2026-10-06T09:00', stop: '2026-10-06T10:00' };

  assert.equal(updateCalendarEventParams(form)?.state, 'confirmed');
  assert.equal(updateCalendarEventParams(form, 'cancelled')?.state, 'cancelled');
});

test('confirm and cancel are offered by state', () => {
  assert.deepEqual(eventStateActions({ state: 'draft' }), { confirm: true, cancel: true });
  assert.deepEqual(eventStateActions({ state: 'confirmed' }), { confirm: false, cancel: true });
  assert.deepEqual(eventStateActions({ state: 'cancelled' }), { confirm: true, cancel: false });
  assert.deepEqual(eventStateParams('cancelled'), { state: 'cancelled' });
});

test('attendees resolve to contact names, else the id', () => {
  const attendees = eventAttendees({ partner_ids: [1n, 2] }, [{ id: 1, display_name: 'Ada' }]);

  assert.deepEqual(attendees, [{ id: '1', label: 'Ada' }, { id: '2', label: '#2' }]);
  assert.deepEqual(eventAttendees({}, []), []);
  assert.deepEqual(eventAttendees({ partnerIds: [null, 0, { some: '9007199254740993' }, '9007199254740993'] }, [
    { id: 9007199254740993n, displayName: { some: 'Ada Lovelace' } },
  ]), [{ id: '9007199254740993', label: 'Ada Lovelace' }]);
});

test('recurrenceParams leaves empty rule text out', () => {
  assert.deepEqual(recurrenceParams({ recurrency: true, rrule: ' FREQ=DAILY ', rruleType: '' }), { recurrency: true, rrule: 'FREQ=DAILY' });
  assert.deepEqual(recurrenceParams({ recurrency: false }), { recurrency: false });
});


test('event edits reject a reversed range and keep the accepted equal-time all-day case', () => {
  assert.equal(updateCalendarEventParams({ name: 'Review', start: '2026-10-06T10:00', stop: '2026-10-06T09:00' }), null);
  const allDay = updateCalendarEventParams({ name: 'Company day', start: '2026-10-06T00:00', stop: '2026-10-06T00:00', allday: true });
  assert.equal(allDay?.allday, true);
  assert.equal(allDay?.start, allDay?.stop);
});

test('calendar projection preserves all-day, wrapped timestamps and cancelled enum state', () => {
  const start = BigInt(Date.UTC(2026, 9, 28, 9) * 1000);
  const projected = calendarEventForView({ id: 7n, name: 'Review', start: { microsSinceUnixEpoch: start }, stop: { microsSinceUnixEpoch: start + 3_600_000_000n }, allday: true, state: { tag: 'Cancelled' }, privacy: 'confidential' });
  assert.equal(projected?.status, 'cancelled');
  assert.equal(projected?.allDay, true);
  assert.equal(projected?.startTime.getTime(), Number(start) / 1000);
  assert.equal(projected?.visibility, 'private');
  assert.equal(calendarEventForView({ id: 8, start: 'invalid', stop: start }), null);
  assert.equal(calendarEventForView({ id: 8, stop: start }), null);
  assert.equal(calendarEventForView({ id: 8, start: false, stop: start }), null);
  assert.equal(eventInputValue(undefined), '');
});

test('editing a local datetime preserves the original instant outside UTC', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Europe/Amsterdam';
  try {
    const instant = Date.UTC(2026, 6, 15, 14, 30);
    const input = eventInputValue(instant * 1000);
    assert.equal(input, '2026-07-15T16:30');
    assert.equal(new Date(input).getTime(), instant);
  } finally {
    process.env.TZ = previousTimezone;
  }
});

test('return navigation accepts calendar state only', () => {
  const source = '/calendar?tab=calendar&calendarView=agenda&calendarDate=2026-10-28&calendarEvent=7';
  assert.equal(calendarReturnHref(source), source);
  assert.equal(calendarReturnHref(source, true), '/calendar?tab=calendar&calendarView=agenda&calendarDate=2026-10-28');
  for (const value of ['https://example.com', '//example.com/calendar', '/calendar/events/7', '/calendar\\evil', null]) {
    assert.equal(calendarReturnHref(value), '/calendar?tab=calendar');
  }
});

test('all-day start and stop show the occupied date in the active zone', () => {
  const event = { allday: true, start: '2026-10-28T04:00:00Z', stop: '2026-10-29T04:00:00Z' };
  assert.equal(eventBoundaryLabel(event, 'start', 'en-US', 'America/New_York'), '10/28/2026');
  assert.equal(eventBoundaryLabel(event, 'stop', 'en-US', 'America/New_York'), '10/28/2026');
  assert.equal(eventBoundaryLabel({ allday: true }, 'stop', 'en-US', 'UTC'), '—');
});

test('calendar projection keeps the saved recurrence and does not enable a disabled rule', () => {
  const record = { id: 12, start: 1_000_000, stop: 2_000_000, rrule: { some: 'FREQ=WEEKLY;BYDAY=MO' } };
  assert.equal(calendarEventForView({ ...record, recurrency: true })?.recurrenceRule, 'FREQ=WEEKLY;BYDAY=MO');
  assert.equal(calendarEventForView({ ...record, recurrency: false })?.isRecurring, false);
});
