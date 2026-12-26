import { record } from "./harness-values"
import { WITHHOLD_REASONS, type WithholdReasonKey } from "./rag-outcomes"

export interface RunObservationView {
  runId: number
  status: string
  stepCount: number
  tokensUsed: number | null
  answerOutcome: {
    released: boolean
    withholdReason: WithholdReasonKey | null
    repairAttempts: number | null
  } | null
  contributionIds: number[]
  claimIds: number[]
  transcript: Array<{
    id: number
    stepNo: number
    toolName: string
    inputHash: string | null
    resultSummary: string
    outputRowCount: number | null
    durationMs: number
    error: boolean
  }>
  economics: RunEconomicsView | null
}

export interface RunEconomicsView {
  providerModels: Array<{ provider: string; model: string }>
  providerModelsTruncated: boolean
  attemptCount: number | null
  attemptStatuses: string[]
  reservationStatuses: string[]
  outcomeUnknown: boolean
  inputTokens: number | null
  outputTokens: number | null
  currency: string | null
  reservedUnits: number | null
  settledUnits: number | null
  truncated: boolean
  meteredUsage: MeteredUsageView | null
}

export interface MeteredUsageView {
  totals: Array<{ unit: 'tokens' | 'pages'; allowance: number | null; actualUnits: number | null }>
  complete: boolean
  truncated: boolean
}

const MAX_STEPS = 200

function visibleIds(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.slice(0, MAX_STEPS).filter((id): id is number => positiveInteger(id) !== null))]
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function nonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function boundedText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

const ATTEMPT_STATUSES = new Set(['accepted', 'dispatched', 'succeeded', 'failed', 'outcome_unknown', 'abandoned'])
const RESERVATION_STATUSES = new Set(['reserved', 'settled', 'released'])

function mapMeteredUsage(value: unknown): MeteredUsageView | null {
  const item = record(value)
  if (!item || !Array.isArray(item.totals) || item.totals.length > 2 ||
      typeof item.complete !== 'boolean' || typeof item.truncated !== 'boolean') return null
  const totals: MeteredUsageView['totals'] = []
  const seen = new Set<string>()
  for (const value of item.totals) {
    const total = record(value)
    if (!total || (total.unit !== 'pages' && total.unit !== 'tokens') || seen.has(total.unit)) return null
    seen.add(total.unit)
    const allowance = total.allowance == null ? null : positiveInteger(total.allowance)
    const actualUnits = total.actualUnits == null ? null : nonnegativeInteger(total.actualUnits)
    if ((total.allowance != null && allowance === null) || (total.actualUnits != null && actualUnits === null) ||
        (actualUnits !== null && (allowance === null || actualUnits > allowance)) ||
        (item.truncated && (allowance !== null || actualUnits !== null)) ||
        (!item.complete && actualUnits !== null)) return null
    totals.push({ unit: total.unit, allowance, actualUnits })
  }
  if (item.complete && (item.truncated || totals.length === 0 || totals.some((total) => total.actualUnits === null))) return null
  return { totals, complete: item.complete, truncated: item.truncated }
}

export function mapRunEconomics(value: unknown): RunEconomicsView | null {
  const item = record(value)
  if (!item) return null
  const truncated = item.truncated === true
  const optionalCount = (field: unknown) => field == null ? null : nonnegativeInteger(field)
  const attemptCount = optionalCount(item.attemptCount)
  const inputTokens = optionalCount(item.inputTokens)
  const outputTokens = optionalCount(item.outputTokens)
  const reservedUnits = optionalCount(item.reservedUnits)
  const settledUnits = optionalCount(item.settledUnits)
  if ([attemptCount, inputTokens, outputTokens, reservedUnits, settledUnits].some((count, index) => {
    const raw = [item.attemptCount, item.inputTokens, item.outputTokens, item.reservedUnits, item.settledUnits][index]
    return raw != null && count === null
  })) return null
  // A truncated response must not present partial aggregates as complete totals.
  if (truncated && [attemptCount, inputTokens, outputTokens, reservedUnits, settledUnits].some((value) => value !== null)) return null

  const providerModels = (Array.isArray(item.providerModels) ? item.providerModels : [])
    .slice(0, 8)
    .flatMap((value) => {
      const providerModel = record(value)
      const provider = providerModel ? boundedText(providerModel.provider, 128) : ''
      const model = providerModel ? boundedText(providerModel.model, 128) : ''
      return provider && model ? [{ provider, model }] : []
    })
  const statuses = (value: unknown, allowed: Set<string>) => (Array.isArray(value) ? value : [])
    .slice(0, 8)
    .flatMap((status) => typeof status === 'string' && allowed.has(status) ? [status] : [])
  const currency = item.currency == null ? null : boundedText(item.currency, 16) || null
  // A native meter is separate from generation token counters, including when
  // an older gateway or a missing read view supplies no native usage metadata.
  const metered = item.meteredUsage != null || providerModels.some(({ model }) =>
    model === 'mistral-embed' || model.startsWith('mistral-ocr-'))
  const meteredUsage = metered
    ? mapMeteredUsage(item.meteredUsage) ?? { totals: [], complete: false, truncated: false }
    : null
  return {
    providerModels,
    providerModelsTruncated: item.providerModelsTruncated === true,
    attemptCount,
    attemptStatuses: statuses(item.attemptStatuses, ATTEMPT_STATUSES),
    reservationStatuses: statuses(item.reservationStatuses, RESERVATION_STATUSES),
    outcomeUnknown: item.outcomeUnknown === true,
    inputTokens: metered ? null : inputTokens,
    outputTokens: metered ? null : outputTokens,
    currency,
    reservedUnits,
    settledUnits,
    truncated,
    meteredUsage,
  }
}

/** Prefer complete, settled provider usage for a waiting run. A run-row
 * counter is only final on a terminal run; zero on a wait state is not evidence
 * that the provider consumed no tokens. Unknown/partial usage stays unknown. */
function observedTokens(status: string, recorded: number | null, economics: RunEconomicsView | null): number | null {
  if (economics) {
    if (economics.meteredUsage || economics.truncated || economics.outcomeUnknown || economics.attemptCount === null ||
        economics.attemptStatuses.length === 0 ||
        economics.attemptStatuses.some((value) => value !== 'succeeded' && value !== 'failed') ||
        economics.reservationStatuses.length === 0 ||
        economics.reservationStatuses.some((value) => value !== 'settled' && value !== 'released') ||
        economics.inputTokens === null || economics.outputTokens === null) return null
    const total = economics.inputTokens + economics.outputTokens
    return Number.isSafeInteger(total) ? total : null
  }
  return status === 'completed' || status === 'failed' ? recorded : null
}

function mapAnswerOutcome(value: unknown): RunObservationView['answerOutcome'] {
  const item = record(value)
  if (!item || typeof item.released !== 'boolean') return null
  return {
    released: item.released,
    withholdReason: item.released ? null : WITHHOLD_REASONS.find((reason) => reason === item.withholdReason) ?? null,
    repairAttempts: nonnegativeInteger(item.repairAttempts),
  }
}

/**
 * Maps the exact-run evidence response into a deliberately narrow operator view.
 * Answer text, error messages, claim statements, raw arguments, and raw results are never
 * retained by this browser model.
 */
export function mapRunObservation(payload: unknown): RunObservationView | null {
  const root = record(payload)
  if (!root) return null
  const runId = positiveInteger(root.runId)
  const stepCount = nonnegativeInteger(root.stepCount)
  const tokensUsed = root.tokensUsed === null ? null : nonnegativeInteger(root.tokensUsed)
  if (!runId || stepCount === null || (root.tokensUsed !== null && tokensUsed === null)) return null

  const seen = new Set<number>()
  const transcript = (Array.isArray(root.transcript) ? root.transcript : [])
    .slice(0, MAX_STEPS)
    .flatMap((value) => {
      const item = record(value)
      const id = item && positiveInteger(item.id)
      const stepNo = item && nonnegativeInteger(item.stepNo)
      const durationMs = item && nonnegativeInteger(item.durationMs)
      const toolName = item ? boundedText(item.toolName, 128) : ''
      if (!item || !id || stepNo === null || durationMs === null || !toolName || seen.has(id)) return []
      seen.add(id)
      const outputRowCount = nonnegativeInteger(item.outputRowCount)
      const error = item.error === true
      const hash = item.inputHash
      return [{
        id,
        stepNo,
        toolName,
        inputHash: typeof hash === 'string' && hash.length === 64 && /^[a-fA-F0-9]{64}$/.test(hash) ? hash.toLowerCase() : null,
        // Reconstruct the only permitted summaries instead of trusting prose.
        resultSummary: error
          ? 'tool failed'
          : outputRowCount === null
            ? 'completed'
            : `${outputRowCount} row(s)`,
        outputRowCount,
        durationMs,
        error,
      }]
    })
    .sort((left, right) => left.stepNo - right.stepNo || left.id - right.id)

  const status = boundedText(root.status, 64) || 'unknown'
  const economics = root.economics == null ? null : mapRunEconomics(root.economics)
  return {
    runId,
    status,
    stepCount,
    contributionIds: visibleIds(root.contributionIds),
    claimIds: visibleIds(root.claimIds),
    tokensUsed: root.economics != null && !economics ? null : observedTokens(status, tokensUsed, economics),
    answerOutcome: mapAnswerOutcome(root.answerOutcome),
    transcript,
    economics,
  }
}

/** Repeated step numbers and withheld fingerprints cannot establish whether inputs matched. */
export function compareObservedSteps(left: RunObservationView, right: RunObservationView) {
  type Step = RunObservationView['transcript'][number]
  const rows = new Map<number, { stepNo: number; left: Step[]; right: Step[] }>()
  for (const [side, run] of [['left', left], ['right', right]] as const) {
    for (const step of run.transcript) {
      const row = rows.get(step.stepNo) ?? { stepNo: step.stepNo, left: [], right: [] }
      row[side].push(step)
      rows.set(step.stepNo, row)
    }
  }
  return [...rows.values()].sort((a, b) => a.stepNo - b.stepNo).map((row) => {
    const [a] = row.left
    const [b] = row.right
    const comparable = row.left.length === 1 && row.right.length === 1 &&
      a.toolName === b.toolName && a.inputHash !== null && b.inputHash !== null
    return { ...row, inputMatch: comparable ? a.inputHash === b.inputHash : null }
  })
}
