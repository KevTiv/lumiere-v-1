"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { SlidersHorizontal, Trash2, ChevronUp, ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useCurrencyFormat } from "@/lib/currency-context"
import { formatCurrencyAmount } from "@/lib/entity-row-utils"
import { productKindBadgeClass } from "@/lib/theme-colors"
import type { ProposalLineItem } from "@lumiere/stdb/proposal-row-types"
import { rowBigint, rowNumber, rowString } from "./row-field-utils"
import type { LineItemMoveDirection } from "./line-item-order"

 
type Product = Record<string, any>

interface ProductLineItemsProps {
  items: ProposalLineItem[]
  /** ISO 4217 code of the proposal's currency; amounts say so when it is unknown. */
  currencyCode?: string
  products: Product[]
  onUpdate: (id: bigint, quantity: number, priceUnit: number, discount: number, notes?: string) => void
  onDelete: (id: bigint) => void
  /** Shows the move up / down controls; omitted when the user cannot reorder. */
  onMove?: (id: bigint, direction: LineItemMoveDirection) => void
  /** Disables the move controls while a reorder is saving. */
  isReordering?: boolean
}

interface LineItemRowProps {
  item: ProposalLineItem
  product: Product | undefined
  currencyCode?: string
  onUpdate: ProductLineItemsProps["onUpdate"]
  onDelete: ProductLineItemsProps["onDelete"]
  onMove?: ProductLineItemsProps["onMove"]
  isReordering?: boolean
  isFirst: boolean
  isLast: boolean
}

function LineItemRow({ item, product, currencyCode, onUpdate, onDelete, onMove, isReordering, isFirst, isLast }: LineItemRowProps) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const [qty, setQty] = useState(rowNumber(item.quantity, 1))
  const [price, setPrice] = useState(rowNumber(item.priceUnit))
  const [discount, setDiscount] = useState(rowNumber(item.discount))
  const [notes, setNotes] = useState(rowString(item.notes))
  const [expanded, setExpanded] = useState(false)

  const subtotal = qty * price * (1 - discount / 100)
  const productType = product?.type_ ?? product?.type ?? ""
  const typeBadgeClass =
    productKindBadgeClass[productType] ?? "bg-muted text-muted-foreground"

  const handleSave = () => {
    onUpdate(rowBigint(item.id), qty, price, discount, notes || undefined)
  }

  const name = rowString(item.productName)
  const quantityLabel = t("proposalWorkspace.productLineItems.quantityLabel")
  const priceLabel = t("proposalWorkspace.productLineItems.priceLabel")
  const detailsLabel = t("proposalWorkspace.productLineItems.details")
  const discountLabel = t("proposalWorkspace.productLineItems.discountPercent")
  const notesLabel = t("proposalWorkspace.productLineItems.notes")

  return (
    <div role="group" aria-label={name} className="@container/line rounded-(--panel-radius) border bg-background">
      <div className="grid items-center gap-3 p-(--panel-padding) @3xl/line:grid-cols-[minmax(0,1fr)_15rem_auto]">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{name}</span>
            {productType && (
              <span className={cn("rounded-full px-1.5 py-0.5 text-xs font-medium", typeBadgeClass)}>
                {productType}
              </span>
            )}
          </div>
          <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrencyAmount(subtotal, currencyCode, { locale })}</span>
        </div>

        <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            {quantityLabel}
            <Input
              type="number"
              aria-label={`${quantityLabel} — ${name}`}
              min={0}
              step={0.01}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
              onBlur={handleSave}
              className="px-2 text-right tabular-nums text-foreground"
            />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            {priceLabel}
            <Input
              type="number"
              aria-label={`${priceLabel} — ${name}`}
              min={0}
              step={0.01}
              value={price}
              onChange={(e) => setPrice(Number(e.target.value))}
              onBlur={handleSave}
              className="px-2 text-right tabular-nums text-foreground"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 @3xl/line:self-end">
          {onMove && (
            <div className="flex gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`${t("proposalWorkspace.productLineItems.moveUp")} — ${name}`}
                title={t("proposalWorkspace.productLineItems.moveUp")}
                data-testid="proposal-line-item-move-up"
                disabled={isReordering || isFirst}
                onClick={() => onMove(rowBigint(item.id), "up")}
              >
                <ChevronUp />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`${t("proposalWorkspace.productLineItems.moveDown")} — ${name}`}
                title={t("proposalWorkspace.productLineItems.moveDown")}
                data-testid="proposal-line-item-move-down"
                disabled={isReordering || isLast}
                onClick={() => onMove(rowBigint(item.id), "down")}
              >
                <ChevronDown />
              </Button>
            </div>
          )}
          <div className="ml-auto flex gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={detailsLabel}
              aria-label={`${detailsLabel} — ${name}`}
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              <SlidersHorizontal />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("proposalWorkspace.productLineItems.delete", { product: name })}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              onClick={() => onDelete(rowBigint(item.id))}
            >
              <Trash2 />
            </Button>
          </div>
        </div>
      </div>

      {expanded && (
        <div className="grid gap-3 border-t p-(--panel-padding) text-xs text-muted-foreground @xl/line:grid-cols-[12rem_minmax(0,1fr)]">
          <div>
            <label className="grid gap-1">
              {discountLabel}
              <Input
                type="number"
                aria-label={`${discountLabel} — ${name}`}
                min={0}
                max={100}
                step={0.5}
                value={discount}
                onChange={(e) => setDiscount(Number(e.target.value))}
                onBlur={handleSave}
                className="text-right tabular-nums text-foreground"
              />
            </label>
            {discount > 0 && (
              <p className="mt-1">
                {t("proposalWorkspace.productLineItems.saved", { amount: formatCurrencyAmount(qty * price * discount / 100, currencyCode, { locale }) })}
              </p>
            )}
          </div>
          <label className="grid min-w-0 gap-1">
            {notesLabel}
            <Textarea
              variant="plain"
              aria-label={`${notesLabel} — ${name}`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={handleSave}
              rows={2}
              placeholder={t("proposalWorkspace.productLineItems.additionalNotes")}
              className="field-sizing-fixed min-h-16 text-foreground"
            />
          </label>
        </div>
      )}
    </div>
  )
}

export function ProductLineItems({ items, currencyCode, products, onUpdate, onDelete, onMove, isReordering }: ProductLineItemsProps) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  if (items.length === 0) return null

  const total = items.reduce((sum, item) => {
    const q = rowNumber(item.quantity, 1)
    const pu = rowNumber(item.priceUnit)
    const d = rowNumber(item.discount)
    const subtotal = q * pu * (1 - d / 100)
    return sum + subtotal
  }, 0)

  return (
    <div className="mt-3 min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t("proposalWorkspace.productLineItems.productsAndServices")}</span>
        <span className="text-xs font-semibold text-foreground">{formatCurrencyAmount(total, currencyCode, { locale })}</span>
      </div>
      {items.map((item, index) => {
        const product = products.find((p) => String(p.id) === rowString(item.productId))
        return (
          <LineItemRow
            key={String(item.id)}
            item={item}
            product={product}
            currencyCode={currencyCode}
            onUpdate={onUpdate}
            onDelete={onDelete}
            onMove={onMove}
            isReordering={isReordering}
            isFirst={index === 0}
            isLast={index === items.length - 1}
          />
        )
      })}
    </div>
  )
}
