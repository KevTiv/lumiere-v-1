import { z } from "zod"
import { importTaskHref } from "../import-task-navigation"

export const tabs = ["summary", "changes", "conflicts", "staged", "activity"] as const
export const kinds = ["add", "update", "link", "conflict", "unchanged", "held"] as const
const id = z.string().regex(/^[1-9]\d*$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const field = z.enum([
  "product",
  "quantity",
  "unitPrice",
  "amount",
  "unit",
  "currency",
  "start",
  "endExclusive",
  "shop",
  "sku",
])
const reason = z.enum([
  "new_fact",
  "prior_match",
  "source_changed",
  "local_edit",
  "concurrent_edit",
  "possible_duplicate",
  "missing_baseline",
  "needs_evidence",
  "period_overlap",
  "journal_match",
  "journal_mismatch",
])
const value = z.string().nullable()
const group = z.object({
  id: hash,
  adapter: z.enum(["shop_sale", "journal"]),
  holds: z.array(z.string()),
  kind: z.enum(kinds),
  reason,
  record: z.string().min(1),
  changes: z.array(z.object({ field, before: value, after: value, base: value })),
  sources: z.array(z.object({ batchId: id, itemId: id, row: z.number().int().nonnegative() })),
  targetId: value,
  eligible: z.boolean().optional(),
  blocker: value.optional(),
  dependencies: z.array(hash).optional(),
  products: z
    .array(
      z.object({
        groupId: hash,
        productId: id,
        sku: z.string().min(1),
        name: value,
      }),
    )
    .optional(),
})
const ids = z.array(hash).refine((items) => new Set(items).size === items.length)
const count = z.number().int().safe().nonnegative()
const reviewSchema = z.object({
  version: count,
  canApply: z.boolean().optional(),
  status: z.enum(["draft", "approved", "verified", "partial", "cancelled", "stale"]),
  selection: hash.nullable(),
  staged: ids,
  excluded: ids,
  note: z.string(),
  focus: hash.nullable(),
  impact: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      amount: z.string().regex(/^\d+(?:\.\d+)?$/),
      lines: count,
      journals: count,
    }),
  ),
  outcomes: z.array(
    z.object({
      groupId: hash,
      journalId: id,
      status: z.enum(["verified", "blocked"]),
      recordIds: z.array(id),
      reason: value,
    }),
  ),
})
const schema = z.object({
  version: z.literal(1),
  taskId: z.string().regex(/^[a-f0-9]{32}$/),
  companyId: id,
  revision: hash,
  groups: z.array(group),
  organizationId: id.optional(),
  review: reviewSchema.optional(),
})

export type Review = z.infer<typeof reviewSchema>
type Operation = z.infer<typeof group>
export type Group = Operation & { saleLines?: Operation[] }
export type Changeset = Omit<z.infer<typeof schema>, "groups"> & { groups: Group[] }
export type PreviewScope = {
  identity: string
  organizationId: number
  companyId: number
  taskId: string
  grantRevision?: number
  reviewIds: readonly string[]
}

export function previewScopeKey(scope: PreviewScope) {
  return JSON.stringify([
    "import-changeset-v1",
    scope.identity,
    scope.organizationId,
    scope.companyId,
    scope.taskId,
    scope.grantRevision,
    [...scope.reviewIds].sort(),
  ])
}

export function sourceHref(scope: PreviewScope, batchId: string) {
  if (!scope.reviewIds.includes(batchId) || !id.safeParse(batchId).success) return
  return importTaskHref({
    taskId: scope.taskId,
    companyId: scope.companyId,
    view: "decisions",
    reviewId: batchId,
  })
}

export async function readChangeset(
  fetcher: typeof fetch,
  scope: PreviewScope,
  signal: AbortSignal,
): Promise<Changeset | "denied" | "unavailable"> {
  const response = await fetcher(
    "/api/import-tasks/" +
      encodeURIComponent(scope.taskId) +
      "/changeset?company_id=" +
      scope.companyId,
    { method: "GET", cache: "no-store", signal },
  )
  if (response.status === 401 || response.status === 403) return "denied"
  if (!response.ok) return "unavailable"
  return parseChangeset(await response.json(), scope)
}

export function parseChangeset(
  raw: unknown,
  scope: PreviewScope,
): Changeset | "denied" | "unavailable" {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) return "unavailable"
  const data = parsed.data
  const allowed = new Set(scope.reviewIds)
  if (
    data.taskId !== scope.taskId ||
    ((data.organizationId !== undefined || data.review) &&
      data.organizationId !== String(scope.organizationId)) ||
    data.companyId !== String(scope.companyId) ||
    data.groups.some((g) => g.sources.some((s) => !allowed.has(s.batchId)))
  )
    return "denied"
  if (new Set(data.groups.map((g) => g.id)).size !== data.groups.length) return "unavailable"
  const groups = groupJournalDetails(data.groups)
  const review = data.review
  if (review && (review.status === "draft" || review.status === "approved")) {
    const staged = new Set(review.staged)
    const visible = new Set(data.groups.map((g) => g.id))
    const ready = groups.filter((g) => staged.has(g.id) && canStage(g))
    const excluded = new Set(review.excluded)
    const dependencies = ready.flatMap((group) => group.dependencies ?? [])
    if (
      ready.length !== staged.size ||
      dependencies.some((key) => !visible.has(key) || excluded.has(key) || staged.has(key)) ||
      new Set(dependencies).size !== dependencies.length ||
      review.excluded.some((id) => !visible.has(id) || staged.has(id)) ||
      (review.status === "approved" && !staged.size) ||
      review.impact.reduce((sum, item) => sum + item.journals, 0) !== staged.size ||
      (staged.size && (!review.selection || !review.impact.length))
    )
      return "unavailable"
  }
  return { ...data, groups }
}

export function canStage(group: Group) {
  return (
    group.eligible === true &&
    !group.blocker &&
    !group.holds.length &&
    group.adapter === "journal" &&
    group.kind === "link" &&
    group.reason === "journal_match" &&
    !!group.targetId
  )
}

// Keep a single review question for a verified report. A similar amount, shop
// or date is never enough to fold another sale into the journal group.
function groupJournalDetails(operations: Operation[]): Group[] {
  const sourceKey = (s: Operation["sources"][number]) => [s.batchId, s.itemId, s.row].join("/")
  const owners = new Map<string, string | null>()
  for (const op of operations) {
    if (op.adapter !== "journal") continue
    for (const source of op.sources) {
      const key = sourceKey(source)
      const matched = op.reason === "journal_match" || op.reason === "journal_mismatch"
      owners.set(key, owners.has(key) || !matched || !op.targetId ? null : op.id)
    }
  }
  const details = new Map<string, Operation[]>()
  const standalone = operations.filter((op) => {
    if (
      op.adapter !== "shop_sale" ||
      op.sources.length !== 1 ||
      op.holds.length ||
      (op.kind !== "add" && op.kind !== "unchanged" && op.kind !== "link")
    )
      return true
    const owner = owners.get(sourceKey(op.sources[0]))
    if (!owner) return true
    const lines = details.get(owner) ?? []
    lines.push(op)
    details.set(owner, lines)
    return false
  })
  return standalone.map((op) => {
    const saleLines = details.get(op.id)
    return saleLines ? { ...op, saleLines } : op
  })
}

export type Choice = "linkExisting" | "reportA" | "reportB" | "useFile" | "matchSku" | "keepErp"
export type Simulation = Record<
  string,
  {
    choices: Choice[]
    draftDelta?: number
    historicalLines?: number
  }
>
export type Decisions = Partial<Record<string, Choice>>

// Keep source order within a shop and reporting period. Never parse a translated record label.
export function sections(groups: Group[], moduleLabel: (adapter: Group["adapter"]) => string) {
  const sections = new Map<string, Group[]>()
  for (const group of groups) {
    const value = (field: string) => {
      const change = group.changes.find((change) => change.field === field)
      return change?.after ?? change?.before
    }
    const title = [moduleLabel(group.adapter), value("shop"), value("start")]
      .filter(Boolean)
      .join(" · ")
    const records = sections.get(title) ?? []
    records.push(group)
    sections.set(title, records)
  }
  return Array.from(sections)
}

export function sampleImpact(example: Simulation, decisions: Decisions) {
  let draftDelta = 0,
    historicalLines = 0,
    identities = 0
  for (const [id, decision] of Object.entries(decisions)) {
    if (decision === "useFile") draftDelta += example[id].draftDelta ?? 0
    if (decision === "linkExisting") historicalLines += example[id].historicalLines ?? 0
    if (decision === "matchSku") identities++
  }
  return { draftDelta, historicalLines, identities }
}

const checkpoint = z.object({
  revision: hash,
  reviewVersion: count.optional(),
  tab: z.enum(tabs),
  selected: hash.optional(),
  filter: z.enum(kinds).optional(),
  sourcesOpen: z.boolean(),
})
export type Checkpoint = z.infer<typeof checkpoint>

export function restoreCheckpoint(data: Changeset, raw: string | null): Checkpoint {
  if (raw) {
    try {
      const parsed = checkpoint.safeParse(JSON.parse(raw))
      if (
        parsed.success &&
        parsed.data.revision === data.revision &&
        parsed.data.reviewVersion === data.review?.version &&
        (!parsed.data.selected || data.groups.some((g) => g.id === parsed.data.selected))
      ) {
        return parsed.data
      }
    } catch {
      /* Corrupt storage falls back to the first open question. */
    }
  }
  const review = data.review
  const focused = data.groups.find(
    (g) => g.id === review?.focus || g.saleLines?.some((s) => s.id === review?.focus),
  )
  const excluded = new Set(review && hasSelection(review) ? review.excluded : [])
  const first = data.groups.find((g) => !excluded.has(g.id) && needsDecision(g))
  const tab =
    review?.status === "approved"
      ? "staged"
      : review?.outcomes.length && review.status !== "draft"
        ? "activity"
        : focused
          ? "changes"
          : first
            ? "conflicts"
            : "changes"
  return {
    revision: data.revision,
    tab,
    selected: (focused ?? first ?? data.groups[0])?.id,
    sourcesOpen: false,
  }
}

function needsDecision(group: Group) {
  return (
    group.kind === "conflict" ||
    group.kind === "held" ||
    (!!group.blocker && group.blocker !== "already_verified")
  )
}

export function hasSelection(review: Review) {
  return review.status === "draft" || review.status === "approved"
}

export function groupsForTab(
  groups: Group[],
  state: Checkpoint,
  decisions: Decisions,
  search: string,
  review?: Review,
) {
  const query = search.trim().toLowerCase()
  if (state.tab === "conflicts") {
    const excluded = new Set(review && hasSelection(review) ? review.excluded : [])
    return groups.filter((g) => needsDecision(g) && !decisions[g.id] && !excluded.has(g.id))
  }
  if (state.tab === "staged" && review) {
    const staged = new Set(hasSelection(review) ? review.staged : [])
    return groups.filter((g) => staged.has(g.id))
  }
  if (state.tab === "staged")
    return groups.filter((g) => decisions[g.id] && decisions[g.id] !== "keepErp")
  return groups.filter(
    (g) =>
      (!state.filter ||
        g.kind === state.filter ||
        g.saleLines?.some((l) => l.kind === state.filter)) &&
      (!query ||
        g.products?.some((product) =>
          [product.sku, product.name, product.productId].some((value) =>
            value?.toLowerCase().includes(query),
          ),
        ) ||
        [g, ...(g.saleLines ?? [])].some((op) =>
          [op.record, op.targetId, ...op.changes.flatMap((c) => [c.before, c.after])].some(
            (value) => value?.toLowerCase().includes(query),
          ),
        )),
  )
}
