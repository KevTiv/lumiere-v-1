import type { TFunction } from "i18next"
import type { FormConfig, FormField } from "../form-types"

export const newTaxForm = (t: TFunction): FormConfig => ({
  id: "new-tax",
  title: t("accounting.forms.newTax.title"),
  description: t("accounting.forms.newTax.description"),
  submitLabel: t("accounting.forms.newTax.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "config",
      title: t("accounting.forms.newTax.sections.config"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newTax.fields.name"),
          placeholder: t("accounting.forms.newTax.fields.namePlaceholder"),
          required: true,
          width: "1/2",
        },
        {
          id: "amount",
          name: "amount",
          type: "number",
          label: t("accounting.forms.newTax.fields.amount"),
          placeholder: "15",
          required: true,
          width: "1/4",
          validation: { min: 0, max: 100 },
        },
        {
          id: "type-tax-use",
          name: "typeTaxUse",
          type: "select",
          label: t("accounting.forms.newTax.fields.taxType"),
          required: true,
          width: "1/4",
          defaultValue: "sale",
          options: [
            { value: "sale", label: t("accounting.forms.newTax.fields.options.sale") },
            { value: "purchase", label: t("accounting.forms.newTax.fields.options.purchase") },
            { value: "none", label: t("accounting.forms.newTax.fields.options.none") },
          ],
        },
        {
          id: "amount-type",
          name: "amountType",
          type: "select",
          label: t("accounting.forms.newTax.fields.computation"),
          width: "1/2",
          defaultValue: "percent",
          options: [
            { value: "percent", label: t("accounting.forms.newTax.fields.options.percent") },
            { value: "fixed", label: t("accounting.forms.newTax.fields.options.fixed") },
            { value: "division", label: t("accounting.forms.newTax.fields.options.division") },
          ],
        },
        {
          id: "price-include",
          name: "priceInclude",
          type: "switch",
          label: t("accounting.forms.newTax.fields.priceInclude"),
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("accounting.forms.newTax.fields.description"),
          placeholder: t("accounting.forms.newTax.fields.descriptionPlaceholder"),
          width: "full",
        },
        {
          id: "sequence",
          name: "sequence",
          type: "hidden",
          defaultValue: "1",
        },
        {
          id: "tax-group-id",
          name: "taxGroupId",
          type: "hidden",
          defaultValue: "",
        },
        {
          id: "country-id",
          name: "countryId",
          type: "hidden",
          defaultValue: "",
        },
        {
          id: "country-code",
          name: "countryCode",
          type: "hidden",
          defaultValue: "",
        },
      ],
    },
  ],
})

const fiscalYearFormFields = (t: TFunction) =>
  [
    {
      id: "name",
      name: "name",
      type: "text" as const,
      label: t("accounting.forms.fiscalYear.fields.name"),
      placeholder: t("accounting.forms.fiscalYear.fields.namePlaceholder"),
      required: true,
      width: "full" as const,
    },
    {
      id: "dateFrom",
      name: "dateFrom",
      type: "datetime" as const,
      label: t("accounting.forms.fiscalYear.fields.dateFrom"),
      required: true,
      width: "1/2" as const,
    },
    {
      id: "dateTo",
      name: "dateTo",
      type: "datetime" as const,
      label: t("accounting.forms.fiscalYear.fields.dateTo"),
      required: true,
      width: "1/2" as const,
    },
    {
      id: "fiscalYearType",
      name: "fiscalYearType",
      type: "select" as const,
      label: t("accounting.forms.fiscalYear.fields.fiscalYearType"),
      required: true,
      width: "1/2" as const,
      options: [
        { value: "standard", label: "Standard" },
        { value: "adjustment", label: "Adjustment" },
        { value: "opening", label: "Opening" },
        { value: "closing", label: "Closing" },
      ],
    },
    {
      id: "isAdjustment",
      name: "isAdjustment",
      type: "checkbox" as const,
      label: t("accounting.forms.fiscalYear.fields.isAdjustment"),
      width: "1/2" as const,
    },
    {
      id: "notes",
      name: "notes",
      type: "textarea" as const,
      label: t("accounting.forms.fiscalYear.fields.notes"),
      placeholder: t("accounting.forms.fiscalYear.fields.notesPlaceholder"),
      width: "full" as const,
      rows: 2,
    },
  ] as const

export const newFiscalYearForm = (t: TFunction): FormConfig => ({
  id: "new-fiscal-year",
  title: t("accounting.forms.fiscalYear.title"),
  description: t("accounting.forms.fiscalYear.description"),
  submitLabel: t("accounting.forms.fiscalYear.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.fiscalYear.sections.main"),
      fields: [...fiscalYearFormFields(t)],
    },
  ],
})

export const editFiscalYearForm = (t: TFunction): FormConfig => ({
  id: "edit-fiscal-year",
  title: t("accounting.forms.fiscalYear.editTitle"),
  description: t("accounting.forms.fiscalYear.description"),
  submitLabel: t("accounting.forms.fiscalYear.submitEditLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.fiscalYear.sections.main"),
      fields: [
        {
          id: "fiscalYearId",
          name: "fiscalYearId",
          type: "hidden",
          defaultValue: "",
        },
        ...fiscalYearFormFields(t),
      ],
    },
  ],
})

const accountPeriodFormFields = (t: TFunction): FormField[] => [
  {
    id: "name",
    name: "name",
    type: "text",
    label: t("accounting.forms.accountPeriod.fields.name"),
    placeholder: t("accounting.forms.accountPeriod.fields.namePlaceholder"),
    required: true,
    width: "full",
  },
  {
    id: "code",
    name: "code",
    type: "text",
    label: t("accounting.forms.accountPeriod.fields.code"),
    placeholder: t("accounting.forms.accountPeriod.fields.codePlaceholder"),
    required: true,
    width: "1/2",
  },
  {
    id: "fiscalYearId",
    name: "fiscalYearId",
    type: "select",
    label: t("accounting.forms.accountPeriod.fields.fiscalYearId"),
    required: true,
    width: "1/2",
    options: [{ value: "", label: t("accounting.forms.accountPeriod.fields.fiscalYearPlaceholder"), disabled: true }],
  },
  {
    id: "dateFrom",
    name: "dateFrom",
    type: "datetime",
    label: t("accounting.forms.accountPeriod.fields.dateFrom"),
    required: true,
    width: "1/2",
  },
  {
    id: "dateTo",
    name: "dateTo",
    type: "datetime",
    label: t("accounting.forms.accountPeriod.fields.dateTo"),
    required: true,
    width: "1/2",
  },
  {
    id: "isAdjustment",
    name: "isAdjustment",
    type: "checkbox",
    label: t("accounting.forms.accountPeriod.fields.isAdjustment"),
    width: "full",
  },
  {
    id: "notes",
    name: "notes",
    type: "textarea",
    label: t("accounting.forms.accountPeriod.fields.notes"),
    placeholder: t("accounting.forms.accountPeriod.fields.notesPlaceholder"),
    width: "full",
    rows: 2,
  },
]

export const newAccountPeriodForm = (t: TFunction): FormConfig => ({
  id: "new-account-period",
  title: t("accounting.forms.accountPeriod.title"),
  description: t("accounting.forms.accountPeriod.description"),
  submitLabel: t("accounting.forms.accountPeriod.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.accountPeriod.sections.main"),
      fields: accountPeriodFormFields(t),
    },
  ],
})

export const editAccountPeriodForm = (t: TFunction): FormConfig => ({
  id: "edit-account-period",
  title: t("accounting.forms.accountPeriod.editTitle"),
  description: t("accounting.forms.accountPeriod.editDescription"),
  submitLabel: t("accounting.forms.accountPeriod.submitEditLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.accountPeriod.sections.main"),
      fields: [
        {
          id: "accountPeriodId",
          name: "accountPeriodId",
          type: "hidden",
          defaultValue: "",
        },
        ...accountPeriodFormFields(t).filter((f) => f.name !== "fiscalYearId"),
      ],
    },
  ],
})
