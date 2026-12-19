"use client"

import { useMemo } from "react"
import {
  projectPaymentAllocations,
  type PaymentAllocationCollection,
  type PaymentAllocationRow,
} from "@lumiere/erp-shared/payment-allocation-projection"

import { dispatchNamedOperation } from "../../operation-dispatch"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { stringifyReducerCommandBody } from "@lumiere/api-client"
import type {
  AccountAccountTypeQueryRow,
  AccountAccountQueryRow,
  AccountJournalQueryRow,
  AccountMoveLineQueryRow,
  AccountMoveQueryRow,
  AccountTaxQueryRow,
} from "@lumiere/stdb/resource-reads"
import { createStdbSdk } from "@lumiere/stdb/sdk"
import { apiFetch } from "../../http"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  paymentParamsToJson,
  type ClearablePatch,
} from "@lumiere/erp-shared/accounting-create-params"
import { stdbParamsToJson, encodeOptionalU64 } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64 } from "@lumiere/erp-shared/u64"
import type {
  AccountFiscalYear,
  AccountPeriod,
  AddAccountMoveLineParams,
  AllocatePaymentParams,
  CreateAccountAccountParams,
  CreateAccountAccountTypeParams,
  CreateAccountAssetParams,
  CreateAccountBankStatementParams,
  CreateAccountGroupParams,
  CreateAccountJournalParams,
  CreateAccountMoveParams,
  CreateAccountTaxParams,
  CreateCreditNoteParams,
  CreateCrossoveredBudgetLineParams,
  CreateCrossoveredBudgetParams,
  CreateCurrencyRateParams,
  CreatePaymentAccountParams,
  CreatePaymentFeeParams,
  CreatePaymentParams,
  CreatePaymentTransactionParams,
  ApplyHistoricalPaymentAllocationsParams as GeneratedApplyHistoricalPaymentAllocationsParams,
  CrossoveredBudget,
  DeleteAccountMoveLineParams,
  DeprecateAccountAccountParams,
  DisposeAccountAssetParams,
  ReversePaymentTransactionParams,
  StageBankStatementImportParams,
  UpdateAccountAccountParams,
  UpdateAccountAssetParams,
  UpdateAccountBankStatementParams,
  UpdateAccountAccountTypeParams,
  UpdateAccountGroupParams,
  UpdateAccountJournalParams,
  UpdateAccountTaxParams,
  UpdateCrossoveredBudgetLineParams,
  UpdateCrossoveredBudgetParams,
  UpdatePaymentAccountParams,
} from "@lumiere/stdb/types"
import {
  invalidateStdbQueryResources,
  useCompanyScopedTypedQuery,
  useTypedStdbQuery,
} from "../stdb"
import { stdbInvalidationFor } from "@lumiere/contracts/stdb-reducer-invalidation"
import { useCurrencies } from "../settings"
import {
  POST_PAYMENT_AFFECTS,
  RECONCILE_PAYMENT_AFFECTS,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"

import {
  httpResponseError,
  responseErrorMessage as parseCallError,
} from "@lumiere/api-client/response-error"

/** Generated reducer input retained as the public UI boundary for one payment batch. */
export type ApplyHistoricalPaymentAllocationsParams =
  GeneratedApplyHistoricalPaymentAllocationsParams

/** One document allocation within an atomic historical-payment batch. */
export type HistoricalPaymentAllocationInput =
  ApplyHistoricalPaymentAllocationsParams["allocations"][number]

const HISTORICAL_PAYMENT_ALLOCATION_RESOURCES = [
  "payment-reconciliations",
  "payment-transactions",
  "account-payments",
  "account-moves",
  "account-move-lines",
] as const

/**
 * Apply a posted historical payment to one or more original-total documents.
 *
 * The Rust BFF injects organization scope from the authenticated session. The
 * generated params retain company scope and are encoded with the same SATS
 * conventions as named reducer commands.
 */
export async function applyHistoricalPaymentAllocationsCommand(
  params: ApplyHistoricalPaymentAllocationsParams,
): Promise<void> {
  const response = await apiFetch("/api/accounting/historical-payment-allocations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyReducerCommandBody({
      params: stdbParamsToJson(params, "ApplyHistoricalPaymentAllocationsParams"),
    }),
  })
  if (!response.ok) {
    throw await httpResponseError(
      response,
      "Failed to apply historical payment allocations",
    )
  }
}

export function useApplyHistoricalPaymentAllocations(
  organizationId: bigint | number,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, ApplyHistoricalPaymentAllocationsParams>({
    mutationFn: applyHistoricalPaymentAllocationsCommand,
    onSuccess: () =>
      invalidateStdbQueryResources(
        qc,
        organizationId,
        HISTORICAL_PAYMENT_ALLOCATION_RESOURCES,
      ),
  })
}
export function useAccountPaymentTerms(
  organizationId: bigint,
  options?: { staleTime?: number; enabled?: boolean },
) {
  return useTypedStdbQuery("account-payment-terms", organizationId, options)
}

export function useAccountPaymentTermLines(
  organizationId: bigint,
  options?: { staleTime?: number; enabled?: boolean },
) {
  return useTypedStdbQuery("account-payment-term-lines", organizationId, options)
}

export function useAccountPayments(
  organizationId: bigint,
  options?: { staleTime?: number; enabled?: boolean },
) {
  return useTypedStdbQuery("account-payments", organizationId, options)
}

export function usePaymentAccounts(organizationId: bigint) {
  return useTypedStdbQuery("payment-accounts", organizationId)
}

export function usePaymentFees(organizationId: bigint) {
  return useTypedStdbQuery("payment-fees", organizationId)
}

export function usePaymentTransactions(organizationId: bigint, options?: { staleTime?: number; enabled?: boolean }) {
  return useTypedStdbQuery("payment-transactions", organizationId, options)
}

export function usePaymentReconciliations(organizationId: bigint, options?: { staleTime?: number; enabled?: boolean }) {
  return useTypedStdbQuery("payment-reconciliations", organizationId, options)
}

export function usePaymentReversals(organizationId: bigint, options?: { staleTime?: number; enabled?: boolean }) {
  return useTypedStdbQuery("payment-reversals", organizationId, options)
}

function allocationRead(query: {
  data?: readonly PaymentAllocationRow[]
  isLoading: boolean
  isError: boolean
  error: unknown
  refetch: () => unknown
}): PaymentAllocationCollection {
  if (query.isError) {
    const status = query.error && typeof query.error === "object" && "status" in query.error ? query.error.status : undefined
    return { rows: [], state: { status: status === 401 || status === 403 ? "denied" : "error", onRetry: () => { void query.refetch() } } }
  }
  if (query.isLoading || !query.data) return { rows: [], state: { status: "loading" } }
  return { rows: query.data, state: { status: "ready" } }
}

/** Cached resource reads shared with the workspace; failed sources never become zero balances. */
export function usePaymentAllocationBalances(organizationId: bigint, companyId: bigint) {
  const options = { enabled: organizationId > 0n && companyId > 0n }
  const payments = useAccountPayments(organizationId, options)
  const moves = useTypedStdbQuery("account-moves", organizationId, options)
  const moveLines = useTypedStdbQuery("account-move-lines", organizationId, options)
  const transactions = usePaymentTransactions(organizationId, options)
  const reversals = usePaymentReversals(organizationId, options)
  const currencies = useCurrencies()
  return useMemo(() => projectPaymentAllocations({
    organizationId, companyId,
    payments: allocationRead(payments), moves: allocationRead(moves), moveLines: allocationRead(moveLines),
    transactions: allocationRead(transactions), reversals: allocationRead(reversals), currencies: allocationRead(currencies),
  }), [organizationId, companyId, payments, moves, moveLines, transactions, reversals, currencies])
}

export function useCreatePaymentAccount(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePaymentAccountParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_payment_account", { params: stdbParamsToJson(params, "CreatePaymentAccountParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useUpdatePaymentAccount(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { accountId: bigint; params: UpdatePaymentAccountParams }>({
    mutationFn: async ({ accountId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_payment_account", { accountId, params: stdbParamsToJson(params, "UpdatePaymentAccountParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useArchivePaymentAccount(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint>({
    mutationFn: async (accountId) => {
      const { urlPath, init } = stdbBffCommandPost("archive_payment_account", { accountId })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useCreatePaymentTransaction(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePaymentTransactionParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_payment_transaction", { params: stdbParamsToJson(params, "CreatePaymentTransactionParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function usePostPaymentTransaction(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint>({
    mutationFn: async (transactionId) => {
      const { urlPath, init } = stdbBffCommandPost("post_payment_transaction", { transactionId: transactionId })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useAllocatePaymentTransaction(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, AllocatePaymentParams>({
    mutationFn: async (params) => {
      await dispatchNamedOperation("allocate_payment_transaction", { params: stdbParamsToJson(params, "AllocatePaymentParams") }, "Unable to allocate the payment")
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useReversePaymentTransaction(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { transactionId: bigint; params: ReversePaymentTransactionParams }>({
    mutationFn: async ({ transactionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("reverse_payment_transaction", { transactionId: transactionId, params: stdbParamsToJson(params, "ReversePaymentTransactionParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useVoidPaymentTransaction(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint>({
    mutationFn: async (transactionId) => {
      const { urlPath, init } = stdbBffCommandPost("void_payment_transaction", { transactionId: transactionId })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

export function useCreatePaymentFee(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePaymentFeeParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_payment_fee", { params: stdbParamsToJson(params, "CreatePaymentFeeParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateOperationalPaymentQueries(qc, organizationId),
  })
}

/** The one `reconcile_payment_with_invoice` invocation, shared by the mutation hook and the workflow. */
export async function reconcilePaymentWithInvoiceCommand(args: {
  paymentMoveId: bigint
  invoiceMoveId: bigint
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("reconcile_payment_with_invoice", { paymentMoveId: args.paymentMoveId, invoiceMoveId: args.invoiceMoveId })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to reconcile payment")
}

export function useReconcilePaymentWithInvoice(organizationId: number, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: reconcilePaymentWithInvoiceCommand,
    onSuccess: () => invalidateStdbQueryResources(qc, organizationId, RECONCILE_PAYMENT_AFFECTS),
  })
}

export async function createAccountPaymentCommand(params: CreatePaymentParams) {
  const { urlPath, init } = stdbBffCommandPost("create_payment", { params: paymentParamsToJson(params) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw new Error(await parseCallError(r))
}

export function useCreateAccountPayment(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: createAccountPaymentCommand,
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

/** The one `post_payment` invocation, shared by the mutation hook and the workflow action. */
export async function postAccountPaymentCommand(paymentId: bigint): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("post_payment", { paymentId: paymentId })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to post payment")
}

export function usePostAccountPayment(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: postAccountPaymentCommand,
    onSuccess: () => invalidateStdbQueryResources(qc, organizationId, POST_PAYMENT_AFFECTS),
  })
}

export function useCancelAccountPayment(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (paymentId: bigint) => {
      const { urlPath, init } = stdbBffCommandPost("cancel_payment", { paymentId: paymentId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => {
      invalidateAccountPaymentQueries(qc, organizationId)
      invalidateStdbQueryResources(qc, organizationId, ["account-moves"])
    },
  })
}

/** The one `register_payment_on_invoice` invocation, shared by the mutation hook and the workflow. */
export async function registerPaymentOnInvoiceCommand(args: {
  paymentId: bigint
  invoiceIds: bigint[]
  isBill: boolean
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("register_payment_on_invoice", { paymentId: args.paymentId, invoiceIds: args.invoiceIds, isBill: args.isBill })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to register payment")
}

export function useRegisterPaymentOnInvoice(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: registerPaymentOnInvoiceCommand,
    onSuccess: () => invalidateStdbQueryResources(qc, organizationId, RECONCILE_PAYMENT_AFFECTS),
  })
}

export function useCreatePaymentTerm(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: Record<string, unknown>) => {
      const { urlPath, init } = stdbBffCommandPost("create_payment_term", { params: stdbParamsToJson(params as object, "CreatePaymentTermParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function useUpdatePaymentTerm(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: {
      termId: bigint
      name: string | null
      note: string | null
      isActive: boolean | null
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_payment_term", {
        termId: args.termId,
        name: args.name,
        note: args.note,
        isActive: args.isActive,
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function useDeletePaymentTerm(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (termId: bigint) => {
      const { urlPath, init } = stdbBffCommandPost("delete_payment_term", { termId: termId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function useCreatePaymentTermLine(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: Record<string, unknown>) => {
      const { urlPath, init } = stdbBffCommandPost("create_payment_term_line", { params: stdbParamsToJson(params as object, "CreatePaymentTermLineParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function useUpdatePaymentTermLine(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: {
      lineId: bigint
      value: Record<string, unknown> | null
      valueAmount: number | null
      days: number | null
      months: number | null
      daysAfterEndOfMonth: boolean | null
      sequence: number | null
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_payment_term_line", { lineId: args.lineId, value: args.value, valueAmount: args.valueAmount, days: args.days, months: args.months, daysAfterEndOfMonth: args.daysAfterEndOfMonth, sequence: args.sequence })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function useDeletePaymentTermLine(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (lineId: bigint) => {
      const { urlPath, init } = stdbBffCommandPost("delete_payment_term_line", { lineId: lineId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateAccountPaymentQueries(qc, organizationId),
  })
}

export function invalidateOperationalPaymentQueries(qc: ReturnType<typeof useQueryClient>, organizationId: bigint) {
  for (const resource of [
    "payment-accounts",
    "payment-fees",
    "payment-reconciliations",
    "payment-reversals",
    "payment-transactions",
    "account-moves",
    "account-move-lines",
    "account-payments",
  ]) {
    void qc.invalidateQueries({ queryKey: ["stdb", resource, String(organizationId)] })
  }
}

export function invalidateAccountPaymentQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: number,
) {
  invalidateStdbQueryResources(qc, organizationId, [
    "account-payments",
    "account-payment-terms",
    "account-payment-term-lines",
  ])
}
