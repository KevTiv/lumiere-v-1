import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"
import { ReconciliationMoveLinePicker } from "../../forms/reconciliation-move-line-picker"
import { reconciliationId } from "../reconciliation-widget-choices"

export interface NewBankStatementLineFormParams {
  statementId: string
  /** Default line currency (statement currency), as string for hidden field */
  defaultCurrencyId: string
}

/**
 * Form builder: add a bank statement line (used with {@link mergeFieldDefaultValues} for statement context).
 */

export function newBankStatementLineForm(t: TFunction, p: NewBankStatementLineFormParams): FormConfig {
  return {
    id: `new-bank-statement-line-${p.statementId}`,
    title: t("accounting.forms.bankStatementLine.createTitle"),
    description: t("accounting.forms.bankStatementLine.createDescription"),
    submitLabel: t("accounting.forms.bankStatementLine.submitLabel"),
    cancelLabel: t("common.cancel"),
    size: "md",
    sections: [
      {
        id: "main",
        title: t("accounting.forms.bankStatementLine.sections.main"),
        columns: 2,
        fields: [
          {
            type: "hidden",
            id: "statementId",
            name: "statementId",
            defaultValue: p.statementId,
          },
          {
            type: "hidden",
            id: "currencyId",
            name: "currencyId",
            defaultValue: p.defaultCurrencyId,
          },
          {
            type: "date",
            id: "date",
            name: "date",
            label: t("accounting.forms.bankStatementLine.fields.date"),
            required: true,
            width: "1/2",
          },
          {
            type: "money",
            id: "amount",
            name: "amount",
            label: t("accounting.forms.bankStatementLine.fields.amount"),
            required: true,
            width: "1/2",
          },
          {
            type: "money",
            id: "amountCurrency",
            name: "amountCurrency",
            label: t("accounting.forms.bankStatementLine.fields.amountCurrency"),
            width: "1/2",
          },
          {
            type: "select",
            id: "partnerId",
            name: "partnerId",
            label: t("accounting.forms.bankStatementLine.fields.partnerId"),
            width: "1/2",
            options: [{ value: "", label: "—" }],
          },
          {
            type: "text",
            id: "accountNumber",
            name: "accountNumber",
            label: t("accounting.forms.bankStatementLine.fields.accountNumber"),
            width: "1/2",
          },
          {
            type: "text",
            id: "transactionType",
            name: "transactionType",
            label: t("accounting.forms.bankStatementLine.fields.transactionType"),
            placeholder: t("accounting.forms.bankStatementLine.fields.transactionTypePlaceholder"),
            width: "1/2",
          },
        ],
      },
    ],
  }
}

export interface EditBankStatementLineFormParams {
  lineId: string
  date: string
  amount: number
  amountCurrency: number
  accountNumber: string
  transactionType: string
}

export function editBankStatementLineForm(t: TFunction, p: EditBankStatementLineFormParams): FormConfig {
  return {
    id: `edit-bank-statement-line-${p.lineId}`,
    title: t("accounting.forms.bankStatementLine.editTitle"),
    description: t("accounting.forms.bankStatementLine.editDescription"),
    submitLabel: t("common.save"),
    cancelLabel: t("common.cancel"),
    size: "md",
    sections: [
      {
        id: "main",
        title: t("accounting.forms.bankStatementLine.sections.main"),
        columns: 2,
        fields: [
          {
            type: "hidden",
            id: "lineId",
            name: "lineId",
            defaultValue: p.lineId,
          },
          {
            type: "date",
            id: "date",
            name: "date",
            label: t("accounting.forms.bankStatementLine.fields.date"),
            required: true,
            defaultValue: p.date,
            width: "1/2",
          },
          {
            type: "money",
            id: "amount",
            name: "amount",
            label: t("accounting.forms.bankStatementLine.fields.amount"),
            required: true,
            defaultValue: p.amount,
            width: "1/2",
          },
          {
            type: "money",
            id: "amountCurrency",
            name: "amountCurrency",
            label: t("accounting.forms.bankStatementLine.fields.amountCurrency"),
            defaultValue: p.amountCurrency,
            width: "1/2",
          },
          {
            type: "text",
            id: "accountNumber",
            name: "accountNumber",
            label: t("accounting.forms.bankStatementLine.fields.accountNumber"),
            defaultValue: p.accountNumber,
            width: "1/2",
          },
          {
            type: "text",
            id: "transactionType",
            name: "transactionType",
            label: t("accounting.forms.bankStatementLine.fields.transactionType"),
            defaultValue: p.transactionType,
            width: "1/2",
          },
        ],
      },
    ],
  }
}

function reconciliationWidgetModeOptions(t: TFunction, currentMode?: string) {
  const options = [
    { value: "bank", label: t("accounting.forms.reconciliationWidget.picker.modeBank", { defaultValue: "Bank" }) },
    { value: "manual", label: t("accounting.forms.reconciliationWidget.picker.modeManual", { defaultValue: "Manual" }) },
  ]
  if (currentMode && !options.some((option) => option.value === currentMode)) {
    options.push({ value: currentMode, label: t("accounting.forms.reconciliationWidget.picker.existingMode", { defaultValue: "Existing mode: {{mode}}", mode: currentMode }) })
  }
  return options
}

function reconciliationMoveLineValidation(t: TFunction, value: unknown, allowEmpty = false): string | null {
  return !Array.isArray(value) || (!allowEmpty && value.length === 0) || new Set(value).size !== value.length
    || value.some((id) => typeof id !== "string" || reconciliationId(id) === null)
    ? t("accounting.forms.reconciliationWidget.picker.invalidLines", { defaultValue: "Choose at least one available journal item." })
    : null
}

export function newReconciliationWidgetForm(t: TFunction): FormConfig {
  return {
    id: "new-reconciliation-widget",
    title: t("accounting.forms.reconciliationWidget.createTitle"),
    description: t("accounting.forms.reconciliationWidget.createDescription"),
    submitLabel: t("accounting.forms.reconciliationWidget.submitLabel"),
    cancelLabel: t("common.cancel"),
    size: "lg",
    sections: [
      {
        id: "main",
        title: t("accounting.forms.reconciliationWidget.sections.main"),
        columns: 2,
        fields: [
          {
            type: "select",
            id: "accountId",
            name: "accountId",
            label: t("accounting.forms.reconciliationWidget.fields.accountId"),
            searchable: true,
            required: true,
            width: "full",
            options: [{ value: "", label: t("common.noData"), disabled: true }],
          },
          {
            type: "select",
            id: "partnerId",
            name: "partnerId",
            label: t("accounting.forms.reconciliationWidget.picker.partner", { defaultValue: "Partner" }),
            searchable: true,
            width: "1/2",
            options: [{ value: "", label: "—" }],
          },
          {
            type: "select",
            id: "mode",
            name: "mode",
            label: t("accounting.forms.reconciliationWidget.fields.mode"),
            defaultValue: "bank",
            required: true,
            options: reconciliationWidgetModeOptions(t),
            width: "1/2",
          },
          {
            type: "custom",
            id: "moveLineIds",
            name: "moveLineIds",
            label: t("accounting.forms.reconciliationWidget.picker.journalItems", { defaultValue: "Journal items" }),
            description: t("accounting.forms.reconciliationWidget.picker.selectionHint", { defaultValue: "Search and add journal items from the selected account and partner." }),
            required: true,
            defaultValue: [],
            component: ReconciliationMoveLinePicker,
            validation: { custom: (value) => reconciliationMoveLineValidation(t, value) },
            width: "full",
          },
          {
            type: "switch",
            id: "toCheck",
            name: "toCheck",
            label: t("accounting.forms.reconciliationWidget.fields.toCheck"),
            defaultValue: false,
            width: "full",
          },
        ],
      },
    ],
  }
}

export interface EditReconciliationWidgetFormParams {
  widgetId: string
  accountId: string
  partnerId: string
  mode: string
  moveLineIds: string[]
  toCheck: boolean
}

export function editReconciliationWidgetForm(t: TFunction, p: EditReconciliationWidgetFormParams): FormConfig {
  return {
    id: `edit-reconciliation-widget-${p.widgetId}`,
    title: t("accounting.forms.reconciliationWidget.editTitle"),
    description: t("accounting.forms.reconciliationWidget.editDescription"),
    submitLabel: t("common.save"),
    cancelLabel: t("common.cancel"),
    size: "lg",
    sections: [
      {
        id: "main",
        title: t("accounting.forms.reconciliationWidget.sections.main"),
        columns: 2,
        fields: [
          {
            type: "hidden",
            id: "widgetId",
            name: "widgetId",
            defaultValue: p.widgetId,
          },
          {
            type: "select",
            id: "accountId",
            name: "accountId",
            label: t("accounting.forms.reconciliationWidget.fields.accountId"),
            searchable: true,
            required: true,
            defaultValue: p.accountId,
            width: "full",
            options: [{ value: "", label: t("common.noData"), disabled: true }],
          },
          {
            type: "select",
            id: "partnerId",
            name: "partnerId",
            label: t("accounting.forms.reconciliationWidget.picker.partner", { defaultValue: "Partner" }),
            searchable: true,
            defaultValue: p.partnerId,
            width: "1/2",
            options: [{ value: "", label: "—" }],
          },
          {
            type: "select",
            id: "mode",
            name: "mode",
            label: t("accounting.forms.reconciliationWidget.fields.mode"),
            defaultValue: p.mode,
            required: true,
            options: reconciliationWidgetModeOptions(t, p.mode),
            width: "1/2",
          },
          {
            type: "custom",
            id: "moveLineIds",
            name: "moveLineIds",
            label: t("accounting.forms.reconciliationWidget.picker.journalItems", { defaultValue: "Journal items" }),
            description: t("accounting.forms.reconciliationWidget.picker.selectionHint", { defaultValue: "Search and add journal items from the selected account and partner." }),
            defaultValue: p.moveLineIds,
            component: ReconciliationMoveLinePicker,
            validation: { custom: (value) => reconciliationMoveLineValidation(t, value, true) },
            width: "full",
          },
          {
            type: "switch",
            id: "toCheck",
            name: "toCheck",
            label: t("accounting.forms.reconciliationWidget.fields.toCheck"),
            defaultValue: p.toCheck,
            width: "full",
          },
        ],
      },
    ],
  }
}

export const stageBankStatementImportForm = (t: TFunction): FormConfig => ({
  id: "stage-bank-statement-import",
  title: t("accounting.forms.bankStatementImport.title"),
  description: t("accounting.forms.bankStatementImport.description"),
  submitLabel: t("accounting.forms.bankStatementImport.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{
    id: "statement",
    fields: [
      { id: "fileName", name: "fileName", type: "text", label: t("accounting.forms.bankStatementImport.fileName"), width: "1/2" },
      { id: "journalId", name: "journalId", type: "select", label: t("accounting.forms.bankStatementImport.journal"), required: true, width: "1/2", options: [] },
      { id: "currencyId", name: "currencyId", type: "select", label: t("accounting.forms.bankStatementImport.currency"), required: true, width: "1/2", options: [] },
      { id: "openingBalance", name: "openingBalance", type: "money", label: t("accounting.forms.bankStatementImport.openingBalance"), required: true, defaultValue: 0, width: "1/2" },
      {
        id: "csvPreset",
        name: "csvPreset",
        type: "select",
        label: t("accounting.forms.bankStatementImport.format", { defaultValue: "CSV format" }),
        defaultValue: "generic",
        width: "1/2",
        options: [
          { value: "generic", label: "Standard CSV (ISO date, single amount)" },
          { value: "mtn_momo_rw", label: "MTN MoMo Rwanda (DD/MM/YYYY, Paid In/Withdrawn)" },
        ],
      },
      { id: "csvFile", name: "csvFile", type: "file", label: t("accounting.forms.bankStatementImport.csvData"), accept: ".csv,text/csv,text/plain", required: true, width: "full" },
    ],
  }],
})
