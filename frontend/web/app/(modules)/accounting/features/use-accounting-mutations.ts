"use client"

import type { EntityRow } from "@lumiere/ui"
import { useRecoverBankStatementSettlement } from "@lumiere/query-hooks/hooks/accounting/bank-statements"
import { useCallback } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useTrackedCsvImport } from "@lumiere/query-hooks/hooks/tracked-csv-import"
import { useCleanupAbandonedAccountMoveImport } from "@lumiere/query-hooks/hooks/import-jobs"
import {
  useCreateAccountAccount,
  useCreateAccountMove,
  useCreateManualAccountInvoice,
  useCreateAccountTax,
  useCreateCrossoveredBudget,
  useUpdateCrossoveredBudget,
  useCreateBudgetLine,
  useUpdateBudgetLine,
  useConfirmBudget,
  useValidateBudget,
  useDoneBudget,
  useCancelBudget,
  useDeleteBudgetLine,
  useUpdateBudgetLineActuals,
  useCreateBudgetPost,
  useUpdateBudgetPost,
  usePostAccountMove,
  useCreateCreditNoteFromInvoice,
  useCancelAccountMove,
  useAddAccountMoveLine,
  useDeleteAccountMoveLine,
  useCreateAccountJournal,
  useUpdateAccountJournal,
  useCreateAnalyticAccount,
  useUpdateAnalyticAccount,
  useSetAnalyticAccountActive,
  useCreateAnalyticLine,
  useUpdateAnalyticLine,
  useDeleteAnalyticLine,
  useCreateAnalyticDistributionModel,
  useUpdateAnalyticDistributionModel,
  usePostAccountBankStatement,
  useDeleteAccountBankStatement,
  useCreateAccountBankStatementLine,
  useUpdateAccountBankStatementLine,
  useDeleteAccountBankStatementLine,
  useReconcileAccountBankStatementLine,
  useUnreconciledAccountBankStatementLine,
  useCreateAccountReconciliationWidget,
  useUpdateAccountReconciliationWidget,
  useDeleteAccountReconciliationWidget,
  useCreateAccountAccountType,
  useUpdateAccountAccountType,
  useCreateAccountGroup,
  useUpdateAccountGroup,
  useCreateConsolidationAccount,
  useUpdateConsolidationAccount,
  useCreateConsolidationJournal,
  useCreateEliminationEntry,
  useProcessConsolidation,
  useValidateConsolidation,
  useCancelConsolidation,
  useMatchEliminationEntries,
  useUnmatchEliminationEntry,
  useCreateFiscalYear,
  useUpdateFiscalYear,
  useDeleteFiscalYear,
  useOpenFiscalYear,
  useCloseFiscalYear,
  useSetupFiscalCalendar,
  useCreateAccountPeriod,
  useUpdateAccountPeriod,
  useDeleteAccountPeriod,
  useOpenAccountPeriod,
  useCloseAccountPeriod,
  useDeleteAccountAsset,
  useCreateAccountAsset,
  useUpdateAccountAsset,
  useConfirmAccountAsset,
  useCloseAccountAsset,
  useCreateDepreciationLine,
  useComputeDepreciationBoard,
  useDisposeAccountAsset,
  useCreateIntercompanyRule,
  useUpdateIntercompanyRule,
  useDeleteIntercompanyRule,
  useSetIntercompanyRuleActive,
  useCreateIntercompanyTransaction,
  useApproveIntercompanyTransaction,
  useProcessIntercompanyTransaction,
  useCompleteIntercompanyTransaction,
  useErrorIntercompanyTransaction,
  useCancelIntercompanyTransaction,
  useRetryIntercompanyTransaction,
  useUpdateAccountMoveLine,
  useComputeInvoiceTotals,
  useRefreshTaxDeadlineStatuses,
  useScheduleTaxDeadlineUpdates,
  useUpdateAccountTax,
  useDeprecateAccountAccount,
  useUpdateAccountAccount,
  useCreateAccountBankStatement,
  useUpdateAccountBankStatement,
  useAccountingCsvImportMutations,
  useApplyHistoricalPaymentAllocations,
  useCreateAccountPayment,
  useCancelAccountPayment,
  useCreatePaymentTerm,
  useUpdatePaymentTerm,
  useDeletePaymentTerm,
  useCreatePaymentTermLine,
  useUpdatePaymentTermLine,
  useDeletePaymentTermLine,
  useCreateCurrencyRate,
  useSetAccountAssetActive,
  useRunFxRevaluation,
  useRunFxRevaluationBatch,
  usePostRealizedFxGainLoss,
  useUpsertPartnerCreditControl,
  useCreateBadDebtWriteOff,
  useCreateAmortizationSchedule,
  useRecognizeAmortizationLine,
} from "@lumiere/query-hooks/hooks/accounting"
import { useWorkflowSurface } from "@/hooks/use-workflow-surface"
import { useInvoiceToPaymentWorkflow } from "@lumiere/query-hooks/hooks/accounting/invoice-workflow"
import { useManagedDocumentUpload } from "@/lib/use-managed-document-upload"
import { resolveDefaultCogsInventoryAccountIds } from "@/lib/accounting-post-draft"
import type { AccountingDataBundle } from "./use-accounting-data"

export interface UseAccountingMutationsParams {
  organizationId: number
  orgId: bigint
  operatingCompanyId: bigint
  accounts: AccountingDataBundle["accounts"]
}

export function useAccountingMutations({
  organizationId,
  orgId,
  operatingCompanyId,
  accounts,
}: UseAccountingMutationsParams) {
  const { t } = useTranslation()
  const createFiscalYear = useCreateFiscalYear(organizationId, operatingCompanyId)
  const updateFiscalYear = useUpdateFiscalYear(organizationId, operatingCompanyId)
  const deleteFiscalYear = useDeleteFiscalYear(organizationId, operatingCompanyId)
  const openFiscalYear = useOpenFiscalYear(organizationId, operatingCompanyId)
  const closeFiscalYear = useCloseFiscalYear(organizationId, operatingCompanyId)
  const setupFiscalCalendar = useSetupFiscalCalendar(organizationId, operatingCompanyId)

  const createAccountPeriod = useCreateAccountPeriod(organizationId, operatingCompanyId)
  const updateAccountPeriod = useUpdateAccountPeriod(organizationId, operatingCompanyId)
  const deleteAccountPeriod = useDeleteAccountPeriod(organizationId, operatingCompanyId)
  const openAccountPeriod = useOpenAccountPeriod(organizationId, operatingCompanyId)
  const closeAccountPeriod = useCloseAccountPeriod(organizationId, operatingCompanyId)


  // ── Mutations ───────────────────────────────────────────────────────────────
  const createAccount = useCreateAccountAccount(organizationId)
  const createAccountType = useCreateAccountAccountType(organizationId)
  const updateAccountType = useUpdateAccountAccountType(organizationId)
  const createAccountGroup = useCreateAccountGroup(organizationId)
  const updateAccountGroup = useUpdateAccountGroup(organizationId)
  const createMove = useCreateAccountMove(organizationId)
  const createManualInvoice = useCreateManualAccountInvoice(organizationId)
  const createTax = useCreateAccountTax(organizationId)
  const updateTax = useUpdateAccountTax(organizationId)
  const deprecateAccount = useDeprecateAccountAccount(organizationId)
  const updateAccount = useUpdateAccountAccount(organizationId)
  const createBankStatement = useCreateAccountBankStatement(organizationId)
  const updateBankStatement = useUpdateAccountBankStatement(organizationId)
  const createBudget = useCreateCrossoveredBudget(organizationId)
  const updateBudget = useUpdateCrossoveredBudget(organizationId)
  const createBudgetLine = useCreateBudgetLine(organizationId)
  const updateBudgetLine = useUpdateBudgetLine(organizationId)
  const confirmBudget = useConfirmBudget(organizationId)
  const validateBudget = useValidateBudget(organizationId)
  const doneBudget = useDoneBudget(organizationId)
  const cancelBudget = useCancelBudget(organizationId)
  const deleteBudgetLine = useDeleteBudgetLine(organizationId)
  const updateBudgetLineActuals = useUpdateBudgetLineActuals(organizationId)
  const createBudgetPost = useCreateBudgetPost(organizationId)
  const updateBudgetPost = useUpdateBudgetPost(organizationId)
  const postMove = usePostAccountMove(organizationId, operatingCompanyId)
  const createCreditNote = useCreateCreditNoteFromInvoice(organizationId)
  const documentUploads = useManagedDocumentUpload(orgId, operatingCompanyId)
  const cancelMove = useCancelAccountMove(organizationId)
  const addAccountMoveLine = useAddAccountMoveLine(organizationId)
  const deleteAccountMoveLine = useDeleteAccountMoveLine(organizationId)
  const createAccountJournal = useCreateAccountJournal(organizationId)
  const updateAccountJournal = useUpdateAccountJournal(organizationId)
  const computeInvoiceTotals = useComputeInvoiceTotals(organizationId, operatingCompanyId)
  const refreshTaxDeadlineStatuses = useRefreshTaxDeadlineStatuses(organizationId)
  const scheduleTaxDeadlineUpdates = useScheduleTaxDeadlineUpdates(organizationId)
  const createAnalyticAccount = useCreateAnalyticAccount(organizationId)
  const updateAnalyticAccount = useUpdateAnalyticAccount(organizationId)
  const setAnalyticAccountActive = useSetAnalyticAccountActive(organizationId)
  const createAnalyticLine = useCreateAnalyticLine(organizationId)
  const updateAnalyticLine = useUpdateAnalyticLine(organizationId)
  const deleteAnalyticLine = useDeleteAnalyticLine(organizationId)
  const createAnalyticDistributionModel = useCreateAnalyticDistributionModel(organizationId)
  const updateAnalyticDistributionModel = useUpdateAnalyticDistributionModel(organizationId)
  const postBankStatement = usePostAccountBankStatement(organizationId, operatingCompanyId)
  const deleteBankStatement = useDeleteAccountBankStatement(organizationId, operatingCompanyId)
  const createBankStatementLine = useCreateAccountBankStatementLine(organizationId, operatingCompanyId)
  const updateBankStatementLine = useUpdateAccountBankStatementLine(organizationId, operatingCompanyId)
  const deleteBankStatementLine = useDeleteAccountBankStatementLine(organizationId, operatingCompanyId)
  const reconcileBankLine = useReconcileAccountBankStatementLine(organizationId, operatingCompanyId)
  const recoverBankSettlement = useRecoverBankStatementSettlement(organizationId, operatingCompanyId)
  const unreconcileBankLine = useUnreconciledAccountBankStatementLine(organizationId, operatingCompanyId)
  const createReconciliationWidget = useCreateAccountReconciliationWidget(organizationId, operatingCompanyId)
  const updateReconciliationWidget = useUpdateAccountReconciliationWidget(organizationId, operatingCompanyId)
  const deleteReconciliationWidget = useDeleteAccountReconciliationWidget(organizationId, operatingCompanyId)
  const createConsolidationAccount = useCreateConsolidationAccount(organizationId)
  const updateConsolidationAccount = useUpdateConsolidationAccount(organizationId)
  const createConsolidationJournal = useCreateConsolidationJournal(organizationId)
  const createEliminationEntry = useCreateEliminationEntry(organizationId)
  const processConsolidation = useProcessConsolidation(organizationId)
  const validateConsolidation = useValidateConsolidation(organizationId)
  const cancelConsolidation = useCancelConsolidation(organizationId)
  const matchEliminationEntries = useMatchEliminationEntries(organizationId)
  const unmatchEliminationEntry = useUnmatchEliminationEntry(organizationId)

  const createAccountAsset = useCreateAccountAsset(organizationId)
  const updateAccountAsset = useUpdateAccountAsset(organizationId)
  const deleteAccountAsset = useDeleteAccountAsset(organizationId, operatingCompanyId)
  const confirmAccountAsset = useConfirmAccountAsset(organizationId, operatingCompanyId)
  const closeAccountAsset = useCloseAccountAsset(organizationId, operatingCompanyId)
  const createDepreciationLine = useCreateDepreciationLine(organizationId, operatingCompanyId)
  const computeDepreciationBoard = useComputeDepreciationBoard(organizationId, operatingCompanyId)
  const disposeAccountAsset = useDisposeAccountAsset(organizationId, operatingCompanyId)

  const createIntercompanyRule = useCreateIntercompanyRule(organizationId)
  const updateIntercompanyRule = useUpdateIntercompanyRule(organizationId, operatingCompanyId)
  const deleteIntercompanyRule = useDeleteIntercompanyRule(organizationId, operatingCompanyId)
  const setIntercompanyRuleActive = useSetIntercompanyRuleActive(organizationId, operatingCompanyId)
  const createIntercompanyTransaction = useCreateIntercompanyTransaction(organizationId)
  const approveIntercompanyTransaction = useApproveIntercompanyTransaction(organizationId, operatingCompanyId)
  const processIntercompanyTransaction = useProcessIntercompanyTransaction(organizationId, operatingCompanyId)
  const completeIntercompanyTransaction = useCompleteIntercompanyTransaction(organizationId, operatingCompanyId)
  const errorIntercompanyTransaction = useErrorIntercompanyTransaction(organizationId, operatingCompanyId)
  const cancelIntercompanyTransaction = useCancelIntercompanyTransaction(organizationId, operatingCompanyId)
  const retryIntercompanyTransaction = useRetryIntercompanyTransaction(organizationId, operatingCompanyId)

  const updateAccountMoveLine = useUpdateAccountMoveLine(organizationId, operatingCompanyId)
  const csvImports = useAccountingCsvImportMutations(organizationId, operatingCompanyId)
  const trackedBundleImport = useTrackedCsvImport()
  const cleanupAbandonedImport = useCleanupAbandonedAccountMoveImport(
    orgId,
    operatingCompanyId,
  )
  const applyHistoricalPaymentAllocations =
    useApplyHistoricalPaymentAllocations(organizationId)

  const createAccountPayment = useCreateAccountPayment(organizationId)
  const cancelAccountPayment = useCancelAccountPayment(organizationId)
  const workflowSurface = useWorkflowSurface({ organizationId })
  const resolvePostingAccounts = useCallback(() => {
    const resolved = resolveDefaultCogsInventoryAccountIds(accounts as readonly EntityRow[])
    return resolved
      ? {
          cogsAccountId: BigInt(resolved.cogsAccountId),
          inventoryAccountId: BigInt(resolved.inventoryAccountId),
        }
      : undefined
  }, [accounts])
  const invoiceToPayment = useInvoiceToPaymentWorkflow(
    orgId,
    {
      labels: {
        postInvoice: t("accounting.invoices.invoiceActions.postDraft"),
        postPayment: t("accounting.entities.payments.actions.postSelected"),
      },
      resolvePostingAccounts,
      missingAccountsMessage: t("accounting.invoices.postMissingCogsAccounts"),
    },
    {
      navigate: workflowSurface.navigate,
    record: workflowSurface.record,
      notify: (notice) => {
        // The register/reconcile dialogs render their own failure inline.
        if (notice.kind === "error" && notice.transitionId.startsWith("accounting.payment.re")) return
        workflowSurface.notify(notice)
      },
    },
  )
  const createPaymentTerm = useCreatePaymentTerm(organizationId)
  const updatePaymentTerm = useUpdatePaymentTerm(organizationId)
  const deletePaymentTerm = useDeletePaymentTerm(organizationId)
  const createPaymentTermLine = useCreatePaymentTermLine(organizationId)
  const updatePaymentTermLine = useUpdatePaymentTermLine(organizationId)
  const deletePaymentTermLine = useDeletePaymentTermLine(organizationId)
  const createCurrencyRate = useCreateCurrencyRate(organizationId, operatingCompanyId)
  const runFxRevaluation = useRunFxRevaluation(organizationId, operatingCompanyId)
  const runFxRevaluationBatch = useRunFxRevaluationBatch(organizationId, operatingCompanyId)
  const postRealizedFxGainLoss = usePostRealizedFxGainLoss(organizationId, operatingCompanyId)
  const upsertPartnerCreditControl = useUpsertPartnerCreditControl(organizationId, operatingCompanyId)
  const createBadDebtWriteOff = useCreateBadDebtWriteOff(organizationId, operatingCompanyId)
  const createAmortizationSchedule = useCreateAmortizationSchedule(organizationId, operatingCompanyId)
  const recognizeAmortizationLine = useRecognizeAmortizationLine(organizationId, operatingCompanyId)
  const setAccountAssetActive = useSetAccountAssetActive(organizationId, operatingCompanyId)


  return {
    createFiscalYear, updateFiscalYear, deleteFiscalYear, openFiscalYear, closeFiscalYear, setupFiscalCalendar,
    createAccountPeriod, updateAccountPeriod, deleteAccountPeriod, openAccountPeriod, closeAccountPeriod,
    createAccount, createAccountType, updateAccountType, createAccountGroup, updateAccountGroup,
    createMove, createManualInvoice, createTax, updateTax, deprecateAccount, updateAccount,
    createBankStatement, updateBankStatement,
    createBudget, updateBudget, createBudgetLine, updateBudgetLine,
    confirmBudget, validateBudget, doneBudget, cancelBudget,
    deleteBudgetLine, updateBudgetLineActuals, createBudgetPost, updateBudgetPost,
    postMove, createCreditNote, documentUploads, cancelMove,
    addAccountMoveLine, deleteAccountMoveLine,
    createAccountJournal, updateAccountJournal, computeInvoiceTotals,
    refreshTaxDeadlineStatuses, scheduleTaxDeadlineUpdates,
    createAnalyticAccount, updateAnalyticAccount, setAnalyticAccountActive,
    createAnalyticLine, updateAnalyticLine, deleteAnalyticLine,
    createAnalyticDistributionModel, updateAnalyticDistributionModel,
    postBankStatement, deleteBankStatement,
    createBankStatementLine, updateBankStatementLine, deleteBankStatementLine,
    reconcileBankLine, recoverBankSettlement, unreconcileBankLine,
    createReconciliationWidget, updateReconciliationWidget, deleteReconciliationWidget,
    createConsolidationAccount, updateConsolidationAccount,
    createConsolidationJournal, createEliminationEntry,
    processConsolidation, validateConsolidation, cancelConsolidation,
    matchEliminationEntries, unmatchEliminationEntry,
    createAccountAsset, updateAccountAsset, deleteAccountAsset,
    confirmAccountAsset, closeAccountAsset, createDepreciationLine,
    computeDepreciationBoard, disposeAccountAsset,
    createIntercompanyRule, updateIntercompanyRule, deleteIntercompanyRule, setIntercompanyRuleActive,
    createIntercompanyTransaction, approveIntercompanyTransaction, processIntercompanyTransaction,
    completeIntercompanyTransaction, errorIntercompanyTransaction,
    cancelIntercompanyTransaction, retryIntercompanyTransaction,
    updateAccountMoveLine, csvImports, trackedBundleImport, cleanupAbandonedImport,
    applyHistoricalPaymentAllocations,
    createAccountPayment, cancelAccountPayment,
    workflowSurface, resolvePostingAccounts, invoiceToPayment,
    createPaymentTerm, updatePaymentTerm, deletePaymentTerm,
    createPaymentTermLine, updatePaymentTermLine, deletePaymentTermLine,
    createCurrencyRate, runFxRevaluation, runFxRevaluationBatch, postRealizedFxGainLoss,
    upsertPartnerCreditControl, createBadDebtWriteOff,
    createAmortizationSchedule, recognizeAmortizationLine, setAccountAssetActive,
  }
}

export type AccountingMutationsBundle = ReturnType<typeof useAccountingMutations>
