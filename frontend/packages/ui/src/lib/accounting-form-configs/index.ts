import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"
import {
  createCreditNoteForm,
  newBillForm,
  newInvoiceForm,
  newJournalEntryForm,
  postMoveForm,
} from "./invoices"
import {
  allocateOperationalPaymentForm,
  newOperationalPaymentAccountForm,
  newOperationalPaymentFeeForm,
  newOperationalPaymentTransactionForm,
  recordPaymentForm,
  reverseOperationalPaymentForm,
} from "./payments"
import { momoRwandaSetupForm, requestMomoPaymentForm } from "./mobile-money"
import {
  accountAccountTypeForm,
  accountGroupForm,
  newAccountForm,
} from "./accounts"
import { newTaxForm } from "./taxes-and-periods"
import {
  budgetPostForm,
  editAnalyticAccountForm,
  editAnalyticDistributionModelForm,
  editAnalyticLineForm,
  newAnalyticAccountForm,
  newAnalyticDistributionModelForm,
  newAnalyticLineForm,
  newBudgetForm,
  updateBudgetLineActualsForm,
} from "./budgets-and-analytics"
import {
  editBankStatementLineForm,
  editReconciliationWidgetForm,
  newBankStatementLineForm,
  newReconciliationWidgetForm,
  stageBankStatementImportForm,
} from "./reconciliation"
import {
  newConsolidationAccountForm,
  newConsolidationJournalForm,
  newEliminationEntryForm,
} from "./consolidation"

export * from "./invoices"
export * from "./payments"
export * from "./mobile-money"
export * from "./accounts"
export * from "./taxes-and-periods"
export * from "./budgets-and-analytics"
export * from "./reconciliation"
export * from "./intercompany"
export * from "./consolidation"
export * from "./fx"
export * from "./assets-and-credit"

export const accountingFormConfigs = (t: TFunction): Record<string, FormConfig> => ({
  "new-invoice": newInvoiceForm(t),
  "new-bill": newBillForm(t),
  "new-journal-entry": newJournalEntryForm(t),
  "new-account": newAccountForm(t),
  "new-tax": newTaxForm(t),
  "new-operational-payment-account": newOperationalPaymentAccountForm(t),
  "new-operational-payment-transaction": newOperationalPaymentTransactionForm(t),
  "allocate-operational-payment": allocateOperationalPaymentForm(t),
  "reverse-operational-payment": reverseOperationalPaymentForm(t),
  "new-operational-payment-fee": newOperationalPaymentFeeForm(t),
  "stage-bank-statement-import": stageBankStatementImportForm(t),
  "momo-rwanda-setup": momoRwandaSetupForm(t),
  "request-momo-payment": requestMomoPaymentForm(t),
  "new-budget": newBudgetForm(t),
  "budget-post": budgetPostForm(t),
  "update-budget-line-actuals": updateBudgetLineActualsForm(t),
  "account-account-type": accountAccountTypeForm(t),
  "account-group": accountGroupForm(t),
  "create-credit-note": createCreditNoteForm(t),
  "post-move": postMoveForm(t),
  "record-payment": recordPaymentForm(t),
  "new-analytic-account": newAnalyticAccountForm(t),
  "new-analytic-line": newAnalyticLineForm(t),
  "new-analytic-distribution-model": newAnalyticDistributionModelForm(t),
  "edit-analytic-account": editAnalyticAccountForm(t),
  "edit-analytic-line": editAnalyticLineForm(t),
  "edit-analytic-distribution-model": editAnalyticDistributionModelForm(t),
  "new-bank-statement-line": newBankStatementLineForm(t, {
    statementId: "",
    defaultCurrencyId: "",
  }),
  "edit-bank-statement-line": editBankStatementLineForm(t, {
    lineId: "",
    date: "",
    amount: 0,
    amountCurrency: 0,
    accountNumber: "",
    transactionType: "",
  }),
  "new-reconciliation-widget": newReconciliationWidgetForm(t),
  "edit-reconciliation-widget": editReconciliationWidgetForm(t, {
    widgetId: "",
    accountId: "",
    partnerId: "",
    mode: "bank",
    moveLineIds: [],
    toCheck: false,
  }),
  "new-consolidation-account": newConsolidationAccountForm(t),
  "new-consolidation-journal": newConsolidationJournalForm(t),
  "new-elimination-entry": newEliminationEntryForm(t),
})
