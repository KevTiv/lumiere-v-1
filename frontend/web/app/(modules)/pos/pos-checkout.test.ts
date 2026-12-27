import assert from 'node:assert/strict';
import test from 'node:test';
import { tenderBalance } from '@lumiere/erp-shared/pos-tenders';
import {
  checkoutScope,
  checkoutFingerprint,
  finishCheckpoint,
  readCheckpoint,
  saveCheckpoint,
  recoverCart,
} from './pos-recovery';
import {
  canPostPosProduct,
  posCheckoutParams,
  posCheckoutTotals,
  posProductCategoryLabel,
  resolvePosReceipt,
} from './pos-checkout';

const actor = '0123456789abcdef'.repeat(4);
const checkoutKey = 'pos:12c8d6a5-7825-447c-935c-db3d5059f522';
const methods = [
  { id: '5', label: 'Cash', kind: 'cash' },
  { id: '7', label: 'Wallet', kind: 'digitalwallet' },
] as const;
const tenders = [
  { methodId: '5', amount: 5, kind: 'cash' },
  { methodId: '7', amount: 5, kind: 'digitalwallet' },
];
const cart = [
  {
    product: {
      id: '9007199254740993',
      name: 'Product',
      sku: 'sku',
      price: 3.19,
      taxRate: 18,
      category: 'Stock',
      stock: 5,
      imageColor: '',
    },
    quantity: 2,
    discountPct: 0,
    lineTotal: 7.5284,
  },
];

test('checkout builds the typed session, product, tax and tender amounts using exact IDs', () => {
  const scale = 100;
  const { total } = posCheckoutTotals(cart, scale);
  const params = posCheckoutParams({
    sessionId: 99n,
    checkoutKey,
    tenders,
    cart,
    scale,
    products: [{ id: 9007199254740993n, uomId: 42n, taxesId: [7n] }],
  });

  assert.equal(total, 7.53);
  assert.equal(params.sessionId, 99n);
  assert.equal(params.lines[0]?.productId, 9007199254740993n);
  assert.equal(params.lines[0]?.uomId, 42n);
  assert.deepEqual(params.lines[0]?.taxIds, [7n]);
  assert.ok(Math.abs((params.lines[0]?.taxAmount ?? 0) - 1.15) < 0.0001);
  assert.equal(params.payments[0]?.paymentMethodId, 5n);
  assert.equal(params.payments[0]?.amount, 5);
  assert.deepEqual(
    params.payments.map((tender) => tender.transactionId),
    [checkoutKey + ':0', checkoutKey + ':1'],
  );
  assert.equal(params.payments[1]?.paymentMethodId, 7n);
});

test('accept a receipt only for the matching paid order and tender set in the session', () => {
  const input = {
    sessionId: 4n,
    companyId: 5n,
    identity: actor,
    cart,
    total: 7.53,
    amount: 10,
    change: 2.47,
    paymentMethod: 'split' as const,
    checkoutKey,
    tenders: [
      { label: 'Cash', amount: 5 },
      { label: 'Wallet', amount: 5 },
    ],
  };
  const order = {
    id: '9',
    pos_reference: checkoutKey,
    statement_ids: ['23', '25'],
    sessionId: '4',
    companyId: '5',
    userId: { __identity__: actor },
    state: { tag: 'Paid' },
    ticketNumber: 'TICKET-9',
    amountSubtotal: 6.38,
    amountTax: 1.15,
    amountTotal: 7.53,
    amountDiscount: 0,
    amountPaid: 10,
    amountReturn: 2.47,
    dateOrder: { microsSinceUnixEpoch: 1_700_000_000_000_000 },
  };

  const other = { ...order, id: '8', pos_reference: 'another checkout' };
  const receipt = resolvePosReceipt([other, order], input);
  assert.equal(
    resolvePosReceipt([{ ...order, statement_ids: ['9007199254740992', '9007199254740993'] }], input)?.id,
    '9',
  );
  assert.equal(receipt?.orderNumber, 'TICKET-9');
  assert.equal(receipt?.change, 2.47);
  assert.equal(receipt?.paymentMethod, 'split');
  assert.equal(resolvePosReceipt([order, { ...order, id: '10' }], input), null);
  for (const change of [
    { amountPaid: 11 },
    { amountReturn: 0 },
    { companyId: '3' },
    { sessionId: '91' },
    { userId: 'other' },
    { state: 'Draft' },
    { state: { tag: 'Paid', Draft: [] } },
    { state: { paid: [1] } },
    { statement_ids: ['23'] },
    { statement_ids: ['23', '23'] },
    { statement_ids: ['23', '023'] },
    { statement_ids: ['23', '2_3'] },
    { statement_ids: ['23', { some: '23' }] },
    { statement_ids: ['23', 23] },
    { statement_ids: ['23', 0] },
    { statement_ids: ['23', '18446744073709551616'] },
    { statement_ids: ['23', Number.MAX_SAFE_INTEGER + 1] },
    { pos_reference: 'wrong' },
  ])
    assert.equal(resolvePosReceipt([{ ...order, ...change }], input), null);
});

test('cash alone funds change, including zero and two decimal currencies', () => {
  assert.deepEqual(tenderBalance(7.53, 100, methods, tenders), {
    amount: 10,
    change: 2.47,
    remaining: 0,
    external: true,
  });
  assert.equal(tenderBalance(0.3, 100, methods, [{ methodId: '5', amount: 0.1 + 0.2 }])?.remaining, 0);
  assert.equal(tenderBalance(12, 1, methods, tenders)?.remaining, 2);
  assert.equal(tenderBalance(7, 1, methods, tenders)?.change, 3);
  assert.equal(tenderBalance(4, 1, methods, tenders), null);
  assert.equal(tenderBalance(7, 1, methods, [...tenders, ...tenders]), null);
  assert.equal(tenderBalance(7, 1, methods, [{ methodId: '9', amount: 7 }]), null);
  for (const amount of [0.11, 5.0001, NaN, -1, 0, Infinity, Number.MAX_VALUE]) {
    assert.equal(tenderBalance(7, 1, methods, [{ methodId: '5', amount }]), null);
  }
});

test('a lost response survives reload and only an identical payload can replay its checkout key', async () => {
  const values = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: () => null,
    length: 0,
  };
  const scope = checkoutScope(1n, 4097n, actor, 99n);
  const original = {
    sessionId: 99n,
    tenders,
    scale: 100,
    checkoutKey,
    cart,
    products: [{ id: 9007199254740993n, uomId: 42n, taxesId: [7n] }],
  };
  const fingerprint = await checkoutFingerprint(posCheckoutParams(original));
  const pending = {
    key: checkoutKey,
    fingerprint,
    total: 7.53,
    change: 2.47,
    amount: 10,
    currency: 'EUR',
    items: [{ id: '9007199254740993', quantity: 2 }],
    tenders,
  };
  saveCheckpoint(storage, scope, pending);
  assert.throws(() => saveCheckpoint(storage, scope, pending));
  for (const other of [
    checkoutScope(1n, 4098n, actor, 99n),
    checkoutScope(1n, 4097n, actor, 98n),
    checkoutScope(1n, 4097n, 'other', 99n),
    checkoutScope(2n, 4097n, actor, 99n),
  ]) {
    assert.equal(readCheckpoint(storage, other), null);
  }
  const recovered = readCheckpoint(storage, scope);
  assert.ok(recovered);
  const restored = recoverCart(
    recovered,
    cart.map((item) => item.product),
  );
  const replay = { ...original, cart: restored, tenders: recovered.tenders, checkoutKey: recovered.key };
  assert.equal(await checkoutFingerprint(posCheckoutParams(replay)), fingerprint);
  assert.notEqual(
    await checkoutFingerprint(posCheckoutParams({ ...replay, tenders: [...tenders].reverse() })),
    fingerprint,
  );
  finishCheckpoint(storage, scope, 'stale');
  assert.ok(readCheckpoint(storage, scope));
  finishCheckpoint(storage, scope, checkoutKey);
  assert.equal(readCheckpoint(storage, scope), null);
});

test('integrated registers offer only supported stock and service lines before payment', () => {
  const product = { type: 'storable', tracking: 'none', listPrice: 10, taxesId: [2n] };
  assert.ok(canPostPosProduct(product));
  assert.ok(canPostPosProduct({ ...product, type: 'service' }));
  assert.equal(canPostPosProduct({ ...product, tracking: 'lot' }), false);
  assert.equal(canPostPosProduct({ ...product, type: 'unknown' }), false);
  assert.equal(canPostPosProduct({ ...product, taxesId: [2n, 3n] }), false);
  assert.equal(canPostPosProduct({ ...product, listPrice: 0 }), false);
});

test('a posting-aware key survives reload with its explicit mode intact', () => {
  const key = checkoutKey.replace('pos:', 'pos:post:');
  const storage = {
    getItem: () =>
      JSON.stringify({
        key,
        fingerprint: 'f'.repeat(64),
        total: 7.53,
        change: 2.47,
        amount: 10,
        currency: 'EUR',
        items: [{ id: '1', quantity: 2 }],
        tenders,
      }),
    setItem() {},
    removeItem() {},
    clear() {},
    key: () => null,
    length: 1,
  };
  assert.equal(readCheckpoint(storage, 'key')?.key, key);
});

test('POS product category labels resolve category names and fall back instead of showing raw IDs', () => {
  const names = new Map<string, string>([
    ['4', 'Beverages'],
    ['9', 'Bakery'],
  ]);
  assert.equal(posProductCategoryLabel(4n, names), 'Beverages');
  assert.equal(posProductCategoryLabel('9', names), 'Bakery');
  assert.equal(posProductCategoryLabel(99n, names), 'Uncategorized');
  assert.equal(posProductCategoryLabel(null, names), 'Uncategorized');
  assert.equal(posProductCategoryLabel(99n, names, 'Other'), 'Other');
});
