import type { RunLifecycleView } from "./run-lifecycle"

export type RunLineageItem =
  | { id: string; kind: "question"; data: Pick<RunLifecycleView["questions"][number], "id" | "status" | "required" | "revision"> }
  | { id: string; kind: "event"; data: RunLifecycleView["events"][number] }
  | { id: string; kind: "followUp"; runId: number }

const lineageEventKinds = new Set(["checkpoint", "resumed", "forked"])

export function recordedRunLineage(view: RunLifecycleView): RunLineageItem[] {
  const items = new Map<string, RunLineageItem>()
  for (const { id, status, required, revision, answered } of view.questions) {
    if (status !== "open" || answered) continue
    const nodeId = `question:${id}`
    items.set(nodeId, { id: nodeId, kind: "question", data: { id, status, required, revision } })
  }
  for (const event of view.events) {
    if (!lineageEventKinds.has(event.eventKind)) continue
    const nodeId = `event:${event.id}`
    items.set(nodeId, { id: nodeId, kind: "event", data: event })
  }
  for (const runId of view.promotedRunIds) {
    const nodeId = `run:${runId}`
    items.set(nodeId, { id: nodeId, kind: "followUp", runId })
  }
  return [...items.values()]
}
