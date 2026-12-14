import assert from 'node:assert/strict';
import test from 'node:test';

import { saleOrderKpiHref, saleOrderKpiSelection, saleOrderKpis } from './sale-order-kpis';
import { customerActivity } from './customer-activity';
import { resolveModuleHistoryFilter } from '@lumiere/ui/lib/module-history-filter';

const t = (_key: string, options?: Record<string, unknown>) => String(options?.defaultValue ?? _key);
const now = new Date(2026, 9, 15, 12);
const past = { microsSinceUnixEpoch: BigInt(new Date(2026, 9, 1).getTime()) * 1000n };
const future = { microsSinceUnixEpoch: BigInt(new Date(2026, 10, 20).getTime()) * 1000n };
const ctx = { t, now, currencyCodeById: new Map([['1', 'USD'], ['2', 'EUR']]) };
const tile = (tiles: ReturnType<typeof saleOrderKpis>, key: string) => tiles.find((k) => k.key === key)!;

const rows = [
  { id: 1, state: { tag: 'Draft' } },
  { id: 2, state: 'Sent' },
  { id: 3, state: { tag: 'Sale' }, invoiceStatus: { tag: 'ToInvoice' }, dateOrder: past, amountTotal: 100, currencyId: 1 },
  { id: 4, state: { tag: 'Done' }, invoiceStatus: { tag: 'Invoiced' }, dateOrder: past, amountTotal: 50, currencyId: 2 },
  { id: 5, state: { tag: 'Sale' }, invoiceStatus: { tag: 'ToInvoice' }, dateOrder: { microsSinceUnixEpoch: 1_000_000_000_000n }, amountTotal: 999, currencyId: 1 },
  { id: 6, state: { tag: 'Cancelled' } },
];
const ids = (key: string) => rows.filter(tile(saleOrderKpis(rows, ctx), key).matches!).map((r) => r.id);

test('quotations are draft and sent orders', () => {
  assert.equal(tile(saleOrderKpis(rows, ctx), 'quotations').value, 2);
  assert.deepEqual(ids('quotations'), [1, 2]);
});

test('orders to invoice are confirmed orders not yet fully invoiced', () => {
  assert.deepEqual(ids('toInvoice'), [3, 5]);
});

test('confirmed order value names its fixed month and keeps currencies separate', () => {
  const revenue = tile(saleOrderKpis(rows, ctx), 'revenue');
  assert.equal(revenue.value, '€50.00 · $100.00');
  assert.equal(revenue.label, 'Confirmed order value this month');
  assert.equal(revenue.hint, 'Confirmed orders: {{count}} · Current calendar month');
  assert.deepEqual(ids('revenue'), [3, 4]);
});

test('order value without a known currency is excluded with an explanation', () => {
  const tiles = saleOrderKpis([{ state: 'Sale', dateOrder: past, amountTotal: 7 }], ctx);
  assert.equal(tile(tiles, 'revenue').value, '—');
  assert.match(tile(tiles, 'revenue').hint!, /currency is unavailable/);
});


test('missing amounts are disclosed instead of becoming a confirmed zero', () => {
  const result = tile(saleOrderKpis([
    { state: 'Sale', dateOrder: past, amountTotal: null, currencyId: 1 },
    { state: 'Sale', dateOrder: past, amountTotal: '', currencyId: 1 },
  ], ctx), 'revenue');
  assert.equal(result.value, '—');
  assert.match(result.hint!, /no valid amount/);
  const zero = tile(saleOrderKpis([{ state: 'Sale', dateOrder: past, amountTotal: 0, currencyId: 1 }], ctx), 'revenue');
  assert.equal(zero.value, '$0.00');
  assert.doesNotMatch(zero.hint!, /no valid amount/);
});


test('unresolved currency identities never merge into one unlabeled amount', () => {
  const unknown = [
    { state: 'Sale', dateOrder: past, amountTotal: 100, currencyId: 3 },
    { state: 'Sale', dateOrder: past, amountTotal: 200, currencyId: 4 },
  ];
  assert.equal(tile(saleOrderKpis(unknown, ctx), 'revenue').value, '—');
  const mixed = tile(saleOrderKpis([...unknown, { state: 'Sale', dateOrder: past, amountTotal: 50, currencyId: 1 }], ctx), 'revenue');
  assert.equal(mixed.value, '$50.00');
  assert.match(mixed.hint!, /currency is unavailable/);
});

test('repeat orders and late deliveries use company-scoped confirmed records and exact ids', () => {
  const scope = { organizationId: 7n, companyId: 2n };
  const id = '9007199254740993';
  const base = { ...scope, partnerId: '4', dateOrder: '2026-03-08', state: 'Sale', commitmentDate: '2026-03-14' };
  const line = { ...scope, orderId: id, isService: false, isDownpayment: false, productUomQty: 4, qtyDelivered: 3, state: 'Confirmed' };
  const params = {
    orgId: 7n, companyId: 2n, history: { status: 'inactive' as const },
    contacts: [{ ...scope, id: 4, name: 'Cafe' }, { ...scope, id: 4, name: 'Foreign', companyId: 3n }],
    orders: [
      { ...base, id, dateOrder: '2026-03-12' }, { ...base, id: 1n },
      { ...base, id: 2n, companyId: 3n }, { ...base, id: 3n, state: 'Draft' },
      { ...base, id: 4n, dateOrder: '2026-03-18' }, { ...base, id: 5n, dateOrder: null },
    ],
    lines: [line, { ...line, orderId: 1n, qtyDelivered: 4 }, { ...line, orderId: 1n, companyId: 3n }],
  };
  const at = Date.parse('2026-03-15');
  const result = customerActivity(params, at);
  assert.equal(result?.repeats.length, 1);
  assert.equal(result?.names.get('4'), 'Cafe');
  assert.equal(result?.repeats[0]?.days, 4);
  assert.equal(result?.repeats[0]?.latest.id, id);
  assert.deepEqual(result?.overdue.map((row) => row.id), [id]);
  assert.deepEqual(customerActivity({ ...params, lines: null }, at)?.overdue, []);
  const excluded = [{ isDelivered: true }, { isExpense: true }, { displayType: 'note' }, { state: 'Cancelled' }];
  assert.deepEqual(customerActivity({ ...params, lines: excluded.map((patch) => ({ ...line, ...patch })) }, at)?.overdue, []);
  assert.equal(customerActivity({ ...params, orders: [...params.orders, { ...base, id }] }, at), null);
  assert.equal(customerActivity({ ...params, history: { status: 'invalid', reason: 'invalid-period' } }, at), null);
});

test('delivery risk counts only the scoped overdue rows shown in the active period', () => {
  const scope = { organizationId: 7n, companyId: 11n };
  const id = '9007199254740993';
  const base = { ...scope, id, partnerId: '44', dateOrder: '2026-03-10', state: 'Sale', commitmentDate: '2026-03-14' };
  const orders = [
    base, { ...base, companyId: 12n }, { ...base, organizationId: 8n },
    { ...base, id: '2', dateOrder: '2026-02-20' },
    { ...base, id: '3', commitmentDate: '2026-03-15' },
    { ...base, id: '4', commitmentDate: null },
  ];
  const lines = orders.map(({ id }) => ({
    ...scope, orderId: id, isService: false, isDownpayment: false, productUomQty: 4, qtyDelivered: 3, state: 'Confirmed',
  }));
  const history = resolveModuleHistoryFilter('sales', 'orders', 'custom:2026-03-01:2026-03-15', { timeZone: 'UTC' });
  const result = customerActivity({ orgId: 7n, companyId: 11n, history, contacts: [], orders, lines }, Date.parse('2026-03-15'));
  assert.ok(result);
  const risk = { orgId: 7n, companyId: 11n, overdue: result.overdue };
  const filter = tile(saleOrderKpis(orders, ctx, risk), 'deliveryRisk');
  assert.equal(filter.value, 1);
  assert.deepEqual(orders.filter(filter.matches!), [base]);
  assert.equal(tile(saleOrderKpis([], ctx, risk), 'deliveryRisk'), undefined);
  assert.equal(tile(saleOrderKpis(orders, ctx), 'deliveryRisk'), undefined);
});

test('selection survives an order return and ignores other companies, organizations and duplicate keys', () => {
  const query = 'filter=currencyId:2&filter=partnerId:44&period=all';
  const list = new URL(saleOrderKpiHref(query, 7n, 11n, 'deliveryRisk'), 'https://example.test');
  assert.equal(list.pathname, '/sales');
  assert.equal(list.searchParams.get('tab'), 'orders');
  assert.equal(saleOrderKpiSelection(list.search, 7n, 11n), 'deliveryRisk');
  assert.equal(saleOrderKpiSelection(list.search, 7n, 12n), null);
  assert.equal(saleOrderKpiSelection(list.search, 8n, 11n), null);
  assert.equal(saleOrderKpiSelection(list.search + '&kpi=7.11.revenue', 7n, 11n), null);
  const cleared = new URL(saleOrderKpiHref(list.search, 7n, 11n, null), list);
  assert.equal(cleared.searchParams.has('kpi'), false);
  assert.equal(cleared.searchParams.get('period'), 'all');
  assert.deepEqual(cleared.searchParams.getAll('filter'), ['currencyId:2', 'partnerId:44']);
});
