"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button, Input } from "@lumiere/ui"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import type { WorkflowMutationsBundle } from "./workflows-row-dialog"
import {
  activeRunTarget,
  deliveryCancelTarget,
  deliveryProblem,
  pendingTimerTarget,
  runDecisions,
  runRows,
  workflowDate,
  type RunRow,
} from "./workflow-run-inspection"

type RunCollection = { rows: readonly RunRow[]; state: ModuleDataState }
export type RunData = {
  events: RunCollection
  timers: RunCollection
  deliveries: RunCollection
  instancesReady: boolean
}

type RecoveryProps = {
  row: RunRow
  company: number | null | undefined
  mutations: WorkflowMutationsBundle
  onComplete: () => void
}

function When({ date }: { date: Date | null }) {
  const { i18n } = useTranslation()
  return date ? (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  ) : (
    <>—</>
  )
}

// The parent keys this form by target + revision. A refreshed projection must
// never silently apply the operator's previous confirmation to a new revision.
function ConfirmRecovery({
  label,
  preview,
  testId,
  destructive,
  disabled,
  submit,
  onComplete,
}: {
  label: string
  preview: string
  testId: string
  destructive: boolean
  disabled: boolean
  submit: (key: string, reason: string) => Promise<unknown>
  onComplete: () => void
}) {
  const { t } = useTranslation()
  const [key, setKey] = useState("")
  const [reason, setReason] = useState("")
  const [failed, setFailed] = useState(false)
  const pending = useRef(false)
  if (!key)
    return (
      <Button
        type="button"
        size="sm"
        data-testid={testId}
        variant={destructive ? "outline" : "default"}
        disabled={disabled}
        onClick={() => setKey(crypto.randomUUID())}
      >
        {label}
      </Button>
    )

  const apply = async () => {
    if (pending.current || disabled || (destructive && !reason.trim())) return
    pending.current = true
    try {
      await submit(key, reason.trim())
      onComplete()
    } catch {
      // No automatic repeat after an uncertain network response.
      setFailed(true)
    } finally {
      pending.current = false
    }
  }

  return (
    <div className="w-full space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
      <strong>{label}</strong>
      <p>{preview}</p>
      {destructive ? (
        <Input
          aria-label={t("workflowRun.reason")}
          placeholder={t("workflowRun.reason")}
          value={reason}
          disabled={disabled || failed}
          maxLength={240}
          onChange={(event) => setReason(event.target.value)}
        />
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {t("workflowRun.uncertain")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setKey("")
            setReason("")
            setFailed(false)
          }}
        >
          {t("workflowRun.back")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={destructive ? "destructive" : "default"}
          data-testid={`${testId}-confirm`}
          disabled={disabled || failed || (destructive && !reason.trim())}
          onClick={() => {
            void apply()
          }}
        >
          {t("workflowRun.confirm")}
        </Button>
      </div>
    </div>
  )
}

export function CancelRun({ row, company, mutations, onComplete }: RecoveryProps) {
  const { t } = useTranslation()
  const target = activeRunTarget(row, company)
  if (!target) return null
  return (
    <ConfirmRecovery
      key={`${target.companyId}/${target.instanceId}/${target.expectedRevision}`}
      label={t("workflowRun.cancelRun")}
      preview={t("workflowRun.cancelRunPreview", { id: String(target.instanceId) })}
      testId="workflow-instance-cancel"
      destructive
      disabled={mutations.cancelWorkflow.isPending}
      submit={(key, reason) =>
        mutations.cancelWorkflow.mutateAsync({
          ...target,
          reason,
          idempotencyKey: key,
          correlationId: key,
          causationId: undefined,
        })
      }
      onComplete={onComplete}
    />
  )
}

export function PendingTimer({
  row,
  company,
  mutations,
  onComplete,
  writable,
  node,
}: RecoveryProps & { writable: boolean; node?: string }) {
  const { t } = useTranslation()
  const timer = pendingTimerTarget(row, company)
  const [now, setNow] = useState(Date.now)
  const due = timer?.due?.getTime()
  useEffect(() => {
    if (due == null || due <= now) return
    const handle = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, due - Date.now())))
    return () => window.clearTimeout(handle)
  }, [due, now])
  if (!timer) return null
  const { params, instanceId, instanceRevision } = timer
  const disabled = mutations.fireTimer.isPending || mutations.cancelTimer.isPending
  const key = `${params.companyId}/${params.timerId}/${params.expectedTimerRevision}/${instanceRevision}`
  return (
    <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="workflow-pending-timer">
      <p className="font-medium">
        {t("workflowRun.timer", { id: String(params.timerId), run: String(instanceId) })}
        {node ? ` · ${node}` : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("workflowRun.due")} <When date={timer.due} />
      </p>
      {writable ? (
        <div className="flex flex-wrap gap-2">
          {instanceRevision && due != null && due <= now ? (
            <ConfirmRecovery
              key={`fire/${key}`}
              label={t("workflowRun.fire")}
              preview={t("workflowRun.firePreview", { id: String(params.timerId) })}
              testId="workflow-timer-fire"
              destructive={false}
              disabled={disabled}
              submit={(id) =>
                mutations.fireTimer.mutateAsync({
                  ...params,
                  expectedInstanceRevision: instanceRevision,
                  idempotencyKey: id,
                  correlationId: id,
                  causationId: undefined,
                })
              }
              onComplete={onComplete}
            />
          ) : null}
          <ConfirmRecovery
            key={`cancel/${key}`}
            label={t("workflowRun.cancelTimer")}
            preview={t("workflowRun.cancelTimerPreview", { id: String(params.timerId) })}
            testId="workflow-timer-cancel"
            destructive
            disabled={disabled}
            submit={(id, reason) => mutations.cancelTimer.mutateAsync({ ...params, reason, idempotencyKey: id })}
            onComplete={onComplete}
          />
        </div>
      ) : null}
    </div>
  )
}

export function DeliveryProblem({
  row,
  node,
  company,
  mutations,
  onComplete,
  writable = false,
}: {
  row: RunRow
  node?: string
  company?: number | null
  mutations?: WorkflowMutationsBundle
  onComplete?: () => void
  writable?: boolean
}) {
  const { t } = useTranslation()
  const problem = deliveryProblem(row)
  if (!problem) return null
  const cancelTarget = writable && mutations ? deliveryCancelTarget(row, company) : null
  const stepLabel = node ?? problem.step
  const cancelKey = cancelTarget
    ? `${cancelTarget.companyId}/${cancelTarget.outboxId}/${cancelTarget.expectedOutboxRevision}/${cancelTarget.expectedQueueRevision}`
    : ""
  return (
    <section
      className="space-y-2 rounded-(--panel-radius) border border-destructive/35 p-(--panel-padding) [overflow-wrap:anywhere]"
      data-testid="workflow-delivery-problem"
    >
      <h4 className="font-semibold">
        {problem.reconciliation ? t("workflowRun.reconcile") : t("workflowRun.exhausted")}
      </h4>
      <p>
        {[
          stepLabel,
          problem.action,
          problem.deliveryGuarantee,
          problem.errorCategory ?? (problem.http ? `HTTP ${problem.http}` : null),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("workflowRun.deliveryRef", { id: problem.id, run: problem.instanceId, job: problem.job ?? "—" })}
        {problem.queueStatus ? ` · Queue ${problem.queueStatus}` : ""}
        {problem.attemptCount && problem.maxAttempts
          ? ` (${problem.attemptCount}/${problem.maxAttempts} attempts)`
          : ""}
        {" · "}
        <When date={problem.when} />
      </p>
      <p>{problem.reconciliation ? t("workflowRun.verify") : t("workflowRun.checkProvider")}</p>
      {problem.nonIdempotent || problem.reconciliation ? (
        <p className="text-xs font-medium text-destructive" data-testid="workflow-delivery-non-idempotent-guard">
          Automatic replay is blocked for non-idempotent or ambiguous deliveries. Verify provider state before retiring.
        </p>
      ) : null}
      {problem.attempts.length > 0 ? (
        <div className="space-y-1 border-t pt-2 text-xs" data-testid="workflow-delivery-attempts">
          <p className="font-medium">Delivery attempts ({problem.attempts.length})</p>
          <ol className="space-y-1 border-l pl-2">
            {problem.attempts.map((attempt) => (
              <li key={attempt.id}>
                {[
                  attempt.attemptKind,
                  attempt.objectRevision != null ? `rev. ${attempt.objectRevision}` : null,
                  attempt.errorCategory,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {" · "}
                <When date={attempt.when} />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {problem.receipts.length > 0 ? (
        <div className="space-y-1 border-t pt-2 text-xs" data-testid="workflow-delivery-receipts">
          <p className="font-medium">Delivery receipts ({problem.receipts.length})</p>
          <ul className="space-y-1 border-l pl-2">
            {problem.receipts.map((receipt, index) => (
              <li key={`${receipt.kind}-${receipt.objectRevision ?? index}`}>
                {[
                  receipt.kind,
                  receipt.objectRevision != null ? `rev. ${receipt.objectRevision}` : null,
                  receipt.hasQueueEffectReceipt ? "effect receipt recorded" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {" · "}
                <When date={receipt.when} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {cancelTarget && mutations ? (
        <div className="pt-1">
          <ConfirmRecovery
            key={`cancel-outbox/${cancelKey}`}
            label="Retire failed delivery"
            preview={`Cancel delivery #${String(cancelTarget.outboxId)} and queue job #${problem.job ?? "—"} at revision ${String(cancelTarget.expectedOutboxRevision)}/${String(cancelTarget.expectedQueueRevision)}. No external replay will be sent.`}
            testId="workflow-outbox-cancel"
            destructive
            disabled={mutations.cancelOutbox.isPending}
            submit={(key, reason) =>
              mutations.cancelOutbox.mutateAsync({
                ...cancelTarget,
                idempotencyKey: key,
                reason,
              })
            }
            onComplete={onComplete ?? (() => {})}
          />
        </div>
      ) : null}
    </section>
  )
}

function Unavailable({ state }: { state: ModuleDataState }) {
  const { t } = useTranslation()
  if (state.status === "ready") return null
  return (
    <p role="status">
      {state.status === "loading" ? t("workflowRun.loading") : t("workflowRun.unavailable")}
      {"onRetry" in state && state.onRetry ? (
        <Button size="sm" variant="ghost" onClick={state.onRetry}>
          {t("common.retry")}
        </Button>
      ) : null}
    </p>
  )
}

export function WorkflowRunPanel({
  runtime,
  activity,
  canManageTimers,
  canManageOutbox = false,
  ...recovery
}: RecoveryProps & {
  runtime: RunData
  activity: ReturnType<typeof runDecisions>
  canManageTimers: boolean
  canManageOutbox?: boolean
}) {
  const { t } = useTranslation()
  const [take, setTake] = useState(12)
  const { decisions, tokenNodes } = activity
  const { row } = recovery
  const start = workflowDate(row, "startedAt")
  const end = workflowDate(row, "completedAt") ?? workflowDate(row, "cancelledAt")
  const elapsed = start && end ? end.getTime() - start.getTime() : null
  const timers = runtime.timers.state.status === "ready" ? runRows(row, runtime.timers.rows) : []
  const problems = runtime.deliveries.state.status === "ready" ? runRows(row, runtime.deliveries.rows) : []
  return (
    <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {t("workflowRun.started")} <When date={start} />
        </span>
        {end ? (
          <span>
            {t("workflowRun.ended")} <When date={end} />
          </span>
        ) : null}
        {elapsed != null && elapsed >= 0 ? <span>{t("workflowRun.seconds", { seconds: elapsed / 1000 })}</span> : null}
      </div>
      <Unavailable state={runtime.deliveries.state} />
      {problems.map((problem) => (
        <DeliveryProblem
          key={String(problem.id)}
          {...recovery}
          row={problem}
          node={tokenNodes.get(String(problem.tokenId ?? problem.token_id))}
          writable={canManageOutbox && runtime.deliveries.state.status === "ready"}
        />
      ))}
      <Unavailable state={runtime.timers.state} />
      {timers.map((timer) => (
        <PendingTimer
          key={String(timer.id)}
          {...recovery}
          row={timer}
          node={tokenNodes.get(String(timer.tokenId ?? timer.token_id))}
          writable={canManageTimers && runtime.instancesReady}
        />
      ))}
      <section className="space-y-2" data-testid="workflow-instance-decision-history">
        <h3 className="font-semibold">{t("workflowRun.history")}</h3>
        <Unavailable state={runtime.events.state} />
        {runtime.events.state.status === "ready" && !decisions.length ? <p>{t("workflowRun.empty")}</p> : null}
        <ol className="space-y-2 border-l pl-3 text-xs">
          {decisions.slice(0, take).map((event) => (
            <li key={String(event.id)} className="space-y-1">
              <p className="font-medium">
                {[event.command, [event.from, event.to].filter(Boolean).join(" → "), event.state]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="text-muted-foreground">
                #{String(event.id)} ·{" "}
                {t("workflowRun.revision", { version: event.version ?? "—", revision: event.revision ?? "—" })} ·{" "}
                <When date={event.when} />
              </p>
              {event.hasReceipt ? (
                <p className="font-medium">{t("workflowRun.receipt", { id: String(event.id) })}</p>
              ) : null}
              {event.denied ? <p className="text-destructive">{t("workflowRun.denied")}</p> : null}
            </li>
          ))}
        </ol>
        {decisions.length > take ? (
          <Button size="sm" variant="outline" onClick={() => setTake(take + 12)}>
            {t("workflowRun.more")}
          </Button>
        ) : null}
      </section>
    </div>
  )
}
