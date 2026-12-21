"use client"

import { useTaxDeadlineAdministration } from "./use-tax-deadline-administration"
import { useTaxGroupAdministration } from "./use-tax-group-administration"
import { useTaxJurisdictionAdministration } from "./use-tax-jurisdiction-administration"
import { useTaxScheduleAdministration } from "./use-tax-schedule-administration"
import { useCallback, useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  useRBAC,
  fiscalYearsTableConfig,
  accountPeriodsTableConfig,
  type EntityAction,
  type EntityTableConfig,
  type EntityViewConfig,
  useFormDialog,
  type AccountAccount,
} from "@lumiere/ui"
import {
  toUpdateAccountTaxParams,
  updateAccountTaxParamsForWire,
  accountPeriodStateTag,
  canEditAccountPeriod,
} from "@/lib/accounting-create-params"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { canPresentFiscalYearAction, variantTag } from "@lumiere/erp-workflows"
import { accountIsDeprecated, deprecateAccountParams } from "../account-deprecation"
import { ACCOUNT_INTERNAL_TYPES, accountEditDefaults, toAccountUpdateParams } from "../account-edit"
import { copyAsRecord } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseTaxAndFiscalConfigsParams {
  organizationId: number
  operatingCompanyId: bigint
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  askForm: ReturnType<typeof useFormDialog>["askForm"]
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  runTaxCommand: (title: string, work: () => Promise<unknown>) => Promise<void>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  ui: AccountingDialogState
}

export function useTaxAndFiscalConfigs({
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
}: UseTaxAndFiscalConfigsParams) {
  const { t } = useTranslation()
  const {
    accounts, taxes, taxDeadlines, taxGroups, taxJurisdictions, taxSchedules,
  } = data
  const {
    openFiscalYear, closeFiscalYear, deleteFiscalYear,
    openAccountPeriod, closeAccountPeriod, deleteAccountPeriod,
    updateTax, deprecateAccount, updateAccount,
  } = mutations
  const { companySelectOptions } = options
  const {
    setFiscalSetupOpen, setFiscalSetupError, setFiscalYearEdit, setAccountPeriodEdit,
  } = ui

  const fiscalYearsEntityConfig = useMemo((): EntityViewConfig => {
    const base = fiscalYearsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "fy-setup-wizard",
            label: t("accounting.entities.fiscalYears.actions.setupCalendar"),
            onClick: () => {
              setFiscalSetupError(null)
              setFiscalSetupOpen(true)
            },
          },
          {
            id: "fy-open",
            label: t("accounting.entities.fiscalYears.actions.openSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => canPresentFiscalYearAction(row, "open")),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fiscalYears.actions.openSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (canPresentFiscalYearAction(r, "open")) {
                  await openFiscalYear.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "fy-close",
            label: t("accounting.entities.fiscalYears.actions.closeSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => canPresentFiscalYearAction(row, "close")),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fiscalYears.actions.closeSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (canPresentFiscalYearAction(r, "close")) {
                  await closeFiscalYear.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "fy-delete",
            label: t("accounting.entities.fiscalYears.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some((row) => canPresentFiscalYearAction(row, "delete")),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fiscalYears.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (canPresentFiscalYearAction(r, "delete")) {
                  await deleteFiscalYear.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
        ],
      },
    }
  }, [t, openFiscalYear, closeFiscalYear, deleteFiscalYear])

  const { taxDeadlineRows, taxDeadlineRecordSheet, taxDeadlinesEntityConfig } = useTaxDeadlineAdministration({ organizationId, taxDeadlines, companySelectOptions, askForm, runTaxCommand })
  const { taxGroupRows, taxGroupsEntityConfig } = useTaxGroupAdministration({ organizationId, operatingCompanyId, accounts, taxGroups, companySelectOptions, askForm, runTaxCommand })
  const { taxJurisdictionRows, taxJurisdictionsEntityConfig } = useTaxJurisdictionAdministration({ organizationId, taxJurisdictions, askForm, runTaxCommand })
  const { taxScheduleRows, taxSchedulesEntityConfig } = useTaxScheduleAdministration({ organizationId, operatingCompanyId, taxes, taxJurisdictions, taxSchedules, companySelectOptions, askForm, runTaxCommand })


  const editTaxAction = useMemo((): EntityAction => {
    const label = t("accounting.taxes.actions.edit", { defaultValue: "Edit tax" })
    return {
      id: "tax-edit",
      label,
      requiresSelection: true,
      permission: { resource: "account_tax", action: "write" },
      onClick: async (rows) => {
        const row = rows[0]
        if (!row) return
        const values = await askForm({
          title: label,
          fields: [
            { id: "name", name: "name", label: t("accounting.forms.newTax.fields.name"), type: "text", required: true, defaultValue: String(row.name ?? "") },
            { id: "amount", name: "amount", label: t("accounting.forms.newTax.fields.amount"), type: "number", required: true, min: 0, max: 100, defaultValue: Number(row.amount ?? 0), width: "1/2" },
            {
              id: "typeTaxUse",
              name: "typeTaxUse",
              label: t("accounting.forms.newTax.fields.taxType"),
              type: "select",
              required: true,
              defaultValue: variantTag(row.typeTaxUse).toLowerCase() || "sale",
              width: "1/2",
              options: [
                { value: "sale", label: t("accounting.forms.newTax.fields.options.sale") },
                { value: "purchase", label: t("accounting.forms.newTax.fields.options.purchase") },
                { value: "withholding", label: t("accounting.taxes.actions.withholding", { defaultValue: "Withholding" }) },
                { value: "none", label: t("accounting.forms.newTax.fields.options.none") },
              ],
            },
            { id: "priceInclude", name: "priceInclude", label: t("accounting.forms.newTax.fields.priceInclude"), type: "switch", defaultValue: Boolean(row.priceInclude), width: "1/2" },
            { id: "active", name: "active", label: t("accounting.taxes.actions.active", { defaultValue: "Active" }), type: "switch", defaultValue: row.active !== false, width: "1/2" },
            { id: "description", name: "description", label: t("accounting.forms.newTax.fields.description"), type: "textarea", defaultValue: String(row.description ?? "") },
          ],
        })
        if (values == null) return
        if (String(values.name ?? "").trim() === "") {
          showWorkflowToast({
            kind: "error",
            title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
            description: t("accounting.taxes.actions.invalid", { defaultValue: "Enter a name and a rate." }),
          })
          return
        }
        await runTaxCommand(label, () =>
          updateTax.mutateAsync({
            companyId: operatingCompanyId,
            taxId: BigInt(String(row.id)),
            params: updateAccountTaxParamsForWire(toUpdateAccountTaxParams(values)),
          }),
        )
      },
    }
  }, [t, askForm, runTaxCommand, updateTax.mutateAsync, operatingCompanyId])

  /** Deprecate (after a confirmation) or reactivate a chart-of-accounts row; the reducer re-validates. */
  const toggleAccountDeprecated = useCallback(
    async (account: AccountAccount): Promise<void> => {
      const row = copyAsRecord(account)
      const params = deprecateAccountParams(row, operatingCompanyId)
      const label = params?.deprecated === false
        ? t("accounting.accounts.rowActions.reactivate", { defaultValue: "Reactivate account" })
        : t("accounting.accounts.rowActions.deprecate", { defaultValue: "Deprecate account" })
      const fail = (description: string) =>
        showWorkflowToast({
          kind: "error",
          title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
          description,
        })
      if (params == null) {
        fail(t("accounting.accounts.rowActions.noCompany", { defaultValue: "No company is available for this account." }))
        return
      }
      if (
        !accountIsDeprecated(row) &&
        !(await confirmDialog({
          title: label,
          description: t("accounting.accounts.rowActions.deprecateConfirm", {
            defaultValue: "Deprecated accounts are marked as retired. You can reactivate the account later.",
          }),
        }))
      ) {
        return
      }
      try {
        await deprecateAccount.mutateAsync({ accountId: BigInt(String(account.id)), params })
        showWorkflowToast({
          kind: "success",
          title: t("accounting.taxDeadlines.actions.done", { defaultValue: "{{action}} completed", action: label }),
        })
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
      }
    },
    [t, operatingCompanyId, confirmDialog, deprecateAccount.mutateAsync],
  )

  /** Edit a chart-of-accounts row; only the fields the user changed are sent. */
  const editAccount = useCallback(
    async (account: AccountAccount): Promise<void> => {
      const row = copyAsRecord(account)
      const label = t("accounting.accounts.rowActions.edit", { defaultValue: "Edit account" })
      const current = accountEditDefaults(row)
      const values = await askForm({
        title: label,
        fields: [
          { id: "code", name: "code", label: t("accounting.accounts.code"), type: "text", required: true, defaultValue: current.code, width: "1/3" },
          { id: "name", name: "name", label: t("accounting.accounts.name"), type: "text", required: true, defaultValue: current.name, width: "2/3" },
          {
            id: "internalType",
            name: "internalType",
            label: t("accounting.accounts.edit.internalType", { defaultValue: "Account type" }),
            type: "select",
            defaultValue: current.internalType,
            options: ACCOUNT_INTERNAL_TYPES.map((value) => ({
              value,
              label: t(`accounting.accounts.edit.internalTypes.${value}`, { defaultValue: value }),
            })),
          },
          { id: "reconcile", name: "reconcile", label: t("accounting.accounts.edit.reconcile", { defaultValue: "Allow reconciliation" }), type: "switch", defaultValue: current.reconcile, width: "1/2" },
          { id: "deprecated", name: "deprecated", label: t("accounting.accounts.edit.deprecated", { defaultValue: "Deprecated" }), type: "switch", defaultValue: current.deprecated, width: "1/2" },
          { id: "note", name: "note", label: t("accounting.accounts.edit.note", { defaultValue: "Note" }), type: "textarea", defaultValue: current.note },
        ],
      })
      if (values == null) return
      const result = toAccountUpdateParams(values, row, operatingCompanyId)
      if (!result.ok) {
        showWorkflowToast({
          kind: result.reason === "unchanged" ? "info" : "error",
          title:
            result.reason === "unchanged"
              ? t("accounting.accounts.edit.unchanged", { defaultValue: "Nothing to change." })
              : t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
          description:
            result.reason === "noCompany"
              ? t("accounting.accounts.rowActions.noCompany", { defaultValue: "No company is available for this account." })
              : result.reason === "invalid"
                ? t("accounting.accounts.edit.invalid", { defaultValue: "Enter a code and a name." })
                : undefined,
        })
        return
      }
      await runTaxCommand(label, () =>
        updateAccount.mutateAsync({ accountId: BigInt(String(account.id)), params: result.params }),
      )
    },
    [t, askForm, runTaxCommand, updateAccount.mutateAsync, operatingCompanyId],
  )

  const accountPeriodsEntityConfig = useMemo((): EntityViewConfig => {
    const base = accountPeriodsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "ap-open",
            label: t("accounting.entities.accountPeriods.actions.openSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => accountPeriodStateTag(row) === "Draft"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.accountPeriods.actions.openSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountPeriodStateTag(r) === "Draft") {
                  await openAccountPeriod.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "ap-reopen",
            label: t("accounting.entities.accountPeriods.actions.reopen"),
            permission: { resource: "account_period", action: "admin" },
            requiresSelection: true,
            selection: "single",
            isApplicable: (rows) => rows.length === 1 && accountPeriodStateTag(rows[0]!) === "Closed" &&
              checkPermission("account_period", "admin").allowed && checkPermission("account_period", "write").allowed,
            confirm: {
              title: t("accounting.entities.accountPeriods.actions.reopen"),
              description: ([row]) => t("accounting.entities.accountPeriods.actions.confirmReopen", {
                period: String(row?.name ?? row?.id),
              }),
              confirmLabel: t("accounting.entities.accountPeriods.actions.reopen"),
              cancelLabel: t("common.cancel"),
            },
            onClick: async ([period]) => {
              if (period && accountPeriodStateTag(period) === "Closed") {
                await openAccountPeriod.mutateAsync(BigInt(String(period.id)))
              }
            },
          },
          {
            id: "ap-close",
            label: t("accounting.entities.accountPeriods.actions.closeSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => accountPeriodStateTag(row) === "Open"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.accountPeriods.actions.closeSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountPeriodStateTag(r) === "Open") {
                  await closeAccountPeriod.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "ap-delete",
            label: t("accounting.entities.accountPeriods.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some((row) => canEditAccountPeriod(row)),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.accountPeriods.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (canEditAccountPeriod(r)) {
                  await deleteAccountPeriod.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
        ],
      },
    }
  }, [t, checkPermission, openAccountPeriod, closeAccountPeriod, deleteAccountPeriod])


  return {
    fiscalYearsEntityConfig,
    accountPeriodsEntityConfig,
    taxDeadlineRows,
    taxDeadlineRecordSheet,
    taxDeadlinesEntityConfig,
    taxGroupRows,
    taxGroupsEntityConfig,
    taxJurisdictionRows,
    taxJurisdictionsEntityConfig,
    taxScheduleRows,
    taxSchedulesEntityConfig,
    editTaxAction,
    toggleAccountDeprecated,
    editAccount,
  }
}

export type TaxAndFiscalConfigsBundle = ReturnType<typeof useTaxAndFiscalConfigs>
