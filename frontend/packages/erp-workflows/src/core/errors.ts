export type WorkflowErrorKind =
  | "validation"
  | "permission_denied"
  | "approval_required"
  | "stale_revision"
  | "conflict"
  | "already_applied"
  | "retryable_transport"
  | "outcome_unknown"
  | "not_found"
  | "server_failure"

export class WorkflowError extends Error {
  readonly kind: WorkflowErrorKind
  readonly status?: number

  constructor(kind: WorkflowErrorKind, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = "WorkflowError"
    this.kind = kind
    this.status = options?.status
  }

  /** Safe to re-issue without risking a duplicate write. */
  get retryable(): boolean {
    return this.kind === "retryable_transport"
  }

  /** The command may have committed: converge on canonical state before offering a retry. */
  get needsReadback(): boolean {
    return this.kind === "outcome_unknown" || this.kind === "already_applied"
  }

  /**
   * The command did not commit, but what the user was looking at is out of date (someone else
   * changed the record, or it is gone). Refresh so they see the current state before deciding.
   */
  get viewIsStale(): boolean {
    return this.kind === "stale_revision" || this.kind === "conflict" || this.kind === "not_found"
  }

  /**
   * Legacy state guards and input errors share a 422. Refresh server rejections in case
   * the record changed since it was loaded. A client check never reached the server.
   */
  get rejectedByServer(): boolean {
    return this.kind === "validation" && this.status !== undefined
  }

  /** Every failure after which the affected lists must be refetched. */
  get needsRefresh(): boolean {
    return this.needsReadback || this.viewIsStale || this.rejectedByServer
  }
}

const LEGACY_ALREADY_APPLIED = /\balready\b.*\b(confirmed|applied|processed|posted|done|validated|cancell?ed)\b/i

/**
 * A code may refine a command rejection. It cannot change an authorization failure, resolve
 * an uncertain dispatch, or make a write retryable. Replay always requires canonical readback.
 */
export function classifyHttpFailure(status: number, message: string, code?: unknown): WorkflowErrorKind {
  if (status === 401 || status === 403) return "permission_denied"
  if (status === 404 || status === 410) return "not_found"
  if (status === 412) return "stale_revision"
  if (status === 400 || status === 409 || status === 422) {
    switch (code) {
      case "validation":
      case "permission_denied":
      case "not_found":
      case "conflict":
      case "stale_revision":
      case "approval_required":
      case "already_applied":
        return code
      case undefined:
        // Only legacy, uncoded reducer replies can use this migration fallback.
        if (LEGACY_ALREADY_APPLIED.test(message)) return "already_applied"
    }
    return status === 409 ? "conflict" : "validation"
  }
  // A server failure is not proof that the upstream write was never attempted.
  if (status >= 500 && status <= 599) return "outcome_unknown"
  return "server_failure"
}

function errorFromBody(body: string, fallback: string): { message: string; code?: unknown } {
  const trimmed = body.trim()
  if (!trimmed) return { message: fallback, code: null }
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown; code?: unknown } | null
    if (typeof parsed?.error === "string" && parsed.error) {
      return { message: parsed.error, code: parsed.code }
    }
    // Neither arbitrary JSON nor a caller's fallback is legacy reducer wording.
    return { message: fallback, code: parsed?.code ?? null }
  } catch {
    // A truncated JSON envelope can contain a partial code and misleading display text.
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return { message: fallback, code: null }
    return { message: trimmed }
  }
}

export function workflowErrorFromResponse(status: number, body: string, fallback: string): WorkflowError {
  const { message, code } = errorFromBody(body, fallback)
  return new WorkflowError(classifyHttpFailure(status, message, code), message, { status })
}

/**
 * Normalize anything thrown while executing a command. A rejected fetch gives no response, so a
 * non-idempotent write's outcome is unknown; an idempotent one can simply be retried.
 */
export function toWorkflowError(error: unknown, options?: { idempotent?: boolean }): WorkflowError {
  if (error instanceof WorkflowError) {
    if (error.kind === "outcome_unknown" && options?.idempotent
      && error.status !== undefined && error.status >= 500 && error.status <= 599) {
      return new WorkflowError("retryable_transport", error.message, { status: error.status, cause: error })
    }
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof TypeError || (error instanceof Error && error.name === "AbortError")) {
    return new WorkflowError(options?.idempotent ? "retryable_transport" : "outcome_unknown", message, {
      cause: error,
    })
  }
  return new WorkflowError("server_failure", message, { cause: error })
}
