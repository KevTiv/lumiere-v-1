"use client"

import { rowNumber } from "@/lib/row-number"
import { useState } from "react"
import { AskAboutWorkspaceRecord } from "../../../components/ask-about-record-button"
import Link from "next/link"
import type { TFunction } from "i18next"
import type { JsonObject } from "@lumiere/api-client/json-object"
import {
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  Input,
  Label,
  useRBAC,
} from "@lumiere/ui"
import { ErpModalContent, ErpModalHeader, ErpModalBody } from "@lumiere/ui/components/erp-modal"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useQuery, type UseMutationResult } from "@tanstack/react-query"
import { workflowRecordChoices } from "./workflow-automation-builder"
import type {
  SignalWorkflowInput,
  StartWorkflowInput,
  WorkflowEdgeReadRow,
  WorkflowNodeReadRow,
  WorkflowSimulationInput,
} from "@lumiere/query-hooks/hooks/workflows"
import type {
  CancelWorkflowOutboxParams,
  CancelWorkflowParams,
  CancelWorkflowTimerParams,
  FireWorkflowTimerParams,
  MigrateWorkflowInstanceParams,
  PreflightWorkflowMigrationParams,
} from "@lumiere/stdb/types"
import { WorkflowScheduleControls } from "./workflow-schedule-controls"
import type { WorkflowVersionRow } from "./workflow-read-rows"
import { WorkflowExecutionTrace } from "./workflow-execution-trace"
import { eventLabels, models, newDraft, readDesign, type Draft, type Model } from "./workflow-design"
import { enumTag, instanceStateTag, versionStatusTag } from "@/lib/workflow-enum"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { CancelRun, DeliveryProblem, PendingTimer, WorkflowRunPanel, type RunData } from "./workflow-run-panel"
import { activeRunTarget, inRunScope, runDecisions, subjectHref } from "./workflow-run-inspection"
import { WorkflowVersionDiagram } from "./workflow-version-diagram"
import { workflowVersionSignals } from "./workflow-version-graph"
import type { WorkflowSimulationReference } from "./workflow-simulation-trace"
import { readSimulation, saveSimulation } from "./workflow-simulation-bookmark"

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

function isJsonObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function parseSampleFields(json: string): WorkflowSimulationInput["sampleFields"] {
  if (!json.trim()) return undefined
  let fields: unknown
  try {
    fields = JSON.parse(json)
  } catch {
    throw new Error("Sample fields must be valid JSON.")
  }
  if (!isJsonObject(fields)) throw new Error("Enter sample fields as a JSON object.")
  return Object.entries(fields).map(([fieldKey, value]) => {
    if (!isJsonObject(value) || Object.keys(value).length !== 1) {
      throw new Error(`Choose a value type for '${fieldKey}', such as {"integer":100}.`)
    }
    return { fieldKey, value }
  })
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
    WorkflowSimulationInput,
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
  runtime: RunData
  activePlans?: Record<string, unknown>[]
  workflowNodes?: readonly WorkflowNodeReadRow[]
  workflowEdges?: readonly WorkflowEdgeReadRow[]
  diagramState?: ModuleDataState
  executionVersion?: Pick<WorkflowVersionRow, "metadata" | "name">
  organizationId?: bigint
  emptyVersion?: boolean
  onDesign?: (draft: Draft, editable: boolean) => void
  operatingCompanyId?: number | null
  traceScope?: string | null
}

export function WorkflowsRowDialog({
  open,
  onOpenChange,
  tabId,
  row,
  t,
  mutations,
  runtime,
  activePlans = [],
  workflowNodes = [],
  workflowEdges = [],
  diagramState = { status: "ready" },
  operatingCompanyId,
  traceScope = null,
  onDesign,
  emptyVersion,
  executionVersion,
  organizationId,
}: WorkflowsRowDialogProps) {
  const [migratePlanId, setMigratePlanId] = useState("")
  const [migrateReason, setMigrateReason] = useState("Operator cutover")
  const [startSubjectId, setStartSubjectId] = useState("")
  const [singletonTriggerKey, setSingletonTriggerKey] = useState("")
  const [signalKey, setSignalKey] = useState("")
  const [sampleInputs, setSampleInputs] = useState("")
  const [testSignals, setTestSignals] = useState("")
  const [testCompleted, setTestCompleted] = useState(false)
  const [simulation, setReference] = useState(() => readSimulation(traceScope))
  const [diagramOpen, setDiagramOpen] = useState(!!simulation)
  const setSimulation = (reference: WorkflowSimulationReference | null) => {
    setReference(reference)
    saveSimulation(traceScope, reference)
  }
  const [error, setError] = useState<string | null>(null)
  const { checkPermission, permissionsReady } = useRBAC()
  const can = (resource: string, action: "read" | "write" | "create") =>
    permissionsReady !== false && checkPermission(resource, action).allowed
  const canReadWorkflows = can("workflow", "read")
  const canEditWorkflows = can("workflow", "write")
  const canStartWorkflow = can("workflow_instance", "create")
  const canEditInstance = can("workflow_instance", "write")

  const candidateModel = String(row?.model ?? "")
  const canReadSubject = Object.hasOwn(models, candidateModel) && can(models[candidateModel as Model].resource, "read")
  const currentDesign = readDesign(row?.metadata)
  const eventDriven = !!(currentDesign?.purchase_gate || currentDesign?.sales_shortage || currentDesign?.record_event)
  const manual = !!currentDesign && !eventDriven && !currentDesign.schedule
  const records = useQuery({
    queryKey: ["workflow-designer-records", traceScope, candidateModel],
    enabled: open && manual && tabId === "versions" && !!organizationId && !!operatingCompanyId
      && !!traceScope && canStartWorkflow && canReadSubject && (!currentDesign?.steps.some(step => step.kind === "External") || can("workflow_outbox", "create"))
      && row?.statusTag === "Published" && Number(row?.companyId ?? row?.company_id) === operatingCompanyId,
    queryFn: () => workflowRecordChoices(organizationId!, operatingCompanyId!, candidateModel as Model),
    retry: false,
  })
  if (!row || !tabId) return null

  const id = rowId(row)
  const rawDescription = row.description
  const description = rawDescription && typeof rawDescription === "object" && "some" in rawDescription
    ? rawDescription.some
    : rawDescription
  const draftRevision = parseStrictU64(row.draftRevision ?? row.draft_revision)?.toString()
  const companyId = rowNumber(row, "companyId", "company_id")
  const workflowId = parseStrictU64(row.workflowId ?? row.workflow_id)
  const workflowVersionId =
    parseStrictU64(tabId === "versions" ? row.id : row.workflowVersionId ?? row.workflow_version_id)
  const subjectModel = String(row.subjectModel ?? row.subject_model ?? row.model ?? "").trim()
  const subjectId = parseStrictU64(row.subjectId ?? row.subject_id)
  const isDraft = versionStatusTag(row.status) === "Draft" || row.statusTag === "Draft"
  const isPublished =
    versionStatusTag(row.status) === "Published" || row.statusTag === "Published"
  const design = currentDesign
  const designerInstance = readDesign(executionVersion?.metadata)
  const canManageDesign = canEditWorkflows && companyId === operatingCompanyId
    && (!(eventDriven || design?.schedule) || canStartWorkflow)
    && (!design?.purchase_gate || can("purchase_order", "write"))
    && (!design?.sales_shortage || can("stock_quant", "read"))
  const canActivate = canManageDesign && canReadSubject
    && (!design?.steps.some(step => step.kind === "External") || (canStartWorkflow && can("workflow_outbox", "create")))
  const safeVersionId = Number(workflowVersionId)
  const safeRevision = Number(draftRevision)
  const canOpenBuilder = onDesign && canReadWorkflows && companyId === operatingCompanyId &&
    Number.isSafeInteger(safeVersionId) && safeVersionId > 0 && Number.isSafeInteger(safeRevision) && safeRevision > 0 &&
    typeof row.workflowKey === "string" && Object.hasOwn(models, subjectModel) &&
    (design || (isDraft && emptyVersion && !row.metadata && enumTag(row.trigger) === "Manual" && canEditWorkflows))
  const isRetired = versionStatusTag(row.status) === "Retired" || row.statusTag === "Retired"
  const target = tabId === "instances" && runtime.instancesReady ? activeRunTarget(row, operatingCompanyId) : null
  const compatiblePlans = target ? activePlans.filter(plan =>
    inRunScope(plan, row.organizationId ?? row.organization_id, operatingCompanyId)
    && parseStrictU64(plan.workflowId ?? plan.workflow_id) === workflowId
    && parseStrictU64(plan.sourceWorkflowVersionId ?? plan.source_workflow_version_id) === workflowVersionId,
  ) : []
  const selectedPlanId = parseStrictU64(compatiblePlans.find(plan => String(plan.id) === migratePlanId)?.id)
  const signalKeys = workflowVersionSignals(workflowVersionId, workflowEdges)
  const activity = runDecisions(row, tabId === "instances" && runtime.events.state.status === "ready" ? runtime.events.rows : [])
  const subjectLink = tabId === "instances" && subjectId && can(subjectModel, "read") ? subjectHref(subjectModel, subjectId) : null
  const recovery = { row, mutations, company: operatingCompanyId, onComplete: () => onOpenChange(false) }

  const run = async (fn: () => Promise<unknown>, close = true) => {
    setError(null)
    try {
      await fn()
      if (close) onOpenChange(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const simulateVersion = () => {
    setTestCompleted(false)
    setSimulation(null)
    const simulationKey = newKey("sim")
    return run(async () => {
      await mutations.simulateWorkflow.mutateAsync({
        workflowVersionId: id,
        sampleFields: isDraft ? parseSampleFields(sampleInputs) : undefined,
        params: {
          simulationKey,
          signalKey: isDraft ? testSignals.trim() || undefined : undefined,
          snapshot: {
            subjectModel,
            subjectId: BigInt(0),
            subjectRevisionHash:
              "sha256:0000000000000000000000000000000000000000000000000000000000000000",
            fields: [],
          },
        },
      })
      if (draftRevision) {
        setSimulation({ key: simulationKey, revision: draftRevision })
        setDiagramOpen(true)
      }
      setTestCompleted(true)
    }, false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ErpModalContent size={diagramOpen ? "review" : "record"}>
        <ErpModalHeader>
          <DialogTitle>
            {tabId === "versions"
              ? t("workflows.rowDialog.versionTitle", { id, defaultValue: "Version #{{id}}" })
              : tabId === "instances"
                ? `${t("workflows.rowDialog.instanceTitle")} #${id}`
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
                ? t("workflowRun.inspect")
                : tabId === "operations"
                  ? "Fire or cancel a pending timer."
                  : tabId === "deadLetters"
                    ? t("workflowRun.inspectDelivery")
                    : tabId === "migrations"
                      ? "Activate the plan or leave it inactive."
                      : "Workflow definition and runtime detail."}
          </DialogDescription>
        </ErpModalHeader>

        <ErpModalBody className="text-sm" data-testid={`workflow-row-dialog-${tabId}`}>
          {tabId === "versions" && (
            <AskAboutWorkspaceRecord actionKey="workflows.version.open"
              companyId={Object.hasOwn(row, "companyId") ? row.companyId : row.company_id}
              recordId={row.id} label={String(row.name ?? "")} closeRecord={() => onOpenChange(false)} />
          )}
          {error ? (
            <p
              className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-3 py-2 text-destructive"
              data-testid="workflow-row-dialog-error"
              role="alert"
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
                <dt className="text-muted-foreground">Version</dt>
                <dd>{String(row.version ?? "—")}</dd>
                <dt className="text-muted-foreground">Draft revision</dt>
                <dd>{String(row.draftRevision ?? row.draft_revision ?? "—")}</dd>
              </dl>
              {design?.schedule && <div className="space-y-1 rounded-(--panel-radius) border p-(--panel-padding)">
                <p className="font-medium">Scheduled review · {design.schedule.subject_id ? `${subjectModel} #${design.schedule.subject_id}` : "All overdue customer invoices"}</p>
                <p className="font-mono text-xs">{design.schedule.cron} · {design.schedule.timezone}</p>
                <p className="text-xs text-muted-foreground">{isDraft ? "Publishing activates this schedule." : isPublished
                  ? row.schedulePaused ? "Paused. Existing runs continue." : "Active. Pausing stops new runs."
                  : "Schedule retired."}</p>
                {isPublished && canManageDesign && canReadSubject && organizationId && Number.isSafeInteger(safeVersionId) && <WorkflowScheduleControls
                  organizationId={organizationId} companyId={companyId} versionId={safeVersionId}
                  revision={Number(row.scheduleRevision ?? 0)} paused={row.schedulePaused === true}
                  onComplete={() => onOpenChange(false)} />}
              </div>}
              {eventDriven && <div className="space-y-1 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
                <p className="font-medium">{design?.purchase_gate ? "Purchase confirmation policy"
                  : design?.sales_shortage ? "Sales order follow-up" : "Record automation"}</p>
                <p className="text-muted-foreground">{design?.purchase_gate
                  ? "Orders over the threshold and orders in another currency require approval. Approving confirms the order."
                  : design?.sales_shortage ? "When a confirmed sale needs another warehouse to cover a shortfall, create a follow-up task."
                    : eventLabels[subjectModel as Model]}</p>
                {isDraft && <p>Publishing activates this rule for the operating company.</p>}
              </div>}
              {canOpenBuilder ? <Button variant="outline" onClick={() => onDesign?.({
                ...(design ?? newDraft()), versionId: safeVersionId,
                revision: safeRevision,
                name: String(row.name), workflowKey: String(row.workflowKey), model: subjectModel as Model,
              }, isDraft && canEditWorkflows)}>{isDraft && canEditWorkflows ? "Edit automation" : "View automation"}</Button> : null}
              {typeof description === "string" && description.trim() ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {description}
                </p>
              ) : null}
              {canReadWorkflows && (
                <WorkflowVersionDiagram
                  traceScope={traceScope}
                  versionId={id}
                  workflowNodes={workflowNodes}
                  workflowEdges={workflowEdges}
                  state={diagramState}
                  simulation={simulation?.revision === draftRevision ? simulation : null}
                  outdated={!!simulation && simulation.revision !== draftRevision}
                  expanded={diagramOpen}
                  onExpandedChange={setDiagramOpen}
                  t={t}
                />
              )}
              {isPublished && !eventDriven && !design?.schedule && (!design?.steps.some(step => step.kind === "External") || can("workflow_outbox", "create")) &&
              canStartWorkflow && operatingCompanyId != null && (!design || (companyId === operatingCompanyId && canReadSubject)) &&
              workflowId &&
              workflowVersionId &&
              subjectModel ? (
                <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
                  <p className="font-medium">Start workflow</p>
                  {design ? (
                    <div className="space-y-2">
                      <Label htmlFor="workflow-start-record">{models[subjectModel as Model]?.label ?? "Record"}</Label>
                      <Select value={startSubjectId} onValueChange={setStartSubjectId}
                        disabled={!records.isSuccess || !records.data.length}>
                        <SelectTrigger id="workflow-start-record">
                          <SelectValue placeholder={records.isLoading ? "Loading…" : records.isError ? "Unable to load records" :
                            records.data?.length ? "Choose a record" : "No available records"} />
                        </SelectTrigger>
                        <SelectContent>
                          {records.isSuccess && records.data.map(item => (
                            <SelectItem key={item.id} value={item.id}>{item.name} · #{item.id}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : <>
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
              {isDraft && canReadWorkflows && !design ? (
                <details className="rounded-(--panel-radius) border p-(--panel-padding)">
                  <summary className="cursor-pointer font-medium">Draft test inputs</summary>
                  <div className="mt-3 space-y-2">
                    <Label htmlFor="workflow-draft-sample">Sample fields (optional)</Label>
                    <textarea
                      id="workflow-draft-sample"
                      className="w-full rounded-md border bg-background p-2 font-mono text-sm"
                      placeholder={'{"amount":{"money":{"minor_units":12500,"currency":"EUR"}}}'}
                      value={sampleInputs}
                      disabled={mutations.simulateWorkflow.isPending}
                      aria-describedby="workflow-draft-sample-help"
                      onChange={(event) => {
                        setSampleInputs(event.target.value)
                        setTestCompleted(false)
                        setSimulation(null)
                      }}
                    />
                    <p id="workflow-draft-sample-help" className="text-muted-foreground">
                      Enter sample values as JSON, with each field wrapped in its workflow type.
                    </p>
                    {signalKeys.length > 0 ? (
                      <>
                        <Label htmlFor="workflow-draft-test-signals">Signals (optional)</Label>
                        <Input
                          id="workflow-draft-test-signals"
                          placeholder={signalKeys.join(", ")}
                          value={testSignals}
                          disabled={mutations.simulateWorkflow.isPending}
                          aria-describedby="workflow-draft-test-signals-help"
                          onChange={(event) => {
                            setTestSignals(event.target.value)
                            setTestCompleted(false)
                            setSimulation(null)
                          }}
                        />
                        <p id="workflow-draft-test-signals-help" className="text-muted-foreground">
                          Separate signals with commas. Each step uses the first signal that matches.
                        </p>
                      </>
                    ) : null}
                  </div>
                </details>
              ) : null}
              {testCompleted ? <p role="status">{isDraft ? "Draft test completed." : "Simulation completed."}</p> : null}
              <div className="flex flex-wrap gap-2 pt-2">
                {isDraft && canEditWorkflows ? (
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
                    disabled={mutations.publishVersion.isPending || mutations.simulateWorkflow.isPending || (!!design && !canActivate)}
                  >
                    {design?.schedule ? "Publish and schedule" : eventDriven ? "Publish and activate" : "Publish"}
                  </Button>
                ) : null}
                {(isPublished || isRetired) && canEditWorkflows ? <Button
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
                </Button> : null}
                {canReadWorkflows && !design ? <Button
                  size="sm"
                  variant="outline"
                  data-testid="workflow-version-simulate"
                  onClick={() => void simulateVersion()}
                  disabled={!subjectModel || mutations.simulateWorkflow.isPending || mutations.publishVersion.isPending}
                >
                  {isDraft ? "Test draft" : "Simulate"}
                </Button> : null}
                {isPublished && canEditWorkflows ? (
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
                    disabled={mutations.retireVersion.isPending || (!!design && !canManageDesign)}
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
                  {subjectLink ? (
                    <Link href={subjectLink} className="underline underline-offset-4" onClick={recovery.onComplete}>
                      {subjectModel} #{String(subjectId)}
                    </Link>
                  ) : `${subjectModel || "—"} #${String(subjectId ?? "—")}`}
                </dd>
                <dt className="text-muted-foreground">State</dt>
                <dd>{instanceStateTag(row.state) || String(row.stateTag ?? "—")}</dd>
                <dt className="text-muted-foreground">Version</dt>
                <dd>
                  {workflowVersionId && canReadWorkflows ? (
                    <Link
                      href={`/workflows?tab=versions&highlight=${workflowVersionId}`}
                      className="underline underline-offset-4"
                      onClick={() => onOpenChange(false)}
                    >
                      {String(workflowVersionId)}
                    </Link>
                  ) : String(workflowVersionId ?? "—")}
                </dd>
                <dt className="text-muted-foreground">Revision</dt>
                <dd>{String(row.revision ?? "—")}</dd>
              </dl>

              {designerInstance && canReadWorkflows && diagramState.status === "ready" && runtime.events.state.status === "ready" && (
                <WorkflowExecutionTrace design={designerInstance} instance={row}
                  events={runtime.events.rows} nodes={workflowNodes} edges={workflowEdges}
                  versionName={String(executionVersion?.name ?? "Workflow")} />
              )}
              {workflowVersionId && canReadWorkflows ? (
                <WorkflowVersionDiagram versionId={String(workflowVersionId)} workflowNodes={workflowNodes}
                  workflowEdges={workflowEdges} state={diagramState} expanded={diagramOpen}
                  onExpandedChange={setDiagramOpen} outdated={false} simulation={null} traceScope={null}
                  visitedNodes={activity.visited.size ? activity.visited : undefined} t={t} />
              ) : null}
              <WorkflowRunPanel
                {...recovery}
                runtime={runtime}
                activity={activity}
                canManageTimers={can("workflow_timer", "write")}
                canManageOutbox={can("workflow_outbox", "write")}
              />

              {target && !designerInstance && canEditInstance && workflowVersionId && subjectId && signalKeys.length > 0 ? (
                <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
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
                          expectedRevision: target.expectedRevision,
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

              {target && canEditWorkflows && compatiblePlans.length > 0 ? (
                <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
                  <p className="font-medium">Migrate instance</p>
                  <div className="space-y-2">
                    <Label htmlFor="mig-plan">Active plan id</Label>
                    <Select value={migratePlanId} onValueChange={setMigratePlanId}>
                      <SelectTrigger id="mig-plan" data-testid="workflow-instance-migrate-plan">
                        <SelectValue placeholder="Select plan…" />
                      </SelectTrigger>
                      <SelectContent>
                        {compatiblePlans.map((p) => (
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
                      disabled={!selectedPlanId || mutations.preflightMigration.isPending}
                      onClick={() =>
                        void run(() =>
                          mutations.preflightMigration.mutateAsync({
                            companyId: target.companyId,
                            planId: selectedPlanId!,
                            instanceId: target.instanceId,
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
                        !selectedPlanId || !migrateReason.trim() || mutations.migrateInstance.isPending
                      }
                      onClick={() =>
                        void run(() =>
                          mutations.migrateInstance.mutateAsync({
                            companyId: target.companyId,
                            planId: selectedPlanId!,
                            instanceId: target.instanceId,
                            expectedInstanceRevision: target.expectedRevision,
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
                  </div>
                </div>
              ) : null}

              {target && canEditInstance ? <CancelRun {...recovery} /> : null}
            </>
          ) : null}

          {tabId === "operations" ? (
            <PendingTimer {...recovery}
              writable={runtime.timers.state.status === "ready" && can("workflow_timer", "write")} />
          ) : null}

          {tabId === "deadLetters" ? (
            <DeliveryProblem
              {...recovery}
              writable={runtime.deliveries.state.status === "ready" && can("workflow_outbox", "write")}
            />
          ) : null}

          {tabId === "migrations" && canEditWorkflows ? (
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
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}
