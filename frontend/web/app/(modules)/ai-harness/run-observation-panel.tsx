"use client"

import { useEffect, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { AlertCircle } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { mapRunObservation, type RunObservationView } from "./run-observation"
import { runStatusLabel, attemptStatusLabel, reservationStatusLabel, runStepOutcomeLabel } from "./enum-labels"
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

export function RunObservation({ observation }: { observation: ObservationState }) {
  const { t } = useTranslation()
  if (observation.status === "idle") return null
  if (observation.status === "loading") return <Skeleton className="h-48 w-full" />
  if (observation.status === "unavailable") {
    return <Alert><AlertCircle /><AlertTitle>{t("aiHarness.runLifecycle.transcriptUnavailable")}</AlertTitle><AlertDescription>{observation.message}</AlertDescription></Alert>
  }

  const run = observation.data
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">{t("aiHarness.runLifecycle.transcriptTitle")}</CardTitle>
            <CardDescription>{t("aiHarness.runLifecycle.transcriptDescription")}</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{t("aiHarness.runLifecycle.runNumber", { id: run.runId })}</Badge>
            <Badge variant="outline">{runStatusLabel(t, run.status)}</Badge>
            <Badge variant="outline">{t("aiHarness.runLifecycle.stepCount", { count: run.stepCount })}</Badge>

          </div>
        </div>
      </CardHeader>
      <CardContent>
        {run.economics?.outcomeUnknown ? <p role="status" className="mb-3 text-sm font-medium">{t("aiHarness.ux.observation.unknown", { defaultValue: "The result of a provider request is unknown. Inspect the history before starting another request." })}</p> : null}
        {run.economics?.settledUnits != null ? <p className="mb-3 text-sm">{t("aiHarness.ux.observation.settled", { defaultValue: "Settled usage: {{amount}} {{currency}}", amount: (run.economics.settledUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 }), currency: run.economics.currency ?? t("ai-harness.runHistoryPanel.units") })}</p> : null}
        {run.economics?.meteredUsage ? (
          <p className="mb-3 text-sm">{run.economics.meteredUsage.complete
            ? run.economics.meteredUsage.totals.map((total) => `${total.actualUnits?.toLocaleString()} ${total.unit}`).join(" · ")
            : t("aiHarness.ux.observation.meteredUnavailable", { defaultValue: "Metered usage is pending or unavailable." })}</p>
        ) : null}
        {run.transcript.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("aiHarness.runLifecycle.noToolSteps")}</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {run.transcript.map((step) => (
              <li key={step.id} className="rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{t("aiHarness.runLifecycle.stepNumber", { number: step.stepNo })}</Badge>

                    {step.error ? <Badge variant="destructive">{t("aiHarness.runLifecycle.failed")}</Badge> : <Badge variant="outline">{t("aiHarness.runLifecycle.completed")}</Badge>}
                  </div>

                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>{runStepOutcomeLabel(t, step)}</span>

                </div>
              </li>
            ))}
          </ol>
        )}
        <HarnessInspector title={t("aiHarness.inspector.execution", { defaultValue: "Technical inspector: execution trace and usage" })}>
          {run.tokensUsed !== null ? <p className="text-sm">{t("aiHarness.runLifecycle.tokenCount", { count: run.tokensUsed })}</p> : null}
        {run.economics ? (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            {run.economics.providerModels.map((pair) => <Badge key={`${pair.provider}:${pair.model}`} variant="outline">{pair.provider} / {pair.model}</Badge>)}
            {run.economics.providerModelsTruncated ? <Badge variant="outline">{t("ai-harness.runHistoryPanel.providerListTruncated")}</Badge> : null}
            {run.economics.attemptCount !== null ? <span>{t("ai-harness.runObservationPanel.providerAttemptCount", { count: run.economics.attemptCount })}</span> : null}
            {run.economics.inputTokens !== null && run.economics.outputTokens !== null ? <span>{t("aiHarness.runMetrics.inputOutputTokens", { input: run.economics.inputTokens.toLocaleString(), output: run.economics.outputTokens.toLocaleString() })}</span> : null}
            {run.economics.meteredUsage?.totals.map((total) => total.allowance !== null ? <span key={total.unit}>{total.allowance.toLocaleString()} {total.unit} allowance</span> : null)}
            {run.economics.reservedUnits !== null ? <span>{t("aiHarness.runMetrics.reservedAmount", { amount: (run.economics.reservedUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 }), currency: run.economics.currency ?? t("ai-harness.runHistoryPanel.units") })}</span> : null}
            {run.economics.settledUnits !== null ? <span>{t("aiHarness.runMetrics.settledAmount", { amount: (run.economics.settledUnits / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 }), currency: run.economics.currency ?? t("ai-harness.runHistoryPanel.units") })}</span> : null}
            {run.economics.attemptStatuses.map((status) => <Badge key={`attempt:${status}`} variant="outline">{t("aiHarness.runMetrics.attemptState", { status: attemptStatusLabel(t, status) })}</Badge>)}
            {run.economics.reservationStatuses.map((status) => <Badge key={`reservation:${status}`} variant="outline">{t("aiHarness.runMetrics.reservationState", { status: reservationStatusLabel(t, status) })}</Badge>)}
            {run.economics.outcomeUnknown ? <Badge variant="destructive">{t("ai-harness.runHistoryPanel.outcomeUnknown")}</Badge> : null}
            {run.economics.truncated ? <Badge variant="outline">{t("ai-harness.runHistoryPanel.economicsTruncated")}</Badge> : null}
          </div>
        ) : null}
          <ol className="flex min-w-0 flex-col gap-3">{run.transcript.map((step) => <li key={step.id} className="text-xs">
            <p>{t("aiHarness.runLifecycle.stepNumber", { number: step.stepNo })}: <code>{step.toolName}</code></p>
            <p>{t("aiHarness.runLifecycle.durationMs", { duration: step.durationMs.toLocaleString() })}</p>
            {step.inputHash ? <p><code>{step.inputHash}</code></p> : null}
          </li>)}</ol>
        </HarnessInspector>
      </CardContent>
    </Card>
  )
}
