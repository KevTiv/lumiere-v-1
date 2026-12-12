import type { JsonObject } from '@lumiere/api-client/json-object'

export interface ContinuationView {
  runId: number
  checkpointHash: string
  cursor: number
  concurrencyVersion: number
}

export interface RunLifecycleView {
  runId: number
  state: string
  truncated: boolean
  continuation: ContinuationView | null
  questions: Array<{
    id: number
    questionKey: string
    prompt: string
    contentAvailable: boolean
    status: string
    required: boolean
    revision: number
    answered: boolean
  }>
  events: Array<{
    id: number
    eventKind: string
    createdAt: string
    cursor: number | null
    summary: string
  }>
  promotedRunIds: number[]
  comparison: null | {
    leftRunId: number
    rightRunId: number
    leftContinuation: ContinuationView
    rightContinuation: ContinuationView
    details: null | {
      leftStatus: string
      rightStatus: string
      leftStepCount: number
      rightStepCount: number
      leftTokensUsed: number
      rightTokensUsed: number
      toolsOnlyLeft: string[]
      toolsOnlyRight: string[]
      toolDiffTruncated: boolean
    }
  }
}

export type LifecycleIntent =
  | { kind: 'inspect'; runId: number }
  | { kind: 'ask'; continuation: ContinuationView; questionKey: string; prompt: string; responseSchemaJson: JsonObject; required: boolean; idempotencyKey: string }
  | { kind: 'reply'; continuation: ContinuationView; questionId: number; expectedQuestionRevision: number; answer: JsonObject; idempotencyKey: string }
  | { kind: 'steer'; continuation: ContinuationView; instruction: string; idempotencyKey: string }
  | { kind: 'interrupt'; continuation: ContinuationView; reason: string; idempotencyKey: string }
  | { kind: 'resume'; continuation: ContinuationView; idempotencyKey: string }
  | { kind: 'fork'; continuation: ContinuationView; forkKey: string; childRunKey: string; idempotencyKey: string }
  | { kind: 'compare'; continuation: ContinuationView; rightRunId: number; right: ContinuationView; idempotencyKey: string }

export type LifecycleAction = Exclude<LifecycleIntent, { kind: 'compare' }>
  | Omit<Extract<LifecycleIntent, { kind: 'compare' }>, 'right'>

export function savedLifecycleRun(params: Pick<URLSearchParams, "get">) {
  const companyId = Number(params.get("companyId"))
  const runId = Number(params.get("runId"))
  return positiveInteger(companyId) && positiveInteger(runId) ? { companyId, runId } : undefined
}

export function lifecycleRunHref(companyId: number, runId: number) {
  const params = new URLSearchParams({ tab: "run-lifecycle", companyId: String(companyId), runId: String(runId) })
  return `/ai-harness?${params}`
}

const MAX_TEXT = 2_000
const MAX_ITEMS = 100

function record(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function nonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export function mapContinuation(value: unknown): ContinuationView | null {
  const item = record(value)
  if (!item) return null
  const runId = positiveInteger(item.runId)
  const cursor = nonnegativeInteger(item.cursor)
  const concurrencyVersion = positiveInteger(item.concurrencyVersion)
  const checkpointHash = item.checkpointHash
  if (!runId || cursor === null || !concurrencyVersion || typeof checkpointHash !== 'string' ||
      checkpointHash.length !== 64 || !/^[a-fA-F0-9]{64}$/.test(checkpointHash)) return null
  return { runId, checkpointHash: checkpointHash.toLowerCase(), cursor, concurrencyVersion }
}

export function mapRunLifecycle(payload: unknown): RunLifecycleView | null {
  const root = record(payload)
  if (!root) return null
  const runId = positiveInteger(root.runId)
  if (!runId) return null
  const continuation = root.continuation == null ? null : mapContinuation(root.continuation)
  if (root.continuation != null && continuation?.runId !== runId) return null

  const questions = Array.isArray(root.questions) ? root.questions.slice(0, MAX_ITEMS).flatMap((value) => {
    const item = record(value)
    const id = item && positiveInteger(item.id)
    const revision = item && nonnegativeInteger(item.revision)
    if (!item || !id || revision === null) return []
    return [{
      id,
      questionKey: text(item.key, 128),
      prompt: text(item.prompt),
      contentAvailable: typeof item.prompt === 'string' && item.prompt.trim().length > 0,
      status: text(item.status, 64),
      required: item.required === true,
      revision,
      // The answer body may contain sensitive user input and is never rendered.
      answered: item.answered === true || (item.answer !== undefined && item.answer !== null),
    }]
  }) : []

  const events = Array.isArray(root.events) ? root.events.slice(0, MAX_ITEMS).flatMap((value) => {
    const item = record(value)
    const id = item && positiveInteger(item.id)
    if (!item || !id) return []
    return [{
      id,
      eventKind: text(item.kind, 128),
      createdAt: text(item.createdAt, 128),
      cursor: nonnegativeInteger(item.cursor),
      summary: [
        nonnegativeInteger(item.fromVersion),
        nonnegativeInteger(item.toVersion),
      ].every((version) => version !== null)
        ? `Version ${item.fromVersion} → ${item.toVersion}; cursor ${nonnegativeInteger(item.cursor) ?? 0}`
        : `Cursor ${nonnegativeInteger(item.cursor) ?? 0}`,
    }]
  }) : []

  const promotedRunIds = Array.isArray(root.queuedInputs)
    ? [...new Set(root.queuedInputs.slice(0, MAX_ITEMS).flatMap((value) => {
        const item = record(value)
        const childId = item?.status === 'promoted' ? positiveInteger(item.promotedRunId) : null
        return childId && childId !== runId ? [childId] : []
      }))]
    : []

  const comparisonRoot = record(root.comparison)
  const leftRunId = comparisonRoot && positiveInteger(comparisonRoot.leftRunId)
  const rightRunId = comparisonRoot && positiveInteger(comparisonRoot.rightRunId)
  const leftContinuation = comparisonRoot && mapContinuation(comparisonRoot.leftContinuation)
  const rightContinuation = comparisonRoot && mapContinuation(comparisonRoot.rightContinuation)
  const detailsRoot = comparisonRoot && record(comparisonRoot.details)
  const leftStepCount = detailsRoot && nonnegativeInteger(detailsRoot.leftStepCount)
  const rightStepCount = detailsRoot && nonnegativeInteger(detailsRoot.rightStepCount)
  const leftTokensUsed = detailsRoot && nonnegativeInteger(detailsRoot.leftTokensUsed)
  const rightTokensUsed = detailsRoot && nonnegativeInteger(detailsRoot.rightTokensUsed)
  const boundedStrings = (value: unknown) => Array.isArray(value)
    ? value.slice(0, 20).flatMap((item) => typeof item === 'string' && item.length <= 128 ? [item] : [])
    : []
  const details = detailsRoot && leftStepCount !== null && rightStepCount !== null && leftTokensUsed !== null && rightTokensUsed !== null
    ? {
        leftStatus: text(detailsRoot.leftStatus, 64),
        rightStatus: text(detailsRoot.rightStatus, 64),
        leftStepCount,
        rightStepCount,
        leftTokensUsed,
        rightTokensUsed,
        toolsOnlyLeft: boundedStrings(detailsRoot.toolsOnlyLeft),
        toolsOnlyRight: boundedStrings(detailsRoot.toolsOnlyRight),
        toolDiffTruncated: detailsRoot.toolDiffTruncated === true,
      }
    : null
  const comparison = leftRunId && rightRunId && leftContinuation && rightContinuation
    ? { leftRunId, rightRunId, leftContinuation, rightContinuation, details }
    : null
  if (root.comparison != null && (!comparison || comparison.leftRunId !== runId ||
      comparison.leftContinuation.runId !== runId || comparison.rightContinuation.runId !== comparison.rightRunId)) return null

  return {
    runId,
    state: text(root.state, 64) || 'unknown',
    truncated: root.truncated === true || [root.questions, root.events, root.queuedInputs]
      .some((items) => Array.isArray(items) && items.length > MAX_ITEMS),
    continuation,
    questions,
    events,
    promotedRunIds,
    comparison,
  }
}

export function lifecycleRequest(companyId: number, intent: LifecycleIntent) {
  return { companyId, intent }
}

function sameContinuation(left: ContinuationView, right: ContinuationView): boolean {
  return left.runId === right.runId && left.checkpointHash === right.checkpointHash &&
    left.cursor === right.cursor && left.concurrencyVersion === right.concurrencyVersion
}

type LifecycleReadback =
  | { ok: true; data: RunLifecycleView }
  | { ok: false; error: 'runDenied' | 'runNotFound' | 'operationFailed' | 'responseIncomplete' | 'checkpointChanged' }

/** The scoped view supplies the second checkpoint. Only the checked compare can accept the pair. */
export async function executeLifecycleAction(
  companyId: number, action: LifecycleAction, signal: AbortSignal, send = fetch,
): Promise<LifecycleReadback> {
  async function request(intent: LifecycleIntent): Promise<LifecycleReadback> {
    signal.throwIfAborted()
    const response = await send('/api/ai/runs/lifecycle', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lifecycleRequest(companyId, intent)), signal,
    })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) return { ok: false, error: 'runDenied' }
      if (response.status === 404) return { ok: false, error: 'runNotFound' }
      if (response.status === 409) return { ok: false, error: 'checkpointChanged' }
      return { ok: false, error: 'operationFailed' }
    }
    const data = mapRunLifecycle(await response.json().catch(() => null))
    const expectedId = intent.kind === 'inspect' ? intent.runId : intent.continuation.runId
    if (!data || data.runId !== expectedId) return { ok: false, error: 'responseIncomplete' }
    if (intent.kind === 'compare') {
      if (!data.comparison || !sameContinuation(data.comparison.leftContinuation, intent.continuation) ||
          !sameContinuation(data.comparison.rightContinuation, intent.right)) return { ok: false, error: 'responseIncomplete' }
    } else if (data.comparison) return { ok: false, error: 'responseIncomplete' }
    return { ok: true, data }
  }
  if (action.kind !== 'compare') return request(action)
  if (!positiveInteger(action.rightRunId) || action.rightRunId === action.continuation.runId) {
    return { ok: false, error: 'operationFailed' }
  }
  const other = await request({ kind: 'inspect', runId: action.rightRunId })
  if (!other.ok) return other
  if (!other.data.continuation) return { ok: false, error: 'responseIncomplete' }
  return request({ ...action, right: other.data.continuation })
}
