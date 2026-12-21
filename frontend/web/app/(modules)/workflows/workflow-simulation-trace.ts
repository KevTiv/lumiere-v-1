import { z } from "zod"
import { apiFetch } from "@/lib/api-fetch"
import { workflowSimulationPath } from "./workflow-version-graph"

export interface WorkflowSimulationReference {
  key: string
  revision: string
}

const traceResponse = z.object({
  workflowVersionId: z.string(),
  draftRevision: z.string(),
  simulationKey: z.string(),
  steps: z.array(z.object({
    sequence: z.number().int().positive(),
    kind: z.unknown(),
    nodeKey: z.string().nullish(),
    edgeKey: z.string().nullish(),
  })).max(4096),
})

export async function readWorkflowSimulationTrace(
  versionId: string,
  simulation: WorkflowSimulationReference,
  signal: AbortSignal,
) {
  const search = new URLSearchParams({
    workflowVersionId: versionId,
    draftRevision: simulation.revision,
    operationKey: simulation.key,
  })
  const response = await apiFetch(`/api/query/workflow-simulation-trace?${search}`, { signal })
  if (!response.ok) throw new Error("Unable to read workflow simulation")

  const trace = traceResponse.parse(await response.json())
  if (
    trace.workflowVersionId !== versionId
    || trace.draftRevision !== simulation.revision
    || trace.simulationKey !== simulation.key
  ) {
    throw new Error("Workflow simulation did not match the selected version")
  }

  return workflowSimulationPath(trace.steps)
}
