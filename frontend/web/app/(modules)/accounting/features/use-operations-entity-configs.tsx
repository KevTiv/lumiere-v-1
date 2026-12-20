"use client"

import { accountPaymentState } from "@lumiere/erp-shared/state-registry"
import { useCallback, useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  accountPaymentsTableConfig,
  paymentTermsTableConfig,
  paymentTermLinesTableConfig,
  accountJournalsTableConfig,
  accountMoveLinesTableConfig,
  intercompanyRulesTableConfig,
  intercompanyTransactionsTableConfig,
  type EntityTableConfig,
  type EntityViewConfig,
  useFormDialog,
  workflowActionsToEntityActions,
} from "@lumiere/ui"
import { accountMoveLineCanBeDeleted } from "../account-move-line-gates"
import { isPaymentRegistrable } from "@lumiere/erp-workflows"
import { paymentTermIsActive } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingFormConfigsBundle } from "./use-accounting-form-configs"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { AccountingRecordSheetsBundle } from "./use-accounting-record-sheets"

export interface UseOperationsEntityConfigsParams {
  organizationId: number
  operatingCompanyId: bigint
  askForm: ReturnType<typeof useFormDialog>["askForm"]
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  formConfigs: AccountingFormConfigsBundle
  recordSheets: AccountingRecordSheetsBundle
  ui: AccountingDialogState
}

export function useOperationsEntityConfigs({
  organizationId,
  operatingCompanyId,
  askForm,
  confirmDialog,
  data,
  mutations,
  options,
  formConfigs,
  recordSheets,
  ui,
}: UseOperationsEntityConfigsParams) {
  const { t } = useTranslation()
  const { allMoves } = data
  const {
    invoiceToPayment, cancelAccountPayment,
    updatePaymentTerm, deletePaymentTerm, deletePaymentTermLine,
    deleteAccountMoveLine,
    setIntercompanyRuleActive, deleteIntercompanyRule,
    approveIntercompanyTransaction, processIntercompanyTransaction,
    completeIntercompanyTransaction, cancelIntercompanyTransaction,
    retryIntercompanyTransaction,
  } = mutations
  const {
    partnerLabelMap, journalLabelMap, accountLabelMap,
    companyLabelMap, currencyLabelMap, sourceDocumentLabelMap,
  } = options
  const { openCreateAccountPayment } = formConfigs
  const { ledgerSkus, ledgerDocumentReadAllowed, renderLedgerSources } = recordSheets
  const {
    setRegisterPaymentForId, setRegisterPaymentError,
    setReconcilePaymentOpen, setReconcilePaymentError,
    setJournalEdit, setPaymentTermLineEdit, setMoveLineEdit,
    setIntercompanyRuleEdit, setIntercompanyTxError,
  } = ui

  const accountPaymentsEntityConfig = useMemo((): EntityViewConfig => {
    const base = accountPaymentsTableConfig(t, {
      onEmptyAction: openCreateAccountPayment,
      partnerLabelMap,
      journalLabelMap,
      currencyLabelMap,
    })
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          ...workflowActionsToEntityActions(invoiceToPayment.paymentActions, {
            ids: { "accounting.payment.post": "pay-post" },
          }),
          {
            id: "pay-cancel",
            label: t("accounting.entities.payments.actions.cancelSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some((row) => {
              const st = accountPaymentState.id(row.state)
              return st === "NotPaid" || st === "Paid"
            }),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.payments.actions.cancelSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const st = accountPaymentState.id(r.state)
                if (st === "NotPaid" || st === "Paid") {
                  await cancelAccountPayment.mutateAsync(BigInt(String((r as Record<string, unknown>).id)))
                }
              }
            },
          },
          {
            id: "pay-link",
            label: t("accounting.entities.payments.actions.linkInvoices"),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && isPaymentRegistrable(rows[0] as Record<string, unknown>),
            onClick: (rows) => {
              if (rows.length !== 1) return
              const r = rows[0] as Record<string, unknown>
              if (r.id == null) return
              if (!isPaymentRegistrable(r)) return
              setRegisterPaymentError(null)
              setRegisterPaymentForId(BigInt(String(r.id)))
            },
          },
          {
            id: "pay-reconcile-moves",
            label: t("accounting.entities.payments.actions.reconcileMoves"),
            onClick: () => {
              setReconcilePaymentError(null)
              setReconcilePaymentOpen(true)
            },
          },
        ],
      },
    }
  }, [
    t,
    invoiceToPayment.paymentActions,
    cancelAccountPayment,
    openCreateAccountPayment,
    partnerLabelMap,
    journalLabelMap,
    currencyLabelMap,
  ])

  const paymentTermsEntityConfig = useMemo((): EntityViewConfig => {
    const base = paymentTermsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "pt-activate",
            label: t("accounting.entities.paymentTerms.actions.activateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => !paymentTermIsActive(row as Record<string, unknown>)),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.paymentTerms.actions.activateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (!paymentTermIsActive(r as Record<string, unknown>)) {
                  await updatePaymentTerm.mutateAsync({
                    termId: BigInt(String((r as Record<string, unknown>).id)),
                    name: null,
                    note: null,
                    isActive: true,
                  })
                }
              }
            },
          },
          {
            id: "pt-deactivate",
            label: t("accounting.entities.paymentTerms.actions.deactivateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => paymentTermIsActive(row as Record<string, unknown>)),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.paymentTerms.actions.deactivateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (paymentTermIsActive(r as Record<string, unknown>)) {
                  await updatePaymentTerm.mutateAsync({
                    termId: BigInt(String((r as Record<string, unknown>).id)),
                    name: null,
                    note: null,
                    isActive: false,
                  })
                }
              }
            },
          },
          {
            id: "pt-delete",
            label: t("accounting.entities.paymentTerms.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.paymentTerms.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePaymentTerm.mutateAsync(BigInt(String((r as Record<string, unknown>).id)))
              }
            },
          },
        ],
      },
    }
  }, [t, updatePaymentTerm, deletePaymentTerm])

  const paymentTermLinesEntityConfig = useMemo((): EntityViewConfig => {
    const base = paymentTermLinesTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "ptl-edit",
            label: t("accounting.entities.paymentTerms.actions.editLinesSelected"),
            requiresSelection: true,
            onClick: (rows) => {
              const row = rows[0]
              if (row) setPaymentTermLineEdit(row)
            },
          },
          {
            id: "ptl-delete",
            label: t("accounting.entities.paymentTerms.actions.deleteLinesSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.paymentTerms.actions.deleteLinesSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePaymentTermLine.mutateAsync(BigInt(String((r as Record<string, unknown>).id)))
              }
            },
          },
        ],
      },
    }
  }, [t, deletePaymentTermLine])

  const accountJournalsEntityConfig = useMemo((): EntityViewConfig => {
    const base = accountJournalsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "journal-edit",
            label: t("accounting.entities.journals.actions.editSelected"),
            requiresSelection: true,
            onClick: (rows) => {
              const row = rows[0]
              if (row) setJournalEdit(row)
            },
          },
        ],
      },
    }
  }, [t])

  const accountMoveLinesEntityConfig = useMemo((): EntityViewConfig => {
    const base = accountMoveLinesTableConfig(t, {
      accountLabelMap,
      sourceDocumentLabelMap,
      productSkus: ledgerSkus,
      renderSources: ledgerDocumentReadAllowed ? (row) => renderLedgerSources("account_move_line", row.id, row.companyId) : undefined,
    })
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "move-line-delete",
            label: t("accounting.entities.moveLines.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) =>
              rows.every((r) => accountMoveLineCanBeDeleted(r as Record<string, unknown>, allMoves as Record<string, unknown>[])),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.moveLines.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await deleteAccountMoveLine.mutateAsync({
                  lineId: BigInt(String((r as Record<string, unknown>).id)),
                  params: { companyId: operatingCompanyId },
                })
              }
            },
          },
        ],
      },
    }
  }, [t, deleteAccountMoveLine, organizationId, operatingCompanyId, accountLabelMap, sourceDocumentLabelMap, allMoves, ledgerSkus, ledgerDocumentReadAllowed, renderLedgerSources])

  // Helper to get intercompany rule active state
  const intercompanyRuleIsActive = useCallback((row: Record<string, unknown>): boolean => {
    return row.isActive === true
  }, []);

  const intercompanyRulesEntityConfig = useMemo((): EntityViewConfig => {
    const base = intercompanyRulesTableConfig(t, { companyLabelMap })
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "ic-rule-activate",
            label: t("accounting.entities.intercompanyRules.actions.activateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => !intercompanyRuleIsActive(row as Record<string, unknown>)),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyRules.actions.activateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (!intercompanyRuleIsActive(r as Record<string, unknown>)) {
                  await setIntercompanyRuleActive.mutateAsync({
                    ruleId: BigInt(String(r.id)),
                    isActive: true,
                  })
                }
              }
            },
          },
          {
            id: "ic-rule-deactivate",
            label: t("accounting.entities.intercompanyRules.actions.deactivateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => intercompanyRuleIsActive(row as Record<string, unknown>)),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyRules.actions.deactivateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (intercompanyRuleIsActive(r as Record<string, unknown>)) {
                  await setIntercompanyRuleActive.mutateAsync({
                    ruleId: BigInt(String(r.id)),
                    isActive: false,
                  })
                }
              }
            },
          },
          {
            id: "ic-rule-delete",
            label: t("accounting.entities.intercompanyRules.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyRules.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await deleteIntercompanyRule.mutateAsync(BigInt(String(r.id)))
              }
            },
          },
        ],
      },
    }
  }, [t, setIntercompanyRuleActive, deleteIntercompanyRule, intercompanyRuleIsActive, companyLabelMap])

  // Helper to get intercompany transaction state
  const intercompanyTransactionState = (row: Record<string, unknown>): string => {
    const v = row.state
    if (v != null && typeof v === "object" && "tag" in v) return String((v as { tag: string }).tag)
    return String(v ?? "")
  }

  const intercompanyTransactionsEntityConfig = useMemo((): EntityViewConfig => {
    const base = intercompanyTransactionsTableConfig(t, {
      sourceDocumentLabelMap,
      companyLabelMap,
      currencyLabelMap,
    })
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "ic-tx-approve",
            label: t("accounting.entities.intercompanyTransactions.actions.approveSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => {
              const state = intercompanyTransactionState(row as Record<string, unknown>)
              return state === "Pending" || state === "Draft"
            }),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyTransactions.actions.approveSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = intercompanyTransactionState(r as Record<string, unknown>)
                if (state === "Pending" || state === "Draft") {
                  await approveIntercompanyTransaction.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "ic-tx-process",
            label: t("accounting.entities.intercompanyTransactions.actions.processSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => intercompanyTransactionState(row as Record<string, unknown>) === "Approved"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyTransactions.actions.processSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = intercompanyTransactionState(r as Record<string, unknown>)
                if (state === "Approved") {
                  await processIntercompanyTransaction.mutateAsync({
                    transactionId: BigInt(String(r.id)),
                    params: {}, // Process params would come from a modal in a full implementation
                  })
                }
              }
            },
          },
          {
            id: "ic-tx-complete",
            label: t("accounting.entities.intercompanyTransactions.actions.completeSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => intercompanyTransactionState(row as Record<string, unknown>) === "Processing"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyTransactions.actions.completeSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = intercompanyTransactionState(r as Record<string, unknown>)
                if (state === "Processing") {
                  await completeIntercompanyTransaction.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "ic-tx-retry",
            label: t("accounting.entities.intercompanyTransactions.actions.retrySelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => intercompanyTransactionState(row as Record<string, unknown>) === "Error"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyTransactions.actions.retrySelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = intercompanyTransactionState(r as Record<string, unknown>)
                if (state === "Error") {
                  await retryIntercompanyTransaction.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "ic-tx-cancel",
            label: t("accounting.entities.intercompanyTransactions.actions.cancelSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some((row) => {
              const state = intercompanyTransactionState(row as Record<string, unknown>)
              return state !== "Completed" && state !== "Cancelled"
            }),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.intercompanyTransactions.actions.cancelSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = intercompanyTransactionState(r as Record<string, unknown>)
                if (state !== "Completed" && state !== "Cancelled") {
                  await cancelIntercompanyTransaction.mutateAsync({
                    transactionId: BigInt(String(r.id)),
                    reason: "Cancelled by user",
                  })
                }
              }
            },
          },
          {
            id: "ic-tx-error",
            label: t("accounting.entities.intercompanyTransactions.actions.errorSelected"),
            requiresSelection: true,
            variant: "destructive",
            onClick: (rows) => {
              const row = rows[0] as Record<string, unknown> | undefined
              if (row) setIntercompanyTxError(row)
            },
          },
        ],
      },
    }
  }, [
    t,
    approveIntercompanyTransaction,
    processIntercompanyTransaction,
    completeIntercompanyTransaction,
    retryIntercompanyTransaction,
    cancelIntercompanyTransaction,
    sourceDocumentLabelMap,
    companyLabelMap,
    currencyLabelMap,
  ])


  return {
    accountPaymentsEntityConfig,
    paymentTermsEntityConfig,
    paymentTermLinesEntityConfig,
    accountJournalsEntityConfig,
    accountMoveLinesEntityConfig,
    intercompanyRulesEntityConfig,
    intercompanyTransactionsEntityConfig,
  }
}

export type OperationsEntityConfigsBundle = ReturnType<typeof useOperationsEntityConfigs>
