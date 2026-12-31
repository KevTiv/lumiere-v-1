"use client"

import { useSearchParams } from "next/navigation"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { useTranslation } from "@lumiere/i18n"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { useWarehouseSyncTransport } from "@lumiere/query-hooks/hooks/inventory"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { Button } from "@lumiere/ui/components/button"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { watchOfflineRevocation } from "../../../lib/offline-lifecycle"
import { warehouseCountReviews } from "../../../lib/warehouse-sync-outbox"

interface Scope {
  organizationId: bigint
  companyId: bigint
  actorIdentity: string
}

type Review = ReturnType<typeof warehouseCountReviews>[number]
type Decision = { row: Review; action: "approve" | "reject" }
type ReviewTransport = Pick<ReturnType<typeof useWarehouseSyncTransport>, "reviews" | "apply" | "fail">

/** Undefined opens the list. A malformed or cross-company link must never fall back to that list. */
export function reviewTarget(params: Pick<URLSearchParams, "getAll">, companyId: bigint) {
  const ids = params.getAll("reviewIntent")
  const companies = params.getAll("reviewCompany")
  if (!ids.length && !companies.length) return undefined
  return ids.length === 1 &&
    companies.length === 1 &&
    companies[0] === String(companyId) &&
    parseRecordId(ids[0])
    ? ids[0]
    : null
}

export async function checkCountReviews(
  scope: Scope & { intentId?: string },
  transport: ReviewTransport,
  signal: AbortSignal,
  decision?: Decision,
) {
  const intentId = decision?.row.id ?? scope.intentId
  if (scope.intentId !== undefined && intentId !== scope.intentId) throw new Error("Review target changed")
  const read = async () => {
    signal.throwIfAborted()
    const raw = await transport.reviews(intentId, signal)
    signal.throwIfAborted()
    const rows = warehouseCountReviews(raw, scope, intentId)
    if (decision) {
      const current = rows[0]
      const { row } = decision
      if (
        !current ||
        current.warehouseId !== row.warehouseId ||
        current.createUid !== row.createUid ||
        current.payload !== row.payload
      ) {
        throw new Error("The requested count changed")
      }
    }
    return rows
  }
  const rows = await read()
  if (!decision || rows[0].status !== "awaiting_approval") return rows
  signal.throwIfAborted()
  // For an assigned manager the reducer records the decision only. Re-read even on lost acknowledgments.
  const id = BigInt(decision.row.id)
  const command =
    decision.action === "approve"
      ? transport.apply(id, signal)
      : transport.fail(id, "Rejected by manager", signal)
  await command.catch(() => undefined)
  return read()
}

export function WarehouseCountReviews(props: Scope) {
  const { t } = useTranslation()
  const intentId = reviewTarget(useSearchParams(), props.companyId)
  const actorIdentity = identityHex(props.actorIdentity)
  if (intentId === null || !actorIdentity)
    return <p role="alert">{t("inventory.offlineWarehouse.reviewUnavailable")}</p>
  return (
    <AssignedCounts
      key={[props.organizationId, props.companyId, actorIdentity, intentId].join(":")}
      {...props}
      actorIdentity={actorIdentity}
      intentId={intentId}
    />
  )
}

function AssignedCounts(scope: Scope & { intentId?: string }) {
  const { t } = useTranslation()
  const transport = useWarehouseSyncTransport(scope.organizationId, scope.companyId, scope.actorIdentity)
  const [rows, setRows] = useState<Review[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "unknown" | "error" | "revoked">("loading")
  const [done, setDone] = useState<Review>()
  const [confirm, setConfirm] = useState<Decision>()
  const active = useRef<AbortController | null>(null)
  const working = useRef(false)
  const pager = usePagedRows(rows, rows, 5)

  async function refresh(decision?: Decision) {
    const signal = active.current?.signal
    if (!signal || signal.aborted || working.current) return
    working.current = true
    setConfirm(undefined)
    setDone(undefined)
    setRows([])
    setStatus("loading")
    try {
      const next = await checkCountReviews(scope, transport, signal, decision)
      if (signal.aborted) return
      const completed = next.find((row) => row.status !== "awaiting_approval")
      if (decision && !completed) setStatus("unknown")
      else {
        if (completed) setDone(completed)
        else setRows(next)
        setStatus("ready")
      }
    } catch {
      if (!signal.aborted) setStatus(decision ? "unknown" : "error")
    } finally {
      if (!signal.aborted) working.current = false
    }
  }

  const load = useEffectEvent(() => void refresh())
  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    working.current = false
    const stop = watchOfflineRevocation(() => {
      controller.abort()
      setRows([])
      setConfirm(undefined)
      setDone(undefined)
      setStatus("revoked")
    })
    load()
    return () => {
      controller.abort()
      stop()
    }
  }, [])

  if (status === "revoked") return <p role="alert">{t("inventory.warehouseWorkspace.scopeChanged")}</p>
  const title = t("inventory.offlineWarehouse.reviews")
  return (
    <section aria-label={title} className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={status === "loading"}
          onClick={() => void refresh()}
        >
          {t("common.refresh")}
        </Button>
      </header>
      {status === "loading" && <p role="status">{t("common.loading")}</p>}
      {status === "error" && <p role="alert">{t("inventory.offlineWarehouse.reviewError")}</p>}
      {status === "unknown" && <p role="alert">{t("inventory.offlineWarehouse.reviewUnknown")}</p>}
      {done && (
        <p role="status">
          {done.status === "failed"
            ? t("inventory.offlineWarehouse.reviewDone", { id: done.id })
            : t("inventory.offlineWarehouse.reviewApproved", { id: done.id })}
        </p>
      )}
      {status === "ready" && !rows.length && !done && (
        <p role="status">
          {scope.intentId
            ? t("inventory.offlineWarehouse.reviewUnavailable")
            : t("inventory.offlineWarehouse.reviewEmpty")}
        </p>
      )}
      {!!rows.length && <p className="text-muted-foreground">{t("inventory.offlineWarehouse.reviewHint")}</p>}
      <ul className="divide-y">
        {pager.pageRows.map((row) => {
          const count = row.count
          const pending = confirm?.row.id === row.id ? confirm : undefined
          const approve = t("inventory.offlineWarehouse.reviewApprove")
          const reject = t("inventory.offlineWarehouse.reviewReject")
          return (
            <li key={row.id} className="min-w-0 space-y-2 py-3 wrap-anywhere">
              <p className="font-medium">
                {t("inventory.offlineWarehouse.receipt", { id: row.id })} ·{" "}
                {t("inventory.offlineWarehouse.reviewItem", {
                  cycle: count.cycle_count_id,
                  product: count.product_id,
                  location: count.location_id,
                })}
              </p>
              <HistoryFieldDiff
                beforeLabel={t("inventory.offlineWarehouse.reviewExpected", {
                  revision: count.base_cycle_updated_at_micros,
                })}
                afterLabel={t("inventory.warehouseWorkspace.counted")}
                fields={[{
                  id: "quantity",
                  label: t("inventory.offlineWarehouse.unit", { id: count.uom_id }) +
                    (count.lot_id ? " · " + t("inventory.offlineWarehouse.reviewLot", { id: count.lot_id }) : ""),
                  before: { kind: "value", value: String(count.base_expected_qty) },
                  after: { kind: "value", value: String(count.qty_counted) },
                }]}
              />
              <p className="break-all text-xs text-muted-foreground">
                {t("inventory.offlineWarehouse.reviewSource", {
                  warehouse: row.warehouseId,
                  actor: row.createUid,
                })}
              </p>
              {count.notes && <p className="whitespace-pre-wrap">{count.notes}</p>}
              <div className="flex flex-wrap gap-2">
                {pending ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant={pending.action === "approve" ? "default" : "destructive"}
                      onClick={() => void refresh(pending)}
                    >
                      {t("common.confirm")} · {pending.action === "approve" ? approve : reject}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>
                      {t("common.cancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button type="button" size="sm" onClick={() => setConfirm({ row, action: "approve" })}>
                      {approve}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirm({ row, action: "reject" })}
                    >
                      {reject}
                    </Button>
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      <TablePager {...pager} />
    </section>
  )
}
