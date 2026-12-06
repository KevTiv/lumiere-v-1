import type { TFunction } from "i18next"
import { createElement, type ReactNode } from "react"
import { resolveAccountingRelationLabel } from "@lumiere/stdb/read-models"
import { entityColumnLayouts } from "./entity-column-layouts"
import { getRowField, unwrapEntityValue } from "./entity-row-values"
import { ledgerProductSku, ledgerReference } from "./accounting-ledger-references"
import type { EntityColumn, EntityColumnLayout, EntityDetailConfig, EntityRow, EntityViewConfig } from "./entity-view-types"

const identityColumn = entityColumnLayouts.identity
const relatedColumn = entityColumnLayouts.location
const currencyColumn = entityColumnLayouts.amount

/** Prebuilt ID→label maps from already-subscribed tables (build once — avoid N+1). */
export type AccountingRelationLabelMaps = {
  partnerLabelMap?: ReadonlyMap<string, string>
  journalLabelMap?: ReadonlyMap<string, string>
  accountLabelMap?: ReadonlyMap<string, string>
  currencyLabelMap?: ReadonlyMap<string, string>
  companyLabelMap?: ReadonlyMap<string, string>
  parentLabelMap?: ReadonlyMap<string, string>
  sourceDocumentLabelMap?: ReadonlyMap<string, string>
  scheduleLabelMap?: ReadonlyMap<string, string>
}

function relationFkColumn(
  key: string,
  label: string,
  labelMap: ReadonlyMap<string, string> | undefined,
  sizing?: string | EntityColumnLayout,
): EntityColumn {
  return {
    key,
    label,
    ...(typeof sizing === "string" ? { width: sizing } : { layout: sizing }),
    render: (value) => {
      const shown = resolveAccountingRelationLabel(value, labelMap)
      if (shown === "—") {
        return createElement("span", { className: "text-muted-foreground" }, "—")
      }
      return shown
    },
  }
}

function relationFkDetailField(
  key: string,
  label: string,
  labelMap: ReadonlyMap<string, string> | undefined,
) {
  return {
    key,
    label,
    render: (value: unknown) => resolveAccountingRelationLabel(value, labelMap),
  }
}

// ── Badge maps ────────────────────────────────────────────────────────────────
const assetStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Draft: "secondary",
    Open: "default",
    Close: "outline",
  },
  badgeLabels: {
    Draft: t("accounting.entities.fixedAssets.states.Draft"),
    Open: t("accounting.entities.fixedAssets.states.Open"),
    Close: t("accounting.entities.fixedAssets.states.Close"),
  },
}) as const

export const bankStatementStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Open: "outline",
    Posted: "default",
    Confirm: "default",
  },
  badgeLabels: {
    Open: t("accounting.entities.bankStatements.states.Open"),
    Posted: t("accounting.entities.bankStatements.states.Posted"),
    Confirm: t("accounting.entities.bankStatements.states.Confirm"),
  },
}) as const

export type BankStatementsTableConfigOptions = Pick<AccountingRelationLabelMaps, "journalLabelMap"> & {
  onEmptyAction?: () => void
}

export const bankStatementDetailConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "journalLabelMap">,
): EntityDetailConfig => ({
  mode: "detail",
  sections: [
    {
      id: "header",
      fields: [
        { key: "name", label: t("accounting.entities.bankStatements.columns.name") },
        { key: "reference", label: t("accounting.journalEntries.ref") },
        {
          key: "state",
          label: t("accounting.entities.bankStatements.columns.state"),
          type: "badge",
          ...bankStatementStateBadges(t),
        },
        {
          key: "date",
          label: t("accounting.entities.bankStatements.columns.date"),
          type: "relative-date",
        },
      ],
    },
    {
      id: "balances",
      fields: [
        {
          key: "balanceStart",
          label: t("accounting.entities.bankStatements.columns.balanceStart"),
          type: "currency",
          currencyKey: "currencyId",
        },
        {
          key: "balanceEndReal",
          label: t("accounting.entities.bankStatements.columns.balanceEndReal"),
          type: "currency",
          currencyKey: "currencyId",
        },
        {
          key: "balanceEnd",
          label: t("accounting.entities.bankStatements.columns.balanceEnd"),
          type: "currency",
          currencyKey: "currencyId",
        },
      ],
    },
    {
      id: "meta",
      fields: [
        relationFkDetailField(
          "journalId",
          t("accounting.entities.bankStatements.columns.journalId"),
          options?.journalLabelMap,
        ),
        {
          key: "lineIds",
          label: t("accounting.entities.bankStatements.columns.lineIds"),
          type: "number",
        },
      ],
    },
  ],
})

// ── Bank Statements ───────────────────────────────────────────────────────────
export const bankStatementsTableConfig = (
  t: TFunction,
  options?: BankStatementsTableConfigOptions,
): EntityViewConfig => ({
  id: "bank-statements-table",
  entityType: "account_bank_statement",
  title: t("accounting.entities.bankStatements.title"),
  description: t("accounting.entities.bankStatements.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.bankStatements.searchPlaceholder"),
    searchKeys: ["name", "reference"],
    filters: [
      {
        key: "state",
        label: t("accounting.entities.bankStatements.filters.state.label"),
        type: "select",
        options: [
          { value: "Open", label: t("accounting.entities.bankStatements.filters.state.options.Open") },
          { value: "Posted", label: t("accounting.entities.bankStatements.filters.state.options.Posted") },
          { value: "Confirm", label: t("accounting.entities.bankStatements.filters.state.options.Confirm") },
        ],
      },
    ],
    columns: [
      {
        key: "name",
        label: t("accounting.entities.bankStatements.columns.name"),
        layout: identityColumn,
        sortable: true,
      },
      relationFkColumn(
        "journalId",
        t("accounting.entities.bankStatements.columns.journalId"),
        options?.journalLabelMap,
        "min-w-32",
      ),
      {
        key: "state",
        label: t("accounting.entities.bankStatements.columns.state"),
        type: "status",
        sortable: true,
        ...bankStatementStateBadges(t),
      },
      {
        key: "date",
        label: t("accounting.entities.bankStatements.columns.date"),
        type: "relative-date",
        sortable: true,
      },
      {
        key: "balanceStart",
        label: t("accounting.entities.bankStatements.columns.balanceStart"),
        type: "currency",
        currencyKey: "currencyId",
        align: "right",
        sortable: true,
      },
      {
        key: "balanceEndReal",
        label: t("accounting.entities.bankStatements.columns.balanceEndReal"),
        type: "currency",
        currencyKey: "currencyId",
        align: "right",
      },
      {
        key: "lineIds",
        label: t("accounting.entities.bankStatements.columns.lineIds"),
        align: "right",
        render: (value) => {
          const ids = unwrapEntityValue(value)
          return Array.isArray(ids) ? ids.length : "—"
        },
      },
    ],
    emptyMessage: t("accounting.entities.bankStatements.emptyMessage"),
    emptyState: {
      title: t("accounting.entities.bankStatements.emptyMessage"),
      description: t("accounting.entities.bankStatements.description"),
      onAction: options?.onEmptyAction,
    },
  },
})

// ── Fixed Assets ──────────────────────────────────────────────────────────────
export const fixedAssetsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "fixed-assets-table",
  title: t("accounting.entities.fixedAssets.title"),
  description: t("accounting.entities.fixedAssets.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.fixedAssets.searchPlaceholder"),
    searchKeys: ["name", "codePrefix"],
    filters: [
      {
        key: "state",
        label: t("accounting.entities.fixedAssets.filters.state.label"),
        type: "select",
        options: [
          { value: "Draft", label: t("accounting.entities.fixedAssets.filters.state.options.Draft") },
          { value: "Open", label: t("accounting.entities.fixedAssets.filters.state.options.Open") },
          { value: "Close", label: t("accounting.entities.fixedAssets.filters.state.options.Close") },
        ],
      },
    ],
    columns: [
      { key: "name", label: t("accounting.entities.fixedAssets.columns.name"), layout: identityColumn },
      { key: "active", label: t("accounting.entities.fixedAssets.columns.active"), type: "boolean", align: "center" },
      { key: "state", label: t("accounting.entities.fixedAssets.columns.state"), type: "badge", ...assetStateBadges(t) },
      { key: "acquisitionDate", label: t("accounting.entities.fixedAssets.columns.acquisitionDate"), type: "date" },
      { key: "originalValue", label: t("accounting.entities.fixedAssets.columns.originalValue"), type: "currency", currencyKey: "currencyId", align: "right" },
      { key: "bookValue", label: t("accounting.entities.fixedAssets.columns.bookValue"), type: "currency", currencyKey: "currencyId", align: "right" },
      { key: "depreciatedValue", label: t("accounting.entities.fixedAssets.columns.depreciatedValue"), type: "currency", currencyKey: "currencyId", align: "right" },
      { key: "methodNumberMonth", label: t("accounting.entities.fixedAssets.columns.methodNumberMonth"), type: "number", align: "right" },
    ],
    emptyMessage: t("accounting.entities.fixedAssets.emptyMessage"),
  },
})

export const depreciationLinesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "depreciation-lines-table",
  title: t("accounting.entities.depreciationSchedule.title"),
  description: t("accounting.entities.depreciationSchedule.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.depreciationSchedule.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      {
        key: "depreciationDate",
        label: t("accounting.entities.depreciationSchedule.columns.date"),
        type: "date",
        width: "min-w-28",
      },
      { key: "name", label: t("accounting.entities.depreciationSchedule.columns.name"), width: "min-w-36" },
      {
        key: "amount",
        label: t("accounting.entities.depreciationSchedule.columns.amount"),
        type: "currency",
        align: "right",
      },
      {
        key: "remainingValue",
        label: t("accounting.entities.depreciationSchedule.columns.remainingValue"),
        type: "currency",
        align: "right",
      },
      {
        key: "depreciatedValue",
        label: t("accounting.entities.depreciationSchedule.columns.depreciatedValue"),
        type: "currency",
        align: "right",
      },
      {
        key: "movePostedCheck",
        label: t("accounting.entities.depreciationSchedule.columns.movePosted"),
        type: "boolean",
        align: "center",
      },
    ],
    emptyMessage: t("accounting.entities.depreciationSchedule.empty"),
  },
})

export const paymentStateBadges = (t: TFunction) => ({
  badgeVariants: {
    NotPaid: "secondary",
    Paid: "default",
    Reversed: "destructive",
  },
  badgeLabels: {
    NotPaid: t("accounting.entities.payments.states.NotPaid"),
    Paid: t("accounting.entities.payments.states.Paid"),
    Reversed: t("accounting.entities.payments.states.Reversed"),
  },
}) as const

export type AccountPaymentsTableConfigOptions = AccountingRelationLabelMaps & {
  onEmptyAction?: () => void
}

export const accountPaymentDetailConfig = (
  t: TFunction,
  options?: AccountingRelationLabelMaps,
): EntityDetailConfig => ({
  mode: "detail",
  sections: [
    {
      id: "header",
      fields: [
        { key: "name", label: t("accounting.entities.payments.columns.name") },
        { key: "ref_", label: t("accounting.journalEntries.ref") },
        {
          key: "amount",
          label: t("accounting.entities.payments.columns.amount"),
          type: "currency",
          currencyKey: "currencyId",
        },
        {
          key: "state",
          label: t("accounting.entities.payments.columns.state"),
          type: "badge",
          ...paymentStateBadges(t),
        },
      ],
    },
    {
      id: "party",
      fields: [
        relationFkDetailField(
          "partnerId",
          t("accounting.entities.payments.columns.partnerId"),
          options?.partnerLabelMap,
        ),
        relationFkDetailField(
          "journalId",
          t("accounting.entities.payments.columns.journalId"),
          options?.journalLabelMap,
        ),
        relationFkDetailField(
          "currencyId",
          t("accounting.entities.payments.columns.currencyId"),
          options?.currencyLabelMap,
        ),
      ],
    },
    {
      id: "dates",
      fields: [
        {
          key: "date",
          label: t("accounting.journalEntries.date"),
          type: "relative-date",
        },
      ],
    },
  ],
})

export const accountPaymentsTableConfig = (
  t: TFunction,
  options?: AccountPaymentsTableConfigOptions,
): EntityViewConfig => ({
  id: "account-payments-table",
  entityType: "account_payment",
  title: t("accounting.entities.payments.title"),
  description: t("accounting.entities.payments.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.payments.searchPlaceholder"),
    searchKeys: ["name", "ref_", "ref"],
    filters: [
      {
        key: "state",
        label: t("accounting.entities.payments.filters.state.label"),
        type: "select",
        options: [
          { value: "NotPaid", label: t("accounting.entities.payments.filters.state.options.NotPaid") },
          { value: "Paid", label: t("accounting.entities.payments.filters.state.options.Paid") },
          { value: "Reversed", label: t("accounting.entities.payments.filters.state.options.Reversed") },
        ],
      },
    ],
    columns: [
      {
        key: "name",
        label: t("accounting.entities.payments.columns.name"),
        layout: identityColumn,
        sortable: true,
      },
      {
        key: "amount",
        label: t("accounting.entities.payments.columns.amount"),
        type: "currency",
        currencyKey: "currencyId",
        align: "right",
        sortable: true,
      },
      {
        key: "state",
        label: t("accounting.entities.payments.columns.state"),
        type: "status",
        sortable: true,
        ...paymentStateBadges(t),
      },
      {
        key: "date",
        label: t("accounting.journalEntries.date"),
        type: "relative-date",
        sortable: true,
      },
      relationFkColumn(
        "partnerId",
        t("accounting.entities.payments.columns.partnerId"),
        options?.partnerLabelMap,
        relatedColumn,
      ),
      relationFkColumn(
        "journalId",
        t("accounting.entities.payments.columns.journalId"),
        options?.journalLabelMap,
        "min-w-24",
      ),
      relationFkColumn(
        "currencyId",
        t("accounting.entities.payments.columns.currencyId"),
        options?.currencyLabelMap,
        "min-w-20",
      ),
    ],
    emptyMessage: t("accounting.entities.payments.emptyMessage"),
    emptyState: {
      title: t("accounting.entities.payments.emptyMessage"),
      description: t("accounting.entities.payments.description"),
      actionLabel: t("accounting.actions.newPayment"),
      onAction: options?.onEmptyAction,
    },
  },
})

export const paymentTermsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "payment-terms-table",
  title: t("accounting.entities.paymentTerms.title"),
  description: t("accounting.entities.paymentTerms.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.paymentTerms.searchPlaceholder"),
    searchKeys: ["name", "note"],
    columns: [
      { key: "name", label: t("accounting.entities.paymentTerms.columns.name"), width: "min-w-40" },
      { key: "isActive", label: t("accounting.entities.paymentTerms.columns.isActive"), type: "boolean", align: "center" },
      { key: "note", type: "markdown", label: t("accounting.entities.paymentTerms.columns.note"), width: "min-w-48" },
    ],
    emptyMessage: t("accounting.entities.paymentTerms.emptyMessage"),
  },
})

const paymentTermLineValueBadges = (t: TFunction) => ({
  badgeVariants: {
    Balance: "default",
    Percent: "secondary",
    Fixed: "outline",
  },
  badgeLabels: {
    Balance: t("accounting.forms.newPaymentTermLine.fields.valueBalance"),
    Percent: t("accounting.forms.newPaymentTermLine.fields.valuePercent"),
    Fixed: t("accounting.forms.newPaymentTermLine.fields.valueFixed"),
  },
}) as const

export const paymentTermLinesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "payment-term-lines-table",
  title: t("accounting.entities.paymentTerms.lineTitle"),
  description: t("accounting.entities.paymentTerms.lineDescription"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.paymentTerms.searchPlaceholder"),
    searchKeys: ["paymentTermLabel"],
    columns: [
      { key: "paymentTermLabel", label: "Payment term", width: "min-w-40" },
      { key: "value", label: "Type", type: "badge", ...paymentTermLineValueBadges(t) },
      { key: "valueAmount", label: "Amount / %", type: "number", align: "right" },
      { key: "days", label: "Days", type: "number", align: "right" },
      { key: "months", label: "Months", type: "number", align: "right" },
      { key: "sequence", label: "Seq", type: "number", align: "right" },
      { key: "daysAfterEndOfMonth", label: "EOM", type: "boolean", align: "center" },
    ],
    emptyMessage: t("accounting.entities.paymentTerms.emptyMessage"),
  },
})

// ── Fiscal years ─────────────────────────────────────────────────────────────
const fiscalYearStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Draft: "secondary",
    Running: "default",
    Closed: "outline",
    Locked: "destructive",
  },
  badgeLabels: {
    Draft: t("accounting.entities.fiscalYears.states.Draft"),
    Running: t("accounting.entities.fiscalYears.states.Running"),
    Closed: t("accounting.entities.fiscalYears.states.Closed"),
    Locked: t("accounting.entities.fiscalYears.states.Locked"),
  },
}) as const

export const fiscalYearsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "fiscal-years-table",
  title: t("accounting.entities.fiscalYears.title"),
  description: t("accounting.entities.fiscalYears.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.fiscalYears.searchPlaceholder"),
    searchKeys: ["name", "type", "stateLabel"],
    filters: [
      {
        key: "stateLabel",
        label: t("accounting.entities.fiscalYears.filters.state.label"),
        type: "select",
        options: [
          { value: "Draft", label: t("accounting.entities.fiscalYears.filters.state.options.Draft") },
          { value: "Running", label: t("accounting.entities.fiscalYears.filters.state.options.Running") },
          { value: "Closed", label: t("accounting.entities.fiscalYears.filters.state.options.Closed") },
          { value: "Locked", label: t("accounting.entities.fiscalYears.filters.state.options.Locked") },
        ],
      },
    ],
    columns: [
      { key: "name", label: t("accounting.entities.fiscalYears.columns.name"), width: "min-w-36" },
      { key: "dateFrom", label: t("accounting.entities.fiscalYears.columns.dateFrom"), type: "date" },
      { key: "dateTo", label: t("accounting.entities.fiscalYears.columns.dateTo"), type: "date" },
      {
        key: "stateLabel",
        label: t("accounting.entities.fiscalYears.columns.state"),
        type: "badge",
        ...fiscalYearStateBadges(t),
      },
      { key: "type", label: t("accounting.entities.fiscalYears.columns.type"), width: "min-w-24" },
      {
        key: "isAdjustment",
        label: t("accounting.entities.fiscalYears.columns.isAdjustment"),
        type: "boolean",
        align: "center",
      },
    ],
    emptyMessage: t("accounting.entities.fiscalYears.emptyMessage"),
  },
})

// ── Account periods (within fiscal years) ───────────────────────────────────
const accountPeriodStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Draft: "secondary",
    Open: "default",
    Closed: "outline",
  },
  badgeLabels: {
    Draft: t("accounting.entities.accountPeriods.states.Draft"),
    Open: t("accounting.entities.accountPeriods.states.Open"),
    Closed: t("accounting.entities.accountPeriods.states.Closed"),
  },
}) as const

export const accountPeriodsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "account-periods-table",
  title: t("accounting.entities.accountPeriods.title"),
  description: t("accounting.entities.accountPeriods.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.accountPeriods.searchPlaceholder"),
    searchKeys: ["name", "code", "stateLabel", "fiscalYearLabel"],
    filters: [
      {
        key: "stateLabel",
        label: t("accounting.entities.accountPeriods.filters.state.label"),
        type: "select",
        options: [
          { value: "Draft", label: t("accounting.entities.accountPeriods.filters.state.options.Draft") },
          { value: "Open", label: t("accounting.entities.accountPeriods.filters.state.options.Open") },
          { value: "Closed", label: t("accounting.entities.accountPeriods.filters.state.options.Closed") },
        ],
      },
    ],
    columns: [
      { key: "name", label: t("accounting.entities.accountPeriods.columns.name"), width: "min-w-32" },
      { key: "code", label: t("accounting.entities.accountPeriods.columns.code"), width: "min-w-24" },
      {
        key: "fiscalYearLabel",
        label: t("accounting.entities.accountPeriods.columns.fiscalYear"),
        width: "min-w-28",
      },
      { key: "dateFrom", label: t("accounting.entities.accountPeriods.columns.dateFrom"), type: "date" },
      { key: "dateTo", label: t("accounting.entities.accountPeriods.columns.dateTo"), type: "date" },
      {
        key: "stateLabel",
        label: t("accounting.entities.accountPeriods.columns.state"),
        type: "badge",
        ...accountPeriodStateBadges(t),
      },
      {
        key: "isAdjustment",
        label: t("accounting.entities.accountPeriods.columns.isAdjustment"),
        type: "boolean",
        align: "center",
      },
    ],
    emptyMessage: t("accounting.entities.accountPeriods.emptyMessage"),
  },
})

// ── Analytic lines ───────────────────────────────────────────────────────────
export type AnalyticLinesTableConfigOptions = Pick<AccountingRelationLabelMaps, "accountLabelMap">

export const analyticLinesTableConfig = (
  t: TFunction,
  options?: AnalyticLinesTableConfigOptions,
): EntityViewConfig => ({
  id: "analytic-lines-table",
  title: t("accounting.entities.analyticLines.title"),
  description: t("accounting.entities.analyticLines.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.analyticLines.searchPlaceholder"),
    searchKeys: ["name", "description"],
    columns: [
      { key: "name", label: t("accounting.entities.analyticLines.columns.name"), layout: identityColumn },
      relationFkColumn(
        "accountId",
        t("accounting.entities.analyticLines.columns.accountId"),
        options?.accountLabelMap,
        "min-w-28",
      ),
      { key: "amount", label: t("accounting.entities.analyticLines.columns.amount"), type: "currency", currencyKey: "currencyId", align: "right" },
      { key: "date", label: t("accounting.entities.analyticLines.columns.date"), type: "date" },
    ],
    emptyMessage: t("accounting.entities.analyticLines.emptyMessage"),
  },
})

// ── Analytic distribution models ──────────────────────────────────────────────
export const analyticDistributionModelsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "analytic-distribution-models-table",
  title: t("accounting.entities.analyticDistributionModels.title"),
  description: t("accounting.entities.analyticDistributionModels.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.analyticDistributionModels.searchPlaceholder"),
    searchKeys: ["name", "analyticDistribution"],
    columns: [
      { key: "name", label: t("accounting.entities.analyticDistributionModels.columns.name"), width: "min-w-32" },
      {
        key: "isActive",
        label: t("accounting.entities.analyticDistributionModels.columns.isActive"),
        type: "boolean",
      },
      {
        key: "analyticPrecision",
        label: t("accounting.entities.analyticDistributionModels.columns.analyticPrecision"),
        type: "number",
        align: "right",
      },
      {
        key: "analyticDistribution",
        label: t("accounting.entities.analyticDistributionModels.columns.analyticDistribution"),
        width: "min-w-48",
      },
    ],
    emptyMessage: t("accounting.entities.analyticDistributionModels.emptyMessage"),
  },
})

// ── Reconciliation widgets ────────────────────────────────────────────────────
export const reconciliationWidgetsTableConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "accountLabelMap" | "partnerLabelMap">,
): EntityViewConfig => ({
  id: "reconciliation-widgets-table",
  title: t("accounting.entities.reconciliationWidgets.title"),
  description: t("accounting.entities.reconciliationWidgets.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.reconciliationWidgets.searchPlaceholder"),
    searchKeys: ["mode", "accountId"],
    columns: [
      relationFkColumn(
        "accountId",
        t("accounting.entities.reconciliationWidgets.columns.accountId"),
        options?.accountLabelMap,
        "min-w-24",
      ),
      {
        key: "mode",
        label: t("accounting.entities.reconciliationWidgets.columns.mode"),
        width: "min-w-28",
      },
      {
        key: "toCheck",
        label: t("accounting.entities.reconciliationWidgets.columns.toCheck"),
        type: "boolean",
      },
      relationFkColumn(
        "partnerId",
        t("accounting.entities.reconciliationWidgets.columns.partnerId"),
        options?.partnerLabelMap,
        "min-w-24",
      ),
      {
        key: "moveLineIds",
        label: t("accounting.entities.reconciliationWidgets.columns.moveLineIds"),
        width: "min-w-40",
      },
    ],
    emptyMessage: t("accounting.entities.reconciliationWidgets.emptyMessage"),
  },
})

// ── Account journals ──────────────────────────────────────────────────────────
export const accountJournalsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "account-journals-table",
  title: t("accounting.entities.journals.title"),
  description: t("accounting.entities.journals.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.journals.searchPlaceholder"),
    searchKeys: ["name", "code"],
    columns: [
      { key: "code", label: t("accounting.entities.journals.columns.code"), width: "min-w-20" },
      { key: "name", label: t("accounting.entities.journals.columns.name"), layout: identityColumn },
      { key: "type", label: t("accounting.entities.journals.columns.type"), width: "min-w-24" },
      { key: "active", label: t("accounting.entities.journals.columns.active"), type: "boolean", align: "center" },
    ],
    emptyMessage: t("accounting.entities.journals.emptyMessage"),
  },
})

// ── Account move lines ────────────────────────────────────────────────────────
export type AccountMoveLinesTableConfigOptions = Pick<
  AccountingRelationLabelMaps,
  "accountLabelMap" | "sourceDocumentLabelMap"
> & {
  productSkus?: ReadonlyMap<string, string>
  renderSources?: (row: EntityRow) => ReactNode
}

export const accountMoveLinesTableConfig = (
  t: TFunction,
  options?: AccountMoveLinesTableConfigOptions,
): EntityViewConfig => ({
  id: "account-move-lines-table",
  title: t("accounting.entities.moveLines.title"),
  description: t("accounting.entities.moveLines.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.moveLines.searchPlaceholder"),
    searchKeys: ["name", "ref", "ref_", "moveId", "accountId"],
    columns: [
      relationFkColumn(
        "moveId",
        t("accounting.entities.moveLines.columns.moveId"),
        options?.sourceDocumentLabelMap,
        relatedColumn,
      ),
      relationFkColumn(
        "accountId",
        t("accounting.entities.moveLines.columns.accountId"),
        options?.accountLabelMap,
        relatedColumn,
      ),
      { key: "name", label: t("accounting.entities.moveLines.columns.name"), layout: identityColumn },
      {
        key: "ref",
        label: t("accounting.journalEntries.ref"),
        layout: relatedColumn,
        render: (value, row) => ledgerReference(value, row.ref_) ?? "—",
      },
      ...(options?.productSkus?.size ? [{
        key: "productSku",
        label: t("accounting.ledger.currentSku", { defaultValue: "Current SKU" }),
        layout: relatedColumn,
        sortable: false,
        render: (_: unknown, row: EntityRow) => {
          const product = ledgerProductSku(getRowField(row, "productId"), options.productSkus)
          return product
            ? createElement("a", { className: "underline underline-offset-4", href: product.href }, product.sku)
            : "—"
        },
      }] : []),
      { key: "debit", label: t("accounting.entities.moveLines.columns.debit"), layout: currencyColumn, type: "currency", currencyKey: "companyCurrencyId", align: "right" },
      { key: "credit", label: t("accounting.entities.moveLines.columns.credit"), layout: currencyColumn, type: "currency", currencyKey: "companyCurrencyId", align: "right" },
      ...(options?.renderSources ? [{
        key: "ledgerSources",
        label: t("businessHistory.sources"),
        sensitive: true,
        sortable: false,
        render: (_: unknown, row: EntityRow) => options.renderSources?.(row),
      }] : []),
    ],
    emptyMessage: t("accounting.entities.moveLines.emptyMessage"),
  },
})

// ── Journal entries (account moves) ───────────────────────────────────────────
const moveStateBadges = (t: TFunction) => {
  const draft = t("accounting.journalEntries.states.draft", { defaultValue: "Draft" })
  const posted = t("accounting.journalEntries.states.posted", { defaultValue: "Posted" })
  const cancelled = t("accounting.journalEntries.states.cancelled", { defaultValue: "Cancelled" })
  return {
    badgeVariants: {
      Draft: "secondary",
      Posted: "default",
      Cancelled: "destructive",
      draft: "secondary",
      posted: "default",
      cancel: "destructive",
    },
    badgeLabels: {
      Draft: draft,
      Posted: posted,
      Cancelled: cancelled,
      draft,
      posted,
      cancel: cancelled,
    },
  } as const
}

const movePaymentStateBadges = (t: TFunction) => {
  const notPaid = t("accounting.invoices.paymentStates.notPaid", { defaultValue: "Not paid" })
  const unpaid = t("accounting.invoices.paymentStates.unpaid", { defaultValue: "Unpaid" })
  const paid = t("accounting.invoices.paymentStates.paid", { defaultValue: "Paid" })
  const partial = t("accounting.invoices.paymentStates.partial", { defaultValue: "Partial" })
  const reversed = t("accounting.invoices.paymentStates.reversed", { defaultValue: "Reversed" })
  return {
    badgeVariants: {
      NotPaid: "destructive",
      Paid: "default",
      Partial: "outline",
      Reversed: "secondary",
      not_paid: "destructive",
      partial: "outline",
      paid: "default",
      reversed: "secondary",
    },
    badgeLabels: {
      NotPaid: notPaid,
      Paid: paid,
      Partial: partial,
      Reversed: reversed,
      not_paid: unpaid,
      partial,
      paid,
      reversed,
    },
  } as const
}

export type JournalEntriesTableConfigOptions = {
  onEmptyAction?: () => void
}

export const accountMoveDetailConfig = (t: TFunction): EntityDetailConfig => ({
  mode: "detail",
  sections: [
    {
      id: "header",
      fields: [
        { key: "name", label: t("accounting.journalEntries.entryNumber") },
        { key: "ref", label: t("accounting.journalEntries.ref") },
        {
          key: "state",
          label: t("accounting.journalEntries.state"),
          type: "badge",
          ...moveStateBadges(t),
        },
        { key: "moveType", label: t("accounting.journalEntries.type") },
      ],
    },
    {
      id: "dates",
      fields: [
        { key: "date", label: t("accounting.journalEntries.date"), type: "relative-date" },
        { key: "invoiceDate", label: t("accounting.invoices.issueDate"), type: "relative-date" },
        { key: "invoiceDateDue", label: t("accounting.invoices.dueDate"), type: "relative-date" },
      ],
    },
    {
      id: "amounts",
      fields: [
        { key: "invoicePartnerDisplayName", label: t("accounting.journalEntries.partner") },
        { key: "amountTotal", label: t("accounting.journalEntries.total"), type: "currency", currencyKey: "currencyId" },
        { key: "amountResidual", label: t("accounting.journalEntries.residual"), type: "currency", currencyKey: "currencyId" },
        {
          key: "paymentState",
          label: t("accounting.invoices.paymentState"),
          type: "badge",
          ...movePaymentStateBadges(t),
        },
      ],
    },
  ],
})

export const accountingJournalEntriesTableConfig = (
  t: TFunction,
  options?: JournalEntriesTableConfigOptions,
): EntityViewConfig => ({
  id: "journal-entries-table",
  entityType: "account_move",
  title: t("accounting.journalEntries.title"),
  description: t("accounting.journalEntries.title"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.journalEntries.searchPlaceholder"),
    searchKeys: ["name", "ref", "invoicePartnerDisplayName"],
    filters: [
      {
        key: "state",
        label: t("accounting.journalEntries.state"),
        type: "select",
        options: [
          { value: "Draft", label: t("accounting.journalEntries.states.draft", { defaultValue: "Draft" }) },
          { value: "Posted", label: t("accounting.journalEntries.states.posted", { defaultValue: "Posted" }) },
          { value: "Cancelled", label: t("accounting.journalEntries.states.cancelled", { defaultValue: "Cancelled" }) },
        ],
      },
      {
        key: "moveType",
        label: t("accounting.journalEntries.type"),
        type: "select",
        options: [
          { value: "Entry", label: t("accounting.journalEntries.types.entry", { defaultValue: "Journal Entry" }) },
          { value: "OutInvoice", label: t("accounting.journalEntries.types.outInvoice", { defaultValue: "Customer Invoice" }) },
          { value: "InInvoice", label: t("accounting.journalEntries.types.inInvoice", { defaultValue: "Vendor Bill" }) },
          { value: "OutRefund", label: t("accounting.journalEntries.types.outRefund", { defaultValue: "Credit Note" }) },
          { value: "InRefund", label: t("accounting.journalEntries.types.inRefund", { defaultValue: "Vendor Credit" }) },
        ],
      },
    ],
    columns: [
      {
        key: "name",
        label: t("accounting.journalEntries.entryNumber"),
        width: "min-w-32",
        sortable: true,
      },
      {
        key: "date",
        label: t("accounting.journalEntries.date"),
        type: "relative-date",
        sortable: true,
      },
      { key: "ref", label: t("accounting.journalEntries.ref"), width: "min-w-28" },
      { key: "invoicePartnerDisplayName", label: t("accounting.journalEntries.partner") },
      {
        key: "amountTotal",
        label: t("accounting.journalEntries.total"),
        type: "currency",
        currencyKey: "currencyId",
        align: "right",
        sortable: true,
      },
      {
        key: "state",
        label: t("accounting.journalEntries.state"),
        type: "status",
        sortable: true,
        ...moveStateBadges(t),
      },
      {
        key: "paymentState",
        label: t("accounting.invoices.paymentState"),
        type: "badge",
        ...movePaymentStateBadges(t),
      },
    ],
    emptyMessage: t("accounting.journalEntries.noResults"),
    emptyState: {
      title: t("accounting.journalEntries.noResults"),
      description: t("accounting.journalEntries.title"),
      actionLabel: t("accounting.actions.newEntry"),
      onAction: options?.onEmptyAction,
    },
  },
})

// ── Registry ──────────────────────────────────────────────────────────────────
export const accountingEntityConfigs = (t: TFunction): Record<string, EntityViewConfig> => ({
  "bank-statements-table": bankStatementsTableConfig(t),
  "fiscal-years-table": fiscalYearsTableConfig(t),
  "account-periods-table": accountPeriodsTableConfig(t),
  "fixed-assets-table": fixedAssetsTableConfig(t),
  "depreciation-lines-table": depreciationLinesTableConfig(t),
  "account-payments-table": accountPaymentsTableConfig(t),
  "payment-terms-table": paymentTermsTableConfig(t),
  "payment-term-lines-table": paymentTermLinesTableConfig(t),
  "account-journals-table": accountJournalsTableConfig(t),
  "account-move-lines-table": accountMoveLinesTableConfig(t),
  "journal-entries-table": accountingJournalEntriesTableConfig(t),
  "analytic-lines-table": analyticLinesTableConfig(t),
  "analytic-distribution-models-table": analyticDistributionModelsTableConfig(t),
  "reconciliation-widgets-table": reconciliationWidgetsTableConfig(t),
  "intercompany-rules-table": intercompanyRulesTableConfig(t),
  "intercompany-transactions-table": intercompanyTransactionsTableConfig(t),
  "fx-revaluation-runs-table": fxRevaluationRunsTableConfig(t),
  "partner-credit-controls-table": partnerCreditControlsTableConfig(t),
  "amortization-schedules-table": amortizationSchedulesTableConfig(t),
  "amortization-lines-table": amortizationLinesTableConfig(t),
})

export const fxRevaluationRunsTableConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "sourceDocumentLabelMap">,
): EntityViewConfig => ({
  id: "fx-revaluation-runs-table",
  title: t("accounting.fxRevaluation.runsTitle"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.fxRevaluation.searchRuns"),
    searchKeys: ["currencyCode", "reference", "moveId"],
    columns: [
      { key: "currencyCode", label: t("accounting.fxRevaluation.colCurrency"), width: "min-w-24" },
      {
        key: "netAdjustment",
        label: t("accounting.fxRevaluation.colNet"),
        type: "number",
        align: "right",
        width: "min-w-28",
      },
      relationFkColumn(
        "moveId",
        t("accounting.fxRevaluation.colMove"),
        options?.sourceDocumentLabelMap,
        "min-w-28",
      ),
      { key: "reference", label: t("accounting.fxRevaluation.colReference"), width: "min-w-40" },
    ],
    emptyMessage: t("accounting.fxRevaluation.runsEmpty"),
  },
})

export const partnerCreditControlsTableConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "partnerLabelMap">,
): EntityViewConfig => ({
  id: "partner-credit-controls-table",
  title: t("accounting.creditControl.listTitle"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.creditControl.searchPlaceholder"),
    searchKeys: ["partnerId", "notes"],
    columns: [
      relationFkColumn(
        "partnerId",
        t("accounting.creditControl.colPartner"),
        options?.partnerLabelMap,
        relatedColumn,
      ),
      {
        key: "creditLimit",
        label: t("accounting.creditControl.colLimit"),
        type: "number",
        align: "right",
        layout: currencyColumn,
      },
      {
        key: "paymentHold",
        label: t("accounting.creditControl.colHold"),
        type: "boolean",
        align: "center",
        layout: entityColumnLayouts.flag,
      },
      { key: "notes", type: "markdown", label: t("accounting.creditControl.colNotes"), layout: entityColumnLayouts.description },
    ],
    emptyMessage: t("accounting.creditControl.listEmpty"),
  },
})

export const amortizationSchedulesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "amortization-schedules-table",
  title: t("accounting.amortization.schedulesTitle"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.amortization.searchSchedules"),
    searchKeys: ["description", "scheduleKind", "state"],
    columns: [
      {
        key: "scheduleKind",
        label: t("accounting.amortization.colKind"),
        type: "badge",
        layout: entityColumnLayouts.status,
        badgeLabels: {
          accrual: t("accounting.amortization.kind.accrual"),
          prepaid: t("accounting.amortization.kind.prepaid"),
        },
      },
      { key: "description", type: "markdown", label: t("accounting.amortization.colDescription"), layout: entityColumnLayouts.description },
      {
        key: "totalAmount",
        label: t("accounting.amortization.colTotal"),
        type: "number",
        align: "right",
        layout: currencyColumn,
      },
      {
        key: "remainingAmount",
        label: t("accounting.amortization.colRemaining"),
        type: "number",
        align: "right",
        layout: currencyColumn,
      },
      { key: "state", label: t("accounting.amortization.colState"), type: "badge", layout: entityColumnLayouts.status },
    ],
    emptyMessage: t("accounting.amortization.schedulesEmpty"),
  },
})

export const amortizationLinesTableConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "scheduleLabelMap">,
): EntityViewConfig => ({
  id: "amortization-lines-table",
  title: t("accounting.amortization.linesTitle"),
  description: t("accounting.amortization.linesDescription"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.amortization.searchLines"),
    searchKeys: ["scheduleId", "sequence"],
    columns: [
      relationFkColumn(
        "scheduleId",
        t("accounting.amortization.colSchedule"),
        options?.scheduleLabelMap,
        "min-w-28",
      ),
      {
        key: "sequence",
        label: t("accounting.amortization.colSequence"),
        type: "number",
        align: "right",
        width: "min-w-20",
      },
      {
        key: "amount",
        label: t("accounting.amortization.colAmount"),
        type: "number",
        align: "right",
        width: "min-w-28",
      },
    ],
    emptyMessage: t("accounting.amortization.linesEmpty"),
  },
})

// ── Intercompany Rules ───────────────────────────────────────────────────────
const intercompanyRuleTypeBadges = (t: TFunction) => ({
  badgeVariants: {
    Sale: "default",
    Purchase: "secondary",
    Transfer: "outline",
    Service: "default",
  },
  badgeLabels: {
    Sale: t("accounting.entities.intercompanyRules.states.Sale"),
    Purchase: t("accounting.entities.intercompanyRules.states.Purchase"),
    Transfer: t("accounting.entities.intercompanyRules.states.Transfer"),
    Service: t("accounting.entities.intercompanyRules.states.Service"),
  },
}) as const

export const intercompanyRulesTableConfig = (
  t: TFunction,
  options?: Pick<AccountingRelationLabelMaps, "companyLabelMap">,
): EntityViewConfig => ({
  id: "intercompany-rules-table",
  title: t("accounting.entities.intercompanyRules.title"),
  description: t("accounting.entities.intercompanyRules.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.intercompanyRules.searchPlaceholder"),
    searchKeys: ["name"],
    filters: [
      {
        key: "ruleType",
        label: t("accounting.entities.intercompanyRules.filters.ruleType.label"),
        type: "select",
        options: [
          { value: "Sale", label: t("accounting.entities.intercompanyRules.filters.ruleType.options.Sale") },
          { value: "Purchase", label: t("accounting.entities.intercompanyRules.filters.ruleType.options.Purchase") },
          { value: "Transfer", label: t("accounting.entities.intercompanyRules.filters.ruleType.options.Transfer") },
          { value: "Service", label: t("accounting.entities.intercompanyRules.filters.ruleType.options.Service") },
        ],
      },
      {
        key: "isActive",
        label: t("accounting.entities.intercompanyRules.filters.isActive.label"),
        type: "select",
        options: [
          { value: "true", label: t("accounting.entities.intercompanyRules.filters.isActive.options.true") },
          { value: "false", label: t("accounting.entities.intercompanyRules.filters.isActive.options.false") },
        ],
      },
    ],
    columns: [
      { key: "name", label: t("accounting.entities.intercompanyRules.columns.name"), width: "min-w-40" },
      { key: "ruleType", label: t("accounting.entities.intercompanyRules.columns.ruleType"), type: "badge", ...intercompanyRuleTypeBadges(t) },
      relationFkColumn(
        "sourceCompanyId",
        t("accounting.entities.intercompanyRules.columns.sourceCompanyId"),
        options?.companyLabelMap,
        "min-w-32",
      ),
      relationFkColumn(
        "destinationCompanyId",
        t("accounting.entities.intercompanyRules.columns.destinationCompanyId"),
        options?.companyLabelMap,
        "min-w-32",
      ),
      { key: "isActive", label: t("accounting.entities.intercompanyRules.columns.isActive"), type: "boolean", align: "center" },
      { key: "autoValidation", label: t("accounting.entities.intercompanyRules.columns.autoValidation"), type: "boolean", align: "center" },
      { key: "autoGenerateInvoice", label: t("accounting.entities.intercompanyRules.columns.autoGenerateInvoice"), type: "boolean", align: "center" },
      { key: "autoGenerateBill", label: t("accounting.entities.intercompanyRules.columns.autoGenerateBill"), type: "boolean", align: "center" },
    ],
    emptyMessage: t("accounting.entities.intercompanyRules.emptyMessage"),
  },
})

// ── Intercompany Transactions ──────────────────────────────────────────────────
const intercompanyTransactionStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Draft: "secondary",
    Pending: "outline",
    Approved: "default",
    Processing: "default",
    Completed: "default",
    Error: "destructive",
    Cancelled: "outline",
  },
  badgeLabels: {
    Draft: t("accounting.entities.intercompanyTransactions.states.Draft"),
    Pending: t("accounting.entities.intercompanyTransactions.states.Pending"),
    Approved: t("accounting.entities.intercompanyTransactions.states.Approved"),
    Processing: t("accounting.entities.intercompanyTransactions.states.Processing"),
    Completed: t("accounting.entities.intercompanyTransactions.states.Completed"),
    Error: t("accounting.entities.intercompanyTransactions.states.Error"),
    Cancelled: t("accounting.entities.intercompanyTransactions.states.Cancelled"),
  },
}) as const

const intercompanyTransactionTypeBadges = (t: TFunction) => ({
  badgeVariants: {
    Sale: "default",
    Purchase: "secondary",
    Transfer: "outline",
    Service: "default",
  },
  badgeLabels: {
    Sale: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Sale"),
    Purchase: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Purchase"),
    Transfer: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Transfer"),
    Service: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Service"),
  },
}) as const

export type IntercompanyTransactionsTableConfigOptions = Pick<
  AccountingRelationLabelMaps,
  "sourceDocumentLabelMap" | "companyLabelMap" | "currencyLabelMap"
>

export const intercompanyTransactionsTableConfig = (
  t: TFunction,
  options?: IntercompanyTransactionsTableConfigOptions,
): EntityViewConfig => ({
  id: "intercompany-transactions-table",
  title: t("accounting.entities.intercompanyTransactions.title"),
  description: t("accounting.entities.intercompanyTransactions.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("accounting.entities.intercompanyTransactions.searchPlaceholder"),
    searchKeys: ["originDocumentId", "originDocumentModel"],
    filters: [
      {
        key: "state",
        label: t("accounting.entities.intercompanyTransactions.filters.state.label"),
        type: "select",
        options: [
          { value: "Draft", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Draft") },
          { value: "Pending", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Pending") },
          { value: "Approved", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Approved") },
          { value: "Processing", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Processing") },
          { value: "Completed", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Completed") },
          { value: "Error", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Error") },
          { value: "Cancelled", label: t("accounting.entities.intercompanyTransactions.filters.state.options.Cancelled") },
        ],
      },
      {
        key: "transactionType",
        label: t("accounting.entities.intercompanyTransactions.filters.transactionType.label"),
        type: "select",
        options: [
          { value: "Sale", label: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Sale") },
          { value: "Purchase", label: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Purchase") },
          { value: "Transfer", label: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Transfer") },
          { value: "Service", label: t("accounting.entities.intercompanyTransactions.filters.transactionType.options.Service") },
        ],
      },
    ],
    columns: [
      relationFkColumn(
        "originDocumentId",
        t("accounting.entities.intercompanyTransactions.columns.originDocumentId"),
        options?.sourceDocumentLabelMap,
        "min-w-28",
      ),
      { key: "originDocumentModel", label: t("accounting.entities.intercompanyTransactions.columns.originDocumentModel"), width: "min-w-32" },
      relationFkColumn(
        "destinationCompanyId",
        t("accounting.entities.intercompanyTransactions.columns.destinationCompanyId"),
        options?.companyLabelMap,
        "min-w-32",
      ),
      { key: "amount", label: t("accounting.entities.intercompanyTransactions.columns.amount"), type: "currency", currencyKey: "currencyId", align: "right" },
      relationFkColumn(
        "currencyId",
        t("accounting.entities.intercompanyTransactions.columns.currencyId"),
        options?.currencyLabelMap,
        "min-w-24",
      ),
      { key: "transactionType", label: t("accounting.entities.intercompanyTransactions.columns.transactionType"), type: "badge", ...intercompanyTransactionTypeBadges(t) },
      { key: "state", label: t("accounting.entities.intercompanyTransactions.columns.state"), type: "badge", ...intercompanyTransactionStateBadges(t) },
      { key: "autoProcess", label: t("accounting.entities.intercompanyTransactions.columns.autoProcess"), type: "boolean", align: "center" },
      { key: "requiresApproval", label: t("accounting.entities.intercompanyTransactions.columns.requiresApproval"), type: "boolean", align: "center" },
    ],
    emptyMessage: t("accounting.entities.intercompanyTransactions.emptyMessage"),
  },
})

/** ID→label map from a select's `{ value, label }` options (the lists screens already load). */
export function labelMapFromOptions(
  options: ReadonlyArray<{ value: string; label: string }> | undefined,
): Map<string, string> {
  const map = new Map<string, string>()
  for (const option of options ?? []) {
    if (option.value !== "" && option.label.trim() !== "") map.set(option.value, option.label)
  }
  return map
}
