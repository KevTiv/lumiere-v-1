"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { CheckCircle2Icon, RefreshCwIcon, Smartphone, CircleAlertIcon } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"

import { useTranslation } from "@lumiere/i18n"
import {
  useCreateMobileMoneyIntent,
  useMaterializeMobileMoneyIntent,
  useMobileMoneyConnections,
  useMobileMoneyIntents,
  useRefreshMobileMoneyIntent,
  type MobileMoneyConnectionView,
  type MobileMoneyIntentRow,
} from "@lumiere/query-hooks/hooks/accounting"
import { Dialog, DialogDescription, DialogTitle, FormModal } from "@lumiere/ui"
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalFooter,
  ErpModalHeader,
} from "@lumiere/ui/components/erp-modal"
import { requestMomoPaymentForm } from "@lumiere/ui/lib/accounting-form-configs"
import { mergeFieldDefaultValues, mergeSelectOptionsForFields } from "@lumiere/ui/lib/form-config-merge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { toCreatePaymentCollectionIntentParamsFromForm } from "@/lib/mobile-money-intent-params"

export function readIntentState(row: MobileMoneyIntentRow | null | undefined): string {
  if (!row) return ""
  const raw = row.state
  if (typeof raw === "string") return raw
  if (raw && typeof raw === "object") {
    if ("tag" in raw && typeof raw.tag === "string") return raw.tag
    const keys = Object.keys(raw)
    if (keys.length === 1) return keys[0]
  }
  return ""
}

export function readIntentOpt(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "bigint") return String(value)
  if (typeof value === "object") {
    if ("some" in value && value.some != null) return String(value.some)
    if ("Some" in value && value.Some != null) return String(value.Some)
  }
  return null
}

function randomUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `momo-${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`
}

export interface MomoRequestDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  companyId: number
  partnerOptions: Array<{ value: string; label: string }>
  defaultPartnerId?: number
  defaultAmount?: string
  sourceMoveId?: number
  defaultMessage?: string
  onMaterialized?: () => void
}

export function MomoRequestDialog({
  open,
  onOpenChange,
  companyId,
  partnerOptions,
  defaultPartnerId,
  defaultAmount,
  sourceMoveId,
  defaultMessage,
  onMaterialized,
}: MomoRequestDialogProps) {
  const { t } = useTranslation()
  const connectionsQuery = useMobileMoneyConnections(companyId, open)
  const directConnections = useMemo(
    () =>
      (connectionsQuery.data ?? []).filter(
        (c) =>
          c.isActive &&
          (c.mode.toLowerCase() === "directapi" || c.mode === "direct_api") &&
          c.credentialsConfigured,
      ),
    [connectionsQuery.data],
  )

  const [activeIntentId, setActiveIntentId] = useState<number | null>(null)
  const [pollActive, setPollActive] = useState(false)
  const [submittedSummary, setSubmittedSummary] = useState<{
    amount: string
    currency: string
    autoPost: boolean
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const materializedOnce = useRef<number | null>(null)

  useEffect(() => {
    if (!open) {
      setActiveIntentId(null)
      setPollActive(false)
      setSubmittedSummary(null)
      setError(null)
      materializedOnce.current = null
    }
  }, [open])

  const walletOptions = useMemo(
    () =>
      directConnections.map((c: MobileMoneyConnectionView) => ({
        value: String(c.id),
        label: `${c.displayName} (${c.currencyCode} · ${c.environment})`,
      })),
    [directConnections],
  )

  const formConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(requestMomoPaymentForm(t), {
      connectionId: walletOptions,
      partnerId: partnerOptions,
    })
    return mergeFieldDefaultValues(base, {
      ...(walletOptions[0] ? { connectionId: walletOptions[0].value } : {}),
      ...(defaultPartnerId != null ? { partnerId: String(defaultPartnerId) } : {}),
      ...(defaultAmount ? { amount: defaultAmount } : {}),
      ...(defaultMessage ? { payerMessage: defaultMessage } : {}),
      autoPost: true,
    })
  }, [defaultAmount, defaultMessage, defaultPartnerId, partnerOptions, t, walletOptions])

  const createIntent = useCreateMobileMoneyIntent()
  const refreshIntent = useRefreshMobileMoneyIntent()
  const materializeIntent = useMaterializeMobileMoneyIntent()

  const intentsQuery = useMobileMoneyIntents(companyId, {
    enabled: open && activeIntentId != null,
    refetchInterval: pollActive ? 3000 : false,
  })

  const activeIntent = useMemo(
    () => (intentsQuery.data ?? []).find((r) => Number(r.id) === activeIntentId) ?? null,
    [intentsQuery.data, activeIntentId],
  )
  const activeState = readIntentState(activeIntent).toLowerCase()

  useEffect(() => {
    if (activeIntentId == null) {
      setPollActive(false)
      return
    }
    const stillWaiting =
      activeState === "" ||
      activeState === "prepared" ||
      activeState === "submitted" ||
      activeState === "pending" ||
      activeState === "unknown"
    setPollActive(stillWaiting)
  }, [activeIntentId, activeState])

  useEffect(() => {
    if (
      activeIntentId != null &&
      activeState === "confirmed" &&
      materializedOnce.current !== activeIntentId &&
      !materializeIntent.isPending
    ) {
      materializedOnce.current = activeIntentId
      void materializeIntent
        .mutateAsync({
          intentId: activeIntentId,
          companyId,
          autoPost: submittedSummary?.autoPost ?? true,
        })
        .then(() => onMaterialized?.())
        .catch((err) =>
          setError(err instanceof Error ? err.message : "Confirmed, but failed to record transaction."),
        )
    }
  }, [activeIntentId, activeState, companyId, materializeIntent, onMaterialized, submittedSummary])

  const handleSubmit = async (
    data: Parameters<typeof toCreatePaymentCollectionIntentParamsFromForm>[0] & { autoPost?: unknown },
  ) => {
    setError(null)
    const params = toCreatePaymentCollectionIntentParamsFromForm(data, { companyId, sourceMoveId })
    if (!params) {
      const msg = "Fill in wallet, customer, payer phone number, and amount."
      setError(msg)
      throw new Error(msg)
    }
    const conn = directConnections.find((c) => c.id === params.connectionId)
    try {
      const created = await createIntent.mutateAsync({
        ...params,
        idempotencyKey: randomUuid(),
      })
      setSubmittedSummary({
        amount: params.amount,
        currency: conn?.currencyCode ?? "",
        autoPost: data.autoPost !== false,
      })
      setActiveIntentId(Number(created.id))
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to send MTN MoMo payment request."
      setError(msg)
      throw err
    }
  }

  if (activeIntentId == null && !connectionsQuery.isPending && directConnections.length === 0) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <ErpModalContent>
          <ErpModalHeader>
            <DialogTitle className="flex items-center gap-2">
              <Smartphone className="size-4" />
              Request MTN MoMo payment
            </DialogTitle>
            <DialogDescription>
              Direct API credentials are required to send Request-to-Pay prompts.
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            <p className="text-sm text-muted-foreground">
              No active Direct API MTN MoMo wallet is configured for this company. Add one in{" "}
              <strong>Settings → Mobile Money</strong> first.
            </p>
          </ErpModalBody>
          <ErpModalFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    )
  }

  if (activeIntentId != null) {
    const finRef = readIntentOpt(
      activeIntent?.financial_transaction_id ?? activeIntent?.financialTransactionId,
    )
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <ErpModalContent>
          <ErpModalHeader>
            <DialogTitle className="flex items-center gap-2">
              <Smartphone className="size-4" />
              MTN MoMo payment status
            </DialogTitle>
            <DialogDescription>
              Status is verified directly against MTN MoMo before recording any ledger transaction.
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody className="space-y-3">
            {error ? (
              <p role="alert" className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex items-center justify-between rounded-(--panel-radius) border p-(--panel-padding)">
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  Intent #{activeIntentId} · {submittedSummary?.amount} {submittedSummary?.currency}
                </p>
                <p className="text-xs text-muted-foreground">
                  {activeState === "materialized"
                    ? "Verified and recorded in Accounting."
                    : activeState === "confirmed"
                      ? "Payment confirmed by MTN. Recording transaction…"
                      : activeState === "unknown"
                        ? readIntentOpt(activeIntent?.failure_reason ?? activeIntent?.failureReason) ??
                          "Provider status is uncertain or mismatched. Routed to the Payment Reconciliation Queue — do not auto-post or submit a second request."
                        : activeState === "failed" || activeState === "expired"
                          ? readIntentOpt(activeIntent?.failure_reason ?? activeIntent?.failureReason) ??
                            "Prompt was declined or expired."
                          : "Waiting for customer to approve with MoMo PIN… (Uncertain until provider confirms; auto-posting is blocked.)"}
                </p>
              </div>
              {activeState === "materialized" || activeState === "confirmed" ? (
                <CheckCircle2Icon className="size-5 text-success" />
              ) : activeState === "failed" || activeState === "expired" ? (
                <CircleAlertIcon className="size-5 text-destructive" />
              ) : (
                <Spinner aria-hidden="true" className="size-5 text-muted-foreground" />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{readIntentState(activeIntent) || "Pending"}</Badge>
              {activeState === "unknown" || activeState === "pending" ? (
                <Badge variant="secondary">Reconciliation queue · Auto-post blocked</Badge>
              ) : null}
              {finRef ? (
                <span className="font-mono text-xs text-muted-foreground">MTN Ref: {finRef}</span>
              ) : null}
            </div>
          </ErpModalBody>
          <ErpModalFooter className="gap-2">
            {activeState === "confirmed" ? (
              <Button
                type="button"
                disabled={materializeIntent.isPending}
                onClick={() =>
                  void materializeIntent
                    .mutateAsync({
                      intentId: activeIntentId,
                      companyId,
                      autoPost: submittedSummary?.autoPost ?? true,
                    })
                    .then(() => onMaterialized?.())
                    .catch((err) =>
                      setError(err instanceof Error ? err.message : "Failed to record transaction."),
                    )
                }
              >
                {materializeIntent.isPending ? "Recording…" : "Record & Post"}
              </Button>
            ) : activeState !== "materialized" ? (
              <Button
                type="button"
                variant="outline"
                disabled={refreshIntent.isPending}
                onClick={() =>
                  void refreshIntent
                    .mutateAsync({ intentId: activeIntentId, companyId })
                    .catch((err) =>
                      setError(err instanceof Error ? err.message : "Failed to refresh status."),
                    )
                }
              >
                <RefreshCwIcon data-icon="inline-start" />
                Check MTN status
              </Button>
            ) : null}
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    )
  }

  return (
    <FormModal
      open={open}
      onOpenChange={onOpenChange}
      config={formConfig}
      initialState={
        connectionsQuery.isPending
          ? { status: "loading", label: "Loading MTN MoMo wallets…" }
          : undefined
      }
      draft={false}
      closeOnSubmit={false}
      isPending={createIntent.isPending}
      submitError={error}
      onSubmit={handleSubmit}
    />
  )
}

/** Compact public pay-to box rendered on customer invoices when configured. */
export function MomoInvoiceInstructions({ companyId }: { companyId: number | null | undefined }) {
  const { data } = useMobileMoneyConnections(companyId)
  const visible = (data ?? []).filter((c) => c.isActive && c.showOnInvoices)
  if (visible.length === 0) return null
  return (
    <div className="rounded-(--panel-radius) border border-border bg-muted/20 p-(--panel-padding) text-sm">
      <p className="font-medium">Pay via Mobile Money</p>
      <ul className="mt-1 space-y-1 text-muted-foreground">
        {visible.map((c) => (
          <li key={c.id}>
            <span className="font-medium text-foreground">{c.displayName}</span>:{" "}
            <span className="font-mono">{c.displayNumber}</span>
            {c.identifierKind === "merchant_code" ? " (MoMoPay code)" : ""}
            {c.accountHolderName ? ` — ${c.accountHolderName}` : ""}
          </li>
        ))}
      </ul>
    </div>
  )
}
