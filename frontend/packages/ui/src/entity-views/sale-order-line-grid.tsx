"use client"

import { type ReactNode, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Plus, Trash2 } from "lucide-react"

import { Button } from "../components/button"
import { EditableNumber } from "../components/editable-number"
import { Input } from "../components/input"
import { RecordPicker } from "../components/record-picker"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/alert-dialog"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "../components/table"
import { lineAmounts, lineNumber, orderTotals, type LineEdit } from "../lib/sale-order-line-totals"
import { useEntityTable } from "./use-entity-table"

type LineRow = Record<string, unknown>

export interface LineGridProduct {
  id: string
  label: string
  /** Unit of measure the product is sold in; a line cannot be added without one. */
  uomId?: string
  listPrice?: number
}

export interface NewLine {
  productId: string
  uomId: string
  quantity: number
  /** Left out to take the price from the order's pricelist. */
  priceUnit?: number
  discount: number
}

export interface SaleOrderLineGridProps {
  lines: ReadonlyArray<LineRow>
  products: ReadonlyArray<LineGridProduct>
  /** Whether lines can be changed: an unlocked quotation. The server still has the last word. */
  editable: boolean
  renderLinePreview?: (lineId: string, patch: LineEdit) => ReactNode
  onUpdateLine: (lineId: string, patch: LineEdit) => Promise<void>
  onCreateLine: (line: NewLine) => Promise<void>
  onDeleteLine: (lineId: string) => Promise<void>
  testIdPrefix?: string
}

const COLUMNS = [
  { key: "sequence", label: "#" },
  { key: "id", label: "ID" },
]
// Lines read in the order they were entered, not newest first like a list of orders.
const ENTRY_ORDER = [
  { id: "sequence", desc: false },
  { id: "id", desc: false },
]
const NO_FILTERS = {}
const ALL_LINES = 100_000

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The lines of a sale order as a grid: change a quantity, price or discount in place, add a line by
 * picking a product, remove one, and watch the totals follow. Saving is the caller's job; this only
 * collects the change and reports a failure on the row it belongs to.
 */
export function SaleOrderLineGrid({
  lines,
  products,
  editable,
  renderLinePreview,
  onUpdateLine,
  onCreateLine,
  onDeleteLine,
  testIdPrefix = "sale-order-lines",
}: SaleOrderLineGridProps) {
  const { t } = useTranslation()
  const { sortedRows } = useEntityTable({
    columns: COLUMNS,
    data: lines as LineRow[],
    rowKey: "id",
    pageSize: ALL_LINES,
    search: "",
    filters: NO_FILTERS,
    defaultSorting: ENTRY_ORDER,
  })

  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products])
  const [drafts, setDrafts] = useState<Record<string, LineEdit>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [deleting, setDeleting] = useState<LineRow | null>(null)
  const totals = orderTotals(sortedRows, drafts)

  const setDraft = (lineId: string, field: keyof LineEdit, value: number | null) =>
    setDrafts((previous) => {
      const next = { ...previous, [lineId]: { ...previous[lineId] } }
      if (value == null) delete next[lineId]![field]
      else next[lineId]![field] = value
      if (Object.keys(next[lineId]!).length === 0) delete next[lineId]
      return next
    })

  const update = async (lineId: string, field: keyof LineEdit, value: number) => {
    setRowErrors(({ [lineId]: _cleared, ...rest }) => rest)
    try {
      await onUpdateLine(lineId, { [field]: value })
    } catch (error) {
      setRowErrors((previous) => ({ ...previous, [lineId]: messageOf(error) }))
      throw error
    }
  }

  return (
    <div className="space-y-3" data-testid={testIdPrefix}>
      <div className="@container overflow-hidden rounded-(--panel-radius) border border-border bg-card">
        <Table>
          <TableHeader className="bg-muted/25">
            <TableRow>
              <TableHead>{t("sales.orderLines.product")}</TableHead>
              <TableHead>{t("sales.orderLines.columns.description")}</TableHead>
              <TableHead className="text-right">{t("sales.orderLines.quantity")}</TableHead>
              <TableHead className="text-right">{t("sales.orderLines.unitPrice")}</TableHead>
              <TableHead className="text-right">{t("sales.orderLines.discountPercent")}</TableHead>
              <TableHead className="text-right">{t("sales.orderLines.subtotal")}</TableHead>
              {editable ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={editable ? 7 : 6} className="py-8 text-center text-sm text-muted-foreground">
                  {t("sales.orderLines.empty")}
                </TableCell>
              </TableRow>
            ) : null}
            {sortedRows.map((line) => {
              const id = String(line.id)
              const product = productById.get(String(line.productId ?? line.product_id ?? ""))
              const label = product?.label ?? String(
                line.name ?? t("sales.orderLines.productFallback", { id: line.productId ?? "" }),
              )
              const draft = drafts[id]
              const amounts = lineAmounts(line, draft)
              return (
                <LineWithPreview
                  key={id}
                  testId={`${testIdPrefix}-row-${id}`}
                  preview={editable && draft ? renderLinePreview?.(id, draft) : null}
                >
                  <TableCell className="font-medium">{label}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {String(line.name ?? "")}
                    {rowErrors[id] ? (
                      <p role="alert" className="text-xs text-destructive" data-testid={`${testIdPrefix}-error-${id}`}>
                        {rowErrors[id]}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <EditableNumber
                      aria-label={t("sales.orderLines.quantityOf", { product: label })}
                      data-testid={`${testIdPrefix}-qty-${id}`}
                      value={lineNumber(line, "productUomQty", "product_uom_qty")}
                      min={0.0001}
                      step={1}
                      disabled={!editable}
                      onDraft={(value) => setDraft(id, "quantity", value)}
                      onCommit={(value) => update(id, "quantity", value)}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <EditableNumber
                      aria-label={t("sales.orderLines.unitPriceOf", { product: label })}
                      data-testid={`${testIdPrefix}-price-${id}`}
                      value={lineNumber(line, "priceUnit", "price_unit")}
                      min={0}
                      step={0.01}
                      disabled={!editable}
                      onDraft={(value) => setDraft(id, "priceUnit", value)}
                      onCommit={(value) => update(id, "priceUnit", value)}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <EditableNumber
                      aria-label={t("sales.orderLines.discountOf", { product: label })}
                      data-testid={`${testIdPrefix}-discount-${id}`}
                      value={lineNumber(line, "discount")}
                      min={0}
                      max={100}
                      step={0.5}
                      disabled={!editable}
                      onDraft={(value) => setDraft(id, "discount", value)}
                      onCommit={(value) => update(id, "discount", value)}
                    />
                  </TableCell>
                  <TableCell className="text-right tabular-nums" data-testid={`${testIdPrefix}-subtotal-${id}`}>
                    {money.format(amounts.subtotal)}
                  </TableCell>
                  {editable ? (
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("sales.orderLines.removeProduct", { product: label })}
                        data-testid={`${testIdPrefix}-delete-${id}`}
                        onClick={() => setDeleting(line)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  ) : null}
                </LineWithPreview>
              )
            })}
          </TableBody>
          <TableFooter>
            <TotalRow label={t("sales.orderLines.untaxed")} value={totals.subtotal} testId={`${testIdPrefix}-untaxed`} editable={editable} />
            <TotalRow label={t("sales.orderLines.taxes")} value={totals.tax} testId={`${testIdPrefix}-tax`} editable={editable} />
            <TotalRow
              label={totals.estimated ? t("sales.orderLines.estimatedTotal") : t("sales.orderLines.total")}
              value={totals.total}
              testId={`${testIdPrefix}-total`}
              editable={editable}
              strong
            />
          </TableFooter>
        </Table>
      </div>

      {editable ? <AddLineRow products={products} onCreate={onCreateLine} testIdPrefix={testIdPrefix} /> : null}

      <AlertDialog open={deleting != null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent data-testid={`${testIdPrefix}-delete-confirm`}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sales.orderLines.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sales.orderLines.removeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("sales.orderLines.keep")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const line = deleting
                setDeleting(null)
                if (!line) return
                const id = String(line.id)
                onDeleteLine(id).catch((error) => setRowErrors((previous) => ({ ...previous, [id]: messageOf(error) })))
              }}
            >
              {t("common.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// The table pager must count a line and its live preview as a single item.
function LineWithPreview({ children, testId, preview }: { children: ReactNode; testId: string; preview?: ReactNode }) {
  return (
    <>
      <TableRow data-testid={testId}>{children}</TableRow>
      {preview && (
        <TableRow>
          <TableCell colSpan={7} className="whitespace-normal">
            <div className="sticky start-3 w-[calc(100cqw-1.5rem)]">{preview}</div>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

/** A totals line: the label runs under the first five columns, the amount sits under Subtotal. */
function TotalRow({
  label,
  value,
  testId,
  editable,
  strong,
}: {
  label: string
  value: number
  testId: string
  editable: boolean
  strong?: boolean
}) {
  return (
    <TableRow className={strong ? "font-semibold" : undefined}>
      <TableCell colSpan={5} className="text-right">
        {label}
      </TableCell>
      <TableCell className="text-right tabular-nums" data-testid={testId}>
        {money.format(value)}
      </TableCell>
      {editable ? <TableCell /> : null}
    </TableRow>
  )
}

function AddLineRow({
  products,
  onCreate,
  testIdPrefix,
}: {
  products: ReadonlyArray<LineGridProduct>
  onCreate: (line: NewLine) => Promise<void>
  testIdPrefix: string
}) {
  const { t } = useTranslation()
  const [productId, setProductId] = useState("")
  const [quantity, setQuantity] = useState("1")
  const [price, setPrice] = useState("")
  const [discount, setDiscount] = useState("0")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const product = products.find((candidate) => candidate.id === productId)
  const quantityValue = Number(quantity)
  const discountValue = discount.trim() === "" ? 0 : Number(discount)
  const priceValue = price.trim() === "" ? undefined : Number(price)
  const problem =
    !product
      ? t("sales.orderLines.validation.pickProduct")
      : !product.uomId
        ? t("sales.orderLines.validation.missingUom")
        : !(quantityValue > 0)
          ? t("sales.orderLines.validation.quantityAboveZero")
          : priceValue != null && !(priceValue >= 0)
            ? t("sales.orderLines.validation.nonNegativePrice")
            : !(discountValue >= 0 && discountValue <= 100)
              ? t("sales.orderLines.validation.discountRange")
              : null

  const add = async () => {
    if (problem || !product?.uomId) return
    setSaving(true)
    setError(null)
    try {
      await onCreate({
        productId: product.id,
        uomId: product.uomId,
        quantity: quantityValue,
        priceUnit: priceValue,
        discount: discountValue,
      })
      setProductId("")
      setQuantity("1")
      setPrice("")
      setDiscount("0")
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-(--section-gap)" data-testid={`${testIdPrefix}-add`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="grid min-w-0 gap-1 sm:min-w-56 sm:flex-1">
          <label htmlFor={`${testIdPrefix}-add-product`} className="text-xs font-medium text-muted-foreground">{t("sales.orderLines.product")}</label>
          <RecordPicker
            id={`${testIdPrefix}-add-product`}
            value={productId}
            onChange={setProductId}
            options={products.map((candidate) => ({ value: candidate.id, label: candidate.label }))}
            placeholder={t("sales.orderLines.addProductPlaceholder")}
            searchPlaceholder={t("sales.orderLines.searchProductsPlaceholder")}
            emptyText={t("sales.orderLines.noProductMatches")}
            disabled={saving}
            data-testid={`${testIdPrefix}-add-product`}
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${testIdPrefix}-add-qty`} className="text-xs font-medium text-muted-foreground">
            {t("sales.orderLines.quantity")}
          </label>
          <Input
            id={`${testIdPrefix}-add-qty`}
            type="number"
            min={0}
            step={1}
            value={quantity}
            disabled={saving}
            className="text-right sm:w-24"
            data-testid={`${testIdPrefix}-add-qty`}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${testIdPrefix}-add-price`} className="text-xs font-medium text-muted-foreground">
            {t("sales.orderLines.unitPrice")}
          </label>
          <Input
            id={`${testIdPrefix}-add-price`}
            type="number"
            min={0}
            step={0.01}
            value={price}
            disabled={saving}
            placeholder={
              product?.listPrice != null
                ? t("sales.orderLines.listPrice", { price: money.format(product.listPrice) })
                : t("sales.orderLines.fromPricelist")
            }
            className="text-right sm:w-40"
            data-testid={`${testIdPrefix}-add-price`}
            onChange={(event) => setPrice(event.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${testIdPrefix}-add-discount`} className="text-xs font-medium text-muted-foreground">
            {t("sales.orderLines.discountPercent")}
          </label>
          <Input
            id={`${testIdPrefix}-add-discount`}
            type="number"
            min={0}
            max={100}
            step={0.5}
            value={discount}
            disabled={saving}
            className="text-right sm:w-24"
            data-testid={`${testIdPrefix}-add-discount`}
            onChange={(event) => setDiscount(event.target.value)}
          />
        </div>
        <Button
          type="button"
          disabled={saving || problem != null}
          title={problem ?? undefined}
          data-testid={`${testIdPrefix}-add-submit`}
          onClick={() => void add()}
        >
          <Plus className="size-4" />
          {t("sales.orderLines.addLine")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("sales.orderLines.priceHelp")}
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive" data-testid={`${testIdPrefix}-add-error`}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
