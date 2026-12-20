"use client"

import type { FormValues } from "@lumiere/ui/lib/form-types"
import {
  reconciliationAccountChoices,
  reconciliationPartnerChoices,
  reconciliationSelectionIssue,
  type ReconciliationSelectionIssue,
} from "@lumiere/ui/lib/reconciliation-widget-choices"
import { useCallback, useMemo } from "react"
import { canUseModuleData } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import {
  editFiscalYearForm,
  editAccountPeriodForm,
  newBankStatementLineForm,
  editBankStatementLineForm,
  newReconciliationWidgetForm,
  editReconciliationWidgetForm,
  editAnalyticAccountForm,
  editAnalyticLineForm,
  editAnalyticDistributionModelForm,
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
} from "@lumiere/ui"
import {
  analyticParamsToJson,
  toUpdateAnalyticAccountParams,
  toUpdateAnalyticLineParams,
  toUpdateAnalyticDistributionModelParams,
  toCreateAccountBankStatementLineParams,
  toUpdateAccountBankStatementLineParams,
  bankStatementLineParamsToJson,
  bankStatementTimestampToDateInput,
  toUpdateAccountReconciliationWidgetParams,
  fiscalYearRowToFormDefaults,
  toUpdateFiscalYearParams,
  accountPeriodRowToFormDefaults,
  toUpdateAccountPeriodParams,
} from "@/lib/accounting-create-params"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseReconciliationAndEditFormsParams {
  orgId: bigint
  operatingCompanyId: bigint
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  ui: AccountingDialogState
}

export function useReconciliationAndEditForms({
  orgId,
  operatingCompanyId,
  data,
  mutations,
  options,
  ui,
}: UseReconciliationAndEditFormsParams) {
  const { t } = useTranslation()
  const {
    accounts, accountsRead, accountMoveLines, accountMoveLinesRead,
    contacts, contactsRead, reconciliationWidgets, reconciliationWidgetsRead,
  } = data
  const {
    updateAnalyticAccount, setAnalyticAccountActive, updateAnalyticLine,
    updateAnalyticDistributionModel, createBankStatementLine, updateBankStatementLine,
    updateReconciliationWidget, updateFiscalYear, updateAccountPeriod,
  } = mutations
  const { defaultCurrencyId, optionalPartnerSelectOptions } = options
  const {
    analyticAccountEdit, setAnalyticAccountEdit,
    analyticLineEdit, setAnalyticLineEdit,
    analyticDistEdit, setAnalyticDistEdit,
    fiscalYearEdit, setFiscalYearEdit,
    accountPeriodEdit, setAccountPeriodEdit,
    bankStatementDetail,
    bankLineEdit, setBankLineEdit,
    setBankLineCreateOpen,
    reconciliationWidgetEdit, setReconciliationWidgetEdit,
  } = ui

  const analyticAccountEditFormConfig = useMemo(() => {
    const base = editAnalyticAccountForm(t)
    if (!analyticAccountEdit) return base
    return mergeFieldDefaultValues(base, {
      accountId: String(analyticAccountEdit.id ?? ""),
      name: String(analyticAccountEdit.name ?? ""),
      code: analyticAccountEdit.code != null ? String(analyticAccountEdit.code) : "",
      isRequiredInMoveLines: Boolean(analyticAccountEdit.isRequiredInMoveLines),
      active: Boolean(analyticAccountEdit.active),
    })
  }, [analyticAccountEdit, t])

  const analyticLineEditFormConfig = useMemo(() => {
    const base = editAnalyticLineForm(t)
    if (!analyticLineEdit) return base
    return mergeFieldDefaultValues(base, {
      lineId: String(analyticLineEdit.id ?? ""),
      name: String(analyticLineEdit.name ?? ""),
      amount: Number(analyticLineEdit.amount ?? 0),
    })
  }, [analyticLineEdit, t])

  const analyticDistEditFormConfig = useMemo(() => {
    const base = editAnalyticDistributionModelForm(t)
    if (!analyticDistEdit) return base
    return mergeFieldDefaultValues(base, {
      modelId: String(analyticDistEdit.id ?? ""),
      name:
        analyticDistEdit.name != null && String(analyticDistEdit.name).trim() !== ""
          ? String(analyticDistEdit.name)
          : "",
      analyticDistribution: String(analyticDistEdit.analyticDistribution ?? "[]"),
      isActive: Boolean(analyticDistEdit.isActive),
    })
  }, [analyticDistEdit, t])

  const fiscalYearEditFormConfig = useMemo(() => {
    const base = editFiscalYearForm(t)
    if (!fiscalYearEdit) return base
    return mergeFieldDefaultValues(base, fiscalYearRowToFormDefaults(fiscalYearEdit))
  }, [fiscalYearEdit, t])

  const accountPeriodEditFormConfig = useMemo(() => {
    const base = editAccountPeriodForm(t)
    if (!accountPeriodEdit) return base
    return mergeFieldDefaultValues(base, accountPeriodRowToFormDefaults(accountPeriodEdit))
  }, [accountPeriodEdit, t])

  const newBankStatementLineFormConfig = useMemo(() => {
    const base = !bankStatementDetail?.id
      ? newBankStatementLineForm(t, { statementId: "", defaultCurrencyId: defaultCurrencyId.toString() })
      : newBankStatementLineForm(t, {
          statementId: String(bankStatementDetail.id),
          defaultCurrencyId:
            bankStatementDetail.currencyId != null
              ? String(bankStatementDetail.currencyId)
              : defaultCurrencyId.toString(),
        })
    return mergeSelectOptionsForFields(base, {
      partnerId: optionalPartnerSelectOptions,
    })
  }, [bankStatementDetail, defaultCurrencyId, t, optionalPartnerSelectOptions])

  const reconciliationSelectionContext = useMemo(() => ({
    organizationId: String(orgId),
    companyId: String(operatingCompanyId),
    accounts,
    partners: contacts,
    lines: accountMoveLines,
    ready: canUseModuleData(accountsRead.state) && canUseModuleData(contactsRead.state) && canUseModuleData(accountMoveLinesRead.state),
  }), [orgId, operatingCompanyId, accounts, contacts, accountMoveLines, accountsRead.state, contactsRead.state, accountMoveLinesRead.state])

  const reconciliationAccountOptions = useMemo(() => {
    const choices = reconciliationAccountChoices(accounts, reconciliationSelectionContext)
    return choices.length > 0 ? choices : [{ value: "", label: t("common.noData"), disabled: true }]
  }, [accounts, reconciliationSelectionContext, t])
  const reconciliationPartnerOptions = useMemo(() => [
    { value: "", label: t("accounting.forms.reconciliationWidget.picker.anyPartner", { defaultValue: "Any partner" }) },
    ...reconciliationPartnerChoices(contacts, reconciliationSelectionContext),
  ], [contacts, reconciliationSelectionContext, t])

  const reconciliationSelectionMessage = useCallback((issue: ReconciliationSelectionIssue) => {
    switch (issue) {
      case "loading": return t("accounting.forms.reconciliationWidget.picker.loading", { defaultValue: "Journal item choices are unavailable until the company data is loaded." })
      case "account": return t("accounting.forms.reconciliationWidget.picker.invalidAccount", { defaultValue: "Choose an available account from the current company." })
      case "partner": return t("accounting.forms.reconciliationWidget.picker.invalidPartner", { defaultValue: "Choose an available partner from the current company, or choose Any partner." })
      case "lines": return t("accounting.forms.reconciliationWidget.picker.invalidLines", { defaultValue: "Choose at least one available journal item." })
      case "staleLines": return t("accounting.forms.reconciliationWidget.picker.staleLines", { defaultValue: "Some selected journal items no longer match the account, partner, or current company. Remove them or restore the matching selection before saving." })
      case "mode": return t("accounting.forms.reconciliationWidget.picker.invalidMode", { defaultValue: "Choose a listed reconciliation mode." })
    }
  }, [t])

  const reconciliationWidgetCreateFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newReconciliationWidgetForm(t), {
        accountId: reconciliationAccountOptions,
        partnerId: reconciliationPartnerOptions,
      }),
    [t, reconciliationAccountOptions, reconciliationPartnerOptions],
  )

  const reconciliationWidgetEditFormConfig = useMemo(() => {
    const empty: Parameters<typeof editReconciliationWidgetForm>[1] = {
      widgetId: "",
      accountId: "",
      partnerId: "",
      mode: "bank",
      moveLineIds: [],
      toCheck: false,
    }
    if (!reconciliationWidgetEdit) {
      return mergeSelectOptionsForFields(editReconciliationWidgetForm(t, empty), {
        accountId: reconciliationAccountOptions,
        partnerId: reconciliationPartnerOptions,
      })
    }
    const ml = reconciliationWidgetEdit.moveLineIds
    const moveLineIds = Array.isArray(ml) ? ml.map((x) => String(x)) : []
    const accountId = String(reconciliationWidgetEdit.accountId ?? "")
    const partnerId = String(reconciliationWidgetEdit.partnerId ?? "")
    const retainUnavailable = (options: Array<{ value: string; label: string; disabled?: boolean }>, selected: string) =>
      selected && !options.some((option) => option.value === selected)
        ? [...options, { value: selected, label: t("accounting.forms.reconciliationWidget.picker.unavailableRecord", { defaultValue: "Unavailable record #{{id}}", id: selected }), disabled: true }]
        : options
    return mergeSelectOptionsForFields(
      editReconciliationWidgetForm(t, {
        widgetId: String(reconciliationWidgetEdit.id ?? ""),
        accountId,
        partnerId,
        mode: String(reconciliationWidgetEdit.mode ?? "bank"),
        moveLineIds,
        toCheck: Boolean(reconciliationWidgetEdit.toCheck),
      }),
      {
        accountId: retainUnavailable(reconciliationAccountOptions, accountId),
        partnerId: retainUnavailable(reconciliationPartnerOptions, partnerId),
      },
    )
  }, [reconciliationWidgetEdit, t, reconciliationAccountOptions, reconciliationPartnerOptions])

  const editBankStatementLineFormConfig = useMemo(() => {
    const empty = {
      lineId: "",
      date: "",
      amount: 0,
      amountCurrency: 0,
      accountNumber: "",
      transactionType: "",
    }
    if (!bankLineEdit) return editBankStatementLineForm(t, empty)
    return editBankStatementLineForm(t, {
      lineId: String(bankLineEdit.id ?? ""),
      date: bankStatementTimestampToDateInput(bankLineEdit.date),
      amount: Number(bankLineEdit.amount ?? 0),
      amountCurrency: Number(bankLineEdit.amountCurrency ?? bankLineEdit.amount ?? 0),
      accountNumber: bankLineEdit.accountNumber != null ? String(bankLineEdit.accountNumber) : "",
      transactionType: bankLineEdit.transactionType != null ? String(bankLineEdit.transactionType) : "",
    })
  }, [bankLineEdit, t])

  const onSubmitAnalyticAccountEdit = useCallback(
    async (formData: Record<string, unknown>) => {
      const idRaw = formData.accountId
      if (idRaw === "" || idRaw == null) return
      const id = BigInt(String(idRaw))
      const prevActive = analyticAccountEdit?.active === true
      const nextActive = Boolean(formData.active)
      const params = toUpdateAnalyticAccountParams(
        {
          name: formData.name,
          code: formData.code,
          isRequiredInMoveLines: formData.isRequiredInMoveLines,
        },
        operatingCompanyId,
      )
      await updateAnalyticAccount.mutateAsync({
        accountId: id,
        params: analyticParamsToJson(params, "UpdateAnalyticAccountParams"),
      })
      if (nextActive !== prevActive) {
        await setAnalyticAccountActive.mutateAsync({ accountId: id, active: nextActive })
      }
      setAnalyticAccountEdit(null)
    },
    [analyticAccountEdit, operatingCompanyId, updateAnalyticAccount, setAnalyticAccountActive],
  )

  const onSubmitAnalyticLineEdit = useCallback(
    async (formData: Record<string, unknown>) => {
      const lineIdRaw = formData.lineId
      if (lineIdRaw === "" || lineIdRaw == null) return
      const id = BigInt(String(lineIdRaw))
      const params = toUpdateAnalyticLineParams({
        ...formData,
        unitAmount: formData.unitAmount ?? formData.amount,
      })
      // This editor has no tag picker. Ignore tags retained by an older browser draft.
      delete params.tagIds
      await updateAnalyticLine.mutateAsync({
        lineId: id,
        params: analyticParamsToJson(params, "UpdateAnalyticLineParams"),
      })
      setAnalyticLineEdit(null)
    },
    [updateAnalyticLine],
  )

  const onSubmitAnalyticDistEdit = useCallback(
    async (formData: Record<string, unknown>) => {
      const modelIdRaw = formData.modelId
      if (modelIdRaw === "" || modelIdRaw == null) return
      const id = BigInt(String(modelIdRaw))
      const params = toUpdateAnalyticDistributionModelParams(
        {
          name: formData.name,
          analyticDistribution: formData.analyticDistribution,
          isActive: formData.isActive,
        },
        operatingCompanyId,
      )
      await updateAnalyticDistributionModel.mutateAsync({
        modelId: id,
        params: analyticParamsToJson(params, "UpdateAnalyticDistributionModelParams"),
      })
      setAnalyticDistEdit(null)
    },
    [operatingCompanyId, updateAnalyticDistributionModel],
  )

  const onSubmitNewBankStatementLine = useCallback(
    async (formData: Record<string, unknown>) => {
      const sidRaw = formData.statementId
      if (sidRaw === "" || sidRaw == null) return
      const params = toCreateAccountBankStatementLineParams(formData)
      if (!params) return
      await createBankStatementLine.mutateAsync({
        statementId: BigInt(String(sidRaw)),
        params: bankStatementLineParamsToJson(params),
      })
      setBankLineCreateOpen(false)
    },
    [createBankStatementLine],
  )

  const onSubmitEditBankStatementLine = useCallback(
    async (formData: Record<string, unknown>) => {
      const lineIdRaw = formData.lineId
      if (lineIdRaw === "" || lineIdRaw == null) return
      const params = toUpdateAccountBankStatementLineParams(formData)
      await updateBankStatementLine.mutateAsync({
        lineId: BigInt(String(lineIdRaw)),
        params,
      })
      setBankLineEdit(null)
    },
    [updateBankStatementLine],
  )

  const onSubmitReconciliationWidgetEdit = useCallback(
    async (formData: FormValues) => {
      const wid = formData.widgetId
      if (wid === "" || wid == null) return
      const matches = reconciliationWidgets.filter((widget) => String(widget.id) === String(wid)
        && String(widget.organizationId) === String(orgId) && String(widget.companyId) === String(operatingCompanyId))
      if (!canUseModuleData(reconciliationWidgetsRead.state) || matches.length !== 1) {
        throw new Error(t("accounting.forms.reconciliationWidget.picker.staleWidget", { defaultValue: "This reconciliation widget is no longer available in the current company. Close the form and refresh the list." }))
      }
      const issue = reconciliationSelectionIssue(formData, { ...reconciliationSelectionContext, existingMode: String(matches[0].mode ?? "bank"), allowEmpty: true })
      if (issue) throw new Error(reconciliationSelectionMessage(issue))
      const params = toUpdateAccountReconciliationWidgetParams(formData)
      if (!params) return
      await updateReconciliationWidget.mutateAsync({
        widgetId: BigInt(String(wid)),
        params,
      })
      setReconciliationWidgetEdit(null)
    },
    [updateReconciliationWidget, reconciliationWidgets, reconciliationWidgetsRead.state, orgId, operatingCompanyId, reconciliationSelectionContext, reconciliationSelectionMessage, t],
  )

  const onSubmitFiscalYearEdit = useCallback(
    async (formData: Record<string, unknown>) => {
      const id = formData.fiscalYearId
      if (id == null || String(id).trim() === "") return
      const params = toUpdateFiscalYearParams(formData)
      await updateFiscalYear.mutateAsync({
        fiscalYearId: BigInt(String(id)),
        params,
      })
      setFiscalYearEdit(null)
    },
    [updateFiscalYear],
  )

  const onSubmitAccountPeriodEdit = useCallback(
    async (formData: Record<string, unknown>) => {
      const id = formData.accountPeriodId
      if (id == null || String(id).trim() === "") return
      const params = toUpdateAccountPeriodParams(formData)
      await updateAccountPeriod.mutateAsync({
        periodId: BigInt(String(id)),
        params,
      })
      setAccountPeriodEdit(null)
    },
    [updateAccountPeriod],
  )


  return {
    analyticAccountEditFormConfig,
    analyticLineEditFormConfig,
    analyticDistEditFormConfig,
    fiscalYearEditFormConfig,
    accountPeriodEditFormConfig,
    newBankStatementLineFormConfig,
    reconciliationSelectionContext,
    reconciliationAccountOptions,
    reconciliationPartnerOptions,
    reconciliationSelectionMessage,
    reconciliationWidgetCreateFormConfig,
    reconciliationWidgetEditFormConfig,
    editBankStatementLineFormConfig,
    onSubmitAnalyticAccountEdit,
    onSubmitAnalyticLineEdit,
    onSubmitAnalyticDistEdit,
    onSubmitNewBankStatementLine,
    onSubmitEditBankStatementLine,
    onSubmitReconciliationWidgetEdit,
    onSubmitFiscalYearEdit,
    onSubmitAccountPeriodEdit,
  }
}

export type ReconciliationAndEditFormsBundle = ReturnType<typeof useReconciliationAndEditForms>
