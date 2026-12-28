import assert from 'node:assert/strict';
import test from 'node:test';

import {
  purchaseOrderNextStep,
  purchaseOrderPrimaryHeaderAction,
} from './purchase-order-next-step';

const line = (qty = 4, received = 0) => ({
  id: 1,
  state: 'Draft',
  productQty: qty,
  qtyReceived: received,
});

test('guides Draft → Confirm → Receive goods → Create vendor bill → Done', () => {
  assert.equal(purchaseOrderNextStep({ state: 'Draft' }, [], true), 'add-products');
  assert.equal(purchaseOrderNextStep({ state: { tag: 'Draft' } }, [line(4, 0)], true), 'confirm');
  assert.equal(purchaseOrderNextStep({ state: { sent: [] } }, [line(4, 0)], true), 'confirm');
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', invoiceStatus: 'No' }, [line(4, 0)], true),
    'receive',
  );
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', invoiceStatus: 'No' }, [line(4, 2)], true),
    'receive',
  );
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', invoiceStatus: 'No' }, [line(4, 4)], true),
    'bill',
  );
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', invoiceStatus: { partial: [] } }, [line(4, 4)], true),
    'bill',
  );
  assert.equal(
    purchaseOrderNextStep({ state: 'Done', invoiceStatus: 'Invoiced' }, [line(4, 4)], true),
    'done',
  );
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', invoiceStatus: 'Invoiced' }, [line(4, 4)], true),
    'done',
  );
});

test('handles approval, locked, cancelled, and unavailable states', () => {
  assert.equal(purchaseOrderNextStep({ state: 'ToApprove' }, [line()], true), 'approval');
  assert.equal(purchaseOrderNextStep({ state: 'Draft', isLocked: true }, [line()], true), 'locked');
  assert.equal(purchaseOrderNextStep({ state: 'Cancelled' }, [line()], true), 'cancelled');
  assert.equal(purchaseOrderNextStep({ state: 'Draft' }, [line()], false), 'unavailable');
  assert.equal(purchaseOrderNextStep({ state: 'Unknown' }, [line()], true), 'unavailable');
  // A locked confirmed order can still receive or bill.
  assert.equal(
    purchaseOrderNextStep({ state: 'Purchase', isLocked: true, invoiceStatus: 'No' }, [line(4, 0)], true),
    'receive',
  );
});

test('resolves at most one primary header action per step', () => {
  assert.equal(purchaseOrderPrimaryHeaderAction('add-products'), null);
  assert.equal(purchaseOrderPrimaryHeaderAction('confirm'), 'confirm');
  assert.equal(purchaseOrderPrimaryHeaderAction('approval'), null);
  assert.equal(purchaseOrderPrimaryHeaderAction('receive'), 'receive');
  assert.equal(purchaseOrderPrimaryHeaderAction('bill'), 'bill');
  assert.equal(purchaseOrderPrimaryHeaderAction('done'), null);
  assert.equal(purchaseOrderPrimaryHeaderAction('cancelled'), null);
  assert.equal(purchaseOrderPrimaryHeaderAction('locked'), null);
  assert.equal(purchaseOrderPrimaryHeaderAction('unavailable'), null);
});
