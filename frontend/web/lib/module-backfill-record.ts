import type { HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff'
import type { BackfillModule } from './module-backfill-navigation'
import type { ShopSaleDuplicateApproval } from './durable-import-request'

type ShopSaleCatalogFields = {
  productId?: string
  variantId?: string
  canonicalProductName?: string
  sku?: string
}

export type ShopSaleProductCandidate = {
  productId: string
  variantId?: string
  name: string
  sku?: string
  reason?: "similar_wording"
}

export type ShopSaleMappingChange = {
  recordId: string
  previous: ShopSaleCatalogFields & { product: string }
  proposed: ShopSaleCatalogFields & { product: string }
}

export function shopSaleSharedMappings(
  rows: readonly { facts?: Record<string, string | null> }[],
) {
  const groups = new Map<string, {
    key: string
    catalogName: string
    sku?: string | null
    labels: Map<string, string>
  }>()
  for (const { facts } of rows) {
    const { productId, variantId, canonicalProductName, product, sku } = facts ?? {}
    if (!productId || !canonicalProductName || !product) continue
    const key = `${productId}:${variantId ?? ''}`
    const group = groups.get(key) ?? {
      key,
      catalogName: canonicalProductName,
      sku,
      labels: new Map<string, string>(),
    }
    const label = product.trim()
    group.labels.set(label.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '), label)
    groups.set(key, group)
  }
  return [...groups.values()].flatMap(({ labels, ...group }) =>
    labels.size > 1 ? [{ ...group, sourceLabels: [...labels.values()] }] : [],
  )
}

export const moduleBackfillRecordKind = {
  sales: 'sales',
  shop_sales: 'shop_sale',
  warehouse: 'warehouse',
} as const satisfies Record<BackfillModule, string>

type Facts =
  | ({
      product: string
      quantity: string
      unit: string | null
      unitPrice: string
      amount: string
      currency: string
    } & (
      | { kind: 'sales'; customer: string; sourceCustomer?: string; reportedPayment: string | null }
      | ({
          kind: 'shop_sale'
          shop: string
          sourceProduct?: string
          duplicateApprovals?: (ShopSaleDuplicateApproval & {
            approvedAt: string
            approvedBy: string
          })[]
        } & ShopSaleCatalogFields)
    ))
  | {
      kind: 'warehouse'
      product: string
      pieces: string
      kilograms: string
      location: string | null
    }

export type ModuleBackfillRecord = {
  id: string
  batchId: string
  itemId: string
  sourceRevision: number
  sourceFile: string
  sourceWorksheet?: string | null
  sourceRow: number
  periodStart: string
  periodEnd: string
  savedAt?: string
  facts: Facts
}

export function moduleBackfillSourceName(
  source: Pick<ModuleBackfillRecord, 'sourceFile' | 'sourceWorksheet'>,
): string {
  return source.sourceWorksheet
    ? `${source.sourceFile} / ${source.sourceWorksheet}`
    : source.sourceFile
}

export function moduleBackfillProductLabel(facts: Facts): string {
  return facts.kind === 'shop_sale' ? facts.canonicalProductName ?? facts.product : facts.product
}

const labels = {
  customer: 'moduleRecords.customer',
  shop: 'moduleRecords.shop',
  sourceCustomer: 'moduleRecords.sourceCustomer',
  product: 'moduleRecords.product',
  sourceProduct: 'moduleRecords.sourceProduct',
  canonicalProductName: 'moduleRecords.catalogProduct',
  productId: 'moduleRecords.catalogProductId',
  variantId: 'moduleRecords.catalogVariantId',
  sku: 'moduleRecords.sku',
  quantity: 'moduleRecords.quantity',
  unit: 'moduleRecords.unit',
  unitPrice: 'moduleRecords.unitPrice',
  amount: 'moduleRecords.reportedTotal',
  currency: 'moduleRecords.currency',
  reportedPayment: 'moduleRecords.paymentComment',
  pieces: 'moduleRecords.pieces',
  kilograms: 'moduleRecords.kilograms',
  location: 'moduleRecords.location',
} as const

type Field = keyof typeof labels
type Value = string | null | undefined
type TranslateField = (key: (typeof labels)[Field]) => string

export function shopSaleMappingDiff(
  { previous, proposed }: ShopSaleMappingChange,
  translate: TranslateField,
): HistoryFieldDiffRow[] {
  const fields = ['product', 'canonicalProductName', 'productId', 'variantId', 'sku'] as const
  return fields.flatMap<HistoryFieldDiffRow>((id) => {
    const before = previous[id]
    const after = proposed[id]
    return before === after
      ? []
      : [{
          id,
          label: translate(id === 'product' ? labels.sourceProduct : labels[id]),
          before: before == null ? { kind: 'absent' } : { kind: 'value', value: before },
          after: after == null ? { kind: 'absent' } : { kind: 'value', value: after },
        }]
  })
}

/** Each save creates a historical observation with its own recorded values. */
export function moduleBackfillSavedFields(
  facts: Facts,
  translate: TranslateField,
): HistoryFieldDiffRow[] {
  const fields: [Field, Value][] =
    facts.kind === 'warehouse'
      ? [
          ['product', facts.product],
          ['pieces', facts.pieces],
          ['kilograms', facts.kilograms],
          ['location', facts.location],
        ]
      : [
          ...(facts.kind === 'sales'
            ? [['customer', facts.customer], ['sourceCustomer', facts.sourceCustomer]] satisfies [Field, Value][]
            : [['shop', facts.shop]] satisfies [Field, Value][]),
          ['product', facts.product],
          ...(facts.kind === 'shop_sale'
            ? ([
                ['sourceProduct', facts.sourceProduct],
                ['canonicalProductName', facts.canonicalProductName],
                ['productId', facts.productId],
                ['variantId', facts.variantId],
                ['sku', facts.sku],
              ] satisfies [Field, Value][]).filter(([, value]) => value != null)
            : []),
          ['quantity', facts.quantity],
          ['unit', facts.unit],
          ['unitPrice', facts.unitPrice],
          ['amount', facts.amount],
          ['currency', facts.currency],
          ...(facts.kind === 'sales'
            ? [['reportedPayment', facts.reportedPayment]] satisfies [Field, Value][]
            : []),
        ]
  return fields.map(([id, value]) => ({
    id,
    label: translate(id === 'product' && facts.kind === 'shop_sale' && !facts.sourceProduct
      ? labels.sourceProduct
      : labels[id]),
    before: { kind: 'absent' },
    after:
      value === undefined ? { kind: 'unavailable' } : { kind: 'value', value },
  }))
}
