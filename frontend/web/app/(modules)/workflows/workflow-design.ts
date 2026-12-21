import { localDayResolver, workflowClock } from "./workflow-timezone"

export const models = {
  purchase_order: { label: "Purchase order", resource: "purchase-orders" },
  sale_order: { label: "Sales order", resource: "sale-orders" },
  account_move: { label: "Invoice or journal entry", resource: "account-moves" },
  account_payment: { label: "Payment", resource: "account-payments" },
} as const

export type Model = keyof typeof models
export const eventLabels: Partial<Record<Model, string>> = {
  purchase_order: "Purchase order confirmed",
  sale_order: "Sales order confirmed",
  account_move: "Customer invoice posted",
}

export const stateLabels: Record<Model, Record<string, string>> = {
  purchase_order: { Draft: "Draft", Sent: "Sent", ToApprove: "Awaiting approval", Purchase: "Confirmed", Done: "Done", Cancelled: "Cancelled" },
  sale_order: { Draft: "Draft", Sent: "Sent", ToApprove: "Awaiting approval", Sale: "Confirmed", Done: "Done", Cancelled: "Cancelled" },
  account_move: { Draft: "Draft", Posted: "Posted", Cancelled: "Cancelled" },
  account_payment: { NotPaid: "Unpaid", Paid: "Paid", Partial: "Partially paid", Reversed: "Reversed", InvoicingLegacy: "Legacy invoicing" },
}

export const operators: Record<string, string> = {
  eq: "Equals", ne: "Does not equal", gt: "Greater than", gte: "At least", lt: "Less than", lte: "At most",
}

export function amountField(model: Model) {
  return model === "account_payment" ? "amount" : "amount_total"
}

export type StepKind = "Task" | "Delay" | "Approval" | "Condition" | "External"
export interface Step {
  key: string
  name: string
  kind: StepKind
  role_id: number
  delay_minutes: number
  reject_to: string
  parallel_role_ids: number[]
  escalate_after_minutes: number
  escalation_role_id: number
  condition_field: string
  condition_op: string
  condition_value: string
  condition_currency: string
  mapped_fields: string[]
}
export type Currency = { id: string; code: string; scale: number }
export type RecordChoice = { id: string; name: string; state?: string; amount?: string; currencyId?: string }
export type Trigger = "manual" | "schedule" | "record_event" | "purchase_gate" | "sales_shortage"
export type NodeLayout = Record<string, { x: number; y: number }>
export interface Design {
  layout: { key: string; x: number; y: number }[]
  purchase_gate: { amount_minor: number; currency: string } | null
  sales_shortage: boolean
  record_event: boolean
  steps: Step[]
  schedule: { cron: string; subject_id: number; timezone: string } | null
}
export interface Draft extends Design {
  versionId: number | null
  revision: number
  workflowKey: string
  name: string
  model: Model
}

export function makeStep(kind: StepKind, key: string): Step {
  const name = { Task: "Review record", Approval: "Manager approval", Delay: "Wait", Condition: "Check record", External: "Send record reference" }[kind]
  return {
    key, kind, name, role_id: 0, delay_minutes: kind === "Delay" ? 60 : 0,
    reject_to: kind === "Approval" || kind === "Condition" ? "end" : "",
    parallel_role_ids: [], escalate_after_minutes: 0, escalation_role_id: 0,
    condition_field: kind === "Condition" ? "state" : "", condition_op: kind === "Condition" ? "eq" : "",
    condition_value: "", condition_currency: "", mapped_fields: [],
  }
}

export function newDraft(): Draft {
  return {
    versionId: null, revision: 0, workflowKey: "", name: "", model: "purchase_order",
    layout: [], purchase_gate: null, sales_shortage: false, record_event: false, schedule: null, steps: [makeStep("Approval", "review")],
  }
}

export function readDesign(metadata: unknown, unfinished = false): Design | null {
  try {
    const raw = typeof metadata === "string" ? JSON.parse(metadata) : metadata
    const design = raw?.automation_v1
    if (!Array.isArray(design?.steps) || design.steps.length > 32 || !design.steps.every((s: Step) =>
      typeof s?.key === "string" && typeof s.name === "string" && ["Task", "Delay", "Approval", "Condition", "External"].includes(s.kind)
    )) return null
    const steps: Step[] = design.steps.map((s: Step) => ({ ...makeStep(s.kind, s.key), ...s }))
    if (steps.some(s => !Array.isArray(s.parallel_role_ids) || !s.parallel_role_ids.every(Number.isSafeInteger) ||
      !Array.isArray(s.mapped_fields) || !s.mapped_fields.every(field => typeof field === "string") ||
      ![s.condition_field, s.condition_op, s.condition_value, s.condition_currency, s.reject_to].every(field => typeof field === "string") ||
      ![s.role_id, s.delay_minutes, s.escalation_role_id, s.escalate_after_minutes].every(Number.isFinite))) return null
    if (design.purchase_gate && design.steps.length !== 1) return null
    if (design.schedule !== null && (typeof design.schedule?.cron !== "string" ||
      (design.schedule.timezone !== undefined && typeof design.schedule.timezone !== "string") ||
      !Number.isSafeInteger(design.schedule.subject_id) || design.schedule.subject_id < (unfinished ? -1 : 0))) return null
    if (design.purchase_gate != null && (!Number.isSafeInteger(design.purchase_gate.amount_minor) ||
      typeof design.purchase_gate.currency !== "string")) return null
    if (design.layout != null && (!Array.isArray(design.layout) || !design.layout.every((point: Design["layout"][number]) =>
      typeof point?.key === "string" && Number.isInteger(point.x) && Number.isInteger(point.y)))) return null
    return {
      schedule: design.schedule ? { ...design.schedule, timezone: design.schedule.timezone ?? "UTC" } : null,
      steps, layout: design.layout ?? [], record_event: design.record_event === true,
      purchase_gate: design.purchase_gate ?? null, sales_shortage: design.sales_shortage === true,
    }
  } catch {
    return null
  }
}

function positive(id: number) {
  return Number.isSafeInteger(id) && id > 0
}

export function workflowKey(draft: Draft) {
  return draft.workflowKey || draft.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")
}

export function triggerOf(draft: Design): Trigger {
  if (draft.purchase_gate) return "purchase_gate"
  if (draft.sales_shortage) return "sales_shortage"
  if (draft.record_event) return "record_event"
  return draft.schedule ? "schedule" : "manual"
}

export function changeTrigger(draft: Draft, trigger: Trigger, currency?: Currency): Partial<Draft> {
  const update: Partial<Draft> = { purchase_gate: null, sales_shortage: false, record_event: false, schedule: null }
  if (trigger === "purchase_gate" || trigger === "sales_shortage") {
    const gate = trigger === "purchase_gate"
    const step = makeStep(gate ? "Approval" : "Task", "review")
    if (!gate) step.name = "Review stock at the primary warehouse"
    return {
      ...update, layout: [], steps: [step], sales_shortage: !gate,
      model: gate ? "purchase_order" : "sale_order",
      purchase_gate: gate ? { currency: currency?.code ?? "", amount_minor: -1 } : null,
    }
  }
  if (draft.purchase_gate || draft.sales_shortage) update.layout = []
  if (trigger === "record_event") update.record_event = true
  if (trigger === "schedule") update.schedule = { cron: "0 9 * * 1-5", subject_id: -1, timezone: "UTC" }
  return update
}

export function remapModel(draft: Draft, model: Model): Partial<Draft> {
  const prior = amountField(draft.model)
  return {
    model,
    schedule: draft.schedule && { ...draft.schedule, subject_id: -1 },
    steps: draft.steps.map(step => ({
      ...step,
      condition_field: step.condition_field === prior ? amountField(model) : step.condition_field,
      condition_value: step.condition_field === "state" ? "" : step.condition_value,
      mapped_fields: step.mapped_fields.map(field => field === prior ? amountField(model) : field),
    })),
  }
}

export function designLayout(draft: Design, layout: NodeLayout) {
  const nodes = ["start", ...draft.steps.map(step => step.key), "end"]
  if (draft.purchase_gate) nodes.push("condition", "confirm")
  return nodes.flatMap(key => {
    const point = layout[key]
    return point ? [{ key, x: Math.round(point.x), y: Math.round(point.y) }] : []
  })
}

// Keep currency conversion in decimal digits. A floating-point multiplication
// could turn an exact threshold into the wrong number of minor units.
export function amountMinor(text: string, scale: number): number {
  if (!/^\d+(?:\.\d*)?$/.test(text) || !Number.isInteger(scale) || scale < 0 || scale > 18) return -1
  const [whole, cents = ""] = text.split(".")
  if (cents.length > scale) return -1
  const value = Number(whole + cents.padEnd(scale, "0"))
  return Number.isSafeInteger(value) ? value : -1
}

export function amountText(amountMinor: number, scale: number): string {
  if (amountMinor < 0 || !Number.isSafeInteger(amountMinor) || !Number.isInteger(scale) || scale < 0 || scale > 18) return ""
  const digits = String(amountMinor).padStart(scale + 1, "0")
  return scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits
}

export function needsApproval(gate: NonNullable<Design["purchase_gate"]>, amount: number, currency: string) {
  return currency !== gate.currency || amount > gate.amount_minor
}

// Numeric local cron. Keep field limits and day union semantics aligned with
// lumiere_policy_core::workflow_schedule, which checks every actual run.
function field(source: string, min: number, max: number) {
  const values = new Set<number>()
  for (const part of source.split(",")) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part)
    if (!match || (match[1] === "*" && match[2]) || (match[3] && match[1] !== "*" && !match[2])) return null
    const start = match[1] === "*" ? min : Number(match[1])
    const end = match[1] === "*" ? max : Number(match[2] ?? start)
    const stride = Number(match[3] ?? 1)
    if (start < min || end > max || start > end || stride < 1 || stride > max - min + 1) return null
    for (let i = start; i <= end; i += stride) values.add(i)
  }
  return [...values].sort((a, b) => a - b)
}

export function nextRuns(cron: string, now: Date, timezone = "UTC"): Date[] {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5 || cron.length > 128) return []
  const minutes = field(parts[0]!, 0, 59)
  const hours = field(parts[1]!, 0, 23)
  const days = field(parts[2]!, 1, 31)
  const months = field(parts[3]!, 1, 12)
  const weekdays = field(parts[4]!, 0, 6)
  if (!minutes || !hours || !days || !months || !weekdays) return []
  const union = !parts[2]!.startsWith("*") && !parts[4]!.startsWith("*")
  const clock = workflowClock(timezone)
  if (!clock || !Number.isFinite(now.getTime())) return []
  const localNow = clock(Math.floor(now.getTime() / 60_000) * 60_000)
  const cursor = new Date(localNow)
  cursor.setUTCHours(0, 0, 0, 0)
  const results: Date[] = []
  // Annual leap-day schedules can skip a century year. Iterate days, not minutes.
  for (let i = 0; i < 366 * 16; i++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (!months.includes(cursor.getUTCMonth() + 1)) continue
    const day = days.includes(cursor.getUTCDate())
    const weekday = weekdays.includes(cursor.getUTCDay())
    if (!(union ? day || weekday : day && weekday)) continue
    const resolve = localDayResolver(cursor.getTime(), clock)
    for (const hour of hours) for (const minute of minutes) {
      const label = cursor.getTime() + (hour * 60 + minute) * 60_000
      if (label <= localNow) continue
      const run = resolve(label)
      if (run !== null && run > now.getTime()) results.push(new Date(run))
      if (results.length === 3) return results
    }
  }
  return results
}

export function issue(draft: Draft): string | null {
  if (!draft.name.trim()) return "Name this workflow."
  if (new TextEncoder().encode(draft.name.trim()).length > 160) return "Shorten the workflow name."
  if (draft.layout.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 1_000_000 || Math.abs(p.y) > 1_000_000)) {
    return "Move the steps closer to the start or use Auto arrange."
  }
  if (!/^[\w.\-/:]{1,128}$/.test(workflowKey(draft))) return "Use a short workflow key with letters, numbers or underscores."
  if (!Object.hasOwn(models, draft.model)) return "Choose a supported ERP record type."
  if (draft.versionId !== null && (!positive(draft.versionId) || !positive(draft.revision))) return "Reload the draft to check its revision."
  if (draft.record_event && (draft.schedule || draft.sales_shortage || draft.purchase_gate || !eventLabels[draft.model])) {
    return "Choose a supported sales, purchase or customer invoice event."
  }
  if (draft.purchase_gate) {
    const { amount_minor, currency } = draft.purchase_gate
    if (draft.schedule || draft.sales_shortage || draft.model !== "purchase_order" ||
      draft.steps.length !== 1 || draft.steps[0]?.kind !== "Approval" || draft.steps[0].reject_to !== "end") {
      return "Purchase confirmation requires one approval and no other steps."
    }
    if (!/^[A-Z]{3}$/.test(currency)) return "Select the threshold currency."
    if (!Number.isSafeInteger(amount_minor) || amount_minor < 0) return "Enter a valid order threshold."
  }
  if (draft.sales_shortage && (draft.schedule || draft.model !== "sale_order" ||
    draft.steps.length !== 1 || draft.steps[0]?.kind !== "Task")) return "Stock checks require one sales follow-up task."
  if (draft.schedule) {
    const overdue = draft.model === "account_move" && draft.schedule.subject_id === 0
    if (!overdue && !positive(draft.schedule.subject_id)) return "Select the record to review on schedule."
    if (!nextRuns(draft.schedule.cron, new Date(), draft.schedule.timezone).length) return "Check the time zone, cron fields and calendar dates."
  }
  if (!draft.steps.length || draft.steps.length > 32) return "Add between 1 and 32 steps."
  const keys = new Set(["start", "end", "condition", "confirm"])
  for (const [i, step] of draft.steps.entries()) {
    if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(step.key) || keys.has(step.key)) return "Invalid or duplicate step. Reload the draft."
    keys.add(step.key)
    if (!step.name.trim()) return `Name step ${i + 1}.`
    if (new TextEncoder().encode(step.name.trim()).length > 160) return `Shorten the name of step ${i + 1}.`
    const problem = stepIssue(draft, step)
    if (problem) return problem
    if ((step.kind === "Approval" || step.kind === "Condition") && step.reject_to !== "end" && !draft.steps.slice(i + 1).some(s => s.key === step.reject_to)) {
      return `Choose a later ${step.kind === "Condition" ? "false branch" : "rejection step"} for “${step.name}” or finish the workflow.`
    }
  }
  return null
}

function stepIssue(draft: Draft, step: Step): string | null {
  const human = step.kind === "Approval" || step.kind === "Task"
  const standalone = !draft.purchase_gate && !draft.sales_shortage
  if ((!human && step.role_id !== 0) || (step.kind !== "Delay" && step.delay_minutes !== 0)
    || (!["Condition", "Approval"].includes(step.kind) && step.reject_to)) return "Check the selected step and its connections."
  if (step.kind !== "Condition" && (step.condition_field || step.condition_op || step.condition_value || step.condition_currency)) return "Only conditions can compare fields."
  if (human && !positive(step.role_id)) return `Choose a role for “${step.name}”.`
  if (step.kind === "Delay" && (!positive(step.delay_minutes) || step.delay_minutes > 525600)) {
    return "Use a delay of 1 to 525,600 whole minutes."
  }
  if (step.parallel_role_ids.length) {
    const roles = [step.role_id, ...step.parallel_role_ids]
    if (!standalone || step.kind !== "Task" || roles.length > 4 || !roles.every(positive) || new Set(roles).size !== roles.length) {
      return `Choose up to four distinct roles for “${step.name}”.`
    }
  }
  if (step.escalate_after_minutes !== 0 || step.escalation_role_id !== 0) {
    if (!standalone || !human) return "Only tasks and approvals can escalate."
    if (!positive(step.escalate_after_minutes) || step.escalate_after_minutes > 525600) return "Enter an escalation time of 1 to 525,600 whole minutes."
    if (!positive(step.escalation_role_id) || [step.role_id, ...step.parallel_role_ids].includes(step.escalation_role_id)) return "Choose another role for escalation."
  }
  if (step.kind === "Condition") {
    if (step.condition_field === "state") {
      if (step.condition_currency || !["eq", "ne"].includes(step.condition_op) || !Object.hasOwn(stateLabels[draft.model], step.condition_value)) {
        return `Choose a record status for “${step.name}”.`
      }
    } else if (step.condition_field !== amountField(draft.model) || !Object.hasOwn(operators, step.condition_op)
      || !/^[A-Z]{3}$/.test(step.condition_currency) || !/^\d+$/.test(step.condition_value)
      || !Number.isSafeInteger(Number(step.condition_value))) return `Choose a currency and amount for “${step.name}”.`
  }
  if ((step.kind !== "External" && step.mapped_fields.length) || step.mapped_fields.some(field =>
    !["state", amountField(draft.model)].includes(field)) || new Set(step.mapped_fields).size !== step.mapped_fields.length) {
    return "Choose supported fields for this record type."
  }
  return null
}

export function conditionMatches(step: Step, record: { state: string; amountMinor: number; currency: string }) {
  if (step.condition_field === "state") return step.condition_op === "eq"
    ? record.state === step.condition_value : record.state !== step.condition_value
  if (record.currency !== step.condition_currency) return false
  const actual = record.amountMinor
  const expected = Number(step.condition_value)
  return ({ eq: actual === expected, ne: actual !== expected, gt: actual > expected,
    gte: actual >= expected, lt: actual < expected, lte: actual <= expected })[step.condition_op] ?? false
}

export function designCommand(companyId: number, draft: Draft) {
  const error = issue(draft)
  if (error || !positive(companyId)) throw new Error(error ?? "Select an operating company.")
  return {
    companyId,
    workflowVersionId: draft.versionId,
    expectedRevision: draft.revision,
    params: {
      workflow_key: workflowKey(draft),
      model: draft.model,
      name: draft.name.trim(),
      design: {
        layout: designLayout(draft, Object.fromEntries(draft.layout.map(({ key, x, y }) => [key, { x, y }]))),
        purchase_gate: draft.purchase_gate ? { some: draft.purchase_gate } : { none: [] },
        sales_shortage: draft.sales_shortage,
        record_event: draft.record_event,
        steps: draft.steps.map(step => ({
          ...step, name: step.name.trim(), kind: { [step.kind.toLowerCase()]: [] },
        })),
        schedule: draft.schedule ? { some: { ...draft.schedule, cron: draft.schedule.cron.trim() } } : { none: [] },
      },
    },
  }
}

export function previewNext(steps: Step[], index: number, reject: boolean) {
  const current = steps[index]
  if (!reject || (current?.kind !== "Approval" && current?.kind !== "Condition")) return index + 1
  const destination = steps.findIndex(step => step.key === current.reject_to)
  return destination > index ? destination : steps.length
}

// A stale or concurrent edit can produce the same revision. Compare each
// persisted value, including routing and layout, before opening Publish.
export function matchesSavedDesign(draft: Draft, metadata: unknown) {
  const saved = readDesign(metadata)
  if (!saved || saved.record_event !== draft.record_event || saved.steps.length !== draft.steps.length || saved.sales_shortage !== draft.sales_shortage ||
    saved.purchase_gate?.currency !== draft.purchase_gate?.currency ||
    saved.purchase_gate?.amount_minor !== draft.purchase_gate?.amount_minor ||
    saved.schedule?.timezone !== draft.schedule?.timezone ||
    saved.schedule?.subject_id !== draft.schedule?.subject_id || saved.schedule?.cron !== draft.schedule?.cron.trim()) return false
  const layout = designLayout(draft, Object.fromEntries(draft.layout.map(({ key, x, y }) => [key, { x, y }])))
  return saved.layout.length === layout.length && saved.layout.every((point, i) =>
    point.key === layout[i]?.key && point.x === layout[i]?.x && point.y === layout[i]?.y)
    && saved.steps.every((step, i) => {
      const expected = draft.steps[i]!
      return step.key === expected.key && step.name === expected.name.trim() && step.kind === expected.kind &&
        step.role_id === expected.role_id && step.delay_minutes === expected.delay_minutes && step.reject_to === expected.reject_to &&
        step.escalate_after_minutes === expected.escalate_after_minutes && step.escalation_role_id === expected.escalation_role_id &&
        step.condition_field === expected.condition_field && step.condition_op === expected.condition_op &&
        step.condition_value === expected.condition_value && step.condition_currency === expected.condition_currency &&
        JSON.stringify(step.parallel_role_ids) === JSON.stringify(expected.parallel_role_ids) &&
        JSON.stringify(step.mapped_fields) === JSON.stringify(expected.mapped_fields)
    })
}
