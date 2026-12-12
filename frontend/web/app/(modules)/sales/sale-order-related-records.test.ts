import assert from 'node:assert/strict';
import test from 'node:test';
import { projectSaleOrderRelatedRecords } from './sale-order-related-records';

const scope = { organizationId: 1n, companyId: 2n };
const order = {
  ...scope,
  id: '9007199254740993',
  name: 'SO/25',
  state: 'sale',
};

test('links split fulfillment, return effects, and payments through native record keys', () => {
  const graph = projectSaleOrderRelatedRecords(order, scope, {
    pickings: [
      { ...scope, id: '10', saleId: order.id, state: 'done' },
      {
        ...scope,
        id: '11',
        saleId: order.id,
        backorderId: '10',
        state: 'assigned',
      },
      { ...scope, id: '12', isReturn: true, saleId: order.id, state: 'done' },
    ],
    returns: [
      {
        ...scope,
        id: '20',
        saleOrderId: order.id,
        pickingId: '12',
        creditMoveId: '30',
        state: 'refunded',
      },
    ],
    moves: [
      {
        ...scope,
        id: '30',
        saleOrderId: order.id,
        moveType: { tag: 'OutRefund' },
        state: 'posted',
      },
      {
        ...scope,
        id: '31',
        saleOrderId: order.id,
        moveType: 'OutInvoice',
        currencyId: '5',
        amountResidual: '212.45',
      },
      { ...scope, id: '32', saleOrderId: order.id, moveType: 'OutInvoice' },
    ],
    payments: [
      { ...scope, id: '40', reconciledInvoiceIds: ['31', '32'], state: 'paid' },
    ],
  });

  assert.deepEqual(
    graph.edges.map(({ source, target, relation }) => [
      source,
      target,
      relation,
    ]),
    [
      [`order:${order.id}`, 'delivery:10', 'delivery'],
      ['delivery:10', 'delivery:11', 'backorder'],
      [`order:${order.id}`, 'return:20', 'return'],
      ['return:20', 'return-picking:12', 'return-picking'],
      ['return:20', 'credit-note:30', 'credit-note'],
      [`order:${order.id}`, 'invoice:31', 'invoice'],
      [`order:${order.id}`, 'invoice:32', 'invoice'],
      ['invoice:31', 'payment:40', 'payment'],
      ['invoice:32', 'payment:40', 'payment'],
    ],
  );
  assert.equal(graph.records.filter(({ id }) => id === 'payment:40').length, 1);
  assert.deepEqual(
    graph.records.find(({ id }) => id === 'invoice:31')?.openBalance,
    { value: '212.45', currencyId: 5n },
  );
  assert.equal(
    graph.records.find(({ id }) => id === 'return-picking:12')?.href,
    '/inventory/transfers/12',
  );
});

test('rejects missing or ambiguous targets and records outside the company or order', () => {
  const graph = projectSaleOrderRelatedRecords(order, scope, {
    pickings: [
      { ...scope, id: '10', saleId: order.id, state: 'done' },
      {
        ...scope,
        id: '11',
        saleId: order.id,
        backorderId: '13',
        state: 'assigned',
      },
      {
        ...scope,
        id: '12',
        isReturn: true,
        saleId: order.id,
        state: 'done',
        companyId: 3n,
      },
      { ...scope, id: '13', saleId: '99', state: 'done' },
    ],
    returns: [
      {
        ...scope,
        id: '20',
        saleOrderId: order.id,
        pickingId: '12',
        creditMoveId: '30',
      },
    ],
    moves: [
      { ...scope, id: '30', moveType: 'OutRefund' },
      { ...scope, id: '30', moveType: 'OutRefund' },
      {
        ...scope,
        id: '31',
        saleOrderId: order.id,
        moveType: 'OutInvoice',
        organizationId: 3n,
      },
    ],
    payments: [
      { ...scope, id: '40', reconciledInvoiceIds: ['31'], state: 'paid' },
    ],
  });

  assert.deepEqual(
    graph.records.map(({ id }) => id),
    [`order:${order.id}`, 'delivery:10', 'delivery:11', 'return:20'],
  );
  assert.equal(
    graph.edges.find(({ target }) => target === 'delivery:11')?.source,
    `order:${order.id}`,
  );
  assert.deepEqual(
    projectSaleOrderRelatedRecords({ ...order, companyId: 3n }, scope, {
      pickings: [],
      returns: [],
      moves: [],
      payments: [],
    }),
    { records: [], edges: [] },
  );
});
