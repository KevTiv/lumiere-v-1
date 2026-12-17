import { firstNonNullKey, toSnakeCase } from "@lumiere/erp-shared/row-values"
import { isoToDate, stdbTimestampToDate } from "@lumiere/erp-shared/timestamp-values"
import { instanceStateTag } from "../../../lib/workflow-enum"
import type { Design, Step } from "./workflow-design"
import type { CompanyScope, WireInteger, WorkflowInstanceRow } from "./workflow-read-rows"

// The graph hooks expose raw version keys. Validate them against the run
// before using node names or inferring the outcome from an edge.
type ExecutionScope = CompanyScope & {
  workflowVersionId?: unknown
  workflow_version_id?: unknown
}

type ExecutionNode = ExecutionScope & {
  nodeKey?: unknown
  node_key?: unknown
  name?: unknown
}

type ExecutionEdge = ExecutionScope & {
  fromNodeKey?: unknown
  from_node_key?: unknown
  toNodeKey?: unknown
  to_node_key?: unknown
  signalKey?: unknown
  signal_key?: unknown
}

type OptionalValue<T> = T | { some: T } | null

type DecisionEvent = ExecutionScope & {
  instanceId?: WireInteger
  instance_id?: WireInteger
  priorRevision?: WireInteger
  prior_revision?: WireInteger
  nextRevision?: WireInteger
  next_revision?: WireInteger
  priorNodeKey?: OptionalValue<string>
  prior_node_key?: OptionalValue<string>
  nextNodeKey?: OptionalValue<string>
  next_node_key?: OptionalValue<string>
  commandKindTag?: string
  command_kind_tag?: string
  commandKind?: unknown
  command_kind?: unknown
  authorizationOutcome?: unknown
  authorization_outcome?: unknown
  conditionResult?: OptionalValue<boolean>
  condition_result?: OptionalValue<boolean>
  actionKey?: OptionalValue<string>
  action_key?: OptionalValue<string>
  hasDomainReceipt?: boolean
  has_domain_receipt?: boolean
  domainReceipt?: OptionalValue<string>
  domain_receipt?: OptionalValue<string>
  recordedAt?: unknown
  recorded_at?: unknown
}

export interface ExecutionInput {
  design: Design
  instance: WorkflowInstanceRow
  events: readonly DecisionEvent[]
  nodes: readonly ExecutionNode[]
  edges: readonly ExecutionEdge[]
}

function field<T extends ExecutionScope>(row: T, name: keyof T & string) {
  const value = firstNonNullKey(row, name, toSnakeCase(name))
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
function humanOutcome(design: Design, edges: readonly ExecutionEdge[], from: string, to: string) {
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

function commandOf(event: DecisionEvent) {
  return tag(field(event, "commandKindTag") ?? field(event, "commandKind"))
}

function hasReceipt(event: DecisionEvent) {
  const flag = field(event, "hasDomainReceipt")
  return typeof flag === "boolean" ? flag : !!key(field(event, "domainReceipt")).trim()
}

function summary(event: DecisionEvent, design: Design, edges: readonly ExecutionEdge[], from: string, to: string, role?: Step) {
  if (tag(field(event, "authorizationOutcome")) === "Denied") return "Permission denied"
  const command = commandOf(event)
  const step = design.steps.find(s => s.key === from)
  // A transition into a fork is recorded as Branch, including the result of
  // the preceding decision, delay or action on each child.
  if (command === "Branch" || command === "Signal") {
    const result = field(event, "conditionResult")
    if (typeof result === "boolean") return result ? "Condition matched" : "Condition did not match"
    if (step?.kind === "Condition") {
      const next = design.steps[design.steps.indexOf(step) + 1]?.key ?? "end"
      if (next !== step.reject_to && (to === next || to === step.reject_to)) {
        return to === next ? "Condition matched" : "Condition did not match"
      }
      return "Condition checked"
    }
  }
  if (command === "ActionResult" || command === "Branch") {
    const action = field(event, "actionKey")
    if (hasReceipt(event) && action === "confirm_purchase_order") return "Purchase order confirmed"
    if (hasReceipt(event) && action === "workflow.record_reference") return "Webhook delivered"
    if (command === "ActionResult" || action) return "Action result recorded"
  }
  switch (command) {
    case "Start": return "Run started"
    case "Timer": return from === to && step?.escalate_after_minutes ? "Task escalated" : "Delay elapsed"
    case "Cancel": return "Run cancelled"
    case "Migration": return "Version changed"
    case "Signal": return "Route selected"
    case "HumanDecision": return role ? "Task completed" : humanOutcome(design, edges, from, to)
    case "Branch":
      if (role) return "All parallel tasks completed"
      if (step?.kind === "Delay") return "Delay elapsed"
      if (step?.kind === "Approval" || step?.kind === "Task") return humanOutcome(design, edges, from, to)
      return design.steps.some(s => s.key === to && s.parallel_role_ids.length)
        ? "Parallel tasks started" : "Route selected"
    default: return "Transition recorded"
  }
}

// All children of a single fork share a revision. A missing child, duplicate
// destination or conflicting outcome is incomplete history, not a full fork.
function completeFork(rows: DecisionEvent[], roles: Map<string, Step>) {
  const first = rows[0]
  const destinations = rows.map(row => key(field(row, "nextNodeKey")))
  const step = roles.get(destinations[0])
  if (!step || rows.length !== step.parallel_role_ids.length + 1 || new Set(destinations).size !== rows.length) return
  if (rows.every((row, i) => commandOf(row) === "Branch" && roles.get(destinations[i]) === step &&
    field(row, "priorNodeKey") === field(first, "priorNodeKey") &&
    revisionNumber(field(row, "priorRevision")) === revisionNumber(field(first, "priorRevision")) &&
    field(row, "conditionResult") === field(first, "conditionResult") &&
    field(row, "actionKey") === field(first, "actionKey") && hasReceipt(row) === hasReceipt(first) &&
    tag(field(row, "authorizationOutcome")) === tag(field(first, "authorizationOutcome")))) return step
}

export function executionTrace({ design, instance, events, nodes, edges }: ExecutionInput) {
  const scope = (row: ExecutionScope) => (["organizationId", "companyId", "workflowVersionId"] as const)
    .every(name => sameId(field(instance, name), field(row, name)))
  const names = new Map<string, string>([["start", "Start"], ["end", "Finish"]])
  const roles = new Map<string, Step>()
  for (const step of design.steps) {
    names.set(step.key, step.name)
    if (step.parallel_role_ids.length) {
      names.set(`${step.key}:join`, "Wait for all tasks")
      for (let i = 0; i <= step.parallel_role_ids.length; i++) roles.set(`${step.key}:role:${i}`, step)
    }
  }
  for (const node of nodes) {
    const id = key(field(node, "nodeKey"))
    if (scope(node) && id && key(node.name)) names.set(id, key(node.name))
  }
  for (const [id, step] of roles) {
    const position = Number(id.split(":").at(-1)) + 1
    names.set(id, `${names.get(id) || step.name} · Task ${position} of ${step.parallel_role_ids.length + 1}`)
  }
  const graph = edges.filter(scope)
  const ordered = events
    .filter(row => scope(row) && sameId(field(row, "instanceId"), instance.id))
    .sort((a, b) => revisionNumber(field(a, "nextRevision")) - revisionNumber(field(b, "nextRevision")))
  const revision = revisionNumber(instance.revision)
  const state = instanceStateTag(instance.state) || instanceStateTag(instance.stateTag)
  const active = revisionNumber(field(instance, "activeTokenCount"))
  const groups = new Map<number, DecisionEvent[]>()
  for (const event of ordered) {
    const next = revisionNumber(field(event, "nextRevision"))
    if (!groups.has(next)) groups.set(next, [])
    groups.get(next)!.push(event)
  }
  let previous = 0
  let partial = !ordered.length
  let waiting: { name: string; status: string } | null = null
  const entries = []
  for (const [next, rows] of groups) {
    const fork = completeFork(rows, roles)
    const ambiguous = !fork && (rows.length !== 1 || roles.has(key(field(rows[0], "nextNodeKey"))))
    for (const event of fork ? [rows[0]] : rows) {
      const from = key(field(event, "priorNodeKey"))
      const to = fork?.key ?? key(field(event, "nextNodeKey"))
      const prior = revisionNumber(field(event, "priorRevision"))
      const command = commandOf(event)
      const gap = previous !== prior || next !== prior + 1
      if (ambiguous || gap || (previous === 0 && command !== "Start") || (to && !names.has(to)) || (from && !names.has(from))) {
        partial = true
      }
      const role = roles.get(from)
      const label = summary(event, design, graph, from, to, role)
      entries.push({
        from: from === to ? undefined : names.get(from),
        to: fork ? `${fork.name} · ${rows.length} parallel tasks` : names.get(to), gap,
        summary: label,
        at: time(field(event, "recordedAt")) ?? (command === "Start" ? time(field(instance, "startedAt")) : null),
      })
      if (ambiguous || next !== revision || next < 1 || state !== "Active" || label === "Permission denied") continue
      const joining = role && command === "HumanDecision" && (!to || to === `${role.key}:join`) ? role : undefined
      const step = design.steps.find(s => s.key === to)
      if ((fork && active === rows.length) || (joining && active > 0 && active <= joining.parallel_role_ids.length)) {
        waiting = { name: (fork ?? joining)!.name, status: `Awaiting ${active} parallel task${active === 1 ? "" : "s"}` }
      } else if (step && !step.parallel_role_ids.length && active === 1) {
        waiting = {
          name: step.name,
          status: {
            Task: "Awaiting completion", Delay: "Waiting for timer", Approval: "Awaiting approval",
            Condition: "Checking condition", External: "Awaiting webhook delivery",
          }[step.kind],
        }
      }
    }
    previous = next
  }
  return { entries, partial: partial || previous !== revision, waiting }
}
