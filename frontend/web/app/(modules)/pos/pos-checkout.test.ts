import assert from 'node:assert/strict';
import test from 'node:test';
import { posCheckoutParams, posCheckoutTotals, resolvePosReceipt } from './pos-checkout';

const actor = '0123456789abcdef'.repeat(4);
const cart = [{
  product: { id: '9007199254740993', name: 'Product', sku: 'sku', price: 3.19, taxRate: 18, category: 'Stock', stock: 5, imageColor: '' },
  quantity: 2,
  discountPct: 0,
  lineTotal: 7.5284,
}];

test('checkout builds the typed session, product, tax and tender amounts using exact IDs', () => {
  const scale = 100;
  const { total } = posCheckoutTotals(cart, scale);
  const params = posCheckoutParams({
    sessionId: 99n,
    methodId: 5n,
    amount: 10,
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
  assert.equal(params.payments[0]?.amount, 10);
});

test('accept a receipt only for the unique newly persisted paid order in the session', () => {
  const input = { sessionId: 4n, companyId: 5n, identity: actor, cart, total: 7.53, amount: 10, cash: true };
  const order = {
    id: '9',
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

  const receipt = resolvePosReceipt([order], new Set(['9']), input);
  assert.equal(receipt?.orderNumber, 'TICKET-9');
  assert.equal(receipt?.change, 2.47);
  assert.equal(resolvePosReceipt([order], new Set(['9', '10']), input), null);
  assert.equal(resolvePosReceipt([{ ...order, amountPaid: 11 }], new Set(['9']), input), null);
  assert.equal(resolvePosReceipt([{ ...order, companyId: '3' }], new Set(['9']), input), null);
});
