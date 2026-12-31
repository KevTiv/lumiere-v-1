"use client"

import type { JsonObject } from "@lumiere/api-client/json-object"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { AlertCircle, ArrowRight, History } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { Skeleton } from "@lumiere/ui/components/skeleton"

import { mapRunHistory, runHistoryRequest, type RunHistoryView } from "./run-history"
import { runStatusLabel } from "./enum-labels"

type HistoryPageRequest = { cursor: string | null; append: boolean }

type HistoryState =
  | { status: "idle" }
  | { status: "loading"; previous: RunHistoryView | null }
  | { status: "error"; reason: "unavailable" | "incomplete"; previous: RunHistoryView | null; retry: HistoryPageRequest }
  | { status: "denied"; reason: "signedOut" | "forbidden" }
  | { status: "success"; data: RunHistoryView }

export function RunHistoryPanel({ companyId, onSelectRun, selectRunDisabled = false, timeZone = "UTC" }: {
  companyId: number | null
  onSelectRun?: (runId: number) => void
  selectRunDisabled?: boolean
  timeZone?: string
}) {
  const { t, i18n } = useTranslation()
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZone, timeZoneName: "short",
  }), [i18n.language, timeZone])
  const formatStarted = (value: string) => {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) ? dateFormat.format(timestamp) : value
  }
  const activeRequest = useRef<AbortController | null>(null)
  useEffect(() => () => activeRequest.current?.abort(), [])
  const [state, setState] = useState<HistoryState>({ status: "idle" })
  const data = state.status === "success" ? state.data : state.status === "loading" || state.status === "error" ? state.previous : null

  const load = async (cursor: string | null, append: boolean) => {
    if (!companyId) return
    activeRequest.current?.abort()
    const controller = new AbortController()
    activeRequest.current = controller
    const retry = { cursor, append }
    const previous = data
    setState({ status: "loading", previous })
    try {
      const response = await fetch("/api/ai/evidence/runs/history", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(runHistoryRequest(companyId, cursor)),
      })
      const payload = await response.json().catch(() => ({})) as JsonObject
      if (controller.signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        // An access failure must remove previously loaded run metadata too.
        setState({ status: "denied", reason: response.status === 401 ? "signedOut" : "forbidden" })
        return
      }
      if (!response.ok) {
        setState({ status: "error", previous, retry, reason: "unavailable" })
        return
      }
      const mapped = mapRunHistory(payload)
      if (!mapped) {
        setState({ status: "error", previous, retry, reason: "incomplete" })
        return
      }
      setState({
        status: "success",
        data: append && previous
          ? { runs: [...previous.runs, ...mapped.runs], nextCursor: mapped.nextCursor }
          : mapped,
      })
    } catch {
      if (!controller.signal.aborted) setState({ status: "error", previous, retry, reason: "unavailable" })
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base"><History className="size-4" /> {t("aiHarness.runHistory.title")}</CardTitle>
            <CardDescription>{t("aiHarness.runHistory.description")}</CardDescription>
          </div>
          {state.status !== "error" && state.status !== "denied" ? (
            <Button type="button" variant="outline" disabled={!companyId || state.status === "loading"} onClick={() => void load(null, false)}>
              {data ? t("common.refresh") : t("aiHarness.runHistory.load")}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3" aria-busy={state.status === "loading"}>
        {state.status === "loading" ? <span role="status" className="sr-only">{t("common.loading")}</span> : null}
        {state.status === "idle" ? <p className="text-sm text-muted-foreground">{t("aiHarness.runHistory.idle")}</p> : null}
        {state.status === "loading" && !data ? <Skeleton className="h-28 w-full" /> : null}
        {state.status === "error" ? (
          <Alert>
            <AlertCircle />
            <AlertTitle>{t("aiHarness.runHistory.unavailableTitle")}</AlertTitle>
            <AlertDescription>
              <p>{t(`aiHarness.runHistory.${state.reason}`)}</p>
              <Button type="button" variant="outline" className="mt-2" onClick={() => void load(state.retry.cursor, state.retry.append)}>{t("aiHarness.runHistory.retry")}</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {state.status === "denied" ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>{t("aiHarness.runHistory.deniedTitle")}</AlertTitle>
            <AlertDescription>
              <p>{t(`aiHarness.runHistory.${state.reason}`)}</p>
              <Button type="button" variant="outline" className="mt-2" onClick={() => void load(null, false)}>{t("aiHarness.runHistory.checkAccess")}</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {state.status === "success" && data?.runs.length === 0 ? <p className="text-sm text-muted-foreground">{t("aiHarness.runHistory.empty")}</p> : null}
        {data?.runs.map((run) => (
          <div key={run.runId} className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
            <div className="min-w-0 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                {onSelectRun ? (
                  <button type="button" className="min-h-8 rounded-sm text-left font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 pointer-coarse:min-h-11" disabled={selectRunDisabled || state.status === "loading"} onClick={() => onSelectRun(run.runId)}>
                    {t("aiHarness.runHistory.run", { id: run.runId })}
                  </button>
                ) : <span className="font-medium">{t("aiHarness.runHistory.run", { id: run.runId })}</span>}
                <Badge variant="outline">{runStatusLabel(t, run.status)}</Badge>
                <span className="text-xs text-muted-foreground">{run.skillId === 0
                  ? t("aiHarness.runHistory.meteredRequest", { defaultValue: "Metered service request" })
                  : t("aiHarness.runHistory.identifiers", { skill: run.skillId, agent: run.agentId })}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{run.tokensUsed === null
                ? t("aiHarness.runHistory.summaryWithoutTokens", { defaultValue: "{{steps}} steps · {{started}}", steps: run.stepCount, started: formatStarted(run.startedAt) })
                : t("aiHarness.runHistory.summary", { steps: run.stepCount, tokens: run.tokensUsed.toLocaleString(i18n.language), started: formatStarted(run.startedAt) })}</p>
              {run.economics ? (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
                  {run.economics.providerModels.map((pair) => <Badge key={`${pair.provider}:${pair.model}`} variant="outline">{pair.provider} / {pair.model}</Badge>)}
                  {run.economics.providerModelsTruncated ? <Badge variant="outline">{t("aiHarness.runHistory.providersTruncated")}</Badge> : null}
                  {run.economics.meteredUsage ? <span>{run.economics.meteredUsage.complete
                    ? run.economics.meteredUsage.totals.map((total) => `${total.actualUnits?.toLocaleString()} ${total.unit}`).join(" · ")
                    : t("aiHarness.ux.observation.meteredUnavailable", { defaultValue: "Metered usage is pending or unavailable." })}</span> : null}
                  {run.economics.settledUnits !== null ? <span>{t("aiHarness.runHistory.settled", { amount: run.economics.settledUnits.toLocaleString(), currency: run.economics.currency ?? t("aiHarness.runHistory.units") })}</span> : null}
                  {run.economics.reservedUnits !== null ? <span>{t("aiHarness.runHistory.reserved", { amount: run.economics.reservedUnits.toLocaleString(), currency: run.economics.currency ?? t("aiHarness.runHistory.units") })}</span> : null}
                  {run.economics.reservationStatuses.map((status) => <Badge key={`reservation:${status}`} variant="outline">{t("aiHarness.runHistory.reservationStatus", { status })}</Badge>)}
                  {run.economics.outcomeUnknown ? <Badge variant="destructive">{t("aiHarness.runHistory.outcomeUnknown")}</Badge> : null}
                  {run.economics.truncated ? <Badge variant="outline">{t("aiHarness.runHistory.economicsTruncated")}</Badge> : null}
                </div>
              ) : null}
            </div>
            <a className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-sm text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" href={`/ai-harness?tab=evidence-reviewer&companyId=${companyId}&runId=${run.runId}`}>
              {t("aiHarness.runHistory.viewEvidence", { defaultValue: "View evidence" })}
              <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
            </a>
          </div>
        ))}
        {data?.nextCursor && state.status !== "error" ? (
          <Button type="button" variant="outline" disabled={state.status === "loading"} onClick={() => void load(data.nextCursor, true)}>{t("aiHarness.runHistory.loadOlder")}</Button>
        ) : null}
      </CardContent>
    </Card>
  )
}
