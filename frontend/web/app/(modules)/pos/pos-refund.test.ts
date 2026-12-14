import assert from 'node:assert/strict';
import test from 'node:test';
import { refundDraft, refundParams, refundSource, verifiedPosting } from './pos-refund';
import { resolvePosReceipt } from './pos-checkout';
import { checkoutFingerprint } from './pos-recovery';

const scope = { organizationId: 1n, companyId: 2n, configId: 3n };
const now = 1_899_000_000_000;
const item = {
  id: '9007199254740993',
  productId: '4',
  priceUnit: 3,
  uomId: '5',
  taxIds: ['6'],
  quantity: 3,
  grossMinor: 1000,
  taxMinor: 100,
  originalLineId: null,
};
const snapshot = {
  posEffects: 1,
  currencyId: '7',
  decimals: 2,
  kind: 'sale',
  originalOrderId: null,
  stock: 'delivered',
  items: [item],
  payments: [
    { methodId: '8', netMinor: 400 },
    { methodId: '9', netMinor: 600 },
  ],
};
const sale = {
  ...scope,
  id: '11',
  sessionId: '10',
  state: { tag: 'Paid' },
  accountMove: { some: '12' },
  pickingId: '13',
  toInvoice: false,
  amountTotal: 10,
  coldEligibleAt: { microsSinceUnixEpoch: 1_900_000_000_000_000 },
  metadata: { some: JSON.stringify(snapshot) },
};
const returned = {
  ...snapshot,
  kind: 'refund',
  stock: 'restocked',
  originalOrderId: '11',
  items: [{ ...item, id: '14', originalLineId: item.id, quantity: -1, grossMinor: -333, taxMinor: -33 }],
  payments: [{ methodId: '8', netMinor: -333 }],
};
const refund = {
  ...sale,
  id: '16',
  sessionId: '15',
  accountMove: '17',
  pickingId: '18',
  amountTotal: -3.33,
  metadata: JSON.stringify(returned),
};

test('a later session returns only the remaining units and original net tenders, including the rounding residual', async () => {
  const source = refundSource(sale, [refund, sale], scope, now);
  assert.ok(source);
  const draft = refundDraft(source, { [item.id]: 2 });
  assert.ok(draft);
  assert.equal(draft.total, 6.67);
  assert.deepEqual(draft.payouts, [
    { methodId: '8', amount: 0.67 },
    { methodId: '9', amount: 6 },
  ]);
  const params = refundParams(draft, 19n, 'pos:test');
  assert.equal(params.lines[0]?.refundedOrderlineId, 9007199254740993n);
  assert.equal(params.lines[0]?.qty, -2);
  assert.equal(params.lines[0]?.taxAmount, -0.67);
  assert.deepEqual(
    params.payments.map((p) => [p.amount, p.transactionId]),
    [
      [-0.67, 'pos:test:0'],
      [-6, 'pos:test:1'],
    ],
  );
  assert.equal(await checkoutFingerprint(params), await checkoutFingerprint(refundParams(draft, 19n, 'pos:test')));
  assert.notEqual(
    await checkoutFingerprint(params),
    await checkoutFingerprint(refundParams(draft, 20n, 'pos:test')),
  );
  for (const qty of [3, 0, -1, 0.5, NaN]) assert.equal(refundDraft(source, { [item.id]: qty }), null);
  const next = refundDraft(source, { [item.id]: 1 });
  assert.equal(next?.total, 3.34);
  assert.equal(next?.lines[0]?.taxAmount, -0.34);
});

test('rejects a missing original, expired sale, wrong tenant, unbalanced refund, invalid lineage or tender overrun', () => {
  assert.equal(refundSource(sale, [refund], scope, now), null);
  assert.equal(refundSource(sale, [sale], scope, 1_900_000_000_000), null);
  assert.equal(refundSource(sale, [sale], { ...scope, organizationId: 2n }, now), null);
  assert.equal(refundSource(sale, [{ ...refund, companyId: 4n }, sale], scope, now)?.items[0]?.returned, 0);
  for (const change of [
    { metadata: '{' },
    { state: 'Cancelled' },
    { amountTotal: -3.32 },
    { accountMove: null },
    { metadata: JSON.stringify({ ...returned, items: [{ ...returned.items[0], originalLineId: '4' }] }) },
    { metadata: JSON.stringify({ ...returned, payments: [{ methodId: '1', netMinor: -333 }] }) },
  ])
    assert.equal(refundSource(sale, [{ ...refund, ...change }, sale], scope, now), null);
  const smaller = {
    ...sale,
    metadata: JSON.stringify({
      ...snapshot,
      payments: [
        { methodId: '8', netMinor: 100 },
        { methodId: '9', netMinor: 900 },
      ],
    }),
  };
  assert.equal(refundSource(smaller, [refund, smaller], scope, now), null);
});

test('posting readback requires the exact source, journal, stock direction and explicit service exemption', () => {
  assert.equal(verifiedPosting(sale), true);
  assert.equal(verifiedPosting(refund, 11n), true);
  assert.equal(verifiedPosting(refund, 15n), false);
  assert.equal(verifiedPosting(refund), false);
  for (const change of [
    { pickingId: null },
    { toInvoice: true },
    { accountMove: 2 ** 53 },
    { accountMove: '0' },
    { metadata: JSON.stringify({ ...snapshot, stock: 'restocked' }) },
  ])
    assert.equal(verifiedPosting({ ...sale, ...change }), false);
  const service = { ...sale, metadata: JSON.stringify({ ...snapshot, stock: 'not_required' }) };
  assert.equal(verifiedPosting(service), false);
  assert.equal(verifiedPosting({ ...service, pickingId: undefined }), false);
  assert.equal(verifiedPosting({ ...service, pickingId: { none: [] } }), true);
  assert.equal(verifiedPosting({ ...service, pickingId: null }), true);
});

test('an order matching a recovery key cannot clear a pending return without matching posting links', () => {
  const input = {
    sessionId: 15n,
    companyId: 2n,
    identity: 'abc',
    checkoutKey: 'pos:test',
    amount: -3.33,
    total: -3.33,
    change: 0,
    cart: [],
    paymentMethod: 'split' as const,
    tenders: [{ label: 'Cash', amount: -3.33 }],
    posting: { originalId: 11n },
  };
  const row = {
    ...refund,
    pos_reference: { some: 'pos:test' },
    user_id: 'abc',
    amount_paid: -3.33,
    amount_return: 0,
    statement_ids: ['22'],
    date_order: { microsSinceUnixEpoch: now * 1000 },
  };
  assert.ok(resolvePosReceipt([row], input));
  assert.equal(resolvePosReceipt([{ ...row, accountMove: undefined }], input), null);
  assert.equal(resolvePosReceipt([row], { ...input, posting: { originalId: 12n } }), null);
});

test('malformed payment states cannot authorize a refund', () => {
  for (const state of ['Pa-id', { tag: 'Paid', Draft: [] }, { paid: [1] }]) {
    assert.equal(refundSource({ ...sale, state }, [sale], scope, now), null);
    assert.equal(refundSource(sale, [{ ...refund, state }, sale], scope, now), null);
  }
});
