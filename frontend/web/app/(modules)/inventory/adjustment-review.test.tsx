import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '@lumiere/i18n';
import { AdjustmentReview, adjustmentSnapshot } from './adjustment-review';
import { adjustmentToProcess } from './inventory-tab-actions';

Object.assign(globalThis, { React });
const draft = {
  id: '90071992547409935', organization_id: 7, company_id: 8, name: 'West aisle',
  state: 'draft', product_id: 11, location_id: 12, lot_id: { some: 15 }, package_id: null,
  quantity_before: 0.000012, quantity_after: 0, uom_id: 14,
  reason_code: 'COUNT', reason_notes: 'Verified at closing', unit_cost: 8235,
};
test('processing requires one draft and preserves its full identifier', () => {
  assert.equal(adjustmentToProcess([draft]), BigInt(draft.id));
  assert.equal(adjustmentToProcess([]), undefined);
  assert.equal(adjustmentToProcess([draft, { ...draft, id: '2' }]), undefined);
  assert.equal(adjustmentToProcess([{ ...draft, state: 'done' }]), undefined);
  assert.equal(adjustmentToProcess([{ ...draft, id: Number(draft.id) }]), undefined);
});

const selection = {
  selectedId: 90071992547409935n, organizationId: 7n, companyId: 8n,
  state: { status: 'ready' } as const, rows: [draft],
  products: [{ id: 11n, name: 'Flour', uomId: 13 }],
  locations: [{ id: 12, companyId: 8, completeName: 'West / Shelf 4' }],
  units: [{ id: 13, name: 'Bags' }, { id: 14, name: 'kg' }],
};

test('a selected adjustment shows the saved quantities, unit, dimensions and reason without financial fields', () => {
  const html = renderToStaticMarkup(
    <I18nProvider language="en"><AdjustmentReview {...selection} /></I18nProvider>,
  );
  for (const text of ['West aisle', 'Flour', 'West / Shelf 4', 'Lot #15', 'COUNT', 'Verified at closing']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /data-diff-mark="removed".*0\.000012/);
  assert.match(html, /data-diff-mark="added".*>0<\/ins> kg/);
  assert.doesNotMatch(html, /8235|Bags/);
});

test('accepts a complete camel-case draft with a genuine zero baseline and an optional package', () => {
  const snapshot = adjustmentSnapshot({ ...selection, rows: [{
    id: draft.id, organizationId: 7, companyId: '8', state: 'draft',
    productId: 11, locationId: 12, lotId: null, packageId: '63', quantityBefore: 0, quantityAfter: 5, uomId: 14,
  }] });
  assert.equal(snapshot?.before, 0);
  assert.equal(snapshot?.after, 5);
  assert.equal(snapshot?.packageId, 63n);
  assert.equal(snapshot?.unitName, 'kg');
});

test('withholds the panel for unavailable, ambiguous, stale or cross-company evidence', () => {
  for (const status of ['loading', 'error', 'partial', 'denied'] as const) {
    assert.equal(adjustmentSnapshot({ ...selection, state: { status } }), undefined);
  }
  for (const change of [
    { rows: [] }, { rows: [draft, draft] }, { selectedId: null }, { selectedId: Number(draft.id) },
    { organizationId: 9n }, { companyId: 9n }, { units: [selection.units[0]!] },
    { locations: [{ id: 12, companyId: 9, name: 'Unrelated' }] },
    { products: [{ id: 11, organizationId: 9, name: 'Unrelated' }] },
  ]) assert.equal(adjustmentSnapshot({ ...selection, ...change }), undefined);

  for (const override of [
    { state: 'processed' }, { company_id: undefined }, { product_id: null }, { location_id: null },
    { lot_id: undefined }, { package_id: undefined }, { uom_id: null },
    { quantity_before: undefined }, { quantity_before: null }, { quantity_before: false },
    { quantity_before: Number.NaN }, { quantity_after: Infinity }, { quantity_after: -1 },
  ]) assert.equal(adjustmentSnapshot({ ...selection, rows: [{ ...draft, ...override }] }), undefined);
});
