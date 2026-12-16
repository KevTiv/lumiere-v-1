"use client"

import type { JsonObject } from "@lumiere/api-client/json-object"

import Link from "next/link"
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { AlertCircle, GitCompareArrows, MessagesSquare, PauseCircle, PlayCircle } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { Field, FieldGroup, FieldLabel } from "@lumiere/ui/components/field"
import { Input } from "@lumiere/ui/components/input"
import { Textarea } from "@lumiere/ui/components/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { Skeleton } from "@lumiere/ui/components/skeleton"

import { companyRowsToSelectOptions } from "@/lib/form-lookup"
import {
  executeLifecycleAction,
  lifecycleRunHref,
  type LifecycleAction,
  type RunLifecycleView,
} from "./run-lifecycle"
import { compareObservedSteps, type RunObservationView } from "./run-observation"
import { RunObservation, useSavedRunObservation, type ObservationState } from "./run-observation-panel"
import { RunHistoryPanel } from "./run-history-panel"
import { RunLineagePanel } from "./run-lineage-panel"
import { HarnessInspector } from "./harness-inspector"
import { eventKindLabel, questionStatusLabel, runStatusLabel } from "./enum-labels"

interface RunLifecyclePanelProps {
  companies: JsonObject[]
  timeZone?: string
  savedRun?: { companyId: number; runId: number }
}

type CommandKind = "ask" | "reply" | "steer" | "interrupt" | "resume" | "fork" | "compare"
type RequestState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "denied"; message: string }
  | { status: "error"; message: string }
  | { status: "success"; data: RunLifecycleView }


export function RunLifecyclePanel({ companies, timeZone = "UTC", savedRun }: RunLifecyclePanelProps) {
  const { t } = useTranslation()
  const companyOptions = useMemo(() => companyRowsToSelectOptions(companies), [companies])
  const linkedCompany = savedRun && companyOptions.some(({ value }) => value === String(savedRun.companyId))
    ? savedRun.companyId : undefined
  const linkedRun = savedRun?.runId
  const [companyId, setCompanyId] = useState(() => linkedCompany ? String(linkedCompany) : companyOptions[0]?.value ?? "")
  const [runId, setRunId] = useState(() => linkedCompany && linkedRun ? String(linkedRun) : "")
  const [request, setRequest] = useState<RequestState>({ status: "idle" })
  const pendingRequest = useRef<AbortController | null>(null)
  const loading = request.status === "loading"
  useEffect(() => () => pendingRequest.current?.abort(), [])

  const runAction = useCallback(async (parsedCompanyId: number, action: LifecycleAction) => {
    pendingRequest.current?.abort()
    const controller = new AbortController()
    pendingRequest.current = controller
    if (!Number.isSafeInteger(parsedCompanyId) || parsedCompanyId <= 0) {
      setRequest({ status: "error", message: t("aiHarness.runLifecycle.errors.chooseCompany") })
      return
    }
    setRequest({ status: "loading" })
    try {
      const result = await executeLifecycleAction(parsedCompanyId, action, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) setRequest({ status: "success", data: result.data })
      else setRequest({
        status: result.error === "runDenied" ? "denied" : "error",
        message: t(`aiHarness.runLifecycle.errors.${result.error}`),
      })
    } catch {
      if (!controller.signal.aborted) {
        setRequest({ status: "error", message: t("aiHarness.runLifecycle.errors.serviceUnavailable") })
      }
    }
  }, [t])

  useEffect(() => {
    if (!linkedRun) return
    if (!linkedCompany) {
      setRequest({ status: "denied", message: t("aiHarness.runLifecycle.errors.runDenied") })
      return
    }
    void runAction(linkedCompany, { kind: "inspect", runId: linkedRun })
  }, [linkedCompany, linkedRun, runAction, t])

  const submit = (action: LifecycleAction) => runAction(Number(companyId), action)

  const inspect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsedRunId = Number(runId)
    if (!Number.isSafeInteger(parsedRunId) || parsedRunId <= 0) {
      setRequest({ status: "error", message: t("aiHarness.runLifecycle.errors.positiveRunId") })
      return
    }
    void submit({ kind: "inspect", runId: parsedRunId })
  }

  const changeRun = (update: () => void) => {
    pendingRequest.current?.abort()
    update()
    setRequest({ status: "idle" })
  }

  const openRun = (selectedRunId: number) => {
    changeRun(() => setRunId(String(selectedRunId)))
    void submit({ kind: "inspect", runId: selectedRunId })
  }

  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <MessagesSquare />
          <h2 className="text-xl font-semibold tracking-tight">{t("aiHarness.runLifecycle.title")}</h2>

        </div>
        <p className="text-sm text-muted-foreground">{t("aiHarness.ux.lifecycle.description", { defaultValue: "Choose a company and open a recent AI run to review its progress, answer questions or choose its next action." })}</p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("aiHarness.ux.lifecycle.companyTitle", { defaultValue: "Review AI activity" })}</CardTitle><CardDescription>{t("aiHarness.ux.lifecycle.historyFirst", { defaultValue: "Load recent activity for this company, then open a run. Your permissions are checked again when you inspect it or submit an action." })}</CardDescription></CardHeader>
        <CardContent>
            <Field className="flex-1">
              <FieldLabel htmlFor="lifecycle-company">{t("aiHarness.runLifecycle.company")}</FieldLabel>
              <Select value={companyId} onValueChange={(value) => changeRun(() => setCompanyId(value))} disabled={loading || companyOptions.length === 0}>
                <SelectTrigger id="lifecycle-company"><SelectValue placeholder={t("aiHarness.runLifecycle.companyPlaceholder")} /></SelectTrigger>
                <SelectContent>{companyOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
        </CardContent>
      </Card>



      <RunHistoryPanel key={companyId} companyId={Number(companyId) || null} timeZone={timeZone} selectRunDisabled={loading} onSelectRun={openRun} />

      <HarnessInspector title={t("aiHarness.inspector.runLookup", { defaultValue: "Advanced: find a run by identifier" })}>
      <Card>
        <CardHeader><CardTitle className="text-base">{t("aiHarness.runLifecycle.inspectTitle")}</CardTitle><CardDescription>{t("aiHarness.runLifecycle.inspectDescription")}</CardDescription></CardHeader>
        <CardContent>
          <form className="flex flex-col gap-(--section-gap) md:flex-row md:items-end" onSubmit={inspect}>

            <Field className="flex-1">
              <FieldLabel htmlFor="lifecycle-run-id">{t("aiHarness.runLifecycle.runId")}</FieldLabel>
              <Input id="lifecycle-run-id" inputMode="numeric" pattern="[0-9]*" value={runId} disabled={loading} onChange={(event) => changeRun(() => setRunId(event.target.value))} />
            </Field>
            <Button type="submit" disabled={loading || !companyId || !runId}>{t("aiHarness.runLifecycle.inspect")}</Button>
          </form>
        </CardContent>
      </Card>

      </HarnessInspector>

      {request.status === "idle" ? <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">{t("aiHarness.runLifecycle.idle")}</CardContent></Card> : null}
      {request.status === "loading" ? <div className="flex flex-col gap-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-52 w-full" /></div> : null}
      {request.status === "denied" ? <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("aiHarness.runLifecycle.accessDenied")}</AlertTitle><AlertDescription>{request.message}</AlertDescription></Alert> : null}
      {request.status === "error" ? <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("aiHarness.runLifecycle.unavailable")}</AlertTitle><AlertDescription>{request.message}</AlertDescription></Alert> : null}
      {request.status === "success" ? <LifecycleResult data={request.data} companyId={Number(companyId)} loading={loading} submit={submit} openRun={openRun} /> : null}
    </div>
  )
}

function LifecycleResult({ data, companyId, loading, submit, openRun }: { data: RunLifecycleView; companyId: number; loading: boolean; submit: (intent: LifecycleAction) => Promise<void>; openRun: (id: number) => void }) {
  const observation = useSavedRunObservation(companyId, data.runId, data.comparison !== null)
  const { t } = useTranslation()
  const [command, setCommand] = useState<CommandKind>("resume")
  const [primary, setPrimary] = useState("")
  const [secondary, setSecondary] = useState("")
  const [selectedQuestion, setSelectedQuestion] = useState("")
  const [rightRunId, setRightRunId] = useState("")
  const otherId = Number(rightRunId)
  const validOtherId = /^[1-9]\d*$/.test(rightRunId) && Number.isSafeInteger(otherId) && otherId !== data.runId
  const continuation = data.continuation
  const commandLabels = {
    ask: t("aiHarness.runLifecycle.commands.ask"),
    compare: t("aiHarness.runLifecycle.commands.compare"),
    fork: t("aiHarness.runLifecycle.commands.fork"),
    interrupt: t("aiHarness.runLifecycle.commands.interrupt"),
    reply: t("aiHarness.runLifecycle.commands.reply"),
    resume: t("aiHarness.runLifecycle.commands.resume"),
    steer: t("aiHarness.runLifecycle.commands.steer"),
  } satisfies Record<CommandKind, string>

  const execute = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!continuation) return
    const idempotencyKey = crypto.randomUUID()
    let intent: LifecycleAction | null = null
    if (command === "resume") intent = { kind: "resume", continuation, idempotencyKey }
    if (command === "interrupt" && primary.trim()) intent = { kind: "interrupt", continuation, reason: primary.trim(), idempotencyKey }
    if (command === "steer" && primary.trim()) intent = { kind: "steer", continuation, instruction: primary.trim(), idempotencyKey }
    if (command === "ask" && primary.trim() && secondary.trim()) intent = { kind: "ask", continuation, questionKey: primary.trim(), prompt: secondary.trim(), responseSchemaJson: { type: "string" }, required: true, idempotencyKey }
    if (command === "fork" && primary.trim() && secondary.trim()) intent = { kind: "fork", continuation, forkKey: primary.trim(), childRunKey: secondary.trim(), idempotencyKey }
    if (command === "reply") {
      const question = data.questions.find((item) => String(item.id) === selectedQuestion)
      if (question?.contentAvailable && primary.trim()) intent = { kind: "reply", continuation, questionId: question.id, expectedQuestionRevision: question.revision, answer: { text: primary.trim() }, idempotencyKey }
    }
    if (command === "compare" && validOtherId) {
      intent = { kind: "compare", continuation, rightRunId: otherId, idempotencyKey }
    }
    if (intent) void submit(intent)
  }

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Card>
        <CardHeader>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CardTitle className="text-base">
              <Link className="underline-offset-4 hover:underline" href={lifecycleRunHref(companyId, data.runId)}>
                {t("aiHarness.runLifecycle.runNumber", { id: data.runId })}
              </Link>
            </CardTitle>
            <Badge>{runStatusLabel(t, data.state)}</Badge>
            {!continuation && <Badge variant="destructive">{t("aiHarness.runLifecycle.noContinuation")}</Badge>}
            <RunLineagePanel
              key={data.runId}
              data={data}
              onOpenRun={openRun}
              onCompareRun={continuation ? (rightRunId) => {
                void submit({ kind: "compare", continuation, rightRunId, idempotencyKey: crypto.randomUUID() })
              } : undefined}
            />
          </div>
        </CardHeader>
      </Card>

      <p className="text-sm leading-6 text-muted-foreground">{t("aiHarness.ux.lifecycle.nextStep", { defaultValue: "Review the output and any open questions before choosing an action below. Actions run only when you explicitly submit them; a missing continuation keeps controls unavailable." })}</p>
      <RunObservation observation={observation} />
      <HarnessInspector title={t("aiHarness.inspector.continuation", { defaultValue: "Technical inspector: run checkpoint" })}>
        <Badge variant="outline">{t("aiHarness.runLifecycle.authenticatedSession")}</Badge>
        {continuation ? <dl className="grid min-w-0 gap-2 text-sm">
          <div><dt>{t("aiHarness.inspector.checkpointHash", { defaultValue: "Checkpoint hash" })}</dt><dd><code>{continuation.checkpointHash}</code></dd></div>
          <div><dt>{t("aiHarness.inspector.cursor", { defaultValue: "Cursor" })}</dt><dd>{continuation.cursor}</dd></div>
          <div><dt>{t("aiHarness.inspector.version", { defaultValue: "Concurrency version" })}</dt><dd>{continuation.concurrencyVersion}</dd></div>
        </dl> : <p>{t("aiHarness.runLifecycle.noValidContinuation")}</p>}
      </HarnessInspector>

      <div className="grid grid-cols-1 gap-(--section-gap) lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">{t("aiHarness.runLifecycle.questions")}</CardTitle><CardDescription>{t("aiHarness.runLifecycle.answersHidden")}</CardDescription></CardHeader>
          <CardContent>{data.questions.length === 0 ? <p className="text-sm text-muted-foreground">{t("aiHarness.runLifecycle.noQuestions")}</p> : <ul className="flex flex-col gap-3">{data.questions.map((question) => <li key={question.id} className="rounded-md border p-3 text-sm"><div className="flex gap-2"><span className="font-medium">{question.contentAvailable ? question.prompt : t("aiHarness.runLifecycle.questionContentUnavailable", { defaultValue: "Question content unavailable" })}</span>{question.required ? <Badge variant="destructive">{t("aiHarness.runLifecycle.required")}</Badge> : null}</div><p className="text-muted-foreground">{t("aiHarness.runLifecycle.questionStatus", { status: questionStatusLabel(t, question.status), revision: question.revision, answered: question.answered ? t("aiHarness.runLifecycle.answeredSuffix") : "" })}</p></li>)}</ul>}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">{t("aiHarness.runLifecycle.events")}</CardTitle></CardHeader>
          <CardContent>{data.events.length === 0 ? <p className="text-sm text-muted-foreground">{t("aiHarness.runLifecycle.noEvents")}</p> : <ul className="flex flex-col gap-3">{data.events.map((event) => <li key={event.id} className="text-sm"><p className="font-medium">{eventKindLabel(t, event.eventKind)}</p><p>{event.summary}</p><p className="text-xs text-muted-foreground">{event.createdAt}</p></li>)}</ul>}</CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("aiHarness.runLifecycle.controlTitle")}</CardTitle><CardDescription>{t("aiHarness.runLifecycle.controlDescription")}</CardDescription></CardHeader>
        <CardContent>
          {!continuation ? <Alert><AlertCircle /><AlertTitle>{t("aiHarness.runLifecycle.controlsUnavailable")}</AlertTitle><AlertDescription>{t("aiHarness.runLifecycle.noValidContinuation")}</AlertDescription></Alert> : (
            <form className="flex flex-col gap-(--section-gap)" onSubmit={execute}>
              <Field><FieldLabel htmlFor="lifecycle-command">{t("aiHarness.runLifecycle.command")}</FieldLabel><Select value={command} onValueChange={(value) => setCommand(value as CommandKind)} disabled={loading}><SelectTrigger id="lifecycle-command"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ask">{t("aiHarness.runLifecycle.commands.ask")}</SelectItem><SelectItem value="reply">{t("aiHarness.runLifecycle.commands.reply")}</SelectItem><SelectItem value="steer">{t("aiHarness.runLifecycle.commands.steer")}</SelectItem><SelectItem value="interrupt">{t("aiHarness.runLifecycle.commands.interrupt")}</SelectItem><SelectItem value="resume">{t("aiHarness.runLifecycle.commands.resume")}</SelectItem><SelectItem value="fork">{t("aiHarness.runLifecycle.commands.fork")}</SelectItem><SelectItem value="compare">{t("aiHarness.runLifecycle.commands.compare")}</SelectItem></SelectContent></Select></Field>
              <CommandFields command={command} questions={data.questions} primary={primary} secondary={secondary} setPrimary={setPrimary} setSecondary={setSecondary} selectedQuestion={selectedQuestion} setSelectedQuestion={setSelectedQuestion} rightRunId={rightRunId} setRightRunId={setRightRunId} />
              <Button type="submit" disabled={loading || (command === "compare" && !validOtherId)}>{command === "interrupt" ? <PauseCircle /> : command === "compare" ? <GitCompareArrows /> : <PlayCircle />} {t("aiHarness.runLifecycle.executeCommand", { command: commandLabels[command] })}</Button>
            </form>
          )}
        </CardContent>
      </Card>

      {data.comparison ? (
        <Card>
          <CardHeader><CardTitle className="text-base">{t("aiHarness.runLifecycle.comparison")}</CardTitle></CardHeader>
          <CardContent className="text-sm">
            <p>{t("aiHarness.runLifecycle.comparisonSummary", { leftRunId: data.comparison.leftRunId, leftCursor: data.comparison.leftContinuation.cursor, rightRunId: data.comparison.rightRunId, rightCursor: data.comparison.rightContinuation.cursor })}</p>
            {data.comparison.details ? (
              <div className="mt-3 flex flex-col gap-2 text-muted-foreground">
                <p>{t("ai-harness.runLifecyclePanel.left")} {data.comparison.details.leftStatus}, {data.comparison.details.leftStepCount} steps.</p>
                <p>{t("ai-harness.runLifecyclePanel.right")} {data.comparison.details.rightStatus}, {data.comparison.details.rightStepCount} steps.</p>
                {data.comparison.details.toolsOnlyLeft.length > 0 ? <p>{t("ai-harness.runLifecyclePanel.onlyLeft")} {data.comparison.details.toolsOnlyLeft.join(", ")}.</p> : null}
                {data.comparison.details.toolsOnlyRight.length > 0 ? <p>{t("ai-harness.runLifecyclePanel.onlyRight")} {data.comparison.details.toolsOnlyRight.join(", ")}.</p> : null}
                {data.comparison.details.toolDiffTruncated ? <Badge variant="outline">{t("ai-harness.runLifecyclePanel.toolDifferenceTruncated")}</Badge> : null}
              </div>
            ) : <p className="mt-1 text-muted-foreground">{t("ai-harness.runLifecyclePanel.noBoundedComparisonDetailsWereAvailable")}</p>}
            <RecordedRunComparison companyId={companyId} left={observation} rightRunId={data.comparison.rightRunId} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}


function RecordedRunComparison({ companyId, left, rightRunId }: {
  companyId: number
  left: ObservationState
  rightRunId: number
}) {
  const { t } = useTranslation()
  const right = useSavedRunObservation(companyId, rightRunId, true)
  if (left.status === "unavailable" || right.status === "unavailable") {
    return <p role="status" className="mt-3">{t("aiHarness.runLifecycle.comparisonEvidenceUnavailable")}</p>
  }
  if (left.status !== "success" || right.status !== "success") return <Skeleton className="mt-3 h-16 w-full" />

  const runs = [left.data, right.data]
  const rows = compareObservedSteps(left.data, right.data)
  const unavailable = t("aiHarness.runLifecycle.unavailableValue")
  const usage = (run: RunObservationView) => {
    if (run.tokensUsed !== null) return t("aiHarness.runLifecycle.tokenCount", { count: run.tokensUsed })
    const meter = run.economics?.meteredUsage
    if (!meter?.complete || run.economics?.outcomeUnknown) return unavailable
    return meter.totals.map(({ actualUnits, unit }) => `${actualUnits?.toLocaleString()} ${unit}`).join(", ")
  }
  const metrics = [
    { label: t("aiHarness.runLifecycle.visibleContributions"), values: runs.map((run) => run.contributionIds.join(", ")) },
    { label: t("aiHarness.runLifecycle.visibleClaims"), values: runs.map((run) => run.claimIds.join(", ")) },
    { label: t("aiHarness.runLifecycle.recordedUsage"), values: runs.map(usage) },
  ]
  return (
    <div className="mt-4 space-y-3">
      <p className="text-muted-foreground">{t("aiHarness.runLifecycle.comparisonDescription")}</p>
      <table className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]">
        <caption className="sr-only">{t("aiHarness.runLifecycle.comparison")}</caption>
        <thead><tr>
          <td />
          {runs.map((run) => <th key={run.runId} scope="col" className="p-1">{t("aiHarness.runLifecycle.runNumber", { id: run.runId })}</th>)}
        </tr></thead>
        <tbody>
          {metrics.map((metric) => <tr key={metric.label} className="border-t">
            <th scope="row" className="p-1 font-medium">{metric.label}</th>
            {metric.values.map((value, i) => <td key={runs[i].runId} className="p-1">{value || unavailable}</td>)}
          </tr>)}
          {rows.map((row) => <tr key={row.stepNo} className="border-t align-top">
            <th scope="row" className="p-1 font-medium">
              {t("aiHarness.runLifecycle.stepNumber", { number: row.stepNo })}
              {row.inputMatch !== null && <span className="block text-xs font-normal">
                {t(row.inputMatch ? "aiHarness.runLifecycle.matchingInputs" : "aiHarness.runLifecycle.changedInputs")}
              </span>}
            </th>
            {[row.left, row.right].map((steps, i) => <td key={runs[i].runId} className="p-1">
              {steps.length === 0 ? unavailable : steps.map((step) => <p key={step.id}>{step.toolName} · {step.resultSummary}</p>)}
            </td>)}
          </tr>)}
        </tbody>
      </table>
    </div>
  )
}

function CommandFields({ command, questions, primary, secondary, setPrimary, setSecondary, selectedQuestion, setSelectedQuestion, rightRunId, setRightRunId }: {
  command: CommandKind
  questions: RunLifecycleView["questions"]
  primary: string
  secondary: string
  setPrimary: (value: string) => void
  setSecondary: (value: string) => void
  selectedQuestion: string
  setSelectedQuestion: (value: string) => void
  rightRunId: string
  setRightRunId: (value: string) => void
}) {
  const { t } = useTranslation()
  if (command === "resume") return null
  if (command === "compare") return (
    <Field>
      <FieldLabel htmlFor="lifecycle-other-run-id">{t("aiHarness.runLifecycle.fields.otherRunId")}</FieldLabel>
      <Input id="lifecycle-other-run-id" inputMode="numeric" pattern="[1-9][0-9]*" required value={rightRunId} onChange={(event) => setRightRunId(event.target.value)} />
    </Field>
  )
  if (command === "reply") return <FieldGroup className="grid grid-cols-1 gap-3 md:grid-cols-2"><Field><FieldLabel htmlFor="lifecycle-question">{t("aiHarness.runLifecycle.fields.question")}</FieldLabel><Select value={selectedQuestion} onValueChange={setSelectedQuestion}><SelectTrigger id="lifecycle-question"><SelectValue placeholder={t("aiHarness.runLifecycle.fields.questionPlaceholder")} /></SelectTrigger><SelectContent>{questions.filter((question) => question.contentAvailable).map((question) => <SelectItem key={question.id} value={String(question.id)}>{question.questionKey || t("aiHarness.runLifecycle.questionNumber", { id: question.id })}</SelectItem>)}</SelectContent></Select></Field><Field><FieldLabel htmlFor="lifecycle-answer">{t("aiHarness.runLifecycle.fields.answer")}</FieldLabel><Textarea rows={3} id="lifecycle-answer" value={primary} maxLength={2_000} onChange={(event) => setPrimary(event.target.value)} /></Field></FieldGroup>
  if (command === "ask") return <FieldGroup className="grid grid-cols-1 gap-3 md:grid-cols-2"><Field><FieldLabel htmlFor="lifecycle-question-key">{t("aiHarness.runLifecycle.fields.questionKey")}</FieldLabel><Input id="lifecycle-question-key" value={primary} maxLength={128} onChange={(event) => setPrimary(event.target.value)} /></Field><Field><FieldLabel htmlFor="lifecycle-question-prompt">{t("aiHarness.runLifecycle.fields.prompt")}</FieldLabel><Textarea rows={3} id="lifecycle-question-prompt" value={secondary} maxLength={2_000} onChange={(event) => setSecondary(event.target.value)} /></Field></FieldGroup>
  if (command === "fork") return <FieldGroup className="grid grid-cols-1 gap-3 md:grid-cols-2"><Field><FieldLabel htmlFor="lifecycle-fork-key">{t("aiHarness.runLifecycle.fields.forkKey")}</FieldLabel><Input id="lifecycle-fork-key" value={primary} maxLength={128} onChange={(event) => setPrimary(event.target.value)} /></Field><Field><FieldLabel htmlFor="lifecycle-child-run-key">{t("aiHarness.runLifecycle.fields.childRunKey")}</FieldLabel><Input id="lifecycle-child-run-key" value={secondary} maxLength={128} onChange={(event) => setSecondary(event.target.value)} /></Field></FieldGroup>
  return <Field><FieldLabel htmlFor="lifecycle-instruction">{command === "interrupt" ? t("aiHarness.runLifecycle.fields.reason") : t("aiHarness.runLifecycle.fields.instruction")}</FieldLabel><Textarea rows={3} id="lifecycle-instruction" value={primary} maxLength={2_000} onChange={(event) => setPrimary(event.target.value)} /></Field>
}
