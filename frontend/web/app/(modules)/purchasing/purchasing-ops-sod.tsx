'use client'

import { type ReactNode, useMemo, useState } from 'react'
import { useErpSession } from '@lumiere/erp-session'
import { useTranslation } from '@lumiere/i18n'
import {
  humanTaskSubjectId,
  humanTaskSubjectModel,
  taskStatusTag,
  useHumanTaskInbox,
  useApproveApprovalRequest,
  useRejectApprovalRequest,
} from '@lumiere/query-hooks/hooks/approvals'
import {
  approvalActorOptions,
  approvalSelection,
  resolveApprovalActor,
} from '@lumiere/query-hooks/hooks/approval-controls'
import { purchaseOrderState } from '@lumiere/erp-shared/state-registry'
import { useOperatingCompanyId } from '@lumiere/query-hooks/hooks/use-operating-company'
import { Button, formText, useFormDialog } from '@lumiere/ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"

function rowId(row: Record<string, unknown>): string {
  return String(row.id ?? '')
}

function normalizeIdentityHex(v: unknown): string {
  if (v == null || v === '') return ''
  if (typeof v === 'string') {
    return v.trim().replace(/^0x/i, '').toLowerCase()
  }
  if (typeof v === 'object' && v !== null && '__identity__' in (v as object)) {
    return String((v as { __identity__: string }).__identity__)
      .trim()
      .replace(/^0x/i, '')
      .toLowerCase()
  }
  return String(v)
    .trim()
    .replace(/^0x/i, '')
    .toLowerCase()
}

export interface PurchasingOpsSodProps {
  /** Server-bounded `purchase-orders-to-approve` when available; else client filter. */
  ordersToApprove?: Record<string, unknown>[]
  orders: Record<string, unknown>[]
  /** RFQ and purchase-return form/list entry points. */
  onCreatePurchaseRfq?: () => Promise<void>
  onAddPurchaseRfqBid?: () => Promise<void>
  onAwardPurchaseRfqBid?: () => Promise<void>
  onCreatePurchaseReturn?: () => Promise<void>
  onConfirmPurchaseReturn?: () => Promise<void>
  onCreateVendorCreditFromReturn?: () => Promise<void>
  /** One-off advanced purchasing configuration forms. */
  onCreateBlanketOrder?: () => Promise<void>
  onReleaseBlanketToPo?: () => Promise<void>
  onCreatePurchaseContract?: () => Promise<void>
  onUpsertVendorScorecard?: () => Promise<void>
  onSetVendorRiskFlag?: () => Promise<void>
  onCreateConsignmentAgreement?: () => Promise<void>
  onSetApprovalDelegate?: () => Promise<void>
  onSetCommodityPriceIndex?: () => Promise<void>
  onCreateIntegrationIntent?: () => Promise<void>
  onRecordIntegrationResult?: () => Promise<void>
  /** Module-local inline action workspace rendered directly below Ops controls. */
  children?: ReactNode
}

/** Slim SoD Approve/Reject for ToApprove purchase orders (mirrors Sales Ops). */
export function PurchasingOpsSod({
  ordersToApprove,
  orders,
  onCreatePurchaseRfq,
  onAddPurchaseRfqBid,
  onAwardPurchaseRfqBid,
  onCreatePurchaseReturn,
  onConfirmPurchaseReturn,
  onCreateVendorCreditFromReturn,
  onCreateBlanketOrder,
  onReleaseBlanketToPo,
  onCreatePurchaseContract,
  onUpsertVendorScorecard,
  onSetVendorRiskFlag,
  onCreateConsignmentAgreement,
  onSetApprovalDelegate,
  onSetCommodityPriceIndex,
  onCreateIntegrationIntent,
  onRecordIntegrationResult,
  children,
}: PurchasingOpsSodProps) {
  const { askForm, formDialog } = useFormDialog()
  const { t } = useTranslation()
  const { organizationId, identity } = useErpSession()
  const orgId =
    organizationId != null && organizationId > 0 ? organizationId : 0
  const operatingCompanyId = useOperatingCompanyId(orgId)
  const inboxQuery = useHumanTaskInbox(orgId, operatingCompanyId, orgId > 0 && operatingCompanyId != null)
  const approveRequest = useApproveApprovalRequest(
    orgId,
    operatingCompanyId ?? 0,
  )
  const rejectRequest = useRejectApprovalRequest(
    orgId,
    operatingCompanyId ?? 0,
  )
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
  const [actingFor, setActingFor] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | null>(null)
  const [advancedPending, setAdvancedPending] = useState(false)

  const queueRows = useMemo(
    () => {
      const pendingOrderIds = new Set((inboxQuery.data ?? []).filter((task) =>
        ['Open', 'Claimed'].includes(taskStatusTag(task)) && humanTaskSubjectModel(task) === 'purchase_order',
      ).map((task) => String(humanTaskSubjectId(task))))
      // Guarded send/confirm leaves the PO in its original state. Include the
      // exact task subjects, not only the historical ToApprove worklist.
      const queued = new Map((ordersToApprove ?? orders.filter((order) => purchaseOrderState.id(order.state) === 'ToApprove'))
        .map((order) => [rowId(order), order]))
      for (const order of orders) if (pendingOrderIds.has(rowId(order))) queued.set(rowId(order), order)
      return [...queued.values()]
    },
    [ordersToApprove, orders, inboxQuery.data],
  )

  const pendingApprovalForSelected = useMemo(() => {
    if (!selectedOrderId) return null
    const poId = Number(selectedOrderId)
    if (!Number.isFinite(poId) || poId <= 0) return null
    return (
      (inboxQuery.data ?? []).find((row) => {
        const status = taskStatusTag(row)
        if (status !== 'Open' && status !== 'Claimed') return false
        if ((humanTaskSubjectModel(row) ?? row.model ?? '') !== 'purchase_order') return false
        const resId = humanTaskSubjectId(row) ?? Number(row.resId ?? row.res_id ?? 0)
        return resId === poId
      }) ?? null
    )
  }, [inboxQuery.data, selectedOrderId])

  const isApprovalRequester = useMemo(() => {
    if (!pendingApprovalForSelected || !identity) return false
    const requester = normalizeIdentityHex(
      pendingApprovalForSelected.requestedBy ??
        pendingApprovalForSelected.requested_by,
    )
    const me = normalizeIdentityHex(identity)
    return requester !== '' && me !== '' && requester === me
  }, [pendingApprovalForSelected, identity])

  const actorOptions = pendingApprovalForSelected
    ? approvalActorOptions(pendingApprovalForSelected)
    : []
  const selectedActor = pendingApprovalForSelected
    ? resolveApprovalActor(pendingApprovalForSelected, actingFor)
    : null
  const needsActorSelection = pendingApprovalForSelected != null && selectedActor == null
  const showActorSelection = pendingApprovalForSelected != null &&
    (pendingApprovalForSelected.directlyEligible !== true || actorOptions.length > 0)

  const runAdvanced = async (fn?: () => Promise<void>) => {
    if (!fn) return
    try {
      setActionError(null)
      setAdvancedPending(true)
      await fn()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setAdvancedPending(false)
    }
  }

  const hasAdvanced =
    onCreatePurchaseRfq ||
    onAddPurchaseRfqBid ||
    onAwardPurchaseRfqBid ||
    onCreatePurchaseReturn ||
    onConfirmPurchaseReturn ||
    onCreateVendorCreditFromReturn ||
    onCreateBlanketOrder ||
    onReleaseBlanketToPo ||
    onCreatePurchaseContract ||
    onUpsertVendorScorecard ||
    onSetVendorRiskFlag ||
    onCreateConsignmentAgreement ||
    onSetApprovalDelegate ||
    onSetCommodityPriceIndex ||
    onCreateIntegrationIntent ||
    onRecordIntegrationResult

  if (queueRows.length === 0 && !hasAdvanced) {
    return null
  }

  return (
    <div className="mb-4 space-y-4" data-testid="purchasing-ops-sod">
      {formDialog}
      {queueRows.length > 0 ? (
        <section className="space-y-3 rounded-lg border border-border bg-card p-4 text-card-foreground">
          <div>
            <h3 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
              {t('purchasing.ops.toApproveTitle', {
                defaultValue: 'Purchase orders awaiting approval',
              })}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t('purchasing.ops.toApproveHelp', {
                defaultValue:
                  'Approve or reject workflow requests for ToApprove POs (SoD).',
              })}
            </p>
          </div>
          {actionError ? (
            <p className="text-xs text-destructive" role="alert">
              {actionError}
            </p>
          ) : null}
          <ul className="max-h-48 divide-y divide-divider overflow-y-auto rounded-md border border-border bg-card text-sm">
            {queueRows.map((row) => {
              const id = rowId(row)
              const selected = id === selectedOrderId
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50 ${
                      selected ? 'bg-muted font-medium' : ''
                    }`}
                    data-testid={`purchasing-ops-po-${id}`}
                    onClick={() => {
                      setSelectedOrderId(id)
                      setActingFor(undefined)
                      setActionError(null)
                    }}
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {String(row.name ?? `PO-${id}`)}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {Number(
                        row.amountTotal ?? row.amount_total ?? 0,
                      ).toLocaleString()}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {selectedOrderId ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-divider pt-3">
              {showActorSelection ? (
                <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  {t('purchasing.ops.actingAs', { defaultValue: 'Acting as' })}
                  <Select
                    value={String(selectedActor ?? "") || "__none__"}
                    onValueChange={(selectValue) => {
                      const nextValue = selectValue === "__none__" ? "" : selectValue
                      setActingFor(nextValue)
                    }}
                    disabled={approveRequest.isPending || rejectRequest.isPending}
                  >
                    <SelectTrigger
                      className="h-8 w-auto min-w-44 rounded-md border-ctl-border bg-card px-2.5 text-xs text-foreground"
                      data-testid="purchasing-ops-acting-for"
                      aria-label={t("purchasing.ops.actingAs", { defaultValue: "Acting as" })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {pendingApprovalForSelected.directlyEligible === true ? (
                        <SelectItem value={"__none__"}>
                          {t("purchasing.ops.myself", { defaultValue: "Myself" })}
                        </SelectItem>
                      ) : null}
                      {pendingApprovalForSelected.directlyEligible !== true && needsActorSelection ? (
                        <SelectItem value={"__none__"}>
                          {t("purchasing.ops.selectPrincipal", { defaultValue: "Select an eligible principal" })}
                        </SelectItem>
                      ) : null}
                      {actorOptions.map((option) => (
                        <SelectItem key={option.identityHex} value={String(option.identityHex)}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : null}
              <Button
                size="sm"
                data-testid="purchasing-ops-approve-request"
                disabled={
                  !pendingApprovalForSelected ||
                  isApprovalRequester ||
                  needsActorSelection ||
                  approveRequest.isPending ||
                  rejectRequest.isPending ||
                  operatingCompanyId == null
                }
                title={
                  isApprovalRequester
                    ? t('purchasing.ops.cannotSelfApprove', {
                        defaultValue:
                          'Requester cannot approve their own request (SoD)',
                      })
                    : undefined
                }
                onClick={() => {
                  void (async () => {
                    try {
                      setActionError(null)
                      if (!pendingApprovalForSelected) {
                        setActionError(
                          t('purchasing.ops.noPendingApproval', {
                            defaultValue:
                              'No pending approval request for this order.',
                          }),
                        )
                        return
                      }
                      await approveRequest.mutateAsync(
                        approvalSelection(pendingApprovalForSelected, Number(operatingCompanyId), selectedActor),
                      )
                    } catch (e) {
                      setActionError(
                        e instanceof Error ? e.message : String(e),
                      )
                    }
                  })()
                }}
              >
                {t('purchasing.ops.approve', { defaultValue: 'Approve' })}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="purchasing-ops-reject-request"
                disabled={
                  !pendingApprovalForSelected ||
                  isApprovalRequester ||
                  needsActorSelection ||
                  approveRequest.isPending ||
                  rejectRequest.isPending ||
                  operatingCompanyId == null
                }
                title={
                  isApprovalRequester
                    ? t('purchasing.ops.cannotSelfApprove', {
                        defaultValue:
                          'Requester cannot approve their own request (SoD)',
                      })
                    : undefined
                }
                onClick={() => {
                  void (async () => {
                    try {
                      setActionError(null)
                      if (!pendingApprovalForSelected) {
                        setActionError(
                          t('purchasing.ops.noPendingApproval', {
                            defaultValue:
                              'No pending approval request for this order.',
                          }),
                        )
                        return
                      }
                      const selection = approvalSelection(pendingApprovalForSelected, Number(operatingCompanyId), selectedActor)
                      const values = await askForm({
                        title: t('purchasing.ops.reject', { defaultValue: 'Reject' }),
                        submitLabel: t('purchasing.ops.reject', { defaultValue: 'Reject' }),
                        fields: [
                          {
                            id: 'reason',
                            name: 'reason',
                            label: t('purchasing.ops.rejectReasonPrompt', {
                              defaultValue: 'Rejection reason',
                            }),
                            type: 'textarea',
                            rows: 3,
                            required: true,
                            // Persist a stable audit value; only the field chrome is localized.
                            defaultValue: 'Rejected',
                          },
                        ],
                      })
                      const reason = formText(values?.reason)
                      if (reason == null) return
                      await rejectRequest.mutateAsync({
                        requestId: Number(pendingApprovalForSelected.id),
                        reason,
                        selection,
                      })
                    } catch (e) {
                      setActionError(
                        e instanceof Error ? e.message : String(e),
                      )
                    }
                  })()
                }}
              >
                {t('purchasing.ops.reject', { defaultValue: 'Reject' })}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid="purchasing-ops-open-approvals"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.href = `/approvals?model=purchase_order&resId=${encodeURIComponent(selectedOrderId)}`
                  }
                }}
              >
                {t('purchasing.ops.openInWorkflow', {
                  defaultValue: 'Open in Workflow',
                })}
              </Button>
              {isApprovalRequester ? (
                <p className="w-full text-xs text-muted-foreground">
                  {t('purchasing.ops.cannotSelfApprove', {
                    defaultValue:
                      'Requester cannot approve their own request (SoD)',
                  })}
                </p>
              ) : null}
              {needsActorSelection ? (
                <p className="w-full text-xs text-muted-foreground" role="status">
                  {t('purchasing.ops.selectPrincipalHelp', {
                    defaultValue: 'Select a currently eligible principal before approving or rejecting.',
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {hasAdvanced ? (
        <section
          className="space-y-3 rounded-lg border border-border bg-card p-4 text-card-foreground"
          data-testid="purchasing-ops-advanced"
        >
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
              {t('purchasing.ops.advancedTitle', {
                defaultValue: 'Advanced procurement',
              })}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t('purchasing.ops.advancedHelp', {
                defaultValue:
                  'Manage RFQs, returns, blanket orders, vendor governance, and external procurement integrations.',
              })}
            </p>
          </div>
          {actionError && queueRows.length === 0 ? (
            <p className="text-xs text-destructive" role="alert">
              {actionError}
            </p>
          ) : null}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-md border border-divider/80 bg-muted/20 p-3">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Sourcing &amp; RFQs
              </h4>
              <div className="flex flex-wrap gap-2 border-t border-divider/60 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreatePurchaseRfq}
                  data-testid="purchasing-ops-create-rfq"
                  onClick={() => void runAdvanced(onCreatePurchaseRfq)}
                >
                  {t('purchasing.ops.createRfq', {
                    defaultValue: 'Create RFQ',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onAddPurchaseRfqBid}
                  data-testid="purchasing-ops-add-rfq-bid"
                  onClick={() => void runAdvanced(onAddPurchaseRfqBid)}
                >
                  {t('purchasing.ops.addRfqBid', {
                    defaultValue: 'Add RFQ bid',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onAwardPurchaseRfqBid}
                  data-testid="purchasing-ops-award-rfq-bid"
                  onClick={() => void runAdvanced(onAwardPurchaseRfqBid)}
                >
                  {t('purchasing.ops.awardRfqBid', {
                    defaultValue: 'Award RFQ bid',
                  })}
                </Button>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-divider/80 bg-muted/20 p-3">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Returns &amp; Vendor Credits
              </h4>
              <div className="flex flex-wrap gap-2 border-t border-divider/60 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreatePurchaseReturn}
                  data-testid="purchasing-ops-create-return"
                  onClick={() => void runAdvanced(onCreatePurchaseReturn)}
                >
                  {t('purchasing.ops.createPurchaseReturn', {
                    defaultValue: 'Create purchase return',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onConfirmPurchaseReturn}
                  data-testid="purchasing-ops-confirm-return"
                  onClick={() => void runAdvanced(onConfirmPurchaseReturn)}
                >
                  {t('purchasing.ops.confirmPurchaseReturn', {
                    defaultValue: 'Confirm purchase return',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreateVendorCreditFromReturn}
                  data-testid="purchasing-ops-vendor-credit"
                  onClick={() => void runAdvanced(onCreateVendorCreditFromReturn)}
                >
                  {t('purchasing.ops.vendorCreditFromReturn', {
                    defaultValue: 'Vendor credit from return',
                  })}
                </Button>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-divider/80 bg-muted/20 p-3">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Contracts &amp; Vendor Governance
              </h4>
              <div className="flex flex-wrap gap-2 border-t border-divider/60 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreateBlanketOrder}
                  data-testid="purchasing-ops-create-blanket"
                  onClick={() => void runAdvanced(onCreateBlanketOrder)}
                >
                  {t('purchasing.ops.createBlanket', {
                    defaultValue: 'Create blanket order',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onReleaseBlanketToPo}
                  data-testid="purchasing-ops-release-blanket"
                  onClick={() => void runAdvanced(onReleaseBlanketToPo)}
                >
                  {t('purchasing.ops.releaseBlanket', {
                    defaultValue: 'Release blanket → PO',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreatePurchaseContract}
                  data-testid="purchasing-ops-create-contract"
                  onClick={() => void runAdvanced(onCreatePurchaseContract)}
                >
                  {t('purchasing.ops.createContract', {
                    defaultValue: 'Create contract',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onUpsertVendorScorecard}
                  data-testid="purchasing-ops-upsert-scorecard"
                  onClick={() => void runAdvanced(onUpsertVendorScorecard)}
                >
                  {t('purchasing.ops.upsertScorecard', {
                    defaultValue: 'Upsert vendor scorecard',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onSetVendorRiskFlag}
                  data-testid="purchasing-ops-set-risk"
                  onClick={() => void runAdvanced(onSetVendorRiskFlag)}
                >
                  {t('purchasing.ops.setRiskFlag', {
                    defaultValue: 'Set vendor risk flag',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreateConsignmentAgreement}
                  data-testid="purchasing-ops-create-consignment"
                  onClick={() => void runAdvanced(onCreateConsignmentAgreement)}
                >
                  {t('purchasing.ops.createConsignment', {
                    defaultValue: 'Create consignment',
                  })}
                </Button>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-divider/80 bg-muted/20 p-3">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Integrations &amp; Delegates
              </h4>
              <div className="flex flex-wrap gap-2 border-t border-divider/60 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onSetApprovalDelegate}
                  data-testid="purchasing-ops-set-delegate"
                  onClick={() => void runAdvanced(onSetApprovalDelegate)}
                >
                  {t('purchasing.ops.setDelegate', {
                    defaultValue: 'Set approval delegate',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onSetCommodityPriceIndex}
                  data-testid="purchasing-ops-set-commodity"
                  onClick={() => void runAdvanced(onSetCommodityPriceIndex)}
                >
                  {t('purchasing.ops.setCommodity', {
                    defaultValue: 'Set commodity index',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onCreateIntegrationIntent}
                  data-testid="purchasing-ops-create-intent"
                  onClick={() => void runAdvanced(onCreateIntegrationIntent)}
                >
                  {t('purchasing.ops.createIntent', {
                    defaultValue: 'Create customs/e-invoice intent',
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={advancedPending || !onRecordIntegrationResult}
                  data-testid="purchasing-ops-record-intent"
                  onClick={() => void runAdvanced(onRecordIntegrationResult)}
                >
                  {t('purchasing.ops.recordIntentResult', {
                    defaultValue: 'Record integration result',
                  })}
                </Button>
              </div>
            </div>
          </div>
          {children ? <div className="border-t border-divider pt-3">{children}</div> : null}
        </section>
      ) : null}
    </div>
  )
}
