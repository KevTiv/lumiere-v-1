import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  inspectAlphaWarehouseEvidence,
  type AlphaWarehouseEvidenceOptions,
} from './alpha-warehouse-evidence'
import type { ModuleBackfillRecord } from './module-backfill-record'

const record = {
  id: '9007199254740993',
  batchId: '16',
  itemId: '27',
  sourceRevision: 3,
  sourceFile: 'Shop counts.csv',
  sourceWorksheet: 'January',
  sourceRow: 16,
  periodStart: '2024-01-14',
  periodEnd: '2024-01-14',
  savedAt: '2026-11-30T00:00:00Z',
  facts: {
    kind: 'warehouse',
    product: 'WHOLE CHICKENS',
    pieces: '12',
    kilograms: '19.500000',
    location: null,
  },
} satisfies ModuleBackfillRecord

const scope = { companyId: 4097, recordId: record.id, sourceRevision: 3 }

test('preserves the historical count date, both measured values, and source row identity', () => {
  const inspection = inspectAlphaWarehouseEvidence(record, { companyId: 4097 })
  assert.ok(inspection)
  assert.deepEqual(inspection.scope, scope)
  assert.deepEqual(inspection.observed, {
    date: '2024-01-14',
    product: 'WHOLE CHICKENS',
    pieces: '12',
    kilograms: '19.500000',
    location: null,
  })
  assert.equal(inspection.recordHref, `/warehouse?tab=recorded-counts&backfillCompany=4097&backfillRecord=${record.id}`)
  assert.equal(inspection.source.row, 16)
  assert.equal(inspection.source.worksheet, 'January')
  assert.match(inspection.source.reviewHref, /sourceReviewCompany=4097&sourceReviewItem=27&sourceReviewRevision=3/)
  assert.deepEqual(inspection.currentStock, { status: 'unverified' })
  assert.deepEqual(inspection.blockers, [
    'source-version-unverified',
    'location-not-recorded',
    'references-unverified',
    'setup-unverified',
  ])
})

test('only routes to the trusted native tab when the actor can read it', () => {
  const cases: Array<[
    AlphaWarehouseEvidenceOptions['setupStatus'],
    Partial<AlphaWarehouseEvidenceOptions>,
    string | null,
  ]> = [
    ['locations-required', { canReadLocations: true }, '/warehouse?tab=locations'],
    ['locations-required', { canReadWarehouses: true }, null],
    ['first-warehouse', { canReadWarehouses: true }, '/warehouse?tab=warehouses'],
    ['assisted-setup', { canReadWarehouses: true }, '/warehouse?tab=warehouses'],
    ['loading', { canReadCounts: true }, null],
    ['denied', { canReadLocations: true, canReadWarehouses: true }, null],
    ['ready', {}, null],
    ['ready', { canReadCounts: true }, '/warehouse?tab=cycle-wizard'],
  ]
  for (const [setupStatus, access, href] of cases) {
    const inspection = inspectAlphaWarehouseEvidence(record, { companyId: 4097, setupStatus, ...access })
    assert.ok(inspection)
    assert.equal(inspection.next?.href ?? null, href)
    assert.equal(inspection.references, null)
  }
})

test('never substitutes historical quantities for independently authorized current stock', () => {
  const references = {
    ...scope,
    productId: '12',
    sku: 'CHICKEN',
    locationId: '43',
    stockUnitId: '81',
    measurement: 'kilograms' as const,
  }
  const currentStock = {
    companyId: 4097,
    status: 'ready' as const,
    productId: '12',
    locationId: '43',
    stockUnitId: '81',
    quantity: '0.000',
    unit: 'kg',
  }
  const exact = inspectAlphaWarehouseEvidence(record, { companyId: 4097, references, currentStock })
  assert.deepEqual(exact?.currentStock, { status: 'ready', unit: 'kg', quantity: '0.000' })
  assert.equal(exact?.observed.kilograms, '19.500000')
  for (const input of [
    { references: { ...references, sourceRevision: 2 }, currentStock },
    { references: { ...references, companyId: 4098 }, currentStock },
    { references: { ...references, sku: 'HIST-42' }, currentStock },
    { references, currentStock: { ...currentStock, companyId: 4098 } },
    { references, currentStock: { ...currentStock, locationId: '44' } },
    { references, currentStock: { ...currentStock, stockUnitId: '82' } },
  ]) {
    assert.deepEqual(
      inspectAlphaWarehouseEvidence(record, { companyId: 4097, ...input })?.currentStock,
      { status: 'unverified' },
    )
  }
})

test('rejects invalid recorded-count evidence and retains zero at source precision', () => {
  for (const invalid of [
    { ...record, sourceRow: 0 },
    { ...record, id: '9223372036854775808' },
    { ...record, sourceRevision: 0 },
    { ...record, periodStart: '2024-01-13' },
    { ...record, periodStart: '2024-02-31', periodEnd: '2024-02-31' },
    { ...record, facts: { ...record.facts, pieces: '1.5' } },
    { ...record, facts: { ...record.facts, kilograms: '-1.000' } },
  ]) {
    assert.equal(inspectAlphaWarehouseEvidence(invalid, { companyId: 4097 }), null)
  }
  const zero = inspectAlphaWarehouseEvidence(
    { ...record, facts: { ...record.facts, pieces: '0', kilograms: '0.000' } },
    { companyId: 4097 },
  )
  assert.equal(zero?.observed.pieces, '0')
  assert.equal(zero?.observed.kilograms, '0.000')
})
