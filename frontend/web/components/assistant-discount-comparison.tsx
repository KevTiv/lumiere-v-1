"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { parseDiscountComparison, type DiscountComparison } from "@/lib/product-discount-comparison"

export function AssistantDiscountComparison({
  companyId,
  productIds,
  onDismiss,
}: {
  companyId: number
  productIds: readonly string[]
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  const active = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<"denied" | "unavailable">()
  const [result, setResult] = useState<DiscountComparison>()
  useEffect(() => () => active.current?.abort(), [])

  async function compare() {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setPending(true)
    setFailure(undefined)
    try {
      const response = await fetch("/api/ai/product-discount-comparison", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId: String(companyId), productIds }),
        signal: request.signal,
      })
      if (request.signal.aborted) return
      if (!response.ok) {
        setFailure(response.status === 403 ? "denied" : "unavailable")
        return
      }
      const comparison = parseDiscountComparison(await response.json(), productIds)
      if (!request.signal.aborted) setResult(comparison)
    } catch {
      if (!request.signal.aborted) setFailure("unavailable")
    } finally {
      active.current = null
      if (!request.signal.aborted) setPending(false)
    }
  }

  return (
    <section className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm" aria-label={t("aiChat.discountComparison.title", { defaultValue: "Discount room" })}>
      <p className="font-medium">{t("aiChat.discountComparison.question", {
        count: productIds.length,
        defaultValue: "Which of the {{count}} selected products has the most room to discount?",
      })}</p>
      {result ? (
        <p role="status">{result.outcome === "winner"
          ? t("aiChat.discountComparison.winner", {
            product: result.product.name,
            defaultValue: "{{product}} has the most room to discount as a percentage of its current list price.",
          })
          : result.outcome === "tie"
            ? t("aiChat.discountComparison.tie", { defaultValue: "The highest discount room is tied." })
            : t("aiChat.discountComparison.unavailable", { defaultValue: "The selected products could not be compared." })}</p>
      ) : null}
      {failure ? (
        <p role="alert">{failure === "denied"
          ? t("aiChat.discountComparison.denied", { defaultValue: "Your company policy or product access does not permit this comparison." })
          : t("aiChat.discountComparison.failed", { defaultValue: "The comparison is unavailable. Try again." })}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!result ? <Button type="button" size="sm" onClick={() => void compare()} disabled={pending}>
          {pending
            ? t("aiChat.discountComparison.running", { defaultValue: "Comparing…" })
            : t("aiChat.discountComparison.run", { defaultValue: "Compare products" })}
        </Button> : null}
        <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
          {t("aiChat.discountComparison.dismiss", { defaultValue: "Dismiss" })}
        </Button>
      </div>
    </section>
  )
}
