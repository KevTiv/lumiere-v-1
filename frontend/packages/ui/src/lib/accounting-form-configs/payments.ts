import { paymentDirectionLabels, paymentProviderCodeLabels } from "@lumiere/i18n/state-labels"
import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"

export const recordPaymentForm = (t: TFunction): FormConfig => ({
  id: "record-payment",
  title: t("accounting.forms.recordPayment.title"),
  description: t("accounting.forms.recordPayment.description"),
  submitLabel: t("accounting.forms.recordPayment.submitLabel"),
  cancelLabel: t("common.cancel"),
  size: "md",
  sections: [
    {
      id: "payment",
      title: t("accounting.forms.recordPayment.sections.payment"),
      fields: [
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("accounting.forms.recordPayment.fields.amount"),
          required: true,
          width: "full",
          validation: { min: 0.01 },
        },
        {
          id: "memo",
          name: "memo",
          type: "text",
          label: t("accounting.forms.recordPayment.fields.memo"),
          placeholder: t("accounting.forms.recordPayment.fields.memoPlaceholder"),
          width: "full",
        },
      ],
    },
  ],
})

export const newAccountPaymentForm = (t: TFunction): FormConfig => ({
  id: "new-account-payment",
  title: t("accounting.forms.newAccountPayment.title"),
  description: t("accounting.forms.newAccountPayment.description"),
  submitLabel: t("accounting.forms.newAccountPayment.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.newAccountPayment.sections.main"),
      fields: [
        {
          id: "paymentType",
          name: "paymentType",
          type: "select",
          label: t("accounting.forms.newAccountPayment.fields.paymentType"),
          required: true,
          width: "1/2",
          defaultValue: "InBound",
          options: [
            { value: "InBound", label: t("accounting.forms.newAccountPayment.fields.paymentTypeInbound") },
            { value: "OutBound", label: t("accounting.forms.newAccountPayment.fields.paymentTypeOutbound") },
          ],
        },
        {
          id: "partnerType",
          name: "partnerType",
          type: "select",
          label: t("accounting.forms.newAccountPayment.fields.partnerType"),
          required: true,
          width: "1/2",
          defaultValue: "Customer",
          options: [
            { value: "Customer", label: t("accounting.forms.newAccountPayment.fields.partnerTypeCustomer") },
            { value: "Supplier", label: t("accounting.forms.newAccountPayment.fields.partnerTypeSupplier") },
          ],
        },
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          label: t("accounting.forms.newAccountPayment.fields.partnerId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("accounting.forms.newAccountPayment.fields.amount"),
          required: true,
          width: "1/2",
          validation: { min: 0.01 },
        },
        {
          id: "currencyId",
          name: "currencyId",
          type: "select",
          label: t("accounting.forms.newAccountPayment.fields.currencyId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "journalId",
          name: "journalId",
          type: "select",
          label: t("accounting.forms.newAccountPayment.fields.journalId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "date",
          name: "date",
          type: "date",
          label: t("accounting.forms.newAccountPayment.fields.date"),
          required: true,
          width: "1/2",
        },
        {
          id: "ref",
          name: "ref",
          type: "text",
          label: t("accounting.forms.newAccountPayment.fields.ref"),
          width: "1/2",
        },
        {
          id: "memo",
          name: "memo",
          type: "text",
          label: t("accounting.forms.newAccountPayment.fields.memo"),
          width: "1/2",
        },
      ],
    },
  ],
})

export const newPaymentTermForm = (t: TFunction): FormConfig => ({
  id: "new-payment-term",
  title: t("accounting.forms.newPaymentTerm.title"),
  description: t("accounting.forms.newPaymentTerm.description"),
  submitLabel: t("accounting.forms.newPaymentTerm.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.newPaymentTerm.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.newPaymentTerm.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "note",
          name: "note",
          type: "textarea",
          label: t("accounting.forms.newPaymentTerm.fields.note"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

export const newPaymentTermLineForm = (t: TFunction): FormConfig => ({
  id: "new-payment-term-line",
  title: t("accounting.forms.newPaymentTermLine.title"),
  description: t("accounting.forms.newPaymentTermLine.description"),
  submitLabel: t("accounting.forms.newPaymentTermLine.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.newPaymentTermLine.sections.main"),
      fields: [
        {
          id: "paymentTermId",
          name: "paymentTermId",
          type: "select",
          label: t("accounting.forms.newPaymentTermLine.fields.paymentTermId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "value",
          name: "value",
          type: "select",
          label: t("accounting.forms.newPaymentTermLine.fields.value"),
          required: true,
          width: "1/2",
          defaultValue: "Balance",
          options: [
            { value: "Balance", label: t("accounting.forms.newPaymentTermLine.fields.valueBalance") },
            { value: "Percent", label: t("accounting.forms.newPaymentTermLine.fields.valuePercent") },
            { value: "Fixed", label: t("accounting.forms.newPaymentTermLine.fields.valueFixed") },
          ],
        },
        {
          id: "valueAmount",
          name: "valueAmount",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.valueAmount"),
          width: "1/2",
          defaultValue: 0,
          step: 0.01,
        },
        {
          id: "days",
          name: "days",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.days"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "months",
          name: "months",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.months"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.sequence"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "daysAfterEndOfMonth",
          name: "daysAfterEndOfMonth",
          type: "switch",
          label: t("accounting.forms.newPaymentTermLine.fields.daysAfterEndOfMonth"),
          width: "full",
        },
      ],
    },
  ],
})

export const editPaymentTermLineForm = (t: TFunction): FormConfig => ({
  id: "edit-payment-term-line",
  title: t("accounting.forms.editPaymentTermLine.title"),
  description: t("accounting.forms.editPaymentTermLine.description"),
  submitLabel: t("accounting.forms.editPaymentTermLine.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.editPaymentTermLine.sections.main"),
      fields: [
        {
          id: "value",
          name: "value",
          type: "select",
          label: t("accounting.forms.newPaymentTermLine.fields.value"),
          width: "1/2",
          options: [
            { value: "Balance", label: t("accounting.forms.newPaymentTermLine.fields.valueBalance") },
            { value: "Percent", label: t("accounting.forms.newPaymentTermLine.fields.valuePercent") },
            { value: "Fixed", label: t("accounting.forms.newPaymentTermLine.fields.valueFixed") },
          ],
        },
        {
          id: "valueAmount",
          name: "valueAmount",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.valueAmount"),
          width: "1/2",
          step: 0.01,
        },
        {
          id: "days",
          name: "days",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.days"),
          width: "1/3",
        },
        {
          id: "months",
          name: "months",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.months"),
          width: "1/3",
        },
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("accounting.forms.newPaymentTermLine.fields.sequence"),
          width: "1/3",
        },
        {
          id: "daysAfterEndOfMonth",
          name: "daysAfterEndOfMonth",
          type: "switch",
          label: t("accounting.forms.newPaymentTermLine.fields.daysAfterEndOfMonth"),
          width: "full",
        },
      ],
    },
  ],
})

export const registerPaymentInvoicesForm = (t: TFunction): FormConfig => ({
  id: "register-payment-invoices",
  title: t("accounting.forms.registerPaymentInvoices.title"),
  description: t("accounting.forms.registerPaymentInvoices.description"),
  submitLabel: t("accounting.forms.registerPaymentInvoices.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.registerPaymentInvoices.sections.main"),
      fields: [
        {
          id: "invoiceIds",
          name: "invoiceIds",
          type: "select",
          label: t("accounting.forms.registerPaymentInvoices.fields.invoiceIds"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "isBill",
          name: "isBill",
          type: "switch",
          label: t("accounting.forms.registerPaymentInvoices.fields.isBill"),
          width: "full",
        },
      ],
    },
  ],
})

export const reconcilePaymentInvoiceForm = (t: TFunction): FormConfig => ({
  id: "reconcile-payment-invoice",
  title: t("accounting.forms.reconcilePaymentInvoice.title"),
  description: t("accounting.forms.reconcilePaymentInvoice.description"),
  submitLabel: t("accounting.forms.reconcilePaymentInvoice.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.reconcilePaymentInvoice.sections.main"),
      fields: [
        {
          id: "paymentMoveId",
          name: "paymentMoveId",
          type: "select",
          label: t("accounting.forms.reconcilePaymentInvoice.fields.paymentMoveId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "invoiceMoveId",
          name: "invoiceMoveId",
          type: "select",
          label: t("accounting.forms.reconcilePaymentInvoice.fields.invoiceMoveId"),
          required: true,
          width: "1/2",
          options: [{ value: "", label: "—", disabled: true }],
        },
      ],
    },
  ],
})

export const newOperationalPaymentAccountForm = (t: TFunction): FormConfig => ({
  id: "new-operational-payment-account",
  title: t("accounting.forms.operationalPaymentAccount.title"),
  description: t("accounting.forms.operationalPaymentAccount.description"),
  submitLabel: t("accounting.forms.operationalPaymentAccount.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{
    id: "account",
    fields: [
      { id: "providerCode", name: "providerCode", type: "select", label: t("accounting.forms.operationalPaymentAccount.provider"), required: true, width: "1/2", defaultValue: "Mtn", options: paymentProviderCodeLabels.options(t) },
      { id: "providerLabel", name: "providerLabel", type: "text", label: "Other provider label", width: "1/2" },
      { id: "name", name: "name", type: "text", label: t("accounting.forms.operationalPaymentAccount.name"), required: true, width: "1/2" },
      { id: "referenceRaw", name: "referenceRaw", type: "text", label: t("accounting.forms.operationalPaymentAccount.reference"), width: "1/2" },
      { id: "currencyId", name: "currencyId", type: "select", label: t("accounting.forms.operationalPaymentAccount.currency"), required: true, width: "1/4", options: [] },
      { id: "accountJournalId", name: "accountJournalId", type: "select", label: t("accounting.forms.operationalPaymentAccount.journal"), required: true, width: "1/2", options: [] },
      { id: "feeAccountId", name: "feeAccountId", type: "select", label: "Fee expense account", width: "1/2", options: [] },
      { id: "clearingAccountId", name: "clearingAccountId", type: "select", label: "Clearing account", width: "1/2", options: [] },
      { id: "isPrimary", name: "isPrimary", type: "switch", label: t("accounting.forms.operationalPaymentAccount.primary"), width: "1/4" },
    ],
  }],
})

export const newOperationalPaymentTransactionForm = (t: TFunction): FormConfig => ({
  id: "new-operational-payment-transaction",
  title: t("accounting.forms.operationalPaymentTransaction.title"),
  description: t("accounting.forms.operationalPaymentTransaction.description"),
  submitLabel: t("accounting.forms.operationalPaymentTransaction.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{
    id: "transaction",
    fields: [
      { id: "paymentAccountId", name: "paymentAccountId", type: "select", label: t("accounting.forms.operationalPaymentTransaction.account"), required: true, width: "1/2", options: [] },
      { id: "direction", name: "direction", type: "select", label: t("accounting.forms.operationalPaymentTransaction.direction"), required: true, width: "1/4", defaultValue: "Inbound", options: paymentDirectionLabels.options(t) },
      { id: "partnerType", name: "partnerType", type: "select", label: t("accounting.forms.operationalPaymentTransaction.partnerType"), required: true, width: "1/4", defaultValue: "Customer", options: [{ value: "Customer", label: t("accounting.forms.operationalPaymentTransaction.customer") }, { value: "Supplier", label: t("accounting.forms.operationalPaymentTransaction.supplier") }] },
      { id: "partnerId", name: "partnerId", type: "select", label: t("accounting.forms.operationalPaymentTransaction.partner"), required: true, width: "1/2", options: [] },
      { id: "externalReference", name: "externalReference", type: "text", label: t("accounting.forms.operationalPaymentTransaction.reference"), width: "1/2" },
      { id: "occurredAt", name: "occurredAt", type: "datetime", label: t("accounting.forms.operationalPaymentTransaction.occurredAt"), required: true, width: "1/2" },
      { id: "grossExternalAmount", name: "grossExternalAmount", type: "money", label: t("accounting.forms.operationalPaymentTransaction.gross"), required: true, width: "1/3", validation: { min: 0 } },
      { id: "settlementAmount", name: "settlementAmount", type: "money", label: t("accounting.forms.operationalPaymentTransaction.settlement"), required: true, width: "1/3", validation: { min: 0 } },
      { id: "netAccountAmount", name: "netAccountAmount", type: "money", label: t("accounting.forms.operationalPaymentTransaction.net"), required: true, width: "1/3", validation: { min: 0 } },
      { id: "currencyId", name: "currencyId", type: "select", label: t("accounting.forms.operationalPaymentTransaction.currency"), required: true, width: "1/2", options: [] },
      { id: "sourceEntity", name: "sourceEntity", type: "text", label: "Source record type", width: "1/3" },
      { id: "sourceEntityId", name: "sourceEntityId", type: "number", label: "Source record ID", width: "1/3", validation: { min: 1 } },
      { id: "evidenceDocumentIds", name: "evidenceDocumentIds", type: "multiselect", options: [], label: t("accounting.forms.operationalPaymentTransaction.evidenceFiles"), description: t("accounting.forms.operationalPaymentTransaction.evidenceDocumentIdsHint"), width: "full" },
    ],
  }],
})

export const allocateOperationalPaymentForm = (t: TFunction): FormConfig => ({
  id: "allocate-operational-payment",
  title: t("accounting.forms.allocateOperationalPayment.title"),
  description: t("accounting.forms.allocateOperationalPayment.description"),
  submitLabel: t("accounting.forms.allocateOperationalPayment.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{ id: "allocation", fields: [
    { id: "allocatedMoveLineId", name: "allocatedMoveLineId", type: "select", label: t("accounting.forms.allocateOperationalPayment.moveLine"), required: true, width: "full", options: [] },
    { id: "allocatedAmount", name: "allocatedAmount", type: "money", label: t("accounting.forms.allocateOperationalPayment.amount"), required: true, width: "1/2", validation: { min: 0 } },
    { id: "writeOffAmount", name: "writeOffAmount", type: "money", label: t("accounting.forms.allocateOperationalPayment.writeOff"), width: "1/2", defaultValue: 0, validation: { min: 0 } },
    { id: "writeOffAccountId", name: "writeOffAccountId", type: "select", label: t("accounting.creditControl.writeOffForm.fields.writeOffAccountId"), width: "full", options: [] },
  ] }],
})

export const reverseOperationalPaymentForm = (t: TFunction): FormConfig => ({
  id: "reverse-operational-payment",
  title: t("accounting.forms.reverseOperationalPayment.title"),
  description: t("accounting.forms.reverseOperationalPayment.description"),
  submitLabel: t("accounting.forms.reverseOperationalPayment.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{ id: "reason", fields: [{ id: "reason", name: "reason", type: "textarea", label: t("accounting.forms.reverseOperationalPayment.reason"), required: true, width: "full", rows: 3 }] }],
})

export const newOperationalPaymentFeeForm = (t: TFunction): FormConfig => ({
  id: "new-operational-payment-fee",
  title: t("accounting.forms.operationalPaymentFee.title"),
  description: t("accounting.forms.operationalPaymentFee.description"),
  submitLabel: t("accounting.forms.operationalPaymentFee.submit"),
  cancelLabel: t("common.cancel"),
  sections: [{ id: "fee", fields: [
    { id: "bearer", name: "bearer", type: "select", label: t("accounting.forms.operationalPaymentFee.bearer"), required: true, width: "1/2", defaultValue: "Company", options: [
      { value: "Company", label: t("accounting.forms.operationalPaymentFee.company") },
      { value: "Customer", label: t("accounting.forms.operationalPaymentFee.customer") },
      { value: "Supplier", label: t("accounting.forms.operationalPaymentFee.supplier") },
    ] },
    { id: "amount", name: "amount", type: "money", label: t("accounting.forms.operationalPaymentFee.amount"), required: true, width: "1/2", validation: { min: 0 } },
    { id: "taxAmount", name: "taxAmount", type: "money", label: t("accounting.forms.operationalPaymentFee.taxAmount"), defaultValue: 0, width: "1/2", validation: { min: 0 } },
    { id: "feeAccountId", name: "feeAccountId", type: "select", label: "Fee expense account", width: "1/2", options: [] },
    { id: "taxAccountId", name: "taxAccountId", type: "select", label: "Fee tax account", width: "1/2", options: [] },
    { id: "providerReference", name: "providerReference", type: "text", label: t("accounting.forms.operationalPaymentFee.reference"), width: "1/2" },
  ] }],
})
