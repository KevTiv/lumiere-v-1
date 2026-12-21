"use client"

import type { FormValues } from "@lumiere/ui/lib/form-types"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { FormModal, type FormConfig } from "@lumiere/ui"
import {
  toUpdateIntercompanyRuleParams,
  intercompanyRuleUpdateParamsToJson,
  toUpdateAccountMoveLineParams,
  updateAccountMoveLineParamsToJson,
} from "@/lib/accounting-create-params"
import { optionalTrimmedString as optionalText } from "@lumiere/erp-shared/form-coercion"
import type { UpdateAccountJournalParams } from "@lumiere/stdb/types"
import { Button } from "@lumiere/ui/components/button"
import type React from "react"
import { paymentTermValueTag } from "./accounting-helpers"
import type { AccountingActionsBundle } from "./use-accounting-actions"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingFormConfigsBundle } from "./use-accounting-form-configs"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { ReconciliationAndEditFormsBundle } from "./use-reconciliation-and-edit-forms"

export interface AccountingRowEditModalsProps {
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  renderAccountingAuthoringPreview: (values: FormValues, form: FormConfig) => React.ReactNode
  mutations: AccountingMutationsBundle
  formConfigs: AccountingFormConfigsBundle
  reconEditForms: ReconciliationAndEditFormsBundle
  actions: AccountingActionsBundle
  ui: AccountingDialogState
}

export function AccountingRowEditModals({
  confirmDialog,
  renderAccountingAuthoringPreview,
  mutations,
  formConfigs,
  reconEditForms,
  actions,
  ui,
}: AccountingRowEditModalsProps) {
  const { t } = useTranslation()
  const {
    updateAccountJournal, updatePaymentTermLine, updateIntercompanyRule,
    errorIntercompanyTransaction, updateAccountMoveLine,
    deleteAnalyticLine, deleteReconciliationWidget,
  } = mutations
  const {
    journalEditFormConfig, paymentTermLineEditFormConfig, depreciationLineCreateFormConfig,
    intercompanyRuleEditFormConfig, intercompanyTxErrorFormConfig,
    intercompanyTransactionCreateFormConfig, moveLineEditFormConfig,
  } = formConfigs
  const {
    fiscalYearEditFormConfig, accountPeriodEditFormConfig,
    analyticAccountEditFormConfig, analyticLineEditFormConfig, analyticDistEditFormConfig,
    reconciliationWidgetEditFormConfig,
    onSubmitFiscalYearEdit, onSubmitAccountPeriodEdit,
    onSubmitAnalyticAccountEdit, onSubmitAnalyticLineEdit, onSubmitAnalyticDistEdit,
    onSubmitReconciliationWidgetEdit,
  } = reconEditForms
  const { handleFormSubmit } = actions
  const {
    fiscalYearEdit, setFiscalYearEdit,
    accountPeriodEdit, setAccountPeriodEdit,
    journalEdit, setJournalEdit,
    paymentTermLineEdit, setPaymentTermLineEdit,
    selectedFixedAsset,
    depreciationLineCreateOpen, setDepreciationLineCreateOpen,
    intercompanyRuleEdit, setIntercompanyRuleEdit,
    intercompanyTxError, setIntercompanyTxError,
    intercompanyTxCreateOpen, setIntercompanyTxCreateOpen,
    intercompanyTxCreateModel, setIntercompanyTxCreateModel,
    moveLineEdit, setMoveLineEdit,
    analyticAccountEdit, setAnalyticAccountEdit,
    analyticLineEdit, setAnalyticLineEdit,
    analyticDistEdit, setAnalyticDistEdit,
    reconciliationWidgetEdit, setReconciliationWidgetEdit,
  } = ui

  return (
    <>
      <FormModal
        key={fiscalYearEdit ? `fy-${String(fiscalYearEdit.id)}` : "fy-closed"}
        open={!!fiscalYearEdit}
        onOpenChange={(open) => {
          if (!open) setFiscalYearEdit(null)
        }}
        config={fiscalYearEditFormConfig}
        onSubmit={onSubmitFiscalYearEdit}
      />

      <FormModal
        key={accountPeriodEdit ? `ap-${String(accountPeriodEdit.id)}` : "ap-closed"}
        open={!!accountPeriodEdit}
        onOpenChange={(open) => {
          if (!open) setAccountPeriodEdit(null)
        }}
        config={accountPeriodEditFormConfig}
        onSubmit={onSubmitAccountPeriodEdit}
      />

      <FormModal
        key={journalEdit ? `journal-${String(journalEdit.id)}` : "journal-closed"}
        open={!!journalEdit}
        onOpenChange={(open) => {
          if (!open) setJournalEdit(null)
        }}
        config={journalEditFormConfig}
        onSubmit={async (formData) => {
          if (!journalEdit?.id) return
          const params: Partial<UpdateAccountJournalParams> = {}
          const name = optionalText(formData.name)
          const code = optionalText(formData.code)
          if (name) params.name = name
          if (code) params.code = code
          if (formData.active !== undefined) params.active = Boolean(formData.active)
          if (Object.keys(params).length === 0) return
          await updateAccountJournal.mutateAsync({
            journalId: BigInt(String(journalEdit.id)),
            params: params as UpdateAccountJournalParams,
          })
          setJournalEdit(null)
        }}
      />

      <FormModal
        key={paymentTermLineEdit ? `ptl-${String(paymentTermLineEdit.id)}` : "ptl-closed"}
        open={!!paymentTermLineEdit}
        onOpenChange={(open) => {
          if (!open) setPaymentTermLineEdit(null)
        }}
        config={paymentTermLineEditFormConfig}
        renderPreview={(values) => renderAccountingAuthoringPreview(values, paymentTermLineEditFormConfig)}
        onSubmit={async (formData) => {
          if (!paymentTermLineEdit?.id) return
          await updatePaymentTermLine.mutateAsync({
            lineId: BigInt(String(paymentTermLineEdit.id)),
            value: paymentTermValueTag(formData.value),
            valueAmount: Number(formData.valueAmount ?? 0),
            days: Math.trunc(Number(formData.days ?? 0)),
            months: Math.trunc(Number(formData.months ?? 0)),
            daysAfterEndOfMonth:
              formData.daysAfterEndOfMonth === undefined
                ? null
                : Boolean(formData.daysAfterEndOfMonth),
            sequence: Math.trunc(Number(formData.sequence ?? 0)),
          })
          setPaymentTermLineEdit(null)
        }}
      />

      <FormModal
        key={depreciationLineCreateOpen ? `dep-line-${String(selectedFixedAsset?.id ?? "new")}` : "dep-line-closed"}
        open={depreciationLineCreateOpen}
        onOpenChange={(open) => {
          if (!open) setDepreciationLineCreateOpen(false)
        }}
        config={depreciationLineCreateFormConfig}
        onSubmit={async (formData) => {
          await handleFormSubmit("fixed-assets", "createDepreciationLine", formData)
          setDepreciationLineCreateOpen(false)
        }}
      />

      <FormModal
        key={intercompanyRuleEdit ? `ic-rule-${String(intercompanyRuleEdit.id)}` : "ic-rule-closed"}
        open={!!intercompanyRuleEdit}
        onOpenChange={(open) => {
          if (!open) setIntercompanyRuleEdit(null)
        }}
        config={intercompanyRuleEditFormConfig}
        onSubmit={async (formData) => {
          if (!intercompanyRuleEdit?.id) return
          await updateIntercompanyRule.mutateAsync({
            ruleId: BigInt(String(intercompanyRuleEdit.id)),
            params: intercompanyRuleUpdateParamsToJson(toUpdateIntercompanyRuleParams(formData)),
          })
          setIntercompanyRuleEdit(null)
        }}
      />

      <FormModal
        key={intercompanyTxError ? `ic-tx-err-${String(intercompanyTxError.id)}` : "ic-tx-err-closed"}
        open={!!intercompanyTxError}
        onOpenChange={(open) => {
          if (!open) setIntercompanyTxError(null)
        }}
        config={intercompanyTxErrorFormConfig}
        onSubmit={async (formData) => {
          if (!intercompanyTxError?.id) return
          const errorMessage = String(formData.errorMessage ?? "").trim()
          if (!errorMessage) return
          await errorIntercompanyTransaction.mutateAsync({
            transactionId: BigInt(String(intercompanyTxError.id)),
            errorMessage,
          })
          setIntercompanyTxError(null)
        }}
      />

      <FormModal
        key={
          intercompanyTxCreateOpen
            ? `ic-tx-create-${intercompanyTxCreateModel}`
            : "ic-tx-create-closed"
        }
        open={intercompanyTxCreateOpen}
        onOpenChange={(open) => {
          if (!open) {
            setIntercompanyTxCreateOpen(false)
            setIntercompanyTxCreateModel("account.move")
          }
        }}
        config={intercompanyTransactionCreateFormConfig}
        onValuesChange={(values) => {
          const model = String(values.originDocumentModel ?? "account.move")
          if (model !== intercompanyTxCreateModel) setIntercompanyTxCreateModel(model)
        }}
        onSubmit={async (formData) => {
          await handleFormSubmit("intercompany-transactions", "createIntercompanyTransaction", formData)
          setIntercompanyTxCreateOpen(false)
          setIntercompanyTxCreateModel("account.move")
        }}
      />

      <FormModal
        key={moveLineEdit ? `move-line-${String(moveLineEdit.id)}` : "move-line-closed"}
        open={!!moveLineEdit}
        onOpenChange={(open) => {
          if (!open) setMoveLineEdit(null)
        }}
        config={moveLineEditFormConfig}
        onSubmit={async (formData) => {
          if (!moveLineEdit?.id) return
          await updateAccountMoveLine.mutateAsync({
            lineId: BigInt(String(moveLineEdit.id)),
            params: updateAccountMoveLineParamsToJson(toUpdateAccountMoveLineParams(formData)),
          })
          setMoveLineEdit(null)
        }}
      />

      <FormModal
        key={analyticAccountEdit ? `acc-${String(analyticAccountEdit.id)}` : "acc-closed"}
        open={!!analyticAccountEdit}
        onOpenChange={(open) => {
          if (!open) setAnalyticAccountEdit(null)
        }}
        config={analyticAccountEditFormConfig}
        onSubmit={onSubmitAnalyticAccountEdit}
      />

      <FormModal
        key={analyticLineEdit ? `line-${String(analyticLineEdit.id)}` : "line-closed"}
        open={!!analyticLineEdit}
        onOpenChange={(open) => {
          if (!open) setAnalyticLineEdit(null)
        }}
        config={analyticLineEditFormConfig}
        onSubmit={onSubmitAnalyticLineEdit}
        formLeadingActions={
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={!analyticLineEdit?.id || deleteAnalyticLine.isPending}
            onClick={async () => {
              if (!analyticLineEdit?.id) return
              if (!(await confirmDialog({ description: `${t("common.delete")}?` }))) return
              await deleteAnalyticLine.mutateAsync(BigInt(String(analyticLineEdit.id)))
              setAnalyticLineEdit(null)
            }}
          >
            {t("common.delete")}
          </Button>
        }
      />

      <FormModal
        key={analyticDistEdit ? `dist-${String(analyticDistEdit.id)}` : "dist-closed"}
        open={!!analyticDistEdit}
        onOpenChange={(open) => {
          if (!open) setAnalyticDistEdit(null)
        }}
        config={analyticDistEditFormConfig}
        onSubmit={onSubmitAnalyticDistEdit}
      />

      <FormModal
        key={reconciliationWidgetEdit ? `rw-${String(reconciliationWidgetEdit.id)}` : "rw-closed"}
        open={!!reconciliationWidgetEdit}
        onOpenChange={(open) => {
          if (!open) setReconciliationWidgetEdit(null)
        }}
        config={reconciliationWidgetEditFormConfig}
        onSubmit={onSubmitReconciliationWidgetEdit}
        formLeadingActions={
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={!reconciliationWidgetEdit?.id || deleteReconciliationWidget.isPending}
            onClick={async () => {
              if (!reconciliationWidgetEdit?.id) return
              if (!(await confirmDialog({ description: `${t("common.delete")}?` }))) return
              await deleteReconciliationWidget.mutateAsync(BigInt(String(reconciliationWidgetEdit.id)))
              setReconciliationWidgetEdit(null)
            }}
          >
            {t("common.delete")}
          </Button>
        }
      />


    </>
  )
}
