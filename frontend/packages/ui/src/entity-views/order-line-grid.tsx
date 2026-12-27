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
import { useCurrencyFormat } from "../lib/currency-context"
import { formatCurrencyAmount, resolveCurrencyCode } from "../lib/entity-row-utils"
import {
  lineAmounts,
  lineNumber,
  orderTotals,
  roundMoney,
  type LineAmounts,
  type LineEdit,
  type OrderTotals,
} from "../lib/sale-order-line-totals"
import type { EntityRow } from "../lib/entity-view-types"
import { useEntityTable } from "./use-entity-table"

type LineRow = EntityRow

export interface OrderLineGridOption {
  value: string
  label: string
}

export interface OrderLineGridTaxOption extends OrderLineGridOption {
  /** Percentage tax rate (e.g. 18 for 18%) used for live preview when adding or repricing. */
  rate?: number
}

export interface LineGridProduct {
  id: string
  label: string
  /** Unit of measure the product is transacted in; a line cannot be added without one. */
  uomId?: string
  /** Reference unit price (list price for sales, cost/standard price for purchasing). */
  listPrice?: number
}

export interface OrderLineEdit extends LineEdit {
  uomId?: string
  taxId?: string | null
}

export interface NewOrderLine {
  productId: string
  uomId: string
  quantity: number
  /** Left out to take the price from the order's pricelist (sales variant). */
  priceUnit?: number
  discount: number
  taxId?: string
}

export interface OrderLineGridProps {
  lines: ReadonlyArray<LineRow>
  products: ReadonlyArray<LineGridProduct>
  /** Whether lines can be changed. The server still has the last word. */
  editable: boolean
  /** Fine-grained permission overrides; each defaults to `editable`. */
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
  /**
   * Grid layout preset:
   * - `"sales"` (default): Product, Description, Qty, Unit price, Discount %, Subtotal.
   * - `"purchasing"`: Product, UoM, Qty, Unit price, Tax, Subtotal.
   */
  variant?: "sales" | "purchasing"
  /** Units of measure for displaying labels and inline UoM selection (purchasing variant). */
  uoms?: ReadonlyArray<OrderLineGridOption>
  /** Optional purchase taxes selectable when adding a line (purchasing variant). */
  taxes?: ReadonlyArray<OrderLineGridTaxOption>
  /** Optional ISO 4217 currency code (or record id resolvable via `CurrencyFormatProvider`). */
  currencyCode?: string
  /** Optional money formatter; defaults to `formatCurrencyAmount` using the active currency. */
  formatAmount?: (value: number) => string
  renderLinePreview?: (lineId: string, patch: LineEdit) => ReactNode
  onUpdateLine: (lineId: string, patch: OrderLineEdit) => Promise<void>
  onCreateLine: (line: NewOrderLine) => Promise<void>
  onDeleteLine: (lineId: string) => Promise<void>
  /** Product form opened from the product picker; leave out when the user cannot create products. */
  createProductHref?: string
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

function currencyInputStep(currencyCode: string | undefined, locale: string | undefined): number {
  const resolved = resolveCurrencyCode(currencyCode)
  if (!resolved) return 0.01
  try {
    const digits = new Intl.NumberFormat(locale ?? "en-US", {
      style: "currency",
      currency: resolved,
    }).resolvedOptions().maximumFractionDigits
    if (typeof digits === "number" && digits >= 0) {
      return digits === 0 ? 1 : Number((10 ** -digits).toFixed(digits))
    }
  } catch {
    // Fall back to standard minor-unit step when Intl cannot resolve currency digits.
  }
  return 0.01
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function purchaseLineAmounts(row: LineRow, edit?: LineEdit): LineAmounts {
  const savedSubtotal = lineNumber(row, "priceSubtotal", "price_subtotal")
  const savedTax = lineNumber(row, "priceTax", "price_tax")
  if (!edit || (edit.quantity == null && edit.priceUnit == null && edit.discount == null)) {
    return { subtotal: savedSubtotal, tax: savedTax, total: roundMoney(savedSubtotal + savedTax) }
  }
  const quantity = edit.quantity ?? lineNumber(row, "productQty", "product_qty", "productUomQty", "product_uom_qty")
  const priceUnit = edit.priceUnit ?? lineNumber(row, "priceUnit", "price_unit")
  const discount = edit.discount ?? 0
  const subtotal = roundMoney(quantity * priceUnit * (1 - discount / 100))
  const rate = savedSubtotal > 0 ? savedTax / savedSubtotal : 0
  const tax = roundMoney(subtotal * rate)
  return { subtotal, tax, total: roundMoney(subtotal + tax) }
}

function purchaseOrderTotals(
  lines: ReadonlyArray<LineRow>,
  edits: Readonly<Record<string, LineEdit>> = {},
): OrderTotals {
  let subtotal = 0
  let tax = 0
  let estimated = false
  for (const line of lines) {
    const edit = edits[String(line.id)]
    const amounts = purchaseLineAmounts(line, edit)
    if (edit && (edit.quantity != null || edit.priceUnit != null || edit.discount != null)) {
      estimated = true
    }
    subtotal += amounts.subtotal
    tax += amounts.tax
  }
  return {
    subtotal: roundMoney(subtotal),
    tax: roundMoney(tax),
    total: roundMoney(subtotal + tax),
    estimated,
  }
}

/**
 * Reusable inline grid for order lines (sales quotations/orders and purchase orders): edit
 * quantities, prices, UoM or discounts in place, add a line by picking a product, remove lines
 * with confirmation, and keep totals live as you edit.
 */
export function OrderLineGrid({
  lines,
  products,
  editable,
  canCreate,
  canUpdate,
  canDelete,
  variant = "sales",
  uoms,
  taxes,
  currencyCode,
  formatAmount,
  renderLinePreview,
  onUpdateLine,
  onCreateLine,
  onDeleteLine,
  createProductHref,
  testIdPrefix = variant === "purchasing" ? "purchase-order-lines" : "sale-order-lines",
}: OrderLineGridProps) {
  const { t } = useTranslation()
  const currencyFormat = useCurrencyFormat()
  const isPurchasing = variant === "purchasing"
  const allowCreate = canCreate ?? editable
  const allowUpdate = canUpdate ?? editable
  const allowDelete = canDelete ?? editable

  const inferredRowCurrency = useMemo(() => {
    for (const line of lines) {
      const candidate = line.currencyCode ?? line.currency_code ?? line.currencyId ?? line.currency_id
      if (candidate != null) {
        const code = currencyFormat.codeFor(candidate)
        if (code) return code
      }
    }
    return undefined
  }, [lines, currencyFormat])

  const resolvedCurrency = useMemo(
    () =>
      resolveCurrencyCode(currencyCode) ??
      (currencyCode != null ? currencyFormat.codeFor(currencyCode) : undefined) ??
      inferredRowCurrency ??
      currencyFormat.defaultCode,
    [currencyCode, currencyFormat, inferredRowCurrency],
  )

  const formatMoney = useMemo(
    () =>
      formatAmount ??
      ((value: number) => formatCurrencyAmount(value, resolvedCurrency, { locale: currencyFormat.locale })),
    [formatAmount, resolvedCurrency, currencyFormat.locale],
  )

  const priceStep = useMemo(
    () => currencyInputStep(resolvedCurrency, currencyFormat.locale),
    [resolvedCurrency, currencyFormat.locale],
  )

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
  const uomById = useMemo(() => new Map((uoms ?? []).map((uom) => [uom.value, uom.label])), [uoms])
  const [drafts, setDrafts] = useState<Record<string, LineEdit>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [deleting, setDeleting] = useState<LineRow | null>(null)
  const totals = isPurchasing ? purchaseOrderTotals(sortedRows, drafts) : orderTotals(sortedRows, drafts)

  const setDraft = (lineId: string, field: keyof LineEdit, value: number | null) =>
    setDrafts((previous) => {
      const next = { ...previous, [lineId]: { ...previous[lineId] } }
      if (value == null) delete next[lineId]![field]
      else next[lineId]![field] = value
      if (Object.keys(next[lineId]!).length === 0) delete next[lineId]
      return next
    })

  const update = async (lineId: string, patch: OrderLineEdit) => {
    setRowErrors(({ [lineId]: _cleared, ...rest }) => rest)
    try {
      await onUpdateLine(lineId, patch)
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
              <TableHead>
                {isPurchasing ? t("purchasing.orderLines.columns.productId") : t("sales.orderLines.product")}
              </TableHead>
              <TableHead>
                {isPurchasing
                  ? t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" })
                  : t("sales.orderLines.columns.description")}
              </TableHead>
              <TableHead className="text-right">
                {isPurchasing ? t("purchasing.orderLines.columns.productQty") : t("sales.orderLines.quantity")}
              </TableHead>
              <TableHead className="text-right">
                {isPurchasing ? t("purchasing.orderLines.columns.priceUnit") : t("sales.orderLines.unitPrice")}
              </TableHead>
              <TableHead className="text-right">
                {isPurchasing
                  ? t("purchasing.orderLines.tax", { defaultValue: "Tax" })
                  : t("sales.orderLines.discountPercent")}
              </TableHead>
              <TableHead className="text-right">
                {isPurchasing ? t("purchasing.orderLines.columns.priceSubtotal") : t("sales.orderLines.subtotal")}
              </TableHead>
              {allowDelete ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={allowDelete ? 7 : 6} className="py-8 text-center text-sm text-muted-foreground">
                  {isPurchasing
                    ? t("purchasing.orderLines.empty", { defaultValue: "No lines yet" })
                    : t("sales.orderLines.empty")}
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
              const amounts = isPurchasing ? purchaseLineAmounts(line, draft) : lineAmounts(line, draft)
              const rawUomId = line.productUom ?? line.product_uom ?? line.uomId
              const uomId = rawUomId == null ? "" : String(rawUomId)
              const uomLabel = uomId ? (uomById.get(uomId) ?? uomId) : "—"
              const qtyValue = isPurchasing
                ? lineNumber(line, "productQty", "product_qty", "productUomQty", "product_uom_qty")
                : lineNumber(line, "productUomQty", "product_uom_qty")

              return (
                <LineWithPreview
                  key={id}
                  testId={`${testIdPrefix}-row-${id}`}
                  colSpan={allowDelete ? 7 : 6}
                  preview={allowUpdate && draft ? renderLinePreview?.(id, draft) : null}
                >
                  <TableCell className="font-medium">
                    <div>{label}</div>
                    {isPurchasing && rowErrors[id] ? (
                      <p role="alert" className="text-xs font-normal text-destructive" data-testid={`${testIdPrefix}-error-${id}`}>
                        {rowErrors[id]}
                      </p>
                    ) : null}
                  </TableCell>
                  {isPurchasing ? (
                    <TableCell className="text-muted-foreground">
                      {allowUpdate && uoms && uoms.length > 0 ? (
                        <RecordPicker
                          id={`${testIdPrefix}-uom-${id}`}
                          value={uomId}
                          onChange={(nextUomId) => {
                            if (!nextUomId || nextUomId === uomId) return
                            void update(id, { uomId: nextUomId }).catch(() => undefined)
                          }}
                          options={[...uoms]}
                          placeholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })}
                          searchPlaceholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })}
                          emptyText={t("purchasing.forms.common.noChoices", { defaultValue: "No choices are available." })}
                          data-testid={`${testIdPrefix}-uom-${id}`}
                          className="h-8 min-w-28"
                        />
                      ) : (
                        <span data-testid={`${testIdPrefix}-uom-${id}`}>{uomLabel}</span>
                      )}
                    </TableCell>
                  ) : (
                    <TableCell className="text-muted-foreground">
                      {String(line.name ?? "")}
                      {rowErrors[id] ? (
                        <p role="alert" className="text-xs text-destructive" data-testid={`${testIdPrefix}-error-${id}`}>
                          {rowErrors[id]}
                        </p>
                      ) : null}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    <EditableNumber
                      aria-label={t("sales.orderLines.quantityOf", { product: label })}
                      data-testid={`${testIdPrefix}-qty-${id}`}
                      value={qtyValue}
                      min={0.0001}
                      step={1}
                      disabled={!allowUpdate}
                      onDraft={(value) => setDraft(id, "quantity", value)}
                      onCommit={(value) => update(id, { quantity: value })}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <EditableNumber
                      aria-label={t("sales.orderLines.unitPriceOf", { product: label })}
                      data-testid={`${testIdPrefix}-price-${id}`}
                      value={lineNumber(line, "priceUnit", "price_unit")}
                      min={0}
                      step={priceStep}
                      disabled={!allowUpdate}
                      onDraft={(value) => setDraft(id, "priceUnit", value)}
                      onCommit={(value) => update(id, { priceUnit: value })}
                    />
                  </TableCell>
                  {isPurchasing ? (
                    <TableCell className="text-right tabular-nums text-muted-foreground" data-testid={`${testIdPrefix}-tax-${id}`}>
                      {formatMoney(amounts.tax)}
                    </TableCell>
                  ) : (
                    <TableCell className="text-right">
                      <EditableNumber
                        aria-label={t("sales.orderLines.discountOf", { product: label })}
                        data-testid={`${testIdPrefix}-discount-${id}`}
                        value={lineNumber(line, "discount")}
                        min={0}
                        max={100}
                        step={0.5}
                        disabled={!allowUpdate}
                        onDraft={(value) => setDraft(id, "discount", value)}
                        onCommit={(value) => update(id, { discount: value })}
                      />
                    </TableCell>
                  )}
                  <TableCell className="text-right tabular-nums" data-testid={`${testIdPrefix}-subtotal-${id}`}>
                    {formatMoney(amounts.subtotal)}
                  </TableCell>
                  {allowDelete ? (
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
            <TotalRow
              label={t("sales.orderLines.untaxed")}
              value={formatMoney(totals.subtotal)}
              testId={`${testIdPrefix}-untaxed`}
              hasDeleteColumn={allowDelete}
            />
            <TotalRow
              label={t("sales.orderLines.taxes")}
              value={formatMoney(totals.tax)}
              testId={`${testIdPrefix}-tax`}
              hasDeleteColumn={allowDelete}
            />
            <TotalRow
              label={totals.estimated ? t("sales.orderLines.estimatedTotal") : t("sales.orderLines.total")}
              value={formatMoney(totals.total)}
              testId={`${testIdPrefix}-total`}
              hasDeleteColumn={allowDelete}
              strong
            />
          </TableFooter>
        </Table>
      </div>

      {allowCreate ? (
        <AddLineRow
          variant={variant}
          products={products}
          uoms={uoms}
          taxes={taxes}
          priceStep={priceStep}
          formatAmount={formatMoney}
          onCreate={onCreateLine}
          createProductHref={createProductHref}
          testIdPrefix={testIdPrefix}
        />
      ) : null}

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
function LineWithPreview({
  children,
  testId,
  colSpan,
  preview,
}: {
  children: ReactNode
  testId: string
  colSpan: number
  preview?: ReactNode
}) {
  return (
    <>
      <TableRow data-testid={testId}>{children}</TableRow>
      {preview && (
        <TableRow>
          <TableCell colSpan={colSpan} className="whitespace-normal">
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
  hasDeleteColumn,
  strong,
}: {
  label: string
  value: string
  testId: string
  hasDeleteColumn: boolean
  strong?: boolean
}) {
  return (
    <TableRow className={strong ? "font-semibold" : undefined}>
      <TableCell colSpan={5} className="text-right">
        {label}
      </TableCell>
      <TableCell className="text-right tabular-nums" data-testid={testId}>
        {value}
      </TableCell>
      {hasDeleteColumn ? <TableCell /> : null}
    </TableRow>
  )
}

function AddLineRow({
  variant,
  products,
  uoms,
  taxes,
  priceStep,
  formatAmount,
  onCreate,
  createProductHref,
  testIdPrefix,
}: {
  variant: "sales" | "purchasing"
  products: ReadonlyArray<LineGridProduct>
  uoms?: ReadonlyArray<OrderLineGridOption>
  taxes?: ReadonlyArray<OrderLineGridTaxOption>
  priceStep: number
  createProductHref?: string
  formatAmount: (value: number) => string
  onCreate: (line: NewOrderLine) => Promise<void>
  testIdPrefix: string
}) {
  const { t } = useTranslation()
  const isPurchasing = variant === "purchasing"
  const [productId, setProductId] = useState("")
  const [uomId, setUomId] = useState("")
  const [quantity, setQuantity] = useState("1")
  const [price, setPrice] = useState("")
  const [discount, setDiscount] = useState("0")
  const [taxId, setTaxId] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const product = products.find((candidate) => candidate.id === productId)
  const effectiveUomId = isPurchasing ? (uomId || product?.uomId || "") : (product?.uomId || "")
  const quantityValue = Number(quantity)
  const discountValue = discount.trim() === "" ? 0 : Number(discount)
  const priceValue = price.trim() === "" ? undefined : Number(price)

  const handleProductChange = (nextProductId: string) => {
    setProductId(nextProductId)
    if (isPurchasing) {
      const nextProduct = products.find((candidate) => candidate.id === nextProductId)
      setUomId(nextProduct?.uomId ?? "")
      if (nextProduct?.listPrice != null && price.trim() === "") {
        setPrice(String(nextProduct.listPrice))
      }
    }
  }

  const problem =
    !product
      ? t("sales.orderLines.validation.pickProduct")
      : !effectiveUomId
        ? t("sales.orderLines.validation.missingUom")
        : !(quantityValue > 0)
          ? t("sales.orderLines.validation.quantityAboveZero")
          : isPurchasing && priceValue == null
            ? t("purchasing.orderLines.validation.priceRequired", { defaultValue: "Enter a unit price" })
            : priceValue != null && !(priceValue >= 0)
              ? t("sales.orderLines.validation.nonNegativePrice")
              : !isPurchasing && !(discountValue >= 0 && discountValue <= 100)
                ? t("sales.orderLines.validation.discountRange")
                : null

  const add = async () => {
    if (problem || !product || !effectiveUomId) return
    setSaving(true)
    setError(null)
    try {
      await onCreate({
        productId: product.id,
        uomId: effectiveUomId,
        quantity: quantityValue,
        priceUnit: priceValue,
        discount: isPurchasing ? 0 : discountValue,
        ...(isPurchasing && taxId ? { taxId } : {}),
      })
      setProductId("")
      setUomId("")
      setQuantity("1")
      setPrice("")
      setDiscount("0")
      setTaxId("")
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
          <label htmlFor={`${testIdPrefix}-add-product`} className="text-xs font-medium text-muted-foreground">
            {isPurchasing ? t("purchasing.orderLines.columns.productId") : t("sales.orderLines.product")}
          </label>
          <RecordPicker
            id={`${testIdPrefix}-add-product`}
            value={productId}
            onChange={handleProductChange}
            options={products.map((candidate) => ({ value: candidate.id, label: candidate.label }))}
            placeholder={t("sales.orderLines.addProductPlaceholder")}
            searchPlaceholder={t("sales.orderLines.searchProductsPlaceholder")}
            emptyText={t("sales.orderLines.noProductMatches")}
            createHref={createProductHref}
            createLabel={t("sales.orderLines.createProduct", { defaultValue: "Create product" })}
            disabled={saving}
            data-testid={`${testIdPrefix}-add-product`}
          />
        </div>
        {isPurchasing && uoms && uoms.length > 0 ? (
          <div className="grid min-w-0 gap-1 sm:w-36">
            <label htmlFor={`${testIdPrefix}-add-uom`} className="text-xs font-medium text-muted-foreground">
              {t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" })}
            </label>
            <RecordPicker
              id={`${testIdPrefix}-add-uom`}
              value={effectiveUomId}
              onChange={setUomId}
              options={[...uoms]}
              placeholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })}
              searchPlaceholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })}
              emptyText={t("purchasing.forms.common.noChoices", { defaultValue: "No choices are available." })}
              disabled={saving}
              data-testid={`${testIdPrefix}-add-uom`}
            />
          </div>
        ) : null}
        <div className="grid gap-1">
          <label htmlFor={`${testIdPrefix}-add-qty`} className="text-xs font-medium text-muted-foreground">
            {isPurchasing ? t("purchasing.forms.fields.quantity", { defaultValue: "Quantity" }) : t("sales.orderLines.quantity")}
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
            {isPurchasing ? t("purchasing.forms.fields.unitPrice", { defaultValue: "Unit price" }) : t("sales.orderLines.unitPrice")}
          </label>
          <Input
            id={`${testIdPrefix}-add-price`}
            type="number"
            min={0}
            step={priceStep}
            value={price}
            disabled={saving}
            placeholder={
              isPurchasing
                ? product?.listPrice != null
                  ? formatAmount(product.listPrice)
                  : formatAmount(0)
                : product?.listPrice != null
                  ? t("sales.orderLines.listPrice", { price: formatAmount(product.listPrice) })
                  : t("sales.orderLines.fromPricelist")
            }
            className="text-right sm:w-36"
            data-testid={`${testIdPrefix}-add-price`}
            onChange={(event) => setPrice(event.target.value)}
          />
        </div>
        {isPurchasing && taxes && taxes.length > 0 ? (
          <div className="grid min-w-0 gap-1 sm:w-40">
            <label htmlFor={`${testIdPrefix}-add-tax`} className="text-xs font-medium text-muted-foreground">
              {t("purchasing.orderLines.tax", { defaultValue: "Tax" })}
            </label>
            <RecordPicker
              id={`${testIdPrefix}-add-tax`}
              value={taxId}
              onChange={setTaxId}
              options={[...taxes]}
              placeholder={t("purchasing.forms.createBillFromOrder.noTax", { defaultValue: "No tax" })}
              searchPlaceholder={t("purchasing.orderLines.searchTaxes", { defaultValue: "Search taxes…" })}
              emptyText={t("purchasing.forms.common.noChoices", { defaultValue: "No choices are available." })}
              disabled={saving}
              data-testid={`${testIdPrefix}-add-tax`}
            />
          </div>
        ) : !isPurchasing ? (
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
        ) : null}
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
        {isPurchasing
          ? t("purchasing.orderLines.priceHelp", {
              defaultValue: "Edit quantity, unit price or unit of measure inline while the order is a draft. Taxes are calculated when the line is saved.",
            })
          : t("sales.orderLines.priceHelp")}
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive" data-testid={`${testIdPrefix}-add-error`}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
