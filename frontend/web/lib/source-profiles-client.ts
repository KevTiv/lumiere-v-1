import { z } from "zod"
import { importRecipeSchema } from "./import-preparation"

export type Scope = { organizationId: number; companyId: number; identity: string }
export const reasons = ["verify", "date", "duplicate", "identity", "amount"] as const
const id = z.string().regex(/^[0-9a-f]{32}$/)
const token = z.string().regex(/^[0-9a-f]{64}$/)
const positive = z.number().int().positive().safe()
const revision = positive.max(2_147_483_647)
const supported = {
  source_observation: [
    "sale_date",
    "currency_code",
    "shop",
    "sale_amount",
    "sale_unit_price",
    "sold_quantity",
    "product_label",
    "source_unit",
  ],
  product: ["name", "internal_reference", "barcode", "sale_price", "cost_price"],
  contact: ["name", "phone", "email"],
  stock_location: ["name", "usage"],
}
const known = new Set(Object.values(supported).flat())
const field = z.string().refine((value) => known.has(value))
const fields = z
  .array(field)
  .min(1)
  .max(8)
  .refine((items) => new Set(items).size === items.length)
const row = positive.max(16000)
const rows = z
  .array(row)
  .min(1)
  .max(250)
  .refine((items) => new Set(items).size === items.length)
const proposal = z.record(field, z.string().max(2000).nullable())
const profile = z.object({ profileId: id, revision, role: z.enum(["recipient", "reviewer"]) })
type Profile = z.infer<typeof profile>
const status = z.enum(["requested", "acknowledge", "return_for_revision"])
const reason = z.enum(reasons)
const request = z.object({
  requestId: id,
  status,
  reason,
  fields,
  rows: z.array(z.object({ row, proposal })).min(1).max(250),
})
const root = "/api/import-source-profiles"

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Source profile unavailable")
}

function scoped(scope: Scope) {
  check(
    scope.identity &&
      positive.safeParse(scope.organizationId).success &&
      positive.safeParse(scope.companyId).success,
  )
  return {
    organizationId: z.literal(String(scope.organizationId)),
    companyId: z.literal(String(scope.companyId)),
  }
}

async function read(fetcher: typeof fetch, path: string, signal: AbortSignal) {
  const res = await fetcher(path, { method: "GET", signal, cache: "no-store" })
  check(res.ok)
  return res.json()
}

export async function listProfiles(fetcher: typeof fetch, scope: Scope, signal: AbortSignal) {
  const schema = z.object({ ...scoped(scope), canPublish: z.boolean(), profiles: z.array(profile) })
  const result = schema.parse(await read(fetcher, root + "?companyId=" + scope.companyId, signal))
  check(new Set(result.profiles.map((p) => p.profileId)).size === result.profiles.length)
  return result
}

export async function readProfile(
  fetcher: typeof fetch,
  scope: Scope,
  selected: Profile,
  signal: AbortSignal,
) {
  const { profileId, revision, role } = profile.parse(selected)
  const expected = {
    ...scoped(scope),
    profileId: z.literal(profileId),
    revision: z.literal(revision),
    reviewToken: token,
  }
  const path = root + "/" + profileId
  const query = "?companyId=" + scope.companyId + "&revision=" + revision
  const [inbox, detail] = await Promise.all([
    read(fetcher, path + "/requests" + query, signal).then((value) =>
      z
        .object({ ...expected, canReview: z.boolean(), requests: z.array(request).max(100) })
        .parse(value),
    ),
    role === "recipient"
      ? read(fetcher, path + query, signal).then((value) =>
          z
            .object({
              ...expected,
              fields,
              rows: z.array(proposal).max(16000),
              commands: z.array(z.enum(["inspect", "request_review"])),
            })
            .parse(value),
        )
      : undefined,
  ])
  check(
    (!inbox.canReview || role === "reviewer") &&
      new Set(inbox.requests.map((r) => r.requestId)).size === inbox.requests.length,
  )
  if (detail) {
    check(detail.reviewToken === inbox.reviewToken && detail.commands.includes("inspect"))
    check(detail.rows.every((item) => Object.keys(item).every((k) => detail.fields.includes(k))))
  }
  for (const entry of inbox.requests) {
    rows.parse(entry.rows.map((item) => item.row))
    for (const item of entry.rows) {
      check(
        Object.keys(item.proposal).length === entry.fields.length &&
          entry.fields.every((k) => Object.hasOwn(item.proposal, k)),
      )
      if (detail)
        check(entry.fields.every((k) => detail.rows[item.row - 1]?.[k] === item.proposal[k]))
    }
  }
  return { ...inbox, detail, role }
}
export type Inbox = Awaited<ReturnType<typeof readProfile>>

export async function sections(fetcher: typeof fetch, scope: Scope, signal: AbortSignal) {
  scoped(scope)
  const value = await read(fetcher, "/api/import-recipes?companyId=" + scope.companyId, signal)
  const { recipes } = z.object({ recipes: z.array(importRecipeSchema).max(100) }).parse(value)
  return recipes.flatMap((recipe) => {
    check(recipe.companyId === String(scope.companyId))
    return recipe.slots.flatMap((slot) =>
      (slot.options.sections ?? []).flatMap((section) => {
        if (!Object.hasOwn(supported, section.targetEntity)) return []
        const allowed = supported[section.targetEntity as keyof typeof supported]
        const mapped = new Set(
          section.expectedHeaders.map((name) => section.headerMap?.[name] ?? name),
        )
        const columns = allowed.filter((key) => mapped.has(key))
        const sales = section.targetEntity === "source_observation"
        if (
          !columns.length ||
          (sales && allowed.some((key) => key !== "source_unit" && !mapped.has(key)))
        )
          return []
        return [
          {
            recipeKey: recipe.key,
            recipeVersion: recipe.version,
            sourceOrdinal: Number(slot.key.slice(7)) - 1,
            sectionKey: section.key,
            fields: columns,
            sales,
            label: [
              recipe.name,
              "v" + recipe.version,
              slot.label,
              section.worksheetName,
              section.key,
            ]
              .filter(Boolean)
              .join(" · "),
          },
        ]
      }),
    )
  })
}
type Section = Awaited<ReturnType<typeof sections>>[number]
const text = z.string().trim().min(1).max(200)
const sales = z
  .object({
    shop: text,
    currency: z.string().regex(/^[A-Z]{3}$/),
    unit: text,
    locale: text,
    from: z.string().date(),
    toExclusive: z.string().date(),
    coverage: z.enum(["incremental", "snapshot"]),
  })
  .strict()
  .refine((value) => value.from < value.toExclusive)

type Action =
  | {
      action: "publish"
      section: Section
      fields: string[]
      recipient: string
      expiresAt: string
      sales?: unknown
    }
  | { action: "revoke"; profile: Profile }
  | { action: "request"; inbox: Inbox; fields: string[]; rows: number[]; reason: string }
  | {
      action: "review"
      inbox: Inbox
      requestId: string
      decision: "acknowledge" | "return_for_revision"
    }

function freshId() {
  return crypto.randomUUID().replaceAll("-", "")
}

// Requests carry only positions within the exact masked projection. Neither
// decision changes a business record or grants a whole-task review.
export async function changeProfile(fetcher: typeof fetch, scope: Scope, edit: Action) {
  scoped(scope)
  const { companyId } = scope
  const post = async (path: string, body: object) => {
    const response = await fetcher(root + path, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId, ...body }),
    })
    check(response.ok)
    return response.json()
  }
  if (edit.action === "publish" || edit.action === "revoke") {
    let command
    let profileId
    let expectedRevision
    if (edit.action === "publish") {
      const { section } = edit
      const { recipeKey, recipeVersion, sourceOrdinal, sectionKey } = section
      const selected = fields.parse(edit.fields)
      check(
        selected.every((key) => section.fields.includes(key)) &&
          edit.recipient !== scope.identity &&
          Date.parse(edit.expiresAt) > Date.now() &&
          sourceOrdinal >= 0 &&
          sourceOrdinal < 20,
      )
      command = {
        action: "publish",
        recipeKey,
        recipeVersion,
        sourceOrdinal,
        sectionKey,
        recipient: token.parse(edit.recipient),
        expiresAt: z.string().datetime().parse(edit.expiresAt),
        fields: selected,
        sales: section.sales ? sales.parse(edit.sales) : undefined,
      }
      profileId = freshId()
      expectedRevision = 0
    } else {
      const current = profile.parse(edit.profile)
      check(current.role === "reviewer")
      command = { action: "revoke" }
      profileId = current.profileId
      expectedRevision = current.revision
    }
    const value = await post("", { profileId, expectedRevision, command })
    z.object({
      companyId: z.literal(String(companyId)),
      profileId: z.literal(profileId),
      revision: z.literal(expectedRevision + 1),
      revoked: z.literal(edit.action === "revoke"),
    }).parse(value)
    return
  }
  const { inbox } = edit
  check(
    inbox.companyId === String(companyId) && inbox.organizationId === String(scope.organizationId),
  )
  const path = "/" + id.parse(inbox.profileId) + "/requests"
  const pinned = {
    revision: revision.parse(inbox.revision),
    reviewToken: token.parse(inbox.reviewToken),
  }
  if (edit.action === "request") {
    const detail = inbox.detail
    check(
      inbox.role === "recipient" &&
        detail &&
        detail.commands.includes("request_review") &&
        detail.reviewToken === pinned.reviewToken,
    )
    const columns = fields.parse(edit.fields)
    const positions = rows.parse(edit.rows)
    check(
      columns.every(
        (key) =>
          detail.fields.includes(key) &&
          positions.every(
            (index) => detail.rows[index - 1] && Object.hasOwn(detail.rows[index - 1], key),
          ),
      ),
    )
    const requestId = freshId()
    const value = await post(path, {
      ...pinned,
      requestId,
      fields: columns,
      rows: positions,
      reason: reason.parse(edit.reason),
    })
    z.object({ requestId: z.literal(requestId), status: z.literal("requested") }).parse(value)
    return
  }
  check(
    inbox.role === "reviewer" &&
      inbox.canReview &&
      inbox.requests.some((r) => r.requestId === edit.requestId && r.status === "requested"),
  )
  const decision = z.enum(["acknowledge", "return_for_revision"]).parse(edit.decision)
  const value = await post(path + "/" + id.parse(edit.requestId) + "/review", {
    ...pinned,
    decision,
  })
  z.object({ requestId: z.literal(edit.requestId), status: z.literal(decision) }).parse(value)
}
