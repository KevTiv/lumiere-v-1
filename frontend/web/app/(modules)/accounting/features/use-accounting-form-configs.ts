"use client"

import { useCallback, useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  newJournalEntryForm,
  newAccountPeriodForm,
  newAnalyticLineForm,
  newAnalyticDistributionModelForm,
  mergeSelectOptionsByFieldName,
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
  depreciationLinesTableConfig,
  newAccountPaymentForm,
  newPaymentTermLineForm,
  editPaymentTermLineForm,
  newAccountJournalForm,
  editAccountJournalForm,
  addAccountMoveLineForm,
  editAccountMoveLineForm,
  newDepreciationLineForm,
  newIntercompanyRuleForm,
  editIntercompanyRuleForm,
  newIntercompanyTransactionForm,
  markIntercompanyTransactionErrorForm,
  newCurrencyRateForm,
  registerPaymentInvoicesForm,
  reconcilePaymentInvoiceForm,
  newAnalyticAccountForm,
  createCreditNoteForm,
  csvImportForm,
  type FormConfig,
} from "@lumiere/ui"
import type { AccountingCsvImportKind } from "./accounting-helpers"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseAccountingFormConfigsParams {
  options: AccountingOptionsBundle
  ui: AccountingDialogState
}

export function useAccountingFormConfigs({
  options,
  ui,
}: UseAccountingFormConfigsParams) {
  const { t } = useTranslation()
  const {
    fiscalYearSelectOptionsForPeriods,
    journalRowsAsSelectOptions,
    journalFieldOptionsForModularForm,
    paymentJournalFieldOptions,
    paymentTermSelectOptions,
    currencySelectOptions,
    defaultCurrencyId,
    companySelectOptions,
    partnerSelectOptions,
    optionalPartnerSelectOptions,
    invoiceMoveSelectOptions,
    draftMoveSelectOptions,
    optionalMoveSelectOptions,
    accountSelectOptionsForMoveLine,
    postedPaymentMoveSelectOptions,
    openInvoiceMoveSelectOptions,
    registerPaymentInvoiceOptions,
    fixedAssetSelectOptions,
    intercompanyOriginDocumentOptions,
    analyticAccountFieldOptions,
  } = options
  const {
    setQuickActionForm,
    selectedFixedAsset,
    intercompanyTxCreateModel,
    intercompanyRuleEdit,
    moveLineEdit,
    journalEdit,
    paymentTermLineEdit,
    csvKind,
  } = ui

  const accountPeriodCreateFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(
        newAccountPeriodForm(t),
        "fiscalYearId",
        fiscalYearSelectOptionsForPeriods,
      ),
    [t, fiscalYearSelectOptionsForPeriods],
  )

  const journalEntryFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(newJournalEntryForm(t), "journalId", journalFieldOptionsForModularForm),
    [t, journalFieldOptionsForModularForm],
  )

  const creditNoteFormConfig = useMemo(() => createCreditNoteForm(t), [t])

  const accountPaymentFormConfig = useMemo(() => {
    const merged = mergeSelectOptionsForFields(newAccountPaymentForm(t), {
      partnerId: partnerSelectOptions,
      currencyId: currencySelectOptions,
      journalId: paymentJournalFieldOptions,
    })
    return mergeFieldDefaultValues(merged, { currencyId: String(defaultCurrencyId) })
  }, [t, partnerSelectOptions, currencySelectOptions, paymentJournalFieldOptions, defaultCurrencyId])

  const openCreateAccountPayment = useCallback(
    () =>
      setQuickActionForm({
        form: accountPaymentFormConfig,
        action: "createAccountPayment",
      }),
    [accountPaymentFormConfig],
  )

  // Bills have no direct "pay" mutation: open the payment form pre-filled for the
  // supplier; the payment is then linked to the bill via the existing register flow.
  const openBillPayment = useCallback(
    (bill: { partnerId?: unknown; amountResidual?: number | null; name?: string | null }) =>
      setQuickActionForm({
        form: mergeFieldDefaultValues(accountPaymentFormConfig, {
          paymentType: "OutBound",
          partnerType: "Supplier",
          ...(bill.partnerId != null ? { partnerId: String(bill.partnerId) } : {}),
          ...(bill.amountResidual ? { amount: String(bill.amountResidual) } : {}),
          ...(bill.name ? { ref: String(bill.name) } : {}),
        }),
        action: "createAccountPayment",
      }),
    [accountPaymentFormConfig],
  )

  const paymentTermLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(newPaymentTermLineForm(t), "paymentTermId", paymentTermSelectOptions),
    [t, paymentTermSelectOptions],
  )

  const accountJournalCreateFormConfig = useMemo(() => newAccountJournalForm(t), [t])

  const addMoveLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(addAccountMoveLineForm(t), {
        moveId: draftMoveSelectOptions,
        accountId: accountSelectOptionsForMoveLine,
        partnerId: optionalPartnerSelectOptions,
      }),
    [t, draftMoveSelectOptions, accountSelectOptionsForMoveLine, optionalPartnerSelectOptions],
  )

  const reconcilePaymentInvoiceFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(reconcilePaymentInvoiceForm(t), {
        paymentMoveId: postedPaymentMoveSelectOptions,
        invoiceMoveId: openInvoiceMoveSelectOptions,
      }),
    [t, postedPaymentMoveSelectOptions, openInvoiceMoveSelectOptions],
  )

  const registerPaymentInvoicesFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(registerPaymentInvoicesForm(t), {
        invoiceIds: registerPaymentInvoiceOptions,
      }),
    [t, registerPaymentInvoiceOptions],
  )

  const newAnalyticAccountFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newAnalyticAccountForm(t), {
          currencyId: currencySelectOptions,
        }),
        { currencyId: String(defaultCurrencyId) },
      ),
    [t, currencySelectOptions, defaultCurrencyId],
  )

  const depreciationLineCreateFormConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(newDepreciationLineForm(t), {
      assetId:
        fixedAssetSelectOptions.length > 0
          ? fixedAssetSelectOptions
          : [{ value: "", label: t("accounting.entities.fixedAssets.emptyMessage"), disabled: true }],
      moveId: optionalMoveSelectOptions,
    })
    if (!selectedFixedAsset?.id) return base
    return mergeFieldDefaultValues(base, { assetId: String(selectedFixedAsset.id) })
  }, [t, fixedAssetSelectOptions, optionalMoveSelectOptions, selectedFixedAsset])

  const intercompanyRuleCreateFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newIntercompanyRuleForm(t), {
        sourceCompanyId: companySelectOptions,
        destinationCompanyId: companySelectOptions,
        journalId: [{ value: "", label: "—" }, ...journalRowsAsSelectOptions],
        accountId: [{ value: "", label: "—" }, ...accountSelectOptionsForMoveLine],
      }),
    [t, companySelectOptions, journalRowsAsSelectOptions, accountSelectOptionsForMoveLine],
  )

  const intercompanyTransactionCreateFormConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(newIntercompanyTransactionForm(t), {
      originDocumentId: intercompanyOriginDocumentOptions,
      destinationCompanyId: companySelectOptions,
      currencyId: currencySelectOptions,
    })
    return mergeFieldDefaultValues(base, {
      currencyId: defaultCurrencyId.toString(),
      originDocumentModel: intercompanyTxCreateModel,
    })
  }, [
    t,
    intercompanyOriginDocumentOptions,
    companySelectOptions,
    currencySelectOptions,
    defaultCurrencyId,
    intercompanyTxCreateModel,
  ])

  const intercompanyRuleEditFormConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(editIntercompanyRuleForm(t), {
      journalId: [{ value: "", label: "—" }, ...journalRowsAsSelectOptions],
      accountId: [{ value: "", label: "—" }, ...accountSelectOptionsForMoveLine],
    })
    if (!intercompanyRuleEdit) return base
    return mergeFieldDefaultValues(base, {
      name: String(intercompanyRuleEdit.name ?? ""),
      sequence: Number(intercompanyRuleEdit.sequence ?? 0),
      journalId:
        intercompanyRuleEdit.journalId != null ? String(intercompanyRuleEdit.journalId) : "",
      accountId:
        intercompanyRuleEdit.accountId != null ? String(intercompanyRuleEdit.accountId) : "",
      autoValidation: Boolean(intercompanyRuleEdit.autoValidation),
      autoGenerateInvoice: Boolean(intercompanyRuleEdit.autoGenerateInvoice),
      autoGenerateBill: Boolean(intercompanyRuleEdit.autoGenerateBill),
      isActive: Boolean(intercompanyRuleEdit.isActive),
      notes: intercompanyRuleEdit.notes != null ? String(intercompanyRuleEdit.notes) : "",
    })
  }, [intercompanyRuleEdit, t, journalRowsAsSelectOptions, accountSelectOptionsForMoveLine])

  const depreciationLinesEntityConfig = useMemo(() => depreciationLinesTableConfig(t), [t])

  const intercompanyTxErrorFormConfig = useMemo(() => markIntercompanyTransactionErrorForm(t), [t])

  const moveLineEditFormConfig = useMemo(() => {
    const base = editAccountMoveLineForm(t)
    if (!moveLineEdit) return base
    return mergeFieldDefaultValues(base, {
      name: String(moveLineEdit.name ?? ""),
      debit: Number(moveLineEdit.debit ?? 0),
      credit: Number(moveLineEdit.credit ?? 0),
    })
  }, [moveLineEdit, t])

  const journalEditFormConfig = useMemo(() => {
    const base = editAccountJournalForm(t)
    if (!journalEdit) return base
    return mergeFieldDefaultValues(base, {
      name: String(journalEdit.name ?? ""),
      code: String(journalEdit.code ?? ""),
      active: Boolean(journalEdit.active),
    })
  }, [journalEdit, t])

  const paymentTermLineEditFormConfig = useMemo(() => {
    const base = editPaymentTermLineForm(t)
    if (!paymentTermLineEdit) return base
    const valueRaw = paymentTermLineEdit.value
    const valueTag =
      valueRaw != null && typeof valueRaw === "object" && "tag" in valueRaw
        ? String((valueRaw as { tag: string }).tag)
        : String(valueRaw ?? "Balance")
    return mergeFieldDefaultValues(base, {
      value: valueTag,
      valueAmount: Number(paymentTermLineEdit.valueAmount ?? 0),
      days: Number(paymentTermLineEdit.days ?? 0),
      months: Number(paymentTermLineEdit.months ?? 0),
      sequence: Number(paymentTermLineEdit.sequence ?? 0),
      daysAfterEndOfMonth: Boolean(paymentTermLineEdit.daysAfterEndOfMonth),
    })
  }, [paymentTermLineEdit, t])

  const currencyRateFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newCurrencyRateForm(t), {
        fromCurrencyId: currencySelectOptions,
        toCurrencyId: currencySelectOptions,
      }),
    [t, currencySelectOptions],
  )

  const analyticLineFormConfig = useMemo(
    () => mergeSelectOptionsByFieldName(newAnalyticLineForm(t), "accountId", analyticAccountFieldOptions),
    [t, analyticAccountFieldOptions],
  )

  const analyticDistFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(
        newAnalyticDistributionModelForm(t),
        "analyticAccountId",
        analyticAccountFieldOptions,
      ),
    [t, analyticAccountFieldOptions],
  )

  const fiscalSetupFormConfig = useMemo((): FormConfig => {
    const year = new Date().getFullYear()
    return {
      id: "fiscal-setup-wizard",
      title: t("accounting.fiscalSetup.title"),
      description: t("accounting.fiscalSetup.description"),
      submitLabel: t("accounting.fiscalSetup.submit"),
      sections: [
        {
          id: "setup",
          fields: [
            {
              id: "fiscalYearName",
              name: "fiscalYearName",
              label: t("accounting.fiscalSetup.fields.name"),
              type: "text",
              required: true,
              defaultValue: String(year),
            },
            {
              id: "dateFrom",
              name: "dateFrom",
              label: t("accounting.fiscalSetup.fields.dateFrom"),
              type: "date",
              required: true,
              defaultValue: `${year}-01-01`,
            },
            {
              id: "dateTo",
              name: "dateTo",
              label: t("accounting.fiscalSetup.fields.dateTo"),
              type: "date",
              required: true,
              defaultValue: `${year}-12-31`,
            },
            {
              id: "openFirstPeriod",
              name: "openFirstPeriod",
              label: t("accounting.fiscalSetup.fields.openFirstPeriod"),
              type: "checkbox",
              defaultValue: true,
            },
          ],
        },
      ],
    }
  }, [t])

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    const titleKey: Record<AccountingCsvImportKind, string> = {
      account: "accounting.csvImport.accountsTitle",
      accountMove: "accounting.csvImport.movesTitle",
      outstandingDocuments: "accounting.csvImport.outstandingDocumentsTitle",
      historicalDocumentsForPaymentReplay:
        "accounting.csvImport.historicalDocumentsForPaymentReplayTitle",
      accountMoveLine: "accounting.csvImport.moveLinesTitle",
      tax: "accounting.csvImport.taxTitle",
      budget: "accounting.csvImport.budgetTitle",
      budgetLine: "accounting.csvImport.budgetLineTitle",
      analytic: "accounting.csvImport.analyticTitle",
    }
    return csvImportForm(
      t,
      t(titleKey[csvKind]),
      csvKind === "accountMove"
        ? t("accounting.csvImport.movesBundleDescription")
        : csvKind === "outstandingDocuments"
          ? t("accounting.csvImport.outstandingDocumentsDescription")
          : csvKind === "historicalDocumentsForPaymentReplay"
            ? t("accounting.csvImport.historicalDocumentsForPaymentReplayDescription")
            : undefined,
    )
  }, [csvKind, t])


  return {
    accountPeriodCreateFormConfig,
    journalEntryFormConfig,
    creditNoteFormConfig,
    accountPaymentFormConfig,
    openCreateAccountPayment,
    openBillPayment,
    paymentTermLineFormConfig,
    accountJournalCreateFormConfig,
    addMoveLineFormConfig,
    reconcilePaymentInvoiceFormConfig,
    registerPaymentInvoicesFormConfig,
    newAnalyticAccountFormConfig,
    depreciationLineCreateFormConfig,
    intercompanyRuleCreateFormConfig,
    intercompanyTransactionCreateFormConfig,
    intercompanyRuleEditFormConfig,
    depreciationLinesEntityConfig,
    intercompanyTxErrorFormConfig,
    moveLineEditFormConfig,
    journalEditFormConfig,
    paymentTermLineEditFormConfig,
    currencyRateFormConfig,
    analyticLineFormConfig,
    analyticDistFormConfig,
    fiscalSetupFormConfig,
    csvFormConfig,
  }
}

export type AccountingFormConfigsBundle = ReturnType<typeof useAccountingFormConfigs>
