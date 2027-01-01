"use client"

import { accountAssetState } from "@lumiere/erp-shared/state-registry"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { BillDocumentIntake } from "../bill-document-intake"
import type { AccountMove as LedgerMove } from "@lumiere/ui/lib/accounting-types"
import { CollectionsWorkspace } from "../../../../../packages/ui/src/accounting-components/collections-workspace"
import { useCallback, useMemo } from "react"
import { useRouter } from "next/navigation"
import { useModuleUrlFilters } from "@lumiere/ui/lib/module-url-filters"
import { canUseModuleData, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  CSV_IMPORT_CONTRACTS,
  EntityView,
  ListPivotSwitch,
  useRBAC,
  analyticLinesTableConfig,
  type ModuleConfig,
  InvoiceListView,
  BillsListView,
  ChartOfAccountsView,
  GeneralLedgerView,
  PeriodCloseChecklist,
  EntityRow,
} from "@lumiere/ui"
import { toCreateAccountAccountParams, canEditAccountPeriod } from "@/lib/accounting-create-params"
import { accountingModuleConfig } from "@/lib/module-dashboard-configs"
import { accountMovePivotSetup } from "@lumiere/ui/lib/accounting-pivot-configs"
import { chatterTargetFromRow } from "@/lib/record-chatter"
import { canPresentFiscalYearAction } from "@lumiere/erp-workflows"
import { Button } from "@lumiere/ui/components/button"
import { copyAsRecord, copyAsRecords, HISTORICAL_PAYMENT_REPLAY_CALLABLE } from "./accounting-helpers"
import { AmortizationTabContent, BudgetsTabContent, ConsolidationTabContent, CreditControlTabContent, FixedAssetsTabContent, FxRevaluationTabContent, type AccountingOverviewPanelsBundle } from "./accounting-workspace-tabs"
import type { AccountingActionsBundle } from "./use-accounting-actions"
import type { AccountingCsvImportBundle } from "./use-accounting-csv-import"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingFormConfigsBundle } from "./use-accounting-form-configs"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { AccountingRecordSheetsBundle } from "./use-accounting-record-sheets"
import type { BankReconciliationBundle } from "./use-bank-reconciliation"
import type { FixedAssetsConfigBundle } from "./use-fixed-assets-config"
import type { OperationsEntityConfigsBundle } from "./use-operations-entity-configs"
import type { ReconciliationAndEditFormsBundle } from "./use-reconciliation-and-edit-forms"
import type { TaxAndFiscalConfigsBundle } from "./use-tax-and-fiscal-configs"

export interface UseAccountingModuleConfigParams {
  organizationId: number
  orgId: bigint
  operatingCompanyId: bigint
  currentUserId?: string
  router: ReturnType<typeof useRouter>
  moduleConfigBase: ReturnType<typeof accountingModuleConfig>
  invoiceFilters: ReturnType<typeof useModuleUrlFilters>
  clearInvoiceFilter: (key: string) => void
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  askAboutMove: (move: LedgerMove) => void
  setAccountingActiveTab: (tab: string) => void
  runMutation: (op: () => Promise<unknown>) => Promise<boolean>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  formConfigs: AccountingFormConfigsBundle
  reconEditForms: ReconciliationAndEditFormsBundle
  recordSheets: AccountingRecordSheetsBundle
  taxAndFiscal: TaxAndFiscalConfigsBundle
  bankRecon: BankReconciliationBundle
  fixedAssetsConfig: FixedAssetsConfigBundle
  opsConfigs: OperationsEntityConfigsBundle
  actions: AccountingActionsBundle
  csvImport: AccountingCsvImportBundle
  overview: AccountingOverviewPanelsBundle
  ui: AccountingDialogState
}

export function useAccountingModuleConfig({
  organizationId,
  orgId,
  operatingCompanyId,
  currentUserId,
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
}: UseAccountingModuleConfigParams) {
  const { t } = useTranslation()
  const currentUser = currentUserId != null ? { id: currentUserId } : undefined
  const {
    accounts, allMoves, allMovesRead, movesLoading,
    accountMoveLines, accountMoveLinesRead, taxes, budgets,
    analytic, analyticLines, analyticDistribution,
    bankStatements, bankStatementsRead, bankStatementsLoading,
    bankStatementLines, bankStatementLinesRead, reconciliationWidgets,
    fixedAssets, accountPayments, paymentsLoading, paymentTerms,
    companies, currenciesRead, intercompanyRules, intercompanyTransactions,
    journals, accountTypes, fiscalYearsRaw, fiscalYearsRawRead,
    accountPeriodsQuery, accountPeriodsRaw, accountPeriodsRawRead,
    financialReportsRaw, financialReportsRead, statementItems,
  } = data
  const {
    createAccount, postMove, cancelMove, computeInvoiceTotals,
    refreshTaxDeadlineStatuses, scheduleTaxDeadlineUpdates,
    closeAccountPeriod, invoiceToPayment,
  } = mutations
  const {
    fiscalYearsDisplay, accountPeriodsDisplay, paymentTermLinesDisplay,
    invoiceCurrencyOptions, partnerLabelMap, accountLabelMap, analyticAccountLabelMap,
    openInvoiceCreate, openBillCreate, openAccountingMoveImport, openAccountingMoveLineImport,
    openOutstandingDocumentImport, openHistoricalDocumentPaymentReplayImport,
  } = options
  const {
    accountPeriodCreateFormConfig, journalEntryFormConfig, accountPaymentFormConfig,
    openBillPayment, paymentTermLineFormConfig, accountJournalCreateFormConfig,
    addMoveLineFormConfig, newAnalyticAccountFormConfig, intercompanyRuleCreateFormConfig,
    analyticLineFormConfig, analyticDistFormConfig,
  } = formConfigs
  const { reconciliationWidgetCreateFormConfig } = reconEditForms
  const {
    ledgerSkus, ledgerDocumentReadAllowed, renderMoveSources, renderLineSources,
    paymentRecordSheet, accountMoveRecordSheet,
  } = recordSheets
  const {
    fiscalYearsEntityConfig, accountPeriodsEntityConfig,
    taxDeadlineRows, taxDeadlineRecordSheet, taxDeadlinesEntityConfig,
    taxGroupRows, taxGroupsEntityConfig, taxJurisdictionRows, taxJurisdictionsEntityConfig,
    taxScheduleRows, taxSchedulesEntityConfig,
    editTaxAction, toggleAccountDeprecated, editAccount,
  } = taxAndFiscal
  const { bankStatementsActionsConfig, bankStatementRecordSheetWithEdit } = bankRecon
  const {
    accountPaymentsEntityConfig, paymentTermsEntityConfig, paymentTermLinesEntityConfig,
    accountJournalsEntityConfig, accountMoveLinesEntityConfig,
    intercompanyRulesEntityConfig, intercompanyTransactionsEntityConfig,
  } = opsConfigs
  const {
    postDraft, handleInvoiceDownloadPdf, handleInvoiceSendEmail,
    invoices, overdueQueue, draftBillQueue, moveListState,
    invoiceListState, invoiceListRows, billListRows,
  } = actions
  const { canImportCsv, addCsvToolbar } = csvImport
  const { financeChartSections, accountantOverview, chartStructurePanel } = overview
  const {
    setQuickActionForm, setInvoiceSheetRecord, setCsvKind,
    setGlDrilldownAccount, setBankLineMatchFocus, setBankStatementDetail,
    setIntercompanyTxCreateModel, setIntercompanyTxCreateOpen,
    setChatterTarget, setAnalyticAccountEdit, setAnalyticLineEdit, setAnalyticDistEdit,
    setReconciliationWidgetEdit, setFiscalYearEdit, setAccountPeriodEdit,
    setPaymentTermLineEdit, setJournalEdit, setIntercompanyRuleEdit, setMoveLineEdit,
  } = ui

  // ── Config: inject rich custom content for invoices/bills/accounts/ledger ───
  const authoringCompanyLabel = companies.find((company) => company.id === operatingCompanyId)?.name
    ?? t("accounting.authoring.companyId", { defaultValue: "Company {{id}}", id: String(operatingCompanyId) })

  const config = useMemo(
    () => {
      // Omit `tabs` from spread so static analysis (and runtime) only see the mapped tabs below.
      const { tabs: _ignoreBaseTabs, ...moduleWithoutTabs } = moduleConfigBase
      return {
        ...moduleWithoutTabs,
        tabs: (() => {
          const mapped = moduleConfigBase.tabs.map((tab) => {
            if (tab.id === "dashboard") {
              return {
                ...tab,
                sections: [
                  createPageContentSection({
                    id: "accounting-overview",
                    title: t("accounting.insights.title"),
                    hideTitle: true,
                    content: accountantOverview,
                  }),
                  ...financeChartSections,
                ],
              }
            }
            if (tab.id === "analytic-lines") {
              return {
                ...tab,
                createForm: analyticLineFormConfig,
                entityConfig: analyticLinesTableConfig(t, { accountLabelMap: analyticAccountLabelMap }),
              }
            }
            if (tab.id === "analytic") {
              return { ...tab, createForm: newAnalyticAccountFormConfig }
            }
            if (tab.id === "analytic-distribution") {
              return { ...tab, createForm: analyticDistFormConfig }
            }
            if (tab.id === "invoices") {
              const { createForm: _cf, createAction: _ca, createLabel: _cl, ...tabRest } = tab
              return {
                ...tabRest,
                type: "custom" as const,
                customContent: (
                  <div className="space-y-8">
                  <ListPivotSwitch
                    key={overdueQueue ? "overdue" : "all"}
                    storageId={`accounting-invoices-list:${organizationId}:${operatingCompanyId}:${currentUser?.id ?? "session"}${overdueQueue ? ":overdue" : ""}`}
                    t={t}
                    rows={copyAsRecords(overdueQueue && invoiceListState.status !== "ready" ? [] : invoiceListRows)}
                    {...accountMovePivotSetup(t)}
                  >
                  <InvoiceListView
                    invoices={invoiceListRows}
                    worklistScope={{ organizationId, companyId: operatingCompanyId, userId: currentUser?.id }}
                    preferenceContext={overdueQueue ? "overdue" : undefined}
                    sourceState={invoiceListState}
                    currencyOptions={invoiceCurrencyOptions}
                    initialFilters={invoiceFilters}
                    onInitialFilterClear={clearInvoiceFilter}
                    onSelectInvoice={(invoice) => setInvoiceSheetRecord(copyAsRecord(invoice))}
                    onCreateInvoice={openInvoiceCreate}
                    onSendInvoice={(inv) => void handleInvoiceSendEmail(inv)}
                    onDownloadPdf={(inv) => void handleInvoiceDownloadPdf(inv)}
                    onRecalculateTotals={(inv) =>
                      void runMutation(() => computeInvoiceTotals.mutateAsync(inv.id as string | number | bigint))
                    }
                  />
                  </ListPivotSwitch>
                  {!overdueQueue && <CollectionsWorkspace
                    invoices={invoices}
                    scope={{ organizationId, companyId: operatingCompanyId }}
                    dataState={mergeModuleStates([allMovesRead.state, currenciesRead.state])}
                    currencyOptions={invoiceCurrencyOptions}
                    canReview={checkPermission("account_move", "read").allowed && checkPermission("mail_template", "read").allowed
                      && checkPermission("mail_template", "write").allowed && checkPermission("mail_message", "read").allowed}
                    onReviewReminder={(invoice) => router.push(`/accounting/invoices/${invoice.id}?reminder=1`)}
                  />}
                  </div>
                ),
              }
            }
            if (tab.id === "bills") {
              const { createForm: _cf, createAction: _ca, createLabel: _cl, ...tabRest } = tab
              return {
                ...tabRest,
                type: "custom" as const,
                customContent: (
                  <ListPivotSwitch
                    key={draftBillQueue ? "draft" : "all"}
                    storageId={`accounting-bills-list:${organizationId}:${operatingCompanyId}:${currentUser?.id ?? "session"}${draftBillQueue ? ":draft" : ""}`}
                    t={t}
                    rows={copyAsRecords(draftBillQueue && moveListState.status !== "ready" ? [] : billListRows)}
                    {...accountMovePivotSetup(t)}
                  >
                  <BillsListView
                    bills={billListRows}
                    preferenceContext={draftBillQueue ? "draft" : undefined}
                    intake={{ lines: accountMoveLines, sourceState: mergeModuleStates([allMovesRead.state, accountMoveLinesRead.state]),
                      renderDocuments: (bill) => <BillDocumentIntake organizationId={orgId} companyId={operatingCompanyId} billId={bill.id} partnerId={bill.partnerId} /> }}
                    worklistScope={{ organizationId, companyId: operatingCompanyId, userId: currentUser?.id }}
                    sourceState={moveListState}
                    currencyOptions={invoiceCurrencyOptions}
                    initialFilters={invoiceFilters}
                    onInitialFilterClear={clearInvoiceFilter}
                    onCreateBill={openBillCreate}
                    onSelectBill={(bill) => setInvoiceSheetRecord(copyAsRecord(bill))}
                    onPayBill={openBillPayment}
                    onDownloadBill={(bill) => void handleInvoiceDownloadPdf(bill)}
                    onRecalculateTotals={(bill) =>
                      void runMutation(() => computeInvoiceTotals.mutateAsync(bill.id as string | number | bigint))
                    }
                  />
                  </ListPivotSwitch>
                ),
              }
            }
            if (tab.id === "accounts") {
              const { createForm: _cf, createAction: _ca, createLabel: _cl, ...tabRest } = tab
              return {
                ...tabRest,
                type: "custom" as const,
                customContent: (
                  <ChartOfAccountsView
                    accounts={invoiceFilters.id ? accounts.filter((account) => String(account.id) === invoiceFilters.id) : accounts}
                    accountMoveLines={
                      canUseModuleData(accountMoveLinesRead.state)
                        ? copyAsRecords(
                            accountMoveLines.filter(
                              (line) => String(line.companyId ?? "") === String(operatingCompanyId),
                            ),
                          )
                        : undefined
                    }
                    chartStructureContent={chartStructurePanel}
                    onImportAccountsCsv={canImportCsv("account") ? () => setCsvKind("account") : undefined}
                    onAccountClick={(account) => setGlDrilldownAccount(account)}
                    onToggleDeprecated={
                      checkPermission("account_account", "write").allowed ? toggleAccountDeprecated : undefined
                    }
                    onEdit={checkPermission("account_account", "write").allowed ? editAccount : undefined}
                    onCreate={accountTypes.length > 0 && checkPermission("account_account", "create").allowed ? async (data) => {
                      const p = toCreateAccountAccountParams(data as EntityRow, {
                        companyId: operatingCompanyId,
                        accountTypes,
                      })
                      if (!p) throw new Error("Account type configuration is unavailable")
                      await createAccount.mutateAsync(p)
                    } : undefined}
                  />
                ),
              }
            }
            if (tab.id === "journal-entries") {
              const { createForm: _cf, createAction: _ca, createLabel: _cl, ...tabRest } = tab
              return {
                ...tabRest,
                recordSheet: accountMoveRecordSheet,
                type: "custom" as const,
                customContent: (
                  <GeneralLedgerView
                    key={`${organizationId}:${operatingCompanyId}`}
                    moves={allMoves}
                    accountLabels={accountLabelMap}
                    partnerLabels={partnerLabelMap}
                    productSkus={ledgerSkus}
                    renderMoveSources={ledgerDocumentReadAllowed ? renderMoveSources : undefined}
                    renderLineSources={ledgerDocumentReadAllowed ? renderLineSources : undefined}
                    moveLines={canUseModuleData(accountMoveLinesRead.state) ? accountMoveLines : undefined}
                    onImportMovesCsv={canImportCsv("accountMove") ? openAccountingMoveImport : undefined}
                    onImportOutstandingDocumentsCsv={
                      canImportCsv("accountMove") && canImportCsv("accountMoveLine")
                        ? openOutstandingDocumentImport
                        : undefined
                    }
                    onImportHistoricalDocumentsForPaymentReplayCsv={
                      HISTORICAL_PAYMENT_REPLAY_CALLABLE &&
                      canImportCsv("accountMove") &&
                      canImportCsv("accountMoveLine") &&
                      checkPermission("account_move", "write").allowed &&
                      checkPermission("payment_transaction", "read").allowed &&
                      checkPermission("payment_reconciliation", "create").allowed
                        ? openHistoricalDocumentPaymentReplayImport
                        : undefined
                    }
                    onImportMoveLinesCsv={canImportCsv("accountMoveLine") ? openAccountingMoveLineImport : undefined}
                    onAskAboutMove={allMovesRead.state.status === "ready" ? askAboutMove : undefined}
                    onCreate={checkPermission("account_move", "create").allowed
                      ? () => setQuickActionForm({ form: journalEntryFormConfig, action: "createMove" })
                      : undefined}
                    onPostMove={checkPermission("account_move", "write").allowed ? postDraft : undefined}
                    onCancelMove={checkPermission("account_move", "write").allowed ? async (move) => {
                      const label = t("accounting.journalEntries.cancelEntryAction", { defaultValue: "Cancel entry" })
                      const confirmed = await confirmDialog({
                        title: label,
                        description: t("accounting.journalEntries.cancelEntryConfirm", { defaultValue: "Cancel this journal entry?" }),
                        confirmLabel: label,
                        cancelLabel: t("common.back"),
                      })
                      if (confirmed) await runMutation(() => cancelMove.mutateAsync(move.id))
                    } : undefined}
                    onComputeInvoiceTotals={checkPermission("account_move", "write").allowed
                      ? (move) => void runMutation(() => computeInvoiceTotals.mutateAsync(move.id))
                      : undefined}
                    postMovePending={postMove.isPending || invoiceToPayment.isPending}
                    cancelMovePending={cancelMove.isPending}
                    computeInvoiceTotalsPending={computeInvoiceTotals.isPending}
                  />
                ),
              }
            }
            if (tab.id === "budgets") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <BudgetsTabContent operatingCompanyId={operatingCompanyId} data={data} mutations={mutations} options={options} csvImport={csvImport} ui={ui} />
                ),
              }
            }
            if (tab.id === "taxes" && tab.entityConfig) {
              return {
                ...tab,
                entityConfig: addCsvToolbar(tab.entityConfig, [
                  {
                    id: "csv-tax",
                    label: t("accounting.csvImport.toolbarTaxRates"),
                    permission: { resource: CSV_IMPORT_CONTRACTS.taxRate.resource, action: "create" },
                    onClick: () => setCsvKind("tax"),
                  },
                  {
                    id: "tax-refresh-deadline-statuses",
                    label: t("accounting.taxes.refreshDeadlineStatuses"),
                    onClick: () => refreshTaxDeadlineStatuses.mutateAsync(),
                  },
                  {
                    id: "tax-schedule-deadline-updates",
                    label: t("accounting.taxes.scheduleDeadlineUpdates"),
                    onClick: () => scheduleTaxDeadlineUpdates.mutateAsync(),
                  },
                  editTaxAction,
                ]),
              }
            }
            if (tab.id === "analytic" && tab.entityConfig) {
              return {
                ...tab,
                entityConfig: addCsvToolbar(tab.entityConfig, [
                  {
                    id: "csv-analytic",
                    label: t("accounting.csvImport.toolbarAnalytic"),
                    permission: { resource: CSV_IMPORT_CONTRACTS.analyticAccount.resource, action: "create" },
                    onClick: () => setCsvKind("analytic"),
                  },
                ]),
              }
            }
            if (tab.id === "fiscal-years") {
              return { ...tab, entityConfig: fiscalYearsEntityConfig }
            }
            if (tab.id === "account-periods") {
              return {
                ...tab,
                entityConfig: accountPeriodsEntityConfig,
                createForm: accountPeriodCreateFormConfig,
              }
            }
            if (tab.id === "fixed-assets") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <FixedAssetsTabContent operatingCompanyId={operatingCompanyId} checkPermission={checkPermission} data={data} mutations={mutations} options={options} formConfigs={formConfigs} fixedAssetsConfig={fixedAssetsConfig} ui={ui} />
                ),
              }
            }
            if (tab.id === "payments") {
              return {
                ...tab,
                createForm: accountPaymentFormConfig,
                entityConfig: accountPaymentsEntityConfig,
                recordSheet: paymentRecordSheet,
              }
            }
            if (tab.id === "payment-operations") {
              return {
                ...tab,
                // The controller lives below ModuleView so tab changes cannot unmount
                // an in-flight or uncertain payment allocation.
                customContent: null,
              }
            }
            if (tab.id === "payment-terms") {
              return { ...tab, entityConfig: paymentTermsEntityConfig }
            }
            if (tab.id === "payment-term-lines") {
              return {
                ...tab,
                createForm: paymentTermLineFormConfig,
                entityConfig: paymentTermLinesEntityConfig,
              }
            }
            if (tab.id === "intercompany-rules") {
              return {
                ...tab,
                entityConfig: intercompanyRulesEntityConfig,
                createForm: intercompanyRuleCreateFormConfig,
                createLabel: t("accounting.forms.newIntercompanyRule.title"),
                createAction: "createIntercompanyRule",
              }
            }
            if (tab.id === "intercompany-transactions") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <div className="space-y-3">
                    <div className="flex justify-end">
                      <Button
                        size="lg"
                        onClick={() => {
                          setIntercompanyTxCreateModel("account.move")
                          setIntercompanyTxCreateOpen(true)
                        }}
                      >
                        {t("accounting.forms.newIntercompanyTransaction.title")}
                      </Button>
                    </div>
                    <EntityView
                      config={intercompanyTransactionsEntityConfig}
                      data={intercompanyTransactions}
                    />
                  </div>
                ),
              }
            }
            if (tab.id === "tax-schedules") {
              return { ...tab, entityConfig: taxSchedulesEntityConfig }
            }
            if (tab.id === "tax-jurisdictions") {
              return { ...tab, entityConfig: taxJurisdictionsEntityConfig }
            }
            if (tab.id === "tax-groups") {
              return { ...tab, entityConfig: taxGroupsEntityConfig }
            }
            if (tab.id === "tax-deadlines") {
              return {
                ...tab,
                entityConfig: taxDeadlinesEntityConfig,
                recordSheet: taxDeadlineRecordSheet,
              }
            }
            if (tab.id === "bank-statements") {
              return {
                ...tab,
                entityConfig: bankStatementsActionsConfig,
                recordSheet: bankStatementRecordSheetWithEdit,
              }
            }
            if (tab.id === "reconciliation-widgets") {
              return {
                ...tab,
                createForm: reconciliationWidgetCreateFormConfig,
              }
            }
            if (tab.id === "fx-revaluation") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <FxRevaluationTabContent data={data} mutations={mutations} options={options} />
                ),
              }
            }
            if (tab.id === "credit-control") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <CreditControlTabContent data={data} mutations={mutations} options={options} />
                ),
              }
            }
            if (tab.id === "amortization") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <AmortizationTabContent data={data} mutations={mutations} options={options} />
                ),
              }
            }
            if (tab.id === "consolidation") {
              return {
                ...tab,
                type: "custom" as const,
                customContent: (
                  <ConsolidationTabContent orgId={orgId} operatingCompanyId={operatingCompanyId} data={data} mutations={mutations} options={options} />
                ),
              }
            }
            return tab
          }).concat([
            {
              id: "account-journals",
              label: t("accounting.tabs.journals"),
              type: "entity" as const,
              entityConfig: accountJournalsEntityConfig,
              createForm: accountJournalCreateFormConfig,
              createLabel: t("accounting.actions.newJournal"),
              createAction: "createAccountJournal",
            },
            {
              id: "move-lines",
              label: t("accounting.tabs.moveLines"),
              type: "entity" as const,
              entityConfig: accountMoveLinesEntityConfig,
              createForm: addMoveLineFormConfig,
              createLabel: t("accounting.actions.addMoveLine"),
              createAction: "addAccountMoveLine",
            },
          ])
          const periodCloseTab = {
            id: "period-close",
            label: t("accounting.periodClose.tab"),
            type: "custom" as const,
            customContent: (
              <PeriodCloseChecklist
                organizationId={orgId}
                companyId={operatingCompanyId}
                fiscalYears={fiscalYearsRaw as EntityRow[]}
                accountPeriods={accountPeriodsRaw as EntityRow[]}
                moves={allMoves as EntityRow[]}
                bankStatements={bankStatements as EntityRow[]}
                bankStatementLines={bankStatementLines as EntityRow[]}
                financialReports={financialReportsRaw as EntityRow[]}
                sourceStates={{ fiscalYears: fiscalYearsRawRead.state, accountPeriods: accountPeriodsRawRead.state,
                  moves: allMovesRead.state, bankStatements: bankStatementsRead.state,
                  bankStatementLines: bankStatementLinesRead.state, financialReports: financialReportsRead.state }}
                onNavigateToTab={setAccountingActiveTab}
                companyLabel={authoringCompanyLabel}
                dataState={mergeModuleStates([fiscalYearsRawRead.state, accountPeriodsRawRead.state, allMovesRead.state, bankStatementsRead.state, bankStatementLinesRead.state, financialReportsRead.state])}
                onClosePeriod={checkPermission("account_period", "write").allowed ? async (periodId) => {
                  await closeAccountPeriod.mutateAsync(periodId)
                  const result = await accountPeriodsQuery.refetch()
                  if (result.isError) throw result.error
                } : undefined}
                closePending={closeAccountPeriod.isPending}
                onInspectBankLine={(statementId, lineId) => {
                  const statements = bankStatements.filter((statement) => String(statement.id) === statementId && String(statement.companyId) === String(operatingCompanyId))
                  const lines = bankStatementLines.filter((line) => String(line.id) === lineId && String(line.statementId) === statementId)
                  if (statements.length !== 1 || lines.length !== 1) return
                  setBankLineMatchFocus(lines[0]!)
                  setBankStatementDetail(statements[0]!)
                }}
              />
            ),
          }
          const dashIdx = mapped.findIndex((row) => row.id === "dashboard")
          if (dashIdx < 0) return [...mapped, periodCloseTab]
          return [
            ...mapped.slice(0, dashIdx + 1),
            periodCloseTab,
            ...mapped.slice(dashIdx + 1),
          ]
        })(),
      } as ModuleConfig
    },

    [
      organizationId, orgId, operatingCompanyId, currentUserId, router,
      moduleConfigBase, invoiceFilters, clearInvoiceFilter, checkPermission,
      confirmDialog, askAboutMove, setAccountingActiveTab, runMutation,
      data, mutations, options, formConfigs, reconEditForms, recordSheets, taxAndFiscal,
      bankRecon, fixedAssetsConfig, opsConfigs, actions, csvImport, overview, ui, t,
    ],
  )

  // Entity tab data (taxes, budgets, analytic, etc. — non-rich tabs)
  const tabData = useMemo(
    () => ({
      taxes,
      budgets,
      analytic,
      "analytic-lines": analyticLines,
      "analytic-distribution": analyticDistribution,
      "reconciliation-widgets": reconciliationWidgets,
      "fixed-assets": fixedAssets.map((asset) => ({ ...asset, state: accountAssetState.id(asset.state) })),
      "fiscal-years": fiscalYearsDisplay,
      "account-periods": accountPeriodsDisplay,
      "intercompany-rules": intercompanyRules,
      "intercompany-transactions": intercompanyTransactions,
      payments: accountPayments,
      "bank-statements": bankStatements,
      "tax-deadlines": taxDeadlineRows,
      "tax-groups": taxGroupRows,
      "tax-jurisdictions": taxJurisdictionRows,
      "tax-schedules": taxScheduleRows,
      "payment-terms": paymentTerms,
      "payment-term-lines": paymentTermLinesDisplay,
      "account-journals": journals,
      "move-lines": statementItems.rows,
    }),
    [
      taxes,
      budgets,
      analytic,
      analyticLines,
      analyticDistribution,
      reconciliationWidgets,
      fixedAssets,
      accountPayments,
      bankStatements,
      taxDeadlineRows,
      taxGroupRows,
      taxJurisdictionRows,
      taxScheduleRows,
      paymentTerms,
      paymentTermLinesDisplay,
      journals,
      accountMoveLines,
      statementItems.rows,
      fiscalYearsDisplay,
      accountPeriodsDisplay,
      intercompanyRules,
      intercompanyTransactions,
    ],
  )

  const handleEntityRowClick = useCallback((tabId: string, row: EntityRow) => {
    const target = chatterTargetFromRow("accounting", tabId, row)
    if (target) {
      setChatterTarget(target)
      return
    }
    if (tabId === "analytic") setAnalyticAccountEdit(row)
    else if (tabId === "analytic-lines") setAnalyticLineEdit(row)
    else if (tabId === "analytic-distribution") setAnalyticDistEdit(row)
    else if (tabId === "reconciliation-widgets") setReconciliationWidgetEdit(row)
    else if (tabId === "fiscal-years") {
      if (canPresentFiscalYearAction(row, "edit")) setFiscalYearEdit(row)
    } else if (tabId === "account-periods") {
      if (canEditAccountPeriod(row)) setAccountPeriodEdit(row)
    } else if (tabId === "payment-term-lines") {
      setPaymentTermLineEdit(row)
    } else if (tabId === "account-journals") {
      setJournalEdit(row)
    } else if (tabId === "intercompany-rules") {
      setIntercompanyRuleEdit(row)
    } else if (tabId === "move-lines") {
      setMoveLineEdit(row)
    }
  }, [])

  const dataLoading = useMemo(
    () => ({
      payments: paymentsLoading,
      "bank-statements": bankStatementsLoading,
      "journal-entries": movesLoading,
    }),
    [paymentsLoading, bankStatementsLoading, movesLoading],
  )


  return {
    authoringCompanyLabel,
    config,
    data: tabData,
    dataLoading,
    handleEntityRowClick,
  }
}
