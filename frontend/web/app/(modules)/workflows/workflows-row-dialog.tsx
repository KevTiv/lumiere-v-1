"use client"

import { useState } from "react"
import type { TFunction } from "i18next"
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  usePermission,
} from "@lumiere/ui"
import { workflowRecordChoices } from "./workflow-builder"
import { useQuery, type UseMutationResult } from "@tanstack/react-query"
import type {
  SignalWorkflowInput,
  StartWorkflowInput,
} from "@lumiere/query-hooks/hooks/workflows"
import type {
  CancelWorkflowOutboxParams,
  CancelWorkflowParams,
  CancelWorkflowTimerParams,
  FireWorkflowTimerParams,
  MigrateWorkflowInstanceParams,
  PreflightWorkflowMigrationParams,
  SimulateWorkflowParams,
} from "@lumiere/stdb/types"
import { WorkflowScheduleControls } from "./workflow-schedule-controls"
import { WorkflowExecutionTrace } from "./workflow-execution-trace"
import { models, newDraft, readDesign, type Draft, type Model } from "./workflow-design"
import { instanceStateTag, versionStatusTag } from "@/lib/workflow-enum"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

function rowId(row: Record<string, unknown>): string {
  const v = row.id
  return v != null ? String(v) : ""
}

function newKey(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}`
}

function workflowRuntimeKey(): string {
  return crypto.randomUUID()
}

function optionString(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null
  if (value && typeof value === "object" && "some" in value) {
    const some = (value as { some?: unknown }).some
    return typeof some === "string" ? some.trim() || null : null
  }
  return null
}

function num(row: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = row[k]
    if (v != null && v !== "") return Number(v)
  }
  return 0
}

export type WorkflowRowTab =
  | "workflows"
  | "versions"
  | "instances"
  | "operations"
  | "deadLetters"
  | "migrations"
  | "migrationResults"

export interface WorkflowMutationsBundle {
  publishVersion: UseMutationResult<
    unknown,
    Error,
    { workflowVersionId: bigint | number | string; expectedDraftRevision: number },
    unknown
  >
  cloneVersion: UseMutationResult<
    unknown,
    Error,
    { workflowVersionId: bigint | number | string; expectedDraftRevision: number },
    unknown
  >
  retireVersion: UseMutationResult<
    unknown,
    Error,
    { workflowVersionId: bigint | number | string; expectedDraftRevision: number },
    unknown
  >
  startWorkflow: UseMutationResult<void, Error, StartWorkflowInput, unknown>
  signalWorkflow: UseMutationResult<void, Error, SignalWorkflowInput, unknown>
  cancelWorkflow: UseMutationResult<unknown, Error, CancelWorkflowParams, unknown>
  simulateWorkflow: UseMutationResult<
    unknown,
    Error,
    { workflowVersionId: bigint | number | string; params: SimulateWorkflowParams },
    unknown
  >
  setPlanActive: UseMutationResult<
    unknown,
    Error,
    { planId: bigint | number | string; active: boolean },
    unknown
  >
  preflightMigration: UseMutationResult<unknown, Error, PreflightWorkflowMigrationParams, unknown>
  migrateInstance: UseMutationResult<unknown, Error, MigrateWorkflowInstanceParams, unknown>
  fireTimer: UseMutationResult<unknown, Error, FireWorkflowTimerParams, unknown>
  cancelTimer: UseMutationResult<unknown, Error, CancelWorkflowTimerParams, unknown>
  cancelOutbox: UseMutationResult<unknown, Error, CancelWorkflowOutboxParams, unknown>
}

export interface WorkflowsRowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tabId: WorkflowRowTab | null
  row: Record<string, unknown> | null
  t: TFunction
  mutations: WorkflowMutationsBundle
  decisionEvents?: Record<string, unknown>[]
  activePlans?: Record<string, unknown>[]
  workflowEdges?: Record<string, unknown>[]
  workflowNodes?: Record<string, unknown>[]
  executionVersion?: Record<string, unknown>
  organizationId?: bigint
  emptyVersion?: boolean
  onDesign?: (draft: Draft, editable: boolean) => void
  operatingCompanyId?: number | null
}

export function WorkflowsRowDialog({
  open,
  onOpenChange,
  tabId,
  row,
  t,
  mutations,
  decisionEvents = [],
  activePlans = [],
  workflowEdges = [],
  operatingCompanyId,
  onDesign, emptyVersion, executionVersion, workflowNodes = [], organizationId,
}: WorkflowsRowDialogProps) {
  const [migratePlanId, setMigratePlanId] = useState("")
  const [migrateReason, setMigrateReason] = useState("Operator cutover")
  const [startSubjectId, setStartSubjectId] = useState("")
  const [singletonTriggerKey, setSingletonTriggerKey] = useState("")
  const [signalKey, setSignalKey] = useState("")
  const [error, setError] = useState<string | null>(null)
  const canWrite = usePermission("workflow", "write").allowed
  const canWriteOrder = usePermission("purchase_order", "write").allowed
  const canReadStock = usePermission("stock_quant", "read").allowed
  const canStartWorkflow = usePermission("workflow_instance", "create")
  const canSignalWorkflow = usePermission("workflow_instance", "write")

  const candidateModel = String(row?.model ?? "")
  const currentDesign = readDesign(row?.metadata)
  const manual = !!currentDesign && !currentDesign.purchase_gate && !currentDesign.sales_shortage && !currentDesign.schedule
  const records = useQuery({
    queryKey: ["workflow-designer-records", `${organizationId}:${operatingCompanyId}`, candidateModel],
    enabled: open && manual && tabId === "versions" && !!organizationId && !!operatingCompanyId
      && canStartWorkflow.allowed && Object.hasOwn(models, candidateModel)
      && row?.statusTag === "Published" && Number(row?.companyId ?? row?.company_id) === operatingCompanyId,
    queryFn: () => workflowRecordChoices(organizationId!, operatingCompanyId!, candidateModel as Model),
    retry: false,
  })
  if (!row || !tabId) return null

  const id = rowId(row)
  const companyId = num(row, "companyId", "company_id")
  const workflowId = num(row, "workflowId", "workflow_id")
  const workflowVersionId =
    tabId === "versions" ? Number(id) : num(row, "workflowVersionId", "workflow_version_id")
  const subjectModel = String(row.subjectModel ?? row.subject_model ?? row.model ?? "").trim()
  const subjectId = num(row, "subjectId", "subject_id")
  const isPublished =
    versionStatusTag(row.status) === "Published" || row.statusTag === "Published"
  const design = currentDesign
  const designerInstance = readDesign(executionVersion?.metadata)
  const eventDriven = !!(design?.purchase_gate || design?.sales_shortage)
  const canActivate = canWrite && companyId === operatingCompanyId
    && (!(eventDriven || design?.schedule) || canStartWorkflow.allowed)
    && (!design?.purchase_gate || canWriteOrder) && (!design?.sales_shortage || canReadStock)
  const isDraft = versionStatusTag(row.status) === "Draft" || row.statusTag === "Draft"
  const canOpenBuilder = onDesign && companyId === operatingCompanyId && row.workflowKey &&
    Object.hasOwn(models, subjectModel) && (design || (isDraft && emptyVersion && !row.metadata && row.trigger === "Manual" && canWrite))
  const isActive = instanceStateTag(row.state) === "Active" || row.stateTag === "Active"
  const signalKeys = Array.from(
    new Set(
      workflowEdges
        .filter(
          (edge) =>
            num(edge, "workflowVersionId", "workflow_version_id") === workflowVersionId,
        )
        .map((edge) => optionString(edge.signalKey ?? edge.signal_key))
        .filter((key): key is string => key !== null),
    ),
  ).sort()
  const instanceEvents = decisionEvents
    .filter((e) => String(e.instanceId ?? e.instance_id) === id)
    .slice(0, 12)

  const run = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      onOpenChange(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="record" layout="bounded">
        <DialogHeader>
          <DialogTitle>
            {tabId === "versions"
              ? t("workflows.rowDialog.versionTitle", { defaultValue: `Version #${id}` })
              : tabId === "instances"
                ? t("workflows.rowDialog.instanceTitle", { defaultValue: `Instance #${id}` })
                : tabId === "operations"
                  ? `Timer #${id}`
                  : tabId === "deadLetters"
                    ? `Outbox #${id}`
                    : tabId === "migrations"
                      ? `Migration plan #${id}`
                      : tabId === "migrationResults"
                        ? `Migration result #${id}`
                        : t("workflows.rowDialog.workflowTitle", {
                            defaultValue: `Workflow #${id}`,
                          })}
          </DialogTitle>
          <DialogDescription>
            {tabId === "versions"
              ? "Publish, clone, simulate, or retire this version."
              : tabId === "instances"
                ? "Cancel, inspect history, or migrate with an active plan."
                : tabId === "operations"
                  ? "Fire or cancel a pending timer."
                  : tabId === "deadLetters"
                    ? "Cancel a dead-lettered or reconciliation outbox row."
                    : tabId === "migrations"
                      ? "Activate the plan or leave it inactive."
                      : "Workflow definition and runtime detail."}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4 text-sm" data-testid={`workflow-row-dialog-${tabId}`}>
          {error ? (
            <p
              className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive"
              data-testid="workflow-row-dialog-error"
            >
              {error}
            </p>
          ) : null}

          {tabId === "workflows" ? (
            <dl className="grid grid-cols-2 gap-2">
              <dt className="text-muted-foreground">Key</dt>
              <dd>{String(row.workflowKey ?? row.workflow_key ?? "—")}</dd>
              <dt className="text-muted-foreground">Model</dt>
              <dd>{String(row.model ?? "—")}</dd>
            </dl>
          ) : null}

          {tabId === "versions" ? (
            <>
              <dl className="grid grid-cols-2 gap-2">
                <dt className="text-muted-foreground">Name</dt>
                <dd>{String(row.name ?? "—")}</dd>
                <dt className="text-muted-foreground">Status</dt>
                <dd>{versionStatusTag(row.status) || String(row.statusTag ?? "—")}</dd>
                <dt className="text-muted-foreground">Draft revision</dt>
                <dd>{String(row.draftRevision ?? row.draft_revision ?? "—")}</dd>
              </dl>
              {design?.schedule && <div className="space-y-1 rounded-lg border p-3">
                <p className="font-medium">Scheduled review · {design.schedule.subject_id ? `${subjectModel} #${design.schedule.subject_id}` : "All overdue customer invoices"}</p>
                <p className="font-mono text-xs">{design.schedule.cron} · {design.schedule.timezone}</p>
                <p className="text-xs text-muted-foreground">{isDraft ? "Publishing activates this schedule." : isPublished
                  ? row.schedulePaused ? "Paused. Existing runs continue." : "Active. Pausing stops new runs."
                  : "Schedule retired."}</p>
                {isPublished && canActivate && organizationId && <WorkflowScheduleControls
                  organizationId={organizationId} companyId={companyId} versionId={workflowVersionId}
                  revision={Number(row.scheduleRevision ?? 0)} paused={row.schedulePaused === true}
                  onComplete={() => onOpenChange(false)} />}
              </div>}
              {eventDriven && <div className="space-y-1 rounded-lg border p-3 text-sm">
                <p className="font-medium">{design?.purchase_gate ? "Purchase confirmation policy" : "Sales order follow-up"}</p>
                <p className="text-muted-foreground">{design?.purchase_gate
                  ? "Orders over the threshold and orders in another currency require approval. Approving confirms the order."
                  : "When a confirmed sale needs another warehouse to cover a shortfall, create a follow-up task."}</p>
                {isDraft && <p>Publishing activates this rule for the operating company.</p>}
              </div>}
              {canOpenBuilder ? <Button variant="outline" onClick={() => onDesign?.({
                ...(design ?? newDraft()), versionId: workflowVersionId,
                revision: num(row, "draftRevision", "draft_revision"),
                name: String(row.name), workflowKey: String(row.workflowKey), model: subjectModel as Model,
              }, isDraft && canWrite)}>{isDraft && canWrite ? "Edit in builder" : "View in builder"}</Button> : null}
              {isPublished && !eventDriven && !design?.schedule &&
              canStartWorkflow.allowed &&
              operatingCompanyId != null && (!design || companyId === operatingCompanyId) &&
              workflowId > 0 &&
              workflowVersionId > 0 &&
              subjectModel ? (
                <div className="space-y-3 rounded border p-3">
                  <p className="font-medium">Start workflow</p>
                  {design ? <label className="grid gap-2 text-sm">
                    {models[subjectModel as Model]?.label ?? "Record"}
                    <select className="h-9 w-full min-w-0 rounded-lg border bg-background px-2"
                      disabled={!records.isSuccess || !records.data.length}
                      value={startSubjectId} onChange={event => setStartSubjectId(event.target.value)}>
                      <option value="">{records.isLoading ? "Loading…" : records.isError ? "Unable to load records" :
                        records.data?.length ? "Choose a record" : "No available records"}</option>
                      {records.isSuccess && records.data.map(item => <option key={item.id} value={item.id}>{item.name} · #{item.id}</option>)}
                    </select>
                  </label> : <>
                  <div className="space-y-2">
                    <Label htmlFor="workflow-version-start-subject-id">
                      Subject id ({subjectModel})
                    </Label>
                    <Input
                      id="workflow-version-start-subject-id"
                      inputMode="numeric"
                      value={startSubjectId}
                      onChange={(event) => setStartSubjectId(event.target.value)}
                      data-testid="workflow-version-start-subject-id"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="workflow-version-start-singleton-key">
                      Singleton trigger key (optional)
                    </Label>
                    <Input
                      id="workflow-version-start-singleton-key"
                      value={singletonTriggerKey}
                      onChange={(event) => setSingletonTriggerKey(event.target.value)}
                      data-testid="workflow-version-start-singleton-key"
                    />
                  </div>
                  </>}
                  <Button
                    size="sm"
                    data-testid="workflow-version-start"
                    disabled={
                      !/^[1-9]\d*$/.test(startSubjectId.trim()) ||
                      (manual && (!records.isSuccess || !records.data.some(item => item.id === startSubjectId))) ||
                      mutations.startWorkflow.isPending
                    }
                    onClick={() =>
                      void run(() =>
                        mutations.startWorkflow.mutateAsync({
                          companyId: operatingCompanyId,
                          workflowId,
                          workflowVersionId,
                          subjectModel,
                          subjectId: startSubjectId.trim(),
                          singletonTriggerKey,
                          idempotencyKey: workflowRuntimeKey(),
                          correlationId: workflowRuntimeKey(),
                        }),
                      )
                    }
                  >
                    Start
                  </Button>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2 pt-2">
                {versionStatusTag(row.status) === "Draft" || row.statusTag === "Draft" ? (
                  <Button
                    size="sm"
                    data-testid="workflow-version-publish"
                    onClick={() =>
                      void run(() =>
                        mutations.publishVersion.mutateAsync({
                          workflowVersionId: id,
                          expectedDraftRevision: Number(
                            row.draftRevision ?? row.draft_revision ?? 1,
                          ),
                        }),
                      )
                    }
                    disabled={mutations.publishVersion.isPending || (!!design && !canActivate)}
                  >
                    {design?.schedule ? "Publish and schedule" : eventDriven ? "Publish and activate" : "Publish"}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="workflow-version-clone"
                  onClick={() =>
                    void run(() =>
                      mutations.cloneVersion.mutateAsync({
                        workflowVersionId: id,
                        expectedDraftRevision: Number(
                          row.draftRevision ?? row.draft_revision ?? 1,
                        ),
                      }),
                    )
                  }
                  disabled={mutations.cloneVersion.isPending}
                >
                  Clone to draft
                </Button>
                {!design && <Button
                  size="sm"
                  variant="outline"
                  data-testid="workflow-version-simulate"
                  onClick={() =>
                    void run(() =>
                      mutations.simulateWorkflow.mutateAsync({
                        workflowVersionId: id,
                        params: {
                          simulationKey: newKey("sim"),
                          signalKey: undefined,
                          snapshot: {
                            subjectModel: String(row.model ?? "e2e.subject"),
                            subjectId: BigInt(0),
                            subjectRevisionHash:
                              "sha256:0000000000000000000000000000000000000000000000000000000000000000",
                            fields: [],
                          },
                        },
                      }),
                    )
                  }
                  disabled={mutations.simulateWorkflow.isPending}
                >
                  Simulate
                </Button>}
                {versionStatusTag(row.status) === "Published" ||
                row.statusTag === "Published" ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    data-testid="workflow-version-retire"
                    onClick={() =>
                      void run(() =>
                        mutations.retireVersion.mutateAsync({
                          workflowVersionId: id,
                          expectedDraftRevision: Number(
                            row.draftRevision ?? row.draft_revision ?? 1,
                          ),
                        }),
                      )
                    }
                    disabled={mutations.retireVersion.isPending || (!!design && !canActivate)}
                  >
                    Retire
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}

          {tabId === "instances" ? (
            <>
              <dl className="grid grid-cols-2 gap-2">
                <dt className="text-muted-foreground">Subject</dt>
                <dd>
                  {String(row.subjectModel ?? row.subject_model ?? "—")} #
                  {String(row.subjectId ?? row.subject_id ?? "—")}
                </dd>
                <dt className="text-muted-foreground">State</dt>
                <dd>{instanceStateTag(row.state) || String(row.stateTag ?? "—")}</dd>
                <dt className="text-muted-foreground">Version</dt>
                <dd>{String(row.workflowVersionId ?? row.workflow_version_id ?? "—")}</dd>
                <dt className="text-muted-foreground">Revision</dt>
                <dd>{String(row.revision ?? "—")}</dd>
              </dl>

              {designerInstance && <WorkflowExecutionTrace design={designerInstance} instance={row}
                events={decisionEvents} nodes={workflowNodes} edges={workflowEdges}
                versionName={String(executionVersion?.name ?? "Workflow")} />}
              {isActive && !designerInstance && canSignalWorkflow.allowed && signalKeys.length > 0 ? (
                <div className="space-y-3 rounded border p-3">
                  <p className="font-medium">Signal instance</p>
                  <div className="space-y-2">
                    <Label htmlFor="workflow-instance-signal-key">Signal</Label>
                    <Select value={signalKey} onValueChange={setSignalKey}>
                      <SelectTrigger id="workflow-instance-signal-key" data-testid="workflow-instance-signal-key">
                        <SelectValue placeholder="Select signal…" />
                      </SelectTrigger>
                      <SelectContent>
                        {signalKeys.map((key) => (
                          <SelectItem key={key} value={key}>
                            {key}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    size="sm"
                    data-testid="workflow-instance-signal"
                    disabled={!signalKey || mutations.signalWorkflow.isPending}
                    onClick={() =>
                      void run(() =>
                        mutations.signalWorkflow.mutateAsync({
                          companyId,
                          instanceId: id,
                          workflowVersionId,
                          subjectModel,
                          subjectId,
                          expectedRevision: num(row, "revision"),
                          signalKey,
                          idempotencyKey: workflowRuntimeKey(),
                          correlationId: workflowRuntimeKey(),
                        }),
                      )
                    }
                  >
                    Signal
                  </Button>
                </div>
              ) : null}

              {isActive ? (
                <div className="space-y-3 rounded border p-3">
                  <p className="font-medium">Migrate instance</p>
                  <div className="space-y-2">
                    <Label htmlFor="mig-plan">Active plan id</Label>
                    <Select value={migratePlanId} onValueChange={setMigratePlanId}>
                      <SelectTrigger id="mig-plan" data-testid="workflow-instance-migrate-plan">
                        <SelectValue placeholder="Select plan…" />
                      </SelectTrigger>
                      <SelectContent>
                        {activePlans.map((p) => (
                          <SelectItem key={String(p.id)} value={String(p.id)}>
                            #{String(p.id)} · wf {String(p.workflowId ?? p.workflow_id)} ·{" "}
                            {String(p.sourceWorkflowVersionId ?? p.source_workflow_version_id)} →{" "}
                            {String(p.targetWorkflowVersionId ?? p.target_workflow_version_id)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="mig-reason">Reason</Label>
                    <Input
                      id="mig-reason"
                      value={migrateReason}
                      onChange={(e) => setMigrateReason(e.target.value)}
                      data-testid="workflow-instance-migrate-reason"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="workflow-instance-preflight"
                      disabled={!migratePlanId || mutations.preflightMigration.isPending}
                      onClick={() =>
                        void run(() =>
                          mutations.preflightMigration.mutateAsync({
                            companyId: BigInt(companyId),
                            planId: BigInt(Number(migratePlanId)),
                            instanceId: BigInt(Number(id)),
                          }),
                        )
                      }
                    >
                      Preflight
                    </Button>
                    <Button
                      size="sm"
                      data-testid="workflow-instance-migrate"
                      disabled={
                        !migratePlanId || !migrateReason.trim() || mutations.migrateInstance.isPending
                      }
                      onClick={() =>
                        void run(() =>
                          mutations.migrateInstance.mutateAsync({
                            companyId: BigInt(companyId),
                            planId: BigInt(Number(migratePlanId)),
                            instanceId: BigInt(Number(id)),
                            expectedInstanceRevision: BigInt(Number(row.revision ?? 0)),
                            reason: migrateReason.trim(),
                            idempotencyKey: newKey("migrate"),
                            correlationId: newKey("corr"),
                            causationId: undefined,
                          }),
                        )
                      }
                    >
                      Migrate
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      data-testid="workflow-instance-cancel"
                      onClick={() =>
                        void run(() =>
                          mutations.cancelWorkflow.mutateAsync({
                            companyId: BigInt(companyId),
                            instanceId: BigInt(Number(id)),
                            expectedRevision: BigInt(Number(row.revision ?? 0)),
                            reason: "Cancelled from workflows UI",
                            idempotencyKey: newKey("cancel"),
                            correlationId: newKey("corr"),
                            causationId: undefined,
                          }),
                        )
                      }
                      disabled={mutations.cancelWorkflow.isPending}
                    >
                      Cancel instance
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2" data-testid="workflow-instance-decision-history">
                <p className="font-medium">Decision history</p>
                {instanceEvents.length === 0 ? (
                  <p className="text-muted-foreground">No decision events for this instance.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {instanceEvents.map((ev) => (
                      <li key={String(ev.id)} className="rounded border px-2 py-1">
                        <span className="font-medium">
                          {String(
                            ev.commandKindTag ??
                              (typeof ev.commandKind === "object" &&
                              ev.commandKind &&
                              "tag" in (ev.commandKind as object)
                                ? (ev.commandKind as { tag: string }).tag
                                : ev.command_kind ?? "event"),
                          )}
                        </span>
                        {" · rev "}
                        {String(ev.priorRevision ?? ev.prior_revision ?? "?")}→
                        {String(ev.nextRevision ?? ev.next_revision ?? "?")}
                        {ev.reason ? ` · ${String(ev.reason)}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : null}

          {tabId === "operations" ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                data-testid="workflow-timer-fire"
                onClick={() =>
                  void run(() =>
                    mutations.fireTimer.mutateAsync({
                      companyId: BigInt(companyId),
                      timerId: BigInt(Number(id)),
                      expectedTimerRevision: BigInt(Number(row.revision ?? 0)),
                      expectedInstanceRevision: BigInt(
                        Number(row.instanceRevision ?? row.instance_revision ?? 0),
                      ),
                      idempotencyKey: newKey("timer-fire"),
                      correlationId: newKey("corr"),
                      causationId: undefined,
                    }),
                  )
                }
                disabled={mutations.fireTimer.isPending}
              >
                Fire timer
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="workflow-timer-cancel"
                onClick={() =>
                  void run(() =>
                    mutations.cancelTimer.mutateAsync({
                      companyId: BigInt(companyId),
                      timerId: BigInt(Number(id)),
                      expectedTimerRevision: BigInt(Number(row.revision ?? 0)),
                      reason: "Cancelled from operations UI",
                      idempotencyKey: newKey("timer-cancel"),
                    }),
                  )
                }
                disabled={mutations.cancelTimer.isPending}
              >
                Cancel timer
              </Button>
            </div>
          ) : null}

          {tabId === "deadLetters" ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-2">
                <dt className="text-muted-foreground">Action</dt>
                <dd>{String(row.actionKey ?? row.action_key ?? "—")}</dd>
                <dt className="text-muted-foreground">Error</dt>
                <dd>{String(row.errorSummary ?? row.error_summary ?? "—")}</dd>
              </dl>
              <Button
                size="sm"
                variant="destructive"
                data-testid="workflow-outbox-cancel"
                onClick={() =>
                  void run(() =>
                    mutations.cancelOutbox.mutateAsync({
                      companyId: BigInt(companyId),
                      outboxId: BigInt(Number(id)),
                      expectedOutboxRevision: BigInt(Number(row.revision ?? 0)),
                      expectedQueueRevision: BigInt(0),
                      reason: "Cancelled from dead-letter UI",
                      idempotencyKey: newKey("outbox-cancel"),
                    }),
                  )
                }
                disabled={mutations.cancelOutbox.isPending}
              >
                Cancel outbox
              </Button>
            </div>
          ) : null}

          {tabId === "migrations" ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                data-testid="workflow-migration-plan-toggle"
                onClick={() =>
                  void run(() =>
                    mutations.setPlanActive.mutateAsync({
                      planId: id,
                      active: !(row.active === true || row.active === "true"),
                    }),
                  )
                }
                disabled={mutations.setPlanActive.isPending}
              >
                {row.active === true || row.active === "true" ? "Deactivate" : "Activate"}
              </Button>
            </div>
          ) : null}

          {tabId === "migrationResults" ? (
            <dl className="grid grid-cols-2 gap-2">
              <dt className="text-muted-foreground">Outcome</dt>
              <dd>{String(row.outcomeTag ?? row.outcome ?? "—")}</dd>
              <dt className="text-muted-foreground">Reason</dt>
              <dd>{String(row.reason ?? "—")}</dd>
              <dt className="text-muted-foreground">Error</dt>
              <dd>{String(row.errorSummary ?? row.error_summary ?? "—")}</dd>
            </dl>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
