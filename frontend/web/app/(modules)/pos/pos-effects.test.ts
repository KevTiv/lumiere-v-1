import assert from 'node:assert/strict';
import test from 'node:test';

import { drawerSummary, posEffectsReport, sessionReceipts } from './pos-effects';

const scope = { organizationId: 7n, companyId: 4n };
const orderId = '9007199254740993';
const origin = `POS/${orderId}`;
const sale = {
  ...scope,
  id: orderId,
  sessionId: 8n,
  state: { tag: 'Paid' },
  toInvoice: false,
  saleJournal: 15,
  accountMove: { some: 21 },
  pickingId: '23',
  amountReturn: 2000,
  metadata: { some: JSON.stringify({ posEffects: 1, kind: 'sale', stock: 'delivered' }) },
};
const source = { metadata: JSON.stringify({ pos_order_id: orderId }) };
const move = {
  ...scope,
  ...source,
  id: 21n,
  state: { Posted: [] },
  moveType: 'Entry',
  journalId: '15',
  ref: origin,
};
const picking = { ...scope, ...source, id: 23, state: 'done', origin, isReturn: false };
type Row = Record<string, unknown>;

function read(order: Row, moves: Row[] = [move], pickings: Row[] = [picking]) {
  const { receipts } = sessionReceipts([order], scope, 8n);
  return posEffectsReport(receipts, scope, moves, pickings)[0]!;
}

test('matches hot receipt links to scoped completed records without treating change as a refund', () => {
  const row = read(sale);
  assert.equal(row.receipt.id.toString(), orderId);
  assert.equal(row.receipt.kind, 'sale');
  assert.equal(row.posting, 'posted');
  assert.equal(read(sale, [{ ...move, ref: undefined }]).posting, 'posted');
  assert.equal(row.stock, 'delivered');
  assert.equal(row.invoice, 'notRequested');
  assert.equal(row.review, false);
  assert.equal(row.refundEligible, true);
});

test('restricts orders to this organization, company and session, preserving exact identifiers', () => {
  const { receipts } = sessionReceipts(
    [
      sale,
      { ...sale, companyId: 5 },
      { ...sale, organizationId: 5 },
      { ...sale, sessionId: 6 },
      { ...sale, id: Number(orderId) },
      { ...sale, id: 0 },
    ],
    scope,
    8n,
  );
  assert.deepEqual(
    receipts.map((row) => row.id),
    [BigInt(orderId)],
  );
});

test('preserves subsequent refunds in the company even when made in another session', () => {
  const next = { ...sale, id: '9007199254740994', sessionId: 9 };
  const { recent, receipts } = sessionReceipts([next, { ...next, companyId: 23 }, sale], scope, 8n);
  assert.deepEqual(recent, [next, sale]);
  assert.deepEqual(
    receipts.map((row) => row.order),
    [sale],
  );
});

test('legacy cold rows with no links need review without assuming they required stock', () => {
  const row = read({
    organization_id: 7,
    company_id: 4,
    session_id: 8,
    id: 31,
    state: 'Done',
    to_invoice: false,
    account_move: null,
    picking_id: { none: [] },
    metadata: null,
  });
  assert.equal(row.receipt.kind, 'legacy');
  assert.equal(row.posting, 'missing');
  assert.equal(row.stock, 'noLink');
  assert.equal(row.review, true);
  assert.equal(row.refundEligible, false);
  assert.equal(read({ ...sale, accountMove: null, pickingId: null }).stock, 'missing');
  assert.equal(read({ ...sale, accountMove: null }).refundEligible, false);
});

test('a service needs no transfer, while contradictory links are flagged', () => {
  const service = {
    ...sale,
    metadata: JSON.stringify({ posEffects: 1, kind: 'sale', stock: 'not_required' }),
  };
  assert.equal(read({ ...service, pickingId: null }).stock, 'notRequired');
  assert.equal(read({ ...service, pickingId: { none: [] } }).review, false);
  assert.equal(read(service).stock, 'mismatch');
  assert.equal(read({ ...service, pickingId: undefined }).stock, 'unknown');
});

test('unreadable, ambiguous or out-of-scope targets cannot verify a receipt', () => {
  for (const [moves, picks] of [
    [[], []],
    [
      [move, move],
      [picking, picking],
    ],
    [[{ ...move, companyId: 3n }], [{ ...picking, organizationId: 8n }]],
    [[{ ...move, ref: undefined, metadata: undefined }], [{ ...picking, origin: undefined }]],
  ] as const) {
    const row = read(sale, [...moves], [...picks]);
    assert.equal(row.posting, 'unknown');
    assert.equal(row.stock, 'unknown');
    assert.equal(row.review, true);
  }
  assert.equal(read({ ...sale, accountMove: Number(orderId) }).posting, 'unknown');
});

test('checks source reference, journal and transfer direction in addition to linked IDs', () => {
  const row = read(sale, [{ ...move, ref: 'POS/2' }], [{ ...picking, origin: 'POS/2' }]);
  assert.equal(row.posting, 'mismatch');
  assert.equal(row.stock, 'mismatch');
  assert.equal(row.refundEligible, false);
  assert.equal(read(sale, [{ ...move, journalId: 16 }]).posting, 'mismatch');
  assert.equal(read(sale, [{ ...move, metadata: '{"pos_order_id":1}' }]).posting, 'mismatch');
  assert.equal(read(sale, [move], [{ ...picking, metadata: '{"pos_order_id":1}' }]).stock, 'mismatch');
  assert.equal(read(sale, [move], [{ ...picking, isReturn: true }]).stock, 'mismatch');
});

test('a draft posting and assigned transfer remain incomplete', () => {
  const row = read(sale, [{ ...move, state: 'Draft' }], [{ ...picking, state: 'assigned' }]);
  assert.equal(row.posting, 'incomplete');
  assert.equal(row.stock, 'incomplete');
  assert.equal(row.review, true);
});

test('a requested invoice still needs review after a journal entry, even on a legacy receipt', () => {
  const row = read({ ...sale, toInvoice: true });
  assert.equal(row.invoice, 'unresolved');
  assert.equal(row.refundEligible, false);
  const old = { ...sale, state: 'Invoiced', metadata: null };
  assert.equal(read(old).invoice, 'unresolved');
  assert.equal(read(old, [{ ...move, moveType: 'OutInvoice' }]).invoice, 'issued');
});

test('refunds require a matching original, reversal and incoming stock', () => {
  const metadata = JSON.stringify({
    posEffects: 1,
    kind: 'refund',
    stock: 'restocked',
    originalOrderId: '5',
  });
  const reversal = { ...move, metadata: JSON.stringify({ pos_order_id: orderId, reverses_pos_order_id: 5 }) };
  const incoming = { ...picking, isReturn: true };
  const refund = { ...sale, metadata };
  const row = read(refund, [reversal], [incoming]);
  assert.equal(row.stock, 'restocked');
  assert.equal(row.receipt.originalId, 5n);
  assert.equal(row.review, false);
  assert.equal(row.refundEligible, false);
  assert.equal(read(refund, [reversal]).stock, 'mismatch');
  assert.equal(
    read(refund, [{ ...move, metadata: JSON.stringify({ pos_order_id: orderId, reverses_pos_order_id: 1 }) }])
      .posting,
    'mismatch',
  );
});

test('malformed or unsupported metadata cannot mark a receipt complete or offer a refund', () => {
  for (const metadata of ['{', '{"posEffects":2}', '{"posEffects":1,"kind":"refund","stock":"restocked"}']) {
    const row = read({ ...sale, metadata });
    assert.equal(row.receipt.kind, 'unknown');
    assert.equal(row.review, true);
    assert.equal(row.refundEligible, false);
  }
});

test('a cancelled receipt without effects does not report missing links', () => {
  const row = read({ ...sale, state: 'Cancelled', accountMove: null, pickingId: null });
  assert.equal(row.review, false);
  assert.equal(row.refundEligible, false);
});

const drawer = {
  state: 'Closed',
  cashRegisterBalanceStart: 20000,
  cashRegisterTotalEntryEncoding: 10000,
  cashRegisterBalanceEndReal: 29000,
};
const details = {
  drawerVersion: 1,
  expectedBalance: 30000,
  variance: -1000,
  methods: [
    { methodId: '3', net: 10000 },
    { methodId: orderId, net: 18000 },
  ],
};

test('the open drawer uses net cash without presenting the default count or variance', () => {
  assert.deepEqual(
    drawerSummary({
      ...drawer,
      state: 'Opened',
      cashRegisterBalanceEndReal: 0,
      cashRegisterTotalEntryEncoding: 12000,
      metadata: '{"drawerVersion":1}',
    }),
    { status: 'open', expected: 32000 },
  );
});

test('shows saved net methods and a 1,000 shortage after a cash refund with wallet tender', () => {
  assert.deepEqual(drawerSummary({ ...drawer, metadata: { some: JSON.stringify(details) } }), {
    status: 'closed',
    expected: 30000,
    variance: -1000,
    methods: [
      { methodId: 3n, net: 10000 },
      { methodId: BigInt(orderId), net: 18000 },
    ],
  });
});

test('does not infer cash from historical sales or a damaged close snapshot', () => {
  assert.deepEqual(drawerSummary({ ...drawer, metadata: null }), { status: 'legacy' });
  assert.deepEqual(drawerSummary(drawer), { status: 'unknown' });
  for (const change of [
    { drawerVersion: 2 },
    { variance: 1000 },
    { expectedBalance: 48000 },
    { methods: null },
    { methods: [] },
    { methods: details.methods.concat(details.methods) },
    { methods: [{ methodId: 1, net: null }] },
  ]) {
    assert.deepEqual(drawerSummary({ ...drawer, metadata: JSON.stringify({ ...details, ...change }) }), {
      status: 'unknown',
    });
  }
});

test('allows decimal reconciliation noise and signed refund totals', () => {
  const row = {
    state: 'Closed',
    cashRegisterBalanceStart: 2.3,
    cashRegisterTotalEntryEncoding: -1.7,
    cashRegisterBalanceEndReal: 0.6,
    metadata: JSON.stringify({
      drawerVersion: 1,
      expectedBalance: 0.6,
      variance: 0,
      methods: [{ methodId: '4', net: -1.7 }],
    }),
  };
  assert.deepEqual(drawerSummary(row), {
    status: 'closed',
    expected: 0.6,
    variance: 0,
    methods: [{ methodId: 4n, net: -1.7 }],
  });
});
