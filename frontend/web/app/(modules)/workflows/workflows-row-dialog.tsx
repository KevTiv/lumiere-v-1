"use client"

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
import type { UseMutationResult } from "@tanstack/react-query"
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
import { instanceStateTag, versionStatusTag } from "@/lib/workflow-enum"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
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

function num(row: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = row[k]
    if (v != null && v !== "") return Number(v)
  }
  return 0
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
  decisionEvents?: Record<string, unknown>[]
  activePlans?: Record<string, unknown>[]
  workflowNodes?: readonly WorkflowNodeReadRow[]
  workflowEdges?: readonly WorkflowEdgeReadRow[]
  diagramState?: ModuleDataState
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
  decisionEvents = [],
  activePlans = [],
  workflowNodes = [],
  workflowEdges = [],
  diagramState = { status: "ready" },
  operatingCompanyId,
  traceScope = null,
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

  if (!row || !tabId) return null

  const id = rowId(row)
  const rawDescription = row.description
  const description = rawDescription && typeof rawDescription === "object" && "some" in rawDescription
    ? rawDescription.some
    : rawDescription
  const draftRevision = parseStrictU64(row.draftRevision ?? row.draft_revision)?.toString()
  const companyId = num(row, "companyId", "company_id")
  const workflowId = parseStrictU64(row.workflowId ?? row.workflow_id)
  const workflowVersionId =
    parseStrictU64(tabId === "versions" ? row.id : row.workflowVersionId ?? row.workflow_version_id)
  const subjectModel = String(row.subjectModel ?? row.subject_model ?? row.model ?? "").trim()
  const subjectId = parseStrictU64(row.subjectId ?? row.subject_id)
  const isDraft = versionStatusTag(row.status) === "Draft" || row.statusTag === "Draft"
  const isPublished =
    versionStatusTag(row.status) === "Published" || row.statusTag === "Published"
  const isRetired = versionStatusTag(row.status) === "Retired" || row.statusTag === "Retired"
  const isActive = instanceStateTag(row.state) === "Active" || row.stateTag === "Active"
  const signalKeys = workflowVersionSignals(workflowVersionId, workflowEdges)
  const instanceEvents = decisionEvents
    .filter((e) => String(e.instanceId ?? e.instance_id) === id)
    .slice(0, 12)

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
        </ErpModalHeader>

        <ErpModalBody className="text-sm" data-testid={`workflow-row-dialog-${tabId}`}>
          {tabId === "versions" && (
            <AskAboutWorkspaceRecord actionKey="workflows.version.open"
              companyId={Object.hasOwn(row, "companyId") ? row.companyId : row.company_id}
              recordId={row.id} label={String(row.name ?? "")} closeRecord={() => onOpenChange(false)} />
          )}
          {error ? (
            <p
              className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive"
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
              {typeof description === "string" && description.trim() ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {description}
                </p>
              ) : null}
              <details
                open={diagramOpen}
                className="rounded border p-3"
                onToggle={(event) => setDiagramOpen(event.currentTarget.open)}
              >
                <summary className="cursor-pointer font-medium" data-testid="workflow-version-diagram-toggle">
                  {t("workflows.diagram.title", { defaultValue: "Diagram" })}
                </summary>
                {diagramOpen ? (
                  <div className="mt-3">
                    {simulation && simulation.revision !== draftRevision ? (
                      <p role="status" className="mb-2 text-sm text-muted-foreground">
                        {t("workflows.diagram.outdatedTrace")}
                      </p>
                    ) : null}
                    <WorkflowVersionDiagram
                      traceScope={traceScope}
                      versionId={id}
                      workflowNodes={workflowNodes}
                      workflowEdges={workflowEdges}
                      state={diagramState}
                      simulation={canReadWorkflows && simulation?.revision === draftRevision ? simulation : null}
                      t={t}
                    />
                  </div>
                ) : null}
              </details>
              {isPublished &&
              canStartWorkflow &&
              operatingCompanyId != null &&
              workflowId &&
              workflowVersionId &&
              subjectModel ? (
                <div className="space-y-3 rounded border p-3">
                  <p className="font-medium">Start workflow</p>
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
                  <Button
                    size="sm"
                    data-testid="workflow-version-start"
                    disabled={
                      !/^[1-9]\d*$/.test(startSubjectId.trim()) ||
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
              {isDraft && canReadWorkflows ? (
                <details className="rounded border p-3">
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
                    disabled={mutations.publishVersion.isPending || mutations.simulateWorkflow.isPending}
                  >
                    Publish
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
                {canReadWorkflows ? <Button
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
                    disabled={mutations.retireVersion.isPending}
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

              {isActive && canEditInstance && workflowVersionId && subjectId && signalKeys.length > 0 ? (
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

              {isActive && canEditWorkflows ? (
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
                  </div>
                </div>
              ) : null}

              {isActive && canEditInstance ? (
                <Button
                  size="sm"
                  variant="destructive"
                  data-testid="workflow-instance-cancel"
                  onClick={() =>
                    void run(() =>
                      mutations.cancelWorkflow.mutateAsync({
                        companyId: BigInt(companyId),
                        instanceId: BigInt(id),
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

          {tabId === "operations" && can("workflow_timer", "write") ? (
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
              {can("workflow_outbox", "write") ? <Button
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
              </Button> : null}
            </div>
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
