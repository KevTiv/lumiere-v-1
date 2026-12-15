"use client"

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Pause, Play, RotateCw } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { decodeOperationDispatch } from "@lumiere/api-client"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import { executeOperationWithCanonicalReadback, resolveUniqueRow } from "@lumiere/query-hooks/hooks/operation-effect"
import { versionStatusTag } from "@/lib/workflow-enum"
import type { WorkflowVersionRow } from "./workflow-read-rows"

type Action = "pause" | "resume" | "run_now"

interface Props {
  organizationId: bigint
  companyId: number
  versionId: number
  revision: number
  paused: boolean
  onComplete: () => void
}

export function WorkflowScheduleControls({ organizationId, companyId, versionId, revision, paused, onComplete }: Props) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState(false)
  const [uncertain, setUncertain] = useState(false)

  async function submit(action: Action) {
    if (busy || uncertain) return
    setBusy(true)
    setError("")
    try {
      const result = await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: async () => decodeOperationDispatch(await apiFetch("/api/operations/erp.control_workflow_schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-lumiere-organization-id": String(organizationId) },
          body: JSON.stringify({ companyId, workflowVersionId: versionId, expectedRevision: revision, action }),
        }), "Could not update this schedule. Refresh to check the latest revision."),
        resolveEffect: async () => {
          const versions: WorkflowVersionRow[] = await fetchQueryList("/api/query/workflow-versions", "Could not verify the schedule")
          const row = resolveUniqueRow(versions, v =>
            String(v.id) === String(versionId) && String(v.companyId) === String(companyId) &&
            String(v.organizationId) === String(organizationId) && versionStatusTag(v.status) === "Published" &&
            Number(v.scheduleRevision) === revision + 1 && v.schedulePaused === (action === "pause"))
          return row ? { resource: "workflow-versions", id: String(row.id), row } : null
        },
        afterDispatch: async () => {
          await Promise.all(["workflow-versions", "workflow-instances", "workflow-human-tasks-inbox", "workflow-decision-events"]
            .map(resource => client.invalidateQueries({ queryKey: [resource, String(organizationId)] })))
        },
      })
      if (result.kind === "rejected") throw result.error
      if (result.kind === "outcome-unknown") {
        setUncertain(true)
        setError("Schedule change unverified. Close and refresh Schedules before continuing.")
      } else {
        onComplete()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Schedule change failed.")
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-2 pt-2">
    {confirm && <p className="text-sm">Run one batch now? This creates live tasks for up to 32 eligible records. Records already running or started this minute are skipped.</p>}
    <div className="flex flex-wrap gap-2">
      {confirm ? <>
        <Button size="sm" disabled={busy || uncertain} onClick={() => void submit("run_now")}>Confirm run</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Back</Button>
      </> : <>
        <Button size="sm" variant="outline" disabled={busy || uncertain}
          onClick={() => void submit(paused ? "resume" : "pause")}>
          {paused ? <><Play />Resume</> : <><Pause />Pause</>}
        </Button>
        {!paused && <Button size="sm" variant="outline" disabled={busy || uncertain} onClick={() => setConfirm(true)}>
          <RotateCw />Run now
        </Button>}
      </>}
    </div>
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </div>
}
