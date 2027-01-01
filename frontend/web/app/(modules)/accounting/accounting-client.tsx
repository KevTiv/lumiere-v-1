"use client"
import { accountingWorkspace } from "@/lib/finance-workspace-tools"
import { isDraftVendorBill, overdueInvoiceInputsComplete, overduePostedInvoices } from "@/lib/owner-queues"

import { WhatsAppHandoff } from "../../../components/whatsapp-handoff"
import { paymentDefaults, useHistoryGuard } from "@/lib/whatsapp-submit"
import { ModuleWorkView } from "../../../components/work-board/module-work-view"
import { reportBasisKey, reportPeriod } from "../reports/report-workspace-model"
import { moduleWorkBoardTabId } from "@lumiere/ui/lib/module-types"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useExplainErpError, useOpenErpAiChat } from "@/lib/erp-ai-context"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { AccountMove as LedgerMove } from "@lumiere/ui/lib/accounting-types"
import { AccountingAuthoringPreview, hasAccountingAuthoringPreview } from "./accounting-authoring-preview"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import { ReconciliationMoveLineProvider } from "@lumiere/ui/forms/reconciliation-move-line-picker"
import { useCallback, useEffect, useMemo, useRef } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { QuickCreateCompanyNotice } from "@lumiere/ui/pages/module-quick-create"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { OwnerQueueScope } from "../../../components/owner-queue-scope"
import { useClearModuleUrlFilter, useModuleUrlFilters } from "@lumiere/ui/lib/module-url-filters"
import { useCompanyHandoff } from "@/lib/use-company-handoff"
import { canUseModuleData, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  useRBAC,
  MissingOrganization,
  mergeFieldDefaultValues,
  AccountingSetupReadinessPanel,
  evaluateAccountingSetupReadiness,
  type FormConfig,
  CurrencyFormatProvider,
  useFormDialog,
} from "@lumiere/ui"
import { accountingModuleConfig } from "@/lib/module-dashboard-configs"
import { PaymentOperationsPanel } from "./payment-operations-panel"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import type {
  AccountAnalyticAccount,
  AccountFiscalYear,
  AccountPeriod,
  CrossoveredBudget,
} from "@lumiere/query-hooks/hooks/accounting"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { AccountingModals } from "./features/accounting-modals"
import { AccountingRowEditModals } from "./features/accounting-row-edit-modals"
import { useAccountingOverviewPanels } from "./features/accounting-workspace-tabs"
import { BankStatementDetailDialog } from "./features/bank-statement-detail-dialog"
import { useAccountingActions } from "./features/use-accounting-actions"
import { useAccountingCsvImport } from "./features/use-accounting-csv-import"
import { useAccountingData } from "./features/use-accounting-data"
import { useAccountingDialogState } from "./features/use-accounting-dialog-state"
import { useAccountingFormConfigs } from "./features/use-accounting-form-configs"
import { useAccountingModuleConfig } from "./features/use-accounting-module-config"
import { useAccountingMutations } from "./features/use-accounting-mutations"
import { useAccountingOptions } from "./features/use-accounting-options"
import { useAccountingRecordSheets } from "./features/use-accounting-record-sheets"
import { useBankReconciliation } from "./features/use-bank-reconciliation"
import { useFixedAssetsConfig } from "./features/use-fixed-assets-config"
import { useOperationsEntityConfigs } from "./features/use-operations-entity-configs"
import { useReconciliationAndEditForms } from "./features/use-reconciliation-and-edit-forms"
import { useTaxAndFiscalConfigs } from "./features/use-tax-and-fiscal-configs"

interface AccountingClientProps {
  initialBudgets?: CrossoveredBudget[]
  initialAnalytic?: AccountAnalyticAccount[]
  initialFiscalYears?: AccountFiscalYear[]
  initialAccountPeriods?: AccountPeriod[]
  organizationId?: number
}

type AccountingClientLoadedProps = Omit<AccountingClientProps, "organizationId"> & {
  organizationId: number
}

type AccountingClientReadyProps = AccountingClientLoadedProps & {
  operatingCompanyId: bigint
  companyAvailable: boolean
}

export function AccountingClient(props: AccountingClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <AccountingClientLoaded {...props} organizationId={props.organizationId} />
}

function AccountingClientLoaded(props: AccountingClientLoadedProps) {
  const { activeCompanyReady } = useErpSession()
  const switchingCompany = useCompanyHandoff()
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(props.organizationId)
  const retainedCompany = useRef(operatingCompanyId)
  if (operatingCompanyId != null) retainedCompany.current = operatingCompanyId
  if (switchingCompany) {
    return <PageSkeleton kind="workspace" aria-label="Switching operating company…" />
  }
  if (retainedCompany.current == null) {
    return (
      <div className="space-y-4 rounded-(--panel-radius) border border-dashed p-(--group-gap) text-sm text-muted-foreground" role="status">
        <QuickCreateCompanyNotice moduleId="accounting" ready={activeCompanyReady !== false} />
        <p>Select an active company to open the accounting workspace.</p>
        <a
          href="/settings?section=finance-setup"
          className="inline-flex min-h-(--control-height) items-center rounded-(--control-radius) bg-primary px-3 text-sm font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Complete Finance setup
        </a>
      </div>
    )
  }
  return <AccountingClientReady {...props} operatingCompanyId={retainedCompany.current} companyAvailable={operatingCompanyId != null} />
}

function AccountingClientReady({
  initialBudgets,
  initialAnalytic,
  initialFiscalYears,
  initialAccountPeriods,
  organizationId,
  operatingCompanyId,
  companyAvailable,
}: AccountingClientReadyProps) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const invoiceFilters = useModuleUrlFilters()
  const clearModuleFilter = useClearModuleUrlFilter()
  const clearInvoiceFilter = useCallback((key: string) => {
    if (key !== "*") return clearModuleFilter(key)
    const params = new URLSearchParams(searchParams.toString())
    params.delete("filter")
    const query = params.toString()
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false })
  }, [clearModuleFilter, pathname, router, searchParams])
  const { t, i18n } = useTranslation()
  const explainError = useExplainErpError()
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const { askForm: showForm, cancelForm, formDialog } = useFormDialog()
  const { identity } = useErpSession()
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles)
  const moduleConfigBase = useMemo(() => accountingModuleConfig(t), [t])
  const accountingTabIds = useMemo(
    () => {
      const workTabId = moduleWorkBoardTabId(moduleConfigBase)
      return [
        ...moduleConfigBase.tabs.map((tab) => tab.id),
        "account-journals",
        "move-lines",
        "period-close",
        ...(workTabId ? [workTabId] : []),
      ]
    },
    [moduleConfigBase],
  )
  const { activeTab: accountingActiveTab, setActiveTab: setAccountingActiveTab } = useModuleTab(
    moduleConfigBase.defaultTab ?? "dashboard",
    accountingTabIds,
    { history: "push" },
  )
  const openErpAiChat = useOpenErpAiChat()
  const askAboutMove = useCallback((move: LedgerMove) => {
    const recordId = parseStrictU64(move.id)
    if (!companyAvailable || recordId == null || recordId === 0n ||
      String(move.companyId) !== String(operatingCompanyId) ||
      String(move.organizationId) !== String(organizationId)) return
    openErpAiChat({ selection: {
      activeTab: "journal-entries",
      entityType: "account_move",
      entityId: recordId.toString(),
      selectionSummary: move.name || `#${recordId}`,
    } })
  }, [companyAvailable, openErpAiChat, operatingCompanyId, organizationId])
  /** BigInt organization id for `useStdbQuery` cache keys (not SpacetimeDB `company_id` reducers). */
  const { orgId } = orgBigInts(organizationId)

  // Quick-action form modal (dashboard tab)
  const canPreparePayment = companyAvailable && permissionsReady !== false && checkPermission("payment", "create").allowed
  const historyGuard = useHistoryGuard({ module: "payment", organizationId: orgId, companyId: operatingCompanyId, identity, allowed: canPreparePayment })

  const ui = useAccountingDialogState(accountingActiveTab)
  const { setPromptWorkspace } = ui
  const askForm = useCallback(async (request: Parameters<typeof showForm>[0]) => {
    setPromptWorkspace(accountingActiveTab)
    try { return await showForm(request) }
    finally { setPromptWorkspace(null) }
  }, [showForm, accountingActiveTab, setPromptWorkspace])

  const runMutation = useCallback(
    async (op: () => Promise<unknown>): Promise<boolean> => {
      try {
        await op()
        return true
      } catch (e) {
        showWorkflowToast({
          kind: "error",
          title: t("common.error.title"),
          description: e instanceof Error ? e.message : t("common.error.generic"),
        })
        return false
      }
    },
    [t],
  )

  const runTaxCommand = useCallback(
    async (title: string, work: () => Promise<unknown>) => {
      try {
        await work()
        showWorkflowToast({ kind: "success", title })
      } catch (err) {
        showWorkflowToast({
          kind: "error",
          title,
          description: err instanceof Error ? err.message : t("common.error.generic"),
        })
        throw err
      }
    },
    [t],
  )

  const data = useAccountingData({
    organizationId,
    orgId,
    operatingCompanyId,
    companyAvailable,
    accountingActiveTab,
    canPreparePayment,
    searchParams,
    initialBudgets,
    initialAnalytic,
    initialFiscalYears,
    initialAccountPeriods,
    ui,
  })

  const mutations = useAccountingMutations({
    organizationId,
    orgId,
    operatingCompanyId,
    accounts: data.accounts,
  })

  const options = useAccountingOptions({
    operatingCompanyId,
    setAccountingActiveTab,
    data,
    ui,
  })

  const formConfigs = useAccountingFormConfigs({
    options,
    ui,
  })

  const reconEditForms = useReconciliationAndEditForms({
    orgId,
    operatingCompanyId,
    data,
    mutations,
    options,
    ui,
  })

  const recordSheets = useAccountingRecordSheets({
    organizationId,
    orgId,
    operatingCompanyId,
    companyAvailable,
    checkPermission,
    data,
    options,
    ui,
  })

  const taxAndFiscal = useTaxAndFiscalConfigs({
    organizationId,
    operatingCompanyId,
    checkPermission,
    askForm,
    confirmDialog,
    runTaxCommand,
    data,
    mutations,
    options,
    ui,
  })

  const bankRecon = useBankReconciliation({
    organizationId,
    operatingCompanyId,
    companyAvailable,
    currentUserId: currentUser?.id,
    checkPermission,
    askForm,
    runTaxCommand,
    data,
    mutations,
    options,
    recordSheets,
    ui,
  })

  const fixedAssetsConfig = useFixedAssetsConfig({
    orgId,
    operatingCompanyId,
    askForm,
    confirmDialog,
    runTaxCommand,
    data,
    mutations,
    options,
    ui,
  })

  const opsConfigs = useOperationsEntityConfigs({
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
  })

  const actions = useAccountingActions({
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
  })

  const csvImport = useAccountingCsvImport({
    orgId,
    operatingCompanyId,
    checkPermission,
    mutations,
    options,
  })

  const overview = useAccountingOverviewPanels({
    organizationId,
    operatingCompanyId,
    moduleConfigBase,
    checkPermission,
    setAccountingActiveTab,
    data,
    mutations,
    options,
    formConfigs,
    actions,
    ui,
  })

  const {
    authoringCompanyLabel,
    config,
    data: tabData,
    dataLoading,
    handleEntityRowClick,
  } = useAccountingModuleConfig({
    organizationId,
    orgId,
    operatingCompanyId,
    currentUserId: currentUser?.id,
    router,
    moduleConfigBase,
    invoiceFilters,
    clearInvoiceFilter,
    checkPermission,
    confirmDialog,
    askAboutMove,
    setAccountingActiveTab,
    runMutation,
    data,
    mutations,
    options,
    formConfigs,
    reconEditForms,
    recordSheets,
    taxAndFiscal,
    bankRecon,
    fixedAssetsConfig,
    opsConfigs,
    actions,
    csvImport,
    overview,
    ui,
  })

  const {
    accounts, accountsRead, allMoves, allMovesRead, accountMoveLines, accountMoveLinesRead,
    currencies, journals, saleOrdersRead, journalsRead, statementDrilldown,
  } = data
  const {
    currencySelectOptions, defaultCurrencyId, operatingCompanyCurrencyCode,
    journalFieldOptionsForModularForm, glAccountFieldOptions, partnerSelectOptions,
    accountingSetup, readinessByAction, accountingSetupDataState,
    openInvoiceCreate, openBillCreate, handleReadinessResolve,
  } = options
  const { journalEntryFormConfig, accountPaymentFormConfig } = formConfigs
  const { reconciliationSelectionContext } = reconEditForms
  const {
    companyMoves, moveListState, overdueQueue, draftBillQueue, invoiceListState, manualInvoiceReadState,
    dataState, activeTabUsable, handleFormSubmit,
  } = actions
  const {
    quickActionForm, setQuickActionForm,
    showCreateInvoice, showCreateBill,
    setShowCreateInvoice, setShowCreateBill,
    setAssistantFormRequest,
    readinessAction, setReadinessAction,
    paymentOperationsLocked, setPaymentOperationsLocked,
    invoiceSheetRecord,
    setModuleFormWorkspace,
  } = ui

  const createIntentOpened = useRef(false)
  useEffect(() => {
    const intent = searchParams.get("create")
    if (intent !== "journal-entry") {
      createIntentOpened.current = false
      return
    }
    if (!companyAvailable || permissionsReady === false || createIntentOpened.current) return
    const journalEntryState = dataState["journal-entries"]
    if (journalEntryState.status === "loading") return
    createIntentOpened.current = true
    const params = new URLSearchParams(searchParams.toString())
    params.delete("create")
    const canCreateJournalEntry = checkPermission("account_move", "create").allowed
    if (canCreateJournalEntry && journalEntryState.status === "ready") {
      params.set("tab", "journal-entries")
      setQuickActionForm({ form: journalEntryFormConfig, action: "createMove" })
    }
    const query = params.toString()
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false })
  }, [
    checkPermission,
    companyAvailable,
    dataState,
    journalEntryFormConfig,
    pathname,
    permissionsReady,
    router,
    searchParams,
    setQuickActionForm,
  ])

  const quickActionConfig = quickActionForm?.form ?? journalEntryFormConfig
  const renderAccountingAuthoringPreview = (values: FormValues, form: FormConfig) => {
    if (!hasAccountingAuthoringPreview(form.id)) return null
    const selectedJournal = journals.find((journal) => String(journal.id) === String(values.journalId ?? ""))
    const currencyId = String(selectedJournal?.currencyId ?? defaultCurrencyId)
    return <AccountingAuthoringPreview
      key={form.id}
      config={form}
      values={values}
      companyId={String(operatingCompanyId)}
      companyLabel={authoringCompanyLabel}
      currencyLabel={currencySelectOptions.find((option) => option.value === currencyId)?.label ?? "—"}
      moves={allMoves}
      moveLines={accountMoveLines}
      ledgerLoaded={canUseModuleData(allMovesRead.state) && canUseModuleData(accountMoveLinesRead.state)}
    />
  }

  const showPaymentOperations = paymentOperationsLocked ||
    (accountingActiveTab === "payment-operations" && dataState["payment-operations"].status === "ready")

  const setupReady = accountingSetupDataState.status === "ready"
  const setupUnavailable =
    accountingSetupDataState.status === "error" ||
    accountingSetupDataState.status === "denied" ||
    accountingSetupDataState.status === "partial"
  const currentAccountingReadiness = useMemo(
    () => evaluateAccountingSetupReadiness(accountingSetup, readinessAction),
    [accountingSetup, readinessAction],
  )
  const showReadinessAbove =
    setupUnavailable || (setupReady && (!currentAccountingReadiness.isReady || readinessAction !== undefined))
  const readinessCompact = readinessAction === undefined && !config.tabGroups?.find((group) => group.tabIds.includes("taxes"))?.tabIds.includes(accountingActiveTab)
  const readinessPanel = companyAvailable && accountingSetupDataState.status !== "loading" ? (
    setupUnavailable ? (
      <div className="mb-4">
        <ModuleDataNotice state={accountingSetupDataState} />
      </div>
    ) : (
      <div className={showReadinessAbove ? "mb-4 space-y-1.5" : "mt-6 space-y-1.5"}>
        <AccountingSetupReadinessPanel
          setup={accountingSetup}
          compact={readinessCompact}
          action={readinessAction}
          onResolve={handleReadinessResolve}
        />
        <div className="flex justify-end px-1">
          <Link
            href="/settings?section=finance-setup"
            className="text-xs font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            Guided company setup
          </Link>
        </div>
      </div>
    )
  ) : null

  return (
    <CurrencyFormatProvider currencies={currencies} defaultCode={operatingCompanyCurrencyCode}>
    <ReconciliationMoveLineProvider value={reconciliationSelectionContext}>
      {activeTabUsable && formDialog}
      {canPreparePayment && dataState.payments.status === "ready" && (
        <WhatsAppHandoff modules={["payment"]} onUse={history => {
          if (!historyGuard.current(history) || quickActionForm || paymentOperationsLocked) return
          setQuickActionForm({
            action: "createAccountPayment", history,
            form: mergeFieldDefaultValues(accountPaymentFormConfig, paymentDefaults(history.proposal, currencySelectOptions)),
          })
        }} />
      )}
      {companyAvailable ? (showReadinessAbove ? readinessPanel : null) : <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm">Select an active company to continue. Original pending operations have been retained.</p>}
      {accountingActiveTab === "move-lines" && statementDrilldown.status !== "none" ? <section className="mb-(--section-gap) space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm" aria-label={t("reports.drilldown.title", { defaultValue: "Statement journal items" })}>
        {statementDrilldown.status === "ready" ? <>
          <p>{t("reports.drilldown.scope", {
            report: statementDrilldown.context.reportId,
            company: statementDrilldown.context.companyId,
            account: statementDrilldown.context.accountId,
            period: reportPeriod({
              dateFrom: { microsSinceUnixEpoch: statementDrilldown.context.fromMicros },
              dateTo: { microsSinceUnixEpoch: statementDrilldown.context.toMicros },
            }, i18n.language) ?? t("reports.workspace.unknown"),
            basis: t(reportBasisKey({ targetMove: statementDrilldown.context.basis })),
          })}</p>
          <p className="text-muted-foreground">{t("reports.drilldown.currentRows", { defaultValue: "These are current authorized journal items in the saved report's scope. Later edits, opening balances, currency translation and cash-flow classification can explain differences from a saved statement." })}</p>
          <a className="inline-block font-medium text-primary underline" href={statementDrilldown.context.returnHref}>{t("reports.drilldown.return", { defaultValue: "Return to saved report" })}</a>
        </> : <p role="alert">{t("reports.drilldown.invalid", { defaultValue: "This report link is incomplete or invalid. No broader ledger has been displayed. Open the saved report and try its journal-items link again." })}</p>}
      </section> : null}
      {companyAvailable && (overdueQueue || draftBillQueue) && (
        <div className="mb-3"><OwnerQueueScope queue={overdueQueue ? "overdueInvoices" : "draftBills"} /></div>
      )}
      {!companyAvailable && <QuickCreateCompanyNotice moduleId="accounting" ready />}
      {companyAvailable ? <ModuleWorkView
        workspaceTools={accountingWorkspace({ organizationId, companyId: operatingCompanyId }, {
          overdue: moveListState.status === "ready" && overdueInvoiceInputsComplete(companyMoves) ? overduePostedInvoices(companyMoves).length : undefined,
          drafts: moveListState.status === "ready" && companyMoves.every(move => move.state != null && move.moveType != null)
            ? companyMoves.filter(isDraftVendorBill).length : undefined,
        })}
        organizationId={organizationId}
        quickCreate={{ companyId: operatingCompanyId, readiness: manualInvoiceReadState }}
        assistantFormBlocked={quickActionForm !== null || showCreateInvoice || showCreateBill || paymentOperationsLocked || invoiceSheetRecord !== null}
        onAssistantFormScopeChange={() => { setShowCreateInvoice(false); setShowCreateBill(false); setQuickActionForm(null); setAssistantFormRequest(null) }}
        assistantCreate={{
          tabIds: ["invoices", "bills", "journal-entries"],
          open: (tabId, prompt, scopeKey) => {
            if (!checkPermission("account_move", "create").allowed) return "denied"
            if (tabId === "journal-entries") {
              const state = mergeModuleStates([allMovesRead.state, accountsRead.state, journalsRead.state, saleOrdersRead.state])
              if (state.status === "loading") return "loading"
              if (state.status !== "ready") return state.status === "denied" ? "denied" : "unavailable"
              setQuickActionForm({ form: journalEntryFormConfig, action: "createMove" })
              setAssistantFormRequest(prompt && scopeKey ? { tabId, prompt, scopeKey } : null)
              return "opened"
            }
            if (accountingSetupDataState.status === "loading" || manualInvoiceReadState.status === "loading") return "loading"
            const action = tabId === "invoices" ? "invoice" : "bill"
            if (manualInvoiceReadState.status !== "ready" || !readinessByAction[action].isReady) {
              setReadinessAction(action)
              return "unavailable"
            }
            if (action === "invoice") openInvoiceCreate()
            else openBillCreate()
            setAssistantFormRequest(prompt && scopeKey ? { tabId, prompt, scopeKey } : null)
            return "opened"
          },
        }}
        config={config}
        fillHeight={!showPaymentOperations && showReadinessAbove}
        data={tabData}
        dataLoading={accountingActiveTab === "dashboard" ? undefined : dataLoading}
        dataState={overdueQueue && dataState.invoices.status === "ready"
          ? { ...dataState, invoices: invoiceListState }
          : dataState}
        onFormSubmit={(tab, action, values) => handleFormSubmit(tab, action, values)}
        hasCreatePreview={(form) => hasAccountingAuthoringPreview(form.id)}
        renderCreatePreview={(_tabId, values, form) => renderAccountingAuthoringPreview(values, form)}
        onRowClick={handleEntityRowClick}
        activeTab={accountingActiveTab}
        onActiveTabChange={setAccountingActiveTab}
        onOpenFormChange={setModuleFormWorkspace}
        runtimeForms={{
          organizationId,
          roleId: runtimeRoleId,
        }}
      /> : null}

      {companyAvailable && !showReadinessAbove ? readinessPanel : null}

      {showPaymentOperations ? (
        <section className="mt-(--group-gap) space-y-3" aria-label="Payment operations">
          {accountingActiveTab !== "payment-operations" ? <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm">The original payment operation is retained here until its result is confirmed.</p> : null}
          <PaymentOperationsPanel
            organizationId={organizationId}
            companyId={operatingCompanyId}
            defaultCurrencyId={defaultCurrencyId}
            currencyOptions={currencySelectOptions}
            journalOptions={journalFieldOptionsForModularForm}
            glAccountOptions={glAccountFieldOptions}
            partnerOptions={partnerSelectOptions}
            moveLines={accountMoveLines}
            moves={allMoves}
            glAccounts={accounts}
            lookupDataReady={allMovesRead.state.status === "ready" && accountsRead.state.status === "ready" && accountMoveLinesRead.state.status === "ready"}
            onRecoveryLockChange={setPaymentOperationsLocked}
            scopeAvailable={companyAvailable}
          />
        </section>
      ) : null}


      <AccountingModals
        organizationId={organizationId}
        orgId={orgId}
        operatingCompanyId={operatingCompanyId}
        runtimeRoleId={runtimeRoleId}
        router={router}
        explainError={explainError}
        checkPermission={checkPermission}
        historyGuard={historyGuard}
        runMutation={runMutation}
        quickActionConfig={quickActionConfig}
        renderAccountingAuthoringPreview={renderAccountingAuthoringPreview}
        data={data}
        mutations={mutations}
        options={options}
        formConfigs={formConfigs}
        recordSheets={recordSheets}
        actions={actions}
        csvImport={csvImport}
        ui={ui}
      />

      <AccountingRowEditModals
        confirmDialog={confirmDialog}
        renderAccountingAuthoringPreview={renderAccountingAuthoringPreview}
        mutations={mutations}
        formConfigs={formConfigs}
        reconEditForms={reconEditForms}
        actions={actions}
        ui={ui}
      />

      <BankStatementDetailDialog
        companyAvailable={companyAvailable}
        currentUserId={currentUser?.id}
        checkPermission={checkPermission}
        confirmDialog={confirmDialog}
        runMutation={runMutation}
        data={data}
        mutations={mutations}
        reconEditForms={reconEditForms}
        bankRecon={bankRecon}
        ui={ui}
      />
      {confirmDialogNode}
    </ReconciliationMoveLineProvider>
    </CurrencyFormatProvider>
  )
}
