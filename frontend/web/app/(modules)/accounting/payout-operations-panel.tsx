"use client"

import { useMemo } from "react"
import { AlertTriangleIcon, CheckCircle2Icon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  evaluatePayoutApprovalGuard,
  evaluatePayoutDispatchGuard,
  summarizePayoutOperations,
  verifyPayoutAccountingLinkage,
  type BeneficiaryRecordView,
  type PayoutLimitPolicyView,
  type PayoutRecordView,
} from "./payout-operations-model"
import {
  DEFAULT_PROVIDER_CAPABILITIES,
  projectVisibleProviderActions,
  type ProviderCapabilityDescriptor,
} from "./provider-capabilities"

export interface PayoutOperationsPanelProps {
  readonly companyId: number
  readonly market: string
  readonly currencyCode: string
  readonly currentActorId: string
  readonly hasApprovalPermission: boolean
  readonly payouts: readonly PayoutRecordView[]
  readonly beneficiaries: readonly BeneficiaryRecordView[]
  readonly limitPolicy: PayoutLimitPolicyView | null
  readonly providerCatalog?: readonly ProviderCapabilityDescriptor[]
  readonly liveFieldTestRecorded?: boolean
  readonly onApprove?: (payoutId: number) => void
  readonly onDeny?: (payoutId: number) => void
  readonly onRevoke?: (payoutId: number) => void
  readonly onExecute?: (payoutId: number) => void
  readonly onInquireStatus?: (payoutId: number) => void
}

function payoutBadgeVariant(state: PayoutRecordView["state"]): "default" | "secondary" | "destructive" {
  if (state === "completed") return "default"
  if (state === "failed" || state === "reversed" || state === "denied" || state === "revoked") {
    return "destructive"
  }
  return "secondary"
}

export function PayoutOperationsPanel({
  companyId,
  market,
  currencyCode,
  currentActorId,
  hasApprovalPermission,
  payouts,
  beneficiaries,
  limitPolicy,
  providerCatalog = DEFAULT_PROVIDER_CAPABILITIES,
  liveFieldTestRecorded = false,
  onApprove,
  onDeny,
  onRevoke,
  onExecute,
  onInquireStatus,
}: PayoutOperationsPanelProps) {
  const nowMs = Date.now()

  const summary = useMemo(
    () => summarizePayoutOperations(payouts, companyId, currencyCode, nowMs),
    [payouts, companyId, currencyCode, nowMs],
  )

  const providerProjections = useMemo(
    () =>
      providerCatalog
        .map((descriptor) => ({
          descriptor,
          projection: projectVisibleProviderActions(descriptor, market, currencyCode, liveFieldTestRecorded),
        }))
        .filter((item) => item.projection.visibleActions.length > 0),
    [providerCatalog, market, currencyCode, liveFieldTestRecorded],
  )

  const verifiedBeneficiaryCount = useMemo(
    () => beneficiaries.filter((b) => b.reviewStatus === "verified").length,
    [beneficiaries],
  )

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheckIcon className="size-4" />
            Mobile-Money Provider Capabilities ({market.toUpperCase()} · {currencyCode.toUpperCase()})
          </CardTitle>
          <CardDescription>
            Only adapters and operations supported for this market and currency are shown. Live rails stay gated off until separately authorized field tests are recorded.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {providerProjections.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No mobile-money rail is enabled for {market.toUpperCase()}/{currencyCode.toUpperCase()}. Manual payment recording remains fully available.
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-3">
              {providerProjections.map(({ descriptor, projection }) => (
                <div key={descriptor.provider} className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding) text-sm space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{descriptor.displayName}</span>
                    <Badge variant={descriptor.liveExecutionEnabled ? "default" : "secondary"}>
                      {descriptor.liveExecutionEnabled ? "Live Enabled" : "Sandbox Only"}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {projection.visibleActions.map((op) => (
                      <Badge key={op} variant="outline" className="text-xs">
                        {op}
                      </Badge>
                    ))}
                  </div>
                  {projection.liveGateNotice && (
                    <p className="text-xs text-muted-foreground">{projection.liveGateNotice}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlertIcon className="size-4" />
            Governed Outbound Payouts (External Movement)
          </CardTitle>
          <CardDescription>
            Outbound payouts move external money and require a verified beneficiary, configured limits, and an independent approver (no self-approval). Recording a ledger refund never dispatches money.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4 text-sm">
            <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="text-xs text-muted-foreground">Pending SoD Approval</div>
              <div className="text-xl font-semibold">{summary.pendingApproval}</div>
            </div>
            <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="text-xs text-muted-foreground">Status Inquiry Required</div>
              <div className="text-xl font-semibold">{summary.statusInquiryRequired}</div>
            </div>
            <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="text-xs text-muted-foreground">Verified Beneficiaries</div>
              <div className="text-xl font-semibold">
                {verifiedBeneficiaryCount} / {beneficiaries.length}
              </div>
            </div>
            <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="text-xs text-muted-foreground">Daily Budget Used ({currencyCode.toUpperCase()})</div>
              <div className="text-xl font-semibold tabular-nums">
                {(Number(summary.dailyUsedMinor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                {limitPolicy
                  ? ` / ${(Number(limitPolicy.dailyLimitMinor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : " (limit not set)"}
              </div>
            </div>
          </div>

          {payouts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No outbound payout requests recorded for this company.</p>
          ) : (
            <div className="space-y-3">
              {payouts.map((payout) => {
                const approvalGuard = evaluatePayoutApprovalGuard({
                  payout,
                  currentActorId,
                  hasApprovalPermission,
                })
                const dispatchGuard = evaluatePayoutDispatchGuard(payout)
                const linkage = verifyPayoutAccountingLinkage(payout)

                return (
                  <div key={payout.id} className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding) space-y-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="font-medium">
                          Payout #{payout.id} · {payout.beneficiaryDisplayName} ({payout.beneficiaryDestinationMasked})
                        </div>
                        <div className="text-xs text-muted-foreground tabular-nums">
                          Ref: {payout.providerReference} · {(Number(payout.amountMinor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {payout.currencyCode.toUpperCase()} · Requested by {payout.requesterId}
                          {payout.approverId ? ` · Approved by ${payout.approverId}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={payoutBadgeVariant(payout.state)} className="capitalize">{payout.state.replace(/_/g, " ")}</Badge>
                        <Badge variant={linkage.verified ? "outline" : "destructive"} className="gap-1">
                          {linkage.verified ? (
                            <CheckCircle2Icon className="size-3.5" />
                          ) : (
                            <AlertTriangleIcon className="size-3.5" />
                          )}
                          {linkage.verified ? "Ledger & Receipt Linked" : "Linkage Check Failed"}
                        </Badge>
                      </div>
                    </div>

                    {payout.decisionReason && (
                      <p className="text-xs text-muted-foreground">{payout.decisionReason}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>Receipt: {payout.providerReceipt?.financialTransactionId ?? payout.providerReceipt?.rawStatus ?? "none"}</span>
                      <span>·</span>
                      <span>Ledger: {payout.ledgerEntry?.entryRef ?? "none"}</span>
                      <span>·</span>
                      <span>Compensating: {payout.compensatingEntry?.entryRef ?? "none"}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {payout.state === "pending_approval" && (
                        <>
                          {approvalGuard.allowed ? (
                            <Button size="sm" onClick={() => onApprove?.(payout.id)}>
                              Approve Payout
                            </Button>
                          ) : (
                            <span className="text-xs font-medium text-warning">
                              {approvalGuard.reason}
                            </span>
                          )}
                          <Button size="sm" variant="destructive" onClick={() => onDeny?.(payout.id)}>
                            Deny
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => onRevoke?.(payout.id)}>
                            Revoke
                          </Button>
                        </>
                      )}

                      {dispatchGuard.canExecute && (
                        <>
                          <Button size="sm" onClick={() => onExecute?.(payout.id)}>
                            Dispatch Payout
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => onRevoke?.(payout.id)}>
                            Revoke Before Dispatch
                          </Button>
                        </>
                      )}

                      {dispatchGuard.canRunStatusInquiry && (
                        <Button size="sm" variant="secondary" onClick={() => onInquireStatus?.(payout.id)}>
                          <RefreshCwIcon className="mr-1.5 size-3.5" />
                          Run Status Inquiry (No Retry)
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
