import assert from 'node:assert/strict';
import test from 'node:test';
import { AmbiguousOperationEffectError } from './operation-effect';
import {
  canCountDrawer,
  canReviewDrawer,
  cashVarianceLimit,
  drawerDecision,
  drawerVariance,
  matchesDrawerChange,
  type DrawerChange,
  type DrawerDecision,
} from './pos-drawer';

const scope = { organizationId: 7n, companyId: 9n };
const cashier = 'a'.repeat(64);
const manager = 'b'.repeat(64);
const configId = 9007199254740993n;
const sessionId = 9007199254740995n;
const config = {
  ...scope,
  id: String(configId),
  moduleAccount: true,
  updateStockQuantities: 'real_time',
  currencyId: '23',
  metadata: JSON.stringify({ posEffects: 1, cashVarianceLimit: 500, cashVarianceCurrencyId: '23' }),
};
const open = {
  id: String(sessionId),
  organizationId: 7,
  configId: String(configId),
  userId: { __identity__: cashier },
  state: { tag: 'Opened' },
  cashRegisterBalanceStart: 20000,
  cashRegisterTotalEntryEncoding: 10000,
  cashRegisterBalanceEndReal: 0,
  orderCount: 2,
};
const pending: DrawerDecision = {
  requestId: '62504db9-bccd-4d3e-843c-83418a2e369e',
  status: 'pending',
  limit: 500,
  counted: 29000,
  expected: 30000,
  variance: -1000,
  requestedBy: cashier,
  reason: 'Cash difference',
};
const request = { kind: 'request', configId, sessionId, orderCount: 2, decision: pending } as const;
const review = {
  kind: 'review',
  configId,
  sessionId,
  pending,
  actor: manager,
  approve: true,
  reason: '',
} as const;
function snapshot(change: Partial<DrawerDecision> = {}) {
  const drawerClose = { ...pending, ...change };
  const state =
    drawerClose.status === 'pending'
      ? 'ClosingControl'
      : drawerClose.status === 'rejected'
        ? 'Opened'
        : 'Closed';
  return {
    ...open,
    state,
    cashRegisterBalanceEndReal: state === 'Closed' ? drawerClose.counted : 0,
    metadata: {
      some: JSON.stringify({
        drawerVersion: 1,
        drawerClose: { ...drawerClose, orderCount: open.orderCount },
      }),
    },
  };
}
const matches = (change: DrawerChange, row: Record<string, unknown>, stage: 'before' | 'after') =>
  matchesDrawerChange([config], [row], scope, change, stage);

test('only integrated registers use the threshold, defaulting to zero', () => {
  assert.equal(cashVarianceLimit(config), 500);
  assert.equal(cashVarianceLimit({ ...config, metadata: '{"posEffects":1}' }), 0);
  assert.equal(cashVarianceLimit({ ...config, moduleAccount: false, metadata: null }), undefined);
  assert.equal(cashVarianceLimit({ ...config, metadata: null, updateStockQuantities: 'manual' }), undefined);
  assert.equal(cashVarianceLimit({ ...config, metadata: null }), null);
  assert.equal(cashVarianceLimit({ ...config, currencyId: '24' }), null);
  assert.equal(cashVarianceLimit({ ...config, metadata: '{"posEffects":1,"cashVarianceLimit":-1}' }), null);
});

test('exact limit is inclusive, every nonzero variance requires a reason', () => {
  assert.deepEqual(drawerVariance(124.99, 100 + 24.99, 0), {
    variance: 0,
    needsReview: false,
    needsReason: false,
  });
  assert.deepEqual(drawerVariance(100.01, 100, 0.01), {
    variance: 0.01,
    needsReview: false,
    needsReason: true,
  });
  assert.equal(drawerVariance(99500, 100000, 500).needsReview, false);
  assert.equal(drawerVariance(99499, 100000, 500).needsReview, true);
  assert.equal(drawerVariance(100501, 100000, 500).needsReview, true);
});

test('a count locks sales and another count until an independent reviewer decides', () => {
  assert.equal(canCountDrawer(open, config), true);
  assert.equal(canCountDrawer(snapshot(), config), false);
  assert.equal(canCountDrawer({ ...snapshot(), state: 'Opened' }, config), false);
  assert.equal(drawerDecision({ ...snapshot(), metadata: { drawerClose: pending } }), null);
  assert.equal(drawerDecision({ ...snapshot(), orderCount: 3 }), null);
  assert.equal(canCountDrawer({ ...open, state: 'ClosingControl' }, config), false);
  assert.equal(canCountDrawer({ ...open, state: 'ClosingControl' }, { moduleAccount: false }), true);
  assert.equal(canReviewDrawer(pending, `0x${cashier.toUpperCase()}`), false);
  assert.equal(canReviewDrawer(pending, ''), false);
  assert.equal(canReviewDrawer(pending, manager), true);
});

test('refuses a stale or unjustified count before sending it', () => {
  assert.equal(matches(request, open, 'before'), true);
  for (const change of [
    { userId: manager },
    { orderCount: 3 },
    { cashRegisterTotalEntryEncoding: 0 },
    { configId: 1 },
    { organizationId: 1 },
  ]) {
    assert.equal(matches(request, { ...open, ...change }, 'before'), false);
  }
  for (const reason of ['', ' ', 'x'.repeat(501)]) {
    assert.equal(matches({ ...request, decision: { ...pending, reason } }, open, 'before'), false);
  }
  assert.equal(matches(request, snapshot(), 'before'), false);
  assert.equal(matchesDrawerChange([{ ...config, companyId: 3 }], [open], scope, request, 'before'), false);
});

test('confirms only the intended drawer request and status after a lost response', () => {
  assert.equal(matches(request, snapshot(), 'after'), true);
  assert.equal(matches(request, open, 'after'), false);
  assert.equal(
    matches(request, snapshot({ requestId: '75604db9-bccd-4d3e-843c-83418a2e369e' }), 'after'),
    false,
  );
  assert.equal(matches(request, snapshot({ counted: 28000, variance: -2000 }), 'after'), false);
  assert.equal(matches(request, snapshot({ reason: 'Something else' }), 'after'), false);
  assert.equal(matches(request, { ...snapshot(), orderCount: 3 }, 'after'), false);
  assert.throws(
    () => matchesDrawerChange([config], [snapshot(), snapshot()], scope, request, 'after'),
    AmbiguousOperationEffectError,
  );
});

test('balanced or within-limit counts close directly and reconcile the actual drawer count', () => {
  for (const variance of [0, -500, 500]) {
    const decision: DrawerDecision = {
      ...pending,
      status: 'closed',
      counted: 30000 + variance,
      variance,
      reason: variance ? 'Checked' : '',
    };
    const change = { ...request, decision };
    assert.equal(matches(change, open, 'before'), true);
    assert.equal(matches(change, snapshot(decision), 'after'), true);
    assert.equal(matches(change, { ...snapshot(decision), cashRegisterBalanceEndReal: 0 }, 'after'), false);
  }
});

test('approval is bound to the exact pending count and manager', () => {
  const approved = snapshot({ status: 'approved', reviewedBy: manager, reviewReason: '' });
  assert.equal(matches(review, snapshot(), 'before'), true);
  assert.equal(matches({ ...review, actor: cashier }, snapshot(), 'before'), false);
  assert.equal(matches(review, snapshot({ reason: 'Changed' }), 'before'), false);
  assert.equal(matches(review, { ...snapshot(), orderCount: 3 }, 'before'), false);
  assert.equal(matches(review, { ...snapshot(), cashRegisterTotalEntryEncoding: 1 }, 'before'), false);
  assert.equal(matches(review, approved, 'before'), false);
  assert.equal(matches(review, approved, 'after'), true);
  assert.equal(matches(review, snapshot({ status: 'approved', reviewedBy: 'c'.repeat(64) }), 'after'), false);
  assert.equal(drawerDecision(snapshot({ status: 'approved', reviewedBy: cashier })), null);
  assert.equal(drawerDecision(snapshot({ status: 'closed' })), null);
});

test('a rejection needs an explanation, reopens and requires a fresh count and request ID', () => {
  const rejected = snapshot({ status: 'rejected', reviewedBy: manager, reviewReason: 'Recount coins' });
  const reject = { ...review, approve: false, reason: 'Recount coins' };
  assert.equal(matches({ ...reject, reason: '' }, snapshot(), 'before'), false);
  assert.equal(matches(reject, snapshot(), 'before'), true);
  assert.equal(matches(reject, rejected, 'after'), true);
  assert.equal(canCountDrawer(rejected, config), true);
  assert.equal(matches(request, rejected, 'before'), false);
  assert.equal(matches({ ...request, previousId: pending.requestId }, rejected, 'before'), false);
  assert.equal(
    matches(
      {
        ...request,
        previousId: pending.requestId,
        decision: { ...pending, requestId: '75604db9-bccd-4d3e-843c-83418a2e369e' },
      },
      rejected,
      'before',
    ),
    true,
  );
});

test('only a current register without active sessions accepts a threshold edit', () => {
  const edit = { kind: 'limit', configId, previous: 500, limit: 0 } as const;
  assert.equal(matchesDrawerChange([config], [], scope, edit, 'before'), true);
  assert.equal(matches(edit, open, 'before'), false);
  assert.equal(matches(edit, snapshot(), 'before'), false);
  assert.equal(matchesDrawerChange([config], [], scope, { ...edit, previous: 300 }, 'before'), false);
  assert.equal(matchesDrawerChange([config], [], scope, edit, 'after'), false);
  assert.equal(
    matchesDrawerChange(
      [{ ...config, metadata: '{"posEffects":1,"cashVarianceLimit":0}' }],
      [],
      scope,
      edit,
      'after',
    ),
    true,
  );
});
