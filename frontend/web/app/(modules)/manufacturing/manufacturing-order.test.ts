import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstance } from 'i18next';

import {
  manufacturingCompletionTrend,
  manufacturingOrderHref,
  manufacturingOrderRecordHref,
  manufacturingOrderStatusBar,
  manufacturingRowClickTarget,
  producedPercent,
  workordersOfOrder,
} from './manufacturing-order';

const i18n = createInstance();
void i18n.init({
  lng: 'fr',
  initAsync: false,
  resources: { fr: { translation: { manufacturing: { manufacturingOrders: { states: { Planned: 'Planifié', Cancelled: 'Annulé' } } } } } },
});
const t = i18n.t.bind(i18n);
const stateOf = (state: string) => ({ state: { tag: state } });

test('an order links to its own page and navigates on row click', () => {
  assert.equal(manufacturingOrderHref({ id: 9 }), '/manufacturing/orders/9');
  assert.equal(manufacturingOrderHref({}), undefined);
  assert.equal(manufacturingOrderRecordHref({ id: 9 }), '/manufacturing/orders/9');
  assert.equal(
    manufacturingOrderRecordHref({ id: 9 }, '/manufacturing?tab=orders&filter=state%3AProgress'),
    '/manufacturing/orders/9?returnTo=%2Fmanufacturing%3Ftab%3Dorders%26filter%3Dstate%253AProgress',
  );
  assert.deepEqual(manufacturingRowClickTarget('orders', { id: 9 }), {
    kind: 'navigate',
    href: '/manufacturing/orders/9',
  });
  assert.deepEqual(
    manufacturingRowClickTarget('orders', { id: 9 }, '/manufacturing?tab=orders&listSort=name.asc'),
    {
      kind: 'navigate',
      href: '/manufacturing/orders/9?returnTo=%2Fmanufacturing%3Ftab%3Dorders%26listSort%3Dname.asc',
    },
  );
  assert.equal(manufacturingRowClickTarget('orders', {}), undefined);
  for (const tab of ['boms', 'workorders', 'workcenters']) {
    assert.deepEqual(manufacturingRowClickTarget(tab, { id: 3 }), { kind: 'dialog' });
  }
  assert.equal(manufacturingRowClickTarget('quality', { id: 3 }), undefined);
});

test('the status bar runs draft to done, with planned only while planned', () => {
  assert.deepEqual(manufacturingOrderStatusBar(stateOf('Draft'), t).steps.map((s) => s.id), [
    'Draft',
    'Confirmed',
    'Progress',
    'ToClose',
    'Done',
  ]);
  const planned = manufacturingOrderStatusBar(stateOf('Planned'), t);
  assert.deepEqual(planned.steps.map((s) => s.id).slice(1, 4), ['Confirmed', 'Planned', 'Progress']);
  assert.equal(planned.current, 'Planned');
  assert.equal(planned.steps[2]?.label, 'Planifié');
  assert.equal(manufacturingOrderStatusBar({ state: 'Planifié' }, t).current, '');
  assert.equal(manufacturingOrderStatusBar(stateOf('ToClose'), t).current, 'ToClose');
});

test('a cancelled order is outside the flow', () => {
  const bar = manufacturingOrderStatusBar(stateOf('Cancelled'), t);

  assert.equal(bar.current, '');
  assert.equal(bar.terminal?.label, 'Annulé');
});

test('the produced share is capped and empty when nothing is planned', () => {
  assert.equal(producedPercent({ productQty: 10, qtyProduced: 4 }), 40);
  assert.equal(producedPercent({ productQty: 10, qtyProduced: 15 }), 100);
  assert.equal(producedPercent({ product_qty: 0 }), null);
});

test('work orders are matched to their production whichever way the id is spelled', () => {
  const rows = [{ id: 1, productionId: 5 }, { id: 2, production_id: '5' }, { id: 3, productionId: 6 }];

  assert.deepEqual(workordersOfOrder(rows, '5').map((r) => r.id), [1, 2]);
});

test('weekly completion counts keep planned and actual work separate across UTC weeks', () => {
  const values = manufacturingCompletionTrend([
    {
      state: { tag: 'Done' },
      datePlannedFinished: '2026-12-06T23:59:59Z',
      dateFinished: { microsSinceUnixEpoch: BigInt(Date.parse('2026-12-07T00:00:00Z')) * 1000n },
      qtyProduced: 100,
    },
    { state: 'Draft', datePlannedFinished: '2026-12-11T08:00:00Z' },
    { state: 'Cancelled', datePlannedFinished: '2026-12-11T08:00:00Z' },
    { state: 'Done', datePlannedFinished: '2026-10-12T08:00:00Z', dateFinished: '2026-10-12T12:00:00Z' },
  ], new Date('2026-12-11T18:00:00Z'));
  assert.deepEqual(values.slice(-2), [
    { week: '2026-11-30', planned: 1, finished: 0 },
    { week: '2026-12-07', planned: 1, finished: 1 },
  ]);
  assert.deepEqual(manufacturingCompletionTrend([], new Date('2026-12-11T18:00:00Z')), []);
});
