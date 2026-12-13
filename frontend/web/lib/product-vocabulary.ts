import { z } from "zod"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

type Request = (url: string, init?: RequestInit) => Promise<Response>
export type DictionaryScope = { organizationId: number; companyId: number; identity: string }
const endpoint = "/api/import-product-vocabulary"
const id = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => parseStrictU64(value) !== undefined)
const byteLength = (text: string) => new TextEncoder().encode(text).length
const validText = (text: string) => !/\p{Cc}/u.test(text) && !!text.trim()
const phrase = z
  .string()
  .refine(
    (text) => validText(text) && byteLength(text) <= 160 && text.trim().toLowerCase() !== "unknown",
  )
const entry = z.object({ term: phrase, productId: id, label: z.string().min(1) })
export type VocabularyEntry = z.infer<typeof entry>
const snapshot = z.object({
  organizationId: id,
  companyId: id,
  revision: z.number().int().nonnegative(),
  entries: z.array(entry).max(100),
})
export type ProductVocabulary = z.infer<typeof snapshot>
const draft = z.object({
  companyId: z.number().int().positive().safe(),
  expectedRevision: z.number().int().nonnegative(),
  term: phrase,
  productId: id.nullable(),
  reason: z
    .string()
    .refine((text) => validText(text) && byteLength(text.trim()) >= 3 && byteLength(text) <= 500),
})
const change = draft.extend({ requestId: z.string().regex(/^[a-f0-9]{32}$/) })
export type VocabularyChange = z.infer<typeof change>
export function prepareVocabularyDraft(input: z.infer<typeof draft>) {
  const parsed = draft.safeParse(input)
  return parsed.success ? parsed.data : undefined
}

export function productTermKey(input: string): string {
  return input
    .normalize("NFC")
    .toLowerCase()
    .replace(/\p{White_Space}+/gu, " ")
    .trim()
}

export function findProductTerm(entries: readonly VocabularyEntry[], term: string) {
  const key = productTermKey(term)
  return entries.find((item) => productTermKey(item.term) === key)
}

export function prepareVocabularyChange(input: unknown) {
  const parsed = change.safeParse(input)
  return parsed.success ? parsed.data : undefined
}

export class VocabularyRequestError extends Error {
  constructor(readonly status: number) {
    super("Could not verify the product vocabulary")
  }
}

function verifyScope(scope: DictionaryScope) {
  if (
    !scope.identity.trim() ||
    ![scope.companyId, scope.organizationId].every((v) => Number.isSafeInteger(v) && v > 0)
  )
    throw new VocabularyRequestError(400)
}

async function parseResponse(
  scope: DictionaryScope,
  response: Response,
): Promise<ProductVocabulary> {
  if (!response.ok) throw new VocabularyRequestError(response.status)
  const data = snapshot.parse(await response.json())
  if (
    data.companyId !== String(scope.companyId) ||
    data.organizationId !== String(scope.organizationId) ||
    new Set(data.entries.map(({ term }) => productTermKey(term))).size !== data.entries.length
  )
    throw new VocabularyRequestError(409)
  return data
}

export async function readProductVocabulary(
  fetcher: Request,
  scope: DictionaryScope,
  signal?: AbortSignal,
) {
  verifyScope(scope)
  const response = await fetcher(endpoint + "?companyId=" + scope.companyId, {
    cache: "no-store",
    signal,
  })
  return parseResponse(scope, response)
}

export async function publishProductTerm(
  fetcher: Request,
  scope: DictionaryScope,
  edit: VocabularyChange,
) {
  verifyScope(scope)
  const verified = prepareVocabularyChange(edit)
  if (!verified || verified.companyId !== scope.companyId) throw new VocabularyRequestError(400)
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(verified),
  })
  const saved = await parseResponse(scope, response)
  const target = findProductTerm(saved.entries, edit.term)
  if (
    saved.revision !== edit.expectedRevision + 1 ||
    (target?.productId ?? null) !== edit.productId
  )
    throw new VocabularyRequestError(409)
  return saved
}

const revision = z.number().int().positive().max(2147483647)
const auditPage = z.object({
  organizationId: id,
  companyId: id,
  revision: revision.or(z.literal(0)),
  changes: z
    .array(
      entry.extend({
        revision,
        action: z.enum(["publish", "revoke"]),
        reason: z.string().min(1),
        actor: z.string().min(1),
        createdAt: z.string().datetime({ offset: true }),
      }),
    )
    .max(20),
  nextBeforeRevision: revision.nullable(),
  usage: z
    .array(
      z
        .object({
          term: phrase,
          productId: id,
          reviewRows: z.number().int().nonnegative().safe(),
          draftRows: z.number().int().nonnegative().safe(),
        })
        .refine((row) => row.draftRows <= row.reviewRows),
    )
    .max(100),
})
export type ProductVocabularyHistory = z.infer<typeof auditPage>

export async function readProductVocabularyHistory(
  fetcher: Request,
  scope: DictionaryScope,
  dictionary: ProductVocabulary,
  beforeRevision: number | null,
  signal?: AbortSignal,
): Promise<ProductVocabularyHistory> {
  verifyScope(scope)
  if (
    dictionary.companyId !== String(scope.companyId) ||
    dictionary.organizationId !== String(scope.organizationId) ||
    (beforeRevision != null &&
      (!revision.safeParse(beforeRevision).success || beforeRevision > dictionary.revision))
  )
    throw new VocabularyRequestError(409)
  const params = new URLSearchParams({ companyId: String(scope.companyId) })
  if (beforeRevision != null) params.set("beforeRevision", String(beforeRevision))
  const response = await fetcher(endpoint + "/history?" + params, { cache: "no-store", signal })
  if (!response.ok) throw new VocabularyRequestError(response.status)
  const data = auditPage.parse(await response.json())
  const first = (beforeRevision ?? dictionary.revision + 1) - 1
  const last = data.changes.at(-1)?.revision
  if (
    data.companyId !== dictionary.companyId ||
    data.organizationId !== dictionary.organizationId ||
    data.revision !== dictionary.revision ||
    data.changes.some((change, i) => change.revision !== first - i) ||
    (first > 0 && !last) ||
    data.nextBeforeRevision !== (last && last > 1 ? last : null)
  )
    throw new VocabularyRequestError(409)
  if (beforeRevision == null) {
    const active = new Map(
      dictionary.entries.map((item) => [productTermKey(item.term), item.productId]),
    )
    for (const usage of data.usage) {
      const key = productTermKey(usage.term)
      if (active.get(key) !== usage.productId) throw new VocabularyRequestError(409)
      active.delete(key)
    }
    if (active.size) throw new VocabularyRequestError(409)
  }
  return data
}
