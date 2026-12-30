"use client"

import { useMemo, useRef } from "react"
import { buildPartnerLabelMap } from "@lumiere/stdb/read-models"
import { ReconciliationWorkbench } from "../../../../../packages/ui/src/accounting-components/reconciliation-workbench"
import { ReconciliationExceptionQueue } from "../../../../../packages/ui/src/accounting-components/reconciliation-exception-queue"
import { projectBankExceptionQueue } from "../../../../../packages/ui/src/accounting-components/reconciliation-workbench-model"
import type { BankSettlementRecoveryAction } from "@lumiere/erp-shared/bank-settlement-lifecycle"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  FormModal,
  useRBAC,
  Dialog,
  DialogTitle,
  EntityRow,
} from "@lumiere/ui"
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalFooter,
  ErpModalHeader,
} from "@lumiere/ui/components/erp-modal"
import { bankStatementTimestampToDateInput, bankReconcileParamsToJson } from "@/lib/accounting-create-params"
import {
  bankStatementLineCurrency,
  bankStatementLineDescription,
  bankStatementLineFormattedAmount,
  bankStatementLinePartner,
} from "../bank-statement-line-display"
import { enumTag } from "@/lib/accounting-post-draft"
import { Button } from "@lumiere/ui/components/button"
import { cn } from "@lumiere/ui/lib/utils"
import { TablePager } from "@lumiere/ui/components/table-pager"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { BankReconciliationBundle } from "./use-bank-reconciliation"
import type { ReconciliationAndEditFormsBundle } from "./use-reconciliation-and-edit-forms"

export interface BankStatementDetailDialogProps {
  companyAvailable: boolean
  currentUserId?: string
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  runMutation: (op: () => Promise<unknown>) => Promise<boolean>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  reconEditForms: ReconciliationAndEditFormsBundle
  bankRecon: BankReconciliationBundle
  ui: AccountingDialogState
}

export function BankStatementDetailDialog({
  companyAvailable,
  currentUserId,
  checkPermission,
  confirmDialog,
  runMutation,
  data,
  mutations,
  reconEditForms,
  bankRecon,
  ui,
}: BankStatementDetailDialogProps) {
  const { t } = useTranslation()
  const currentUser = currentUserId != null ? { id: currentUserId } : undefined
  const { currentBankStatement, contacts, currencies } = data
  const {
    postBankStatement, deleteBankStatement, unreconcileBankLine, deleteBankStatementLine,
  } = mutations
  const {
    newBankStatementLineFormConfig, onSubmitNewBankStatementLine,
    editBankStatementLineFormConfig, onSubmitEditBankStatementLine,
  } = reconEditForms
  const {
    detailStatementLines, statementLinesPager, statementBalancesMatch,
    bankStatementMoney, bankLinkSource, canLinkBankRecords, bankRecoveryPermissions,
    confirmBankLink, recoverReviewedBankSettlement, checkBankLink,
  } = bankRecon
  const {
    bankStatementDetail, setBankStatementDetail,
    bankLineCreateOpen, setBankLineCreateOpen,
    bankLineEdit, setBankLineEdit,
    bankLineMatchFocus, setBankLineMatchFocus,
    bankLinkLocked, bankLinkLockRef, handleBankLinkLock,
  } = ui

  const workbenchRef = useRef<HTMLDivElement>(null)
  const partnerLabelMap = useMemo(
    () => buildPartnerLabelMap(contacts as EntityRow[]),
    [contacts],
  )
  const currencyCodeMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const currency of currencies as EntityRow[]) {
      if (currency.id == null) continue
      const code = String(currency.code ?? currency.name ?? "").trim().toUpperCase()
      if (code) map.set(String(currency.id), code)
    }
    return map
  }, [currencies])
  const statementRow = currentBankStatement as EntityRow | null
  const exceptionQueueItems = projectBankExceptionQueue(bankLinkSource)
  const focusLineForMatching = (lineRow: EntityRow) => {
    setBankLineMatchFocus(lineRow)
    requestAnimationFrame(() => {
      workbenchRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    })
  }

  return (
    <>
      <Dialog
        open={!!bankStatementDetail}
        onOpenChange={(open) => {
          if (!open && !bankLinkLockRef.current) {
            setBankStatementDetail(null)
            setBankLineCreateOpen(false)
            setBankLineMatchFocus(null)
          }
        }}
      >
        <ErpModalContent size="review" className="pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11">
          <ErpModalHeader>
            <DialogTitle>
              {t("accounting.bankStatementDetail.title")}
              {bankLinkSource.state.status === "ready" && currentBankStatement
                ? ` — ${currentBankStatement.name || `Statement #${currentBankStatement.id}`}`
                  : ""}
            </DialogTitle>
          </ErpModalHeader>
          <ErpModalBody>
            {currentBankStatement && bankLinkSource.state.status === "ready" ? (
              <fieldset disabled={bankLinkLocked} className="min-w-0 space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div>
                    <span className="text-muted-foreground">{t("accounting.entities.bankStatements.columns.state")}</span>
                    <div className="font-medium">{enumTag(currentBankStatement.state)}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("accounting.entities.bankStatements.columns.balanceStart")}</span>
                    <div className="font-medium">{bankStatementMoney(currentBankStatement.balanceStart)}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("accounting.entities.bankStatements.columns.balanceEndReal")}</span>
                    <div className="font-medium">{bankStatementMoney(currentBankStatement.balanceEndReal)}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("accounting.entities.bankStatements.columns.balanceEnd")}</span>
                    <div className="font-medium">{bankStatementMoney(currentBankStatement.balanceEnd)}</div>
                  </div>
                </div>
                {enumTag(currentBankStatement.state) === "Open" && !statementBalancesMatch ? (
                  <p className="rounded-(--panel-radius) border border-warning/35 bg-warning/10 px-3 py-2 text-foreground">
                    {t("accounting.bankStatementDetail.balanceMismatch")}
                  </p>
                ) : null}
                {enumTag(currentBankStatement.state) === "Posted" ? (
                  <p className="text-muted-foreground">{t("accounting.bankStatementDetail.postedHint")}</p>
                ) : null}

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      enumTag(currentBankStatement.state) !== "Open" ||
                      !statementBalancesMatch ||
                      detailStatementLines.some((line) => Array.isArray(line.paymentIds) && line.paymentIds.length > 0 && !line.isReconciled) ||
                      postBankStatement.isPending
                    }
                    onClick={async () => {
                      if (!currentBankStatement.id) return
                      await postBankStatement.mutateAsync(BigInt(String(currentBankStatement.id)))
                      setBankStatementDetail(null)
                    }}
                  >
                    {t("accounting.actions.postStatement")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={enumTag(currentBankStatement.state) === "Posted" || deleteBankStatement.isPending
                      || detailStatementLines.some((line) => Array.isArray(line.paymentIds) && line.paymentIds.length > 0)}
                    onClick={async () => {
                      if (!currentBankStatement.id) return
                      if (!(await confirmDialog({ description: t("accounting.bankStatementDetail.deleteStatementConfirm") }))) return
                      void runMutation(() => deleteBankStatement.mutateAsync(BigInt(String(currentBankStatement.id)))).then(
                        (ok) => {
                          if (ok) setBankStatementDetail(null)
                        },
                      )
                    }}
                  >
                    {t("common.delete")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={enumTag(currentBankStatement.state) === "Posted"}
                    onClick={() => setBankLineCreateOpen(true)}
                  >
                    {t("accounting.bankStatementDetail.addLineButton")}
                  </Button>
                </div>

                <div>
                  <h3 className="mb-2 font-semibold">{t("accounting.bankStatementDetail.linesHeading")}</h3>
                  {detailStatementLines.length === 0 ? (
                    <p className="text-muted-foreground">{t("accounting.bankStatementDetail.emptyLines")}</p>
                  ) : (
                    <div className="overflow-x-auto rounded-(--panel-radius) border">
                      <table className="w-full text-left text-xs sm:text-sm">
                        <thead className="border-b bg-muted/50">
                          <tr>
                            <th className="p-2">{t("accounting.forms.bankStatementLine.fields.date")}</th>
                            <th className="p-2">{t("accounting.bankStatementDetail.columnDescription", { defaultValue: "Description" })}</th>
                            <th className="p-2">{t("accounting.bankStatementDetail.columnPartner", { defaultValue: "Partner" })}</th>
                            <th className="p-2">{t("accounting.bankStatementDetail.columnCurrency", { defaultValue: "Currency" })}</th>
                            <th className="p-2 text-right">{t("accounting.forms.bankStatementLine.fields.amount")}</th>
                            <th className="p-2">{t("accounting.bankStatementDetail.columnReconciled")}</th>
                            <th className="p-2 min-w-[9rem]">{t("accounting.reconciliation.title")}</th>
                            <th className="p-2 w-28" />
                          </tr>
                        </thead>
                        <tbody>
                          {statementLinesPager.pageRows.map((line) => {
                            const lineRow = line as EntityRow
                            const linkedPaymentIds = lineRow.paymentIds ?? lineRow.payment_ids
                            const settlementLinked = Array.isArray(linkedPaymentIds) && linkedPaymentIds.length > 0
                            const focused =
                              bankLineMatchFocus?.id != null &&
                              String(bankLineMatchFocus.id) === String(line.id)
                            const description = bankStatementLineDescription(lineRow)
                            const partnerLabel = bankStatementLinePartner(lineRow, partnerLabelMap)
                            const currencyInfo = bankStatementLineCurrency(lineRow, statementRow, currencyCodeMap)
                            const formattedAmount = bankStatementLineFormattedAmount(lineRow, statementRow, currencyCodeMap)

                            return (
                              <tr
                                key={String(line.id)}
                                className={cn(
                                  "border-b last:border-0",
                                  focused && "bg-muted/40",
                                )}
                              >
                                <td className="p-2 whitespace-nowrap">
                                  {bankStatementTimestampToDateInput(line.date)}
                                </td>
                                <td className="p-2 max-w-[14rem] truncate" title={description}>
                                  {description}
                                </td>
                                <td className="p-2 max-w-[12rem] truncate" title={partnerLabel}>
                                  {partnerLabel}
                                </td>
                                <td className="p-2 whitespace-nowrap">
                                  {currencyInfo.display}
                                </td>
                                <td className="p-2 text-right font-mono whitespace-nowrap tabular-nums">
                                  {formattedAmount}
                                </td>
                                <td className="p-2">
                                  {line.isReconciled ? t("common.yes") : t("common.no")}
                                </td>
                                <td className="p-2">
                                  <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap">
                                    {!line.isReconciled ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant={focused ? "secondary" : "default"}
                                        className="h-7 px-2"
                                        onClick={() => focusLineForMatching(lineRow)}
                                      >
                                        {focused
                                          ? t("accounting.bankStatementDetail.matchingLineButton", { defaultValue: "Matching" })
                                          : t("accounting.bankStatementDetail.matchLineButton", { defaultValue: "Match" })}
                                      </Button>
                                    ) : (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant={focused ? "secondary" : "outline"}
                                        className="h-7 px-2"
                                        onClick={() =>
                                          setBankLineMatchFocus((prev) =>
                                            prev?.id != null && String(prev.id) === String(line.id) ? null : lineRow,
                                          )
                                        }
                                      >
                                        {t("accounting.bankStatementDetail.focusLineButton")}
                                      </Button>
                                    )}
                                    {line.isReconciled && !settlementLinked ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2"
                                        disabled={unreconcileBankLine.isPending}
                                        onClick={async () => {
                                          if (!line.id) return
                                          if (!(await confirmDialog({ description: t("accounting.bankStatementDetail.unreconcileConfirm") })))
                                            return
                                          const lid = BigInt(String(line.id))
                                          const amt = Number(line.amount ?? 0)
                                          void runMutation(() =>
                                            unreconcileBankLine.mutateAsync({
                                              lineId: lid,
                                              params: bankReconcileParamsToJson([], amt),
                                            }),
                                          )
                                        }}
                                      >
                                        {t("accounting.bankStatementDetail.unreconcileLine")}
                                      </Button>
                                    ) : null}
                                  </div>
                                  {settlementLinked ? <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                                    {line.isReconciled
                                      ? t("accounting.bankStatementDetail.settlementLocked", { defaultValue: "Settlement confirmed. Use Focus line to inspect the saved settlement and any permitted recovery actions. Direct editing and unlinking remain locked." })
                                      : t("accounting.bankStatementDetail.settlementPending", { defaultValue: "Payment awaiting approval or settlement completion. Use Focus line to continue." })}
                                  </p> : null}
                                </td>
                                <td className="p-2">
                                  <div className="flex flex-wrap gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 px-2"
                                      disabled={enumTag(currentBankStatement.state) === "Posted" || settlementLinked}
                                      onClick={() => setBankLineEdit(lineRow)}
                                    >
                                      {t("common.edit")}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 px-2 text-destructive"
                                      disabled={
                                        enumTag(currentBankStatement.state) === "Posted" ||
                                        settlementLinked ||
                                        deleteBankStatementLine.isPending
                                      }
                                      onClick={async () => {
                                        if (!line.id) return
                                        if (!(await confirmDialog({ description: t("accounting.bankStatementDetail.deleteLineConfirm") })))
                                          return
                                        void runMutation(() => deleteBankStatementLine.mutateAsync(BigInt(String(line.id))))
                                      }}
                                    >
                                      {t("common.delete")}
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                      <TablePager {...statementLinesPager} />
                    </div>
                  )}
                </div>

              </fieldset>
            ) : null}
            <ReconciliationExceptionQueue
              items={exceptionQueueItems}
              focusedLineId={bankLineMatchFocus?.id != null ? String(bankLineMatchFocus.id) : null}
              onFocusLine={(lineId) => {
                const match = detailStatementLines.find((row) => String(row.id) === lineId)
                if (match) setBankLineMatchFocus(match as EntityRow)
              }}
            />
            <div ref={workbenchRef}>
              <ReconciliationWorkbench
                actorKey={currentUser?.id ?? null}
                source={bankLinkSource}
                canReconcile={canLinkBankRecords}
                canApplyExistingPayment={companyAvailable && checkPermission("account_move", "write").allowed
                  && checkPermission("account_payment", "write").allowed && checkPermission("payment", "reconcile").allowed}
                canRecover={(action: BankSettlementRecoveryAction) => bankRecoveryPermissions[action]}
                onConfirm={confirmBankLink}
                onRecover={recoverReviewedBankSettlement}
                onCheckStatus={checkBankLink}
                onOperationLockChange={handleBankLinkLock}
              />
            </div>
          </ErpModalBody>
          <ErpModalFooter>
            <Button type="button" variant="outline" disabled={bankLinkLocked} onClick={() => { if (!bankLinkLockRef.current) setBankStatementDetail(null) }}>
              {t("common.close")}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>

      <FormModal
        open={bankLineCreateOpen && !!bankStatementDetail?.id}
        onOpenChange={(open) => {
          if (!open) setBankLineCreateOpen(false)
        }}
        config={newBankStatementLineFormConfig}
        onSubmit={onSubmitNewBankStatementLine}
      />

      <FormModal
        key={bankLineEdit ? `bsl-${String(bankLineEdit.id)}` : "bsl-closed"}
        open={!!bankLineEdit}
        onOpenChange={(open) => {
          if (!open) setBankLineEdit(null)
        }}
        config={editBankStatementLineFormConfig}
        onSubmit={onSubmitEditBankStatementLine}
      />

    </>
  )
}
