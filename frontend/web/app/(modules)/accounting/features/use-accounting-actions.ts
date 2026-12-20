"use client"

import type { FormValues } from "@lumiere/ui/lib/form-types"
import type { HistoryItem } from "../../messages/whatsapp-history-types"
import { recordHistoryUse, verifyHistoryUse } from "../../../../components/whatsapp-handoff"
import {
  historyCurrencyMatches,
  historyMarker,
  saveHistoryEntry,
  useHistoryGuard,
} from "@/lib/whatsapp-submit"
import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { resolveDraftInvoiceDocument } from "../../../../../packages/ui/src/accounting-components/invoice-document"
import { reconciliationSelectionIssue } from "@lumiere/ui/lib/reconciliation-widget-choices"
import { useCallback, useEffect, useMemo } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  isDraftVendorBill,
  isOwnerQueue,
  overdueInvoiceInputsComplete,
  overduePostedInvoices,
} from "@/lib/owner-queues"
import { canUseModuleData, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import {
  accountingParamsToJson,
  analyticParamsToJson,
  toCreateAccountAccountParams,
  toCreateAccountMoveParams,
  toCreateAccountJournalParams,
  toCreateAccountTaxParams,
  toCreateCrossoveredBudgetParams,
  toCreateAnalyticAccountParams,
  toCreateAnalyticLineParams,
  toCreateAnalyticDistributionModelParams,
  toCreateAccountReconciliationWidgetParams,
  reconciliationWidgetParamsToJson,
  toCreateFiscalYearParams,
  toCreateAccountPeriodParams,
  toCreateIntercompanyRuleParams,
  intercompanyRuleParamsToJson,
  toCreateIntercompanyTransactionParams,
  intercompanyTransactionParamsToJson,
  toCreateDepreciationLineParams,
  depreciationLineParamsToJson,
  toCreatePaymentParamsFromManualForm,
  toCreatePaymentTermParamsFromForm,
  toCreatePaymentTermLineParamsFromForm,
  toCreateCurrencyRateParamsFromForm,
} from "@/lib/accounting-create-params"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { toAddAccountMoveLineParamsFromForm } from "../account-move-line-forms"
import { stdbParamsToJson } from "@/lib/stdb-params-json"
import { toast } from "sonner"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { useFormDialog,
  EntityRow,
} from "@lumiere/ui"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { downloadDocumentPdf } from "@lumiere/query-hooks/hooks/templates"
import { archiveRenderedPdfAsDocument } from "@/lib/archive-document-pdf"
import { enumTag, isInvoiceLikeMoveType } from "@/lib/accounting-post-draft"
import { ACCOUNTING_ACTION_TABS, ACCOUNTING_CSV_TABS, isAccountingDataAction, moveTypeTag } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { ReconciliationAndEditFormsBundle } from "./use-reconciliation-and-edit-forms"

export interface UseAccountingActionsParams {
  orgId: bigint
  operatingCompanyId: bigint
  companyAvailable: boolean
  accountingActiveTab: string
  searchParams: ReturnType<typeof useSearchParams>
  router: ReturnType<typeof useRouter>
  historyGuard: ReturnType<typeof useHistoryGuard>
  cancelForm: ReturnType<typeof useFormDialog>["cancelForm"]
  runMutation: (op: () => Promise<unknown>) => Promise<boolean>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  reconEditForms: ReconciliationAndEditFormsBundle
  ui: AccountingDialogState
}

export function useAccountingActions({
  orgId,
  operatingCompanyId,
  companyAvailable,
  accountingActiveTab,
  searchParams,
  router,
  historyGuard,
  cancelForm,
  runMutation,
  data,
  mutations,
  options,
  reconEditForms,
  ui,
}: UseAccountingActionsParams) {
  const { t } = useTranslation()
  const {
    accountsRead, allMoves, allMovesRead, accountMoveLinesRead,
    taxesRead, budgetsRead, budgetLinesRead, budgetPostsRead,
    taxDeadlinesRead, taxGroupsRead, taxJurisdictionsRead, taxSchedulesRead,
    analyticRead, analyticLinesRead, analyticDistributionRead,
    bankStatementsRead, bankStatementLinesRead, bankMatchCandidatesRead,
    reconciliationWidgetsRead, fixedAssetsRead, accountPaymentsRead,
    paymentTermsRead, paymentTermLinesRead, depreciationLinesRead,
    companiesRead, invoicePersonalization, invoiceIdentityState, invoiceSeller,
    currencies, currenciesRead, intercompanyRulesRead, intercompanyTransactionsRead,
    saleOrdersRead, contactsRead, productsRead, journalsRead,
    accountTypes, accountTypesRead, accountGroupsRead,
    consolidationAccountsRead, consolidationJournalsRead, eliminationEntriesRead,
    fxRevaluationRunsRead, partnerCreditControlsRead,
    amortizationSchedulesRead, amortizationLinesRead,
    fiscalYearsRawRead, accountPeriodsRawRead, financialReportsRead,
    statementDrilldown, statementSources, statementItems,
  } = data
  const {
    createAccount, createMove, createTax, createBudget,
    createAnalyticAccount, createAnalyticLine, createAnalyticDistributionModel,
    createReconciliationWidget, createFiscalYear, createAccountPeriod,
    createAccountPayment, createPaymentTerm, createPaymentTermLine,
    createAccountJournal, addAccountMoveLine, createCurrencyRate,
    createDepreciationLine, createIntercompanyRule, createIntercompanyTransaction,
    postMove, documentUploads, invoiceToPayment,
  } = mutations
  const { defaultCurrencyId } = options
  const { reconciliationSelectionContext, reconciliationSelectionMessage } = reconEditForms
  const {
    quickActionForm, setQuickActionForm,
    selectedInvoice, setSelectedInvoice,
    setInvoiceSheetRecord,
    setShowCreateInvoice, setShowCreateBill,
    setCreditNoteSource,
    setAnalyticAccountEdit, setAnalyticLineEdit, setAnalyticDistEdit,
    setBankStatementDetail, setBankLineCreateOpen, setBankLineEdit, setBankLineMatchFocus,
    bankLinkLocked, bankLinkLockRef,
    setReconciliationWidgetEdit, setFiscalYearEdit, setFiscalSetupOpen, setAccountPeriodEdit,
    csvKind, setCsvKind,
    setRegisterPaymentForId, setReconcilePaymentOpen,
    setJournalEdit, setPaymentTermLineEdit,
    setSelectedFixedAsset, setDepreciationLineCreateOpen,
    setIntercompanyRuleEdit, setIntercompanyTxCreateOpen,
    setMoveLineEdit, setChatterTarget, setGlDrilldownAccount,
    setInvoiceDocBusy,
  } = ui

  const postDraft = useCallback(
    (move: unknown) => {
      const row = move as EntityRow
      if (!row.id || accountMoveState.id(row.state) !== "Draft") return
      const id = row.id as string | number | bigint
      const mt = moveTypeTag(row)
      if (isInvoiceLikeMoveType(mt)) {
        // The workflow surface already reports the failure.
        void invoiceToPayment.postInvoice.execute(String(id)).catch(() => undefined)
      } else {
        void runMutation(() => postMove.mutateAsync(id))
      }
    },
    [postMove, invoiceToPayment.postInvoice, runMutation],
  )

  const handleInvoiceDownloadPdf = useCallback(async (move?: { id?: unknown }) => {
    const target = move ?? selectedInvoice
    if (!target?.id) return
    try {
      setInvoiceDocBusy("download")
      await downloadDocumentPdf("account-move", Number(target.id))
    } catch (e) {
      toast.error(t("accounting.invoices.invoiceActions.download"), {
        description: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setInvoiceDocBusy(null)
    }
  }, [selectedInvoice, t])

  const handleInvoiceArchivePdf = useCallback(async () => {
    if (!selectedInvoice?.id) return
    try {
      setInvoiceDocBusy("archive")
      await archiveRenderedPdfAsDocument({
        kind: "account-move",
        recordId: Number(selectedInvoice.id),
        saveGenerated: documentUploads.submitGenerated,
        name: String(selectedInvoice.name ?? `Invoice ${selectedInvoice.id}`),
      })
      toast.success("Archived to Documents", {
        description: "PDF stored as a linked document version.",
      })
    } catch (e) {
      toast.error("Archive PDF", {
        description: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setInvoiceDocBusy(null)
    }
  }, [selectedInvoice, documentUploads])

  const handleInvoiceSendEmail = useCallback((move?: { id?: unknown }) => {
    const id = optionalBigIntU64(move?.id ?? selectedInvoice?.id)
    if (id == null || id <= 0n) return
    // Review a single document; never drain the organization-wide mail queue here.
    router.push(`/accounting/invoices/${id}?review=email`)
  }, [selectedInvoice?.id, router])

  // ── Derived data ────────────────────────────────────────────────────────────
  const companyMoves = useMemo(
    () => allMoves.filter((move) => move.organizationId === orgId && move.companyId === operatingCompanyId),
    [allMoves, orgId, operatingCompanyId],
  )
  const invoices = useMemo(
    () => companyMoves.filter((move) => moveTypeTag(move as EntityRow) === "OutInvoice"),
    [companyMoves],
  )
  const bills = useMemo(
    () => companyMoves.filter((move) => moveTypeTag(move as EntityRow) === "InInvoice"),
    [companyMoves],
  )

  const queueParam = searchParams.get("ownerQueue")
  const overdueQueue = isOwnerQueue("overdueInvoices", accountingActiveTab, queueParam)
  const draftBillQueue = isOwnerQueue("draftBills", accountingActiveTab, queueParam)
  const moveListState = mergeModuleStates([allMovesRead.state, currenciesRead.state])
  const invoiceListState = overdueQueue && moveListState.status === "ready" && !overdueInvoiceInputsComplete(companyMoves)
    ? { status: "error" as const, message: t("overview.financial.incompleteSource", { defaultValue: "Required financial fields unavailable" }) }
    : moveListState
  const invoiceListRows = useMemo(() => overdueQueue ? overduePostedInvoices(companyMoves) : invoices, [overdueQueue, companyMoves, invoices])
  const billListRows = useMemo(() => draftBillQueue ? companyMoves.filter(isDraftVendorBill) : bills, [draftBillQueue, companyMoves, bills])

  // Each overview card owns its source state; an unavailable auxiliary read must
  // never become a zero balance or hide the other independently available queues.
  const manualInvoiceReadState = mergeModuleStates([
    accountsRead.state, accountTypesRead.state, journalsRead.state, contactsRead.state, taxesRead.state,
    productsRead.state, paymentTermsRead.state, currenciesRead.state, companiesRead.state, taxGroupsRead.state,
    fiscalYearsRawRead.state, accountPeriodsRawRead.state,
  ])
  const draftReviewState = mergeModuleStates([invoiceIdentityState, invoicePersonalization.state])
  const selectedInvoiceCompanyMatches = selectedInvoice != null && String(selectedInvoice.companyId) === String(operatingCompanyId)
  const selectedDraftReviewState = !selectedInvoiceCompanyMatches
    ? { status: "error" as const, message: "Select this invoice’s company before reviewing or posting it." }
    : draftReviewState
  const selectedInvoiceMoveType = enumTag(selectedInvoice?.moveType)
  const draftInvoicePersonalization = selectedInvoice && selectedInvoiceCompanyMatches && ["OutInvoice", "OutRefund"].includes(selectedInvoiceMoveType) && invoicePersonalization.profile && invoiceSeller
    ? resolveDraftInvoiceDocument(selectedInvoice.metadata, invoicePersonalization.profile, invoicePersonalization.profileVersionIds, invoiceSeller)
    : null
  // ── Form submit handler (entity tabs: taxes, budgets) ───────────────────────
  const dataState = {
    dashboard: { status: "ready" } as const,
    accounts: mergeModuleStates([accountsRead.state, accountTypesRead.state, accountGroupsRead.state]),
    "journal-entries": mergeModuleStates([
      allMovesRead.state,
      accountMoveLinesRead.state,
      accountsRead.state,
      saleOrdersRead.state,
      journalsRead.state,
    ]),
    invoices: mergeModuleStates([
      allMovesRead.state,
      accountMoveLinesRead.state,
      accountsRead.state,
      saleOrdersRead.state,
      journalsRead.state,
    ]),
    bills: mergeModuleStates([
      draftBillQueue ? moveListState : allMovesRead.state,
      accountMoveLinesRead.state,
      accountsRead.state,
      saleOrdersRead.state,
      journalsRead.state,
    ]),
    taxes: taxesRead.state,
    payments: mergeModuleStates([
      accountPaymentsRead.state,
      contactsRead.state,
      journalsRead.state,
      currenciesRead.state,
      companiesRead.state,
      allMovesRead.state,
    ]),
    "payment-operations": mergeModuleStates([
      accountMoveLinesRead.state,
      accountsRead.state,
      contactsRead.state,
      journalsRead.state,
      currenciesRead.state,
      companiesRead.state,
    ]),
    "tax-groups": taxGroupsRead.state,
    "tax-jurisdictions": taxJurisdictionsRead.state,
    "tax-schedules": mergeModuleStates([taxSchedulesRead.state, taxJurisdictionsRead.state, taxesRead.state]),
    "tax-deadlines": taxDeadlinesRead.state,
    "payment-terms": paymentTermsRead.state,
    "payment-term-lines": mergeModuleStates([paymentTermLinesRead.state, paymentTermsRead.state]),
    budgets: mergeModuleStates([budgetsRead.state, budgetLinesRead.state, budgetPostsRead.state]),
    analytic: mergeModuleStates([analyticRead.state, currenciesRead.state, companiesRead.state]),
    "analytic-lines": mergeModuleStates([
      analyticLinesRead.state,
      analyticRead.state,
      currenciesRead.state,
      companiesRead.state,
    ]),
    "analytic-distribution": mergeModuleStates([analyticDistributionRead.state, analyticRead.state]),
    "bank-statements": mergeModuleStates([
      bankStatementsRead.state,
      bankStatementLinesRead.state,
      bankMatchCandidatesRead.state,
      contactsRead.state,
      journalsRead.state,
      currenciesRead.state,
      companiesRead.state,
    ]),
    "reconciliation-widgets": mergeModuleStates([
      reconciliationWidgetsRead.state,
      accountsRead.state,
      contactsRead.state,
    ]),
    "fixed-assets": mergeModuleStates([
      fixedAssetsRead.state,
      depreciationLinesRead.state,
      accountsRead.state,
      journalsRead.state,
      currenciesRead.state,
      companiesRead.state,
      allMovesRead.state,
    ]),
    "fiscal-years": fiscalYearsRawRead.state,
    "account-periods": accountPeriodsRawRead.state,
    "fx-revaluation": mergeModuleStates([
      fxRevaluationRunsRead.state,
      currenciesRead.state,
      journalsRead.state,
      accountsRead.state,
      accountPaymentsRead.state,
      allMovesRead.state,
    ]),
    "credit-control": mergeModuleStates([
      partnerCreditControlsRead.state,
      contactsRead.state,
      journalsRead.state,
      accountsRead.state,
      allMovesRead.state,
    ]),
    amortization: mergeModuleStates([
      amortizationSchedulesRead.state,
      amortizationLinesRead.state,
      journalsRead.state,
      accountsRead.state,
      currenciesRead.state,
    ]),
    consolidation: mergeModuleStates([
      consolidationAccountsRead.state,
      consolidationJournalsRead.state,
      eliminationEntriesRead.state,
      companiesRead.state,
      currenciesRead.state,
      accountPeriodsRawRead.state,
    ]),
    "intercompany-rules": mergeModuleStates([
      intercompanyRulesRead.state,
      companiesRead.state,
      journalsRead.state,
      accountsRead.state,
    ]),
    "intercompany-transactions": mergeModuleStates([
      intercompanyTransactionsRead.state,
      companiesRead.state,
      currenciesRead.state,
      saleOrdersRead.state,
      allMovesRead.state,
    ]),
    "account-journals": journalsRead.state,
    "move-lines": statementDrilldown.status !== "none" ? (
      statementSources.status !== "ready" ? statementSources
        : statementItems.status === "ready" ? { status: "ready" as const }
          : { status: "partial" as const, message: t("reports.drilldown.scopeUnavailable", { defaultValue: "The saved report scope could not be verified. Return to the report and open its journal items again." }) }
    ) : mergeModuleStates([
      accountMoveLinesRead.state,
      accountsRead.state,
      saleOrdersRead.state,
      allMovesRead.state,
    ]),
    // The checklist owns source truth and retries per check, like the overview.
    "period-close": { status: "ready" } as const,
  }
  type AccountingTab = keyof typeof dataState
  const isAccountingTab = (tab: string): tab is AccountingTab =>
    Object.prototype.hasOwnProperty.call(dataState, tab)
  const tabUsable = (tab: string | undefined) =>
    tab == null || (isAccountingTab(tab) && canUseModuleData(dataState[tab]))
  const actionUsable = (action: string) =>
    !isAccountingDataAction(action) || tabUsable(ACCOUNTING_ACTION_TABS[action])
  const quickActionUsable = quickActionForm == null || (actionUsable(quickActionForm.action)
    && (!quickActionForm.history || historyGuard.current(quickActionForm.history)))
  const csvUsable = csvKind == null || tabUsable(ACCOUNTING_CSV_TABS[csvKind])
  // Overview can open these dialogs while a different source's tab is active.
  // Close them when their own primary reads stop being usable.
  const bankDetailUsable = companyAvailable && canUseModuleData(bankStatementsRead.state) && canUseModuleData(bankStatementLinesRead.state)
  const manualInvoiceDataReady = companyAvailable && manualInvoiceReadState.status === "ready"
  useEffect(() => {
    if (!bankDetailUsable && !bankLinkLockRef.current) {
      setBankStatementDetail(null)
      setBankLineMatchFocus(null)
      setBankLineEdit(null)
      setBankLineCreateOpen(false)
    }
    if (!manualInvoiceDataReady) {
      setShowCreateInvoice(false)
      setShowCreateBill(false)
    }
  }, [bankDetailUsable, manualInvoiceDataReady, bankLinkLocked])
  // Record sheets, row editors and prompts are opened from the active tab's rows.
  const activeTabUsable = companyAvailable && tabUsable(accountingActiveTab)
  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!csvUsable) setCsvKind(null)
    if (!activeTabUsable) {
      setSelectedInvoice(null)
      setInvoiceSheetRecord(null)
      setShowCreateInvoice(false)
      setShowCreateBill(false)
      setCreditNoteSource(null)
      setAnalyticAccountEdit(null)
      setAnalyticLineEdit(null)
      setAnalyticDistEdit(null)
      if (!bankLinkLockRef.current) setBankStatementDetail(null)
      setBankLineCreateOpen(false)
      setBankLineEdit(null)
      if (!bankLinkLockRef.current) setBankLineMatchFocus(null)
      setReconciliationWidgetEdit(null)
      setFiscalYearEdit(null)
      setFiscalSetupOpen(false)
      setAccountPeriodEdit(null)
      setRegisterPaymentForId(null)
      setReconcilePaymentOpen(false)
      setJournalEdit(null)
      setPaymentTermLineEdit(null)
      setSelectedFixedAsset(null)
      setDepreciationLineCreateOpen(false)
      setIntercompanyRuleEdit(null)
      setIntercompanyTxCreateOpen(false)
      setMoveLineEdit(null)
      setChatterTarget(null)
      setGlDrilldownAccount(null)
      cancelForm()
    }
  }, [quickActionUsable, csvUsable, activeTabUsable, cancelForm, bankLinkLocked])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: FormValues,
    history?: HistoryItem,
  ) => {
    if (!companyAvailable) throw new Error("Select an active company before saving this accounting form.")
    if (isAccountingDataAction(action) && dataState[ACCOUNTING_ACTION_TABS[action]].status !== "ready") {
      throw new Error("The accounting records needed by this form are not ready. Refresh their source before saving.")
    }
    if (action === "createAccount") {
      const p = toCreateAccountAccountParams(formData, {
        companyId: operatingCompanyId,
        accountTypes,
      })
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createAccount.mutateAsync(p)
    } else if (action === "createMove") {
      const p = toCreateAccountMoveParams(formData, operatingCompanyId)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createMove.mutateAsync(p)
    } else if (action === "createTax") {
      await createTax.mutateAsync({
        companyId: operatingCompanyId,
        params: toCreateAccountTaxParams(formData),
      })
    } else if (action === "createBudget") {
      await createBudget.mutateAsync(toCreateCrossoveredBudgetParams(formData, operatingCompanyId))
    } else if (action === "createAnalyticAccount") {
      const fd = { ...formData }
      if (fd.currencyId === "" || fd.currencyId == null) {
        fd.currencyId = defaultCurrencyId.toString()
      }
      const p = toCreateAnalyticAccountParams(fd, defaultCurrencyId, operatingCompanyId)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createAnalyticAccount.mutateAsync(analyticParamsToJson(p, "CreateAnalyticAccountParams"))
    } else if (action === "createAnalyticLine") {
      const p = toCreateAnalyticLineParams(formData, defaultCurrencyId)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createAnalyticLine.mutateAsync(analyticParamsToJson(p, "CreateAnalyticLineParams"))
    } else if (action === "createAnalyticDistributionModel") {
      const p = toCreateAnalyticDistributionModelParams(formData, operatingCompanyId)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createAnalyticDistributionModel.mutateAsync(analyticParamsToJson(p, "CreateAnalyticDistributionModelParams"))
    } else if (action === "createReconciliationWidget") {
      const issue = reconciliationSelectionIssue(formData, reconciliationSelectionContext)
      if (issue) throw new Error(reconciliationSelectionMessage(issue))
      const p = toCreateAccountReconciliationWidgetParams(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createReconciliationWidget.mutateAsync(reconciliationWidgetParamsToJson(p))
    } else if (action === "createFiscalYear") {
      if (operatingCompanyId <= 0n) {
        throw new Error("No operating company is available for this organization")
      }
      const p = toCreateFiscalYearParams(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createFiscalYear.mutateAsync(accountingParamsToJson(p, "CreateFiscalYearParams"))
    } else if (action === "createAccountPeriod") {
      const p = toCreateAccountPeriodParams(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createAccountPeriod.mutateAsync(accountingParamsToJson(p, "CreateAccountPeriodParams"))
    } else if (action === "createAccountPayment") {
      const p = toCreatePaymentParamsFromManualForm(formData, operatingCompanyId)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      if (!history) return createAccountPayment.mutateAsync(p)
      if (!p.date || !["InBound", "OutBound"].includes(String(formData.paymentType))
        || !["Customer", "Supplier"].includes(String(formData.partnerType))) {
        throw new Error(t("accounting.history.invalid", { defaultValue: "Select a date, payment direction and partner type." }))
      }
      if (!historyCurrencyMatches(history.proposal, p.currencyId, currencyCodeMap(currencies))) {
        throw new Error(t("accounting.history.currency", {
          defaultValue: "Select the approved payment currency ({{currency}}).", currency: history.proposal.currency,
        }))
      }
      const payment = { ...p, idempotencyKey: "create-payment:" + historyMarker(history) }
      await historyGuard.run(history, async () => {
        const linked = await saveHistoryEntry({
          item: history, target: { module: "payment", params: payment }, current: historyGuard.current,
          read: () => fetchQueryList("/api/query/account-payments", "Payment could not be verified."),
          verify: verifyHistoryUse, create: () => createAccountPayment.mutateAsync(payment), receipt: recordHistoryUse,
        })
        if (!historyGuard.current(history)) return
        if (!linked) showWorkflowToast({
          kind: "error",
          title: t("accounting.history.saved", { defaultValue: "Payment draft saved" }),
          description: t("accounting.history.unlinked", { defaultValue: "The link to the report could not be verified. Check the existing draft before creating another." }),
        })
        historyGuard.finish(history)
      })
    } else if (action === "createPaymentTerm") {
      const p = toCreatePaymentTermParamsFromForm(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createPaymentTerm.mutateAsync(stdbParamsToJson(p, "CreatePaymentTermParams"))
    } else if (action === "createPaymentTermLine") {
      const p = toCreatePaymentTermLineParamsFromForm(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createPaymentTermLine.mutateAsync(stdbParamsToJson(p, "CreatePaymentTermLineParams"))
    } else if (action === "createAccountJournal") {
      const params = toCreateAccountJournalParams(formData, operatingCompanyId)
      await createAccountJournal.mutateAsync(params)
    } else if (action === "addAccountMoveLine") {
      const parsed = toAddAccountMoveLineParamsFromForm(formData)
      if (!parsed) throw new Error(t("accounting.forms.invalidEntries"))
      await addAccountMoveLine.mutateAsync({ moveId: parsed.moveId, params: parsed.params })
    } else if (action === "createCurrencyRate") {
      const p = toCreateCurrencyRateParamsFromForm(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createCurrencyRate.mutateAsync(p)
    } else if (action === "createDepreciationLine") {
      const p = toCreateDepreciationLineParams(formData)
      if (!p) throw new Error(t("accounting.forms.invalidEntries", { defaultValue: "Check the required fields and selected records. No save was sent; your entries are retained." }))
      await createDepreciationLine.mutateAsync(depreciationLineParamsToJson(p))
    } else if (action === "createIntercompanyRule") {
      const sourceCompanyId = optionalBigIntU64(formData.sourceCompanyId)
      const destinationCompanyId = optionalBigIntU64(formData.destinationCompanyId)
      const p = toCreateIntercompanyRuleParams(formData)
      if (!p || sourceCompanyId == null || destinationCompanyId == null) throw new Error(t("accounting.forms.invalidEntries"))
      await createIntercompanyRule.mutateAsync({
        sourceCompanyId,
        destinationCompanyId,
        params: intercompanyRuleParamsToJson(p),
      })
    } else if (action === "createIntercompanyTransaction") {
      const p = toCreateIntercompanyTransactionParams(formData)
      if (!p || operatingCompanyId <= 0n) throw new Error(t("accounting.forms.invalidEntries"))
      await createIntercompanyTransaction.mutateAsync({
        originCompanyId: operatingCompanyId,
        params: intercompanyTransactionParamsToJson(p),
      })
    } else {
      throw new Error(t("accounting.forms.unsupportedAction", { defaultValue: "This form action is unavailable. Close and reopen the form before trying again." }))
    }
  }


  return {
    postDraft,
    handleInvoiceDownloadPdf,
    handleInvoiceArchivePdf,
    handleInvoiceSendEmail,
    companyMoves,
    invoices,
    bills,
    overdueQueue,
    draftBillQueue,
    moveListState,
    invoiceListState,
    invoiceListRows,
    billListRows,
    manualInvoiceReadState,
    draftReviewState,
    selectedDraftReviewState,
    selectedInvoiceMoveType,
    draftInvoicePersonalization,
    dataState,
    quickActionUsable,
    csvUsable,
    activeTabUsable,
    handleFormSubmit,
  }
}

export type AccountingActionsBundle = ReturnType<typeof useAccountingActions>
