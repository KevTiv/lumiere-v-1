import assert from 'node:assert/strict';
import test from 'node:test';

import {
  purchaseOrderLineCanBeReceived,
  purchaseOrderLineCanBeRemoved,
  requisitionCanApprove,
  requisitionCanCreateRfq,
} from './purchasing-action-gates';

test('a requisition approval requires an independent actor', () => {
  const requisition = { state: { tag: 'InProgress' }, userId: { __identity__: '0xAABB' } };
  assert.equal(requisitionCanApprove(requisition, 'aabb'), false);
  assert.equal(requisitionCanApprove(requisition, '0xCCDD'), true);
  assert.equal(requisitionCanApprove({ ...requisition, state: 'Approved' }, 'ccdd'), false);
  assert.equal(requisitionCanApprove({ state: 'InProgress' }, 'ccdd'), false);
});

test('requisition gates accept the single-key enum shape returned by HTTP queries', () => {
  const requisition = {
    state: { inProgress: [] },
    user_id: { __identity__: '0xAABB' },
  };
  assert.equal(requisitionCanApprove(requisition, '0xCCDD'), true);
  assert.equal(requisitionCanApprove(requisition, 'aabb'), false);
  assert.equal(requisitionCanCreateRfq({ state: { approved: [] } }), true);
});

test('an RFQ can only be created from an approved requisition', () => {
  assert.equal(requisitionCanCreateRfq({ state: { tag: 'Approved' } }), true);
  assert.equal(requisitionCanCreateRfq({ state: { tag: 'Draft' } }), false);
  assert.equal(requisitionCanCreateRfq({ state: 'Closed' }), false);
});

test('a line can be removed only while its order is a draft', () => {
  const orders = [
    { id: 1n, state: { tag: 'Draft' } },
    { id: 2n, state: { tag: 'Purchase' } },
  ];
  assert.equal(purchaseOrderLineCanBeRemoved({ orderId: 1 }, orders), true);
  assert.equal(purchaseOrderLineCanBeRemoved({ order_id: '2' }, orders), false);
  assert.equal(purchaseOrderLineCanBeRemoved({ orderId: 9 }, orders), true);
  assert.equal(purchaseOrderLineCanBeRemoved({}, orders), true);
});

test('goods can be received only on lines belonging to confirmed purchase orders with open qty', () => {
  const orders = [
    { id: 1n, state: { tag: 'Draft' } },
    { id: 2n, state: { sent: [] } },
    { id: 3n, state: 'ToApprove' },
    { id: 4n, state: 'Cancelled' },
    { id: 5n, state: { tag: 'Purchase' } },
    { id: 6n, state: { done: [] } },
  ];

  // Unconfirmed / cancelled orders are never receivable even when lines have open qty.
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 1, state: 'Draft', productQty: 10, qtyReceived: 0 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 2, state: 'Draft', productQty: 10, qtyReceived: 0 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 3, state: 'Draft', productQty: 10, qtyReceived: 0 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 4, state: 'Draft', productQty: 10, qtyReceived: 0 }, orders), false);

  // Confirmed / done orders with remaining open qty are receivable.
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 5, state: 'Draft', productQty: 10, qtyReceived: 4 }, orders), true);
  assert.equal(purchaseOrderLineCanBeReceived({ order_id: '6', state: 'Confirmed', product_qty: 5, qty_received: 2 }, orders), true);

  // Fully received, cancelled line, or missing parent order are not receivable.
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 5, state: 'Draft', productQty: 10, qtyReceived: 10 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 5, state: 'Cancelled', productQty: 10, qtyReceived: 0 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ orderId: 99, state: 'Draft', productQty: 10, qtyReceived: 0 }, orders), false);
  assert.equal(purchaseOrderLineCanBeReceived({ productQty: 10, qtyReceived: 0 }, orders), false);
});
