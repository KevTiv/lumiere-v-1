import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"

export const newBudgetForm = (t: TFunction): FormConfig => ({
  id: "new-budget",
  title: t("accounting.forms.newBudget.title"),
  description: t("accounting.forms.newBudget.description"),
  submitLabel: t("accounting.forms.newBudget.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "info",
      title: t("accounting.forms.newBudget.sections.info"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newBudget.fields.name"),
          placeholder: t("accounting.forms.newBudget.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "date-from",
          name: "dateFrom",
          type: "date",
          label: t("accounting.forms.newBudget.fields.dateFrom"),
          required: true,
          width: "1/2",
        },
        {
          id: "date-to",
          name: "dateTo",
          type: "date",
          label: t("accounting.forms.newBudget.fields.dateTo"),
          required: true,
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("accounting.forms.newBudget.fields.description"),
          placeholder: t("accounting.forms.newBudget.fields.descriptionPlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

/** Budget position (budget post) — create or edit; empty `postId` means create. */

export const budgetPostForm = (t: TFunction): FormConfig => ({
  id: "budget-post",
  title: t("accounting.forms.budgetPost.title"),
  description: t("accounting.forms.budgetPost.description"),
  submitLabel: t("accounting.forms.budgetPost.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.budgetPost.sections.main"),
      fields: [
        { id: "postId", name: "postId", type: "hidden", defaultValue: "" },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.budgetPost.fields.name"),
          placeholder: t("accounting.forms.budgetPost.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.budgetPost.fields.code"),
          placeholder: t("accounting.forms.budgetPost.fields.codePlaceholder"),
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("accounting.forms.budgetPost.fields.description"),
          placeholder: t("accounting.forms.budgetPost.fields.descriptionPlaceholder"),
          width: "full",
          rows: 2,
        },
        {
          id: "accountIds",
          name: "accountIds",
          type: "multiselect",
          label: t("accounting.forms.budgetPost.fields.accountIds"),
          placeholder: t("accounting.forms.budgetPost.fields.accountIdsPlaceholder"),
          width: "full",
          options: [],
        },
        {
          id: "isActive",
          name: "isActive",
          type: "switch",
          label: t("accounting.forms.budgetPost.fields.isActive"),
          defaultValue: true,
          width: "1/2",
        },
      ],
    },
  ],
})

export const updateBudgetLineActualsForm = (t: TFunction): FormConfig => ({
  id: "update-budget-line-actuals",
  title: t("accounting.forms.updateBudgetLineActuals.title"),
  description: t("accounting.forms.updateBudgetLineActuals.description"),
  submitLabel: t("accounting.forms.updateBudgetLineActuals.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "amounts",
      fields: [
        { id: "lineId", name: "lineId", type: "hidden", defaultValue: "" },
        {
          id: "practicalAmount",
          name: "practicalAmount",
          type: "money",
          label: t("accounting.forms.updateBudgetLineActuals.fields.practicalAmount"),
          required: true,
          width: "1/2",
        },
        {
          id: "theoreticalAmount",
          name: "theoreticalAmount",
          type: "money",
          label: t("accounting.forms.updateBudgetLineActuals.fields.theoreticalAmount"),
          required: true,
          width: "1/2",
        },
      ],
    },
  ],
})

export const newAnalyticAccountForm = (t: TFunction): FormConfig => ({
  id: "new-analytic-account",
  title: t("accounting.forms.analyticAccount.createTitle"),
  description: t("accounting.forms.analyticAccount.createDescription"),
  submitLabel: t("accounting.forms.analyticAccount.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticAccount.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticAccount.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.analyticAccount.fields.code"),
          width: "1/2",
        },
        {
          id: "currencyId",
          name: "currencyId",
          type: "select",
          label: t("accounting.forms.analyticAccount.fields.currencyId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "active",
          name: "active",
          type: "checkbox",
          label: t("accounting.forms.analyticAccount.fields.active"),
          defaultValue: true,
          width: "1/2",
        },
        {
          id: "isRequiredInMoveLines",
          name: "isRequiredInMoveLines",
          type: "checkbox",
          label: t("accounting.forms.analyticAccount.fields.isRequiredInMoveLines"),
          width: "full",
        },
        {
          id: "isRequiredInDistribution",
          name: "isRequiredInDistribution",
          type: "checkbox",
          label: t("accounting.forms.analyticAccount.fields.isRequiredInDistribution"),
          width: "full",
        },
        {
          id: "isRootPlan",
          name: "isRootPlan",
          type: "checkbox",
          label: t("accounting.forms.analyticAccount.fields.isRootPlan"),
          width: "full",
        },
      ],
    },
  ],
})

export const newAnalyticLineForm = (t: TFunction): FormConfig => ({
  id: "new-analytic-line",
  title: t("accounting.forms.analyticLine.createTitle"),
  description: t("accounting.forms.analyticLine.createDescription"),
  submitLabel: t("accounting.forms.analyticLine.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticLine.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticLine.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "accountId",
          name: "accountId",
          type: "select",
          label: t("accounting.forms.analyticLine.fields.accountId"),
          required: true,
          width: "full",
          options: [{ value: "", label: t("common.lookup.noAnalyticAccounts"), disabled: true }],
        },
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("accounting.forms.analyticLine.fields.amount"),
          required: true,
          width: "1/2",
        },
        {
          id: "unitAmount",
          name: "unitAmount",
          type: "number",
          label: t("accounting.forms.analyticLine.fields.unitAmount"),
          width: "1/2",
          step: 0.01,
        },
        {
          id: "date",
          name: "date",
          type: "date",
          label: t("accounting.forms.analyticLine.fields.date"),
          required: true,
          width: "full",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("accounting.forms.analyticLine.fields.description"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

export const editAnalyticAccountForm = (t: TFunction): FormConfig => ({
  id: "edit-analytic-account",
  title: t("accounting.forms.analyticAccount.editTitle"),
  submitLabel: t("common.save"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticAccount.sections.main"),
      fields: [
        {
          id: "accountId",
          name: "accountId",
          type: "hidden",
          defaultValue: "",
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticAccount.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.analyticAccount.fields.code"),
          width: "full",
        },
        {
          id: "isRequiredInMoveLines",
          name: "isRequiredInMoveLines",
          type: "checkbox",
          label: t("accounting.forms.analyticAccount.fields.isRequiredInMoveLines"),
          defaultValue: false,
          width: "full",
        },
        {
          id: "active",
          name: "active",
          type: "switch",
          label: t("accounting.forms.analyticAccount.fields.accountActive"),
          defaultValue: true,
          width: "full",
        },
      ],
    },
  ],
})

export const editAnalyticLineForm = (t: TFunction): FormConfig => ({
  id: "edit-analytic-line",
  title: t("accounting.forms.analyticLine.editTitle"),
  submitLabel: t("common.save"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticLine.sections.main"),
      fields: [
        {
          id: "lineId",
          name: "lineId",
          type: "hidden",
          defaultValue: "",
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticLine.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("accounting.forms.analyticLine.fields.amount"),
          required: true,
          width: "full",
        },
      ],
    },
  ],
})

export const newAnalyticDistributionModelForm = (t: TFunction): FormConfig => ({
  id: "new-analytic-distribution-model",
  title: t("accounting.forms.analyticDistribution.createTitle"),
  description: t("accounting.forms.analyticDistribution.createDescription"),
  submitLabel: t("accounting.forms.analyticDistribution.submitLabel"),
  cancelLabel: t("common.cancel"),
  size: "lg",
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticDistribution.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticDistribution.fields.name"),
          width: "full",
        },
        {
          id: "analyticAccountId",
          name: "analyticAccountId",
          type: "select",
          label: t("accounting.forms.analyticDistribution.fields.analyticAccountId"),
          required: true,
          width: "full",
          options: [{ value: "", label: t("common.lookup.noAnalyticAccounts"), disabled: true }],
        },
        {
          id: "analyticPrecision",
          name: "analyticPrecision",
          type: "number",
          label: t("accounting.forms.analyticDistribution.fields.analyticPrecision"),
          width: "1/2",
          defaultValue: 2,
        },
      ],
    },
  ],
})

export const editAnalyticDistributionModelForm = (t: TFunction): FormConfig => ({
  id: "edit-analytic-distribution-model",
  title: t("accounting.forms.analyticDistribution.editTitle"),
  submitLabel: t("common.save"),
  cancelLabel: t("common.cancel"),
  size: "lg",
  sections: [
    {
      id: "main",
      title: t("accounting.forms.analyticDistribution.sections.main"),
      fields: [
        {
          id: "modelId",
          name: "modelId",
          type: "hidden",
          defaultValue: "",
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.analyticDistribution.fields.name"),
          width: "full",
        },
        {
          id: "analyticAccountId",
          name: "analyticAccountId",
          type: "select",
          label: t("accounting.forms.analyticDistribution.fields.analyticAccountId"),
          required: true,
          width: "full",
          options: [{ value: "", label: t("common.lookup.noAnalyticAccounts"), disabled: true }],
        },
        {
          id: "isActive",
          name: "isActive",
          type: "switch",
          label: t("accounting.forms.analyticDistribution.fields.isActive"),
          defaultValue: true,
          width: "full",
        },
      ],
    },
  ],
})
