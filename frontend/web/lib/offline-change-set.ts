/** A single durable proposal. Payload and metadata are the exact bytes used for replay. */
export interface ChangeSet<Operation extends string = string> {
  readonly organizationId: string
  readonly companyId: string
  readonly actorIdentity: string
  readonly deviceId: string
  readonly idempotencyKey: string
  readonly createdAt: string
  readonly opType: Operation
  readonly targetId: string
  readonly payload: string
  readonly metadata?: string
  readonly baseRevision?: string
  readonly requestReview: boolean
}

export interface OfflineOperationPolicy {
  readonly conflict: "append" | "compare_revision"
  readonly managerReview: boolean
}

/** Recheck on replay. Existing journal rows can predate today's capture policy. */
export function acceptsChangeSet<Op extends string>(
  change: ChangeSet<Op>,
  policies: Readonly<Record<Op, OfflineOperationPolicy>>,
) {
  const policy = policies[change.opType]
  return (
    Object.hasOwn(policies, change.opType) &&
    (policy.conflict === "append" || (policy.conflict === "compare_revision" && !!change.baseRevision)) &&
    (!change.requestReview || policy.managerReview)
  )
}

type SavedChange = Omit<ChangeSet, "createdAt" | "baseRevision" | "requestReview"> & {
  id: string
  status: "pending" | "awaiting_approval" | "approved" | "applied" | "failed"
  lastError?: string | null
}

export type ExecutionReceipt =
  | { syncState: "pending" | "awaiting_approval" | "synced"; intentId: string }
  | { syncState: "failed" | "conflict" | "unknown"; intentId?: string; lastError: string }

interface ChangeSetTransport {
  isCurrent(): boolean
  lookup(key: string): Promise<unknown[]>
  decode(row: unknown): SavedChange | undefined
  create(): Promise<void>
  /** Persist the observed ID before applying, including across a crash or a lost response. */
  checkpoint(id: string): Promise<void>
  apply(id: string): Promise<void>
}

export function matchesChangeSet(change: ChangeSet, row: SavedChange, intentId?: string) {
  return (
    (!intentId || row.id === intentId) &&
    row.actorIdentity === change.actorIdentity &&
    row.organizationId === change.organizationId &&
    row.companyId === change.companyId &&
    row.deviceId === change.deviceId &&
    row.targetId === change.targetId &&
    row.idempotencyKey === change.idempotencyKey &&
    row.opType === change.opType &&
    row.payload === change.payload &&
    row.metadata === change.metadata
  )
}

/** Only explicit operator actions call this. Acknowledgments never establish an effect. */
export async function executeChangeSet<Op extends string>(
  change: ChangeSet<Op>,
  policies: Readonly<Record<Op, OfflineOperationPolicy>>,
  transport: ChangeSetTransport,
  intentId?: string,
): Promise<ExecutionReceipt> {
  const unavailable = (): ExecutionReceipt => ({
    syncState: "unknown",
    intentId,
    lastError: "Receipt unavailable. Check status before retrying.",
  })
  const conflict = (lastError: string): ExecutionReceipt => ({ syncState: "conflict", intentId, lastError })
  const lookup = async () => {
    if (!transport.isCurrent()) throw new Error("ChangeSet scope changed")
    const rows = await transport.lookup(change.idempotencyKey)
    if (!transport.isCurrent() || !Array.isArray(rows)) throw new Error("Invalid ChangeSet lookup")
    return rows
  }
  try {
    const eligible = acceptsChangeSet(change, policies)
    let rows = await lookup()
    // Only a scoped, authoritative absence can lead to creation with the same request key.
    if (!rows.length && !intentId && eligible) {
      if (!transport.isCurrent()) return unavailable()
      await transport.create().catch(() => undefined)
      rows = await lookup()
    }
    for (const phase of ["before", "after"] as const) {
      if (!rows.length) {
        return !intentId && !eligible ? conflict("The proposal requires a fresh baseline") : unavailable()
      }
      const row = rows.length === 1 ? transport.decode(rows[0]) : undefined
      if (!row || !matchesChangeSet(change, row, intentId))
        return conflict("The receipt does not match this proposal")
      intentId = row.id
      if (row.status === "applied") return { syncState: "synced", intentId }
      if (row.status === "failed") {
        return {
          syncState: row.lastError?.startsWith("conflict:") ? "conflict" : "failed",
          intentId,
          lastError: row.lastError ?? "Operation failed",
        }
      }
      if (!eligible) return conflict("The proposal requires a fresh baseline")
      if (row.status === "awaiting_approval") return { syncState: "awaiting_approval", intentId }
      if (change.requestReview && row.status !== "approved")
        return conflict("Manager approval was not verified")
      if (phase === "after") return { syncState: "pending", intentId }
      if (!transport.isCurrent()) return unavailable()
      await transport.checkpoint(intentId)
      if (!transport.isCurrent()) return unavailable()
      await transport.apply(intentId).catch(() => undefined)
      rows = await lookup()
    }
  } catch {
    // Preserve the last confirmed ID even if the final receipt cannot be read.
  }
  return unavailable()
}
