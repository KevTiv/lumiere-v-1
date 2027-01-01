"use client"

import { filterStatementJournalItems, parseStatementDrilldown } from "../../reports/statement-drilldown"
import { useInvoicePersonalization } from "@lumiere/query-hooks/hooks/invoice-personalization"
import {
  invoiceSellerFromCompany,
  invoiceSellerCompanyFromQueryRow,
  isInvoiceSellerIdentityReady,
} from "@lumiere/erp-shared/invoice-personalization"
import { useMemo } from "react"
import { useSearchParams } from "next/navigation"
import { mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { useModuleSubscription } from "@lumiere/stdb/live"
import {
  accountingReadPlan,
  accountingPlannedCollection,
  ACCOUNTING_ACTION_WORKSPACES,
  ACCOUNTING_IMPORT_WORKSPACES,
} from "../accounting-read-plan"
import {
  useAccountAccounts,
  useAccountMoves,
  useAccountMoveLines,
  useAccountTaxes,
  useCrossoveredBudgets,
  useBudgetLines,
  useBudgetPosts,
  useAccountAnalyticAccounts,
  useAccountAnalyticLines,
  useAccountAnalyticDistributionModels,
  useAccountBankStatements,
  useAccountBankStatementLines,
  useAccountFixedAssets,
  useAccountJournals,
  useAccountAccountTypes,
  useAccountGroups,
  useBankMatchCandidates,
  useAccountReconciliationWidgets,
  useConsolidationAccounts,
  useConsolidationJournals,
  useConsolidationEliminationEntries,
  useAccountFiscalYears,
  useAccountPeriods,
  useDepreciationLines,
  useIntercompanyRules,
  useIntercompanyTransactions,
  useTaxDeadlines,
  useAccountTaxGroups,
  useTaxJurisdictions,
  useTaxSchedules,
  useAccountPayments,
  usePaymentTransactions,
  usePaymentReversals,
  useAccountPaymentTerms,
  useAccountPaymentTermLines,
  useFxRevaluationRuns,
  usePartnerCreditControls,
  useAmortizationSchedules,
  useAmortizationLines,
  type AccountAnalyticAccount,
  type AccountFiscalYear,
  type AccountPeriod,
  type CrossoveredBudget,
} from "@lumiere/query-hooks/hooks/accounting"
import { useFinancialReports } from "@lumiere/query-hooks/hooks/reports"
import { useCurrencies, useOrganization } from "@lumiere/query-hooks/hooks/settings"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useSaleOrders } from "@lumiere/query-hooks/hooks/sales"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
import type { AccountingDialogState } from "./use-accounting-dialog-state"

export interface UseAccountingDataParams {
  organizationId: number
  orgId: bigint
  operatingCompanyId: bigint
  companyAvailable: boolean
  accountingActiveTab: string
  canPreparePayment: boolean
  searchParams: ReturnType<typeof useSearchParams>
  initialBudgets?: CrossoveredBudget[]
  initialAnalytic?: AccountAnalyticAccount[]
  initialFiscalYears?: AccountFiscalYear[]
  initialAccountPeriods?: AccountPeriod[]
  ui: AccountingDialogState
}

export function useAccountingData({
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
}: UseAccountingDataParams) {
  const {
    promptWorkspace,
    moduleFormWorkspace,
    paymentOperationsLocked,
    quickActionForm,
    csvKind,
    selectedInvoice,
    invoiceSheetRecord,
    creditNoteSource,
    analyticAccountEdit,
    analyticLineEdit,
    analyticDistEdit,
    bankStatementDetail,
    bankLineMatchFocus,
    bankLinkLocked,
    bankLineEdit,
    bankLineCreateOpen,
    reconciliationWidgetEdit,
    registerPaymentForId,
    reconcilePaymentOpen,
    paymentTermLineEdit,
    selectedFixedAsset,
    depreciationLineCreateOpen,
    intercompanyRuleEdit,
    intercompanyTxCreateOpen,
    intercompanyTxError,
    moveLineEdit,
    glDrilldownAccount,
  } = ui

  // Keep the controller and open write/recovery sessions mounted across navigation.
  // Their workspace dependencies remain live until the original dialog is dismissed.
  const readPlan = accountingReadPlan(accountingActiveTab, [
    promptWorkspace,
    canPreparePayment && searchParams.has("whatsappHistory") && "payments",
    moduleFormWorkspace,
    paymentOperationsLocked && "payment-operations",
    quickActionForm && ACCOUNTING_ACTION_WORKSPACES[quickActionForm.action],
    csvKind && ACCOUNTING_IMPORT_WORKSPACES[csvKind],
    (selectedInvoice || invoiceSheetRecord || creditNoteSource) && "invoices",
    (analyticAccountEdit && "analytic"), (analyticLineEdit && "analytic-lines"),
    (analyticDistEdit && "analytic-distribution"),
    (bankStatementDetail || bankLineMatchFocus || bankLinkLocked || bankLineEdit || bankLineCreateOpen) && "bank-statements",
    reconciliationWidgetEdit && "reconciliation-widgets",
    (registerPaymentForId || reconcilePaymentOpen) && "payments",
    paymentTermLineEdit && "payment-term-lines",
    (selectedFixedAsset || depreciationLineCreateOpen) && "fixed-assets",
    intercompanyRuleEdit && "intercompany-rules",
    (intercompanyTxCreateOpen || intercompanyTxError) && "intercompany-transactions",
    (moveLineEdit || glDrilldownAccount) && "move-lines",
  ].filter((workspace): workspace is string => typeof workspace === "string"))
  useModuleSubscription([...readPlan])
  const readEnabled = (resource: string) => companyAvailable && organizationId > 0 && readPlan.has(resource)
  const plannedCollection = <Row,>(resource: string, query: Parameters<typeof moduleCollection<Row>>[0]) =>
    accountingPlannedCollection(readEnabled(resource), moduleCollection(query))
  // ── Data hooks ──────────────────────────────────────────────────────────────
  const accountsQuery = useAccountAccounts(orgId, { enabled: organizationId > 0 })
  const accountsRead = moduleCollection(accountsQuery)
  const accounts = accountsRead.rows
  const allMovesRead = moduleCollection(useAccountMoves(orgId, {
    enabled: organizationId > 0,
  }))
  const allMoves = allMovesRead.rows
  const movesLoading = allMovesRead.state.status === "loading"
  const accountMoveLinesRead = plannedCollection("account-move-lines", useAccountMoveLines(orgId, { enabled: readEnabled("account-move-lines") }))
  const accountMoveLines = accountMoveLinesRead.rows
  const taxesRead = moduleCollection(useAccountTaxes(orgId, { enabled: organizationId > 0 }))
  const taxes = taxesRead.rows
  const budgetsRead = plannedCollection("budgets", useCrossoveredBudgets(orgId, {
    enabled: readEnabled("budgets"),
    initialData: initialBudgets,
  }))
  const budgets = budgetsRead.rows
  const budgetLinesRead = plannedCollection("budget-lines", useBudgetLines(orgId, { enabled: readEnabled("budget-lines") }))
  const budgetLines = budgetLinesRead.rows
  const budgetPostsRead = plannedCollection("budget-posts", useBudgetPosts(orgId, { enabled: readEnabled("budget-posts") }))
  const budgetPosts = budgetPostsRead.rows
  const taxDeadlinesRead = plannedCollection("tax-deadlines", useTaxDeadlines(orgId, { enabled: readEnabled("tax-deadlines") }))
  const taxDeadlines = taxDeadlinesRead.rows
  const taxGroupsRead = moduleCollection(useAccountTaxGroups(orgId, { enabled: organizationId > 0 }))
  const taxGroups = taxGroupsRead.rows
  const taxJurisdictionsRead = plannedCollection("tax-jurisdictions", useTaxJurisdictions(orgId, { enabled: readEnabled("tax-jurisdictions") }))
  const taxJurisdictions = taxJurisdictionsRead.rows
  const taxSchedulesRead = plannedCollection("tax-schedules", useTaxSchedules(orgId, { enabled: readEnabled("tax-schedules") }))
  const taxSchedules = taxSchedulesRead.rows
  const analyticRead = plannedCollection("analytic-accounts", useAccountAnalyticAccounts(orgId, { enabled: readEnabled("analytic-accounts") }))
  const analytic = analyticRead.rows
  const analyticLinesRead = plannedCollection("analytic-lines", useAccountAnalyticLines(orgId, { enabled: readEnabled("analytic-lines") }))
  const analyticLines = analyticLinesRead.rows
  const analyticDistributionRead = plannedCollection("analytic-distribution-models", useAccountAnalyticDistributionModels(orgId, {
    enabled: readEnabled("analytic-distribution-models"),
  }))
  const analyticDistribution = analyticDistributionRead.rows
  const bankStatementsRead = plannedCollection("bank-statements", useAccountBankStatements(orgId, { enabled: readEnabled("bank-statements") }))
  const bankStatements = bankStatementsRead.rows
  const bankStatementsLoading = bankStatementsRead.state.status === "loading"
  const bankStatementLinesRead = plannedCollection("bank-statement-lines", useAccountBankStatementLines(orgId, { enabled: readEnabled("bank-statement-lines") }))
  const bankStatementLines = bankStatementLinesRead.rows
  const bankMatchCandidatesRead = plannedCollection("bank-match-candidates", useBankMatchCandidates(orgId, { enabled: readEnabled("bank-match-candidates") }))
  const bankMatchCandidates = bankMatchCandidatesRead.rows
  const reconciliationWidgetsRead = plannedCollection("account-reconciliation-widgets", useAccountReconciliationWidgets(orgId, {
    enabled: readEnabled("account-reconciliation-widgets"),
  }))
  const reconciliationWidgets = reconciliationWidgetsRead.rows
  const fixedAssetsRead = plannedCollection("fixed-assets", useAccountFixedAssets(orgId, { enabled: readEnabled("fixed-assets") }))
  const fixedAssets = fixedAssetsRead.rows
  const accountPaymentsRead = plannedCollection("account-payments", useAccountPayments(orgId, { enabled: readEnabled("account-payments") }))
  const accountPayments = accountPaymentsRead.rows
  const paymentsLoading = accountPaymentsRead.state.status === "loading"
  const paymentTransactionsRead = plannedCollection("payment-transactions", usePaymentTransactions(orgId, { enabled: readEnabled("payment-transactions") }))
  const paymentReversalsRead = plannedCollection("payment-reversals", usePaymentReversals(orgId, { enabled: readEnabled("payment-reversals") }))
  const paymentTermsRead = moduleCollection(useAccountPaymentTerms(orgId, { enabled: organizationId > 0 }))
  const paymentTerms = paymentTermsRead.rows
  const paymentTermLinesRead = moduleCollection(useAccountPaymentTermLines(orgId, { enabled: organizationId > 0 }))
  const paymentTermLines = paymentTermLinesRead.rows
  const depreciationLinesQuery = useDepreciationLines(orgId, { enabled: readEnabled("depreciation-lines") })
  const depreciationLinesRead = plannedCollection("depreciation-lines", depreciationLinesQuery)
  const depreciationLines = depreciationLinesRead.rows
  const companiesRead = moduleCollection(useCompanies(organizationId, organizationId > 0))
  const companies = companiesRead.rows
  const organizationQuery = useOrganization(orgId, { enabled: organizationId > 0 })
  const organization = organizationQuery.data ?? null
  const invoicePersonalization = useInvoicePersonalization({ organizationId, companyId: operatingCompanyId, enabled: organizationId > 0 && operatingCompanyId > 0n })
  const invoiceCompany = companies.find((company) => String(company.id) === String(operatingCompanyId))
  const invoiceSellerCompany = invoiceSellerCompanyFromQueryRow(invoiceCompany)
  const invoiceIdentityReady = isInvoiceSellerIdentityReady(invoiceSellerCompany, operatingCompanyId, organizationId)
  const invoiceIdentityState = companiesRead.state.status === "ready" && !invoiceIdentityReady
    ? { status: "error" as const, message: "The selected company identity is unavailable. Refresh before creating or posting an invoice." }
    : companiesRead.state
  const invoiceSeller = invoicePersonalization.profile && invoiceIdentityReady
    ? invoiceSellerFromCompany(invoiceSellerCompany, invoicePersonalization.profile)
    : undefined
  const currenciesQuery = useCurrencies()
  const currenciesRead = moduleCollection(currenciesQuery)
  const currencies = currenciesRead.rows
  const currentBankStatements = bankStatements.filter((row) => String(row.id) === String(bankStatementDetail?.id)
    && row.organizationId === orgId && row.companyId === operatingCompanyId)
  const currentBankStatement = currentBankStatements.length === 1 ? currentBankStatements[0]! : null
  const intercompanyRulesRead = plannedCollection("intercompany-rules", useIntercompanyRules(orgId, { enabled: readEnabled("intercompany-rules") }))
  const intercompanyRules = intercompanyRulesRead.rows
  const intercompanyTransactionsRead = plannedCollection("intercompany-transactions", useIntercompanyTransactions(orgId, {
    enabled: readEnabled("intercompany-transactions"),
  }))
  const intercompanyTransactions = intercompanyTransactionsRead.rows
  const saleOrdersRead = moduleCollection(useSaleOrders(orgId))
  const saleOrders = saleOrdersRead.rows
  const contactsRead = moduleCollection(useContacts(orgId))
  const contacts = contactsRead.rows
  const productsRead = moduleCollection(useProducts(orgId))
  const products = productsRead.rows
  const journalsQuery = useAccountJournals(orgId, { enabled: organizationId > 0 })
  const journalsRead = moduleCollection(journalsQuery)
  const journals = journalsRead.rows
  const accountTypesRead = moduleCollection(useAccountAccountTypes(orgId, { enabled: organizationId > 0 }))
  const accountTypes = accountTypesRead.rows
  const accountGroupsRead = plannedCollection("account-groups", useAccountGroups(orgId, { enabled: readEnabled("account-groups") }))
  const accountGroups = accountGroupsRead.rows
  const consolidationAccountsRead = plannedCollection("consolidation-accounts", useConsolidationAccounts(orgId, {
    enabled: readEnabled("consolidation-accounts"),
  }))
  const consolidationAccounts = consolidationAccountsRead.rows
  const consolidationJournalsRead = plannedCollection("consolidation-journals", useConsolidationJournals(orgId, {
    enabled: readEnabled("consolidation-journals"),
  }))
  const consolidationJournals = consolidationJournalsRead.rows
  const eliminationEntriesRead = plannedCollection("consolidation-elimination-entries", useConsolidationEliminationEntries(orgId, {
    enabled: readEnabled("consolidation-elimination-entries"),
  }))
  const eliminationEntries = eliminationEntriesRead.rows
  const fxRevaluationRunsRead = plannedCollection("fx-revaluation-runs", useFxRevaluationRuns(orgId, {
    enabled: readEnabled("fx-revaluation-runs"),
  }))
  const fxRevaluationRuns = fxRevaluationRunsRead.rows
  const partnerCreditControlsRead = plannedCollection("partner-credit-controls", usePartnerCreditControls(orgId, {
    enabled: readEnabled("partner-credit-controls"),
  }))
  const partnerCreditControls = partnerCreditControlsRead.rows
  const amortizationSchedulesRead = plannedCollection("amortization-schedules", useAmortizationSchedules(orgId, {
    enabled: readEnabled("amortization-schedules"),
  }))
  const amortizationSchedules = amortizationSchedulesRead.rows
  const amortizationLinesRead = plannedCollection("amortization-lines", useAmortizationLines(orgId, {
    enabled: readEnabled("amortization-lines"),
  }))
  const amortizationLines = amortizationLinesRead.rows
  const fiscalYearsRawRead = moduleCollection(useAccountFiscalYears(orgId, {
    enabled: organizationId > 0,
    initialData: initialFiscalYears,
  }))
  const fiscalYearsRaw = fiscalYearsRawRead.rows
  const accountPeriodsQuery = useAccountPeriods(orgId, {
    enabled: organizationId > 0,
    initialData: initialAccountPeriods,
  })
  const accountPeriodsRawRead = moduleCollection(accountPeriodsQuery)
  const accountPeriodsRaw = accountPeriodsRawRead.rows
  const financialReportsRead = plannedCollection("financial-reports", useFinancialReports(orgId, undefined, { enabled: readEnabled("financial-reports") }))
  const financialReportsRaw = financialReportsRead.rows
  const statementDrilldown = useMemo(() => parseStatementDrilldown(searchParams), [searchParams])
  const statementSources = mergeModuleStates([accountMoveLinesRead.state, financialReportsRead.state])
  const statementItems = useMemo(() => {
    if (statementDrilldown.status === "none") return { status: "ready" as const, rows: accountMoveLines }
    if (statementDrilldown.status === "invalid") return { status: "invalid" as const, rows: [] }
    if (statementSources.status !== "ready") return { status: "unavailable" as const, rows: [] }
    return filterStatementJournalItems(accountMoveLines, financialReportsRaw, statementDrilldown.context, orgId, operatingCompanyId)
  }, [accountMoveLines, financialReportsRaw, statementDrilldown, statementSources.status, orgId, operatingCompanyId])


  return {
    readPlan,
    accountsQuery, accountsRead, accounts,
    allMovesRead, allMoves, movesLoading,
    accountMoveLinesRead, accountMoveLines,
    taxesRead, taxes,
    budgetsRead, budgets,
    budgetLinesRead, budgetLines,
    budgetPostsRead, budgetPosts,
    taxDeadlinesRead, taxDeadlines,
    taxGroupsRead, taxGroups,
    taxJurisdictionsRead, taxJurisdictions,
    taxSchedulesRead, taxSchedules,
    analyticRead, analytic,
    analyticLinesRead, analyticLines,
    analyticDistributionRead, analyticDistribution,
    bankStatementsRead, bankStatements, bankStatementsLoading,
    bankStatementLinesRead, bankStatementLines,
    bankMatchCandidatesRead, bankMatchCandidates,
    reconciliationWidgetsRead, reconciliationWidgets,
    fixedAssetsRead, fixedAssets,
    accountPaymentsRead, accountPayments, paymentsLoading,
    paymentTransactionsRead, paymentReversalsRead,
    paymentTermsRead, paymentTerms,
    paymentTermLinesRead, paymentTermLines,
    depreciationLinesQuery, depreciationLinesRead, depreciationLines,
    companiesRead, companies, organization,
    invoicePersonalization, invoiceCompany, invoiceSellerCompany,
    invoiceIdentityReady, invoiceIdentityState, invoiceSeller,
    currenciesQuery, currenciesRead, currencies,
    currentBankStatements, currentBankStatement,
    intercompanyRulesRead, intercompanyRules,
    intercompanyTransactionsRead, intercompanyTransactions,
    saleOrdersRead, saleOrders,
    contactsRead, contacts,
    productsRead, products,
    journalsQuery, journalsRead, journals,
    accountTypesRead, accountTypes,
    accountGroupsRead, accountGroups,
    consolidationAccountsRead, consolidationAccounts,
    consolidationJournalsRead, consolidationJournals,
    eliminationEntriesRead, eliminationEntries,
    fxRevaluationRunsRead, fxRevaluationRuns,
    partnerCreditControlsRead, partnerCreditControls,
    amortizationSchedulesRead, amortizationSchedules,
    amortizationLinesRead, amortizationLines,
    fiscalYearsRawRead, fiscalYearsRaw,
    accountPeriodsQuery, accountPeriodsRawRead, accountPeriodsRaw,
    financialReportsRead, financialReportsRaw,
    statementDrilldown, statementSources, statementItems,
  }
}

export type AccountingDataBundle = ReturnType<typeof useAccountingData>
