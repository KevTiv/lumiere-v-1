import { z } from "zod"
import {
  isBuilderModel,
  type BuilderDraft,
  type BuilderEdge,
  type BuilderNode,
  type BuilderRevision,
} from "@lumiere/query-hooks/hooks/workflow-builder"

// State codes follow the server-produced snapshot, independent of translated labels.
export const modelStates: Record<BuilderDraft["model"], readonly string[]> = {
  sale_order: ["Draft", "Sent", "ToApprove", "Sale", "Done", "Cancelled"],
  purchase_order: ["Draft", "Sent", "ToApprove", "Purchase", "Done", "Cancelled"],
  account_move: ["Draft", "Posted", "Cancelled"],
  account_payment: ["NotPaid", "Paid", "Partial", "Reversed", "InvoicingLegacy"],
  stock_picking: ["draft", "confirmed", "assigned", "done", "cancel"],
}

export const templates = ["signal", "wait", "state", "waitState"] as const
export type Template = (typeof templates)[number]

export function templateLabel(template: Template, label: (key: string) => string) {
  return template === "waitState" ? [label("Timer"), label("state")].join(" → ") : label(template)
}
export type NodeKind = BuilderNode["kind"]
export type TranslateStep = (kind: NodeKind) => string
const stableKey = /^[a-zA-Z0-9._:/-]{1,128}$/
const unit = z.tuple([])
const none = z.object({ none: unit }).strict()
const branch = z.object({ None: unit }).strict()
const condition = z.object({
  some: z.object({
    instructions: z.tuple([
      z.object({ LoadField: z.literal("state") }),
      z.object({ PushValue: z.object({ Code: z.string().regex(stableKey) }) }),
      z.object({ Compare: z.object({ Equal: unit }) }),
    ]),
  }),
})
const notification = z.object({
  some: z.object({
    action_key: z.literal("workflow.notify_starter"),
    input_schema_version: z.literal(1),
    input: unit,
  }),
})
const timer = z.object({
  some: z.object({
    kind: z.object({ Delay: unit }),
    delay_seconds: z.number().int().positive().max(31_536_000),
    calendar_key: none,
  }),
})

// Only support lossless edits. Unsupported task policies or condition programs
// must stay in the version viewer even if a draft carries old builder metadata.
const detailSchema = z.object({
  companyId: z.string(),
  versionId: z.string(),
  revision: z.string(),
  version: z.object({
    workflow_id: z.union([z.number().int().safe(), z.string()]),
    status: z.object({ Draft: unit }),
    trigger: z.object({ Manual: unit }),
    schema_version: z.literal(1),
    name: z.string(),
    metadata: z.object({ some: z.string() }),
    snapshot_fields: z.union([
      unit,
      z.tuple([
        z.object({
          field_key: z.literal("state"),
          value_type: z.object({ Code: unit }),
          nullable: z.literal(false),
        }),
      ]),
    ]),
  }),
  nodes: z
    .array(
      z.object({
        node_key: z.string(),
        name: z.string(),
        kind: z.union([
          z.object({ Start: unit }),
          z.object({ End: unit }),
          z.object({ Decision: unit }),
          z.object({ Action: unit }),
          z.object({ Timer: unit }),
        ]),
        sequence: z.number().int(),
        split_kind: branch,
        join_kind: branch,
        metadata: none,
        action: z.union([none, notification]),
        task_policy: none,
        retry_policy: none,
        subflow: none,
        timer_policy: z.union([none, timer]),
      }),
    )
    .min(2)
    .max(64),
  edges: z
    .array(
      z.object({
        edge_key: z.string(),
        from_node_key: z.string(),
        to_node_key: z.string(),
        sequence: z.number().int(),
        signal_key: z.union([none, z.object({ some: z.string() })]),
        condition: z.union([none, condition]),
        metadata: none,
      }),
    )
    .max(128),
})

export function decodeDraft(raw: unknown, ref: BuilderRevision, company: number): BuilderDraft {
  const { companyId, versionId, revision, version, nodes, edges } = detailSchema.parse(raw)
  const marker = JSON.parse(version.metadata.some)
  if (
    companyId !== String(company) ||
    versionId !== ref.versionId ||
    revision !== ref.revision ||
    String(version.workflow_id) !== ref.workflowId ||
    marker?.builder_version !== 1 ||
    String(marker.builder_revision) !== revision ||
    ![undefined, "automatic_v1"].includes(marker.execution_mode)
  ) {
    throw new Error("Unsupported workflow revision")
  }
  if (nodes.some((n) => "Action" in n.kind !== "some" in n.action)) throw new Error("Missing step action")
  const draft: BuilderDraft = {
    workflowKey: ref.workflowKey,
    name: version.name,
    model: ref.model,
    automatic: marker.execution_mode === "automatic_v1",
    nodes: nodes
      .sort((a, b) => a.sequence - b.sequence)
      .map((n) => ({
        key: n.node_key,
        name: n.name,
        kind:
          "Start" in n.kind
            ? "Start"
            : "End" in n.kind
              ? "End"
              : "Timer" in n.kind
                ? "Timer"
                : "Action" in n.kind
                  ? "Action"
                  : "Decision",
        delaySeconds: "some" in n.timer_policy ? n.timer_policy.some.delay_seconds : 0,
      })),
    edges: edges
      .sort((a, b) => a.sequence - b.sequence)
      .map((e) => ({
        key: e.edge_key,
        source: e.from_node_key,
        target: e.to_node_key,
        signal: "some" in e.signal_key ? e.signal_key.some : "",
        state: "some" in e.condition ? e.condition.some.instructions[1].PushValue.Code : "",
      })),
  }
  if (draft.edges.some((e) => e.state) !== !!version.snapshot_fields.length || validateDraft(draft))
    throw new Error("Invalid workflow draft")
  return draft
}

export function newStep(kind: NodeKind, key: string, label: TranslateStep): BuilderNode {
  return { key, name: label(kind), kind, delaySeconds: kind === "Timer" ? 3600 : 0 }
}

export function templateDraft(
  template: Template,
  key: string,
  label: TranslateStep,
  query?: Pick<URLSearchParams, "get">,
): BuilderDraft {
  const rawModel = query?.get("model")
  const delay = Number(query?.get("delaySeconds"))
  const model = isBuilderModel(rawModel) ? rawModel : "purchase_order"
  const state = query?.get("state")
  const automatic = template !== "signal"
  const boundedDelay = Number.isInteger(delay) && delay > 0 && delay <= 31_536_000
  const middle = newStep(template === "wait" ? "Timer" : "Decision", "check", label)
  if (template === "wait" && boundedDelay) middle.delaySeconds = delay
  const nodes = [newStep("Start", "start", label), middle, newStep("End", "done", label)]
  const edges: BuilderEdge[] = [
    { key: "begin", source: "start", target: "check", signal: automatic ? "" : "begin", state: "" },
    { key: "finish", source: "check", target: "done", signal: automatic ? "" : "finish", state: "" },
  ]
  if (template === "state" || template === "waitState") {
    nodes.splice(2, 0, newStep("Action", "match", label))
    edges.push({ key: "notified", source: "match", target: "done", signal: "", state: "" })
    edges.splice(1, 0, {
      key: "match-state",
      source: "check",
      target: "match",
      signal: "",
      state: state && modelStates[model].includes(state) ? state : modelStates[model][0]!,
    })
  }
  if (template === "waitState") {
    const timer = newStep("Timer", "delay", label)
    if (boundedDelay) timer.delaySeconds = delay
    nodes.splice(1, 0, timer)
    edges[0]!.target = timer.key
    edges.splice(1, 0, { key: "elapsed", source: timer.key, target: middle.key, signal: "", state: "" })
  }
  return { workflowKey: key, name: "", model, automatic, nodes, edges }
}

export interface DraftProblem {
  reason: "title" | "limit" | "step" | "delay" | "connection" | "signal" | "branch" | "missing" | "state"
  node?: string
}

export function connectionAllowed(draft: BuilderDraft, source: string, target: string) {
  const from = draft.nodes.find((n) => n.key === source)
  const to = draft.nodes.find((n) => n.key === target)
  if (!from || !to || from.kind === "End" || to.kind === "Start") return false
  const reachable = new Set([target])
  for (const key of reachable) {
    if (key === source) return false
    for (const edge of draft.edges) if (edge.source === key) reachable.add(edge.target)
  }
  return true
}

export function validateDraft(draft: BuilderDraft): DraftProblem | null {
  const { nodes, edges, automatic } = draft
  if (!draft.name.trim()) return { reason: "title" }
  if (nodes.length > 64 || edges.length > 128) return { reason: "limit" }
  if (
    nodes.filter((n) => n.kind === "Start").length !== 1 ||
    !nodes.some((n) => n.kind === "End") ||
    new Set(nodes.map((n) => n.key)).size !== nodes.length ||
    new Set(edges.map((e) => e.key)).size !== edges.length
  )
    return { reason: "step" }
  for (const edge of edges) {
    if (!connectionAllowed(draft, edge.source, edge.target))
      return { reason: "connection", node: edge.source }
  }
  for (const node of nodes) {
    const key = node.key
    if (!node.name.trim()) return { reason: "step", node: key }
    if (node.kind === "Action" && !automatic) return { reason: "step", node: key }
    if (
      node.kind === "Timer"
        ? !automatic ||
          !Number.isInteger(node.delaySeconds) ||
          node.delaySeconds < 1 ||
          node.delaySeconds > 31_536_000
        : node.delaySeconds !== 0
    )
      return { reason: "delay", node: key }
    const outgoing = edges.filter((e) => e.source === key)
    if (
      (node.kind !== "Start" && !edges.some((e) => e.target === key)) ||
      (node.kind !== "End" && !outgoing.length)
    )
      return { reason: "missing", node: key }
    const labels = new Set<string>()
    for (const edge of outgoing) {
      if (automatic) {
        if (
          edge.signal ||
          (edge.state && (node.kind !== "Decision" || !modelStates[draft.model].includes(edge.state)))
        )
          return { reason: "state", node: key }
        if (labels.has(edge.state)) return { reason: "branch", node: key }
        labels.add(edge.state)
      } else {
        if (edge.state || !stableKey.test(edge.signal) || labels.has(edge.signal))
          return { reason: "signal", node: key }
        labels.add(edge.signal)
      }
    }
    if (
      automatic &&
      ((outgoing.length && !labels.has("")) || (node.kind === "Decision" && outgoing.length < 2))
    )
      return { reason: "branch", node: key }
  }
  return null
}

export function prepareDraft(draft: BuilderDraft): BuilderDraft {
  return {
    ...draft,
    name: draft.name.trim(),
    nodes: draft.nodes.map((node) => ({ ...node, name: node.name.trim() })),
    edges: [...draft.edges].sort((a, b) => Number(!!b.state) - Number(!!a.state)),
  }
}

export function removeNode(draft: BuilderDraft, key: string): BuilderDraft {
  return {
    ...draft,
    nodes: draft.nodes.filter((node) => node.key !== key),
    edges: draft.edges.filter((edge) => edge.source !== key && edge.target !== key),
  }
}
