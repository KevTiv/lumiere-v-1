import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type {
  WorkflowDefinitionRow,
  WorkflowEdgeReadRow,
  WorkflowNodeReadRow,
} from "@lumiere/query-hooks/hooks/workflows"
import { enumTag } from "../../../lib/workflow-enum"

export interface WorkflowDiagramNode {
  key: string
  name: string
  kind: string
  column: number
  split: string
  join: string
}

export interface WorkflowDiagramTransition {
  key: string
  source: string
  target: string
  signal: string | null
  hasCondition: boolean
}

interface WorkflowTraceStep {
  sequence?: number
  kind?: unknown
  nodeKey?: string | null
  edgeKey?: string | null
}

export function workflowSimulationPath(steps: readonly WorkflowTraceStep[]) {
  const nodes = new Set<string>()
  const edges = new Set<string>()
  let lastNodeKey: string | undefined
  let lastSequence = 0
  for (const [index, step] of steps.entries()) {
    const tag = enumTag(step.kind)
    if (tag === "NodeEntered" && step.nodeKey) {
      nodes.add(step.nodeKey)
      const sequence = step.sequence ?? index + 1
      if (sequence > lastSequence) {
        lastNodeKey = step.nodeKey
        lastSequence = sequence
      }
    }
    if (tag === "EdgeTaken" && step.edgeKey) edges.add(step.edgeKey)
  }
  return { nodes, edges, lastNodeKey }
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null
}

function signalKey(value: unknown): string | null {
  return text(value && typeof value === "object" && "some" in value ? value.some : value)
}

function belongsToVersion(row: WorkflowDefinitionRow, version: bigint): boolean {
  return parseStrictU64(row.workflowVersionId ?? row.workflow_version_id) === version
}

function orderedRows<Row extends WorkflowDefinitionRow>(rows: readonly Row[], version: bigint): Row[] {
  return rows.filter((row) => belongsToVersion(row, version)).sort((left, right) => {
    const leftSequence = Number(left.sequence) || 0
    const rightSequence = Number(right.sequence) || 0
    return leftSequence - rightSequence
  })
}

export interface WorkflowStepSelection {
  value: string
  versionId: bigint
  revision: bigint
}

/** A form selection cannot follow the instance into a new revision or graph. */
export function currentWorkflowChoice(
  selection: WorkflowStepSelection | null,
  versionId: bigint | undefined,
  revision: bigint | undefined,
  available: readonly string[],
): string {
  return selection &&
    selection.versionId === versionId &&
    selection.revision === revision &&
    available.includes(selection.value)
    ? selection.value
    : ""
}

export function workflowVersionSignals(
  versionId: unknown,
  edges: readonly WorkflowEdgeReadRow[],
): string[] {
  const version = parseStrictU64(versionId)
  if (!version) return []

  const signals = new Set<string>()
  for (const edge of edges) {
    if (!belongsToVersion(edge, version)) continue
    const signal = signalKey(edge.signalKey ?? edge.signal_key)
    if (signal) signals.add(signal)
  }
  return [...signals].sort()
}

function diagramColumns(
  nodes: ReadonlyMap<string, WorkflowDiagramNode>,
  transitions: readonly WorkflowDiagramTransition[],
) {
  const incoming = new Map([...nodes.keys()].map((key) => [key, 0]))
  const outgoing = new Map<string, string[]>()
  for (const { source, target } of transitions) {
    incoming.set(target, (incoming.get(target) ?? 0) + 1)
    const targets = outgoing.get(source)
    if (targets) targets.push(target)
    else outgoing.set(source, [target])
  }

  // Longest path through the draft keeps joins after every incoming branch.
  // Cycles in incomplete drafts stay visible without repeated traversals.
  const ready = [...nodes.keys()].filter((key) => incoming.get(key) === 0)
  for (const source of ready) {
    const column = (nodes.get(source)?.column ?? 0) + 1
    for (const target of outgoing.get(source) ?? []) {
      const targetNode = nodes.get(target)
      if (targetNode) targetNode.column = Math.max(targetNode.column, column)
      const remaining = (incoming.get(target) ?? 0) - 1
      incoming.set(target, remaining)
      if (remaining === 0) ready.push(target)
    }
  }
}

export function workflowVersionGraph(
  versionId: unknown,
  nodeRows: readonly WorkflowNodeReadRow[],
  edgeRows: readonly WorkflowEdgeReadRow[],
) {
  const nodes = new Map<string, WorkflowDiagramNode>()
  const transitions = new Map<string, WorkflowDiagramTransition>()
  const version = parseStrictU64(versionId)
  if (version) {
    for (const row of orderedRows(nodeRows, version)) {
      const key = text(row.nodeKey ?? row.node_key)
      if (!key || nodes.has(key)) continue
      nodes.set(key, {
        key,
        name: text(row.name) ?? key,
        kind: enumTag(row.kind),
        column: 0,
        split: enumTag(row.splitKind ?? row.split_kind),
        join: enumTag(row.joinKind ?? row.join_kind),
      })
    }

    for (const row of orderedRows(edgeRows, version)) {
      const key = text(row.edgeKey ?? row.edge_key)
      const source = text(row.fromNodeKey ?? row.from_node_key)
      const target = text(row.toNodeKey ?? row.to_node_key)
      if (!key || transitions.has(key) || !source || !target) continue
      if (!nodes.has(source) || !nodes.has(target)) continue
      transitions.set(key, {
        key,
        source,
        target,
        signal: signalKey(row.signalKey ?? row.signal_key),
        hasCondition: (row.hasCondition ?? row.has_condition) === true,
      })
    }
  }

  const edges = [...transitions.values()]
  diagramColumns(nodes, edges)
  return { nodes: [...nodes.values()], edges }
}
