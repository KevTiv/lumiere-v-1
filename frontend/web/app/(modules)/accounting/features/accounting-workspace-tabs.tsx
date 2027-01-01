"use client"

import {
  useCurrencyFormat,
  EntityView,
  useRBAC,
  ChartStructureWorkspace,
  BudgetsWorkspace,
  ConsolidationWorkspace,
  FxRevaluationPanel,
  PartnerCreditControlPanel,
  AmortizationPanel,
} from "@lumiere/ui"
import { AssetDepreciationSchedule } from "@lumiere/ui/accounting-components/asset-depreciation-schedule"
import { mapDashboardWidgets } from "@lumiere/ui/lib/dashboard-sections"
import {
  collectionRate,
  singleCurrencyId,
  revenueVsExpensesByMonth,
  topCustomers,
  weeklyCashMovements,
} from "../accounting-dashboard-charts"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { formatChartValue, type ChartValueFormat } from "@lumiere/ui/lib/chart-format"
import { AccountantOverview } from "../accountant-overview"
import { emptyOverviewSources } from "../accountant-overview-model"
import { PostedActivityInsights } from "../../../../components/posted-activity-insights"
import { ShopRecordsInsights } from "../../../../components/shop-records-insights"
import { DashboardWidgetRenderer } from "@lumiere/ui/pages/dashboard-widget-renderer"
import { useMemo } from "react"
import { previousHistoryPeriod, resolveHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { useHistoryPeriod } from "@/lib/use-history-period"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import {
  toCreateCrossoveredBudgetLineParams,
  toCreateCrossoveredBudgetParams,
  toCreateAccountAccountTypeParams,
  toUpdateAccountAccountTypeParams,
  toCreateAccountGroupParams,
  toUpdateAccountGroupParams,
  toCreateBudgetPostParams,
  toUpdateBudgetPostParams,
  toCreateCurrencyRateParamsFromForm,
  toRunFxRevaluationParamsFromForm,
  toRunFxRevaluationBatchParamsFromForm,
  toPostRealizedFxParamsFromForm,
  toUpsertPartnerCreditControlParamsFromForm,
  toCreateBadDebtWriteOffParamsFromForm,
  toCreateAmortizationScheduleParamsFromForm,
} from "@/lib/accounting-create-params"
import { stdbParamsToJson } from "@/lib/stdb-params-json"
import { accountingModuleConfig } from "@/lib/module-dashboard-configs"
import { toast } from "sonner"
import { ConsolidationCompanyRatesSection } from "../read-sections"
import { Button } from "@lumiere/ui/components/button"
import { ImportMenu } from "@lumiere/ui/components/import-menu"
import { toUpdateBudgetLineParams, toUpdateBudgetParams } from "./accounting-helpers"
import type { AccountingActionsBundle } from "./use-accounting-actions"
import type { AccountingCsvImportBundle } from "./use-accounting-csv-import"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingFormConfigsBundle } from "./use-accounting-form-configs"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { FixedAssetsConfigBundle } from "./use-fixed-assets-config"

export interface UseAccountingOverviewPanelsParams {
  organizationId: number
  operatingCompanyId: bigint
  moduleConfigBase: ReturnType<typeof accountingModuleConfig>
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  setAccountingActiveTab: (tab: string) => void
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  formConfigs: AccountingFormConfigsBundle
  actions: AccountingActionsBundle
  ui: AccountingDialogState
}

export function useAccountingOverviewPanels({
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
}: UseAccountingOverviewPanelsParams) {
  const {
    organization,
    accountsRead, allMovesRead, accountMoveLinesRead, budgetsRead,
    taxDeadlinesRead, bankStatementsRead, bankStatementLinesRead,
    accountPayments, accountPaymentsRead, paymentTransactionsRead, paymentReversalsRead,
    companies, companiesRead, currencies, currenciesRead, saleOrdersRead, journalsRead,
    accountTypes, accountGroups, accountPeriodsRawRead,
  } = data
  const {
    createAccountType, updateAccountType, createAccountGroup, updateAccountGroup,
  } = mutations
  const {
    companyLabelMap, partnerLabelMap, openInvoiceCreate, openBillCreate,
  } = options
  const { journalEntryFormConfig } = formConfigs
  const { invoices, bills, manualInvoiceReadState } = actions
  const { setQuickActionForm, setBankStatementDetail, setBankLineMatchFocus } = ui

  const { locale } = useCurrencyFormat()
  const [historyPeriod] = useHistoryPeriod()
  const organizationTimeZone =
    typeof organization?.timezone === "string" && organization.timezone.trim()
      ? organization.timezone
      : undefined
  const safeTimeZone = useMemo(() => {
    if (!organizationTimeZone) return "UTC"
    try {
      new Intl.DateTimeFormat("en", { timeZone: organizationTimeZone })
      return organizationTimeZone
    } catch {
      return "UTC"
    }
  }, [organizationTimeZone])
  const financeChartSections = useMemo(() => {
    const now = new Date()
    const currentBounds = resolveHistoryPeriod(historyPeriod, { now, timeZone: safeTimeZone })
    const previousBounds = previousHistoryPeriod(currentBounds, safeTimeZone)
    const currentRange = {
      startMs: currentBounds.startMs ?? -Infinity,
      endMs: currentBounds.endMs != null ? currentBounds.endMs - 1 : now.getTime(),
    }
    const previousRange =
      previousBounds != null && previousBounds.startMs != null && previousBounds.endMs != null
        ? { startMs: previousBounds.startMs, endMs: previousBounds.endMs - 1 }
        : { startMs: Infinity, endMs: -Infinity }
    const chartInvoices = invoices.filter((move) => move.companyId === operatingCompanyId)
    const chartBills = bills.filter((move) => move.companyId === operatingCompanyId)
    const chartPayments = accountPayments.filter((payment) => payment.companyId === operatingCompanyId)
    const currencyId = singleCurrencyId([...chartInvoices, ...chartBills, ...chartPayments], companies.find(company => company.id === operatingCompanyId)?.currencyId)
    const currencyCode = currencyId ? currencyCodeMap(currencies).get(currencyId) : undefined
    const money: ChartValueFormat = currencyCode ? { kind: "currency", currency: currencyCode } : { kind: "number" }
    const sourceState = mergeModuleStates([allMovesRead.state, accountPaymentsRead.state, currenciesRead.state])
    const ids = ["acc-revenue-expenses", "acc-collection-rate", "acc-top-customers", "acc-cash-movements"]
    return mapDashboardWidgets(moduleConfigBase, (w) => {
      if (!ids.includes(w.id)) return w
      if (sourceState.status !== "ready" || !currencyCode) return { ...w, type: "diagnostic", data: { code: "missing-measure", message: sourceState.status !== "ready" ? "Financial source data is not ready. Refresh this overview before interpreting totals." : "This aggregate requires one known currency. Mixed currencies need verified conversion." } }
      if (w.type === "combo-chart" && w.id === "acc-revenue-expenses") return { ...w, data: { ...w.data, values: revenueVsExpensesByMonth(chartInvoices, chartBills, now, 6, locale), valueFormat: money } }
      if (w.type === "radial-gauge" && w.id === "acc-collection-rate") {
        const rate = collectionRate(chartInvoices, currentRange)
        return { ...w, data: { ...w.data, value: rate.collected, max: rate.invoiced, stats: [{ label: "Invoiced", value: formatChartValue(rate.invoiced, money) }, { label: "Collected", value: formatChartValue(rate.collected, money) }, { label: "Outstanding", value: formatChartValue(rate.outstanding, money) }] } }
      }
      if (w.type === "ranked-bars" && w.id === "acc-top-customers") return { ...w, data: { ...w.data, items: topCustomers(chartInvoices, partnerLabelMap, currentRange, previousRange), valueFormat: money } }
      if (w.type === "step-chart" && w.id === "acc-cash-movements") {
        const cash = weeklyCashMovements(chartPayments, now)
        return { ...w, data: { ...w.data, values: cash.values, anomalies: cash.anomalies, valueFormat: money } }
      }
      return w
    }).map((section) => ({ ...section, widgets: section.widgets.filter((widget) => ids.includes(widget.id)) })).filter((section) => section.widgets.length > 0)
  }, [companies, invoices, bills, accountPayments, operatingCompanyId, currencies, allMovesRead.state, accountPaymentsRead.state, currenciesRead.state, moduleConfigBase, partnerLabelMap, locale, historyPeriod, safeTimeZone])
  const overviewData = {
    organizationId,
    timeZone: organizationTimeZone,
    companyId: operatingCompanyId,
    moves: allMovesRead,
    payments: accountPaymentsRead,
    paymentAllocationSources: { moveLines: accountMoveLinesRead, transactions: paymentTransactionsRead, reversals: paymentReversalsRead },
    bankStatements: bankStatementsRead,
    bankLines: bankStatementLinesRead,
    deadlines: taxDeadlinesRead,
    periods: accountPeriodsRawRead,
    currencies: currenciesRead,
    companies: companiesRead,
    budgets: budgetsRead,
  }
  // Without invoices or bills these charts move into the overview's folded panels.
  const foldCharts = emptyOverviewSources(overviewData).documents
  const accountantOverview = (
    <AccountantOverview
      data={overviewData}
      postedActivity={<>
        <PostedActivityInsights organizationId={organizationId} companyId={operatingCompanyId} />
        <ShopRecordsInsights organizationId={organizationId} companyId={operatingCompanyId} />
      </>}
      documentCharts={foldCharts ? financeChartSections.flatMap((section) => section.widgets).map((widget) => (
        <DashboardWidgetRenderer key={widget.id} widget={widget} widthClass="min-w-0" />
      )) : undefined}
      onNavigate={setAccountingActiveTab}
      onCreateInvoice={checkPermission("account_move", "create").allowed && manualInvoiceReadState.status === "ready" ? openInvoiceCreate : undefined}
      onCreateBill={checkPermission("account_move", "create").allowed && manualInvoiceReadState.status === "ready" ? openBillCreate : undefined}
      onCreateJournalEntry={checkPermission("account_move", "create").allowed && mergeModuleStates([
        allMovesRead.state, accountsRead.state, journalsRead.state, saleOrdersRead.state,
      ]).status === "ready" ? () => setQuickActionForm({ form: journalEntryFormConfig, action: "createMove" }) : undefined}
      onOpenBankLine={(line, statement) => {
        setBankStatementDetail({ ...statement })
        setBankLineMatchFocus({ ...line })
      }}
    />
  )

  const chartStructurePanel = useMemo(
    () => (
      <ChartStructureWorkspace
        accountTypes={accountTypes}
        accountGroups={accountGroups}
        onCreateAccountType={async (fd) => {
          const p = toCreateAccountAccountTypeParams(fd, operatingCompanyId)
          if (p.name.trim() && p.type.trim()) {
            await createAccountType.mutateAsync(p)
          }
        }}
        onUpdateAccountType={async (typeId, fd) => {
          await updateAccountType.mutateAsync({
            typeId,
            params: toUpdateAccountAccountTypeParams(
              fd,
              operatingCompanyId,
            ),
          })
        }}
        onCreateAccountGroup={async (fd) => {
          const p = toCreateAccountGroupParams(fd, operatingCompanyId)
          if (p.name.trim()) {
            await createAccountGroup.mutateAsync(p)
          }
        }}
        onUpdateAccountGroup={async (groupId, fd) => {
          await updateAccountGroup.mutateAsync({
            groupId,
            params: toUpdateAccountGroupParams(fd, operatingCompanyId),
          })
        }}
      />
    ),
    [
      accountTypes,
      accountGroups,
      operatingCompanyId,
      createAccountType,
      updateAccountType,
      createAccountGroup,
      updateAccountGroup,
    ],
  )


  return {
    financeChartSections: foldCharts ? [] : financeChartSections,
    accountantOverview,
    chartStructurePanel,
  }
}

export type AccountingOverviewPanelsBundle = ReturnType<typeof useAccountingOverviewPanels>

export function BudgetsTabContent({
  operatingCompanyId,
  data,
  mutations,
  options,
  csvImport,
  ui,
}: {
  operatingCompanyId: bigint
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  csvImport: AccountingCsvImportBundle
  ui: AccountingDialogState
}) {
  const { t } = useTranslation()
  const { budgets, budgetLines, budgetPosts } = data
  const {
    createBudget, updateBudget, createBudgetLine, updateBudgetLine,
    confirmBudget, validateBudget, doneBudget, cancelBudget,
    deleteBudgetLine, updateBudgetLineActuals, createBudgetPost, updateBudgetPost,
  } = mutations
  const { glAccountSelectOptions } = options
  const { canImportCsv } = csvImport
  const { setCsvKind } = ui
  return (
                  <div className="space-y-3">
                    <div className="flex justify-end empty:hidden">
                      <ImportMenu options={[
                        { id: "budgets", label: t("accounting.csvImport.toolbarBudgets"), onSelect: canImportCsv("budget") ? () => setCsvKind("budget") : undefined },
                        { id: "budget-lines", label: t("accounting.csvImport.toolbarBudgetLines"), onSelect: canImportCsv("budgetLine") ? () => setCsvKind("budgetLine") : undefined },
                      ]} />
                    </div>
                    <BudgetsWorkspace
                      budgets={budgets}
                      budgetLines={budgetLines}
                      budgetPosts={budgetPosts}
                      accountOptions={glAccountSelectOptions}
                      onCreateBudget={(params) =>
                        createBudget.mutateAsync(toCreateCrossoveredBudgetParams(params, operatingCompanyId))
                      }
                      onUpdateBudget={(budgetId, params) =>
                        updateBudget.mutateAsync({
                          budgetId,
                          params: toUpdateBudgetParams(params),
                        })
                      }
                      onCreateBudgetLine={(budgetId, params) =>
                        createBudgetLine.mutateAsync({
                          budgetId,
                          params: toCreateCrossoveredBudgetLineParams(params),
                        })
                      }
                      onUpdateBudgetLine={(lineId, params) =>
                        updateBudgetLine.mutateAsync({
                          lineId,
                          params: toUpdateBudgetLineParams(params),
                        })
                      }
                      onConfirmBudget={(budgetId) => confirmBudget.mutateAsync(budgetId)}
                      onValidateBudget={(budgetId) => validateBudget.mutateAsync(budgetId)}
                      onDoneBudget={(budgetId) => doneBudget.mutateAsync(budgetId)}
                      onCancelBudget={(budgetId) => cancelBudget.mutateAsync(budgetId)}
                      onDeleteBudgetLine={(lineId) => deleteBudgetLine.mutateAsync(lineId)}
                      onUpdateLineActuals={(lineId, params) =>
                        updateBudgetLineActuals.mutateAsync({ lineId, params })
                      }
                      onCreateBudgetPost={(params) =>
                        createBudgetPost.mutateAsync(
                          stdbParamsToJson(
                            toCreateBudgetPostParams(params, operatingCompanyId),
                          ),
                        )
                      }
                      onUpdateBudgetPost={(postId, params) =>
                        updateBudgetPost.mutateAsync({
                          postId,
                          params: stdbParamsToJson(
                            toUpdateBudgetPostParams(params, operatingCompanyId),
                          ),
                        })
                      }
                      workflowPending={
                        confirmBudget.isPending ||
                        validateBudget.isPending ||
                        doneBudget.isPending ||
                        cancelBudget.isPending
                      }
                      linePending={
                        createBudgetLine.isPending ||
                        updateBudgetLine.isPending ||
                        deleteBudgetLine.isPending ||
                        updateBudgetLineActuals.isPending
                      }
                      postPending={createBudgetPost.isPending || updateBudgetPost.isPending}
                    />
                  </div>

  )
}

export function FixedAssetsTabContent({
  operatingCompanyId,
  checkPermission,
  data,
  mutations,
  options,
  formConfigs,
  fixedAssetsConfig,
  ui,
}: {
  operatingCompanyId: bigint
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  formConfigs: AccountingFormConfigsBundle
  fixedAssetsConfig: FixedAssetsConfigBundle
  ui: AccountingDialogState
}) {
  const { t } = useTranslation()
  const {
    fixedAssets, fixedAssetsRead, depreciationLines, depreciationLinesRead, depreciationLinesQuery,
  } = data
  const { computeDepreciationBoard } = mutations
  const { currencySelectOptions } = options
  const { depreciationLinesEntityConfig } = formConfigs
  const {
    fixedAssetsEntityConfig, currentSelectedFixedAsset, depreciationLinesForSelectedAsset,
  } = fixedAssetsConfig
  const { setSelectedFixedAsset, setDepreciationLineCreateOpen } = ui
  return (
                  <div className="space-y-4">
                    <EntityView
                      config={fixedAssetsEntityConfig}
                      data={fixedAssets}
                      onRowClick={(row) => setSelectedFixedAsset(row)}
                    />
                    {currentSelectedFixedAsset ? (
                      <div className="flex flex-col gap-4">
                        <AssetDepreciationSchedule
                          key={String(currentSelectedFixedAsset.id)}
                          asset={currentSelectedFixedAsset}
                          lines={depreciationLines}
                          companyId={operatingCompanyId}
                          dataState={mergeModuleStates([fixedAssetsRead.state, depreciationLinesRead.state])}
                          currencyLabel={currencySelectOptions.find((option) => option.value === String(currentSelectedFixedAsset.currencyId))?.label}
                          onGenerate={checkPermission("account_asset", "write").allowed ? async () => { await computeDepreciationBoard.mutateAsync(BigInt(String(currentSelectedFixedAsset.id))) } : undefined}
                          generationPending={computeDepreciationBoard.isPending}
                          onRefresh={async () => { const result = await depreciationLinesQuery.refetch(); if (result.isError) throw result.error }}
                        />
                      <div className="rounded-(--panel-radius) border p-(--panel-padding) space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm text-muted-foreground">
                            {t("accounting.entities.depreciationSchedule.title")}
                            {" — "}
                            <span className="font-medium text-foreground">
                              {String(currentSelectedFixedAsset.name ?? currentSelectedFixedAsset.id ?? "")}
                            </span>
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setDepreciationLineCreateOpen(true)}
                          >
                            {t("accounting.entities.fixedAssets.actions.addDepreciationLine")}
                          </Button>
                        </div>
                        <EntityView
                          useCard={false}
                          config={{
                            ...depreciationLinesEntityConfig,
                            title: "",
                            description: undefined,
                          }}
                          data={depreciationLinesForSelectedAsset}
                        />
                      </div>
                      </div>
                    ) : null}
                  </div>

  )
}

export function FxRevaluationTabContent({
  data,
  mutations,
  options,
}: {
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
}) {
  const { t } = useTranslation()
  const { fxRevaluationRuns } = data
  const {
    runFxRevaluation, runFxRevaluationBatch, postRealizedFxGainLoss, createCurrencyRate,
  } = mutations
  const {
    currencySelectOptions, journalFieldOptionsForModularForm, glAccountFieldOptions,
    paymentSelectOptions, invoiceMoveSelectOptions,
  } = options
  return (
                  <FxRevaluationPanel
                    runs={fxRevaluationRuns}
                    currencySelectOptions={currencySelectOptions}
                    journalSelectOptions={journalFieldOptionsForModularForm}
                    accountSelectOptions={glAccountFieldOptions}
                    paymentSelectOptions={paymentSelectOptions}
                    moveSelectOptions={invoiceMoveSelectOptions}
                    runPending={runFxRevaluation.isPending}
                    batchPending={runFxRevaluationBatch.isPending}
                    realizedPending={postRealizedFxGainLoss.isPending}
                    onRunFxRevaluation={async (formData) => {
                      const params = toRunFxRevaluationParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.fxRevaluation.invalidForm"))
                      await runFxRevaluation.mutateAsync(params)
                      toast.success(t("accounting.fxRevaluation.runSuccess"))
                    }}
                    onRunFxRevaluationBatch={async (formData) => {
                      const params = toRunFxRevaluationBatchParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.fxRevaluation.invalidBatchForm"))
                      await runFxRevaluationBatch.mutateAsync(params)
                      toast.success(t("accounting.fxRevaluation.batchSuccess"))
                    }}
                    onPostRealizedFx={async (formData) => {
                      const params = toPostRealizedFxParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.fxRevaluation.invalidRealizedForm"))
                      await postRealizedFxGainLoss.mutateAsync(params)
                      toast.success(t("accounting.fxRevaluation.realizedSuccess"))
                    }}
                    onCreateCurrencyRate={async (formData) => {
                      const params = toCreateCurrencyRateParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.fxRevaluation.invalidForm"))
                      await createCurrencyRate.mutateAsync(params)
                      toast.success(t("accounting.fxRevaluation.rateSuccess"))
                    }}
                  />

  )
}

export function CreditControlTabContent({
  data,
  mutations,
  options,
}: {
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
}) {
  const { t } = useTranslation()
  const { partnerCreditControls } = data
  const { upsertPartnerCreditControl, createBadDebtWriteOff } = mutations
  const {
    partnerSelectOptions, journalFieldOptionsForModularForm, glAccountFieldOptions,
    invoiceMoveSelectOptions,
  } = options
  return (
                  <PartnerCreditControlPanel
                    controls={partnerCreditControls}
                    partnerSelectOptions={partnerSelectOptions}
                    journalSelectOptions={journalFieldOptionsForModularForm}
                    accountSelectOptions={glAccountFieldOptions}
                    moveSelectOptions={invoiceMoveSelectOptions}
                    upsertPending={upsertPartnerCreditControl.isPending}
                    writeOffPending={createBadDebtWriteOff.isPending}
                    onUpsertCreditControl={async (formData) => {
                      const params = toUpsertPartnerCreditControlParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.creditControl.invalidForm"))
                      await upsertPartnerCreditControl.mutateAsync(params)
                      toast.success(t("accounting.creditControl.upsertSuccess"))
                    }}
                    onCreateBadDebtWriteOff={async (formData) => {
                      const params = toCreateBadDebtWriteOffParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.creditControl.invalidWriteOffForm"))
                      await createBadDebtWriteOff.mutateAsync(params)
                      toast.success(t("accounting.creditControl.writeOffSuccess"))
                    }}
                  />

  )
}

export function AmortizationTabContent({
  data,
  mutations,
  options,
}: {
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
}) {
  const { t } = useTranslation()
  const { amortizationSchedules, amortizationLines } = data
  const { createAmortizationSchedule, recognizeAmortizationLine } = mutations
  const {
    journalFieldOptionsForModularForm, glAccountFieldOptions, currencySelectOptions,
  } = options
  return (
                  <AmortizationPanel
                    schedules={amortizationSchedules}
                    lines={amortizationLines}
                    journalSelectOptions={journalFieldOptionsForModularForm}
                    accountSelectOptions={glAccountFieldOptions}
                    currencySelectOptions={currencySelectOptions}
                    createPending={createAmortizationSchedule.isPending}
                    recognizePending={recognizeAmortizationLine.isPending}
                    onCreateSchedule={async (formData) => {
                      const params = toCreateAmortizationScheduleParamsFromForm(formData)
                      if (!params) throw new Error(t("accounting.amortization.invalidForm"))
                      await createAmortizationSchedule.mutateAsync(params)
                      toast.success(t("accounting.amortization.createSuccess"))
                    }}
                    onRecognizeLine={async ({ lineId, params }) => {
                      await recognizeAmortizationLine.mutateAsync({ lineId, params })
                      toast.success(t("accounting.amortization.recognizeSuccess"))
                    }}
                  />

  )
}

export function ConsolidationTabContent({
  orgId,
  operatingCompanyId,
  data,
  mutations,
  options,
}: {
  orgId: bigint
  operatingCompanyId: bigint
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
}) {
  const { consolidationAccounts, consolidationJournals, eliminationEntries } = data
  const {
    createConsolidationAccount, updateConsolidationAccount, createConsolidationJournal,
    createEliminationEntry, processConsolidation, validateConsolidation, cancelConsolidation,
    matchEliminationEntries, unmatchEliminationEntry,
  } = mutations
  const {
    resolveConsolidationPeriodId, companySelectOptions, currencySelectOptions,
    consolidationJournalSelectOptions, consolidationAccountSelectOptions, consolidationRateLabels,
  } = options
  return (
                  <ConsolidationWorkspace
                    consolidationAccounts={consolidationAccounts}
                    consolidationJournals={consolidationJournals}
                    eliminationEntries={eliminationEntries}
                    consolidationCompanyIds={
                      operatingCompanyId > 0n ? [operatingCompanyId] : []
                    }
                    resolveConsolidationPeriodId={resolveConsolidationPeriodId}
                    companySelectOptions={companySelectOptions}
                    currencySelectOptions={currencySelectOptions}
                    consolidationJournalSelectOptions={consolidationJournalSelectOptions}
                    consolidationAccountSelectOptions={consolidationAccountSelectOptions}
                    companyRatesSection={
                      <ConsolidationCompanyRatesSection
                        organizationId={orgId}
                        labels={consolidationRateLabels}
                      />
                    }
                    onCreateConsolidationAccount={(params) =>
                      createConsolidationAccount.mutateAsync(params)
                    }
                    onUpdateConsolidationAccount={(accountId, params) =>
                      updateConsolidationAccount.mutateAsync({ accountId, params })
                    }
                    onCreateConsolidationJournal={(params) =>
                      createConsolidationJournal.mutateAsync(params)
                    }
                    onCreateEliminationEntry={(params) => createEliminationEntry.mutateAsync(params)}
                    onProcessConsolidation={(journalId) => processConsolidation.mutateAsync(journalId)}
                    onValidateConsolidation={(journalId) =>
                      validateConsolidation.mutateAsync(journalId)
                    }
                    onCancelConsolidation={(journalId, reason) =>
                      cancelConsolidation.mutateAsync({ journalId, reason })
                    }
                    onMatchEliminationEntries={(entryId, matchedEntryId) =>
                      matchEliminationEntries.mutateAsync({ entryId, matchedEntryId })
                    }
                    onUnmatchEliminationEntry={(entryId) =>
                      unmatchEliminationEntry.mutateAsync(entryId)
                    }
                    processConsolidationPending={processConsolidation.isPending}
                    validateConsolidationPending={validateConsolidation.isPending}
                    cancelConsolidationPending={cancelConsolidation.isPending}
                  />

  )
}
