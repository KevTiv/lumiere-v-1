import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type {
  ReviewedStockDraft,
  ReviewedStockDraftReceipt,
  ReviewedStockDraftRequest,
} from "../../../lib/reviewed-stock-draft"

type Scope = Pick<ReviewedStockDraftRequest, "organizationId" | "companyId">
export type DraftAttempt = Pick<ReviewedStockDraftReceipt, "idempotencyKey" | "kind"> & { digest: string }

export function attemptKey(scope: Scope, identity: string) {
  return `stock-draft:v1:${scope.organizationId}:${scope.companyId}:${identity}`
}

/** Persist only an opaque key and a fingerprint. Review data must come from current authorised reads. */
export function readAttempt(storage: Pick<Storage, "getItem">, key: string): DraftAttempt | null {
  const raw = storage.getItem(key)
  if (raw === null) return null
  const attempt = JSON.parse(raw)
  if (
    !attempt ||
    !["purchase", "transfer"].includes(attempt.kind) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(attempt.idempotencyKey) ||
    !/^[0-9a-f]{64}$/.test(attempt.digest)
  )
    throw new Error("Unrecognised stock draft attempt")
  return attempt
}

export async function reviewDigest(review: ReviewedStockDraft) {
  const bytes = new TextEncoder().encode(JSON.stringify(review))
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

type Transport = {
  read: (request: Scope & { idempotencyKey: string }) => Promise<ReviewedStockDraftReceipt | null>
  create: (request: ReviewedStockDraftRequest) => Promise<ReviewedStockDraftReceipt>
}

/** Checking is always read-only. Retrying first looks up the original key, even after a reload. */
export async function resolveStockDraft(
  scope: Scope,
  attempt: DraftAttempt,
  transport: Transport,
  approval?: { review: ReviewedStockDraft; digest: string; retry: boolean; current?: () => boolean },
) {
  const request = { ...scope, idempotencyKey: attempt.idempotencyKey }
  let receipt = !approval || approval.retry ? await transport.read(request) : null
  if (
    !receipt &&
    approval &&
    approval.digest === attempt.digest &&
    approval.review.source.kind === attempt.kind &&
    (!approval.current || approval.current())
  )
    receipt = await transport.create({ ...request, review: approval.review })
  const id = parseStrictU64(receipt?.id)
  if (
    receipt &&
    (receipt.kind !== attempt.kind ||
      receipt.idempotencyKey !== attempt.idempotencyKey ||
      !id ||
      id.toString() !== receipt.id)
  )
    throw new Error("Unverified stock draft receipt")
  return receipt
}
