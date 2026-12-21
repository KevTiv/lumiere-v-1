import { z } from "zod"
import type { ReviewScope } from "./symbolic-expense-model"

const block = z.enum(["posting", "count_and_total", "receipts"])
const proposal = z.object({
  proposalId: z.string().refine(id => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n),
  designDigest: z.string().regex(/^[0-9a-f]{64}$/),
  blocks: z.tuple([block, block, block]).refine(items => new Set(items).size === 3),
  status: z.enum(["pending", "accepted"]),
  clientId: z.string().min(1).max(512).regex(/^[!-~]+$/),
}).strict()

const inbox = z.object({
  companyId: z.number().safe().int().positive(),
  canRun: z.boolean(),
  proposals: z.array(proposal).max(50),
}).strict()

export type ExpenseProposal = z.infer<typeof proposal>
export type ProposalInbox = z.infer<typeof inbox>

export function readInbox(value: unknown, scope: ReviewScope): ProposalInbox | null {
  const result = inbox.safeParse(value)
  if (!result.success || result.data.companyId !== scope.companyId) return null
  const ids = result.data.proposals.map(item => item.proposalId)
  return new Set(ids).size === ids.length ? result.data : null
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const offer = z.object({ requestId: uuid, nonce: uuid }).strict().refine(value => value.requestId !== value.nonce)
export type RunOffer = z.infer<typeof offer>

export function readOffer(value: unknown): RunOffer | null {
  const parsed = offer.safeParse(value)
  return parsed.success ? parsed.data : null
}
