import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"

export const momoRwandaSetupForm = (t: TFunction): FormConfig => ({
  id: "momo-rwanda-setup",
  title: t("accounting.forms.momoSetup.title", { defaultValue: "Add MTN MoMo Rwanda wallet" }),
  description: t("accounting.forms.momoSetup.description", {
    defaultValue:
      "Start immediately in Manual mode with your number or MoMoPay code, or connect your own MTN MoMo Collections API credentials (encrypted at rest; never stored in SpacetimeDB).",
  }),
  submitLabel: t("accounting.forms.momoSetup.submit", { defaultValue: "Save MTN MoMo wallet" }),
  cancelLabel: t("common.cancel"),
  size: "xl",
  sections: [
    {
      id: "wallet",
      title: t("accounting.forms.momoSetup.walletSection", { defaultValue: "Wallet & accounting" }),
      fields: [
        {
          id: "displayName",
          name: "displayName",
          type: "text",
          label: t("accounting.forms.momoSetup.displayName", { defaultValue: "Wallet name" }),
          defaultValue: "MTN MoMo Rwanda",
          required: true,
          width: "1/2",
        },
        {
          id: "accountHolderName",
          name: "accountHolderName",
          type: "text",
          label: t("accounting.forms.momoSetup.accountHolderName", {
            defaultValue: "Account holder name (shown on invoices)",
          }),
          width: "1/2",
        },
        {
          id: "identifierKind",
          name: "identifierKind",
          type: "select",
          label: t("accounting.forms.momoSetup.identifierKind", { defaultValue: "Identifier type" }),
          defaultValue: "msisdn",
          required: true,
          width: "1/2",
          options: [
            { value: "msisdn", label: "Phone number (MSISDN)" },
            { value: "merchant_code", label: "MoMoPay merchant code" },
          ],
        },
        {
          id: "identifier",
          name: "identifier",
          type: "tel",
          label: t("accounting.forms.momoSetup.identifier", {
            defaultValue: "MTN MoMo number or MoMoPay code",
          }),
          placeholder: "+250 788 123 456",
          required: true,
          width: "1/2",
        },
        {
          id: "showOnInvoices",
          name: "showOnInvoices",
          type: "switch",
          label: t("accounting.forms.momoSetup.showOnInvoices", {
            defaultValue: "Show on customer invoices",
          }),
          defaultValue: true,
          width: "1/3",
        },
        {
          id: "enableInPos",
          name: "enableInPos",
          type: "switch",
          label: t("accounting.forms.momoSetup.enableInPos", { defaultValue: "Enable in POS" }),
          defaultValue: false,
          width: "1/3",
        },
        {
          id: "autoProvisionAccounting",
          name: "autoProvisionAccounting",
          type: "switch",
          label: t("accounting.forms.momoSetup.autoProvision", {
            defaultValue: "Auto-create journal & GL accounts",
          }),
          defaultValue: true,
          width: "1/3",
        },
      ],
    },
    {
      id: "connection",
      title: t("accounting.forms.momoSetup.connectionSection", {
        defaultValue: "MTN MoMo API connection",
      }),
      fields: [
        {
          id: "mode",
          name: "mode",
          type: "select",
          label: t("accounting.forms.momoSetup.mode", { defaultValue: "Connection mode" }),
          defaultValue: "manual",
          required: true,
          width: "1/2",
          options: [
            { value: "manual", label: "Manual only (number + CSV reconciliation)" },
            { value: "direct_api", label: "Direct MTN MoMo API (Request-to-Pay)" },
          ],
        },
        {
          id: "environment",
          name: "environment",
          type: "select",
          label: t("accounting.forms.momoSetup.environment", { defaultValue: "Environment" }),
          defaultValue: "sandbox",
          width: "1/2",
          visibleWhen: { field: "mode", equals: "direct_api" },
          options: [
            { value: "sandbox", label: "Sandbox (EUR · momodeveloper.mtn.com)" },
            { value: "live", label: "Rwanda Live (RWF · mtnrwanda)" },
          ],
        },
        {
          id: "subscriptionKey",
          name: "subscriptionKey",
          type: "password",
          label: t("accounting.forms.momoSetup.subscriptionKey", {
            defaultValue: "Collections Primary Key (Ocp-Apim-Subscription-Key)",
          }),
          placeholder: "Paste Primary Key from MTN MoMo portal",
          width: "full",
          visibleWhen: { field: "mode", equals: "direct_api" },
        },
        {
          id: "apiUser",
          name: "apiUser",
          type: "text",
          label: t("accounting.forms.momoSetup.apiUser", { defaultValue: "API User (UUID)" }),
          placeholder: "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx",
          width: "1/2",
          visibleWhen: { field: "mode", equals: "direct_api" },
        },
        {
          id: "apiKey",
          name: "apiKey",
          type: "password",
          label: t("accounting.forms.momoSetup.apiKey", { defaultValue: "API Key" }),
          placeholder: "Write-only; never displayed again",
          width: "1/2",
          visibleWhen: { field: "mode", equals: "direct_api" },
        },
      ],
    },
  ],
})

export const requestMomoPaymentForm = (t: TFunction): FormConfig => ({
  id: "request-momo-payment",
  title: t("accounting.forms.momoRequest.title", { defaultValue: "Request MTN MoMo payment" }),
  description: t("accounting.forms.momoRequest.description", {
    defaultValue:
      "Sends a Request-to-Pay prompt to the customer’s phone. Payment is recorded only after MTN verifies SUCCESSFUL status.",
  }),
  submitLabel: t("accounting.forms.momoRequest.submit", { defaultValue: "Send prompt" }),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "request",
      fields: [
        {
          id: "connectionId",
          name: "connectionId",
          type: "select",
          label: t("accounting.forms.momoRequest.wallet", { defaultValue: "MTN MoMo wallet" }),
          required: true,
          width: "full",
          options: [],
        },
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          label: t("accounting.forms.momoRequest.customer", { defaultValue: "Customer" }),
          required: true,
          width: "full",
          options: [],
        },
        {
          id: "payerMsisdn",
          name: "payerMsisdn",
          type: "tel",
          label: t("accounting.forms.momoRequest.phone", { defaultValue: "Customer phone" }),
          placeholder: "+250 788 123 456",
          required: true,
          width: "1/2",
        },
        {
          id: "amount",
          name: "amount",
          type: "text",
          label: t("accounting.forms.momoRequest.amount", { defaultValue: "Amount" }),
          placeholder: "25000",
          required: true,
          width: "1/2",
        },
        {
          id: "payerMessage",
          name: "payerMessage",
          type: "text",
          label: t("accounting.forms.momoRequest.message", {
            defaultValue: "Payer message (optional)",
          }),
          placeholder: "Payment for invoice",
          width: "full",
        },
        {
          id: "autoPost",
          name: "autoPost",
          type: "switch",
          label: t("accounting.forms.momoRequest.autoPost", {
            defaultValue: "Automatically post transaction once verified",
          }),
          defaultValue: true,
          width: "full",
        },
      ],
    },
  ],
})
