"use client"

import { useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { useTranslation, i18n } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { tenderBalance, type PosTender, type RegisterMethod } from "@lumiere/erp-shared/pos-tenders"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"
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
  RotateCcw,
  Grid3x3,
  LayoutList,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { posProductName, posCategoryName } from "./pos-display-labels"
import {
  type POSProduct,
  type POSCartItem,
  type POSOrder,
} from "@/lib/finance-types"

type FormatAmount = (value: number) => string;

function PaymentDialog({
  total,
  paymentMethods,
  amountScale,
  pending,
  error,
  canCharge,
  fmt,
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
              <p className="text-3xl font-semibold tabular-nums">{fmt(total)}</p>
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
            {balance?.external ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={confirmed} disabled={pending}
                  onChange={(event) => setConfirmed(event.target.checked)} />
                {t("pos.payment.confirmExternal")}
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
                <p>{posProductName(item.product)}</p>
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
  /** Canonical category buckets that contain only unnamed categories. */
  fallbackCategories?: readonly string[]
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
  fallbackCategories = [],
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

  return (
    <div className={cn("flex h-full flex-col overflow-y-auto rounded-xl border bg-muted/20 md:flex-row md:overflow-hidden", className)}>

      {/* Left — Product Grid */}
      <div className="flex min-h-56 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Toolbar */}
        <div className="flex items-center gap-3 p-4 border-b bg-background">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-9 h-9"
              placeholder={t("pos.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex gap-1 p-0.5 rounded-md bg-muted">
            <Button
              variant={gridMode === "grid" ? "default" : "ghost"}
              size="icon" className="h-7 w-7"
              onClick={() => setGridMode("grid")}
            >
              <Grid3x3 className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant={gridMode === "list" ? "default" : "ghost"}
              size="icon" className="h-7 w-7"
              onClick={() => setGridMode("list")}
            >
              <LayoutList className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex gap-2 px-4 py-2.5 border-b bg-background overflow-x-auto">
          {categories.map((cat) => (
            <Button
              key={cat}
              onClick={() => setCategory(cat)}
              className={cn(
                "shrink-0 px-3 py-1 rounded-full text-xs font-medium transition-colors border",
                category === cat
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-muted-foreground border-border hover:border-primary/40"
              )}
            >
              {cat === "All" ? t("pos.categories.all") : posCategoryName(cat, fallbackCategories.includes(cat))}
            </Button>
          ))}
        </div>

        {/* Products */}
        <ScrollArea className="flex-1 p-4">
          {!register.sessions.length && setupPrompt ? (
            <div className="mx-auto max-w-sm py-6 text-center">{setupPrompt}</div>
          ) : !register.sessionId && register.sessions.length > 1 ? (
            <p className="text-sm text-muted-foreground">{t("pos.register.chooseSession")}</p>
          ) : register.productsError ? (
            <p role="alert" className="p-4 text-sm text-destructive">{register.productsError}</p>
          ) : register.productsLoading ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">{t("common.loading", { defaultValue: "Loading…" })}</p>
          ) : filteredProducts.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t("pos.register.noProducts", { defaultValue: "No products match this view." })}</p>
          ) : gridMode === "grid" ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {filteredProducts.map((product) => (
                <button
                  type="button"
                  key={product.id}
                  disabled={!register.sessionId || register.isCharging || register.needsReconciliation}
                  onClick={() => addToCart(product)}
                  className="group rounded-xl border bg-background p-3 text-left hover:border-primary/50 hover:shadow-md transition-all active:scale-95"
                >
                  <div className={cn("w-full aspect-square rounded-lg mb-3 flex items-center justify-center text-white font-bold text-2xl", product.imageColor)}>
                    {posProductName(product).slice(0, 1)}
                  </div>
                  <p className="text-sm font-semibold leading-tight truncate">{posProductName(product)}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{product.sku}</p>
                  <div className="flex items-center justify-between mt-2">
                    <span className="text-sm font-bold text-primary">{fmt(product.price)}</span>
                    <Badge variant="secondary" className="text-xs">{t("pos.cart.left", { count: product.stock })}</Badge>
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
                  disabled={!register.sessionId || register.isCharging || register.needsReconciliation}
                  onClick={() => addToCart(product)}
                  className="w-full flex items-center gap-3 p-3 rounded-lg border bg-background hover:border-primary/50 text-left transition-colors active:scale-[0.99]"
                >
                  <div className={cn("w-10 h-10 rounded-lg flex items-center justify-center text-white font-bold shrink-0", product.imageColor)}>
                    {posProductName(product).slice(0, 1)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{posProductName(product)}</p>
                    <p className="text-xs text-muted-foreground">{product.sku} · {posCategoryName(product.category, product.categoryIsFallback)}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-bold text-primary">{fmt(product.price)}</p>
                    <p className="text-xs text-muted-foreground">{t("pos.cart.inStock", { count: product.stock })}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </ScrollArea>
      </div>

      {/* Right — Cart */}
      <div className="flex min-w-0 shrink-0 flex-col border-t bg-background md:w-80 md:border-l md:border-t-0">
        {/* Cart header */}
        <div className="flex items-center justify-between p-4 border-b">
          <div className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-primary" />
            <span className="font-semibold">{t("pos.cart.title")}</span>
            {cart.length > 0 && (
              <Badge className="h-5 w-5 p-0 flex items-center justify-center text-xs rounded-full">
                {cart.reduce((s, it) => s + it.quantity, 0)}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1">
            {cart.length > 0 && (
              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" disabled={register.isCharging || register.needsReconciliation} onClick={clearCart}>
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        <div className="space-y-2 border-b p-3">
          <label className="block space-y-1 text-sm font-medium">
            <span>{t("pos.register.session", { defaultValue: "Session" })}</span>
            <Select
              value={register.sessionId}
              disabled={register.sessions.length === 0 || register.isCharging || register.needsReconciliation || cart.length > 0}
              onValueChange={register.setSessionId}
            >
              <SelectTrigger aria-label={t("pos.register.session", { defaultValue: "Session" })}>
                <SelectValue placeholder={t("pos.register.chooseSession", { defaultValue: "Choose an open session" })} />
              </SelectTrigger>
              <SelectContent>
                {register.sessions.map((session) => (
                  <SelectItem key={String(session.id)} value={String(session.id)} data-testid={`pos-register-session-${session.id}`}>
                    {session.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {!register.sessions.length && !setupPrompt ? (
            <p className="text-xs text-muted-foreground">{t("pos.register.openSessionFirst", { defaultValue: "Open a session from Administration before charging." })}</p>
          ) : !register.canCharge && register.sessionId && !register.needsReconciliation ? (
            <p className="text-xs text-muted-foreground">{t("pos.register.checkoutUnavailable", { defaultValue: "Checkout unavailable. Confirm your permissions and the session’s currency and payment methods." })}</p>
          ) : null}
          {register.sessionId && register.canCharge && (
            <p className="text-xs text-muted-foreground">
              {register.postReceipts ? t("pos.payment.integrated") : t("pos.payment.standalone")}
            </p>
          )}
          {register.needsReconciliation && register.sessionId ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p className="w-full">{t("pos.payment.pendingOrder", { amount: fmt(register.pendingTotal ?? 0) })}</p>
              <Button
                size="sm"
                disabled={register.isCharging || register.paymentMethodsLoading}
                onClick={() => void register.checkReceipt()}
              >
                {t("pos.payment.checkReceipt")}
              </Button>
              {register.retryCheckout && (
                <Button size="sm" variant="outline" disabled={register.isCharging} onClick={() => void register.retryCheckout?.()}>
                  {t("pos.payment.retry")}
                </Button>
              )}
              <Link className="font-medium text-primary underline" href={`/pos/sessions/${register.sessionId}?tab=orders`}>
                {t("pos.register.reviewSession", { defaultValue: "Review session orders" })}
              </Link>
            </div>
          ) : null}
          {register.checkoutError && !showPayment ? <p role="alert" className="text-sm text-destructive">{register.checkoutError}</p> : null}
        </div>

        {/* Cart items */}
        <ScrollArea className="flex-1">
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-muted-foreground gap-2">
              <ShoppingCart className="h-8 w-8 opacity-30" />
              <p className="text-sm">{t("pos.cart.empty")}</p>
              <p className="text-xs">{t("pos.cart.emptyHint")}</p>
            </div>
          ) : (
            <div className="p-3 space-y-2">
              {cart.map((item) => (
                <div key={item.product.id} className="flex gap-2 items-start p-2.5 rounded-lg bg-muted/40">
                  <div className={cn("w-8 h-8 rounded-md flex items-center justify-center text-white text-xs font-bold shrink-0", item.product.imageColor)}>
                    {posProductName(item.product).slice(0, 1)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium leading-tight truncate">{posProductName(item.product)}</p>
                    <p className="text-xs text-muted-foreground">{fmt(item.product.price)} {t("pos.cart.each")}</p>
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <button
                        type="button"
                        disabled={register.isCharging || register.needsReconciliation} onClick={() => updateQty(item.product.id, -1)}
                        className="w-5 h-5 rounded border flex items-center justify-center hover:bg-muted transition-colors"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="text-xs font-semibold w-5 text-center">{item.quantity}</span>
                      <button
                        type="button"
                        disabled={register.isCharging || register.needsReconciliation} onClick={() => updateQty(item.product.id, 1)}
                        className="w-5 h-5 rounded border flex items-center justify-center hover:bg-muted transition-colors"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <button type="button" disabled={register.isCharging || register.needsReconciliation} onClick={() => removeItem(item.product.id)} className="text-muted-foreground hover:text-destructive transition-colors">
                      <X className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-xs font-semibold">{fmt(item.lineTotal)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        {/* Totals */}
        <div className="p-4 border-t space-y-2">
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>{t("pos.cart.subtotal")}</span><span>{fmt(subtotal)}</span>
          </div>
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>{t("pos.cart.tax")}</span><span>{fmt(taxTotal)}</span>
          </div>
          <Separator />
          <div className="flex justify-between font-bold text-lg">
            <span>{t("pos.cart.total")}</span><span className="text-primary">{fmt(total)}</span>
          </div>

          {/* Charge button */}
          <Button
            className="w-full h-12 text-base gap-2 mt-2"
            disabled={cart.length === 0 || !register.canCharge || register.isCharging}
            onClick={() => setShowPayment(true)}
          >
            <CreditCard className="h-5 w-5" />
            {cart.length > 0 ? t("pos.cart.charge", { amount: fmt(total) }) : t("pos.cart.charge", { amount: "" })}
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
          onComplete={handlePaymentComplete}
          onClose={() => setShowPayment(false)}
        />
      ) : null}
      <ReceiptDialog order={receipt} fmt={fmt} onClose={() => {
        setShownReceiptId(lastOrder?.id ?? "")
        setReceiptOpen(false)
      }} />
    </div>
  )
}
