"use client"

import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { AlertCircle, Wrench } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessStatus,
} from "@lumiere/ui/components/process-tree"
import {
  ProcessTimeline,
  ProcessViewToggle,
  type ProcessTimelineRow,
  type ProcessViewMode,
} from "@lumiere/ui/components/process-timeline"
import { mapRunObservation, type RunEconomicsView, type RunObservationView } from "./run-observation"
import { runStatusLabel } from "./enum-labels"
import { HarnessInspector } from "./harness-inspector"

export type ObservationState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "unavailable"; message: string }
  | { status: "success"; data: RunObservationView }

type SavedObservation =
  | Extract<ObservationState, { status: "loading" | "success" }>
  | { status: "unavailable"; error: "transcriptUnauthorized" | "transcriptNotFound" | "transcriptUnavailable" | "transcriptIncomplete" }

/** Read the stored evidence using the current session's independent inspection grant. */
export function useSavedRunObservation(companyId: number, runId: number, metadataOnly = false): ObservationState {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ companyId: number; runId: number; metadataOnly: boolean; observation: SavedObservation } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const setObservation = (observation: SavedObservation) => {
      if (!controller.signal.aborted) setResult({ companyId, runId, metadataOnly, observation })
    }
    setResult(null)
    void (async () => {
      try {
        const response = await fetch("/api/ai/evidence/runs/inspect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(metadataOnly ? { companyId, runId, metadataOnly } : { companyId, runId }),
          signal: controller.signal,
        })
        const payload: unknown = await response.json().catch(() => null)
        if (controller.signal.aborted) return
        if (!response.ok) {
          const key = response.status === 401 || response.status === 403
            ? "transcriptUnauthorized"
            : response.status === 404 ? "transcriptNotFound" : "transcriptUnavailable"
          setObservation({ status: "unavailable", error: key })
          return
        }
        const mapped = mapRunObservation(payload)
        setObservation(mapped && mapped.runId === runId
          ? { status: "success", data: mapped }
          : { status: "unavailable", error: "transcriptIncomplete" })
      } catch {
        if (!controller.signal.aborted) {
          setObservation({ status: "unavailable", error: "transcriptUnavailable" })
        }
      }
    })()
    return () => controller.abort()
  }, [companyId, runId, metadataOnly])
  if (!result || result.companyId !== companyId || result.runId !== runId || result.metadataOnly !== metadataOnly) return { status: "loading" }
  const { observation } = result
  return observation.status === "unavailable"
    ? { status: "unavailable", message: t(`aiHarness.runLifecycle.errors.${observation.error}`) }
    : observation
}

export function SavedRunObservation({ companyId, runId }: { companyId: number; runId: number }) {
  const observation = useSavedRunObservation(companyId, runId)
  return <RunObservation observation={observation} />
}

export function RunUsageSummary({ economics }: { economics: RunEconomicsView | null }) {
  const { t } = useTranslation()
  if (!economics) return null
  return <>
    {economics.outcomeUnknown ? <p role="status" className="text-sm font-medium">{t("aiHarness.ux.observation.unknown", { defaultValue: "The result of a provider request is unknown. Inspect the history before starting another request." })}</p> : null}
    {economics.settledUnits !== null ? <p className="text-sm">{t("aiHarness.ux.observation.settled", { defaultValue: "Settled usage: {{amount}} {{currency}}", amount: (economics.settledUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 }), currency: economics.currency ?? "units" })}</p> : null}
    {economics.meteredUsage ? (
      <p className="text-sm">{economics.meteredUsage.complete
        ? economics.meteredUsage.totals.map((total) => `${total.actualUnits?.toLocaleString()} ${total.unit}`).join(" · ")
        : t("aiHarness.ux.observation.meteredUnavailable", { defaultValue: "Metered usage is pending or unavailable." })}</p>
    ) : null}
  </>
}

function mapRunProcessStatus(status: string): ProcessStatus {
  const normalized = status.toLowerCase()
  if (normalized.includes("complete") || normalized.includes("succeed") || normalized === "done") return "done"
  if (normalized.includes("run") || normalized.includes("active") || normalized.includes("progress")) return "running"
  if (normalized.includes("wait") || normalized.includes("pause") || normalized.includes("question")) return "attention"
  if (normalized.includes("fail") || normalized.includes("error") || normalized.includes("cancel") || normalized.includes("abort")) return "failed"
  return "idle"
}

export function RunObservation({ observation }: { observation: ObservationState }) {
  const { t } = useTranslation()
  const [view, setView] = useState<ProcessViewMode>("tree")

  const timeline = useMemo(() => {
    if (observation.status !== "success") return null
    const steps = observation.data.transcript
    const totalMs = Math.max(
      1,
      steps.reduce((sum, step) => sum + Math.max(0, step.durationMs), 0),
    )
    let cursorMs = 0
    const rows: ProcessTimelineRow[] = steps.map((step) => {
      const startPercent = (cursorMs / totalMs) * 100
      const widthPercent = (Math.max(1, step.durationMs) / totalMs) * 100
      cursorMs += Math.max(0, step.durationMs)
      return {
        id: String(step.id),
        title: `${t("aiHarness.runLifecycle.stepNumber", { number: step.stepNo })} · ${step.toolName}`,
        detail: step.resultSummary,
        status: step.error ? "failed" : "done",
        statusLabel: step.error ? t("aiHarness.runLifecycle.failed") : t("aiHarness.runLifecycle.completed"),
        segments: [
          {
            id: `step-${step.id}`,
            startPercent,
            widthPercent,
            tone: step.error ? "destructive" : "category-3",
            label: `${step.toolName} (${step.durationMs.toLocaleString()} ms)`,
          },
        ],
      }
    })
    return {
      rows,
      ticks: ["0ms", `${Math.round(totalMs / 2).toLocaleString()}ms`, `${totalMs.toLocaleString()}ms`],
      elapsedLabel: `${totalMs.toLocaleString()} ms`,
    }
  }, [observation, t])

  if (observation.status === "idle") return null
  if (observation.status === "loading") return <Skeleton className="h-48 w-full" />
  if (observation.status === "unavailable") {
    return <Alert><AlertCircle /><AlertTitle>{t("aiHarness.runLifecycle.transcriptUnavailable")}</AlertTitle><AlertDescription>{observation.message}</AlertDescription></Alert>
  }

  const run = observation.data
  const failedSteps = run.transcript.filter((step) => step.error).length
  const completedSteps = run.transcript.length - failedSteps
  const branchSummary =
    run.transcript.length === 0
      ? t("aiHarness.runLifecycle.noToolSteps")
      : failedSteps > 0
        ? `${completedSteps} of ${run.transcript.length} completed · ${failedSteps} failed`
        : `${completedSteps} of ${run.transcript.length} completed`

  return (
    <ProcessCard>
      <ProcessGroup
        monogram="AI"
        tone={failedSteps > 0 ? "destructive" : "category-3"}
        title={t("aiHarness.runLifecycle.transcriptTitle")}
        summary={`${t("aiHarness.runLifecycle.runNumber", { id: run.runId })} · ${t("aiHarness.runLifecycle.stepCount", { count: run.stepCount })}`}
        status={mapRunProcessStatus(run.status)}
        statusLabel={runStatusLabel(t, run.status)}
        defaultOpen
        bodyClassName="space-y-3"
      >
        <p className="text-xs text-muted-foreground">{t("aiHarness.runLifecycle.transcriptDescription")}</p>
        <RunUsageSummary economics={run.economics} />

        {run.transcript.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("aiHarness.runLifecycle.noToolSteps")}</p>
        ) : (
          <ProcessBranch
            title={t("aiHarness.runLifecycle.runNumber", { id: run.runId })}
            summary={branchSummary}
            bodyMode={view === "tree" ? "tree" : "custom"}
            actions={
              <ProcessViewToggle
                value={view}
                onValueChange={setView}
                testId="run-observation-view-toggle"
              />
            }
          >
            {view === "tree" ? (
              <>
                {run.transcript.map((step) => (
                  <ProcessStep
                    key={step.id}
                    icon={step.error ? <AlertCircle /> : <Wrench />}
                    iconTone={step.error ? "destructive" : "category-3"}
                    title={t("aiHarness.runLifecycle.stepNumber", { number: step.stepNo })}
                    detail={step.resultSummary}
                    status={step.error ? "failed" : "done"}
                    statusLabel={step.error ? t("aiHarness.runLifecycle.failed") : t("aiHarness.runLifecycle.completed")}
                  >
                    <div className="space-y-1 text-xs text-muted-foreground">
                      <p>
                        <code className="text-foreground">{step.toolName}</code> ·{" "}
                        {t("aiHarness.runLifecycle.durationMs", { duration: step.durationMs.toLocaleString() })}
                      </p>
                      {step.inputHash ? <p className="break-all font-mono">{step.inputHash}</p> : null}
                    </div>
                  </ProcessStep>
                ))}
              </>
            ) : timeline ? (
              <ProcessTimeline
                rows={timeline.rows}
                ticks={timeline.ticks}
                elapsedLabel={timeline.elapsedLabel}
                branchColumnLabel="Tool step"
                ariaLabel={t("aiHarness.runLifecycle.transcriptTitle")}
                legend={[
                  { label: t("aiHarness.runLifecycle.completed"), tone: "category-3" },
                  { label: t("aiHarness.runLifecycle.failed"), tone: "destructive" },
                ]}
              />
            ) : null}
          </ProcessBranch>
        )}

        <HarnessInspector title={t("aiHarness.inspector.execution", { defaultValue: "Technical inspector: execution trace and usage" })}>
          {run.tokensUsed !== null ? <p className="text-sm">{t("aiHarness.runLifecycle.tokenCount", { count: run.tokensUsed })}</p> : null}
          {run.economics ? (
            <div className="mb-(--section-gap) flex flex-wrap items-center gap-2 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding) text-xs text-muted-foreground">
              {run.economics.providerModels.map((pair) => <Badge key={`${pair.provider}:${pair.model}`} variant="outline">{pair.provider} / {pair.model}</Badge>)}
              {run.economics.providerModelsTruncated ? <Badge variant="outline">Provider list truncated</Badge> : null}
              {run.economics.attemptCount !== null ? <span>{run.economics.attemptCount} provider attempt{run.economics.attemptCount === 1 ? "" : "s"}</span> : null}
              {run.economics.inputTokens !== null && run.economics.outputTokens !== null ? <span>{run.economics.inputTokens.toLocaleString()} input / {run.economics.outputTokens.toLocaleString()} output tokens</span> : null}
              {run.economics.meteredUsage?.totals.map((total) => total.allowance !== null ? <span key={total.unit}>{total.allowance.toLocaleString()} {total.unit} allowance</span> : null)}
              {run.economics.reservedUnits !== null ? <span>{(run.economics.reservedUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 })} {run.economics.currency ?? "units"} reserved</span> : null}
              {run.economics.settledUnits !== null ? <span>{(run.economics.settledUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 })} {run.economics.currency ?? "units"} settled</span> : null}
              {run.economics.attemptStatuses.map((status) => <Badge key={`attempt:${status}`} variant="outline">attempt {status}</Badge>)}
              {run.economics.reservationStatuses.map((status) => <Badge key={`reservation:${status}`} variant="outline">reservation {status}</Badge>)}
              {run.economics.outcomeUnknown ? <Badge variant="destructive">Outcome unknown</Badge> : null}
              {run.economics.truncated ? <Badge variant="outline">Economics truncated</Badge> : null}
            </div>
          ) : null}
          <ol className="flex min-w-0 flex-col gap-3">{run.transcript.map((step) => <li key={step.id} className="text-xs">
            <p>{t("aiHarness.runLifecycle.stepNumber", { number: step.stepNo })}: <code>{step.toolName}</code></p>
            <p>{t("aiHarness.runLifecycle.durationMs", { duration: step.durationMs.toLocaleString() })}</p>
            {step.inputHash ? <p><code>{step.inputHash}</code></p> : null}
          </li>)}</ol>
        </HarnessInspector>
      </ProcessGroup>
    </ProcessCard>
  )
}
