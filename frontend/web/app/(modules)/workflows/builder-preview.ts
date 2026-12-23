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

/** Copied steps can retain the same name. Keep their stable keys visible even
 * when a replacement is the only step with that name in its revision. */
export function stepLabels(nodes: readonly BuilderNode[], other: readonly BuilderNode[] = []) {
  const owners = new Map<string, string | null>()
  for (const { key, name } of [...nodes, ...other]) {
    const label = name.trim()
    const owner = owners.get(label)
    owners.set(label, owner === undefined || owner === key ? key : null)
  }
  return new Map(nodes.map(({ key, name }) => {
    const label = name.trim()
    return [key, owners.get(label) === null ? `${label} [${key}]` : label] as const
  }))
}

export function changeRows(original: BuilderDraft, draft: BuilderDraft) {
  const describe = (source: BuilderDraft, other: BuilderDraft) => {
    const graph = prepareDraft(source)
    const names = stepLabels(graph.nodes, other.nodes)
    const rows = new Map<string, { text: string; comparison: string }>()
    function row(key: string, text: string, comparison = text) {
      rows.set(key, { text, comparison })
    }
    row("name", graph.name)
    row("model", graph.model)
    graph.nodes.forEach(({ key, name, kind, delaySeconds }, i) => {
      row(
        "node/" + key,
        [i + 1, kind, names.get(key), delaySeconds ? delaySeconds + " s" : ""].filter(Boolean).join(" · "),
        JSON.stringify([i, kind, name, delaySeconds]),
      )
    })
    for (const { key, source, target, state, signal } of graph.edges) {
      // A caption edit is a step change. Route identity depends on the endpoints and condition.
      row(
        "edge/" + key,
        [names.get(source), state || signal, names.get(target)].filter(Boolean).join(" → "),
        JSON.stringify([source, target, state, signal]),
      )
    }
    return rows
  }
  const before = describe(original, draft)
  const after = describe(draft, original)
  return Array.from(new Set([...before.keys(), ...after.keys()]))
    .filter((key) => before.get(key)?.comparison !== after.get(key)?.comparison)
    .map((key) => ({ key, before: before.get(key)?.text, after: after.get(key)?.text }))
}
