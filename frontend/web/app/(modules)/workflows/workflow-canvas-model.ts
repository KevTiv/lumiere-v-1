import {
  amountText, eventLabels, models, operators, stateLabels,
  type Currency, type Draft, type Model, type NodeLayout, type Step, type StepKind,
} from "./workflow-design"

export const cardWidth = 224
export const cardHeight = 80
const column = cardWidth + 96

type Port = "next" | "reject" | "bypass"
export interface Card {
  id: string
  kind: StepKind | "Trigger" | "Schedule" | "Confirm" | "Finish"
  title: string
  detail: string
  parallel?: string[]
  position: { x: number; y: number }
}
interface Link {
  source: string
  target: string
  port: Port
}

// A connection edits the same ordered success path as the step inspector.
// Moving the destination next to the source keeps every step reachable.
export function reconnectSteps(steps: Step[], source: string, port: string | null | undefined, target: string): Step[] | null {
  const from = steps.find(s => s.key === source)
  const to = steps.find(s => s.key === target)
  if (source === target || (!from && source !== "start") || (!to && target !== "end")) return null

  if (port === "reject") {
    if ((from?.kind !== "Approval" && from?.kind !== "Condition") || (to && steps.indexOf(to) <= steps.indexOf(from))) return null
    return steps.map(s => s === from ? { ...s, reject_to: target } : s)
  }
  if (port !== "next" || (!to && !from)) return null
  const result = steps.filter(s => s !== (to ?? from))
  if (to) result.splice(from ? result.indexOf(from) + 1 : 0, 0, to)
  else if (from) result.push(from)
  // Preserve all forward-only rejection and condition branches on the new path.
  if (result.some((s, i) => (s.kind === "Approval" || s.kind === "Condition") && s.reject_to !== "end" &&
    !result.slice(i + 1).some(later => later.key === s.reject_to))) return null
  return result
}

function conditionText(step: Step, model: Model, currencies: Currency[]) {
  const operation = operators[step.condition_op]?.toLowerCase()
  if (!operation || !step.condition_value) return "Set a condition"
  if (step.condition_field === "state") {
    return `Status ${operation} ${stateLabels[model][step.condition_value] ?? step.condition_value}`
  }
  const scale = currencies.find(c => c.code === step.condition_currency)?.scale
  const amount = scale === undefined ? "" : amountText(Number(step.condition_value), scale)
  return amount ? `Amount ${operation} ${step.condition_currency} ${amount}` : "Check threshold currency"
}

export function canvasGraph(
  draft: Draft, roles: { id: string; name: string }[], layout: NodeLayout, currencyScale: number, currencies: Currency[] = [],
) {
  const { steps, schedule, purchase_gate: gate } = draft
  const cards: Card[] = []
  const links: Link[] = []
  function card(id: string, kind: Card["kind"], title: string, detail: string, x: number, y = 0) {
    // When inserting a new step, reserve space for all manually placed cards.
    const pinned = Object.hasOwn(layout, id) && layout[id]
    if (!pinned) {
      const occupied = [...Object.values(layout), ...cards.map(c => c.position)]
      while (occupied.some(p => Math.abs(p.x - x) < cardWidth + 16 && Math.abs(p.y - y) < cardHeight + 16)) {
        y += cardHeight + 72
      }
    }
    const node: Card = { id, kind, title, detail, position: pinned || { x, y } }
    cards.push(node)
    return node
  }
  function link(source: string, target: string, port: Port = "next") {
    links.push({ source, target, port })
  }

  if (gate) {
    card("start", "Trigger", "Purchase order", "Confirmation requested", 0)
    const threshold = amountText(gate.amount_minor, currencyScale)
    card("condition", "Condition", "Needs approval?", threshold && gate.currency
      ? `Over ${gate.currency} ${threshold} or other currency` : "Set a threshold", column)
    link("start", "condition")
    if (steps[0]) link("condition", steps[0].key)
    link("condition", "confirm", "bypass")
    link("confirm", "end")
  } else {
    if (draft.sales_shortage) {
      card("start", "Trigger", "Sales order confirmed", "Primary warehouse shortfall", 0)
    } else if (draft.record_event) {
      card("start", "Trigger", eventLabels[draft.model] ?? "Record event", models[draft.model].label, 0)
    } else if (schedule) {
      card("start", "Schedule", schedule.subject_id === 0 ? "Overdue invoices" : "Schedule", `${schedule.cron} · ${schedule.timezone}`, 0)
    } else {
      card("start", "Trigger", "Manual start", models[draft.model].label, 0)
    }
    link("start", steps[0]?.key ?? "end")
  }
  const roleName = (id: number) => roles.find(r => r.id === String(id))?.name ?? (id ? "Role #" + id : "Choose role")
  for (const [i, step] of steps.entries()) {
    let detail: string
    if (step.kind === "Delay") detail = `${step.delay_minutes} min`
    else if (step.kind === "Condition") detail = conditionText(step, draft.model, currencies)
    else if (step.kind === "External") {
      const fields = step.mapped_fields.map(field => field === "state" ? "status" : "amount")
      detail = ["Record reference", ...fields].join(" + ")
    } else {
      detail = step.parallel_role_ids.length ? `${step.parallel_role_ids.length + 1} roles in parallel`
        : `${step.kind} · ${roleName(step.role_id)}`
      if (step.escalate_after_minutes) detail += ` · Escalate in ${step.escalate_after_minutes} min`
    }
    const node = card(step.key, step.kind, step.name || "Untitled step", detail, (gate ? 2 : i + 1) * column)
    if (step.parallel_role_ids.length) node.parallel = [step.role_id, ...step.parallel_role_ids].map(roleName)
    link(step.key, gate ? "confirm" : steps[i + 1]?.key ?? "end")
    if ((step.kind === "Approval" || step.kind === "Condition") && (step.reject_to === "end" || steps.slice(i + 1).some(s => s.key === step.reject_to))) {
      link(step.key, step.reject_to, "reject")
    }
  }
  if (gate) card("confirm", "Confirm", "Confirm order", "Purchasing", column, 232)
  card("end", "Finish", "Finish", "Close this run", (gate ? 2 : steps.length + 1) * column, gate ? 232 : 0)
  return { cards, links }
}
