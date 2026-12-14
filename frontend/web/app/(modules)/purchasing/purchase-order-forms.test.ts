import assert from 'node:assert/strict';
import test from 'node:test';

import {
  billTaxOptions,
  canAddPurchaseOrderLine,
  canEditPurchaseOrder,
  canInvoicePurchaseOrderLine,
  canLockPurchaseOrder,
  canUnlockPurchaseOrder,
  linesOfOrder,
  purchaseOrderHeaderDefaults,
  purchaseOrderLineEditDefaults,
  selectedRfqCurrencyId,
  toReceiveLineInput,
  toUpdatePurchaseOrderHeaderArgs,
} from './purchase-order-forms';

const order = (state: string, extra: Record<string, unknown> = {}) => ({ id: 7n, state: { tag: state }, ...extra });

test('only an unlocked draft can have its header and lines edited', () => {
  assert.equal(canEditPurchaseOrder(order('Draft')), true);
  assert.equal(canEditPurchaseOrder(order('Draft', { isLocked: true })), false);
  assert.equal(canEditPurchaseOrder(order('Purchase')), false);
  assert.equal(canAddPurchaseOrderLine(order('Draft', { isLocked: true })), true);
  assert.equal(canAddPurchaseOrderLine(order('Sent')), false);
});

test('bill tax choices require canonical supported purchase-tax evidence', () => {
  const tax = {
    id: 7,
    name: 'Input VAT',
    active: true,
    typeTaxUse: { tag: 'Purchase' },
    amountType: { tag: 'Percent' },
    includeBaseAmount: false,
    hasNegativeFactor: false,
    taxGroupId: 8,
    invoiceRepartitionLineIds: [],
  };
  const hidden = [
    { ...tax, active: false },
    { ...tax, typeTaxUse: 'Sale' },
    { ...tax, amountType: 'Fixed' },
    { ...tax, includeBaseAmount: true },
    { ...tax, hasNegativeFactor: true },
    { ...tax, taxGroupId: null },
    { ...tax, invoiceRepartitionLineIds: [3] },
    { id: 9, name: 'Missing flags' },
  ];
  assert.deepEqual(billTaxOptions((key) => key, [tax, ...hidden]), [
    { value: '', label: 'purchasing.forms.createBillFromOrder.noTax' },
    { value: '7', label: 'Input VAT' },
  ]);
});

test('finished or already locked orders cannot be locked', () => {
  assert.equal(canLockPurchaseOrder(order('Purchase')), true);
  assert.equal(canLockPurchaseOrder(order('Done')), false);
  assert.equal(canLockPurchaseOrder(order('Cancelled')), false);
  assert.equal(canLockPurchaseOrder(order('Purchase', { isLocked: true })), false);
});

test('header defaults carry the order values as strings', () => {
  assert.deepEqual(purchaseOrderHeaderDefaults(order('Draft', { partnerId: 3n, origin: 'SO1', notes: null })), {
    orderId: '7',
    partnerId: '3',
    origin: 'SO1',
    partnerRef: '',
    notes: '',
    paymentTermId: '',
  });
});

test('header args leave blank fields unchanged and convert ids', () => {
  assert.equal(toUpdatePurchaseOrderHeaderArgs({ orderId: '' }), null);
  const args = toUpdatePurchaseOrderHeaderArgs({
    orderId: '7',
    origin: ' ',
    partnerRef: ' REF ',
    partnerId: '3',
    paymentTermId: '',
  });
  assert.deepEqual(args, { orderId: '7', params: { partnerRef: 'REF', partnerId: 3n } });
});

test('line edit defaults read the stored line columns', () => {
  assert.deepEqual(
    purchaseOrderLineEditDefaults({ id: 5n, productId: 2n, productUom: 1n, productQty: 4, priceUnit: 9.5 }),
    { lineId: '5', productId: '2', uomId: '1', quantity: '4', priceUnit: '9.5' },
  );
});

test('receive input stringifies ids and passes the lot only when given', () => {
  assert.equal(toReceiveLineInput(null), null);
  assert.deepEqual(toReceiveLineInput({ lineId: 5, qty: 2 }), { lineId: '5', qty: 2, lotId: undefined });
  assert.deepEqual(toReceiveLineInput({ lineId: 5, qty: 2, lotId: 8 }), { lineId: '5', qty: 2, lotId: '8' });
});

test('lines are matched to their order by either column spelling', () => {
  const lines = [{ id: 1, orderId: 7 }, { id: 2, order_id: 7 }, { id: 3, orderId: 8 }];
  assert.deepEqual(
    linesOfOrder(lines, '7').map((line) => line.id),
    [1, 2],
  );
});

test('quantity can be invoiced only on lines received beyond what is invoiced', () => {
  assert.equal(canInvoicePurchaseOrderLine({ qtyReceived: 5, qtyInvoiced: 2 }), true);
  assert.equal(canInvoicePurchaseOrderLine({ qtyReceived: 5, qtyInvoiced: 5 }), false);
  assert.equal(canInvoicePurchaseOrderLine({ qtyReceived: 0 }), false);
});

test('RFQ bids derive currency from the selected RFQ', () => {
  const rfqs = [
    { value: '10', currencyId: '1' },
    { value: '11', currencyId: '7' },
  ];
  assert.equal(selectedRfqCurrencyId(rfqs, '11'), 7n);
  assert.equal(selectedRfqCurrencyId(rfqs, 'missing'), null);
  assert.equal(selectedRfqCurrencyId([{ value: '12', currencyId: '' }], '12'), null);
});


test('receipt handoff preserves u64 identities above Number precision', () => {
  assert.deepEqual(toReceiveLineInput({ lineId: 9007199254740993n, qty: 2, lotId: 9007199254740995n }), { lineId: '9007199254740993', qty: 2, lotId: '9007199254740995' });
});

test('editing and locking require a known purchase order state', () => {
  assert.ok(canEditPurchaseOrder({ state: { draft: [] } }));
  assert.ok(canUnlockPurchaseOrder({ state: 'purchase', isLocked: true }));
  for (const state of ['Approved', 'Brouillon', 'Cancel', { tag: 'Draft', extra: 1 }]) {
    assert.equal(canEditPurchaseOrder({ state }), false);
    assert.equal(canLockPurchaseOrder({ state }), false);
  }
  assert.equal(canUnlockPurchaseOrder({ state: 'Brouillon', isLocked: true }), false);
});
