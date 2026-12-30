"use client"

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { purchaseOrderRecordPageHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { NewTabLink } from "../../../components/new-tab-link"
import {
  createReviewedStockDraft,
  readReviewedStockDraft,
  ReviewedStockDraftError,
  type ReviewedStockDraft,
  type ReviewedStockDraftReceipt,
} from "../../../lib/reviewed-stock-draft"
import { attemptKey, readAttempt, resolveStockDraft, reviewDigest } from "./stock-draft-attempt"
import type { AvailabilityScope } from "./use-availability-source"

const transport = { read: readReviewedStockDraft, create: createReviewedStockDraft }
type DraftAction = {
  previous?: ReviewedStockDraft
  retry: boolean
  save: (review: ReviewedStockDraft) => void
}
const DraftContext = createContext<DraftAction | null>(null)

export function useDraftAction(kind: ReviewedStockDraftReceipt["kind"]) {
  const action = useContext(DraftContext)
  const { permissionsReady, checkPermission } = useRBAC()
  const resources =
    kind === "purchase" ? ["purchase_order", "purchase_order_line"] : ["stock_picking", "stock_move"]
  const allowed =
    permissionsReady &&
    resources.every(
      (resource) => checkPermission(resource, "read").allowed && checkPermission(resource, "create").allowed,
    )
  return allowed ? action : null
}

type DraftState =
  | { status: "idle" | "saving" | "checking" | "unknown" | "missing" | "denied" | "unavailable" | "offline" }
  | { status: "stale"; previous?: ReviewedStockDraft }
  | { status: "saved"; receipt: ReviewedStockDraftReceipt }

type SessionProps = { scope: AvailabilityScope; children: ReactNode }

/** Keep command state above the stock reads so a refresh cannot discard an unverified submission. */
export function StockDraftSession({
  scope,
  children,
  title,
  loading,
}: SessionProps & { title: string; loading: boolean }) {
  const { identity, organizationId, activeCompanyId, activeCompanyReady } = useErpSession()
  const { currentUser, permissionsReady } = useRBAC()
  const scoped =
    identity &&
    currentUser &&
    permissionsReady &&
    activeCompanyReady &&
    String(organizationId) === String(scope.organizationId) &&
    String(activeCompanyId) === String(scope.companyId)
  const key =
    scoped &&
    attemptKey({ organizationId: String(scope.organizationId), companyId: String(scope.companyId) }, identity)
  return (
    <section
      className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm [overflow-wrap:anywhere]"
      aria-label={title}
      aria-busy={loading}
      data-testid="stock-availability"
    >
      {key ? (
        <ScopedSession
          key={JSON.stringify([key, currentUser.id, currentUser.roles, currentUser.isSuperuser])}
          storageKey={key}
          scope={scope}
        >
          {children}
        </ScopedSession>
      ) : (
        children
      )}
    </section>
  )
}

function ScopedSession({ scope, storageKey, children }: SessionProps & { storageKey: string }) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const client = useQueryClient()
  const [state, setState] = useState<DraftState>({ status: "idle" })
  const busy = useRef(false)
  const mounted = useRef(false)
  const notice = useRef<HTMLDivElement>(null)
  const organizationId = String(scope.organizationId)
  const companyId = String(scope.companyId)

  useEffect(() => {
    mounted.current = true
    try {
      if (readAttempt(sessionStorage, storageKey)) setState({ status: "unknown" })
    } catch {
      setState({ status: "unavailable" })
    }
    return () => {
      mounted.current = false
    }
  }, [storageKey])

  useEffect(() => {
    if (!["idle", "saving", "checking"].includes(state.status)) notice.current?.focus()
  }, [state])

  function clear(next: DraftState) {
    try {
      const attempt = readAttempt(sessionStorage, storageKey)
      if (attempt) {
        const retryKey = storageKey + ":" + attempt.digest
        // A later review of the same terms must reuse its original key, even after comparing a different source.
        if (state.status === "missing" && next.status === "idle")
          sessionStorage.setItem(retryKey, JSON.stringify(attempt))
        else sessionStorage.removeItem(retryKey)
      }
      sessionStorage.removeItem(storageKey)
      setState(next)
    } catch {
      setState({ status: "unavailable" })
    }
  }

  async function submit(review?: ReviewedStockDraft) {
    if (busy.current) return
    if (!navigator.onLine) {
      setState({ status: review ? "offline" : "unknown" })
      return
    }
    busy.current = true
    setState({ status: review ? "saving" : "checking" })
    let sent = false
    try {
      const digest = review && (await reviewDigest(review))
      if (!mounted.current) return
      const active = readAttempt(sessionStorage, storageKey)
      const previous = active ?? (digest && readAttempt(sessionStorage, storageKey + ":" + digest))
      // A second panel in this tab may have sent a different request. Never represent its receipt
      // as the result of the current selection. Require an explicit check of the pending key.
      if (review && active && (state.status !== "missing" || active.digest !== digest)) {
        setState({ status: state.status === "missing" ? "missing" : "unknown" })
        return
      }
      const attempt =
        previous ??
        (review &&
          digest && {
            digest,
            kind: review.source.kind,
            idempotencyKey: crypto.randomUUID(),
          })
      if (!attempt) return setState({ status: "idle" })
      if (!active) sessionStorage.setItem(storageKey, JSON.stringify(attempt))
      sent = true
      const current = () =>
        mounted.current &&
        navigator.onLine &&
        readAttempt(sessionStorage, storageKey)?.idempotencyKey === attempt.idempotencyKey
      const approval = review && digest ? { review, digest, retry: !!previous, current } : undefined
      const receipt = await resolveStockDraft({ organizationId, companyId }, attempt, transport, approval)
      if (!mounted.current) return
      setState(receipt ? { status: "saved", receipt } : { status: "missing" })
      if (receipt) {
        const resources =
          receipt.kind === "purchase"
            ? ["purchase-orders", "purchase-order-lines"]
            : ["stock-pickings", "stock-moves"]
        for (const resource of resources)
          void client.invalidateQueries({ queryKey: [resource, organizationId] })
      }
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ReviewedStockDraftError && error.kind !== "unknown") {
        if (error.kind === "denied") {
          setState({ status: "denied" })
        } else {
          clear({ status: "stale", previous: review })
          void client.invalidateQueries({
            predicate: ({ queryKey: key }) =>
              (key[1] === organizationId && key[2] === "stock-availability" && key[4] === companyId) ||
              (key[0] === "currencies" && key[2] === organizationId),
          })
        }
      } else {
        setState({ status: sent ? "unknown" : "unavailable" })
      }
    } finally {
      busy.current = false
    }
  }

  const { status } = state
  const canSubmit = ["idle", "stale", "missing", "offline"].includes(status)
  const previous = state.status === "stale" ? state.previous : undefined
  const receipt = state.status === "saved" ? state.receipt : null
  const purchase = receipt?.kind === "purchase"
  const canOpen = receipt && checkPermission(purchase ? "purchase_order" : "stock_picking", "read").allowed
  return (
    <DraftContext.Provider value={canSubmit ? { previous, save: submit, retry: status === "missing" } : null}>
      {status !== "idle" && (
        <div className="space-y-2 rounded-(--panel-radius) border bg-muted/40 px-(--panel-padding) py-(--item-padding)" role="status" tabIndex={-1} ref={notice}>
          {status === "saving" && t("operationalWorkspaces.reviewDraft.saving")}
          {status === "checking" && t("operationalWorkspaces.reviewDraft.checking")}
          {status === "offline" && t("operationalWorkspaces.reviewDraft.offline")}
          {status === "unavailable" && t("operationalWorkspaces.reviewDraft.unavailable")}
          {status === "stale" && t("operationalWorkspaces.reviewDraft.stale")}
          {status === "unknown" && <p>{t("operationalWorkspaces.reviewDraft.unknown")}</p>}
          {status === "missing" && <p>{t("operationalWorkspaces.reviewDraft.missing")}</p>}
          {(status === "denied" || (receipt && !canOpen)) && (
            <p>{t("operationalWorkspaces.reviewDraft.denied")}</p>
          )}
          {canOpen && (
            <p>
              {t("operationalWorkspaces.reviewDraft.saved")}{" "}
              <NewTabLink
                href={
                  (purchase
                    ? purchaseOrderRecordPageHref(receipt.id)
                    : stockTransferRecordPageHref(receipt.id)) +
                  "?companyId=" +
                  companyId
                }
              >
                {purchase
                  ? t("operationalWorkspaces.reviewDraft.openPurchase", { id: receipt.id })
                  : t("operationalWorkspaces.reviewDraft.openTransfer", { id: receipt.id })}
              </NewTabLink>
            </p>
          )}
          {["unknown", "missing", "denied"].includes(status) && (
            <Button type="button" size="sm" variant="outline" onClick={() => void submit()}>
              {t("operationalWorkspaces.reviewDraft.check")}
            </Button>
          )}
          {(status === "saved" || status === "missing") && (
            <Button
              type="button"
              size="sm"
              className="h-auto max-w-full whitespace-normal"
              variant="ghost"
              onClick={() => clear({ status: "idle" })}
            >
              {t("operationalWorkspaces.reviewDraft.another")}
            </Button>
          )}
        </div>
      )}
      {children}
    </DraftContext.Provider>
  )
}
