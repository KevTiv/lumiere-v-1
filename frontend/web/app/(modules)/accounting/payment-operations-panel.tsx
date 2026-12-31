"use client"

import Link from "next/link"
import { paymentDirection, paymentProviderCode, paymentTransactionStatus } from "@lumiere/erp-shared/state-registry"
import { paymentProviderCodeLabels } from "@lumiere/i18n/state-labels"
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeftRightIcon, Building2Icon, CircleDollarSignIcon, FileUpIcon, PlusIcon, ReceiptTextIcon, RefreshCwIcon, RotateCcwIcon, SendIcon, SettingsIcon, SmartphoneIcon, Trash2Icon } from "lucide-react"

import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { paymentFileChoices } from "../../../lib/payment-review"
import { useTranslation } from "@lumiere/i18n"
import {
  allocateOperationalPaymentForm,
  newOperationalPaymentAccountForm,
  newOperationalPaymentFeeForm,
  newOperationalPaymentTransactionForm,
  reverseOperationalPaymentForm,
  stageBankStatementImportForm,
} from "@lumiere/ui/lib/accounting-form-configs"
import { mergeFieldDefaultValues, mergeSelectOptionsForFields } from "@lumiere/ui/lib/form-config-merge"
import { mergeModuleStates, moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { RuntimeFormModal } from "../../../../packages/ui/src/forms/runtime-form-modal"
import {
  useAllocatePaymentTransaction,
  useArchivePaymentAccount,
  useCreatePaymentAccount,
  useCreatePaymentFee,
  useCreatePaymentTransaction,
  usePaymentAccounts,
  usePaymentAllocationBalances,
  usePaymentFees,
  usePaymentReversals,
  usePaymentReconciliations,
  usePaymentTransactions,
  usePostPaymentTransaction,
  useReversePaymentTransaction,
  useVoidPaymentTransaction,
} from "@lumiere/query-hooks/hooks/accounting/payments"
import { useApproveBankStatementImport, useStageBankStatementImport, useBankStatementImports } from "@lumiere/query-hooks/hooks/accounting/bank-statements"
import type { PartnerType, PaymentDirection, PaymentFeeBearer, PaymentProviderCode } from "@lumiere/stdb/types"
import type { FormConfig, FormField, FormValues } from "@lumiere/ui/lib/form-types"
import { nullableBigIntU64 as asId, unwrapSome as optionValue } from "@lumiere/erp-shared/form-coercion"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import { paymentMinorUnitsText, paymentMoneyMinor } from "@lumiere/erp-shared/payment-allocation-projection"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { HISTORICAL_ACCOUNTING_IMPORT_SOURCE } from "./historical-payment-import"
import { allocationFailureIsDefinitive, preparePaymentAllocationAttempt, type PaymentAllocationAttempt } from "./payment-allocation-attempt"
import { allocationReadback, allocationSource, paymentId, paymentInputAmount, prepareStatementImport, statementBalanceReview, statementImportReadback, statementReviewMatches, type PaymentLookupRow, type PreparedStatementImport, type WorkflowReadback } from "./payment-workflow-model"
import {
  buildPaymentFeeMetadata,
  buildUnifiedReconciliationQueue,
  detectCrossChannelDuplicate,
  feePolicyToBearerTag,
  parseFeeBearerPolicy,
  toMinorUnits,
  type ChannelPaymentSnapshot,
  type FeeBearerPolicy,
} from "./payment-fee-reconciliation-model"
import { PaymentAllocationReview, StatementImportReview, type SubmittedAllocation } from "./payment-workflow-previews"
import {
  useMaterializeMobileMoneyIntent,
  useMobileMoneyIntents,
  useRefreshMobileMoneyIntent,
} from "@lumiere/query-hooks/hooks/accounting"
import { MomoDialDialog } from "../../../components/momo-dial-code"
import { MomoRequestDialog, readIntentOpt, readIntentState } from "./momo-request-dialog"

type Row = Record<string, unknown>

const NO_ROWS: Row[] = []
const NO_STATEMENT_IMPORTS = { imports: NO_ROWS, lines: NO_ROWS }

function PaymentSourceNotice({ state }: { state: ModuleDataState }) {
  const { t } = useTranslation()
  return state.status === "loading"
    ? <p role="status">{t("common.loading")}</p>
    : <ModuleDataNotice state={mergeModuleStates([state])} />
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function numberValue(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function idList(value: unknown): bigint[] {
  return String(value ?? "")
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => BigInt(part))
}

function enumValue<T>(tag: string): T {
  return { tag } as T
}

function rowId(row: Row): bigint | null {
  return asId(row.id)
}

function statusVariant(status: string | undefined) {
  if (status === "Posted") return "default" as const
  if (status === "Reversed" || status === "Voided") return "destructive" as const
  return "secondary" as const
}

export interface PaymentOperationsPanelProps {
  organizationId: number
  companyId: bigint
  defaultCurrencyId: bigint
  currencyOptions: Array<{ value: string; label: string }>
  journalOptions: Array<{ value: string; label: string }>
  glAccountOptions: Array<{ value: string; label: string }>
  partnerOptions: Array<{ value: string; label: string }>
  moveLines: Row[]
  scopeAvailable?: boolean
  onRecoveryLockChange?: (locked: boolean) => void
  moves?: readonly PaymentLookupRow[]
  glAccounts?: readonly PaymentLookupRow[]
  lookupDataReady?: boolean
}

export function PaymentOperationsPanel({
  organizationId,
  companyId,
  defaultCurrencyId,
  currencyOptions,
  journalOptions,
  glAccountOptions,
  partnerOptions,
  moveLines,
  scopeAvailable = true,
  onRecoveryLockChange,
  moves = [],
  glAccounts = [],
  lookupDataReady = false,
}: PaymentOperationsPanelProps) {
  const { t } = useTranslation()
  const organization = BigInt(organizationId)
  const accountsRead = usePaymentAccounts(organization)
  const accountsState = moduleQueryState({ ...accountsRead, isLoading: accountsRead.isPending })
  const accounts = accountsState.status === "ready" ? accountsRead.data ?? NO_ROWS : NO_ROWS
  const transactionsRead = usePaymentTransactions(organization)
  const transactionsState = moduleQueryState({ ...transactionsRead, isLoading: transactionsRead.isPending })
  const transactions = transactionsState.status === "ready" ? transactionsRead.data ?? NO_ROWS : NO_ROWS
  const reconciliationsRead = usePaymentReconciliations(organization)
  const { data: reconciliations = [] } = reconciliationsRead
  const allocationBalances = usePaymentAllocationBalances(organization, companyId)
  const { data: reversals = [] } = usePaymentReversals(organization)
  const { data: fees = [] } = usePaymentFees(organization)
  const statementImportsRead = useBankStatementImports(organization, companyId)
  // A successful response carries both the import headers and their validation lines.
  const statementImportsState = moduleQueryState({
    ...statementImportsRead,
    isLoading: statementImportsRead.isPending,
    data: statementImportsRead.data?.imports,
  })
  const statementImportWorkspace = statementImportsState.status === "ready"
    ? statementImportsRead.data ?? NO_STATEMENT_IMPORTS
    : NO_STATEMENT_IMPORTS
  const canAddAccount = scopeAvailable && accountsState.status === "ready"
  const canRecordPayment = canAddAccount && transactionsState.status === "ready"
  const canStageStatement = scopeAvailable && statementImportsState.status === "ready"
  const createAccount = useCreatePaymentAccount(organization)
  const archiveAccount = useArchivePaymentAccount(organization)
  const createTransaction = useCreatePaymentTransaction(organization)
  const postTransaction = usePostPaymentTransaction(organization)
  const allocateTransaction = useAllocatePaymentTransaction(organization)
  const reverseTransaction = useReversePaymentTransaction(organization)
  const createFee = useCreatePaymentFee(organization)
  const voidTransaction = useVoidPaymentTransaction(organization)
  const stageStatementImport = useStageBankStatementImport(organizationId)
  const approveStatementImport = useApproveBankStatementImport(organizationId)
  const companyNum = Number(companyId)
  const momoIntentsQuery = useMobileMoneyIntents(Number.isFinite(companyNum) ? companyNum : null, { enabled: scopeAvailable })
  const refreshMomoIntent = useRefreshMobileMoneyIntent()
  const materializeMomoIntent = useMaterializeMobileMoneyIntent()
  const [momoDialogOpen, setMomoDialogOpen] = useState(false)
  const [momoDialDirection, setMomoDialDirection] = useState<"collect" | "pay" | null>(null)

  const [accountDialogOpen, setAccountDialogOpen] = useState(false)
  const [transactionDialogOpen, setTransactionDialogOpen] = useState(false)
  const [statementImportDialogOpen, setStatementImportDialogOpen] = useState(false)
  const [allocatingTransaction, setAllocatingTransaction] = useState<Row | null>(null)
  const [allocationDialogOpen, setAllocationDialogOpen] = useState(false)
  const [submittedAllocation, setSubmittedAllocation] = useState<SubmittedAllocation | null>(null)
  const [allocationRequestState, setAllocationRequestState] = useState<"accepted" | "unknown" | null>(null)
  const [statementReview, setStatementReview] = useState<PreparedStatementImport | null>(null)
  const [submittedStatement, setSubmittedStatement] = useState<PreparedStatementImport | null>(null)
  const [statementRequestState, setStatementRequestState] = useState<"accepted" | "unknown" | null>(null)
  const [statementPreparing, setStatementPreparing] = useState(false)
  const statementValues = useRef<FormValues | null>(null)
  const [reversingTransaction, setReversingTransaction] = useState<Row | null>(null)
  const [feeTransaction, setFeeTransaction] = useState<Row | null>(null)
  const [voidingTransaction, setVoidingTransaction] = useState<Row | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const allocationAttemptRef = useRef<PaymentAllocationAttempt | null>(null)
  const [unresolvedAllocation, setUnresolvedAllocation] = useState<PaymentAllocationAttempt | null>(null)
  const inScope = (row: Row) => asId(row.organizationId ?? row.organization_id) === organization && asId(row.companyId ?? row.company_id) === companyId
  const companyTransactions = (transactions as Row[]).filter(inScope)
  const session = useErpSession()
  const { currentUser, permissionsReady, checkPermission, roles, policies } = useRBAC()
  const [submittedPayment, setSubmittedPayment] = useState<string | null>(null)
  const allowFiles = scopeAvailable && permissionsReady && session.activeCompanyReady && !!session.identity
    && currentUser?.id === session.identity && session.organizationId === organizationId
    && String(session.activeCompanyId) === String(companyId) && checkPermission("document", "read").allowed
    && checkPermission("document_version", "read").allowed
  const files = useQuery({
    queryKey: ["payment-files", organizationId, String(companyId), session.identity, JSON.stringify({ roles, policies })],
    enabled: !!allowFiles && (transactionDialogOpen || companyTransactions.some((row) =>
      paymentTransactionStatus.id(row.status) === "Draft" && Array.isArray(row.evidenceDocumentIds) && row.evidenceDocumentIds.length > 0)),
    gcTime: 0,
    retry: false,
    queryFn: () => fetchQueryList(`/api/query/documents?companyId=${companyId}`, "Unable to load payment evidence"),
  })
  const fileOptions = useMemo(() => allowFiles && files.isSuccess && !files.isFetching
    ? paymentFileChoices(files.data, organizationId, companyId) : [],
  [allowFiles, files.data, files.isFetching, files.isSuccess, companyId, organizationId])
  const balancesByTransaction = new Map(allocationBalances.rows.filter((balance) => balance.transactionId).map((balance) => [balance.transactionId!, balance]))

  const activeAccounts = useMemo(
    () => (accounts as Row[]).filter((account) => paymentId(account.organizationId) === organization && paymentId(account.companyId) === companyId && optionValue(account.archivedAt) == null && account.active !== false),
    [accounts, organization, companyId],
  )
  const accountOptions = useMemo(
    () => activeAccounts.map((account) => ({
      value: String(account.id),
      label: `${String(account.name ?? account.id)} · ${paymentProviderCode.id(account.providerCode ?? account.provider_code) ?? "—"}`,
    })),
    [activeAccounts],
  )
  const accountById = useMemo(
    () => new Map(activeAccounts.map((account) => [String(account.id), account])),
    [activeAccounts],
  )
  const allocationData = useMemo(() => allocationSource({
    transactionId: allocatingTransaction?.id, organizationId: organization, companyId,
    ready: scopeAvailable && allocationBalances.state.status === "ready" && lookupDataReady && accountsRead.isSuccess && !accountsRead.isFetching && transactionsRead.isSuccess && !transactionsRead.isFetching && reconciliationsRead.isSuccess && !reconciliationsRead.isFetching,
    transactions, paymentAccounts: accounts, reconciliations, lines: moveLines, moves, glAccounts,
  }), [allocatingTransaction?.id, organization, companyId, scopeAvailable, allocationBalances.state.status, lookupDataReady, accountsRead.isSuccess, accountsRead.isFetching, transactionsRead.isSuccess, transactionsRead.isFetching, reconciliationsRead.isSuccess, reconciliationsRead.isFetching, transactions, accounts, reconciliations, moveLines, moves, glAccounts])
  const allocationResult: WorkflowReadback = submittedAllocation && reconciliationsRead.isSuccess && !reconciliationsRead.isFetching
    ? allocationReadback(submittedAllocation.params, reconciliations, organization) : { kind: "pending" }
  const statementResult: WorkflowReadback = submittedStatement && statementImportsRead.isSuccess && !statementImportsRead.isFetching
    ? statementImportReadback(submittedStatement, statementImportWorkspace.imports, statementImportWorkspace.lines) : { kind: "pending" }
  const moveLineOptions = useMemo(() => {
    const items = allocationData.kind === "ready" ? allocationData.items : []
    const options = items.map((item) => ({ value: String(item.line.id), label: `${String(item.move.name ?? item.move.id)} · ${String(item.line.name ?? item.line.id)} · ${item.residual.toLocaleString()}` }))
    if (submittedAllocation && !options.some((option) => option.value === String(submittedAllocation.params.allocatedMoveLineId))) {
      options.push({ value: String(submittedAllocation.params.allocatedMoveLineId), label: String(submittedAllocation.item.line.name ?? submittedAllocation.item.line.id) })
    }
    return options
  }, [allocationData, submittedAllocation])
  const reversedTransactionIds = useMemo(
    () => new Set((reversals as Row[]).filter((row) => asId(row.organizationId) === organization && asId(row.companyId) === companyId).map((reversal) => String(reversal.originalTransactionId ?? ""))),
    [reversals, organization, companyId],
  )
  const feesByTransaction = useMemo(() => {
    const map = new Map<string, Row[]>()
    for (const fee of fees as Row[]) {
      if (asId(fee.organizationId) !== organization || asId(fee.companyId) !== companyId) continue
      const key = String(fee.paymentTransactionId ?? "")
      map.set(key, [...(map.get(key) ?? []), fee])
    }
    return map
  }, [fees, organization, companyId])
  const statementImports = statementImportWorkspace.imports as Row[]
  const statementImportLines = statementImportWorkspace.lines as Row[]

  const unifiedChannelSnapshots = useMemo<readonly ChannelPaymentSnapshot[]>(() => {
    const snapshots: ChannelPaymentSnapshot[] = []
    for (const intent of momoIntentsQuery.data ?? []) {
      const state = readIntentState(intent) || "Pending"
      const lower = state.toLowerCase()
      const amountRaw = String(intent.amount_text ?? intent.amountText ?? "0")
      const grossMinor = toMinorUnits(amountRaw, 2) ?? 0n
      const refs: string[] = []
      const intentKey = readIntentOpt(intent.intent_key ?? intent.intentKey)
      const finRef = readIntentOpt(intent.financial_transaction_id ?? intent.financialTransactionId)
      if (intentKey) refs.push(intentKey)
      if (finRef) refs.push(finRef)
      const linkedTx = readIntentOpt(intent.payment_transaction_id ?? intent.paymentTransactionId)
      snapshots.push({
        channel: "mobile_money_intent",
        recordId: String(intent.id),
        companyId,
        currencyCode: String(intent.currency_code ?? intent.currencyCode ?? "RWF"),
        direction: "inbound",
        grossMinor,
        feeMinor: 0n,
        netMinor: grossMinor,
        occurredAtMs: Date.now(),
        counterpartyKey: readIntentOpt(intent.partner_id ?? intent.partnerId)
          ? `partner:${readIntentOpt(intent.partner_id ?? intent.partnerId)}`
          : null,
        idempotencyKey: intentKey,
        providerReferences: refs,
        state,
        claimsCash: ["submitted", "pending", "confirmed", "unknown", "materialized"].includes(lower),
        linkedTransactionId: linkedTx,
        failureReason: readIntentOpt(intent.failure_reason ?? intent.failureReason),
      })
    }
    for (const tx of companyTransactions) {
      if (stringValue(optionValue(tx.sourceEntity)) === "reversal") continue
      const status = paymentTransactionStatus.id(tx.status) ?? "Draft"
      const lower = status.toLowerCase()
      const txFees = feesByTransaction.get(String(tx.id)) ?? []
      const feeSum = txFees.reduce((sum, f) => sum + numberValue(f.amount) + numberValue(f.taxAmount), 0)
      const grossMinor = toMinorUnits(numberValue(tx.grossExternalAmount ?? tx.settlementAmount), 2) ?? 0n
      const netMinor = toMinorUnits(numberValue(tx.netAccountAmount ?? tx.settlementAmount), 2) ?? 0n
      const feeMinor = toMinorUnits(feeSum, 2) ?? 0n
      const extRef = stringValue(optionValue(tx.externalReference))
      snapshots.push({
        channel: "manual_payment",
        recordId: String(tx.id),
        companyId,
        currencyCode: String(tx.currencyId ?? "RWF"),
        direction: (paymentDirection.id(tx.direction) ?? "Inbound").toLowerCase(),
        grossMinor,
        feeMinor,
        netMinor,
        occurredAtMs: Date.now(),
        counterpartyKey: tx.partnerId != null ? `partner:${String(tx.partnerId)}` : null,
        idempotencyKey: null,
        providerReferences: extRef ? [extRef] : [],
        state: status,
        claimsCash: lower === "draft" || lower === "posted",
      })
    }
    for (const line of statementImportLines) {
      const ref = stringValue(optionValue(line.reference))
      const err = stringValue(optionValue(line.validationError)) || null
      const amtMinor = toMinorUnits(Math.abs(numberValue(line.amount)), 2) ?? 0n
      snapshots.push({
        channel: "bank_statement_import",
        recordId: String(line.id),
        companyId,
        currencyCode: "RWF",
        direction: numberValue(line.amount) >= 0 ? "inbound" : "outbound",
        grossMinor: amtMinor,
        feeMinor: 0n,
        netMinor: amtMinor,
        occurredAtMs: Date.now(),
        counterpartyKey: null,
        idempotencyKey: null,
        providerReferences: ref ? [ref] : [],
        state: err ? "needs_review" : "staged",
        claimsCash: err == null,
        failureReason: err,
      })
    }
    return snapshots
  }, [companyId, companyTransactions, feesByTransaction, momoIntentsQuery.data, statementImportLines])

  const reconciliationQueue = useMemo(
    () => buildUnifiedReconciliationQueue({ records: unifiedChannelSnapshots, nowMs: Date.now() }),
    [unifiedChannelSnapshots],
  )

  const paymentAccountForm = useMemo(
    () => mergeFieldDefaultValues(mergeSelectOptionsForFields(newOperationalPaymentAccountForm(t), {
      currencyId: currencyOptions,
      accountJournalId: journalOptions,
      feeAccountId: glAccountOptions,
      clearingAccountId: glAccountOptions,
    }), { currencyId: String(defaultCurrencyId) }),
    [currencyOptions, defaultCurrencyId, glAccountOptions, journalOptions, t],
  )
  const paymentTransactionForm = useMemo(
    () => mergeFieldDefaultValues(mergeSelectOptionsForFields(newOperationalPaymentTransactionForm(t), {
      paymentAccountId: accountOptions,
      evidenceDocumentIds: fileOptions,
      partnerId: partnerOptions,
      currencyId: currencyOptions,
    }), { currencyId: String(defaultCurrencyId) }),
    [accountOptions, currencyOptions, defaultCurrencyId, fileOptions, partnerOptions, t],
  )
  const allocationForm = useMemo(
    (): FormConfig => {
      const form = mergeFieldDefaultValues(mergeSelectOptionsForFields(allocateOperationalPaymentForm(t), {
        allocatedMoveLineId: moveLineOptions,
        writeOffAccountId: allocationData.kind === "ready" ? allocationData.writeOffAccounts.map((account) => ({ value: String(account.id), label: String(account.name ?? account.id) })) : [],
      }), { writeOffAmount: 0 })
      return { ...form, size: "xl", sections: form.sections.map((section) => ({ ...section, fields: section.fields.flatMap<FormField>((field) => {
        if (field.name === "allocatedMoveLineId" && field.type === "select") return [{ ...field, searchable: true }]
        if (field.name === "writeOffAmount") return [
          { id: "writeOffEnabled", name: "writeOffEnabled", type: "switch" as const, label: t("accounting.workflowTools.enableWriteOff", { defaultValue: "Add a separate write-off" }), defaultValue: false, width: "full" as const },
          { ...field, visibleWhen: { field: "writeOffEnabled", equals: "true" }, validation: { custom: (value: unknown) => (paymentInputAmount(value) ?? 0) > 0 ? null : t("accounting.workflowTools.positiveWriteOff", { defaultValue: "Enter a positive write-off amount, or turn off the write-off." }) } },
        ]
        if (field.name === "writeOffAccountId") return [{ ...field, visibleWhen: { field: "writeOffEnabled", equals: "true" }, required: true }]
        return [field]
      }) })) }
    },
    [allocationData, moveLineOptions, t],
  )
  const paymentFeeForm = useMemo(
    (): FormConfig => {
      const base = mergeSelectOptionsForFields(newOperationalPaymentFeeForm(t), {
        feeAccountId: glAccountOptions,
        taxAccountId: glAccountOptions,
      })
      const policyField: FormField = {
        id: "feeBearerPolicy",
        name: "feeBearerPolicy",
        type: "select",
        label: "Fee bearer policy",
        defaultValue: "merchant_borne",
        options: [
          { value: "merchant_borne", label: "Merchant-borne (deducted from cash net)" },
          { value: "customer_borne", label: "Customer-borne (collected on top, credited to fee recovery)" },
          { value: "separately_charged", label: "Separately charged (keep gross collection, post linked fee move)" },
        ],
        width: "full",
      }
      return {
        ...base,
        sections: base.sections.map((section, idx) =>
          idx === 0 ? { ...section, fields: [policyField, ...section.fields] } : section,
        ),
      }
    },
    [glAccountOptions, t],
  )
  const statementImportForm = useMemo(
    () => ({ ...mergeFieldDefaultValues(mergeSelectOptionsForFields(stageBankStatementImportForm(t), {
      journalId: journalOptions,
      currencyId: currencyOptions,
    }), { currencyId: String(defaultCurrencyId), openingBalance: 0 }), size: "xl" as const,
    submitLabel: t("accounting.workflowTools.stageReviewed", { defaultValue: "Stage reviewed rows" }) }),
    [currencyOptions, defaultCurrencyId, journalOptions, t],
  )

  const saveAccount = async (data: Row) => {
    try {
      setFormError(null)
      if (!canAddAccount) throw new Error("Refresh payment accounts before creating an account.")
      const currencyId = asId(data.currencyId)
      const accountJournalId = asId(data.accountJournalId)
      const providerCode = stringValue(data.providerCode) || "Other"
      const providerLabel = stringValue(data.providerLabel)
      if (companyId <= 0n || currencyId == null || accountJournalId == null) throw new Error("Choose a company currency and accounting journal")
      if (providerCode === "Other" && !providerLabel) throw new Error("Enter the provider label")
      await createAccount.mutateAsync({
        companyId,
        providerCode: enumValue<PaymentProviderCode>(providerCode),
        name: stringValue(data.name),
        providerLabel: providerLabel || undefined,
        referenceRaw: stringValue(data.referenceRaw) || undefined,
        currencyId,
        accountJournalId,
        feeAccountId: asId(data.feeAccountId) ?? undefined,
        clearingAccountId: asId(data.clearingAccountId) ?? undefined,
        isPrimary: data.isPrimary === true,
        metadata: undefined,
      })
      setAccountDialogOpen(false)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to create the payment account"
      setFormError(message)
      throw cause
    }
  }

  const saveTransaction = async (data: Row) => {
    try {
      setFormError(null)
      if (!canRecordPayment) throw new Error("Refresh payment accounts and transactions before recording a payment.")
      const paymentAccountId = asId(data.paymentAccountId)
      const partnerId = asId(data.partnerId)
      const currencyId = asId(data.currencyId)
      const occurredAt = new Date(stringValue(data.occurredAt))
      const sourceEntity = stringValue(data.sourceEntity)
      const sourceEntityId = asId(data.sourceEntityId)
      if (companyId <= 0n || paymentAccountId == null || partnerId == null || currencyId == null) throw new Error("Choose a payment account, partner, and currency")
      if (Number.isNaN(occurredAt.getTime())) throw new Error("Enter a valid provider event time")
      if ((sourceEntity !== "") !== (sourceEntityId != null)) {
        throw new Error("Source record type and ID must be supplied together")
      }
      const evidenceDocumentIds = idList(data.evidenceDocumentIds)
      if (evidenceDocumentIds.length > 10 || evidenceDocumentIds.some((id) => !fileOptions.some((file) => file.value === String(id)))) {
        throw new Error(t("accounting.forms.operationalPaymentTransaction.evidenceUnavailable"))
      }
      const extRef = stringValue(data.externalReference)
      if (extRef) {
        const dup = detectCrossChannelDuplicate(
          {
            channel: "manual_payment",
            companyId,
            currencyCode: String(currencyId),
            direction: (stringValue(data.direction) || "Inbound").toLowerCase(),
            amountMinor: toMinorUnits(numberValue(data.settlementAmount), 2) ?? 0n,
            occurredAtMs: occurredAt.getTime(),
            counterpartyKey: `partner:${String(partnerId)}`,
            idempotencyKey: null,
            providerReferences: [extRef],
          },
          unifiedChannelSnapshots,
        )
        if (dup) {
          throw new Error(`Duplicate payment blocked (${dup.matchKind}): ${dup.reason}`)
        }
      }
      await createTransaction.mutateAsync({
        companyId,
        paymentAccountId,
        direction: enumValue<PaymentDirection>(stringValue(data.direction) || "Inbound"),
        partnerType: enumValue<PartnerType>(stringValue(data.partnerType) || "Customer"),
        partnerId,
        externalReference: extRef || undefined,
        grossExternalAmount: numberValue(data.grossExternalAmount),
        settlementAmount: numberValue(data.settlementAmount),
        netAccountAmount: numberValue(data.netAccountAmount),
        currencyId,
        occurredAt: stbTimestampFromDate(occurredAt),
        sourceEntity: sourceEntity || undefined,
        sourceEntityId: sourceEntityId ?? undefined,
        evidenceDocumentIds,
        metadata: undefined,
      })
      setTransactionDialogOpen(false)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to record the payment transaction"
      setFormError(message)
      throw cause
    }
  }

  const openAllocation = (transaction: Row) => {
    setFormError(null)
    if (!submittedAllocation || allocationResult.kind === "confirmed") {
      setAllocatingTransaction(transaction)
      setSubmittedAllocation(null)
      setAllocationRequestState(null)
    }
    setAllocationDialogOpen(true)
  }

  const closeAllocation = (open: boolean) => {
    setAllocationDialogOpen(open)
    if (!open && (!submittedAllocation || allocationResult.kind === "confirmed")) {
      setAllocatingTransaction(null)
      setSubmittedAllocation(null)
      setAllocationRequestState(null)
    }
  }

  const saveAllocation = async (data: FormValues) => {
    if (submittedAllocation) return
    const previousOutcomeUnknown = allocationAttemptRef.current != null
    let submitted = false
    try {
      setFormError(null)
      if (!scopeAvailable) throw new Error("Select the original company before allocating this payment.")
      const source = allocationData
      const allocatedMoveLineId = paymentId(data.allocatedMoveLineId)
      const item = source.kind === "ready" ? source.items.find((candidate) => paymentId(candidate.line.id) === allocatedMoveLineId) : null
      const allocatedAmount = paymentInputAmount(data.allocatedAmount)
      const writeOffAmount = data.writeOffEnabled === true ? paymentInputAmount(data.writeOffAmount) : 0
      const writeOffAccountId = data.writeOffEnabled === true ? paymentId(data.writeOffAccountId) : null
      if (source.kind !== "ready" || !item || allocatedMoveLineId == null || allocatedAmount == null || allocatedAmount <= 0) {
        throw new Error(t("accounting.workflowTools.invalidAllocation", { defaultValue: "Choose a current open item and enter a positive allocation amount." }))
      }
      if (writeOffAmount == null || writeOffAmount < 0 || (data.writeOffEnabled === true && (writeOffAmount <= 0 || !source.writeOffAccounts.some((account) => paymentId(account.id) === writeOffAccountId)))) {
        throw new Error(t("accounting.workflowTools.invalidWriteOff", { defaultValue: "Enter a positive write-off and choose an allowed write-off account, or turn off the write-off." }))
      }
      const transactionId = paymentId(source.transaction.id)
      const currencyId = paymentId(source.transaction.currencyId)
      if (!transactionId || !currencyId) throw new Error(t("accounting.workflowTools.unavailableAllocation", { defaultValue: "The authorized payment or open-item data is unavailable. Refresh the data before allocating. Missing balances are not treated as zero." }))
      const balance = balancesByTransaction.get(String(transactionId))
      const amountMinor = balance ? paymentMoneyMinor(data.allocatedAmount, balance.decimalPlaces) : null
      if (allocationBalances.state.status !== "ready" || !balance || amountMinor == null || amountMinor <= 0n || amountMinor > balance.remainingMinor) {
        throw new Error("Enter a positive allocation within the payment's available balance. Refresh unavailable payment balances before continuing.")
      }
      const attempt = preparePaymentAllocationAttempt(allocationAttemptRef.current, organization, {
        companyId, paymentTransactionId: transactionId, allocatedMoveLineId, allocatedAmount, currencyId,
        writeOffAmount, writeOffAccountId: writeOffAccountId ?? undefined, metadata: undefined,
      }, () => `allocate-payment:${globalThis.crypto.randomUUID()}`)
      allocationAttemptRef.current = attempt
      setUnresolvedAllocation(attempt)
      const request: SubmittedAllocation = { transaction: source.transaction, item, available: source.available, params: attempt.params }
      setSubmittedAllocation(request)
      setAllocationRequestState("unknown")
      submitted = true
      await allocateTransaction.mutateAsync(request.params)
      setAllocationRequestState("accepted")
    } catch (cause) {
      if (submitted && allocationFailureIsDefinitive(cause, previousOutcomeUnknown)) {
        allocationAttemptRef.current = null
        setUnresolvedAllocation(null)
        setSubmittedAllocation(null)
        setAllocationRequestState(null)
      }
      setFormError(cause instanceof Error ? cause.message : t("accounting.workflowTools.allocationFailed", { defaultValue: "Unable to allocate the payment" }))
      throw cause
    }
  }

  const retryAllocation = async () => {
    const attempt = allocationAttemptRef.current
    if (!attempt || !scopeAvailable || attempt.organizationId !== organization || attempt.params.companyId !== companyId) return
    try {
      setActionError(null)
      setAllocationDialogOpen(true)
      await allocateTransaction.mutateAsync(attempt.params)
      setAllocationRequestState("accepted")
    } catch (cause) {
      // A rejected retry cannot establish the earlier command's outcome.
      setActionError(cause instanceof Error ? cause.message : "The allocation response remains unresolved.")
    }
  }

  const saveReversal = async (data: Row) => {
    const transactionId = reversingTransaction && rowId(reversingTransaction)
    try {
      setFormError(null)
      if (!scopeAvailable) throw new Error("Select the original company before reversing this payment.")
      if (transactionId == null) throw new Error("The selected transaction has no ID")
      await reverseTransaction.mutateAsync({
        transactionId,
        params: { companyId, reason: stringValue(data.reason) || undefined, metadata: undefined },
      })
      setReversingTransaction(null)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to reverse the payment"
      setFormError(message)
      throw cause
    }
  }

  const saveFee = async (data: Row) => {
    const transaction = feeTransaction
    const transactionId = transaction == null ? null : rowId(transaction)
    try {
      setFormError(null)
      if (!scopeAvailable) throw new Error("Select the original company before adding a fee.")
      if (transaction == null || transactionId == null) throw new Error("The selected transaction has no ID")
      const amount = numberValue(data.amount)
      const taxAmount = numberValue(data.taxAmount)
      if (amount < 0 || taxAmount < 0) throw new Error("Fee and tax amounts cannot be negative")
      const rawPolicy = stringValue(data.feeBearerPolicy)
      const policy: FeeBearerPolicy =
        rawPolicy === "customer_borne" || rawPolicy === "separately_charged"
          ? rawPolicy
          : rawPolicy === "merchant_borne"
            ? "merchant_borne"
            : parseFeeBearerPolicy(data.bearer, undefined)
      const paymentAccount = accountById.get(String(transaction.paymentAccountId))
      const feeAccountId =
        policy === "customer_borne"
          ? (asId(data.feeAccountId) ?? asId(paymentAccount?.clearingAccountId) ?? asId(paymentAccount?.feeAccountId))
          : (asId(data.feeAccountId) ?? asId(paymentAccount?.feeAccountId))
      const taxAccountId = asId(data.taxAccountId)
      if (amount > 0 && feeAccountId == null) {
        throw new Error(
          policy === "customer_borne"
            ? "Choose a fee recovery or clearing account"
            : "Choose a fee expense account",
        )
      }
      if (taxAmount > 0 && taxAccountId == null) throw new Error("Choose a fee tax account")
      const bearerTag = rawPolicy ? feePolicyToBearerTag(policy) : (stringValue(data.bearer) || "Company")
      await createFee.mutateAsync({
        companyId,
        paymentTransactionId: transactionId,
        bearer: enumValue<PaymentFeeBearer>(bearerTag),
        amount,
        feeAccountId: feeAccountId ?? undefined,
        taxAccountId: taxAccountId ?? undefined,
        taxAmount,
        providerReference: stringValue(data.providerReference) || undefined,
        metadata: buildPaymentFeeMetadata(policy, asId(paymentAccount?.clearingAccountId)),
      })
      setFeeTransaction(null)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to add the payment fee"
      setFormError(message)
      throw cause
    }
  }

  const voidDraft = async () => {
    const transactionId = voidingTransaction == null ? null : rowId(voidingTransaction)
    if (transactionId == null) return
    try {
      setActionError(null)
      if (!scopeAvailable) throw new Error("Select the original company before voiding this payment.")
      await voidTransaction.mutateAsync(transactionId)
      setVoidingTransaction(null)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to void the payment")
    }
  }

  const reviewStatementImport = async () => {
    if (submittedStatement || statementPreparing) return
    try {
      setFormError(null)
      if (!canStageStatement) throw new Error("Refresh bank statement imports before reviewing a statement.")
      setStatementPreparing(true)
      const values = statementValues.current
      if (!values) throw new Error(t("accounting.workflowTools.reviewFirst", { defaultValue: "Choose a CSV file and statement setup, then select Review CSV. No rows are sent to the server during this review." }))
      const review = await prepareStatementImport(values, companyId, t("accounting.workflowTools.importSetup", { defaultValue: "Choose a CSV file, journal, currency, and finite opening balance." }))
      if (statementValues.current && statementReviewMatches(review, statementValues.current, companyId)) setStatementReview(review)
    } catch (cause) {
      setStatementReview(null)
      setFormError(cause instanceof Error ? cause.message : t("accounting.workflowTools.reviewFailed", { defaultValue: "Unable to review the CSV" }))
    } finally {
      setStatementPreparing(false)
    }
  }

  const closeStatementImport = (open: boolean) => {
    setStatementImportDialogOpen(open)
    if (!open && (!submittedStatement || statementResult.kind === "confirmed")) {
      setStatementReview(null)
      setSubmittedStatement(null)
      setStatementRequestState(null)
      statementValues.current = null
    }
  }

  const saveStatementImport = async (data: FormValues) => {
    if (submittedStatement) return
    let submitted = false
    try {
      setFormError(null)
      if (!canStageStatement) throw new Error("Refresh bank statement imports before importing a statement.")
      const review = statementReview
      if (!review || !statementReviewMatches(review, data, companyId) || !statementBalanceReview(review).withinEnvelope) {
        throw new Error(t("accounting.workflowTools.reviewAgain", { defaultValue: "Review the current file and setup before staging." }))
      }
      const prior = statementImportReadback(review, statementImportWorkspace.imports, statementImportWorkspace.lines)
      if (prior.kind === "ambiguous" || prior.kind === "conflict") throw new Error(t("accounting.workflowTools.importKeyConflict", { defaultValue: "An import with this file identity has different saved data. Review the saved import before continuing." }))
      setSubmittedStatement(review)
      setStatementRequestState(prior.kind === "confirmed" ? "accepted" : "unknown")
      if (prior.kind === "confirmed") return
      submitted = true
      await stageStatementImport.mutateAsync({ companyId: review.companyId, journalId: review.journalId, currencyId: review.currencyId, params: review.params })
      setStatementRequestState("accepted")
    } catch (cause) {
      if (submitted && allocationFailureIsDefinitive(cause)) {
        setSubmittedStatement(null)
        setStatementRequestState(null)
      }
      setFormError(cause instanceof Error ? cause.message : t("accounting.workflowTools.stageFailed", { defaultValue: "Unable to stage the statement import" }))
      throw cause
    }
  }

  const approveImport = async (statementImport: Row) => {
    const importId = rowId(statementImport)
    if (importId == null) return
    try {
      setActionError(null)
      if (!canStageStatement) throw new Error("Refresh bank statement imports before approving the statement import.")
      await approveStatementImport.mutateAsync(importId)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to approve the statement import")
    }
  }

  const post = async (transaction: Row) => {
    const transactionId = rowId(transaction)
    if (transactionId == null) return
    try {
      setActionError(null)
      if (!scopeAvailable) throw new Error("Select the original company before posting this payment.")
      setSubmittedPayment(null)
      await postTransaction.mutateAsync(transactionId)
      setSubmittedPayment(`${organizationId}/${companyId}/${session.identity}/${transactionId}`)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to post the payment")
    }
  }

  const mutationPending = createAccount.isPending || createTransaction.isPending || postTransaction.isPending || allocateTransaction.isPending || reverseTransaction.isPending || createFee.isPending || voidTransaction.isPending || stageStatementImport.isPending || approveStatementImport.isPending
  const mutationBusy = mutationPending || !scopeAvailable
  const recoveryLocked = mutationPending || unresolvedAllocation != null || (submittedStatement != null && statementResult.kind !== "confirmed")
  const allocationScopeMatches = unresolvedAllocation == null
    || (unresolvedAllocation.organizationId === organization && unresolvedAllocation.params.companyId === companyId)
  useEffect(() => { onRecoveryLockChange?.(recoveryLocked) }, [onRecoveryLockChange, recoveryLocked])
  useEffect(() => {
    // A transport acknowledgement does not establish the business outcome.
    if (allocationScopeMatches && allocationResult.kind === "confirmed") {
      allocationAttemptRef.current = null
      setUnresolvedAllocation(null)
    }
  }, [allocationScopeMatches, allocationResult.kind])

  return (
    <div className="space-y-4">
      {actionError ? <p role="alert" className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">{actionError}</p> : null}
      {unresolvedAllocation && !allocateTransaction.isPending ? <div role="alert" className="space-y-2 rounded-(--panel-radius) border border-warning/35 bg-warning/8 px-(--panel-padding) py-(--item-padding) text-sm text-foreground"><p>The allocation response is unresolved. Retry the original allocation with the same values to recover its result.</p>{!allocationScopeMatches ? <p>{t("accounting.paymentOperations.returnToAllocationCompany", { defaultValue: "Return to company #{{companyId}} to recover the original allocation.", companyId: String(unresolvedAllocation.params.companyId) })}</p> : null}<Button size="sm" variant="outline" disabled={!scopeAvailable || mutationPending || !allocationScopeMatches} onClick={() => void retryAllocation()}>Retry original allocation</Button></div> : null}
      {scopeAvailable ? <>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Payment accounts</CardTitle>
            <CardDescription>Cash drawers, bank accounts, and mobile-money wallets that post through accounting journals.</CardDescription>
          </div>
          <CardAction className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" render={<Link href="/settings?section=mobile-money" />} nativeButton={false}>
              <SettingsIcon data-icon="inline-start" />
              MTN MoMo setup
            </Button>
            {canAddAccount ? <Button size="sm" onClick={() => { setFormError(null); setAccountDialogOpen(true) }}><PlusIcon data-icon="inline-start" />Add account</Button> : null}
          </CardAction>
        </CardHeader>
        <CardContent>
          {accountsState.status !== "ready" ? <PaymentSourceNotice state={accountsState} />
          : activeAccounts.length > 0 ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{activeAccounts.map((account) => {
            const rawProvider = paymentProviderCode.id(account.providerCode ?? account.provider_code)
            const providerLabel = rawProvider
              ? paymentProviderCodeLabels.label(rawProvider as Parameters<typeof paymentProviderCodeLabels.label>[0], t)
              : "—"
            const accId = rowId(account)
            return (
              <div key={String(account.id)} className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium">{String(account.name ?? account.id)}</p>
                  <div className="flex items-center gap-1.5">
                    {account.isPrimary ? <Badge>Primary</Badge> : null}
                    {canAddAccount && accId != null ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        disabled={archiveAccount.isPending || mutationBusy}
                        onClick={() => void archiveAccount.mutateAsync(accId).catch((e) => setActionError(e instanceof Error ? e.message : "Unable to archive account"))}
                      >
                        Archive
                      </Button>
                    ) : null}
                  </div>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{providerLabel} · {String(optionValue(account.referenceMasked) ?? "No reference")}</p>
              </div>
            )
          })}</div> : <Empty><EmptyHeader><EmptyMedia variant="icon"><Building2Icon /></EmptyMedia><EmptyTitle>No payment accounts</EmptyTitle><EmptyDescription>Create the wallet, cash, or bank account that will receive operational payments.</EmptyDescription></EmptyHeader>{canAddAccount ? <EmptyContent><Button size="sm" onClick={() => setAccountDialogOpen(true)}><PlusIcon data-icon="inline-start" />Add account</Button></EmptyContent> : null}</Empty>}
        </CardContent>
      </Card>

      {(() => {
        const pendingOrConfirmed = (momoIntentsQuery.data ?? []).filter((intent) => {
          const st = readIntentState(intent).toLowerCase()
          return st === "confirmed" || st === "pending" || st === "unknown"
        })
        if (pendingOrConfirmed.length === 0) return null
        return (
          <Card>
            <CardHeader>
              <div>
                <CardTitle>MTN MoMo payment prompts</CardTitle>
                <CardDescription>Verified receipts awaiting recording into the ledger, plus active prompts awaiting customer PIN.</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {pendingOrConfirmed.map((intent) => {
                const id = Number(intent.id)
                const st = readIntentState(intent)
                const isConfirmed = st.toLowerCase() === "confirmed"
                const finRef = readIntentOpt(intent.financial_transaction_id ?? intent.financialTransactionId)
                return (
                  <div key={String(intent.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium">
                          {String(intent.amount_text ?? intent.amountText ?? "")} {String(intent.currency_code ?? intent.currencyCode ?? "")}
                        </p>
                        <Badge variant={isConfirmed ? "default" : "secondary"}>{st}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Payer {String(intent.counterparty_msisdn_masked ?? intent.counterpartyMsisdnMasked ?? "—")}
                        {finRef ? ` · MTN Ref ${finRef}` : ""}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {isConfirmed ? (
                        <Button
                          size="sm"
                          disabled={materializeMomoIntent.isPending}
                          onClick={() => void materializeMomoIntent.mutateAsync({ intentId: id, companyId: companyNum, autoPost: true }).then(() => void transactionsRead.refetch()).catch((e) => setActionError(e instanceof Error ? e.message : "Unable to record MoMo receipt"))}
                        >
                          Record &amp; Post
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={refreshMomoIntent.isPending}
                          onClick={() => void refreshMomoIntent.mutateAsync({ intentId: id, companyId: companyNum }).catch((e) => setActionError(e instanceof Error ? e.message : "Unable to refresh status"))}
                        >
                          <RefreshCwIcon data-icon="inline-start" />
                          Check status
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </CardContent>
          </Card>
        )
      })()}

      {reconciliationQueue.summary.totalItems > 0 ? (
        <Card data-testid="payment-reconciliation-queue">
          <CardHeader>
            <div>
              <CardTitle>Payment reconciliation queue</CardTitle>
              <CardDescription>
                Uncertain provider outcomes, gross/fee/net settlement differences, and cross-channel duplicate conflicts blocked from auto-posting.
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {reconciliationQueue.summary.uncertainOutcomes > 0 ? (
                <Badge variant="secondary">{reconciliationQueue.summary.uncertainOutcomes} uncertain</Badge>
              ) : null}
              {reconciliationQueue.summary.settlementDifferences > 0 ? (
                <Badge variant="outline">{reconciliationQueue.summary.settlementDifferences} difference{reconciliationQueue.summary.settlementDifferences === 1 ? "" : "s"}</Badge>
              ) : null}
              {reconciliationQueue.summary.duplicateConflicts > 0 ? (
                <Badge variant="destructive">{reconciliationQueue.summary.duplicateConflicts} duplicate{reconciliationQueue.summary.duplicateConflicts === 1 ? "" : "s"}</Badge>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {reconciliationQueue.items.map((item) => (
              <div key={item.id} className="flex flex-wrap items-start justify-between gap-2 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.category === "duplicate_conflict" ? "destructive" : "secondary"}>
                      {item.category.replace(/_/g, " ")}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">
                      {item.channel} #{item.recordId}
                      {item.providerReference ? ` · Ref ${item.providerReference}` : ""}
                    </span>
                    {item.autoPostBlocked ? <Badge variant="outline">Auto-post blocked</Badge> : null}
                  </div>
                  <p className="text-sm">{item.reason}</p>
                  <p className="text-xs text-muted-foreground">{item.recommendedAction}</p>
                </div>
                {item.channel === "mobile_money_intent" && item.category === "uncertain_outcome" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={refreshMomoIntent.isPending}
                    onClick={() =>
                      void refreshMomoIntent
                        .mutateAsync({ intentId: Number(item.recordId), companyId: companyNum })
                        .catch((e: unknown) => setActionError(e instanceof Error ? e.message : "Unable to refresh provider status"))
                    }
                  >
                    <RefreshCwIcon data-icon="inline-start" />
                    Verify status
                  </Button>
                ) : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Bank statement imports</CardTitle>
            <CardDescription>Stage a CSV for validation first. Approval creates bank-statement lines for the existing manual matching workspace.</CardDescription>
          </div>
          {canStageStatement ? <CardAction><Button size="sm" onClick={() => { setFormError(null); setStatementImportDialogOpen(true) }}><FileUpIcon data-icon="inline-start" />{t("accounting.workflowTools.importCsv", { defaultValue: "Import CSV" })}</Button></CardAction> : null}
        </CardHeader>
        <CardContent className="space-y-3">
          {statementImportsState.status !== "ready" ? <PaymentSourceNotice state={statementImportsState} />
          : statementImports.length > 0 ? statementImports.map((statementImport) => {
            const state = stringValue(statementImport.state).toLowerCase()
            const importLines = statementImportLines.filter((line) => String(line.importId) === String(statementImport.id))
            const failedLines = importLines.filter((line) => stringValue(optionValue(line.validationError))).length
            const invalidRows = numberValue(statementImport.invalidRows)
            const canApprove = state === "staged" && invalidRows === 0
            return <div key={String(statementImport.id)} className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2"><p className="font-medium">{String(optionValue(statementImport.fileName) ?? `Statement import ${statementImport.id}`)}</p><Badge variant={state === "approved" ? "default" : invalidRows > 0 ? "destructive" : "secondary"}>{state || "staged"}</Badge></div>
                  <p className="mt-1 text-sm text-muted-foreground">{numberValue(statementImport.validRows)} valid of {numberValue(statementImport.totalRows)} rows{invalidRows > 0 ? ` · ${invalidRows} need review` : ""}</p>
                  {failedLines > 0 ? <div className="mt-1 text-xs text-destructive"><p>{failedLines} staged row{failedLines === 1 ? " has" : "s have"} a validation error. Correct the CSV and stage it again; the identical retry is safely ignored.</p><ul className="mt-1 list-inside list-disc">{importLines.filter((line) => stringValue(optionValue(line.validationError))).slice(0, 3).map((line) => <li key={String(line.id)}>Row {String(line.rowNumber)}: {stringValue(optionValue(line.validationError))}</li>)}</ul></div> : null}
                  {state === "approved" ? <p className="mt-1 text-xs text-muted-foreground">Ready for matching. Open the Bank Statements workspace to assign candidates or manually reconcile its lines.</p> : null}
                </div>
                {canApprove ? <Button size="sm" variant="outline" disabled={mutationBusy} onClick={() => void approveImport(statementImport)}><SendIcon data-icon="inline-start" />Approve to reconcile</Button> : null}
              </div>
            </div>
          }) : <Empty><EmptyHeader><EmptyMedia variant="icon"><FileUpIcon /></EmptyMedia><EmptyTitle>No statement imports</EmptyTitle><EmptyDescription>{t("accounting.workflowTools.importEmpty", { defaultValue: "Upload a bank CSV to review its rows and balances before staging." })}</EmptyDescription></EmptyHeader>{canStageStatement ? <EmptyContent><Button size="sm" onClick={() => setStatementImportDialogOpen(true)}><FileUpIcon data-icon="inline-start" />{t("accounting.workflowTools.importCsv", { defaultValue: "Import CSV" })}</Button></EmptyContent> : null}</Empty>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div><CardTitle>Transactions & reconciliation</CardTitle><CardDescription>Record provider events, post them to the ledger, then match them to invoice or bill lines. Original-total history imports use the internal transaction ID shown below. Eligible migration payments must use source historical_accounting_import and an operator-supplied positive numeric migration batch reference.</CardDescription></div>
          <CardAction className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!canRecordPayment} onClick={() => setMomoDialDirection("collect")}>
              {t("accounting.momoDial.collectAction")}
            </Button>
            <Button size="sm" variant="outline" disabled={!canRecordPayment} onClick={() => setMomoDialDirection("pay")}>
              {t("accounting.momoDial.payAction")}
            </Button>
            <Button size="sm" variant="outline" disabled={!canRecordPayment} onClick={() => setMomoDialogOpen(true)}>
              <SmartphoneIcon data-icon="inline-start" />
              Request MoMo
            </Button>
            <Button size="sm" disabled={!canRecordPayment || activeAccounts.length === 0} onClick={() => { setFormError(null); setTransactionDialogOpen(true) }}><PlusIcon data-icon="inline-start" />Record payment</Button>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-3">
          {allocationBalances.state.status !== "ready" ? <div role="status" className="rounded-(--panel-radius) bg-muted/30 px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground"><p>{allocationBalances.state.status === "loading" ? "Loading payment allocation balances…" : allocationBalances.state.status === "denied" ? "Access to payment allocation balances is restricted." : "Complete payment allocation balances are unavailable. Allocation is paused until the ledger sources can be verified."}</p>{"onRetry" in allocationBalances.state && allocationBalances.state.onRetry ? <Button size="sm" variant="outline" className="mt-2" disabled={!scopeAvailable} onClick={allocationBalances.state.onRetry}>Retry balances</Button> : null}</div> : null}
          {transactionsState.status !== "ready" ? <PaymentSourceNotice state={transactionsState} />
          : companyTransactions.length > 0 ? companyTransactions.map((transaction) => {
            const id = rowId(transaction)
            const status = paymentTransactionStatus.id(transaction.status)
            const balance = balancesByTransaction.get(String(transaction.id))
            const transactionFees = feesByTransaction.get(String(transaction.id)) ?? []
            const account = accountById.get(String(transaction.paymentAccountId))
            const correction = stringValue(optionValue(transaction.sourceEntity)) === "reversal"
            const evidence = transaction.evidenceDocumentIds ?? transaction.evidence_document_ids
            const supporting = Array.isArray(evidence) && status === "Draft"
              ? evidence.map((file) => fileOptions.find((option) => option.value === String(file))?.label) : []
            const missingFiles = supporting.some((file) => !file)
            const canReverse = status === "Posted" && !correction && !reversedTransactionIds.has(String(transaction.id))
            return <div key={String(transaction.id)} data-testid={`payment-operation-${String(transaction.id)}`} className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2"><p className="font-medium">{String(optionValue(transaction.externalReference) ?? `Payment ${transaction.id}`)}</p><Badge variant={statusVariant(status)}>{status ?? "—"}</Badge></div>
                  <p className="mt-1 text-sm text-muted-foreground">{String(account?.name ?? "Payment account")} · {paymentDirection.id(transaction.direction) ?? "—"} · {balance ? paymentMinorUnitsText(balance.amountMinor, balance.decimalPlaces) : String(transaction.settlementAmount ?? "Amount unavailable")}</p>
                  <p className="mt-1 select-all font-mono text-xs text-muted-foreground" data-testid={`payment-transaction-id-${String(transaction.id)}`}>Internal transaction ID: {String(transaction.id)}</p>
                  {stringValue(optionValue(transaction.sourceEntity)) === HISTORICAL_ACCOUNTING_IMPORT_SOURCE ? <p className="mt-1 select-all font-mono text-xs text-muted-foreground">Migration batch reference: {String(optionValue(transaction.sourceEntityId) ?? "missing")}</p> : null}
                  {balance ? <p className="mt-1 text-xs text-muted-foreground" data-testid={`payment-allocation-balance-${String(transaction.id)}`}>{paymentMinorUnitsText(balance.allocatedMinor, balance.decimalPlaces)} allocated · {paymentMinorUnitsText(balance.remainingMinor, balance.decimalPlaces)} remaining · {currencyOptions.find((currency) => currency.value === balance.currencyId)?.label ?? `Currency #${balance.currencyId}`}</p> : null}
                  {supporting.length > 0 && <p className="mt-1 break-words text-sm text-muted-foreground">
                    {missingFiles ? t("accounting.forms.operationalPaymentTransaction.evidenceUnavailable")
                      : t("accounting.forms.operationalPaymentTransaction.share", { files: supporting.join(", ") })}
                  </p>}
                  {supporting.length > 0 && submittedPayment === `${organizationId}/${companyId}/${session.identity}/${id}` &&
                    <p role="status" className="mt-1 text-sm">{t("accounting.forms.operationalPaymentTransaction.requested")}</p>}
                  {transactionFees.length > 0 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {transactionFees.length} fee{transactionFees.length === 1 ? "" : "s"} ·{" "}
                      {transactionFees.reduce((sum, fee) => sum + numberValue(fee.amount) + numberValue(fee.taxAmount), 0).toLocaleString()} ·{" "}
                      {transactionFees.map((fee) => parseFeeBearerPolicy(fee.bearer, fee.metadata).replace(/_/g, " ")).join(", ")} · Gross{" "}
                      {numberValue(transaction.grossExternalAmount ?? transaction.settlementAmount).toLocaleString()} / Net{" "}
                      {numberValue(transaction.netAccountAmount ?? transaction.settlementAmount).toLocaleString()}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {status === "Draft" ? <><Button size="sm" variant="outline" disabled={mutationBusy} onClick={() => { setFormError(null); setFeeTransaction(transaction) }}><ReceiptTextIcon data-icon="inline-start" />Add fee</Button><Button size="sm" variant="outline" disabled={mutationBusy || id == null || missingFiles} onClick={() => void post(transaction)}><SendIcon data-icon="inline-start" />{supporting.length > 0 ? t("accounting.forms.operationalPaymentTransaction.send") : "Post"}</Button><Button size="sm" variant="outline" disabled={mutationBusy || id == null} onClick={() => setVoidingTransaction(transaction)}><Trash2Icon data-icon="inline-start" />Void</Button></> : null}
                  {status === "Posted" && !correction ? <Button size="sm" variant="outline" disabled={mutationBusy || unresolvedAllocation != null || allocationBalances.state.status !== "ready" || !balance || balance.remainingMinor <= 0n} onClick={() => openAllocation(transaction)}><ArrowLeftRightIcon data-icon="inline-start" />Allocate</Button> : null}
                  {canReverse ? <Button size="sm" variant="outline" disabled={mutationBusy || unresolvedAllocation != null} onClick={() => { setFormError(null); setReversingTransaction(transaction) }}><RotateCcwIcon data-icon="inline-start" />Reverse</Button> : null}
                </div>
              </div>
            </div>
          }) : <Empty><EmptyHeader><EmptyMedia variant="icon"><CircleDollarSignIcon /></EmptyMedia><EmptyTitle>No payment transactions</EmptyTitle><EmptyDescription>Record a provider event, post it, and allocate it to an open invoice or bill.</EmptyDescription></EmptyHeader></Empty>}
        </CardContent>
      </Card>
      </> : <p role="status" className="text-sm text-muted-foreground">Select a company to view payment operations.</p>}

      <RuntimeFormModal open={accountDialogOpen} onOpenChange={(open) => !open && setAccountDialogOpen(false)} staticConfig={paymentAccountForm} moduleId="accounting" organizationId={organizationId} isPending={createAccount.isPending} submissionDisabled={!canAddAccount} closeOnSubmit={false} showSubmitSuccessToast submitError={formError} onSubmit={saveAccount} />
      <RuntimeFormModal open={transactionDialogOpen} onOpenChange={(open) => !open && setTransactionDialogOpen(false)} staticConfig={paymentTransactionForm} moduleId="accounting" organizationId={organizationId} isPending={createTransaction.isPending} submissionDisabled={!canRecordPayment} closeOnSubmit={false} showSubmitSuccessToast submitError={formError} onSubmit={saveTransaction} />
      <RuntimeFormModal
        open={statementImportDialogOpen} onOpenChange={closeStatementImport} staticConfig={statementImportForm}
        moduleId="accounting" organizationId={organizationId} closeOnSubmit={false} submitError={formError}
        isPending={stageStatementImport.isPending || statementPreparing}
        submissionDisabled={!canStageStatement || !statementReview || !statementBalanceReview(statementReview).withinEnvelope || submittedStatement != null}
        transformConfig={(config) => ({ ...config, sections: config.sections.map((section) => ({ ...section, fields: section.fields.map((field) => ({ ...field, disabled: field.disabled || submittedStatement != null || statementPreparing })) })) })}
        onValuesChange={(values) => { statementValues.current = values; if (!submittedStatement) setStatementReview(null) }}
        formLeadingActions={<Button type="button" variant="outline" disabled={!canStageStatement || stageStatementImport.isPending || statementPreparing || submittedStatement != null} onClick={() => void reviewStatementImport()}>{t("accounting.workflowTools.reviewCsv", { defaultValue: "Review CSV" })}</Button>}
        renderPreview={(values) => <StatementImportReview review={submittedStatement ?? (statementReview && statementReviewMatches(statementReview, values, companyId) ? statementReview : null)} submitted={submittedStatement != null} result={statementResult} requestState={statementRequestState}
          onCheck={() => { void statementImportsRead.refetch() }} checking={statementImportsRead.isFetching}
          journalLabel={journalOptions.find((option) => option.value === String((submittedStatement ?? statementReview)?.journalId))?.label ?? "—"}
          currencyLabel={currencyOptions.find((option) => option.value === String((submittedStatement ?? statementReview)?.currencyId))?.label ?? "—"} />}
        onSubmit={saveStatementImport}
      />
      <RuntimeFormModal
        key={allocatingTransaction ? `allocate-${String(allocatingTransaction.id)}` : "allocate-none"}
        open={allocationDialogOpen} onOpenChange={closeAllocation} staticConfig={allocationForm}
        moduleId="accounting" organizationId={organizationId} isPending={allocateTransaction.isPending} closeOnSubmit={false}
        submissionDisabled={!scopeAvailable || submittedAllocation != null || allocationData.kind !== "ready" || allocationData.items.length === 0}
        transformConfig={(config) => ({ ...config, sections: config.sections.map((section) => ({ ...section, fields: section.fields.map((field) => ({
          ...field,
          ...((field.name === "writeOffAmount" || field.name === "writeOffAccountId") ? { visibleWhen: { field: "writeOffEnabled", equals: "true" } } : {}),
          disabled: field.disabled || submittedAllocation != null,
        })) })) })}
        submitError={formError} onSubmit={saveAllocation}
        renderPreview={(values) => <PaymentAllocationReview values={values} source={allocationData} submitted={submittedAllocation} result={allocationResult} requestState={allocationRequestState}
          onCheck={() => { void reconciliationsRead.refetch() }} checking={reconciliationsRead.isFetching}
          currencyLabel={currencyOptions.find((option) => option.value === String(submittedAllocation?.params.currencyId ?? (allocationData.kind === "ready" ? allocationData.transaction.currencyId : "")))?.label ?? "—"}
          partnerLabel={partnerOptions.find((option) => option.value === String(submittedAllocation?.transaction.partnerId ?? (allocationData.kind === "ready" ? allocationData.transaction.partnerId : "")))?.label ?? "—"} />}
      />
      <RuntimeFormModal key={reversingTransaction ? `reverse-${String(reversingTransaction.id)}` : "reverse-none"} open={reversingTransaction != null} onOpenChange={(open) => !open && setReversingTransaction(null)} staticConfig={reverseOperationalPaymentForm(t)} moduleId="accounting" organizationId={organizationId} isPending={reverseTransaction.isPending} closeOnSubmit={false} showSubmitSuccessToast submitError={formError} onSubmit={saveReversal} />
      <RuntimeFormModal key={feeTransaction ? `fee-${String(feeTransaction.id)}` : "fee-none"} open={feeTransaction != null} onOpenChange={(open) => !open && setFeeTransaction(null)} staticConfig={paymentFeeForm} moduleId="accounting" organizationId={organizationId} isPending={createFee.isPending} closeOnSubmit={false} showSubmitSuccessToast submitError={formError} onSubmit={saveFee} />
      <MomoDialDialog
        key={momoDialDirection ?? "closed"}
        open={momoDialDirection != null}
        onOpenChange={(open) => !open && setMomoDialDirection(null)}
        companyId={companyNum}
        direction={momoDialDirection ?? "collect"}
        onRecordPayment={activeAccounts.length > 0 ? () => { setFormError(null); setTransactionDialogOpen(true) } : undefined}
      />
      <MomoRequestDialog
        open={momoDialogOpen}
        onOpenChange={setMomoDialogOpen}
        companyId={companyNum}
        partnerOptions={partnerOptions}
        onMaterialized={() => void transactionsRead.refetch()}
      />
      <AlertDialog open={voidingTransaction != null} onOpenChange={(open) => !open && setVoidingTransaction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Void draft payment?</AlertDialogTitle><AlertDialogDescription>This removes the draft from the posting flow. Posted payments must be reversed instead.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel disabled={voidTransaction.isPending}>Keep draft</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={voidTransaction.isPending} onClick={() => void voidDraft()}>Void payment</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
