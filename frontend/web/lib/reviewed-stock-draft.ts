import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { apiFetch } from "@lumiere/query-hooks/http"
import { z } from "zod"

const id = z
  .string()
  .regex(/^[1-9]\d{0,19}$/)
  .refine((value) => parseStrictU64(value) !== undefined)
const amount = z.number().finite().nonnegative()
const date = z.string().date()
const scope = z.object({
  organizationId: id,
  companyId: id,
  idempotencyKey: z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/),
})
const reviewSchema = z
  .object({
    productId: id,
    variantId: id.nullable(),
    uomId: id,
    locationId: id,
    today: date,
    dueDate: date,
    quantity: amount,
    shortfall: amount.positive(),
    draftQuantity: amount.positive(),
    arrival: date,
    source: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("purchase"),
          offerId: id,
          vendorId: id,
          currencyId: id,
          unitPrice: amount,
          minimum: amount,
        })
        .strict(),
      z
        .object({
          kind: z.literal("transfer"),
          locationId: id,
          minimum: amount,
          available: amount,
          committed: amount,
        })
        .strict(),
    ]),
  })
  .strict()
const receipt = scope.extend({ id, kind: z.enum(["purchase", "transfer"]) }).strict()

type Lookup = z.infer<typeof scope>
export type ReviewedStockDraft = z.infer<typeof reviewSchema>
export type ReviewedStockDraftRequest = Lookup & { review: ReviewedStockDraft }
export type ReviewedStockDraftReceipt = Pick<z.infer<typeof receipt>, "kind" | "id" | "idempotencyKey">

export class ReviewedStockDraftError extends Error {
  constructor(readonly kind: "stale" | "denied" | "invalid" | "unknown") {
    super(`Stock draft verification failed (${kind})`)
  }
}

// A lost response is ambiguous. Only an authenticated read of the same key can resolve it.
async function exchange(
  request: Lookup,
  send: typeof apiFetch,
  review?: ReviewedStockDraft,
): Promise<ReviewedStockDraftReceipt | null> {
  const validated = scope.safeParse(request)
  if (!validated.success || (review !== undefined && !reviewSchema.safeParse(review).success))
    throw new ReviewedStockDraftError("invalid")
  const { organizationId, companyId, idempotencyKey } = validated.data
  const path = `/api/inventory/reviewed-stock-drafts/${companyId}/${idempotencyKey}`
  try {
    const response = review
      ? await send(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId, review }),
          cache: "no-store",
        })
      : await send(`${path}?organizationId=${organizationId}`, { method: "GET", cache: "no-store" })
    if (response.status === 401 || response.status === 403) throw new ReviewedStockDraftError("denied")
    const body: unknown = await response.json()
    if (!response.ok) {
      const error = z.object({ error: z.string() }).safeParse(body)
      if (review && error.success) {
        if (response.status === 409 && error.data.error === "stock_review_stale")
          throw new ReviewedStockDraftError("stale")
        if (
          (response.status === 422 && error.data.error === "stock_review_invalid") ||
          (response.status === 409 && error.data.error === "stock_review_conflict")
        )
          throw new ReviewedStockDraftError("invalid")
      }
      throw new ReviewedStockDraftError("unknown")
    }
    if (!review && body === null) return null
    const saved = receipt.parse(body)
    if (
      saved.organizationId !== organizationId ||
      saved.companyId !== companyId ||
      saved.idempotencyKey !== idempotencyKey ||
      (review && saved.kind !== review.source.kind)
    )
      throw new ReviewedStockDraftError("unknown")
    return { kind: saved.kind, id: saved.id, idempotencyKey }
  } catch (error) {
    if (error instanceof ReviewedStockDraftError) throw error
    throw new ReviewedStockDraftError("unknown")
  }
}

export function readReviewedStockDraft(request: Lookup, send = apiFetch) {
  return exchange(request, send)
}

export async function createReviewedStockDraft(request: ReviewedStockDraftRequest, send = apiFetch) {
  if (!request.review) throw new ReviewedStockDraftError("invalid")
  const result = await exchange(request, send, request.review)
  if (!result) throw new ReviewedStockDraftError("unknown")
  return result
}
