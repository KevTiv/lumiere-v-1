"use client"

import type { ReactNode } from "react"
import type { LineEdit } from "../lib/sale-order-line-totals"
import { OrderLineGrid, type LineGridProduct, type NewOrderLine } from "./order-line-grid"

type LineRow = Record<string, unknown>

export type { LineGridProduct }

export type NewLine = Pick<NewOrderLine, "productId" | "uomId" | "quantity" | "priceUnit" | "discount">

export interface SaleOrderLineGridProps {
  lines: ReadonlyArray<LineRow>
  products: ReadonlyArray<LineGridProduct>
  /** Whether lines can be changed: an unlocked quotation. The server still has the last word. */
  editable: boolean
  /** Optional ISO 4217 currency code (or record id resolvable via `CurrencyFormatProvider`). */
  currencyCode?: string
  /** Optional money formatter; defaults to `formatCurrencyAmount` using the active currency. */
  formatAmount?: (value: number) => string
  renderLinePreview?: (lineId: string, patch: LineEdit) => ReactNode
  onUpdateLine: (lineId: string, patch: LineEdit) => Promise<void>
  onCreateLine: (line: NewLine) => Promise<void>
  onDeleteLine: (lineId: string) => Promise<void>
  createProductHref?: string
  testIdPrefix?: string
}

/**
 * The lines of a sale order as a grid: change a quantity, price or discount in place, add a line by
 * picking a product, remove one, and watch the totals follow. Saving is the caller's job; this only
 * collects the change and reports a failure on the row it belongs to.
 */
export function SaleOrderLineGrid({
  onCreateLine,
  onUpdateLine,
  testIdPrefix = "sale-order-lines",
  ...props
}: SaleOrderLineGridProps) {
  return (
    <OrderLineGrid
      {...props}
      variant="sales"
      testIdPrefix={testIdPrefix}
      onUpdateLine={onUpdateLine}
      onCreateLine={(line) =>
        onCreateLine({
          productId: line.productId,
          uomId: line.uomId,
          quantity: line.quantity,
          priceUnit: line.priceUnit,
          discount: line.discount,
        })
      }
    />
  )
}
