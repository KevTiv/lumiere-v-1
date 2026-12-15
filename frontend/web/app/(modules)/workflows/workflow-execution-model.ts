import { isoToDate, stdbTimestampToDate } from "@lumiere/erp-shared/timestamp-values"
import { instanceStateTag } from "../../../lib/workflow-enum"
import type { Design } from "./workflow-design"

type Row = Record<string, unknown>
export interface ExecutionInput {
  design: Design
  instance: Row
  events: readonly Row[]
  nodes: readonly Row[]
  edges: readonly Row[]
}

function field(row: Row, name: string) {
  const value = row[name] ?? row[name.replace(/[A-Z]/g, c => "_" + c.toLowerCase())]
  return value && typeof value === "object" && "some" in value ? value.some : value
}

function key(value: unknown) {
  return typeof value === "string" ? value : ""
}

function tag(value: unknown) {
  if (value && typeof value === "object") {
    return "tag" in value ? key(value.tag) : Object.keys(value)[0] ?? ""
  }
  return key(value)
}

function time(value: unknown) {
  return typeof value === "string" ? isoToDate(value) : stdbTimestampToDate(value)
}

function revisionNumber(value: unknown) {
  const result = Number(value)
  return value != null && value !== "" && Number.isSafeInteger(result) && result >= 0 ? result : -1
}

function sameId(left: unknown, right: unknown) {
  return /^\d+$/.test(String(left)) && String(left) === String(right)
}

// Decision events contain the selected destination but not the human's choice.
// Approval and rejection may lead to the same step, including the same Finish.
function humanOutcome(design: Design, edges: readonly Row[], from: string, to: string) {
  const step = design.steps.find(s => s.key === from)
  const routes = edges.filter(e => field(e, "fromNodeKey") === from)
  const matching = routes.filter(e => field(e, "toNodeKey") === to)
  if (matching.length !== 1) return "Decision recorded"
  const signal = field(matching[0], "signalKey")
  if (step?.kind === "Task" && signal === "completed") return "Task completed"
  if (step?.kind === "Approval" && routes.length === 2) {
    if (signal === "approved" && routes.some(e => field(e, "signalKey") === "rejected")) return "Approved"
    if (signal === "rejected" && routes.some(e => field(e, "signalKey") === "approved")) return "Rejected"
  }
  return "Decision recorded"
}

function summary(command: string, event: Row, design: Design, edges: readonly Row[], from: string, to: string) {
  if (tag(field(event, "authorizationOutcome")) === "Denied") return "Permission denied"
  switch (command) {
    case "Start": return "Run started"
    case "Timer": return "Delay elapsed"
    case "Cancel": return "Run cancelled"
    case "Migration": return "Version changed"
    case "Signal": return "Route selected"
    case "HumanDecision": return humanOutcome(design, edges, from, to)
    case "ActionResult":
      return field(event, "actionKey") === "confirm_purchase_order" && key(field(event, "domainReceipt"))
        ? "Purchase order confirmed" : "Action result recorded"
    default: return "Transition recorded"
  }
}

export function executionTrace({ design, instance, events, nodes, edges }: ExecutionInput) {
  const scope = (row: Row) => ["organizationId", "companyId", "workflowVersionId"]
    .every(name => sameId(field(instance, name), field(row, name)))
  const names = new Map<string, string>([["start", "Start"], ["end", "Finish"]])
  for (const step of design.steps) names.set(step.key, step.name)
  for (const node of nodes) {
    const id = key(field(node, "nodeKey"))
    if (scope(node) && id && key(node.name)) names.set(id, key(node.name))
  }
  const graph = edges.filter(scope)
  const ordered = events
    .filter(row => scope(row) && sameId(field(row, "instanceId"), instance.id))
    .sort((a, b) => revisionNumber(field(a, "nextRevision")) - revisionNumber(field(b, "nextRevision")))
  const revision = revisionNumber(instance.revision)
  let previous = 0
  let partial = !ordered.length
  const entries = ordered.map(event => {
    const from = key(field(event, "priorNodeKey"))
    const to = key(field(event, "nextNodeKey"))
    const prior = revisionNumber(field(event, "priorRevision"))
    const next = revisionNumber(field(event, "nextRevision"))
    const command = tag(event.commandKindTag ?? field(event, "commandKind"))
    const gap = previous !== prior || next !== prior + 1
    if (gap || (previous === 0 && command !== "Start") || (to && !names.has(to)) || (from && !names.has(from))) {
      partial = true
    }
    previous = next
    return {
      from: names.get(from), to: names.get(to), gap,
      summary: summary(command, event, design, graph, from, to),
      at: time(field(event, "recordedAt")) ?? (command === "Start" ? time(field(instance, "startedAt")) : null),
    }
  })
  const latest = ordered[ordered.length - 1]
  const current = revision > 0 && previous === revision && !!latest
    && (ordered.length === 1 || revisionNumber(field(ordered[ordered.length - 2], "nextRevision")) !== revision)
  const state = instanceStateTag(instance.state) || instanceStateTag(instance.stateTag)
  const step = current && state === "Active" && field(instance, "activeTokenCount")?.toString() === "1"
    && tag(field(latest, "authorizationOutcome")) !== "Denied"
    ? design.steps.find(s => s.key === field(latest, "nextNodeKey")) : undefined
  const waiting = step ? {
    name: step.name,
    status: { Task: "Awaiting completion", Delay: "Waiting for timer", Approval: "Awaiting approval" }[step.kind],
  } : null
  return { entries, partial: partial || !current, waiting }
}
