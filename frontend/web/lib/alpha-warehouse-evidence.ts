import { isHistoryDate } from '@lumiere/erp-shared/history-period'
import {
  isModuleBackfillRecordId,
  moduleBackfillRecordHref,
  moduleTabHref,
} from '@lumiere/erp-shared/record-links'
import { parseStrictU64 } from '@lumiere/erp-shared/u64'
import { sourceReviewHistoryHref } from '@lumiere/query-hooks/hooks/source-review-navigation'
import type { WarehouseSetupStatus } from '../app/(modules)/inventory/warehouse-setup'
import type { ModuleBackfillRecord } from './module-backfill-record'

type EvidenceScope = {
  companyId: number
  recordId: string
  sourceRevision: number
}

/** Approved references must come from the active company's native catalog and locations. */
type WarehouseReferenceProof = EvidenceScope & {
  productId: string
  sku: string
  locationId: string
  stockUnitId: string
  measurement: 'pieces' | 'kilograms'
}

type WarehouseStockContext =
  | { status: 'unverified' | 'loading' | 'unavailable' | 'denied' }
  | {
      status: 'ready'
      quantity: string
      unit: string
    }

type WarehouseStockRead =
  | Exclude<WarehouseStockContext, { status: 'ready' }>
  | (Extract<WarehouseStockContext, { status: 'ready' }> & {
      companyId: number
      productId: string
      locationId: string
      stockUnitId: string
    })

export type AlphaWarehouseEvidenceOptions = {
  companyId: number
  setupStatus?: WarehouseSetupStatus
  canReadLocations?: boolean
  canReadWarehouses?: boolean
  canReadCounts?: boolean
  references?: WarehouseReferenceProof
  currentStock?: WarehouseStockRead
}

export type WarehouseEvidenceBlocker =
  | 'source-version-unverified'
  | 'location-not-recorded'
  | 'references-unverified'
  | 'count-access-required'
  | `setup-${Exclude<WarehouseSetupStatus, 'ready'> | 'unverified'}`

type WarehouseEvidenceNavigation = {
  kind: 'stock-locations' | 'warehouse-setup' | 'count-wizard'
  href: string
}

function nextWarehouseStep({
  setupStatus,
  canReadLocations,
  canReadWarehouses,
  canReadCounts,
}: AlphaWarehouseEvidenceOptions): WarehouseEvidenceNavigation | null {
  if (setupStatus === 'locations-required' && canReadLocations === true) {
    return { kind: 'stock-locations', href: moduleTabHref('warehouse', 'locations') }
  }
  if (
    (setupStatus === 'first-warehouse' || setupStatus === 'assisted-setup') &&
    canReadWarehouses === true
  ) {
    return { kind: 'warehouse-setup', href: moduleTabHref('warehouse', 'warehouses') }
  }
  if (setupStatus === 'ready' && canReadCounts === true) {
    return { kind: 'count-wizard', href: moduleTabHref('warehouse', 'cycle-wizard') }
  }
  return null
}

function approvedReferences(
  scope: EvidenceScope,
  references: WarehouseReferenceProof | undefined,
): WarehouseReferenceProof | null {
  if (
    !references ||
    references.companyId !== scope.companyId ||
    references.recordId !== scope.recordId ||
    references.sourceRevision !== scope.sourceRevision ||
    typeof references.sku !== 'string' ||
    !references.sku.trim() ||
    /^HIST-/i.test(references.sku.trim()) ||
    (references.measurement !== 'pieces' && references.measurement !== 'kilograms') ||
    ![references.productId, references.locationId, references.stockUnitId].every(
      (id) => (parseStrictU64(id) ?? 0n) > 0n,
    )
  ) return null
  return references
}

function liveStockContext(
  options: AlphaWarehouseEvidenceOptions,
  references: WarehouseReferenceProof | null,
): WarehouseStockContext {
  const read = options.currentStock
  if (!read) return { status: 'unverified' }
  if (read.status !== 'ready') return { status: read.status }
  if (
    !references ||
    read.companyId !== options.companyId ||
    read.productId !== references.productId ||
    read.locationId !== references.locationId ||
    read.stockUnitId !== references.stockUnitId ||
    typeof read.quantity !== 'string' ||
    !/^-?\d+(?:\.\d+)?$/.test(read.quantity) ||
    typeof read.unit !== 'string' ||
    !read.unit.trim()
  ) return { status: 'unverified' }
  return { status: 'ready', quantity: read.quantity, unit: read.unit }
}

/**
 * Inspect the saved observation returned by the authorized exact-record Warehouse read.
 * The count wizard is a navigation-only handoff. It starts with blank quantity and references.
 */
export function inspectAlphaWarehouseEvidence(
  record: ModuleBackfillRecord,
  options: AlphaWarehouseEvidenceOptions,
) {
  const { facts, id, batchId, itemId, sourceRevision, sourceRow, periodStart } = record
  const { companyId, setupStatus } = options
  if (
    facts?.kind !== 'warehouse' ||
    !Number.isSafeInteger(companyId) ||
    companyId <= 0 ||
    ![id, batchId, itemId].every(isModuleBackfillRecordId) ||
    !Number.isInteger(sourceRevision) ||
    sourceRevision < 1 ||
    sourceRevision > 2_147_483_647 ||
    !Number.isSafeInteger(sourceRow) ||
    sourceRow < 1 ||
    !isHistoryDate(periodStart) ||
    periodStart !== record.periodEnd ||
    typeof record.sourceFile !== 'string' ||
    !record.sourceFile.trim() ||
    typeof facts.product !== 'string' ||
    !facts.product.trim() ||
    (facts.location !== null && typeof facts.location !== 'string') ||
    typeof facts.pieces !== 'string' ||
    !/^(?:\d{1,12}(?:\.0{1,6})?|-0{1,12}(?:\.0{1,6})?)$/.test(facts.pieces) ||
    typeof facts.kilograms !== 'string' ||
    !/^(?:\d{1,12}(?:\.\d{1,6})?|-0{1,12}(?:\.0{1,6})?)$/.test(facts.kilograms)
  ) return null

  const scope = { companyId, recordId: id, sourceRevision }
  const references = approvedReferences(scope, options.references)
  const blockers: WarehouseEvidenceBlocker[] = ['source-version-unverified']
  if (!facts.location?.trim()) blockers.push('location-not-recorded')
  if (!references) blockers.push('references-unverified')
  if (setupStatus !== 'ready') blockers.push(`setup-${setupStatus ?? 'unverified'}`)
  else if (options.canReadCounts !== true) blockers.push('count-access-required')
  return {
    scope,
    recordHref: moduleBackfillRecordHref('warehouse', scope),
    observed: {
      date: periodStart,
      product: facts.product,
      pieces: facts.pieces,
      kilograms: facts.kilograms,
      location: facts.location,
    },
    source: {
      file: record.sourceFile,
      worksheet: record.sourceWorksheet ?? null,
      row: sourceRow,
      reviewHref: sourceReviewHistoryHref(String(companyId), { batchId, itemId, revision: sourceRevision }),
    },
    references,
    currentStock: liveStockContext(options, references),
    blockers,
    next: nextWarehouseStep(options),
  }
}

export type AlphaWarehouseEvidence = NonNullable<ReturnType<typeof inspectAlphaWarehouseEvidence>>
