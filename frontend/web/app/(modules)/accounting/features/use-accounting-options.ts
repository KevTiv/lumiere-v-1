"use client"

import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import {
  buildManualInvoiceCatalog,
  manualInvoiceAccountChoices,
  manualInvoiceJournalChoices,
  manualInvoiceTaxChoices,
} from "./manual-invoice-catalog"
import { currencyCatalogContainsId } from "@/lib/accounting-setup-reference"
import { useCallback, useEffect, useMemo } from "react"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import {
  evaluateAccountingSetupReadiness,
  type AccountingReadinessAction,
  type AccountingReadinessItem,
  type AccountingSetupReadinessInput,
} from "@lumiere/ui"
import { fiscalYearStateTag, accountPeriodStateTag } from "@/lib/accounting-create-params"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import {
  buildAccountLabelMap,
  buildAnalyticAccountLabelMap,
  buildCompanyLabelMap,
  buildCurrencyLabelMap,
  buildJournalLabelMap,
  buildPartnerLabelMap,
  buildSourceDocumentLabelMap,
} from "@lumiere/stdb/read-models"
import {
  accountJournalRowsToSelectOptions,
  paymentJournalRowsToSelectOptions,
  accountMoveRowsToSelectOptions,
  saleOrderRowsToSelectOptions,
  contactRowsToAccountingPartnerSelectOptions,
  companyRowsToSelectOptions,
  consolidationJournalRowsToSelectOptions,
  consolidationAccountRowsToSelectOptions,
  currencyOptionsFromRows,
} from "@/lib/form-lookup"
import { toast } from "sonner"
import { enumTag, isInvoiceLikeMoveType } from "@/lib/accounting-post-draft"
import { copyAsRecord, moveTypeTag, paymentTermIsActive } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"

export interface UseAccountingOptionsParams {
  operatingCompanyId: bigint
  setAccountingActiveTab: (tab: string) => void
  data: AccountingDataBundle
  ui: AccountingDialogState
}

export function useAccountingOptions({
  operatingCompanyId,
  setAccountingActiveTab,
  data,
  ui,
}: UseAccountingOptionsParams) {
  const { t } = useTranslation()
  const {
    accounts, accountsRead, allMoves, taxes, taxesRead, taxGroups, taxGroupsRead,
    analytic, fixedAssets, accountPayments, paymentTerms, paymentTermLines,
    companies, companiesRead, currencies, currenciesRead, saleOrders, contacts, products,
    journals, journalsRead, accountTypes, accountTypesRead,
    consolidationAccounts, consolidationJournals,
    fiscalYearsRaw, fiscalYearsRawRead, accountPeriodsRaw, accountPeriodsRawRead,
  } = data
  const {
    pendingAccountingAction,
    setReadinessAction,
    setPendingAccountingAction,
    setShowCreateInvoice,
    setShowCreateBill,
    setCsvKind,
    intercompanyTxCreateModel,
  } = ui

  const fiscalYearNameById = useMemo(() => {
    const m = new Map<string, string>()
    for (const fy of fiscalYearsRaw as Record<string, unknown>[]) {
      m.set(String(fy.id ?? ""), String(fy.name ?? fy.id ?? ""))
    }
    return m
  }, [fiscalYearsRaw])

  const fiscalYearsDisplay = useMemo(
    () =>
      (fiscalYearsRaw as Record<string, unknown>[]).map((row) => ({
        ...row,
        stateLabel: fiscalYearStateTag(row),
      })),
    [fiscalYearsRaw],
  )

  const accountPeriodsDisplay = useMemo(
    () =>
      (accountPeriodsRaw as Record<string, unknown>[]).map((row) => ({
        ...row,
        stateLabel: accountPeriodStateTag(row),
        fiscalYearLabel:
          fiscalYearNameById.get(String(row.fiscalYearId ?? "")) ??
          `Missing fiscal year #${String(row.fiscalYearId ?? "")}`,
      })),
    [accountPeriodsRaw, fiscalYearNameById],
  )

  const paymentTermLinesDisplay = useMemo(() => {
    const terms = new Map<string, { name: string; isActive: boolean }>()
    for (const term of paymentTerms as Record<string, unknown>[]) {
      terms.set(String(term.id ?? ""), {
        name: String(term.name ?? `Payment term #${String(term.id ?? "")}`),
        isActive: paymentTermIsActive(term),
      })
    }
    return (paymentTermLines as Record<string, unknown>[]).map((line) => {
      const paymentTermId = String(line.paymentTermId ?? line.payment_term_id ?? "")
      const term = terms.get(paymentTermId)
      return {
        ...line,
        paymentTermLabel: term
          ? `${term.name}${term.isActive ? "" : " (inactive)"}`
          : `Missing payment term #${paymentTermId}`,
      }
    })
  }, [paymentTermLines, paymentTerms])

  const fiscalYearSelectOptionsForPeriods = useMemo(() => {
    const companyKey = operatingCompanyId > 0n ? String(operatingCompanyId) : null
    const rows = (fiscalYearsRaw as Record<string, unknown>[]).filter((fy) => {
      if (companyKey == null) return true
      const fyCompany = String(fy.companyId ?? fy.company_id ?? "")
      return fyCompany === "" || fyCompany === companyKey
    })
    if (rows.length === 0) {
      return [
        {
          value: "",
          label: t("accounting.forms.accountPeriod.fields.fiscalYearPlaceholder"),
          disabled: true,
        },
      ]
    }
    return rows.map((fy) => ({
      value: String(fy.id ?? ""),
      label: String(fy.name ?? fy.id ?? ""),
    }))
  }, [fiscalYearsRaw, operatingCompanyId, t])

  const resolveConsolidationPeriodId = useCallback(
    (periodName: string): bigint | undefined => {
      const name = periodName.trim()
      if (!name) return undefined
      for (const row of accountPeriodsRaw as Record<string, unknown>[]) {
        if (String(row.name ?? "").trim() === name && row.id != null) {
          return BigInt(String(row.id))
        }
      }
      return undefined
    },
    [accountPeriodsRaw],
  )

  const journalRowsAsSelectOptions = useMemo(
    () => accountJournalRowsToSelectOptions(journals),
    [journals],
  )

  const journalFieldOptionsForModularForm = useMemo(() => {
    if (journalRowsAsSelectOptions.length > 0) return journalRowsAsSelectOptions
    return [{ value: "", label: t("common.lookup.noJournals"), disabled: true }]
  }, [journalRowsAsSelectOptions, t])

  const paymentJournalFieldOptions = useMemo(() => {
    const options = paymentJournalRowsToSelectOptions(journals)
    if (options.length > 0) return options
    return [{ value: "", label: t("common.lookup.noJournals"), disabled: true }]
  }, [journals, t])

  const glAccountSelectOptions = useMemo(
    () =>
      accounts.map((a) => ({
        value: String(a.id),
        label: `${a.code != null && String(a.code).trim() !== "" ? `${String(a.code)} — ` : ""}${String(a.name ?? "")}`,
      })),
    [accounts],
  )

  const glAccountFieldOptions = useMemo(() => {
    if (glAccountSelectOptions.length > 0) return glAccountSelectOptions
    return [{ value: "", label: t("common.noData"), disabled: true }]
  }, [glAccountSelectOptions, t])

  const paymentTermSelectOptions = useMemo(() => {
    const rows = paymentTerms as Record<string, unknown>[]
    if (rows.length === 0) {
      return [{ value: "", label: t("common.noData"), disabled: true }]
    }
    return rows.map((pt) => ({
      value: String(pt.id ?? ""),
      label: String(pt.name ?? pt.id ?? ""),
    }))
  }, [paymentTerms, t])

  const currencySelectOptions = useMemo(() => currencyOptionsFromRows(currencies), [currencies])
  const invoiceCurrencyOptions = useMemo(() => currencies.map((row) => {
    const code = String(row.code ?? "").trim().toUpperCase()
    return {
      value: String(row.id),
      label: String(row.code ?? row.name ?? row.id),
      code: /^[A-Z]{3}$/.test(code) ? code : undefined,
    }
  }), [currencies])

  const defaultCurrencyId = useMemo(() => {
    const company = (companies as Record<string, unknown>[]).find(
      (row) => String(row.id ?? "") === String(operatingCompanyId),
    )
    return (
      optionalBigIntU64(company?.currencyId ?? company?.currency_id) ??
      optionalBigIntU64(currencySelectOptions[0]?.value) ??
      0n
    )
  }, [companies, currencySelectOptions, operatingCompanyId])

  const manualInvoiceCurrencyId = useMemo(
    () =>
      companies.find((company) => company.id === operatingCompanyId)?.currencyId ?? 0n,
    [companies, operatingCompanyId],
  )

  // The operating company's currency: what an amount without its own currency is shown in.
  const operatingCompanyCurrencyCode = useMemo(
    () => invoiceCurrencyOptions.find((option) => option.value === String(manualInvoiceCurrencyId))?.code,
    [invoiceCurrencyOptions, manualInvoiceCurrencyId],
  )
  const manualInvoiceOptions = useMemo(() => buildManualInvoiceCatalog({ accounts, contacts, defaultCurrencyId: manualInvoiceCurrencyId, journals, operatingCompanyId, products, taxGroups, taxes }), [accounts, contacts, manualInvoiceCurrencyId, journals, operatingCompanyId, products, taxGroups, taxes])


  const companySelectOptions = useMemo(
    () => companyRowsToSelectOptions(companies as Record<string, unknown>[]),
    [companies],
  )

  const invoicePartnerSelectOptions = useMemo(
    () => contactRowsToAccountingPartnerSelectOptions(contacts),
    [contacts],
  )
  const manualInvoiceAccountOptions = useMemo(() => manualInvoiceAccountChoices({ accountTypes, accounts, manualInvoiceCurrencyId, operatingCompanyId }), [accountTypes, accounts, manualInvoiceCurrencyId, operatingCompanyId])

  const manualInvoiceJournalOptions = useMemo(() => manualInvoiceJournalChoices({ journals, manualInvoiceCurrencyId, operatingCompanyId }), [journals, manualInvoiceCurrencyId, operatingCompanyId])

  const manualInvoiceTaxOptions = useMemo(() => manualInvoiceTaxChoices({ accounts, manualInvoiceCurrencyId, operatingCompanyId, taxGroups, taxes }), [accounts, manualInvoiceCurrencyId, operatingCompanyId, taxGroups, taxes])


  const accountingSetup = useMemo<AccountingSetupReadinessInput>(() => {
    const company = companies.find(
      (candidate) => String(candidate.id) === String(operatingCompanyId),
    )
    const companyFiscalYears = fiscalYearsRaw.filter((fiscalYear) => {
      return String(fiscalYear.companyId) === String(operatingCompanyId)
    })
    const companyPeriods = accountPeriodsRaw.filter((period) => {
      return String(period.companyId) === String(operatingCompanyId)
    })
    const activeCompanyTaxes = taxes.filter(
      (tax) => tax.companyId === operatingCompanyId && tax.active === true,
    )
    const usableTaxCount =
      manualInvoiceTaxOptions.sales.length + manualInvoiceTaxOptions.purchases.length

    return {
      companyConfigured: company != null,
      baseCurrencyConfigured:
        currencyCatalogContainsId(currencies, manualInvoiceCurrencyId),
      fiscalYearConfigured: companyFiscalYears.length > 0,
      openPeriodAvailable: companyPeriods.some(
        (period) => accountPeriodStateTag(copyAsRecord(period)) === "Open",
      ),
      salesJournalConfigured: manualInvoiceJournalOptions.sales.length > 0,
      purchaseJournalConfigured: manualInvoiceJournalOptions.purchases.length > 0,
      receivableAccountConfigured: manualInvoiceAccountOptions.receivable.length > 0,
      payableAccountConfigured: manualInvoiceAccountOptions.payable.length > 0,
      incomeAccountConfigured: manualInvoiceAccountOptions.income.length > 0,
      expenseAccountConfigured: manualInvoiceAccountOptions.expense.length > 0,
      taxConfiguration:
        activeCompanyTaxes.length === 0
          ? "missing"
          : usableTaxCount < activeCompanyTaxes.length
            ? "needs-review"
            : "ready",
    }
  }, [
    accountPeriodsRaw,
    companies,
    currencies,
    fiscalYearsRaw,
    manualInvoiceAccountOptions,
    manualInvoiceCurrencyId,
    manualInvoiceJournalOptions,
    manualInvoiceTaxOptions,
    operatingCompanyId,
    taxes,
  ])

  const readinessByAction = useMemo(
    () => ({
      invoice: evaluateAccountingSetupReadiness(accountingSetup, "invoice"),
      bill: evaluateAccountingSetupReadiness(accountingSetup, "bill"),
      import: evaluateAccountingSetupReadiness(accountingSetup, "import"),
      "journal-import": evaluateAccountingSetupReadiness(accountingSetup, "journal-import"),
    }),
    [accountingSetup],
  )

  const accountingSetupDataState = mergeModuleStates([
    accountsRead.state,
    taxesRead.state,
    taxGroupsRead.state,
    companiesRead.state,
    currenciesRead.state,
    journalsRead.state,
    accountTypesRead.state,
    fiscalYearsRawRead.state,
    accountPeriodsRawRead.state,
  ])

  const runAccountingAction = useCallback(
    (action: AccountingReadinessAction, onReady: () => void) => {
      const readiness = readinessByAction[action]
      setReadinessAction(readiness.isReady ? undefined : action)
      if (readiness.isReady) {
        onReady()
        return
      }
      const first = readiness.blockingItems[0]
      toast.error(`${first?.label ?? "Accounting setup"} is required`, {
        description:
          first?.reason ?? "Complete the accounting setup requirements shown above first.",
      })
    },
    [readinessByAction],
  )

  const requestAccountingAction = useCallback(
    (action: AccountingReadinessAction, onReady: () => void) => {
      setReadinessAction(action)
      if (accountingSetupDataState.status === "loading") {
        setPendingAccountingAction({ action, onReady })
        return
      }
      setPendingAccountingAction(null)
      runAccountingAction(action, onReady)
    },
    [accountingSetupDataState.status, runAccountingAction],
  )

  useEffect(() => {
    if (accountingSetupDataState.status === "loading" || pendingAccountingAction == null) return
    setPendingAccountingAction(null)
    runAccountingAction(pendingAccountingAction.action, pendingAccountingAction.onReady)
  }, [accountingSetupDataState.status, pendingAccountingAction, runAccountingAction])

  const openInvoiceCreate = useCallback(
    () => requestAccountingAction("invoice", () => setShowCreateInvoice(true)),
    [requestAccountingAction],
  )
  const openBillCreate = useCallback(
    () => requestAccountingAction("bill", () => setShowCreateBill(true)),
    [requestAccountingAction],
  )
  const openAccountingMoveImport = useCallback(
    () => requestAccountingAction("journal-import", () => setCsvKind("accountMove")),
    [requestAccountingAction],
  )
  const openAccountingMoveLineImport = useCallback(
    () => requestAccountingAction("journal-import", () => setCsvKind("accountMoveLine")),
    [requestAccountingAction],
  )
  const openOutstandingDocumentImport = useCallback(
    () => requestAccountingAction("import", () => setCsvKind("outstandingDocuments")),
    [requestAccountingAction],
  )
  const openHistoricalDocumentPaymentReplayImport = useCallback(
    () => requestAccountingAction("import", () => setCsvKind("historicalDocumentsForPaymentReplay")),
    [requestAccountingAction],
  )

  const handleReadinessResolve = useCallback(
    (item: AccountingReadinessItem) => {
      if (item.id === "company") {
        window.location.assign("/settings?section=finance-setup")
        return
      }
      if (item.id === "base-currency") {
        toast.error("Base currency needs administrator repair", {
          description:
            "This operating company has no valid base currency. Keep this company selected and repair its company record before posting or importing accounting history.",
        })
        return
      }
      if (item.id === "fiscal-year") setAccountingActiveTab("fiscal-years")
      else if (item.id === "open-period") setAccountingActiveTab("account-periods")
      else if (item.id === "sales-journal" || item.id === "purchase-journal") {
        setAccountingActiveTab("account-journals")
      } else if (item.id.endsWith("-account")) setAccountingActiveTab("accounts")
      else setAccountingActiveTab("taxes")
    },
    [setAccountingActiveTab],
  )

  const partnerSelectOptions = useMemo(() => {
    if (invoicePartnerSelectOptions.length > 0) return invoicePartnerSelectOptions
    return [{ value: "", label: t("common.lookup.noPartners"), disabled: true }]
  }, [invoicePartnerSelectOptions, t])

  const invoiceMoveSelectOptions = useMemo(() => {
    const invoiceMoves = (allMoves as Record<string, unknown>[]).filter((row) =>
      isInvoiceLikeMoveType(enumTag(row.moveType ?? row.move_type)),
    )
    const opts = accountMoveRowsToSelectOptions(invoiceMoves)
    return opts.length > 0 ? opts : [{ value: "", label: "—", disabled: true }]
  }, [allMoves])

  const paymentSelectOptions = useMemo(() => {
    const rows = accountPayments as Record<string, unknown>[]
    if (rows.length === 0) return [{ value: "", label: "—", disabled: true }]
    return rows.map((row) => {
      const id = String(row.id ?? "")
      const ref = String(row.ref ?? row.name ?? "").trim()
      const amount = row.amount != null ? String(row.amount) : ""
      const label = ref
        ? `${ref}${amount ? ` (${amount})` : ""}`
        : `Payment #${id}${amount ? ` (${amount})` : ""}`
      return { value: id, label }
    })
  }, [accountPayments])

  // Relation-aware labels: build Maps once from subscribed rows (ACC-RI-016).
  // Invoice partner display keeps `invoicePartnerDisplayName` snapshots on moves;
  // picker FKs (partner/journal/account/currency/company/origin) use these live maps.
  const partnerLabelMap = useMemo(
    () => buildPartnerLabelMap(contacts as Record<string, unknown>[]),
    [contacts],
  )
  const journalLabelMap = useMemo(
    () => buildJournalLabelMap(journals),
    [journals],
  )
  const accountLabelMap = useMemo(
    () => buildAccountLabelMap(accounts as Record<string, unknown>[]),
    [accounts],
  )
  const analyticAccountLabelMap = useMemo(
    () => buildAnalyticAccountLabelMap(analytic as Record<string, unknown>[]),
    [analytic],
  )
  const companyLabelMap = useMemo(
    () => buildCompanyLabelMap(companies as Record<string, unknown>[]),
    [companies],
  )
  const currencyLabelMap = useMemo(() => {
    const rows = currencySelectOptions
      .filter((o) => o.value)
      .map((o) => ({ id: o.value, name: o.label }))
    return buildCurrencyLabelMap(rows)
  }, [currencySelectOptions])
  const sourceDocumentLabelMap = useMemo(
    () =>
      buildSourceDocumentLabelMap([
        ...(allMoves as Record<string, unknown>[]),
        ...(saleOrders as Record<string, unknown>[]),
      ]),
    [allMoves, saleOrders],
  )
  const consolidationRateLabels = useMemo(() => {
    const toMap = (opts: Array<{ value: string; label: string }>) =>
      new Map(opts.filter((o) => o.value !== "").map((o) => [o.value, o.label] as const))
    return {
      company: toMap(companySelectOptions),
      currency: toMap(currencySelectOptions),
      period: new Map(
        (accountPeriodsRaw as Record<string, unknown>[]).map(
          (p) => [String(p.id ?? ""), String(p.name ?? "")] as const,
        ),
      ),
    }
  }, [companySelectOptions, currencySelectOptions, accountPeriodsRaw])

  const draftMoveSelectOptions = useMemo(() => {
    const drafts = (allMoves as Record<string, unknown>[]).filter(
      (m) => accountMoveState.id(m.state) === "Draft",
    )
    if (drafts.length === 0) {
      return [{ value: "", label: t("accounting.forms.addAccountMoveLine.fields.noDraftMoves"), disabled: true }]
    }
    return drafts.map((m) => ({
      value: String(m.id ?? ""),
      label: String(m.name ?? m.ref ?? m.id ?? ""),
    }))
  }, [allMoves, t])

  const accountMoveSelectOptions = useMemo(() => {
    const fromApi = accountMoveRowsToSelectOptions(allMoves as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [
      {
        value: "",
        label: t("accounting.forms.newIntercompanyTransaction.fields.noOriginDocuments"),
        disabled: true,
      },
    ]
  }, [allMoves, t])

  const optionalMoveSelectOptions = useMemo(
    () => [{ value: "", label: "—" }, ...draftMoveSelectOptions.filter((o) => o.value !== "")],
    [draftMoveSelectOptions],
  )

  const accountSelectOptionsForMoveLine = useMemo(() => {
    const rows = accounts as Record<string, unknown>[]
    if (rows.length === 0) {
      return [{ value: "", label: t("common.noData"), disabled: true }]
    }
    return rows.map((a) => ({
      value: String(a.id ?? ""),
      label: `${String(a.code ?? "")} — ${String(a.name ?? a.id ?? "")}`,
    }))
  }, [accounts, t])

  const optionalPartnerSelectOptions = useMemo(
    () => [{ value: "", label: "—" }, ...partnerSelectOptions.filter((o) => o.value !== "")],
    [partnerSelectOptions],
  )

  const consolidationJournalSelectOptions = useMemo(() => {
    const fromApi = consolidationJournalRowsToSelectOptions(
      consolidationJournals as Record<string, unknown>[],
    )
    if (fromApi.length > 0) return fromApi
    return [
      {
        value: "",
        label: t("accounting.consolidation.journals.empty"),
        disabled: true,
      },
    ]
  }, [consolidationJournals, t])

  const consolidationAccountSelectOptions = useMemo(() => {
    const fromApi = consolidationAccountRowsToSelectOptions(
      consolidationAccounts as Record<string, unknown>[],
    )
    if (fromApi.length > 0) return fromApi
    return [
      {
        value: "",
        label: t("accounting.consolidation.accounts.empty"),
        disabled: true,
      },
    ]
  }, [consolidationAccounts, t])

  const postedPaymentMoveSelectOptions = useMemo(() => {
    const posted = (allMoves as Record<string, unknown>[]).filter(
      (m) => accountMoveState.id(m.state) === "Posted" && moveTypeTag(m) === "Entry",
    )
    const fromApi = accountMoveRowsToSelectOptions(posted)
    if (fromApi.length > 0) return fromApi
    return [
      {
        value: "",
        label: t("accounting.forms.reconcilePaymentInvoice.fields.noPaymentMoves"),
        disabled: true,
      },
    ]
  }, [allMoves, t])

  const openInvoiceMoveSelectOptions = useMemo(() => {
    const open = (allMoves as Record<string, unknown>[]).filter((m) => {
      const mt = moveTypeTag(m)
      if (mt !== "OutInvoice" && mt !== "InInvoice") return false
      if (accountMoveState.id(m.state) !== "Posted") return false
      return Number(m.amountResidual ?? 0) > 0.001
    })
    const fromApi = accountMoveRowsToSelectOptions(open)
    if (fromApi.length > 0) return fromApi
    return [
      {
        value: "",
        label: t("accounting.forms.reconcilePaymentInvoice.fields.noInvoiceMoves"),
        disabled: true,
      },
    ]
  }, [allMoves, t])

  const fixedAssetSelectOptions = useMemo(
    () =>
      (fixedAssets as Record<string, unknown>[]).map((a) => ({
        value: String(a.id ?? ""),
        label: `${String(a.name ?? a.id ?? "")}${a.originalValue != null ? ` (${Number(a.originalValue).toLocaleString()})` : ""}`,
      })),
    [fixedAssets],
  )

  const intercompanyOriginDocumentOptions = useMemo(() => {
    if (intercompanyTxCreateModel === "sale.order") {
      const fromApi = saleOrderRowsToSelectOptions(saleOrders as Record<string, unknown>[])
      if (fromApi.length > 0) return fromApi
      return [{ value: "", label: t("common.lookup.noSaleOrders"), disabled: true }]
    }
    return accountMoveSelectOptions
  }, [intercompanyTxCreateModel, saleOrders, accountMoveSelectOptions, t])

  const analyticAccountSelectOptions = useMemo(
    () =>
      analytic.map((a) => ({
        value: String(a.id),
        label: `${a.code != null && String(a.code).trim() !== "" ? `${String(a.code)} — ` : ""}${String(a.name ?? "")}`,
      })),
    [analytic],
  )

  const analyticAccountFieldOptions = useMemo(() => {
    if (analyticAccountSelectOptions.length > 0) return analyticAccountSelectOptions
    return [{ value: "", label: t("common.lookup.noAnalyticAccounts"), disabled: true }]
  }, [analyticAccountSelectOptions, t])


  return {
    fiscalYearNameById,
    fiscalYearsDisplay,
    accountPeriodsDisplay,
    paymentTermLinesDisplay,
    fiscalYearSelectOptionsForPeriods,
    resolveConsolidationPeriodId,
    journalRowsAsSelectOptions,
    journalFieldOptionsForModularForm,
    paymentJournalFieldOptions,
    glAccountSelectOptions,
    glAccountFieldOptions,
    paymentTermSelectOptions,
    currencySelectOptions,
    invoiceCurrencyOptions,
    defaultCurrencyId,
    manualInvoiceCurrencyId,
    operatingCompanyCurrencyCode,
    manualInvoiceOptions,
    companySelectOptions,
    invoicePartnerSelectOptions,
    manualInvoiceAccountOptions,
    manualInvoiceJournalOptions,
    manualInvoiceTaxOptions,
    accountingSetup,
    readinessByAction,
    accountingSetupDataState,
    runAccountingAction,
    requestAccountingAction,
    openInvoiceCreate,
    openBillCreate,
    openAccountingMoveImport,
    openAccountingMoveLineImport,
    openOutstandingDocumentImport,
    openHistoricalDocumentPaymentReplayImport,
    handleReadinessResolve,
    partnerSelectOptions,
    invoiceMoveSelectOptions,
    paymentSelectOptions,
    partnerLabelMap,
    journalLabelMap,
    accountLabelMap,
    analyticAccountLabelMap,
    companyLabelMap,
    currencyLabelMap,
    sourceDocumentLabelMap,
    consolidationRateLabels,
    draftMoveSelectOptions,
    accountMoveSelectOptions,
    optionalMoveSelectOptions,
    accountSelectOptionsForMoveLine,
    optionalPartnerSelectOptions,
    consolidationJournalSelectOptions,
    consolidationAccountSelectOptions,
    postedPaymentMoveSelectOptions,
    openInvoiceMoveSelectOptions,
    fixedAssetSelectOptions,
    intercompanyOriginDocumentOptions,
    analyticAccountSelectOptions,
    analyticAccountFieldOptions,
  }
}

export type AccountingOptionsBundle = ReturnType<typeof useAccountingOptions>
