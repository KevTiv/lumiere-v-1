"use client"

import { accountAssetState } from "@lumiere/erp-shared/state-registry"
import { useMemo } from "react"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import {
  fixedAssetsTableConfig,
  type FormField,
  type EntityTableConfig,
  type EntityViewConfig,
  useFormDialog,
  type EntityRow,
} from "@lumiere/ui"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { withNone } from "../tax-setup-wire"
import {
  ASSET_TYPES,
  DEPRECIATION_METHODS,
  assetAccountOptions,
  assetCompanyId,
  assetEditDefaults,
  assetJournalOptions,
  canEditAsset,
  toAssetCreateParams,
  toAssetUpdateParams,
  type AssetFailure,
} from "../asset-actions"
import { withAssetAuthoringVisibility } from "../asset-authoring-fields"
import { copyAsRecords } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseFixedAssetsConfigParams {
  orgId: bigint
  operatingCompanyId: bigint
  askForm: ReturnType<typeof useFormDialog>["askForm"]
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"]
  runTaxCommand: (title: string, work: () => Promise<unknown>) => Promise<void>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  ui: AccountingDialogState
}

export function useFixedAssetsConfig({
  orgId,
  operatingCompanyId,
  askForm,
  confirmDialog,
  runTaxCommand,
  data,
  mutations,
  options,
  ui,
}: UseFixedAssetsConfigParams) {
  const { t } = useTranslation()
  const {
    accounts, accountsRead, accountsQuery,
    fixedAssets, depreciationLines,
    journals, journalsRead, journalsQuery,
    currenciesRead, currenciesQuery,
  } = data
  const {
    createAccountAsset, updateAccountAsset, deleteAccountAsset,
    confirmAccountAsset, closeAccountAsset, computeDepreciationBoard,
    disposeAccountAsset, setAccountAssetActive,
  } = mutations
  const {
    currencySelectOptions, defaultCurrencyId, companySelectOptions,
    accountMoveSelectOptions, journalLabelMap, accountLabelMap, currencyLabelMap,
  } = options
  const { selectedFixedAsset, setSelectedFixedAsset, setDepreciationLineCreateOpen } = ui

  const currentSelectedFixedAsset = useMemo(() => {
    if (!selectedFixedAsset?.id) return null
    const matches = fixedAssets.filter((asset) => String(asset.id) === String(selectedFixedAsset.id)
      && asset.organizationId === orgId && asset.companyId === operatingCompanyId)
    return matches.length === 1 ? matches[0]! : null
  }, [selectedFixedAsset?.id, fixedAssets, orgId, operatingCompanyId])

  const depreciationLinesForSelectedAsset = useMemo(() => {
    if (!selectedFixedAsset?.id) return []
    const aid = String(selectedFixedAsset.id)
    return (depreciationLines as EntityRow[]).filter(
      (line) => String(line.assetId) === aid,
    )
  }, [selectedFixedAsset, depreciationLines])

  const fixedAssetsEntityConfig = useMemo((): EntityViewConfig => {
    const base = fixedAssetsTableConfig(t)
    const view = base.view as EntityTableConfig
    const newAssetLabel = t("accounting.entities.fixedAssets.actions.new", { defaultValue: "New asset" })
    const editAssetLabel = t("accounting.entities.fixedAssets.actions.edit", { defaultValue: "Edit asset" })
    const staleSuffix = t("accounting.entities.fixedAssets.form.unavailable", { defaultValue: "(unavailable)" })
    const noneLabel = t("accounting.entities.fixedAssets.form.none", { defaultValue: "None" })
    const accountRows = copyAsRecords(accounts)
    const journalRows = copyAsRecords(journals)
    const lookupState = mergeModuleStates([accountsRead.state, journalsRead.state, currenciesRead.state])
    const lookupsPending = lookupState.status === "loading" || accountsQuery.isFetching || journalsQuery.isFetching || currenciesQuery.isFetching
    const hasRequiredChoices = ["asset", "depreciation", "expense"].every((role) =>
      assetAccountOptions(accountRows, operatingCompanyId, role as Parameters<typeof assetAccountOptions>[2]).length > 0,
    ) && assetJournalOptions(journalRows, operatingCompanyId).length > 0 && currencySelectOptions.length > 0
    const lookupsReady = !lookupsPending && lookupState.status === "ready" && hasRequiredChoices
    const unavailableLabel = lookupsPending
      ? t("accounting.entities.fixedAssets.form.loadingSetup", { defaultValue: "Loading asset setup…" })
      : t("accounting.entities.fixedAssets.form.unavailableSetup", { defaultValue: "Asset setup unavailable" })
    const ensureLookupsReady = (): boolean => {
      if (lookupsReady) return true
      showWorkflowToast({
        kind: "info",
        title: unavailableLabel,
        description: lookupsPending
          ? t("accounting.entities.fixedAssets.form.waitForLookups", { defaultValue: "Wait for accounts, journals, and currencies to finish loading, then open the form." })
          : t("accounting.entities.fixedAssets.form.refreshLookups", { defaultValue: "Refresh the unavailable accounts, journals, or currencies before opening the asset form." }),
      })
      return false
    }
    const assetFailureMessage = (reason: AssetFailure): string => {
      switch (reason) {
        case "code":
        case "name":
        case "assetType":
        case "currency":
          return t("accounting.entities.fixedAssets.form.invalidIdentity", { defaultValue: "Enter a code, a name, an asset type and a currency." })
        case "originalValue":
        case "salvageValue":
          return t("accounting.entities.fixedAssets.form.invalidAmounts", { defaultValue: "The original value must be above zero and the salvage value from zero up to below the original value." })
        case "method":
        case "methodNumber":
        case "methodPeriod":
        case "progressFactor":
          return t("accounting.entities.fixedAssets.form.invalidMethod", { defaultValue: "Choose a method, at least one depreciation of at least one month, and a degressive factor above 0 up to 100 for degressive methods." })
        case "acquisitionDate":
        case "firstDepreciationDate":
          return t("accounting.entities.fixedAssets.form.invalidDates", { defaultValue: "Enter a valid acquisition date (and a valid first depreciation date, if any)." })
        case "journal":
        case "assetAccount":
        case "depreciationAccount":
        case "expenseAccount":
          return t("accounting.entities.fixedAssets.form.invalidAccounts", { defaultValue: "Choose a general journal, asset and depreciation accounts from the Asset group and an expense account from the Expense group." })
        default:
          return t("accounting.entities.fixedAssets.form.invalidDisposal", { defaultValue: "Disposal accounts must be an income account for gains, an expense account for losses and an asset account for disposals." })
      }
    }
    const assetFields = (
      companyId: bigint,
      current: ReturnType<typeof assetEditDefaults> | null,
    ): FormField[] => {
      const accountSelect = (
        id: string,
        label: string,
        role: Parameters<typeof assetAccountOptions>[2],
        value: string,
        optional: boolean,
      ): FormField => {
        const options = assetAccountOptions(accountRows, companyId, role, value, staleSuffix)
        return {
          id,
          name: id,
          label,
          type: "select",
          required: !optional,
          searchable: true,
          defaultValue: value,
          options: optional ? withNone(options, noneLabel) : options,
          width: "1/2",
        }
      }
      const f = (key: string, fallback: string) => t(`accounting.entities.fixedAssets.form.${key}`, { defaultValue: fallback })
      const typeLabels: Record<string, string> = {
        Purchase: f("typePurchase", "Purchase"),
        Sale: f("typeSale", "Sale"),
      }
      const methodLabels: Record<string, string> = {
        Linear: f("methodLinear", "Linear"),
        Degressive: f("methodDegressive", "Degressive"),
        DegressiveThenLinear: f("methodDegressiveThenLinear", "Degressive then linear"),
      }
      return withAssetAuthoringVisibility([
        ...(current == null
          ? ([
              { id: "code", name: "code", label: f("code", "Code"), type: "text", required: true, width: "1/2" },
              { id: "name", name: "name", label: f("name", "Name"), type: "text", required: true, width: "1/2" },
              {
                id: "assetType",
                name: "assetType",
                label: f("assetType", "Asset type"),
                type: "select",
                required: true,
                defaultValue: "Purchase",
                options: ASSET_TYPES.map((value) => ({ value, label: typeLabels[value]! })),
                width: "1/3",
              },
              {
                id: "currencyId",
                name: "currencyId",
                label: f("currency", "Currency"),
                type: "select",
                required: true,
                searchable: true,
                defaultValue: defaultCurrencyId > 0n ? String(defaultCurrencyId) : "",
                options: currencySelectOptions,
                width: "1/3",
              },
              { id: "acquisitionDate", name: "acquisitionDate", label: f("acquisitionDate", "Acquisition date"), type: "date", required: true, width: "1/3" },
            ] as FormField[])
          : ([{ id: "name", name: "name", label: f("name", "Name"), type: "text", required: true, defaultValue: current.name }] as FormField[])),
        { id: "originalValue", name: "originalValue", label: f("originalValue", "Original value"), type: "number", required: true, min: 0.01, step: 0.01, defaultValue: current?.originalValue, width: "1/2" },
        { id: "salvageValue", name: "salvageValue", label: f("salvageValue", "Salvage value"), type: "number", min: 0, step: 0.01, defaultValue: current?.salvageValue ?? 0, width: "1/2" },
        {
          id: "method",
          name: "method",
          label: f("method", "Depreciation method"),
          type: "select",
          required: true,
          defaultValue: current?.method ?? "Linear",
          options: DEPRECIATION_METHODS.map((value) => ({ value, label: methodLabels[value]! })),
          width: "1/2",
        },
        { id: "methodProgressFactor", name: "methodProgressFactor", label: f("progressFactor", "Degressive factor (%)"), type: "number", min: 0, max: 100, step: 0.01, defaultValue: current?.methodProgressFactor || 30, width: "1/2" },
        { id: "methodNumber", name: "methodNumber", label: f("methodNumber", "Number of depreciations"), type: "number", required: true, min: 1, step: 1, defaultValue: current?.methodNumber ?? 5, width: "1/2" },
        { id: "methodPeriod", name: "methodPeriod", label: f("methodPeriod", "Months between depreciations"), type: "number", required: true, min: 1, step: 1, defaultValue: current?.methodPeriod ?? 12, width: "1/2" },
        { id: "firstDepreciationDate", name: "firstDepreciationDate", label: f("firstDepreciationDate", "First depreciation date"), type: "date", defaultValue: current?.firstDepreciationDate ?? "", width: "1/2" },
        { id: "prorata", name: "prorata", label: f("prorata", "Prorata temporis"), type: "switch", defaultValue: current?.prorata ?? false, width: "1/2" },
        {
          id: "journalId",
          name: "journalId",
          label: f("journal", "Depreciation journal (general)"),
          type: "select",
          required: true,
          searchable: true,
          defaultValue: current?.journalId ?? "",
          options: assetJournalOptions(journalRows, companyId, current?.journalId ?? "", staleSuffix),
        },
        accountSelect("accountAssetId", f("assetAccount", "Asset account"), "asset", current?.accountAssetId ?? "", false),
        accountSelect("accountDepreciationId", f("depreciationAccount", "Accumulated depreciation account"), "depreciation", current?.accountDepreciationId ?? "", false),
        accountSelect("accountDepreciationExpenseId", f("expenseAccount", "Depreciation expense account"), "expense", current?.accountDepreciationExpenseId ?? "", false),
        accountSelect("gainAccountId", f("gainAccount", "Disposal gain account (optional)"), "gain", current?.gainAccountId ?? "", true),
        accountSelect("lossAccountId", f("lossAccount", "Disposal loss account (optional)"), "loss", current?.lossAccountId ?? "", true),
        accountSelect("accountDisposalId", f("disposalAccount", "Disposal account (optional)"), "disposal", current?.accountDisposalId ?? "", true),
      ], {
        disposalAccounts: f("showDisposalAccounts", "Show disposal account settings (optional)"),
        disposalAccountsHint: f("showDisposalAccountsHint", "Use these accounts when the asset is disposed. Hiding these fields keeps your selections."),
      })
    }
    const promptNewAsset = async () => {
      if (operatingCompanyId <= 0n || !ensureLookupsReady()) return
      // One idempotency key per dialog: resubmitting this dialog replays instead of duplicating.
      const idempotencyKey = `create-account-asset:${globalThis.crypto.randomUUID()}`
      const values = await askForm({ title: newAssetLabel, fields: assetFields(operatingCompanyId, null) })
      if (values == null) return
      const result = toAssetCreateParams(values, { companyId: operatingCompanyId, accounts: accountRows, journals: journalRows }, idempotencyKey)
      if (!result.ok) {
        showWorkflowToast({
          kind: "error",
          title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: newAssetLabel }),
          description: assetFailureMessage(result.reason),
        })
        return
      }
      await runTaxCommand(newAssetLabel, () =>
        createAccountAsset.mutateAsync({ companyId: operatingCompanyId, params: result.params }),
      )
    }
    const promptEditAsset = async (row: EntityRow) => {
      const companyId = assetCompanyId(row, operatingCompanyId)
      if (companyId == null || !canEditAsset(row) || !ensureLookupsReady()) return
      const values = await askForm({ title: editAssetLabel, fields: assetFields(companyId, assetEditDefaults(row)) })
      if (values == null) return
      const result = toAssetUpdateParams(values, row, { companyId, accounts: accountRows, journals: journalRows })
      if (!result.ok) {
        showWorkflowToast(
          result.reason === "unchanged"
            ? { kind: "info", title: t("accounting.accounts.edit.unchanged", { defaultValue: "Nothing to change." }) }
            : {
                kind: "error",
                title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: editAssetLabel }),
                description: assetFailureMessage(result.reason),
              },
        )
        return
      }
      await runTaxCommand(editAssetLabel, () =>
        updateAccountAsset.mutateAsync({ companyId, assetId: BigInt(String(row.id)), params: result.params }),
      )
    }
    const lifecycleGroup = { id: "asset-lifecycle", label: "Lifecycle" }
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "asset-new",
            label: lookupsReady ? newAssetLabel : unavailableLabel,
            variant: "default",
            permission: { resource: "account_asset", action: "create" },
            onClick: () => promptNewAsset(),
          },
          {
            id: "asset-edit",
            label: lookupsReady ? editAssetLabel : unavailableLabel,
            requiresSelection: true,
            selection: "single",
            permission: { resource: "account_asset", action: "write" },
            isApplicable: (rows) => lookupsReady && rows.length === 1 && canEditAsset(rows[0] as EntityRow),
            onClick: (rows) => promptEditAsset(rows[0] as EntityRow),
          },
          {
            id: "asset-activate",
            toolbarGroup: lifecycleGroup,
            label: t("accounting.entities.fixedAssets.actions.activateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => (row as EntityRow).active === false),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.activateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const row = r as EntityRow
                if (row.active === false) {
                  await setAccountAssetActive.mutateAsync({
                    assetId: BigInt(String(row.id)),
                    active: true,
                  })
                }
              }
            },
          },
          {
            id: "asset-deactivate",
            toolbarGroup: lifecycleGroup,
            label: t("accounting.entities.fixedAssets.actions.deactivateSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => (row as EntityRow).active === true),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.deactivateSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const row = r as EntityRow
                if (row.active === true) {
                  await setAccountAssetActive.mutateAsync({
                    assetId: BigInt(String(row.id)),
                    active: false,
                  })
                }
              }
            },
          },
          {
            id: "asset-confirm",
            label: t("accounting.entities.fixedAssets.actions.confirmSelected"),
            variant: "default",
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => accountAssetState.id(row.state) === "Draft"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.confirmSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountAssetState.id(r.state) === "Draft") {
                  await confirmAccountAsset.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "asset-close",
            toolbarGroup: lifecycleGroup,
            label: t("accounting.entities.fixedAssets.actions.closeSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => accountAssetState.id(row.state) === "Running"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.closeSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountAssetState.id(r.state) === "Running") {
                  await closeAccountAsset.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "asset-compute-depreciation",
            label: t("accounting.entities.fixedAssets.actions.computeDepreciation"),
            variant: "default",
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) =>
              rows.length > 0 &&
              rows.every(
                (row) =>
                  accountAssetState.id(row.state) === "Running",
              ),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.computeDepreciation") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountAssetState.id(r.state) === "Running") {
                  await computeDepreciationBoard.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
          {
            id: "asset-dispose",
            toolbarGroup: lifecycleGroup,
            label: t("accounting.entities.fixedAssets.actions.disposeSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) =>
              rows.length > 0 &&
              rows.every((row) => {
                const state = accountAssetState.id(row.state)
                return state === "Running" || state === "Close"
              }),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.disposeSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                const state = accountAssetState.id(r.state)
                if (state === "Running" || state === "Close") {
                  await disposeAccountAsset.mutateAsync({
                    assetId: BigInt(String(r.id)),
                    disposalDate: new Date(),
                  })
                }
              }
            },
          },
          {
            id: "asset-delete",
            toolbarGroup: lifecycleGroup,
            label: t("accounting.entities.fixedAssets.actions.deleteSelected"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some((row) => accountAssetState.id(row.state) === "Draft"),
            successMessage: t("common.actionCompleted", { action: t("accounting.entities.fixedAssets.actions.deleteSelected") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (accountAssetState.id(r.state) === "Draft") {
                  await deleteAccountAsset.mutateAsync(BigInt(String(r.id)))
                }
              }
            },
          },
        ],
      },
    }
  }, [
    t,
    askForm,
    accounts,
    journals,
    accountsRead.state,
    journalsRead.state,
    currenciesRead.state,
    accountsQuery.isFetching,
    journalsQuery.isFetching,
    currenciesQuery.isFetching,
    operatingCompanyId,
    defaultCurrencyId,
    currencySelectOptions,
    runTaxCommand,
    createAccountAsset.mutateAsync,
    updateAccountAsset.mutateAsync,
    setAccountAssetActive,
    confirmAccountAsset,
    closeAccountAsset,
    deleteAccountAsset,
    computeDepreciationBoard,
    disposeAccountAsset,
  ])


  return {
    currentSelectedFixedAsset,
    depreciationLinesForSelectedAsset,
    fixedAssetsEntityConfig,
  }
}

export type FixedAssetsConfigBundle = ReturnType<typeof useFixedAssetsConfig>
