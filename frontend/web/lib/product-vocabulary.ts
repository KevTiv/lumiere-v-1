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
