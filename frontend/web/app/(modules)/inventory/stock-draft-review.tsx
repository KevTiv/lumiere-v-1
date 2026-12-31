"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useCurrencyFormat } from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import type { ReviewedStockDraft } from "../../../lib/reviewed-stock-draft"
import { useDraftAction } from "./stock-draft-session"
import { reviewStockOption, type SourcingRequest } from "./supply-options-model"

export type SupplyScenario = SourcingRequest & {
  product: string
  destination: string
  unit: string
}

type Option = Parameters<typeof reviewStockOption>[1]

export function StockDraftReview({ scenario, option }: { scenario: SupplyScenario; option: Option }) {
  const review = reviewStockOption(scenario, option)
  // Replacing a quantity, offer, date or stock snapshot always closes the previous approval.
  return review && <Review key={JSON.stringify(review)} review={review} scenario={scenario} option={option} />
}

function Review({
  review,
  scenario,
  option,
}: {
  review: ReviewedStockDraft
  scenario: SupplyScenario
  option: Option
}) {
  const { t } = useTranslation()
  const { locale, money } = useCurrencyFormat()
  const { source } = review
  const action = useDraftAction(source.kind)
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (open) heading.current?.focus()
  }, [open])
  if (!action) return null

  const purchase = "offerId" in option
  const title = purchase
    ? t("operationalWorkspaces.reviewDraft.reviewPurchase")
    : t("operationalWorkspaces.reviewDraft.reviewTransfer")
  const format = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 })
  const quantity = (n: number) => format.format(n) + " " + scenario.unit
  const remaining = review.shortfall - review.draftQuantity
  const previous = action.previous
  const sameRequest =
    previous &&
    previous.productId === review.productId &&
    previous.variantId === review.variantId &&
    previous.locationId === review.locationId &&
    previous.uomId === review.uomId &&
    previous.quantity === review.quantity &&
    previous.dueDate === review.dueDate
  const sameSource =
    sameRequest &&
    (purchase && previous.source.kind === "purchase"
      ? previous.source.offerId === option.offerId &&
        previous.source.vendorId === option.vendorId &&
        previous.source.currencyId === option.currencyId
      : !purchase && previous.source.kind === "transfer" && previous.source.locationId === option.locationId)
  return (
    <div className="pt-1">
      <Button
        ref={toggle}
        className="h-auto max-w-full whitespace-normal"
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {title}
      </Button>
      {open && (
        <section
          className="mt-2 space-y-2 rounded-(--panel-radius) bg-muted/50 p-(--panel-padding)"
          aria-label={title}
          data-testid="stock-draft-review"
        >
          <h5 className="font-semibold" ref={heading} tabIndex={-1}>
            {title}
          </h5>
          {sameSource && (
            <p className="font-medium text-destructive">
              {t("operationalWorkspaces.reviewDraft.previous", {
                amount: quantity(previous.draftQuantity),
                date: previous.arrival,
              })}
              {purchase &&
                previous.source.kind === "purchase" &&
                " · " + format.format(previous.source.unitPrice) + " " + option.currency}
            </p>
          )}
          <p>
            {scenario.product} (#{review.productId})
            {review.variantId &&
              " · " + t("operationalWorkspaces.reviewDraft.variant", { id: review.variantId })}
          </p>
          <p>
            {t("operationalWorkspaces.reviewDraft.demand", {
              demand: quantity(review.quantity),
              shortfall: quantity(review.shortfall),
              date: review.dueDate,
            })}
          </p>
          <p>
            {t("operationalWorkspaces.reviewDraft.route", {
              from: purchase ? option.vendor : option.name,
              source: purchase ? option.vendorId : option.locationId,
              destination: scenario.destination,
              location: review.locationId,
            })}
          </p>
          <p className="font-medium tabular-nums">
            {t("operationalWorkspaces.reviewDraft.amount", {
              amount: quantity(review.draftQuantity),
              date: review.arrival,
            })}
          </p>
          {purchase ? (
            <>
              <p>
                {t("operationalWorkspaces.reviewDraft.offer", {
                  id: option.offerId,
                  minimum: quantity(option.minimum),
                  price: format.format(option.price) + " " + option.currency,
                  total: money(option.total, option.currency),
                })}
              </p>
              <p>{t("operationalWorkspaces.reviewDraft.freight")}</p>
            </>
          ) : (
            <>
              <p>
                {t("operationalWorkspaces.supply.reserves", {
                  available: quantity(option.available),
                  committed: quantity(option.committed),
                  minimum: quantity(option.minimum),
                })}
              </p>
              {scenario.input.tracking === "lot" && <p>{t("operationalWorkspaces.reviewDraft.lots")}</p>}
            </>
          )}
          {remaining > 0 && (
            <p className="font-medium text-destructive">
              {t("operationalWorkspaces.supply.remaining", { quantity: quantity(remaining) })}
            </p>
          )}
          {remaining < 0 && (
            <p>{t("operationalWorkspaces.reviewDraft.extra", { quantity: quantity(-remaining) })}</p>
          )}
          <p className="text-muted-foreground">{t("operationalWorkspaces.reviewDraft.notice")}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="h-auto max-w-full whitespace-normal"
              onClick={() => {
                setOpen(false)
                action.save(review)
              }}
            >
              {action.retry
                ? t("operationalWorkspaces.reviewDraft.retry")
                : t("operationalWorkspaces.reviewDraft.save")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setOpen(false)
                toggle.current?.focus()
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </section>
      )}
    </div>
  )
}
