import { z } from "zod"
import { importTaskHref, type ImportChangesetFocus } from "../import-task-navigation"

export const tabs = ["summary", "changes", "conflicts", "staged", "activity"] as const
export const kinds = ["add", "update", "link", "conflict", "unchanged", "held"] as const
const id = z.string().regex(/^[1-9]\d*$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const adapter = z.enum([
  "journal",
  "shop_sale",
  "period_sale",
  "physical_count",
  "customer_summary",
  "draft_amendment",
  "expense_link",
  "sku",
])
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
  "customer",
  "location",
  "pieces",
  "kilograms",
  "computedAmount",
  "roundingPolicy",
  "debitAccountId",
  "creditAccountId",
  "debit",
  "credit",
  "state",
  "draftDelta",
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
  "unverified_expense",
])
const value = z.string().nullable()
const group = z.object({
  id: hash,
  adapter,
  reports: z
    .array(
      z.object({
        batchId: id,
        itemId: id,
        row: z.number().int().positive(),
        header: z.number().int().positive().nullable(),
        amount: value,
        computed: value,
        currency: value,
        holds: z.array(z.string()),
      }),
    )
    .min(2)
    .optional(),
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
const status = z.enum(["draft", "approved", "verified", "partial", "cancelled", "stale"])
const reviewSchema = z.object({
  recommendations: z.record(hash, id).optional(),
  canRecover: z.boolean().optional(),
  effects: z
    .array(
      z.object({
        adapter,
        amount: z
          .string()
          .regex(/^-?\d+(?:\.\d+)?$/)
          .nullable(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .nullable(),
        lines: count,
        groups: count.positive(),
      }),
    )
    .optional(),
  version: count,
  canApply: z.boolean().optional(),
  status,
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
      journalId: id.optional(),
      adapter: adapter.optional(),
      targetId: id.nullable().optional(),
      status: z.enum(["verified", "blocked"]),
      recordIds: z.array(id),
      reason: value,
    }),
  ),
})
const activity = z
  .array(
    z.object({
      version: count.positive(),
      at: z.string().datetime(),
      status,
      note: z.string(),
      focus: hash.nullable(),
      preferredItem: id.nullable().optional(),
      selection: hash.nullable(),
      staged: count,
      excluded: count,
      verified: count,
    }),
  )
  .max(25)
const schema = z.object({
  version: z.literal(1),
  taskId: z.string().regex(/^[a-f0-9]{32}$/),
  companyId: id,
  revision: hash,
  groups: z.array(group),
  sourceCoverage: z
    .object({
      total: count,
      unclassified: z.array(z.object({ batchId: id, count: count.positive() })),
    })
    .optional(),
  organizationId: id.optional(),
  review: reviewSchema.optional(),
  writeAccess: z
    .object({ erp: z.array(adapter).optional(), harness: z.array(adapter).optional() })
    .optional(),
  activity: activity.optional(),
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

export async function earlierActivity(fetcher: typeof fetch, scope: PreviewScope, before: number) {
  const res = await fetcher(
    "/api/import-tasks/" +
      encodeURIComponent(scope.taskId) +
      "/changeset/activity?companyId=" +
      scope.companyId +
      "&before=" +
      before,
    { cache: "no-store" },
  )
  if (!res.ok) throw new Error("Review activity unavailable")
  const data = z
    .object({
      version: z.literal(1),
      taskId: z.string().regex(/^[a-f0-9]{32}$/),
      organizationId: id,
      companyId: id,
      grant: count.positive(),
      activity,
    })
    .parse(await res.json())
  if (
    data.taskId !== scope.taskId ||
    data.organizationId !== String(scope.organizationId) ||
    data.companyId !== String(scope.companyId) ||
    (scope.grantRevision !== undefined && data.grant !== scope.grantRevision + 1) ||
    data.activity.some((event, i) => event.version !== before - 1 - i)
  )
    throw new Error("Review scope changed")
  return data.activity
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
    data.sourceCoverage?.unclassified.some((item) => !allowed.has(item.batchId)) ||
    data.groups.some(
      (g) =>
        g.sources.some((s) => !allowed.has(s.batchId)) ||
        g.reports?.some(
          (r) =>
            !g.sources.some(
              (s) => s.batchId === r.batchId && s.itemId === r.itemId && s.row === r.row,
            ),
        ),
    )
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
    const effects = review.effects ?? []
    const families = new Set([...ready.map((g) => g.adapter), ...effects.map((e) => e.adapter)])
    const dependencies = ready.flatMap((group) => group.dependencies ?? [])
    if (
      ready.length !== staged.size ||
      dependencies.some((key) => !visible.has(key) || excluded.has(key) || staged.has(key)) ||
      new Set(dependencies).size !== dependencies.length ||
      review.excluded.some((id) => !visible.has(id) || staged.has(id)) ||
      (review.status === "approved" && !staged.size) ||
      review.impact.reduce((sum, item) => sum + item.journals, 0) !==
        ready.filter((g) => g.adapter === "journal").length ||
      (staged.size > 1 && ready.some(isNative)) ||
      effects.some(
        (e) => e.adapter === "journal" || (e.amount === null) !== (e.currency === null),
      ) ||
      [...families].some(
        (a) =>
          a !== "journal" &&
          effects.filter((e) => e.adapter === a).reduce((n, e) => n + e.groups, 0) !==
            ready.filter((g) => g.adapter === a).length,
      ) ||
      (staged.size && !review.selection)
    )
      return "unavailable"
  }
  return { ...data, groups }
}

export function isNative(group: Group) {
  return group.adapter === "sku" || group.adapter === "draft_amendment"
}
export function canStage(group: Group) {
  if (group.eligible !== true || group.blocker || group.holds.length) return false
  const target = id.safeParse(group.targetId).success
  switch (group.adapter) {
    case "journal":
      return group.kind === "link" && group.reason === "journal_match" && target
    case "draft_amendment":
      return group.kind === "update" && group.reason === "journal_mismatch" && target
    case "expense_link":
      return group.kind === "link" && target
    case "sku":
      return group.kind === "update" && target
    case "period_sale":
    case "physical_count":
    case "customer_summary":
      return group.kind === "add" || (group.kind === "link" && target)
    default:
      return false
  }
}

// Keep a single review question for a verified report. A similar amount, shop
// or date is never enough to fold another sale into the journal group.
function groupJournalDetails(operations: Operation[]): Group[] {
  const sourceKey = (s: Operation["sources"][number]) => [s.batchId, s.itemId, s.row].join("/")
  const owners = new Map<string, string | null>()
  const questions = new Set<string>()
  for (const op of operations) {
    if (op.adapter !== "journal" && op.adapter !== "draft_amendment") continue
    if (op.reports && op.reason === "possible_duplicate" && op.kind === "conflict")
      questions.add(op.id)
    for (const source of op.sources) {
      const key = sourceKey(source)
      const matched = op.reason === "journal_match" || op.reason === "journal_mismatch"
      owners.set(
        key,
        owners.has(key) || (!questions.has(op.id) && (!matched || !op.targetId)) ? null : op.id,
      )
    }
  }
  const details = new Map<string, Operation[]>()
  const standalone = operations.filter((op) => {
    if (op.adapter !== "shop_sale" || !op.sources.length) return true
    const owner = owners.get(sourceKey(op.sources[0]))
    if (!owner) return true
    if (questions.has(owner)) {
      if (
        op.sources.some((s) => owners.get(sourceKey(s)) !== owner) ||
        op.kind === "update" ||
        op.targetId ||
        op.holds.length ||
        (op.kind === "conflict" && op.reason !== "possible_duplicate")
      )
        return true
    } else if (
      op.sources.length !== 1 ||
      op.holds.length ||
      (op.kind !== "add" && op.kind !== "unchanged" && op.kind !== "link")
    )
      return true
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

/** An explicit link takes precedence over checkpoints, but never selects a different group. */
export function resolveChangesetFocus(data: Changeset, focus: ImportChangesetFocus): Checkpoint | undefined {
  if (data.revision === focus.revision && openChangesetQuestions(data.groups, data.review).some(({ id }) => id === focus.groupId))
    return { revision: data.revision, tab: "changes", selected: focus.groupId, sourcesOpen: false }
}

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
  const first = openChangesetQuestions(data.groups, review)[0]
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

export function openChangesetQuestions(groups: readonly Group[], review?: Review, decisions?: Decisions) {
  const excluded = new Set(review && hasSelection(review) ? review.excluded : [])
  return groups.filter((group) => needsDecision(group) && !excluded.has(group.id) && !decisions?.[group.id])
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
    return openChangesetQuestions(groups, review, decisions)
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
