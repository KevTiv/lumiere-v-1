import assert from 'node:assert/strict';
import test from 'node:test';
import {
  projectPurchaseOrderRelatedRecords,
  purchaseFlowTarget,
} from './purchase-order-related-records';

const scope = { organizationId: 1n, companyId: 2n };
const order = { ...scope, id: '10', name: 'PO/10' };

test('links the scoped agreement, partial receipts, bill and recorded payment', () => {
  const graph = projectPurchaseOrderRelatedRecords(order, scope, {
    requisitions: [
      {
        ...scope,
        id: '20',
        description: 'Supplier agreement',
        purchaseIds: ['10'],
      },
      { ...scope, companyId: 3n, id: '21', purchaseIds: ['10'] },
      { ...scope, id: '22', purchaseIds: ['11'] },
    ],
    receipts: {
      status: 'ready',
      links: [
        {
          id: '30',
          label: 'Receipt 1',
          kind: 'receipt',
          href: '/inventory?tab=transfers&filter=id%3A30',
        },
        {
          id: '31',
          label: 'Receipt 2',
          kind: 'receipt',
          href: '/inventory?tab=transfers&filter=id%3A31',
        },
      ],
    },
    bills: {
      status: 'ready',
      links: [
        {
          id: '40',
          label: 'BILL/40',
          kind: 'bill',
          href: '/accounting?tab=journal-entries&filter=id%3A40',
        },
      ],
    },
    payments: [
      { ...scope, id: '50', reconciledInvoiceIds: ['40', '41'], state: 'paid' },
      { ...scope, id: '51', reconciledInvoiceIds: ['40'], state: 'draft' },
      {
        ...scope,
        organizationId: 3n,
        id: '52',
        reconciledInvoiceIds: ['40'],
        state: 'paid',
      },
    ],
  });

  assert.deepEqual(
    graph.edges.map(({ source, target }) => [source, target]),
    [
      ['requisition:20', 'order:10'],
      ['order:10', 'receipt:30'],
      ['order:10', 'receipt:31'],
      ['order:10', 'bill:40'],
      ['bill:40', 'payment:50'],
    ],
  );
  assert.equal(
    graph.records.find(({ id }) => id === 'requisition:20')?.href,
    '/purchasing?tab=requisitions&filter=id%3A20',
  );
});

test('a payment reference cannot introduce a bill whose source is unavailable', () => {
  const graph = projectPurchaseOrderRelatedRecords(order, scope, {
    requisitions: [],
    bills: { status: 'unavailable', reason: 'Unavailable', links: [] },
    payments: [
      { ...scope, id: '50', reconciledInvoiceIds: ['40'], state: 'paid' },
    ],
  });

  assert.deepEqual(
    graph.records.map(({ id }) => id),
    ['order:10'],
  );
  assert.deepEqual(graph.edges, []);
});

test('one verified purchase link opens exactly its inspector and unavailable or ambiguous links do not', () => {
  const receipt = {
    kind: 'receipt' as const,
    id: '9007199254740993',
    label: 'Receipt',
    href: '/inventory',
  };
  const bill = { ...receipt, kind: 'bill' as const, id: '15' };
  assert.equal(
    purchaseFlowTarget({ status: 'ready', links: [receipt] }),
    'receipt:9007199254740993',
  );
  assert.equal(
    purchaseFlowTarget({ status: 'ready', links: [bill] }),
    'bill:15',
  );
  assert.equal(
    purchaseFlowTarget({
      status: 'ready',
      links: [receipt, { ...receipt, id: '42' }],
    }),
    null,
  );
  assert.equal(purchaseFlowTarget({ status: 'ready', links: [] }), null);
  assert.equal(
    purchaseFlowTarget({ status: 'unavailable', reason: 'denied', links: [] }),
    null,
  );
  assert.equal(purchaseFlowTarget(undefined), null);
});
