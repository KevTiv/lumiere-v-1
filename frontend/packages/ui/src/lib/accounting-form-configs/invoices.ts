import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"

export const newInvoiceForm = (t: TFunction): FormConfig => ({
  id: "new-invoice",
  title: t("accounting.forms.newInvoice.title"),
  description: t("accounting.forms.newInvoice.description"),
  submitLabel: t("accounting.forms.newInvoice.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "header",
      title: t("accounting.forms.newInvoice.sections.header"),
      fields: [
        {
          id: "partner",
          name: "partner",
          type: "text",
          label: t("accounting.forms.newInvoice.fields.partner"),
          placeholder: t("accounting.forms.newInvoice.fields.partnerPlaceholder"),
          required: true,
          width: "1/2",
        },
        {
          id: "journal",
          name: "journalId",
          type: "select",
          label: t("accounting.forms.newInvoice.fields.journal"),
          placeholder: t("accounting.forms.newInvoice.fields.journalPlaceholder"),
          required: true,
          width: "1/2",
          options: [
            { value: "1", label: "Customer Invoices" },
            { value: "2", label: "Miscellaneous" },
          ],
        },
        {
          id: "invoice-date",
          name: "invoiceDate",
          type: "date",
          label: t("accounting.forms.newInvoice.fields.invoiceDate"),
          required: true,
          width: "1/2",
        },
        {
          id: "due-date",
          name: "invoiceDateDue",
          type: "date",
          label: t("accounting.forms.newInvoice.fields.dueDate"),
          width: "1/2",
        },
        {
          id: "ref",
          name: "ref",
          type: "text",
          label: t("accounting.forms.newInvoice.fields.ref"),
          placeholder: t("accounting.forms.newInvoice.fields.refPlaceholder"),
          width: "full",
        },
        {
          id: "notes",
          name: "narration",
          type: "textarea",
          label: t("accounting.forms.newInvoice.fields.notes"),
          placeholder: t("accounting.forms.newInvoice.fields.notesPlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const newBillForm = (t: TFunction): FormConfig => ({
  id: "new-bill",
  title: t("accounting.forms.newBill.title"),
  description: t("accounting.forms.newBill.description"),
  submitLabel: t("accounting.forms.newBill.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "header",
      title: t("accounting.forms.newBill.sections.header"),
      fields: [
        {
          id: "partner",
          name: "partner",
          type: "text",
          label: t("accounting.forms.newBill.fields.partner"),
          placeholder: t("accounting.forms.newBill.fields.partnerPlaceholder"),
          required: true,
          width: "1/2",
        },
        {
          id: "journal",
          name: "journalId",
          type: "select",
          label: t("accounting.forms.newBill.fields.journal"),
          placeholder: t("accounting.forms.newBill.fields.journalPlaceholder"),
          required: true,
          width: "1/2",
          options: [
            { value: "1", label: "Vendor Bills" },
            { value: "2", label: "Miscellaneous" },
          ],
        },
        {
          id: "bill-date",
          name: "invoiceDate",
          type: "date",
          label: t("accounting.forms.newBill.fields.billDate"),
          required: true,
          width: "1/2",
        },
        {
          id: "due-date",
          name: "invoiceDateDue",
          type: "date",
          label: t("accounting.forms.newBill.fields.dueDate"),
          width: "1/2",
        },
        {
          id: "ref",
          name: "ref",
          type: "text",
          label: t("accounting.forms.newBill.fields.ref"),
          placeholder: t("accounting.forms.newBill.fields.refPlaceholder"),
          width: "full",
        },
        {
          id: "notes",
          name: "narration",
          type: "textarea",
          label: t("accounting.forms.newBill.fields.notes"),
          placeholder: t("accounting.forms.newBill.fields.notesPlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const newJournalEntryForm = (t: TFunction): FormConfig => ({
  id: "new-journal-entry",
  title: t("accounting.forms.newJournalEntry.title"),
  description: t("accounting.forms.newJournalEntry.description"),
  submitLabel: t("accounting.forms.newJournalEntry.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "header",
      title: t("accounting.forms.newJournalEntry.sections.header"),
      fields: [
        {
          id: "date",
          name: "date",
          type: "date",
          label: t("accounting.forms.newJournalEntry.fields.date"),
          required: true,
          width: "1/2",
        },
        {
          id: "journal",
          name: "journalId",
          type: "select",
          label: t("accounting.forms.newJournalEntry.fields.journal"),
          placeholder: t("accounting.forms.newJournalEntry.fields.journalPlaceholder"),
          required: true,
          width: "1/2",
          options: [
            { value: "1", label: "Miscellaneous Operations" },
            { value: "2", label: "Bank" },
            { value: "3", label: "Cash" },
          ],
        },
        {
          id: "ref",
          name: "ref",
          type: "text",
          label: t("accounting.forms.newJournalEntry.fields.ref"),
          placeholder: t("accounting.forms.newJournalEntry.fields.refPlaceholder"),
          width: "full",
        },
        {
          id: "notes",
          name: "narration",
          type: "textarea",
          label: t("accounting.forms.newJournalEntry.fields.notes"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const createCreditNoteForm = (t: TFunction): FormConfig => ({
  id: "create-credit-note",
  title: t("accounting.forms.createCreditNote.title"),
  description: t("accounting.forms.createCreditNote.description"),
  submitLabel: t("accounting.forms.createCreditNote.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "main",
      title: t("accounting.forms.createCreditNote.sections.main"),
      fields: [
        { id: "invoiceId", name: "invoiceId", type: "hidden", defaultValue: "" },
        {
          id: "reason",
          name: "reason",
          type: "textarea",
          label: t("accounting.forms.createCreditNote.fields.reason"),
          placeholder: t("accounting.forms.createCreditNote.fields.reasonPlaceholder"),
          width: "full",
          rows: 3,
        },
        {
          id: "confirmed",
          name: "confirmed",
          type: "checkbox",
          label: t("accounting.forms.createCreditNote.fields.confirmed"),
          required: true,
          width: "full",
        },
      ],
    },
  ],
})

export const postMoveForm = (t: TFunction): FormConfig => ({
  id: "post-move",
  title: t("accounting.forms.postMove.title"),
  description: t("accounting.forms.postMove.description"),
  submitLabel: t("accounting.forms.postMove.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "confirm",
      fields: [
        {
          id: "confirmed",
          name: "confirmed",
          type: "checkbox",
          label: t("accounting.forms.postMove.fields.confirmed"),
          required: true,
          width: "full",
        },
      ],
    },
  ],
})

export const editAccountMoveLineForm = (t: TFunction): FormConfig => ({
  id: "edit-account-move-line",
  title: t("accounting.forms.editAccountMoveLine.title"),
  description: t("accounting.forms.editAccountMoveLine.description"),
  submitLabel: t("accounting.forms.editAccountMoveLine.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "line",
      title: t("accounting.forms.editAccountMoveLine.sections.line"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.addAccountMoveLine.fields.name"),
          width: "full",
        },
        {
          id: "debit",
          name: "debit",
          type: "money",
          label: t("accounting.forms.addAccountMoveLine.fields.debit"),
          width: "1/2",
        },
        {
          id: "credit",
          name: "credit",
          type: "money",
          label: t("accounting.forms.addAccountMoveLine.fields.credit"),
          width: "1/2",
        },
      ],
    },
  ],
})

export const addAccountMoveLineForm = (t: TFunction): FormConfig => ({
  id: "add-account-move-line",
  title: t("accounting.forms.addAccountMoveLine.title"),
  description: t("accounting.forms.addAccountMoveLine.description"),
  submitLabel: t("accounting.forms.addAccountMoveLine.submitLabel"),
  sections: [
    {
      id: "line",
      title: t("accounting.forms.addAccountMoveLine.sections.line"),
      fields: [
        {
          id: "moveId",
          name: "moveId",
          type: "select",
          label: t("accounting.forms.addAccountMoveLine.fields.moveId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "accountId",
          name: "accountId",
          type: "select",
          label: t("accounting.forms.addAccountMoveLine.fields.accountId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          label: t("accounting.forms.addAccountMoveLine.fields.partnerId"),
          width: "full",
          options: [{ value: "", label: "—" }],
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("accounting.forms.addAccountMoveLine.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "debit",
          name: "debit",
          type: "money",
          label: t("accounting.forms.addAccountMoveLine.fields.debit"),
          width: "1/2",
          defaultValue: 0,
        },
        {
          id: "credit",
          name: "credit",
          type: "money",
          label: t("accounting.forms.addAccountMoveLine.fields.credit"),
          width: "1/2",
          defaultValue: 0,
        },
      ],
    },
  ],
})
