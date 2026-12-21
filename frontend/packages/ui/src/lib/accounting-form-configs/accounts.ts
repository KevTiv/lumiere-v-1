import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"

export const newAccountForm = (t: TFunction): FormConfig => ({
  id: "new-account",
  title: t("accounting.forms.newAccount.title"),
  description: t("accounting.forms.newAccount.description"),
  submitLabel: t("accounting.forms.newAccount.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "identity",
      title: t("accounting.forms.newAccount.sections.identity"),
      fields: [
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.newAccount.fields.code"),
          placeholder: t("accounting.forms.newAccount.fields.codePlaceholder"),
          required: true,
          width: "1/4",
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newAccount.fields.name"),
          placeholder: t("accounting.forms.newAccount.fields.namePlaceholder"),
          required: true,
          width: "2/3",
        },
        {
          id: "internal-group",
          name: "internalGroup",
          type: "select",
          label: t("accounting.forms.newAccount.fields.internalGroup"),
          required: true,
          width: "1/2",
          options: [
            { value: "asset", label: t("accounting.forms.newAccount.fields.options.asset") },
            { value: "liability", label: t("accounting.forms.newAccount.fields.options.liability") },
            { value: "equity", label: t("accounting.forms.newAccount.fields.options.equity") },
            { value: "income", label: t("accounting.forms.newAccount.fields.options.income") },
            { value: "expense", label: t("accounting.forms.newAccount.fields.options.expense") },
          ],
        },
        {
          id: "internal-type",
          name: "internalType",
          type: "select",
          label: t("accounting.forms.newAccount.fields.internalType"),
          width: "1/2",
          options: [
            { value: "other", label: t("accounting.forms.newAccount.fields.options.other") },
            { value: "receivable", label: t("accounting.forms.newAccount.fields.options.receivable") },
            { value: "payable", label: t("accounting.forms.newAccount.fields.options.payable") },
            { value: "liquidity", label: t("accounting.forms.newAccount.fields.options.liquidity") },
          ],
        },
        {
          id: "reconcile",
          name: "reconcile",
          type: "switch",
          label: t("accounting.forms.newAccount.fields.reconcile"),
          width: "1/2",
        },
        {
          id: "note",
          name: "note",
          type: "textarea",
          label: t("accounting.forms.newAccount.fields.notes"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

function internalGroupSelectField(t: TFunction, id: string) {
  return {
    id,
    name: "internalGroup" as const,
    type: "select" as const,
    label: t("accounting.forms.newAccount.fields.internalGroup"),
    required: true,
    width: "1/2" as const,
    options: [
      { value: "asset", label: t("accounting.forms.newAccount.fields.options.asset") },
      { value: "liability", label: t("accounting.forms.newAccount.fields.options.liability") },
      { value: "equity", label: t("accounting.forms.newAccount.fields.options.equity") },
      { value: "income", label: t("accounting.forms.newAccount.fields.options.income") },
      { value: "expense", label: t("accounting.forms.newAccount.fields.options.expense") },
      { value: "other", label: t("accounting.forms.newAccount.fields.options.other") },
    ],
  }
}

/** Account classification type (user type); empty `typeId` ⇒ create. */

export const accountAccountTypeForm = (t: TFunction): FormConfig => ({
  id: "account-account-type",
  title: t("accounting.forms.accountAccountType.title"),
  description: t("accounting.forms.accountAccountType.description"),
  submitLabel: t("accounting.forms.accountAccountType.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.accountAccountType.sections.main"),
      fields: [
        { id: "typeId", name: "typeId", type: "hidden", defaultValue: "" },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.accountAccountType.fields.name"),
          placeholder: t("accounting.forms.accountAccountType.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "typeKey",
          name: "type",
          type: "text",
          label: t("accounting.forms.accountAccountType.fields.typeKey"),
          placeholder: t("accounting.forms.accountAccountType.fields.typeKeyPlaceholder"),
          required: true,
          width: "1/2",
        },
        internalGroupSelectField(t, "internalGroup-field"),
        {
          id: "includeInitialBalance",
          name: "includeInitialBalance",
          type: "switch",
          label: t("accounting.forms.accountAccountType.fields.includeInitialBalance"),
          defaultValue: false,
          width: "1/2",
        },
        {
          id: "isDeprecated",
          name: "isDeprecated",
          type: "switch",
          label: t("accounting.forms.accountAccountType.fields.isDeprecated"),
          defaultValue: false,
          width: "1/2",
        },
        {
          id: "metadata",
          name: "metadata",
          type: "textarea",
          label: t("accounting.forms.accountAccountType.fields.metadata"),
          placeholder: t("accounting.forms.accountAccountType.fields.metadataPlaceholder"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

/** Account group (hierarchy); empty `groupId` ⇒ create. Parent is set on create only. */

export const accountGroupForm = (t: TFunction): FormConfig => ({
  id: "account-group",
  title: t("accounting.forms.accountGroup.title"),
  description: t("accounting.forms.accountGroup.description"),
  submitLabel: t("accounting.forms.accountGroup.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.accountGroup.sections.main"),
      fields: [
        { id: "groupId", name: "groupId", type: "hidden", defaultValue: "" },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.accountGroup.fields.name"),
          placeholder: t("accounting.forms.accountGroup.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "level",
          name: "level",
          type: "number",
          label: t("accounting.forms.accountGroup.fields.level"),
          defaultValue: 0,
          width: "1/4",
        },
        {
          id: "codePrefixStart",
          name: "codePrefixStart",
          type: "text",
          label: t("accounting.forms.accountGroup.fields.codePrefixStart"),
          width: "1/4",
        },
        {
          id: "codePrefixEnd",
          name: "codePrefixEnd",
          type: "text",
          label: t("accounting.forms.accountGroup.fields.codePrefixEnd"),
          width: "1/4",
        },
        {
          id: "parentId",
          name: "parentId",
          type: "select",
          label: t("accounting.forms.accountGroup.fields.parentId"),
          width: "full",
          options: [{ value: "", label: t("accounting.forms.accountGroup.noParent") }],
        },
        {
          id: "metadata",
          name: "metadata",
          type: "textarea",
          label: t("accounting.forms.accountGroup.fields.metadata"),
          placeholder: t("accounting.forms.accountGroup.fields.metadataPlaceholder"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

export const newAccountJournalForm = (t: TFunction): FormConfig => ({
  id: "new-account-journal",
  title: t("accounting.forms.newAccountJournal.title"),
  description: t("accounting.forms.newAccountJournal.description"),
  submitLabel: t("accounting.forms.newAccountJournal.submitLabel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.newAccountJournal.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newAccountJournal.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.newAccountJournal.fields.code"),
          required: true,
          width: "1/2",
        },
        {
          id: "type",
          name: "type",
          type: "select",
          label: t("accounting.forms.newAccountJournal.fields.type"),
          required: true,
          width: "1/2",
          defaultValue: "Sale",
          options: [
            { value: "Sale", label: t("accounting.forms.newAccountJournal.fields.typeSale") },
            { value: "Purchase", label: t("accounting.forms.newAccountJournal.fields.typePurchase") },
            { value: "Bank", label: t("accounting.forms.newAccountJournal.fields.typeBank") },
            { value: "Cash", label: t("accounting.forms.newAccountJournal.fields.typeCash") },
            { value: "General", label: t("accounting.forms.newAccountJournal.fields.typeGeneral") },
          ],
        },
        {
          id: "active",
          name: "active",
          type: "checkbox",
          label: t("accounting.forms.newAccountJournal.fields.active"),
          defaultValue: true,
          width: "1/2",
        },
      ],
    },
  ],
})

export const editAccountJournalForm = (t: TFunction): FormConfig => ({
  id: "edit-account-journal",
  title: t("accounting.forms.editAccountJournal.title"),
  submitLabel: t("accounting.forms.editAccountJournal.submitLabel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.editAccountJournal.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newAccountJournal.fields.name"),
          width: "1/2",
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("accounting.forms.newAccountJournal.fields.code"),
          width: "1/2",
        },
        {
          id: "active",
          name: "active",
          type: "checkbox",
          label: t("accounting.forms.newAccountJournal.fields.active"),
          width: "1/2",
        },
      ],
    },
  ],
})
