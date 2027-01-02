"use client"

import Link from "next/link"
import { AlertTriangle, PackageCheck } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "@lumiere/ui/components/process-tree"
import type { OrderToCashScope } from "@lumiere/query-hooks/hooks/order-to-cash"
import type { PurchaseHandoffProjection } from "@lumiere/query-hooks/hooks/purchase-order-handoffs"
import { CrossRecordLinks } from "../../../components/order-handoff-links"
import { purchaseDiscrepancies, purchaseDiscrepancyHandoffs, type PurchaseDiscrepancy, type PurchaseDiscrepancyRow } from "./purchase-discrepancies"

interface PurchaseDiscrepancyPanelProps {
  scope: OrderToCashScope
  partialQueue: readonly PurchaseDiscrepancyRow[]
  overBilledQueue: readonly PurchaseDiscrepancyRow[]
  orders: readonly PurchaseDiscrepancyRow[]
  lines: readonly PurchaseDiscrepancyRow[]
  pickings: readonly PurchaseHandoffProjection[]
  bills: readonly PurchaseHandoffProjection[]
  states: { partial: ModuleDataState; overBilled: ModuleDataState; orders: ModuleDataState; lines: ModuleDataState;
    receipts: ModuleDataState; bills: ModuleDataState }
}

/** Review only: every action opens an existing owner record and performs no business write. */
export function PurchaseDiscrepancyPanel({ scope, partialQueue, overBilledQueue, orders, lines, pickings, bills, states }: PurchaseDiscrepancyPanelProps) {
  const { t } = useTranslation()
  const partialState = mergeModuleStates([states.partial, states.orders])
  const overBilledState = mergeModuleStates([states.overBilled, states.orders, states.lines])
  const handoffsState = mergeModuleStates([states.receipts, states.bills])
  const result = purchaseDiscrepancies(partialState.status === "ready" ? partialQueue : [],
    overBilledState.status === "ready" ? overBilledQueue : [], states.orders.status === "ready" ? orders : [],
    states.lines.status === "ready" ? lines : [], scope)

  const renderGroup = (
    kind: "partial" | "over-billed",
    title: string,
    monogram: string,
    state: ModuleDataState,
    items: PurchaseDiscrepancy[],
  ) => {
    const isOverBilled = kind === "over-billed"
    const tone = isOverBilled ? "destructive" : "warning"
    const isReady = state.status === "ready"
    const groupStatus =
      state.status === "loading"
        ? "running"
        : !isReady
          ? "unavailable"
          : items.length > 0
            ? isOverBilled
              ? "blocked"
              : "attention"
            : "done"
    const groupSummary =
      state.status === "loading"
        ? t("common.loading")
        : !isReady
          ? t("purchasing.discrepancies.empty", { defaultValue: "Data unavailable" })
          : items.length > 0
            ? `${items.length} open`
            : t("purchasing.discrepancies.empty", { defaultValue: "No verified discrepancies in this queue." })

    return (
      <ProcessGroup
        monogram={monogram}
        tone={isReady && items.length === 0 ? "success" : tone}
        title={title}
        summary={groupSummary}
        status={groupStatus}
        statusLabel={isReady && items.length > 0 ? String(items.length) : undefined}
        defaultOpen={!isReady || items.length > 0}
        testId={`purchase-discrepancies-${kind}`}
      >
        {state.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>
        ) : state.status !== "ready" ? (
          <ModuleDataNotice state={state} />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("purchasing.discrepancies.empty", { defaultValue: "No verified discrepancies in this queue." })}
          </p>
        ) : (
          <ProcessBranch
            title={title}
            summary={`${items.length} verified case${items.length === 1 ? "" : "s"}`}
          >
            {items.map((item) => {
              const qtySummary = isOverBilled
                ? `${t("purchasing.discrepancies.ordered", { defaultValue: "Ordered" })} ${item.ordered} · ${t("purchasing.discrepancies.received", { defaultValue: "Received" })} ${item.received} · ${t("purchasing.discrepancies.billed", { defaultValue: "Billed" })} ${item.billed}`
                : item.orderLabel

              return (
                <ProcessStep
                  key={item.id}
                  testId={`purchase-discrepancy-${kind}-${item.id}`}
                  icon={isOverBilled ? <AlertTriangle /> : <PackageCheck />}
                  iconTone={tone}
                  title={item.label}
                  detail={qtySummary}
                  status={isOverBilled ? "blocked" : "attention"}
                  statusLabel={isOverBilled ? "Over-billed" : "Partial"}
                  defaultOpen
                  actions={
                    <div className="flex flex-wrap items-center gap-2">
                      {item.lineHref ? (
                        <Link className="text-xs font-medium text-primary underline underline-offset-2" href={item.lineHref}>
                          {item.label}
                        </Link>
                      ) : null}
                      <Link className="text-xs font-medium text-primary underline underline-offset-2" href={item.orderHref}>
                        {item.orderLabel}
                      </Link>
                    </div>
                  }
                >
                  <div className="@container/discrepancy min-w-0 space-y-3 [overflow-wrap:anywhere]">
                    {isOverBilled ? (
                      <dl className="grid gap-2 text-xs @min-[18rem]/discrepancy:grid-cols-3 [&>div]:flex [&>div]:min-w-0 [&>div]:justify-between [&>div]:gap-x-2 @min-[18rem]/discrepancy:[&>div]:block">
                        <div>
                          <dt className="text-muted-foreground">{t("purchasing.discrepancies.ordered", { defaultValue: "Ordered" })}</dt>
                          <dd className="font-medium tabular-nums text-foreground">{item.ordered}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">{t("purchasing.discrepancies.received", { defaultValue: "Received" })}</dt>
                          <dd className="font-medium tabular-nums text-foreground">{item.received}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">{t("purchasing.discrepancies.billed", { defaultValue: "Billed" })}</dt>
                          <dd className="font-medium tabular-nums text-foreground">{item.billed}</dd>
                        </div>
                      </dl>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      {isOverBilled
                        ? t("purchasing.discrepancies.reviewBillHint", { defaultValue: "Review the bill and actual goods received. A quantity discrepancy does not authorize an additional receipt." })
                        : t("purchasing.discrepancies.partialHint", { defaultValue: "Some ordered goods remain unreceived. Review the order lines and existing receipts before continuing." })}
                    </p>
                    <div className="flex flex-wrap gap-3 text-xs">
                      <Link className="font-medium text-primary underline underline-offset-2" href={item.linesHref}>
                        {t("purchasing.discrepancies.reviewLines", { defaultValue: "Review order lines" })}
                      </Link>
                      <Link className="font-medium text-primary underline underline-offset-2" href={item.handoffsHref}>
                        {t("purchasing.discrepancies.reviewHandoffs", { defaultValue: "Review order receipts and vendor bills" })}
                      </Link>
                    </div>
                    <div className="space-y-2 border-t border-divider pt-2.5">
                      <p className="text-xs font-medium text-foreground">
                        {t("purchasing.discrepancies.orderRecords", { defaultValue: "Related records for this order" })}
                      </p>
                      {handoffsState.status === "loading" ? (
                        <p role="status">{t("common.loading")}</p>
                      ) : handoffsState.status !== "ready" ? (
                        <ModuleDataNotice state={handoffsState} />
                      ) : (
                        <CrossRecordLinks
                          testIdPrefix={`purchase-discrepancy-${kind}-${item.id}-related`}
                          result={purchaseDiscrepancyHandoffs(item.parent, scope, pickings, bills)}
                        />
                      )}
                    </div>
                  </div>
                </ProcessStep>
              )
            })}
          </ProcessBranch>
        )}
      </ProcessGroup>
    )
  }

  return (
    <div className="space-y-(--section-gap) p-(--panel-padding)" data-testid="purchase-discrepancies">
      <p className="text-sm text-muted-foreground">
        {t("purchasing.discrepancies.scopeHint", { defaultValue: "Current company only. Open the exact saved record to review or continue through its existing actions." })}
      </p>
      {result.unresolved > 0 ? (
        <p role="alert" className="text-sm">
          {t("purchasing.discrepancies.unresolved", { defaultValue: "Some queued records could not be matched to a current authorized order or line. Refresh the source records before reviewing those cases." })}
        </p>
      ) : null}
      <ProcessCard>
        {renderGroup(
          "over-billed",
          t("purchasing.discrepancies.overBilled", { defaultValue: "Over-billed lines" }),
          "OB",
          overBilledState,
          result.overBilled,
        )}
        {renderGroup(
          "partial",
          t("purchasing.discrepancies.partial", { defaultValue: "Partially received orders" }),
          "PR",
          partialState,
          result.partial,
        )}
      </ProcessCard>
    </div>
  )
}
