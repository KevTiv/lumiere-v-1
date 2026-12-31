"use client"

import { Fragment, useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { tenderBalance, type PosTender, type RegisterMethod } from "@lumiere/erp-shared/pos-tenders"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Separator } from "@/components/ui/separator"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import {
  Search,
  Plus,
  Minus,
  ShoppingCart,
  CreditCard,
  CheckCircle2,
  X,
  Receipt,
  Trash2,
  Grid3x3,
  LayoutList,
} from "lucide-react"
import { cn } from "@/lib/utils"
import {
  type POSProduct,
  type POSCartItem,
  type POSOrder,
} from "@/lib/finance-types"

/** Map each semantic/category thumbnail background to an AA-contrast (>= 4.5:1) foreground in both light and dark modes. */
const THUMBNAIL_FOREGROUND_BY_BG: Record<string, string> = {
  "bg-primary": "text-primary-foreground",
  "bg-accent": "text-accent-foreground",
  "bg-destructive": "text-destructive-foreground",
  "bg-info": "text-info-foreground",
  "bg-success": "text-success-foreground",
  "bg-warning": "text-warning-foreground",
  "bg-secondary": "text-secondary-foreground",
  "bg-muted": "text-foreground",
  "bg-card": "text-card-foreground",
}

function ProductThumbnail({ product, className }: { product: POSProduct; className: string }) {
  const foregroundClass = THUMBNAIL_FOREGROUND_BY_BG[product.imageColor] ?? "text-white dark:text-neutral-50"
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center font-bold",
        product.imageColor,
        foregroundClass,
        className
      )}
    >
      {product.name.slice(0, 1)}
    </div>
  )
}

type FormatAmount = (value: number) => string;

function PaymentDialog({
  total,
  paymentMethods,
  amountScale,
  pending,
  error,
  canCharge,
  fmt,
  renderWalletCode,
  onComplete,
  onClose,
}: {
  total: number
  paymentMethods: readonly RegisterMethod[]
  amountScale: number
  pending: boolean
  error: string | null
  canCharge: boolean
  fmt: FormatAmount
  renderWalletCode?: POSPageProps["renderWalletCode"]
  onComplete: (tenders: readonly PosTender[]) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState(paymentMethods[0]?.id ?? "")
  const [split, setSplit] = useState(false)
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const method = paymentMethods.find(({ id }) => id === selectedId)
  const inputs = split ? paymentMethods : method?.kind === "cash" ? [method] : []
  const tenders = !split && method && method.kind !== "cash"
    ? [{ methodId: method.id, amount: total }]
    : inputs.flatMap(({ id }) => amounts[id] ? [{ methodId: id, amount: Number(amounts[id]) }] : [])
  const balance = tenderBalance(total, amountScale, paymentMethods, tenders)
  const valid = balance?.remaining === 0 && (!split || tenders.length >= 2) && (!balance.external || confirmed)
  const select = (id: string, isSplit: boolean) => {
    setSplit(isSplit)
    setSelectedId(id)
    setAmounts({})
    setConfirmed(false)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <ErpModalContent size="confirmation">
        <ErpModalHeader>
          <DialogTitle>{t("pos.payment.title")}</DialogTitle>
        </ErpModalHeader>
        <ErpModalBody>
          <div className="space-y-4">
            <div className="text-center">
              <p className="text-sm text-muted-foreground">{t("pos.payment.amountDue")}</p>
              <p className="text-2xl font-semibold tabular-nums">{fmt(total)}</p>
            </div>
            <fieldset disabled={pending} className="flex flex-wrap gap-2">
              <legend className="mb-1.5 text-sm font-medium">{t("pos.payment.method", { defaultValue: "Payment method" })}</legend>
              {paymentMethods.map(({ id, label }) => (
                <Button key={id} size="sm" variant={!split && id === selectedId ? "default" : "outline"} aria-pressed={!split && id === selectedId} onClick={() => select(id, false)}>
                  {label}
                </Button>
              ))}
              {paymentMethods.length > 1 && (
                <Button size="sm" variant={split ? "default" : "outline"} aria-pressed={split} onClick={() => select("", true)}>
                  {t("pos.payment.split")}
                </Button>
              )}
            </fieldset>
            {inputs.map(({ id, label }) => (
              <label key={id} className="block space-y-1.5 text-sm font-medium">
                <span>{split ? label : t("pos.payment.amountTendered")}</span>
                <Input
                  type="number" step={1 / amountScale} min={0} value={amounts[id] ?? ""} disabled={pending}
                  onChange={(event) => {
                    setAmounts({ ...amounts, [id]: event.target.value })
                    setConfirmed(false)
                  }}
                />
              </label>
            ))}
            <div role="status" className="text-sm tabular-nums">
              {!balance ? <span className="text-destructive">{t("pos.payment.invalid")}</span>
                : balance.remaining > 0 ? <span>{t("pos.payment.remaining")} {fmt(balance.remaining)}</span>
                : balance.change > 0 ? <span>{t("pos.payment.change")} {fmt(balance.change)}</span> : null}
            </div>
            {renderWalletCode && balance?.remaining === 0 ? tenders.map(({ methodId, amount }) => {
              const wallet = paymentMethods.find(({ id, kind }) => id === methodId && kind === "digitalwallet")
              return wallet && amount > 0 ? <Fragment key={methodId}>{renderWalletCode(wallet.label, amount)}</Fragment> : null
            }) : null}
            {balance?.external ? (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={confirmed}
                  disabled={pending}
                  onCheckedChange={(checked) => setConfirmed(checked === true)}
                />
                <span>{t("pos.payment.confirmExternal")}</span>
              </label>
            ) : null}
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          </div>
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!canCharge || !valid || pending} onClick={() => void onComplete(tenders)}>
            <CheckCircle2 className="h-4 w-4" />
            {pending
              ? t("common.loading", { defaultValue: "Loading…" })
              : t("pos.payment.record", { defaultValue: "Record payment" })}
          </Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

// ── Receipt Dialog ─────────────────────────────────────────────────────────────
function ReceiptDialog({ order, fmt, onClose }: { order: POSOrder | null; fmt: FormatAmount; onClose: () => void }) {
  const { t } = useTranslation()
  if (!order) return null
  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && onClose()}>
      <ErpModalContent size="confirmation">
        <ErpModalHeader>
          <DialogTitle>{t("pos.receipt.title")}</DialogTitle>
        </ErpModalHeader>
        <ErpModalBody spacing="compact" className="font-mono text-sm">
          <div className="text-center space-y-0.5">
            <p className="text-muted-foreground text-xs">{new Date(order.createdAt).toLocaleString()}</p>
            <p className="text-xs">{t("pos.receipt.orderNumber", { number: order.orderNumber })}</p>
          </div>
          <Separator />
          {order.items.map((item) => (
            <div key={item.product.id} className="flex flex-wrap justify-between gap-2">
              <div className="min-w-0 flex-1 basis-28">
                <p>{item.product.name}</p>
                <p className="text-muted-foreground text-xs">{item.quantity} x {fmt(item.product.price)}</p>
              </div>
              <span className="max-w-full">{fmt(item.lineTotal)}</span>
            </div>
          ))}
          <Separator />
          <div className="space-y-1">
            <div className="flex justify-between text-muted-foreground"><span>{t("pos.receipt.subtotal")}</span><span>{fmt(order.subtotal)}</span></div>
            <div className="flex justify-between text-muted-foreground"><span>{t("pos.receipt.tax")}</span><span>{fmt(order.taxTotal)}</span></div>
            <div className="flex justify-between font-bold text-base"><span>{t("pos.receipt.total")}</span><span>{fmt(order.total)}</span></div>
            {order.tenders?.map(({ label, amount }, index) => (
              <div key={index} className="flex justify-between gap-2"><span>{label}</span><span>{fmt(amount)}</span></div>
            ))}
            {order.change > 0 && (
              <div className="flex justify-between text-success"><span>{t("pos.receipt.change")}</span><span>{fmt(order.change)}</span></div>
            )}
          </div>
          <Separator />
          <p className="text-center text-muted-foreground text-xs">{t("pos.receipt.thankYou")}</p>
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" className="w-full" onClick={onClose}>{t("pos.receipt.close")}</Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

// ── Main POS Page ──────────────────────────────────────────────────────────────
export interface POSPageProps {
  className?: string
  setupPrompt?: ReactNode
  /** Payer instructions for a digital-wallet tender, such as a code to dial. */
  renderWalletCode?: (methodLabel: string, amount: number) => ReactNode
  // State
  cart: POSCartItem[]
  search: string
  category: string
  gridMode: "grid" | "list"
  showPayment: boolean
  lastOrder: POSOrder | null
  // Derived
  filteredProducts: POSProduct[]
  subtotal: number
  taxTotal: number
  total: number
  categories: string[]
  register: {
    sessions: readonly { id: unknown; name: string }[]
    sessionId: string
    setSessionId: (id: string) => void
    paymentMethods: readonly RegisterMethod[]
    paymentMethodsLoading: boolean
    currency: string | null
    canCharge: boolean
    isCharging: boolean
    checkoutError: string | null
    needsReconciliation: boolean
    amountScale: number
    postReceipts?: boolean
    pendingTotal?: number
    checkReceipt: () => Promise<void>
    retryCheckout?: () => Promise<void>
    productsLoading: boolean
    productsError: string | null
  }
  // Setters
  setSearch: (v: string) => void
  setCategory: (v: string) => void
  setGridMode: (v: "grid" | "list") => void
  setShowPayment: (v: boolean) => void
  // Handlers
  addToCart: (product: POSProduct) => void
  updateQty: (id: string, delta: number) => void
  removeItem: (id: string) => void
  clearCart: () => void
  handlePaymentComplete: (tenders: readonly PosTender[]) => Promise<void>
}

export function POSPage({
  className,
  setupPrompt,
  renderWalletCode,
  cart,
  search,
  category,
  gridMode,
  showPayment,
  lastOrder,
  filteredProducts,
  subtotal,
  taxTotal,
  total,
  categories,
  register,
  setSearch,
  setCategory,
  setGridMode,
  setShowPayment,
  addToCart,
  updateQty,
  removeItem,
  clearCart,
  handlePaymentComplete,
}: POSPageProps) {
  const { t, i18n } = useTranslation()
  const fmt = useMemo(() => new Intl.NumberFormat(i18n.language, register.currency
    ? { style: "currency", currency: register.currency, minimumFractionDigits: Math.log10(register.amountScale), maximumFractionDigits: Math.log10(register.amountScale) }
    : { maximumFractionDigits: 2 }).format, [i18n.language, register.currency, register.amountScale])
  const [receiptOpen, setReceiptOpen] = useState(false)
  const [shownReceiptId, setShownReceiptId] = useState("")
  const receipt = lastOrder && (receiptOpen || shownReceiptId !== lastOrder.id) ? lastOrder : null

  const [showCart, setShowCart] = useState(false)
  const cartLocked = register.isCharging || register.needsReconciliation
  const needsSession = !register.sessionId && register.sessions.length > 1
  const requiresCart = needsSession || register.needsReconciliation
  const cartVisible = showCart || requiresCart
  const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0)

  return (
    <div
      className={cn(
        "@container/register flex h-full min-h-0 flex-col overflow-hidden rounded-(--panel-radius) border bg-muted/20",
        className
      )}
    >
      {/* Both panes stay mounted so switching preserves filters and scroll positions. */}
      <div className="flex shrink-0 gap-1 border-b bg-background p-2 @3xl/register:hidden">
        <Button
          variant={cartVisible ? "ghost" : "secondary"}
          aria-pressed={!cartVisible}
          disabled={requiresCart}
          onClick={() => setShowCart(false)}
          className="min-w-0 flex-1 px-2"
        >
          {t("pos.products")}
        </Button>
        <Button
          variant={cartVisible ? "secondary" : "default"}
          aria-pressed={cartVisible}
          onClick={() => setShowCart(true)}
          className="h-auto min-h-9 min-w-0 flex-[2] flex-wrap gap-x-2 gap-y-0 whitespace-normal px-2 py-1 [overflow-wrap:anywhere]"
        >
          <ShoppingCart aria-hidden="true" />
          <span>
            {t("pos.cart.title")} ({itemCount})
          </span>
          <span className="font-semibold tabular-nums">{fmt(total)}</span>
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cn("min-w-0 flex-1 flex-col @3xl/register:flex", cartVisible ? "hidden" : "flex")}>
          <div className="flex shrink-0 items-center gap-2 border-b bg-background p-(--panel-padding)" data-testid="pos-search-row">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                aria-label={t("pos.searchPlaceholder")}
                placeholder={t("pos.productHint")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="flex gap-1">
              <Button
                variant={gridMode === "grid" ? "default" : "ghost"}
                size="icon"
                aria-label={t("common.entityView.gridView")}
                aria-pressed={gridMode === "grid"}
                onClick={() => setGridMode("grid")}
              >
                <Grid3x3 />
              </Button>
              <Button
                variant={gridMode === "list" ? "default" : "ghost"}
                size="icon"
                aria-label={t("common.entityView.listView")}
                aria-pressed={gridMode === "list"}
                onClick={() => setGridMode("list")}
              >
                <LayoutList />
              </Button>
            </div>
          </div>

          {/* Category Pills */}
          <div className="flex shrink-0 gap-2 overflow-x-auto border-b bg-background px-3 py-2" data-testid="pos-category-row">
            {categories.map((cat) => (
              <Button
                key={cat}
                aria-pressed={category === cat}
                onClick={() => setCategory(cat)}
                className={cn(
                  "shrink-0 px-3 py-1 rounded-full text-xs font-medium transition-colors border",
                  category === cat
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-muted-foreground border-border hover:border-primary/40"
                )}
              >
                {cat === "All" ? t("pos.categories.all") : cat}
              </Button>
            ))}
          </div>

          {/* Products */}
          <div className="min-h-0 flex-1 overflow-y-auto p-(--panel-padding)" data-testid="pos-catalog">
            {!register.sessions.length && setupPrompt ? (
              <div className="mx-auto max-w-sm py-6 text-center">{setupPrompt}</div>
            ) : needsSession ? (
              <p className="text-sm text-muted-foreground">{t("pos.register.chooseSession")}</p>
            ) : register.productsError ? (
              <p role="alert" className="px-(--panel-padding) py-(--item-padding) text-sm text-destructive">
                {register.productsError}
              </p>
            ) : register.productsLoading ? (
              <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
                {t("common.loading", { defaultValue: "Loading…" })}
              </p>
            ) : filteredProducts.length === 0 ? (
              <p className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
                {t("pos.register.noProducts", { defaultValue: "No products match this view." })}
              </p>
            ) : gridMode === "grid" ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-2 @lg/register:grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] @lg/register:gap-3">
                {filteredProducts.map((product) => (
                  <button
                    type="button"
                    key={product.id}
                    disabled={!register.sessionId || cartLocked}
                    onClick={() => addToCart(product)}
                    className="flex min-w-0 flex-col rounded-(--control-radius) border border-border bg-card p-2 text-left text-card-foreground transition-colors [overflow-wrap:anywhere] hover:border-primary/60 hover:shadow-md @lg/register:p-3"
                  >
                    <ProductThumbnail
                      product={product}
                      className="mb-2 aspect-[3/2] w-full rounded-lg text-2xl"
                    />
                    <p className="text-sm font-semibold leading-tight">{product.name}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{product.sku}</p>
                    <div className="mt-auto flex w-full flex-wrap items-center justify-between gap-1 pt-2">
                      <span className="text-sm font-bold text-primary">{fmt(product.price)}</span>
                      <Badge variant="secondary" className="text-xs">
                        {t("pos.cart.left", { count: product.stock })}
                      </Badge>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                {filteredProducts.map((product) => (
                  <button
                    type="button"
                    key={product.id}
                    disabled={!register.sessionId || cartLocked}
                    onClick={() => addToCart(product)}
                    className="w-full flex items-center gap-3 px-(--panel-padding) py-(--item-padding) rounded-(--control-radius) border border-border bg-card text-card-foreground hover:border-primary/60 text-left transition-colors active:scale-[0.99]"
                  >
                    <ProductThumbnail product={product} className="size-10 rounded-lg" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold [overflow-wrap:anywhere]">{product.name}</p>
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {product.sku} · {product.category}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold text-primary">{fmt(product.price)}</p>
                      <p className="text-xs text-muted-foreground">
                        {t("pos.cart.inStock", { count: product.stock })}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right — Cart */}
        <div
          className={cn(
            "w-full min-w-0 shrink-0 flex-col bg-background @3xl/register:flex @3xl/register:w-80 @3xl/register:border-l",
            cartVisible ? "flex" : "hidden"
          )}
        >
          {/* Cart header */}
          <div className="flex shrink-0 items-center justify-between border-b px-(--panel-padding) py-1 @3xl/register:py-(--panel-padding)" data-testid="pos-cart-header">
            <div className="flex min-h-(--control-height) items-center gap-2">
              <ShoppingCart className="h-5 w-5 text-primary" />
              <span className="font-semibold">{t("pos.cart.title")}</span>
              {cart.length > 0 && (
                <Badge className="h-5 min-w-5 rounded-full px-1 text-xs">{itemCount}</Badge>
              )}
            </div>
            <div className="flex items-center gap-1">
              {cart.length > 0 && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("pos.cart.clear")}
                  className="text-muted-foreground hover:text-destructive"
                  disabled={cartLocked}
                  onClick={clearCart}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* The first two rows match the search and category rows, so the dividers meet. */}
            <div className="border-b px-3 py-2" data-testid="pos-session-row">
              <label>
                <span className="sr-only">{t("pos.register.session", { defaultValue: "Session" })}</span>
                <Select
                  value={register.sessionId}
                  disabled={
                    register.sessions.length === 0 ||
                    register.isCharging ||
                    register.needsReconciliation ||
                    cart.length > 0
                  }
                  onValueChange={register.setSessionId}
                >
                  <SelectTrigger aria-label={t("pos.register.session", { defaultValue: "Session" })}>
                    <SelectValue
                      placeholder={t("pos.register.chooseSession", {
                        defaultValue: "Choose an open session",
                      })}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {register.sessions.map((session) => (
                      <SelectItem
                        key={String(session.id)}
                        value={String(session.id)}
                        data-testid={`pos-register-session-${session.id}`}
                      >
                        {session.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </div>
            <div className="space-y-2 border-b p-3 empty:hidden">
              {!register.sessions.length && !setupPrompt ? (
                <p className="text-xs text-muted-foreground">
                  {t("pos.register.openSessionFirst", {
                    defaultValue: "Open a session from Administration before charging.",
                  })}
                </p>
              ) : !register.canCharge && register.sessionId && !register.needsReconciliation ? (
                <p className="text-xs text-muted-foreground">
                  {t("pos.register.checkoutUnavailable", {
                    defaultValue:
                      "Checkout unavailable. Confirm your permissions and the session’s currency and payment methods.",
                  })}
                </p>
              ) : null}
              {register.sessionId && register.canCharge && (
                <p className="text-xs text-muted-foreground">
                  {register.postReceipts ? t("pos.payment.integrated") : t("pos.payment.standalone")}
                </p>
              )}
              {register.needsReconciliation && register.sessionId ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <p className="w-full">
                    {t("pos.payment.pendingOrder", { amount: fmt(register.pendingTotal ?? 0) })}
                  </p>
                  <Button
                    size="sm"
                    disabled={register.isCharging || register.paymentMethodsLoading}
                    onClick={() => void register.checkReceipt()}
                  >
                    {t("pos.payment.checkReceipt")}
                  </Button>
                  {register.retryCheckout && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={register.isCharging}
                      onClick={() => void register.retryCheckout?.()}
                    >
                      {t("pos.payment.retry")}
                    </Button>
                  )}
                  <Link
                    className="font-medium text-primary underline"
                    href={`/pos/sessions/${register.sessionId}?tab=orders`}
                  >
                    {t("pos.register.reviewSession", { defaultValue: "Review session orders" })}
                  </Link>
                </div>
              ) : null}
              {register.checkoutError && !showPayment ? (
                <p role="alert" className="text-sm text-destructive">
                  {register.checkoutError}
                </p>
              ) : null}
            </div>

            {/* Cart items */}
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-40 text-muted-foreground gap-2">
                <ShoppingCart className="size-5 opacity-30" />
                <p className="text-sm">{t("pos.cart.empty")}</p>
                <p className="text-xs">{t("pos.cart.emptyHint")}</p>
              </div>
            ) : (
              <div className="space-y-2 p-2">
                {cart.map((item) => (
                  <div key={item.product.id} className="flex items-start gap-2 rounded-lg bg-muted/40 p-2">
                    <ProductThumbnail product={item.product} className="size-8 rounded-md text-xs" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium leading-tight [overflow-wrap:anywhere]">
                        {item.product.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {fmt(item.product.price)} {t("pos.cart.each")}
                      </p>
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <button
                          type="button"
                          aria-label={t("pos.cart.decrease", { product: item.product.name })}
                          disabled={cartLocked}
                          onClick={() => updateQty(item.product.id, -1)}
                          className="size-8 rounded-md border bg-background pointer-coarse:size-11 flex items-center justify-center hover:bg-muted transition-colors"
                        >
                          <Minus className="size-3.5" />
                        </button>
                        <span className="min-w-5 text-center text-sm font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={t("pos.cart.increase", { product: item.product.name })}
                          disabled={cartLocked}
                          onClick={() => updateQty(item.product.id, 1)}
                          className="size-8 rounded-md border bg-background pointer-coarse:size-11 flex items-center justify-center hover:bg-muted transition-colors"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("pos.cart.remove", { product: item.product.name })}
                        disabled={cartLocked}
                        onClick={() => removeItem(item.product.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <X />
                      </Button>
                      <span className="text-xs font-semibold">{fmt(item.lineTotal)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Totals */}
          <div className="shrink-0 space-y-1.5 border-t p-(--panel-padding) tabular-nums">
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{t("pos.cart.subtotal")}</span>
              <span>{fmt(subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{t("pos.cart.tax")}</span>
              <span>{fmt(taxTotal)}</span>
            </div>
            <Separator />
            <div className="flex justify-between font-bold text-xl">
              <span>{t("pos.cart.total")}</span>
              <span className="text-primary">{fmt(total)}</span>
            </div>

            {/* Charge button */}
            <Button
              className="w-full h-12 text-base gap-2 mt-2"
              disabled={cart.length === 0 || !register.canCharge || cartLocked}
              onClick={() => setShowPayment(true)}
            >
              <CreditCard className="h-5 w-5" />
              {cart.length > 0
                ? t("pos.cart.charge", { amount: fmt(total) })
                : t("pos.cart.charge", { amount: "" })}
            </Button>

            {lastOrder && (
              <Button
                variant="outline"
                size="sm"
                className="w-full gap-1.5 text-xs"
                onClick={() => setReceiptOpen(true)}
              >
                <Receipt className="h-3.5 w-3.5" />
                {t("pos.cart.reprintReceipt", { number: lastOrder.orderNumber })}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Dialogs */}
      {showPayment ? (
        <PaymentDialog
          total={total}
          paymentMethods={register.paymentMethods}
          amountScale={register.amountScale}
          pending={register.isCharging}
          error={register.checkoutError}
          canCharge={register.canCharge}
          fmt={fmt}
          renderWalletCode={renderWalletCode}
          onComplete={handlePaymentComplete}
          onClose={() => setShowPayment(false)}
        />
      ) : null}
      <ReceiptDialog
        order={receipt}
        fmt={fmt}
        onClose={() => {
          setShownReceiptId(lastOrder?.id ?? "")
          setReceiptOpen(false)
        }}
      />
    </div>
  )
}
