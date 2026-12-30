"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "../../http"

export interface MobileMoneyConnectionView {
  id: number
  organizationId: number
  companyId: number
  paymentAccountId: number
  providerCode: string
  mode: "Manual" | "DirectApi" | string
  environment: "Sandbox" | "Live" | string
  countryCode: string
  currencyCode: string
  targetEnvironment: string
  displayName: string
  displayNumber: string
  identifierKind: "msisdn" | "merchant_code" | string
  accountHolderName: string | null
  showOnInvoices: boolean
  status: string
  syncStatus: string
  isActive: boolean
  lastError: string | null
  credentialsConfigured: boolean
  apiUserMasked: string | null
  subscriptionKeyHint: string | null
  webhookUrl: string | null
}

export interface MobileMoneyIntentRow {
  id: number | string
  organization_id?: number | string
  organizationId?: number | string
  company_id?: number | string
  companyId?: number | string
  connection_id?: number | string
  connectionId?: number | string
  payment_account_id?: number | string
  paymentAccountId?: number | string
  intent_key?: string
  intentKey?: string
  partner_id?: number | string
  partnerId?: number | string
  source_move_id?: unknown
  sourceMoveId?: unknown
  amount_text?: string
  amountText?: string
  currency_code?: string
  currencyCode?: string
  counterparty_msisdn_masked?: string
  counterpartyMsisdnMasked?: string
  state?: unknown
  provider_status?: unknown
  providerStatus?: unknown
  financial_transaction_id?: unknown
  financialTransactionId?: unknown
  failure_reason?: unknown
  failureReason?: unknown
  payment_transaction_id?: unknown
  paymentTransactionId?: unknown
}

export interface SetupMobileMoneyInput {
  companyId: number
  providerCode?: "Mtn"
  displayName: string
  identifierKind: "msisdn" | "merchant_code"
  identifier: string
  accountHolderName?: string
  countryCode?: string
  currencyCode?: string
  mode: "manual" | "direct_api"
  environment: "sandbox" | "live"
  targetEnvironment?: string
  showOnInvoices?: boolean
  enableInPos?: boolean
  autoProvisionAccounting?: boolean
  accountJournalId?: number
  feeAccountId?: number
  clearingAccountId?: number
  isPrimary?: boolean
  credentials?: {
    apiUser?: string
    apiKey?: string
    subscriptionKey?: string
  }
}

/** Proof the server requires before a wallet may take real payments. */
export interface MobileMoneyLiveActivationEvidence {
  approvalReference: string
  approvedBy: string
  sandboxVerified: boolean
  evidenceReference: string
}

export interface UpdateMobileMoneyConnectionInput {
  paymentAccountId: number
  companyId: number
  displayName?: string
  displayNumber?: string
  identifierKind?: "msisdn" | "merchant_code"
  accountHolderName?: string
  showOnInvoices?: boolean
  mode?: "manual" | "direct_api"
  environment?: "sandbox" | "live"
  targetEnvironment?: string
  currencyCode?: string
  isActive?: boolean
  liveActivationEvidence?: MobileMoneyLiveActivationEvidence
  credentials?: {
    apiUser?: string
    apiKey?: string
    subscriptionKey?: string
  }
}

export interface CreateMobileMoneyIntentInput {
  companyId: number
  connectionId: number
  partnerId: number
  sourceMoveId?: number
  amount: string
  payerMsisdn: string
  payerMessage?: string
  payeeNote?: string
  idempotencyKey?: string
}

async function readJsonOrThrow<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message =
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : typeof (payload as { message?: unknown }).message === "string"
          ? (payload as { message: string }).message
          : `Request failed (HTTP ${response.status})`
    throw new Error(message)
  }
  return payload as T
}

export function mobileMoneyConnectionsKey(companyId: number | null | undefined) {
  return ["mobile-money", "connections", companyId ?? 0] as const
}

export function mobileMoneyIntentsKey(
  companyId: number | null | undefined,
  state?: string,
  sourceMoveId?: number,
) {
  return ["mobile-money", "intents", companyId ?? 0, state ?? "all", sourceMoveId ?? "all"] as const
}

export function useMobileMoneyConnections(companyId: number | null | undefined, enabled = true) {
  return useQuery<MobileMoneyConnectionView[]>({
    queryKey: mobileMoneyConnectionsKey(companyId),
    enabled: enabled && typeof companyId === "number" && companyId > 0,
    queryFn: async () => {
      const res = await apiFetch(`/api/payments/mobile-money/connections?companyId=${companyId}`)
      const json = await readJsonOrThrow<{ data?: MobileMoneyConnectionView[] }>(res)
      return json.data ?? []
    },
  })
}

/** Whether this deployment allows MTN MoMo to take real payments. Off until known. */
export function useMtnLiveCollectionEnabled(companyId: number | null | undefined) {
  return useQuery<boolean>({
    queryKey: ["mobile-money", "live-collection", companyId ?? 0],
    enabled: typeof companyId === "number" && companyId > 0,
    queryFn: async () => {
      const res = await apiFetch(`/api/payments/mobile-money/capabilities?companyId=${companyId}`)
      const json = await readJsonOrThrow<{
        data?: { providers?: { stdbProviderCode: string; liveExecutionEnabled: boolean }[] }
      }>(res)
      return json.data?.providers?.some((p) => p.stdbProviderCode === "Mtn" && p.liveExecutionEnabled) ?? false
    },
  })
}

export function useSetupMobileMoney() {
  const qc = useQueryClient()
  return useMutation<MobileMoneyConnectionView, Error, SetupMobileMoneyInput>({
    mutationFn: async (input) => {
      const res = await apiFetch("/api/payments/mobile-money/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
      const json = await readJsonOrThrow<{ data: MobileMoneyConnectionView }>(res)
      return json.data
    },
    // A failed setup can still have saved the wallet, so refresh either way.
    onSettled: (_data, _error, vars) => {
      void qc.invalidateQueries({ queryKey: mobileMoneyConnectionsKey(vars.companyId) })
      void qc.invalidateQueries({ queryKey: ["payment-accounts"] })
    },
  })
}

export function useSandboxProvisionMomo() {
  const qc = useQueryClient()
  return useMutation<
    {
      stored: boolean
      apiUser?: string
      apiKey?: string
      apiUserMasked?: string
      subscriptionKeyHint: string
    },
    Error,
    { companyId: number; subscriptionKey: string; paymentAccountId?: number }
  >({
    mutationFn: async (input) => {
      const res = await apiFetch("/api/payments/mobile-money/sandbox-provision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
      const json = await readJsonOrThrow<{
        data: {
          stored: boolean
          apiUser?: string
          apiKey?: string
          apiUserMasked?: string
          subscriptionKeyHint: string
        }
      }>(res)
      return json.data
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: mobileMoneyConnectionsKey(vars.companyId) })
    },
  })
}

export function useUpdateMobileMoneyConnection() {
  const qc = useQueryClient()
  return useMutation<MobileMoneyConnectionView, Error, UpdateMobileMoneyConnectionInput>({
    mutationFn: async ({ paymentAccountId, ...body }) => {
      const res = await apiFetch(`/api/payments/mobile-money/connections/${paymentAccountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const json = await readJsonOrThrow<{ data: MobileMoneyConnectionView }>(res)
      return json.data
    },
    // The wallet can be saved even when linking the payment server fails.
    onSettled: (_data, _error, vars) => {
      void qc.invalidateQueries({ queryKey: mobileMoneyConnectionsKey(vars.companyId) })
    },
  })
}

export function useTestMobileMoneyConnection() {
  const qc = useQueryClient()
  return useMutation<
    { ok: boolean; data?: { targetEnvironment: string; currency?: string; availableBalance?: string }; error?: string },
    Error,
    { paymentAccountId: number; companyId: number }
  >({
    mutationFn: async ({ paymentAccountId, companyId }) => {
      const res = await apiFetch(
        `/api/payments/mobile-money/connections/${paymentAccountId}/test?companyId=${companyId}`,
        { method: "POST" },
      )
      return readJsonOrThrow(res)
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: mobileMoneyConnectionsKey(vars.companyId) })
    },
  })
}

export function useRotateMobileMoneyWebhook() {
  const qc = useQueryClient()
  return useMutation<
    { webhookUrl: string | null },
    Error,
    { paymentAccountId: number; companyId: number }
  >({
    mutationFn: async ({ paymentAccountId, companyId }) => {
      const res = await apiFetch(
        `/api/payments/mobile-money/connections/${paymentAccountId}/rotate-webhook-token?companyId=${companyId}`,
        { method: "POST" },
      )
      const json = await readJsonOrThrow<{ data: { webhookUrl: string | null } }>(res)
      return json.data
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: mobileMoneyConnectionsKey(vars.companyId) })
    },
  })
}

export function useMobileMoneyIntents(
  companyId: number | null | undefined,
  options?: { state?: string; sourceMoveId?: number; enabled?: boolean; refetchInterval?: number | false },
) {
  return useQuery<MobileMoneyIntentRow[]>({
    queryKey: mobileMoneyIntentsKey(companyId, options?.state, options?.sourceMoveId),
    enabled: (options?.enabled ?? true) && typeof companyId === "number" && companyId > 0,
    refetchInterval: options?.refetchInterval ?? false,
    queryFn: async () => {
      const params = new URLSearchParams({ companyId: String(companyId) })
      if (options?.state) params.set("state", options.state)
      if (options?.sourceMoveId != null) params.set("sourceMoveId", String(options.sourceMoveId))
      const res = await apiFetch(`/api/payments/mobile-money/intents?${params}`)
      const json = await readJsonOrThrow<{ data?: MobileMoneyIntentRow[] }>(res)
      return json.data ?? []
    },
  })
}

export function useCreateMobileMoneyIntent() {
  const qc = useQueryClient()
  return useMutation<MobileMoneyIntentRow, Error, CreateMobileMoneyIntentInput>({
    mutationFn: async (input) => {
      const res = await apiFetch("/api/payments/mobile-money/intents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
      const json = await readJsonOrThrow<{ data: MobileMoneyIntentRow }>(res)
      return json.data
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mobile-money", "intents"] })
    },
  })
}

export function useRefreshMobileMoneyIntent() {
  const qc = useQueryClient()
  return useMutation<MobileMoneyIntentRow | null, Error, { intentId: number; companyId: number }>({
    mutationFn: async ({ intentId, companyId }) => {
      const res = await apiFetch(
        `/api/payments/mobile-money/intents/${intentId}/refresh?companyId=${companyId}`,
        { method: "POST" },
      )
      const json = await readJsonOrThrow<{ data?: MobileMoneyIntentRow | null }>(res)
      return json.data ?? null
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mobile-money", "intents"] })
    },
  })
}

export function useMaterializeMobileMoneyIntent() {
  const qc = useQueryClient()
  return useMutation<
    MobileMoneyIntentRow | null,
    Error,
    { intentId: number; companyId: number; autoPost?: boolean }
  >({
    mutationFn: async ({ intentId, companyId, autoPost = true }) => {
      const res = await apiFetch(`/api/payments/mobile-money/intents/${intentId}/materialize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId, autoPost }),
      })
      const json = await readJsonOrThrow<{ data?: MobileMoneyIntentRow | null }>(res)
      return json.data ?? null
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mobile-money", "intents"] })
      void qc.invalidateQueries({ queryKey: ["payment-transactions"] })
      void qc.invalidateQueries({ queryKey: ["account-payments"] })
    },
  })
}
