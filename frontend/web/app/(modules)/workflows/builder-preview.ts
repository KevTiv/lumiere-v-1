import type { BuilderDraft, BuilderNode } from "@lumiere/query-hooks/hooks/workflow-builder"
import { modelStates, prepareDraft, validateDraft } from "./builder-graph"

export interface PreviewStep {
  node: BuilderNode
  elapsed: number
  input?: "signal" | "state"
  choices: string[]
  selected?: string
  edge?: string
  fallback?: boolean
}

/** Synthetic examples only. This never evaluates real records or produces publication evidence. */
export function previewDraft(draft: BuilderDraft, inputs: ReadonlyMap<string, string>): PreviewStep[] {
  const graph = prepareDraft(draft)
  if (validateDraft({ ...graph, name: graph.name || "preview" })) return []
  const byKey = new Map(graph.nodes.map((node) => [node.key, node]))
  const path: PreviewStep[] = []
  let current = graph.nodes.find((node) => node.kind === "Start")
  let elapsed = 0
  while (current && path.length < graph.nodes.length) {
    const node: BuilderNode = current
    elapsed += node.delaySeconds
    const step: PreviewStep = { node, elapsed, choices: [] }
    path.push(step)
    if (node.kind === "End") return path
    const outgoing = graph.edges.filter((edge) => edge.source === node.key)
    if (!graph.automatic) {
      step.input = "signal"
      step.choices = outgoing.map((edge) => edge.signal)
    } else if (node.kind === "Decision") {
      step.input = "state"
      step.choices = [...modelStates[graph.model]]
    }
    const selected = inputs.get(node.key)
    if (step.input) {
      if (!selected || !step.choices.includes(selected)) return path
      step.selected = selected
    }
    const edge = graph.automatic
      ? outgoing.find((candidate) => !candidate.state || candidate.state === selected)
      : outgoing.find((candidate) => candidate.signal === selected)
    if (!edge) return []
    step.edge = edge.key
    step.fallback = step.input === "state" && !edge.state
    current = byKey.get(edge.target)
  }
  return []
}

export function changeRows(original: BuilderDraft, draft: BuilderDraft) {
  const describe = (source: BuilderDraft) => {
    const graph = prepareDraft(source)
    const names = new Map(graph.nodes.map((node) => [node.key, node.name]))
    const rows = new Map<string, string>([
      ["name", graph.name],
      ["model", graph.model],
    ])
    graph.nodes.forEach(({ key, name, kind, delaySeconds }, i) => {
      rows.set(
        "node/" + key,
        [i + 1, kind, name, delaySeconds ? delaySeconds + " s" : ""].filter(Boolean).join(" · "),
      )
    })
    for (const edge of graph.edges) {
      const via = edge.state || edge.signal
      rows.set(
        "edge/" + edge.key,
        [names.get(edge.source), via, names.get(edge.target)].filter(Boolean).join(" → "),
      )
    }
    return rows
  }
  const before = describe(original)
  const after = describe(draft)
  return Array.from(new Set([...before.keys(), ...after.keys()]))
    .filter((key) => before.get(key) !== after.get(key))
    .map((key) => ({ key, before: before.get(key), after: after.get(key) }))
}
