"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { onlineManager, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { apiFetch } from "@lumiere/query-hooks/http"
import { aiChatMessagesQueryKey, aiChatSessionsQueryKey } from "@lumiere/query-hooks/hooks/ai-memory"
import { useCycleCountAdjustmentWorkflow } from "@lumiere/query-hooks/hooks/cycle-count-adjustment-workflow"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { useValidateCycleCount, useWarehouseSyncTransport } from "@lumiere/query-hooks/hooks/inventory"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { watchOfflineRevocation } from "../../../lib/offline-lifecycle"
import type { WarehouseOutboxItem } from "../../../lib/warehouse-sync-outbox"
import { CYCLE_COUNT_PERMISSIONS } from "./cycle-count-input"
import {
  advanceReviewedCount,
  isReviewedCount,
  matchesReviewedReceipt,
  reviewedCountSnapshot,
  type CountSnapshot,
  type ReviewedCount,
} from "./reviewed-count-posting-model"

interface Props {
  item: WarehouseOutboxItem
  organizationId: bigint
  companyId: bigint
  actorIdentity: string
}

export function ReviewedCountPosting(props: Props) {
  const { item, actorIdentity } = props
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  if (
    !permissionsReady ||
    identityHex(currentUser?.id) !== actorIdentity ||
    !isReviewedCount(item, props) ||
    !["stock_cycle_count", "stock_count_sheet", "stock_quant", "warehouse_sync_intent"].every(
      (resource) => checkPermission(resource, "read").allowed,
    ) ||
    ![CYCLE_COUNT_PERMISSIONS.validate, CYCLE_COUNT_PERMISSIONS.post].every(
      ({ resource, action }) => checkPermission(resource, action).allowed,
    )
  )
    return null

  // Changing the actor, company, permissions or proposal discards the preview and aborts its callbacks.
  return <ScopedPosting key={JSON.stringify(item)} {...props} item={item} />
}

function ScopedPosting({ item, actorIdentity, organizationId, companyId }: Props & { item: ReviewedCount }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const transport = useWarehouseSyncTransport(organizationId, companyId, actorIdentity)
  const validate = useValidateCycleCount(organizationId, companyId)
  const adjustment = useCycleCountAdjustmentWorkflow(organizationId, companyId)
  const active = useRef<AbortController | null>(null)
  const working = useRef(false)
  const [snapshot, setSnapshot] = useState<CountSnapshot>()
  const [status, setStatus] = useState<"ready" | "busy" | "unavailable" | "unknown" | "revoked">("ready")
  const count = item.payload

  useLayoutEffect(() => {
    const controller = new AbortController()
    active.current = controller
    const stop = watchOfflineRevocation(() => {
      controller.abort()
      setSnapshot(undefined)
      setStatus("revoked")
    })
    return () => {
      controller.abort()
      stop()
    }
  }, [])

  async function run(displayed?: CountSnapshot) {
    const signal = active.current?.signal
    if (!signal || signal.aborted || working.current) return
    const assertScope = () => {
      signal.throwIfAborted()
      if (!navigator.onLine || !onlineManager.isOnline()) throw new Error("Offline")
    }
    const read = async () => {
      assertScope()
      const receipts = await transport.lookup(item.deviceId, item.idempotencyKey, signal)
      if (!matchesReviewedReceipt(item, receipts)) throw new Error("Receipt changed")
      const response = await apiFetch(
        `/api/authoritative/stock-cycle-counts/${count.cycle_count_id}?companyId=${companyId}&includeRelations=true`,
        { cache: "no-store", signal, redirect: "error" },
      )
      if (!response.ok) throw new Error("Count unavailable")
      const next = reviewedCountSnapshot(item, await response.json())
      assertScope()
      return next
    }
    working.current = true
    setStatus("busy")
    try {
      const next = displayed
        ? await advanceReviewedCount(displayed, read, async () => {
            assertScope()
            if (displayed.state === "in_progress") return validate.mutateAsync(count.cycle_count_id)
            return adjustment.post(
              {
                cycleCountId: count.cycle_count_id,
                productId: count.product_id,
                locationId: count.location_id,
                companyId: item.companyId,
                countedQty: count.qty_counted,
              },
              { navigateToNext: false, assertScope },
            )
          })
        : await read()
      assertScope()
      setSnapshot(next)
      setStatus("ready")
      if (next.state === "posted" && item.chatOrigin) {
        const org = Number(organizationId)
        void client.invalidateQueries({ queryKey: aiChatSessionsQueryKey(org) })
        void client.invalidateQueries({ queryKey: aiChatMessagesQueryKey(org, item.chatOrigin.sessionKey) })
      }
    } catch {
      if (!signal.aborted) {
        setSnapshot(undefined)
        setStatus(displayed ? "unknown" : "unavailable")
      }
    } finally {
      working.current = false
    }
  }

  if (status === "revoked") return <p role="alert">{t("inventory.warehouseWorkspace.scopeChanged")}</p>
  const line = snapshot?.line
  const validating = snapshot?.state === "in_progress"
  return (
    <div data-testid={`reviewed-count-${item.intentId}`} className="space-y-2 text-sm">
      {status === "unknown" && <p role="alert">{t("inventory.offlineWarehouse.postingUnknown")}</p>}
      {status === "unavailable" && <p role="alert">{t("inventory.offlineWarehouse.postingUnavailable")}</p>}
      {!line || !snapshot ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="reviewed-count-load"
          disabled={status === "busy"}
          onClick={() => void run()}
        >
          {status === "busy" ? t("common.loading") : t("inventory.offlineWarehouse.postingLoad")}
        </Button>
      ) : snapshot.state === "posted" ? (
        <p role="status" data-testid="reviewed-count-posted">
          {t("inventory.offlineWarehouse.postingDone", { line: line.id })}
        </p>
      ) : (
        <>
          <p data-testid="reviewed-count-impact" className="font-medium">
            {t("inventory.offlineWarehouse.postingImpact", {
              line: line.id,
              expected: line.expectedQty,
              counted: line.countedQty,
              change: line.countedQty - line.expectedQty,
            })}{" "}
            · {t("inventory.offlineWarehouse.unit", { id: line.uomId })}
          </p>
          <p className="text-muted-foreground">
            {validating
              ? t("inventory.cycleCountWizard.validateHint")
              : t("inventory.cycleCountWizard.postHint")}
          </p>
          <Button
            type="button"
            size="sm"
            disabled={status === "busy"}
            data-testid={validating ? "reviewed-count-validate" : "reviewed-count-post"}
            onClick={() => void run(snapshot)}
          >
            {validating ? t("inventory.cycleCountWizard.validate") : t("inventory.cycleCountWizard.post")}
          </Button>
        </>
      )}
    </div>
  )
}
