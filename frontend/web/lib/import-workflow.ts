import {
  IMPORT_EXECUTION_PHASES,
  IMPORT_JOB_STATUSES,
  IMPORT_PROPOSAL_STATUSES,
  IMPORT_RECEIPT_STATES,
  IMPORT_RUN_STATUSES,
  isImportPhaseConsistent,
  isImportReceiptConsistent,
} from "@lumiere/erp-shared/import-workflow-states"
import { SAVED_NATIVE_ENTITIES } from "@lumiere/query-hooks/hooks/csv-import-request"
import { z } from "zod"
import type { ChatImportReviewedRecords } from "@lumiere/ui/lib/import-task-status"

const positiveId = z.string().regex(/^[1-9]\d*$/)
const requestId = z.string().regex(/^[0-9a-f]{32}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const decimal = z.string().regex(/^-?\d{1,20}(?:\.\d{1,6})?$/)
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(value + "T00:00:00Z")
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    )
  }, "Use a valid calendar date.")
const count = z.number().int().nonnegative()
const recordModule = z.enum(["sales", "shop_sales", "warehouse"])
export const reviewedRecordsSchema = z
  .object({
    counts: z.object({ verified: count.max(1_000_000_000), alreadyPresent: count.max(1_000_000_000) }),
    records: z.array(z.object({
      id: positiveId.max(20),
      module: recordModule,
      periodStart: day,
      displayLabel: z.string().min(1).max(240).optional(),
    })).max(20),
    more: z.boolean(),
    salesTotals: z.array(z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      amount: z.string().regex(/^\d{1,30}(?:\.\d{1,6})?$/),
      count: count.min(1).max(1_000_000_000),
    })).max(20).optional(),
  })
  .refine(({ counts, records, more, salesTotals }) =>
    counts.alreadyPresent <= counts.verified &&
    records.length === Math.min(counts.verified, 20) &&
    more === (counts.verified > records.length) &&
    new Set(records.map((record) => record.id)).size === records.length &&
    (!salesTotals || (
      new Set(salesTotals.map((total) => total.currency)).size === salesTotals.length &&
      salesTotals.reduce((sum, total) => sum + total.count, 0) <= counts.verified
    )),
    "The reviewed import record summary is inconsistent.",
  )
const sourceRevision = z.object({
  itemId: positiveId,
  batchId: positiveId,
  revision: z.number().int().positive(),
})
const distinctExpenseSchema = z
  .object({
    itemId: positiveId,
    sourceRevision: z.number().int().positive(),
    candidateDigest: digest,
    reason: z.string().trim().min(3).max(2000),
  })
  .strict()
export type DistinctExpenseDecision = z.infer<typeof distinctExpenseSchema>

const overlapCandidateSchema = z
  .object({
    origin: z.enum(["selected_rows", "saved_proposal"]),
    proposalId: positiveId.nullable(),
    proposalDigest: digest.nullable(),
    itemId: positiveId,
    sourceRevision: z.number().int().positive(),
    reason: z.enum([
      "same_source",
      "same_reference",
      "overlapping_period_amount",
    ]),
    dateFrom: day,
    dateToExclusive: day,
    postingDate: day,
    amount: decimal,
    currencyId: positiveId,
    externalReference: z.string().nullable(),
    category: z.string().nullable(),
  })
  .refine(
    (candidate) =>
      candidate.origin === "saved_proposal"
        ? candidate.proposalId !== null && candidate.proposalDigest !== null
        : candidate.proposalId === null && candidate.proposalDigest === null,
    "The overlap evidence is missing its saved proposal identity.",
  )

export const importCapabilitySchema = z.object({
  key: z.string().min(1),
  module: z.string().min(1),
  label: z.string().min(1),
  targetEntities: z.array(z.string()),
  requiredFacts: z.array(z.string()),
  readiness: z.enum(["task_execution", "native_preview", "reviewed_records", "evidence_only"]),
  blockingReason: z.string().nullable(),
  destination: z.string().regex(/^\/(?!\/)[^\\\s]*$/),
})

const proposalSchema = z.object({
  id: positiveId,
  requestKey: requestId,
  revision: z.number().int().positive(),
  digest,
  kind: z.literal("historical_expense_journals"),
  status: z.enum(IMPORT_PROPOSAL_STATUSES),
  createdAt: z.string(),
  approvedAt: z.string().trim().min(1).nullable(),
  summary: z.object({
    recordCount: count,
    lineCount: count,
    blockedCount: count,
    totalDebit: decimal,
    totalCredit: decimal,
    currencyId: positiveId,
    dateFrom: day.nullable(),
    dateTo: day.nullable(),
  }),
  sources: z.array(sourceRevision),
  entries: z
    .array(
      z.object({
        itemId: positiveId,
        batchId: positiveId,
        sourceRevision: z.number().int().positive(),
        sourceFile: z.string(),
        sourceRow: z.number().int().positive(),
        sourceSheet: z.string().min(1).max(255).nullish(),
        sourceSha256: digest,
        reference: z.string(),
        date: day,
        description: z.string(),
        amount: decimal,
      }),
    )
    .max(200),
  issues: z.array(
    z.object({
      itemId: positiveId.nullable(),
      code: z.string(),
      message: z.string(),
      candidates: z.array(overlapCandidateSchema).optional(),
      resolution: z
        .object({
          kind: z.literal("distinct_expenses"),
          candidateDigest: digest,
        })
        .nullish(),
    }),
  ),
  configuration: z.object({
    journalId: positiveId,
    debitAccountId: positiveId,
    creditAccountId: positiveId,
    currencyId: positiveId,
    dateField: z.string(),
    amountField: z.string(),
    descriptionField: z.string().nullable(),
    postingDate: day.nullable(),
    reason: z.string(),
    distinctExpenses: z.array(distinctExpenseSchema).max(200).optional(),
  }),
  execution: z.object({
    phase: z.enum(IMPORT_EXECUTION_PHASES),
    parentRequestId: requestId.nullable(),
    lineRequestId: requestId.nullable(),
    parentJobId: positiveId.nullable(),
    lineJobId: positiveId.nullable(),
  }),
  result: z
    .object({
      verifiedAt: z.string(),
      recordCount: count,
      lineCount: count,
      totalDebit: decimal,
      totalCredit: decimal,
      currencyId: positiveId,
      companyId: positiveId,
      recordIds: z.array(positiveId),
      lineIds: z.array(positiveId),
      postedCount: z.literal(0),
    })
    .nullable(),
  lastError: z.string().nullable(),
})

export type ImportCapability = z.infer<typeof importCapabilitySchema>
export type ImportProposal = z.infer<typeof proposalSchema>
const nativeResultSchema = z
  .object({
    requestId,
    entity: z.enum(SAVED_NATIVE_ENTITIES),
    fileName: z.string().nullable(),
    contentSha256: digest,
    reviewItemCount: count,
    reviewIds: z.array(positiveId),
    submittedAt: z.string(),
    state: z.enum(IMPORT_RECEIPT_STATES),
    verification: z.literal("native_receipt_only"),
    receipt: z
      .object({
        jobId: positiveId,
        status: z.enum(IMPORT_JOB_STATUSES),
        totalRows: count,
        rowsImported: count,
        errorRows: count,
      })
      .nullable(),
  })
  .superRefine((result, context) => {
    if (!isImportReceiptConsistent(result)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "The saved native receipt has inconsistent status or counts.",
      })
    }
  })
export type ImportNativeResult = z.infer<typeof nativeResultSchema>
export interface ImportWorkflow {
  version: 1
  requestId: string
  organizationId: string
  companyId: string
  capabilities: ImportCapability[]
  proposals: ImportProposal[]
  nativeResults: ImportNativeResult[]
  nativeResultsMore: boolean
  nativeResultsNext?: string | null
  reviewedRecords?: ChatImportReviewedRecords
  backfilledRecords?: Array<{ module: "sales" | "shop_sales" | "warehouse"; count: number }>
  farmResults?: Array<{ batchId: string; count: number }>
  farmResultsMore?: boolean
}
export type WorkflowFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>
export interface WorkflowScope {
  organizationId: number
  companyId: number
  taskId: string
}
export interface PrepareImportProposal {
  previousProposalId?: string
  rows: { itemId: string; expectedRevision: number }[]
  journalId: string
  debitAccountId: string
  creditAccountId: string
  currencyId: string
  dateField: string
  amountField: string
  descriptionField?: string
  postingDate?: string
  reason: string
  distinctExpenses?: DistinctExpenseDecision[]
}

const prepareInputSchema = z
  .object({
    previousProposalId: positiveId.optional(),
    rows: z
      .array(
        z
          .object({
            itemId: positiveId,
            expectedRevision: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1, "Choose 1 to 200 different source rows for this preview.")
      .max(200, "Choose 1 to 200 different source rows for this preview."),
    journalId: positiveId,
    debitAccountId: positiveId,
    creditAccountId: positiveId,
    currencyId: positiveId,
    dateField: z.string().regex(/^[A-Za-z0-9_]{1,100}$/),
    amountField: z.string().regex(/^[A-Za-z0-9_]{1,100}$/),
    descriptionField: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,100}$/)
      .optional(),
    postingDate: day.optional(),
    reason: z.string().trim().min(3).max(2000),
    distinctExpenses: z.array(distinctExpenseSchema).max(200).optional(),
  })
  .strict()
  .refine(
    (input) =>
      new Set(input.rows.map((row) => row.itemId)).size === input.rows.length,
    "Choose 1 to 200 different source rows for this preview.",
  )

const attemptSchema = z
  .object({ requestKey: requestId, input: prepareInputSchema })
  .strict()
export type ImportProposalAttempt = z.infer<typeof attemptSchema>
export class ImportWorkflowRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = "ImportWorkflowRequestError"
  }
}

/** Scale a validated decimal with up to six fractional places. */
export function importAmountUnits(value: string): bigint {
  const negative = value.startsWith("-")
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".")
  const scaled = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
  return negative ? -scaled : scaled
}

export type ImportProposalAction = "approve" | "execute" | "verify"

function isConsistentProposal(proposal: ImportProposal): boolean {
  const { status, execution, approvedAt, result } = proposal
  if (!isImportPhaseConsistent(status, execution.phase, result !== null)) return false
  if (status === "prepared") return approvedAt === null
  // Empty previews can be blocked before approval. Later failures keep the approval.
  if (status === "blocked" && approvedAt === null) return execution.phase === "not_started"
  return !!approvedAt?.trim()
}

/** Review controls and dispatch share the same gate. The server still checks the exact revision. */
export function importProposalStep(proposal: ImportProposal): "approve" | "execute" | "resume" | null {
  if (!isConsistentProposal(proposal) || proposal.entries.length === 0) return null
  switch (proposal.status) {
    case "prepared":
      return "approve"
    case "approved":
      return "execute"
    case "executing":
    case "blocked":
      return proposal.approvedAt ? "resume" : null
    default:
      return null
  }
}

function requireProposalAction(proposal: ImportProposal, action: ImportProposalAction) {
  const step = importProposalStep(proposal)
  const permitted = step === "resume"
    ? action === "verify" || action === "execute"
    : step !== null && step === action
  if (!permitted) {
    throw new Error("This action is unavailable for the current import step. Reload the preview.")
  }
}

/** Reject mismatched or incomplete receipts before any client reports completion. */
export function parseImportProposal(
  value: unknown,
  companyId: number,
): ImportProposal {
  const proposal = proposalSchema.parse(value)
  const { summary, entries, result } = proposal
  if (
    summary.recordCount !== entries.length ||
    summary.lineCount !== entries.length * 2 ||
    summary.blockedCount !== proposal.sources.length - entries.length ||
    new Set(proposal.sources.map((source) => source.itemId)).size !==
      proposal.sources.length ||
    new Set(entries.map((entry) => entry.itemId)).size !== entries.length ||
    entries.some(
      (entry) =>
        !proposal.sources.some(
          (source) =>
            source.itemId === entry.itemId &&
            source.batchId === entry.batchId &&
            source.revision === entry.sourceRevision,
        ),
    ) ||
    entries.some((entry) => importAmountUnits(entry.amount) <= 0n) ||
    importAmountUnits(summary.totalDebit) !==
      entries.reduce((total, entry) => total + importAmountUnits(entry.amount), 0n) ||
    importAmountUnits(summary.totalCredit) !== importAmountUnits(summary.totalDebit) ||
    summary.currencyId !== proposal.configuration.currencyId
  ) {
    throw new Error(
      "The preview does not match its source rows. Reload the saved import before continuing.",
    )
  }
  if (!isConsistentProposal(proposal)) {
    throw new Error(
      "The import result is incomplete. Check the saved execution before continuing.",
    )
  }
  if (
    result &&
    (result.companyId !== String(companyId) ||
      result.currencyId !== summary.currencyId ||
      result.recordCount !== summary.recordCount ||
      result.lineCount !== summary.lineCount ||
      result.recordIds.length !== result.recordCount ||
      result.lineIds.length !== result.lineCount ||
      new Set(result.recordIds).size !== result.recordCount ||
      new Set(result.lineIds).size !== result.lineCount ||
      importAmountUnits(result.totalDebit) !== importAmountUnits(summary.totalDebit) ||
      importAmountUnits(result.totalCredit) !== importAmountUnits(summary.totalCredit))
  ) {
    throw new Error(
      "The ERP readback does not match the approved preview and company.",
    )
  }
  return proposal
}

function importTaskPath(scope: WorkflowScope): string {
  requestId.parse(scope.taskId)
  if (
    !Number.isSafeInteger(scope.organizationId) ||
    scope.organizationId < 1 ||
    !Number.isSafeInteger(scope.companyId) ||
    scope.companyId < 1
  )
    throw new Error("Select a company before opening an import.")
  return `/api/import-tasks/${scope.taskId}`
}

function workflowPath(scope: WorkflowScope): string {
  return `${importTaskPath(scope)}/workflow`
}

async function responseBody(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(body)
    throw new ImportWorkflowRequestError(
      error.success
        ? error.data.error
        : "The saved import could not be checked. Reload it before retrying.",
      response.status,
    )
  }
  return body
}

const nativeReceiptScope = z.object({
  organizationId: positiveId,
  companyId: positiveId,
  taskId: requestId,
})

function checkNativeReceiptScope(body: z.infer<typeof nativeReceiptScope>, scope: WorkflowScope) {
  if (body.organizationId !== String(scope.organizationId)
    || body.companyId !== String(scope.companyId) || body.taskId !== scope.taskId) {
    throw new Error("This receipt belongs to another import or company.")
  }
}

export async function readNativeReceiptPage(fetcher: WorkflowFetch, scope: WorkflowScope, before: string) {
  const params = new URLSearchParams({ companyId: String(scope.companyId), before: requestId.parse(before) })
  const page = nativeReceiptScope.extend({
    results: z.array(nativeResultSchema).max(20),
    next: requestId.nullable(),
  }).parse(await responseBody(await fetcher(
    `${workflowPath(scope)}/native-receipts?${params}`, { cache: "no-store" },
  )))
  checkNativeReceiptScope(page, scope)
  const ids = page.results.map(row => row.requestId)
  if (ids.includes(before) || new Set(ids).size !== ids.length || (page.next != null && page.next !== ids.at(-1))) {
    throw new Error("The receipt page has an invalid cursor.")
  }
  return page
}

const nativeRowSchema = z.object({
  importRow: z.number().int().min(2).max(1001),
  sourceFile: z.string().nullable(),
  sourceRow: z.number().int().positive().nullable(),
  batchId: positiveId.nullable(),
  itemId: positiveId.nullable(),
  revision: z.number().int().min(1).max(2_147_483_647).nullable(),
  state: z.enum(["verified", "failed", "rolled_back", "unverified"]),
  recordId: positiveId.nullable(),
})

export async function readNativeReceiptRows(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  result: Pick<ImportNativeResult, "requestId" | "entity">,
  after: number,
) {
  const params = new URLSearchParams({ companyId: String(scope.companyId), after: String(after) })
  const request = requestId.parse(result.requestId)
  const page = nativeReceiptScope.extend({
    requestId,
    entity: z.enum(SAVED_NATIVE_ENTITIES),
    rows: z.array(nativeRowSchema).max(20),
    nextRow: z.number().int().min(2).max(1001).nullable(),
  }).parse(await responseBody(await fetcher(
    `${workflowPath(scope)}/native-receipts/${request}?${params}`, { cache: "no-store" },
  )))
  checkNativeReceiptScope(page, scope)
  if (page.requestId !== request || page.entity !== result.entity || page.rows.some((row, index) =>
    row.importRow <= (page.rows[index - 1]?.importRow ?? after) || (row.recordId != null) !== (row.state === "verified"))
    || (page.nextRow != null && page.nextRow !== page.rows.at(-1)?.importRow)) {
    throw new Error("The receipt row page has invalid evidence.")
  }
  return page
}

export async function readImportWorkflow(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
): Promise<ImportWorkflow> {
  const body = await responseBody(
    await fetcher(workflowPath(scope) + `?companyId=${scope.companyId}`, {
      cache: "no-store",
    }),
  )
  const workflow = z
    .object({
      version: z.literal(1),
      requestId,
      organizationId: positiveId,
      companyId: positiveId,
      capabilities: z.array(importCapabilitySchema),
      proposals: z.array(z.unknown()),
      nativeResults: z.array(nativeResultSchema).max(20).default([]),
      nativeResultsMore: z.boolean().default(false),
      nativeResultsNext: requestId.nullable().optional(),
      reviewedRecords: reviewedRecordsSchema.optional(),
      backfilledRecords: z.array(z.object({ module: recordModule, count })).optional(),
      farmResults: z.array(z.object({ batchId: positiveId, count })).max(20).optional(),
      farmResultsMore: z.boolean().optional(),
    })
    .parse(body)
  if (
    workflow.requestId !== scope.taskId ||
    workflow.companyId !== String(scope.companyId) ||
    workflow.organizationId !== String(scope.organizationId)
  ) {
    throw new Error("This workflow belongs to another import or company.")
  }
  return {
    ...workflow,
    proposals: workflow.proposals.map((value) =>
      parseImportProposal(value, scope.companyId),
    ),
  }
}

/** Freeze intent before dispatch; a later list refresh cannot change its predecessor. */
export async function createImportProposalAttempt(
  scope: WorkflowScope,
  value: PrepareImportProposal,
): Promise<ImportProposalAttempt> {
  workflowPath(scope)
  const input = prepareInputSchema.parse(value)
  input.rows.sort((left, right) =>
    left.itemId.localeCompare(right.itemId, "en", { numeric: true }),
  )
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ version: 1, ...scope, input })),
  )
  return {
    requestKey: Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    )
      .join("")
      .slice(0, 32),
    input,
  }
}

export function parseImportProposalAttempt(
  raw: unknown,
): ImportProposalAttempt {
  return attemptSchema.parse(typeof raw === "string" ? JSON.parse(raw) : raw)
}

export async function dispatchImportProposalAttempt(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  value: ImportProposalAttempt,
): Promise<ImportProposal> {
  const attempt = parseImportProposalAttempt(value)
  const expected = await createImportProposalAttempt(scope, attempt.input)
  if (expected.requestKey !== attempt.requestKey)
    throw new Error(
      "The saved preview request does not match this company, task or source decisions.",
    )
  const { previousProposalId: _previous, ...input } = attempt.input
  const proposal = parseImportProposal(
    await responseBody(
      await fetcher(workflowPath(scope) + "/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: scope.companyId,
          ...input,
          requestKey: attempt.requestKey,
        }),
      }),
    ),
    scope.companyId,
  )
  if (proposal.requestKey !== attempt.requestKey)
    throw new Error(
      "The saved preview receipt belongs to another preparation request.",
    )
  return proposal
}

/** Exact absence is checked independently of the bounded proposal list. */
export async function readImportProposalAttempt(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  key: string,
): Promise<ImportProposal | null> {
  const response = await fetcher(
    workflowPath(scope) +
      `/requests/${requestId.parse(key)}?companyId=${scope.companyId}`,
    { cache: "no-store" },
  )
  if (response.status === 404) return null
  const proposal = parseImportProposal(
    await responseBody(response),
    scope.companyId,
  )
  if (proposal.requestKey !== key)
    throw new Error(
      "The saved preview receipt belongs to another preparation request.",
    )
  return proposal
}

export async function prepareImportProposal(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  input: PrepareImportProposal,
): Promise<ImportProposal> {
  return dispatchImportProposalAttempt(
    fetcher,
    scope,
    await createImportProposalAttempt(scope, input),
  )
}

const journalRunSchema = z.object({
  id: digest,
  taskId: requestId,
  adapter: z.literal("historical_journal"),
  status: z.enum(IMPORT_RUN_STATUSES),
  rowCount: count,
  verifiedRowCount: count,
})

export async function enqueueJournalProposal(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  proposal: ImportProposal,
) {
  requireProposalAction(proposal, "execute")
  const rows = z.array(sourceRevision).min(1).max(200).parse(
    proposal.entries.map(({ batchId, itemId, sourceRevision: revision }) => ({ batchId, itemId, revision })),
  )
  const run = journalRunSchema.parse(await responseBody(await fetcher(`${importTaskPath(scope)}/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyId: scope.companyId,
      requestId: requestId.parse(proposal.requestKey),
      adapter: "historical_journal",
      config: {
        proposalId: positiveId.parse(proposal.id),
        expectedRevision: z.number().int().positive().parse(proposal.revision),
        expectedDigest: digest.parse(proposal.digest),
      },
      rows,
    }),
  })))
  if (run.taskId !== scope.taskId ||
      run.rowCount !== rows.length ||
      run.verifiedRowCount > run.rowCount ||
      (run.status === "verified" && run.verifiedRowCount !== run.rowCount)) {
    throw new Error("The saved run does not match the approved preview.")
  }
  return run
}

export async function transitionImportProposal(
  fetcher: WorkflowFetch,
  scope: WorkflowScope,
  proposal: ImportProposal,
  action: ImportProposalAction,
): Promise<ImportProposal> {
  requireProposalAction(proposal, action)
  const path =
    workflowPath(scope) +
    `/proposals/${positiveId.parse(proposal.id)}/${action}`
  const body = await responseBody(
    await fetcher(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyId: scope.companyId,
        expectedRevision: z.number().int().positive().parse(proposal.revision),
        expectedDigest: digest.parse(proposal.digest),
      }),
    }),
  )
  const result = parseImportProposal(body, scope.companyId)
  if (
    result.id !== proposal.id ||
    result.requestKey !== proposal.requestKey ||
    result.revision !== proposal.revision ||
    result.digest !== proposal.digest ||
    !result.approvedAt ||
    (action !== "approve" && result.status === "approved")
  )
    throw new Error("The response does not match the approved preview.")
  return result
}
