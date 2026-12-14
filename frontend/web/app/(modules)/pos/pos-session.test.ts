import assert from 'node:assert/strict';
import test from 'node:test';

import { canManageDrawer, cashDifference, isPosSessionOpen, posHourlySalesHref, posSessionHref, posSessionStatusBar, registerSetup } from './pos-session';

const t = (_key: string, options?: Record<string, unknown>) => String(options?.defaultValue ?? _key);

test('only explicit drawer approvers and admins can manage counts, and both require register write', () => {
  const rule = { id: 'manager', subject: 'manager', effect: 'allow', resource: 'pos_session', action: 'approve' } as const;
  const access = { checkPermission: () => ({ allowed: true, rule }), isAdmin: () => false };
  assert.equal(canManageDrawer(access), true);
  assert.equal(canManageDrawer({ ...access, permissionsReady: false }), false);
  assert.equal(canManageDrawer({ ...access, checkPermission: () => ({ allowed: true }) }), false);
  assert.equal(canManageDrawer({ checkPermission: () => ({ allowed: true }), isAdmin: () => true }), true);
  assert.equal(canManageDrawer({ ...access, checkPermission: resource => ({ allowed: resource !== 'pos_config', rule }) }), false);
});

test('register guidance leads to configuration, activation or a free register', () => {
  const active = { id: '9007199254740993', isActive: true };
  const inactive = { id: '8', isActive: false };
  assert.equal(registerSetup([], []).action, 'createConfig');
  assert.equal(registerSetup([inactive], []).action, 'activateConfig');
  const occupied = { configId: active.id, state: { tag: 'ClosingControl' } };
  assert.equal(registerSetup([active], [occupied]).action, null);
  const free = { id: '9007199254740992', isActive: true };
  assert.deepEqual(registerSetup([active, inactive, free], [occupied]), { action: 'openSession', available: [free] });
  assert.deepEqual(registerSetup([active], [{ ...occupied, state: 'Closed' }]).available, [active]);
});

test('a session links to its own page', () => {
  assert.equal(posSessionHref({ id: 3 }), '/pos/sessions/3');
  assert.equal(posSessionHref({}), undefined);
});

test('the status bar follows the session state through its five stages', () => {
  assert.deepEqual(posSessionStatusBar({ state: 'Opened' }, t).steps.map((s) => s.id), [
    'newsession',
    'openingcontrol',
    'opened',
    'closingcontrol',
    'closed',
  ]);
  assert.equal(posSessionStatusBar({ state: { tag: 'Opened' } }, t).current, 'opened');
  assert.equal(posSessionStatusBar({ state: { tag: 'ClosingControl' } }, t).current, 'closingcontrol');
});

test('only a closed session is no longer open', () => {
  assert.equal(isPosSessionOpen({ state: 'Opened' }), true);
  assert.equal(isPosSessionOpen({ state: { tag: 'ClosingControl' } }), true);
  assert.equal(isPosSessionOpen({ state: 'Closed' }), false);
});

test('the cash difference is counted minus opening, rounded to cents', () => {
  assert.equal(cashDifference({ cashRegisterBalanceStart: 100, cashRegisterBalanceEndReal: 250.456 }), 150.46);
  assert.equal(cashDifference({ cash_register_balance_start: 10, cash_register_balance_end_real: 5 }), -5);
  assert.equal(cashDifference({}), null);
});

test('hourly sales opens the selected session in its order view and requires an exact id', () => {
  assert.equal(posHourlySalesHref('9007199254740993'), '/pos/sessions/9007199254740993?tab=orders&view=hourly');
  for (const id of ['', '0', '3?tab=overview', '1/2', '18446744073709551616']) {
    assert.equal(posHourlySalesHref(id), undefined);
  }
});
