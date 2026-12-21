"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  ChevronDown,
  Search,
  Plus,
  Minus,
  ShoppingCart,
  CreditCard,
  Banknote,
  Wallet,
  CheckCircle2,
  X,
  Receipt,
  RotateCcw,
  Tag,
  Grid3x3,
  LayoutList,
} from "lucide-react"
import { cn } from "@/lib/utils"
import {
  type POSProduct,
  type POSCartItem,
  type POSOrder,
  type POSPaymentMethod,
} from "@/lib/finance-types"

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n)

function ProductThumbnail({ product, className }: { product: POSProduct; className: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center font-bold",
        product.imageColor,
        product.imageColor === "bg-accent" ? "text-accent-foreground" : "text-white",
        className
      )}
    >
      {product.name.slice(0, 1)}
    </div>
  )
}

// ── Payment Dialog ─────────────────────────────────────────────────────────────
function PaymentDialog({
  open,
  total,
  onComplete,
  onClose,
}: {
  open: boolean
  total: number
  onComplete: (method: POSPaymentMethod, tendered: number) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [method, setMethod] = useState<POSPaymentMethod>("cash")
  const [tendered, setTendered] = useState("")
  const [done, setDone] = useState(false)

  const tenderedNum = parseFloat(tendered) || 0
  const change = Math.max(0, tenderedNum - total)

  const quickAmounts = [
    Math.ceil(total),
    Math.ceil(total / 5) * 5,
    Math.ceil(total / 10) * 10,
    Math.ceil(total / 20) * 20,
  ].filter((v, i, a) => a.indexOf(v) === i)

  const handleCharge = () => {
    setDone(true)
    setTimeout(() => {
      onComplete(method, method === "cash" ? tenderedNum : total)
      setDone(false)
      setTendered("")
    }, 1400)
  }

  const paymentMethods = [
    { id: "cash" as const, label: t("pos.payment.methods.cash"), icon: Banknote },
    { id: "card" as const, label: t("pos.payment.methods.card"), icon: CreditCard },
    { id: "split" as const, label: t("pos.payment.methods.split"), icon: Wallet },
  ]

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="confirmation" layout="bounded">
        <DialogHeader>
          <DialogTitle className="text-xl">{t("pos.payment.title")}</DialogTitle>
        </DialogHeader>

        <DialogBody className="-mx-1 space-y-4 px-1">
          {done ? (
            <div className="flex flex-col items-center py-10 gap-4">
              <div className="w-16 h-16 rounded-full bg-success/10 flex items-center justify-center">
                <CheckCircle2 className="h-9 w-9 text-success" />
              </div>
              <p className="text-2xl font-bold text-success">{t("pos.payment.complete")}</p>
              {method === "cash" && change > 0 && (
                <p className="text-lg text-muted-foreground">{t("pos.payment.change")}: <strong>{fmt(change)}</strong></p>
              )}
            </div>
          ) : (
            <>
              {/* Total */}
              <div className="text-center py-4">
                <p className="text-sm text-muted-foreground uppercase tracking-wider">{t("pos.payment.amountDue")}</p>
                <p className="text-5xl font-black text-primary mt-1">{fmt(total)}</p>
              </div>

              {/* Method selector */}
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2">
                {paymentMethods.map(({ id, label, icon: Icon }) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={method === id}
                    onClick={() => setMethod(id)}
                    className={cn(
                      "flex min-w-0 flex-col items-center gap-1.5 px-2 py-3 rounded-lg border-2 text-sm font-medium transition-colors",
                      method === id
                        ? "border-primary bg-primary/5 text-primary"
                        : "border-border text-muted-foreground hover:border-primary/40"
                    )}
                  >
                    <Icon className="h-5 w-5" />
                    {label}
                  </button>
                ))}
              </div>

              {/* Cash tendered */}
              {method === "cash" && (
                <div className="space-y-3">
                  <Input
                    type="number"
                    aria-label={t("pos.payment.amountTendered")}
                    placeholder={t("pos.payment.amountTendered")}
                    value={tendered}
                    onChange={(e) => setTendered(e.target.value)}
                    className="text-2xl h-14 text-center font-bold"
                  />
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2">
                    {quickAmounts.map((amt) => (
                      <button
                        type="button"
                        key={amt}
                        onClick={() => setTendered(String(amt))}
                        className="min-w-0 rounded-md bg-muted px-2 py-2 hover:bg-muted/80 text-sm font-medium transition-colors"
                      >
                        {fmt(amt)}
                      </button>
                    ))}
                  </div>
                  {tenderedNum > 0 && (
                    <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-muted p-3 text-sm font-medium">
                      <span>{t("pos.payment.change")}</span>
                      <span className={cn(change >= 0 ? "text-success" : "text-destructive")}>
                        {fmt(change)}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </DialogBody>

        {!done && (
          <DialogFooter>
            <Button variant="outline" onClick={onClose} className="flex-1">{t("common.cancel")}</Button>
            <Button
              onClick={handleCharge}
              className="flex-1 gap-2"
              disabled={method === "cash" && tenderedNum < total}
            >
              <CheckCircle2 className="h-4 w-4" />
              {t("pos.payment.charge", { amount: fmt(total) })}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ── Receipt Dialog ─────────────────────────────────────────────────────────────
function ReceiptDialog({ order, onClose }: { order: POSOrder | null; onClose: () => void }) {
  const { t } = useTranslation()
  if (!order) return null
  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="confirmation" layout="bounded">
        <DialogHeader>
          <DialogTitle>{t("pos.receipt.title")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3 font-mono text-sm">
          <div className="text-center space-y-0.5">
            <p className="font-bold text-base">{t("pos.receipt.storeName")}</p>
            <p className="text-muted-foreground text-xs">{t("pos.receipt.storeAddress")}</p>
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
            {order.paymentMethod === "cash" && order.change > 0 && (
              <div className="flex justify-between text-success"><span>{t("pos.receipt.change")}</span><span>{fmt(order.change)}</span></div>
            )}
          </div>
          <Separator />
          <p className="text-center text-muted-foreground text-xs">{t("pos.receipt.thankYou")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" className="w-full" onClick={onClose}>{t("pos.receipt.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Main POS Page ──────────────────────────────────────────────────────────────
export interface POSPageProps {
  className?: string
  // State
  cart: POSCartItem[]
  search: string
  category: string
  gridMode: "grid" | "list"
  showPayment: boolean
  lastOrder: POSOrder | null
  discountCode: string
  orderDiscount: number
  // Derived
  filteredProducts: POSProduct[]
  subtotal: number
  taxTotal: number
  discountTotal: number
  total: number
  categories: string[]
  terminals: Record<string, unknown>[]
  posLifecycleError: string | null
  isPosLifecyclePending: boolean
  // Setters
  setSearch: (v: string) => void
  setCategory: (v: string) => void
  setGridMode: (v: "grid" | "list") => void
  setShowPayment: (v: boolean) => void
  setLastOrder: (order: POSOrder | null) => void
  setDiscountCode: (v: string) => void
  // Handlers
  addToCart: (product: POSProduct) => void
  updateQty: (id: string, delta: number) => void
  removeItem: (id: string) => void
  clearCart: () => void
  applyDiscount: () => void
  handlePaymentComplete: (method: POSPaymentMethod, tendered: number) => void
  onOpenPosAction: (action: string) => void
}

const registerActions = [
  "createTerminal",
  "createConfig",
  "updateTerminal",
  "openSession",
  "activateConfig",
  "deactivateConfig",
  "computeTotals",
  "closeSession",
] as const

export function POSPage({
  className,
  cart,
  search,
  category,
  gridMode,
  showPayment,
  lastOrder,
  discountCode,
  orderDiscount,
  filteredProducts,
  subtotal,
  taxTotal,
  discountTotal,
  total,
  categories,
  terminals,
  posLifecycleError,
  isPosLifecyclePending,
  setSearch,
  setCategory,
  setGridMode,
  setShowPayment,
  setLastOrder,
  setDiscountCode,
  addToCart,
  updateQty,
  removeItem,
  clearCart,
  applyDiscount,
  handlePaymentComplete,
  onOpenPosAction,
}: POSPageProps) {
  const { t } = useTranslation()

  const [showCart, setShowCart] = useState(false)
  const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0)

  return (
    <div
      className={cn(
        "@container/register flex h-full min-h-0 flex-col overflow-hidden rounded-xl border bg-muted/20",
        className
      )}
    >
      {/* Both panes stay mounted so switching preserves filters and scroll positions. */}
      <div className="flex shrink-0 gap-1 border-b bg-background p-2 @3xl/register:hidden">
        <Button
          variant={showCart ? "ghost" : "secondary"}
          aria-pressed={!showCart}
          onClick={() => setShowCart(false)}
          className="min-w-0 flex-1 px-2"
        >
          {t("pos.products")}
        </Button>
        <Button
          variant={showCart ? "secondary" : "default"}
          aria-pressed={showCart}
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
        <div className={cn("min-w-0 flex-1 flex-col @3xl/register:flex", showCart ? "hidden" : "flex")}>
          <div className="flex shrink-0 items-center gap-2 border-b bg-background p-3">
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
          <div className="flex shrink-0 gap-2 overflow-x-auto border-b bg-background px-3 py-2">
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
          <div className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="pos-catalog">
            {gridMode === "grid" ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-2 @lg/register:grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] @lg/register:gap-3">
                {filteredProducts.map((product) => (
                  <button
                    type="button"
                    key={product.id}
                    onClick={() => addToCart(product)}
                    className="flex min-w-0 flex-col rounded-xl border bg-background p-2 text-left transition-colors [overflow-wrap:anywhere] hover:border-primary/50 hover:shadow-md @lg/register:p-3"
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
                    onClick={() => addToCart(product)}
                    className="w-full flex items-center gap-3 p-3 rounded-lg border bg-background hover:border-primary/50 text-left transition-colors active:scale-[0.99]"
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
            showCart ? "flex" : "hidden"
          )}
        >
          {/* Cart header */}
          <div className="flex shrink-0 items-center justify-between border-b px-3 py-1 @3xl/register:py-2">
            <div className="flex items-center gap-2">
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
                  onClick={clearCart}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <details className="group/operations border-b px-3">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium">
                {t("pos.admin.operations")}
                <Badge variant="outline" className="ml-auto">
                  {t("pos.terminalCount", { count: terminals.length })}
                </Badge>
                <ChevronDown className="size-4 transition-transform group-open/operations:rotate-180" />
              </summary>
              <div className="grid grid-cols-2 gap-1.5 pb-3">
                {registerActions.map((action) => (
                  <Button
                    key={action}
                    size="sm"
                    variant="outline"
                    className="h-auto min-h-8 whitespace-normal px-1 py-1 pointer-coarse:min-h-11"
                    disabled={isPosLifecyclePending}
                    onClick={() => onOpenPosAction(action)}
                  >
                    {t(`pos.admin.forms.${action}.submit`)}
                  </Button>
                ))}
              </div>
            </details>
            {posLifecycleError ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive">
                {posLifecycleError}
              </p>
            ) : null}

            {/* Cart items */}
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-40 text-muted-foreground gap-2">
                <ShoppingCart className="h-8 w-8 opacity-30" />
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
                          onClick={() => updateQty(item.product.id, -1)}
                          className="size-8 rounded-md border bg-background pointer-coarse:size-11 flex items-center justify-center hover:bg-muted transition-colors"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="min-w-5 text-center text-sm font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={t("pos.cart.increase", { product: item.product.name })}
                          onClick={() => updateQty(item.product.id, 1)}
                          className="size-8 rounded-md border bg-background pointer-coarse:size-11 flex items-center justify-center hover:bg-muted transition-colors"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("pos.cart.remove", { product: item.product.name })}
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

            {/* Discount */}
            {cart.length > 0 && (
              <div className="px-2 pb-2">
                <div className="flex gap-1.5">
                  <div className="relative min-w-0 flex-1">
                    <Tag className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      className="pl-8"
                      aria-label={t("pos.discountCode")}
                      placeholder={t("pos.discountCode")}
                      value={discountCode}
                      onChange={(e) => setDiscountCode(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && applyDiscount()}
                    />
                  </div>
                  <Button variant="outline" onClick={applyDiscount}>
                    {t("pos.apply")}
                  </Button>
                </div>
                {orderDiscount > 0 && (
                  <p className="text-xs text-success mt-1 pl-1">
                    {t("pos.cart.discountApplied", { pct: orderDiscount })}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Totals */}
          <div className="shrink-0 space-y-1.5 border-t p-3 tabular-nums">
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{t("pos.cart.subtotal")}</span>
              <span>{fmt(subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{t("pos.cart.tax")}</span>
              <span>{fmt(taxTotal)}</span>
            </div>
            {orderDiscount > 0 && (
              <div className="flex justify-between text-sm text-success">
                <span>{t("pos.cart.discount", { pct: orderDiscount })}</span>
                <span>-{fmt(discountTotal)}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between font-bold text-lg">
              <span>{t("pos.cart.total")}</span>
              <span className="text-primary">{fmt(total)}</span>
            </div>

            {/* Charge button */}
            <Button
              className="mt-2 h-12 w-full gap-2 text-base"
              disabled={cart.length === 0}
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
                onClick={() => setLastOrder(lastOrder)}
              >
                <Receipt className="h-3.5 w-3.5" />
                {t("pos.cart.reprintReceipt", { number: lastOrder.orderNumber })}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Dialogs */}
      <PaymentDialog
        open={showPayment}
        total={total}
        onComplete={handlePaymentComplete}
        onClose={() => setShowPayment(false)}
      />
      <ReceiptDialog order={lastOrder} onClose={() => setLastOrder(null)} />
    </div>
  )
}
