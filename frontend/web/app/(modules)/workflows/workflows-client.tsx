"use client"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { useEffect, useMemo, useState } from "react"
import { canUseModuleData, mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import { ModuleView, FormModal, newWorkflowForm, MissingOrganization } from "@lumiere/ui"
import type { FormConfig, ModuleConfig } from "@lumiere/ui"
import { workflowsModuleConfig } from "@/lib/module-dashboard-configs"
import { useWorkflowsModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useWorkflows,
  useWorkflowVersions,
  useWorkflowNodes,
  useWorkflowEdges,
  useWorkflowInstances,
  useWorkflowTimersLate,
  useWorkflowOutboxDead,
  useWorkflowDecisionEvents,
  useWorkflowMigrationPlans,
  useWorkflowMigrationResults,
  useCreateWorkflow,
  usePublishWorkflowVersion,
  useCloneWorkflowVersionToDraft,
  useRetireWorkflowVersion,
  useStartWorkflow,
  useSignalWorkflow,
  useImportWorkflowCsv,
  useCancelWorkflow,
  useSimulateWorkflow,
  useCreateWorkflowMigrationPlan,
  useSetWorkflowMigrationPlanActive,
  usePreflightWorkflowMigration,
  useMigrateWorkflowInstance,
  useFireWorkflowTimer,
  useCancelWorkflowTimer,
  useCancelWorkflowOutbox,
} from "@lumiere/query-hooks/hooks/workflows"
import type { Workflow, WorkflowInstance } from "@lumiere/query-hooks/hooks/workflows"
import { toCreateWorkflowParams } from "@lumiere/erp-shared/workflows-create-params"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { withLinkedPickers, workflowVersionOptions } from "@/lib/linked-options"
import { instanceStateTag, versionStatusTag } from "@/lib/workflow-enum"
import {
  WorkflowsRowDialog,
  type WorkflowRowTab,
} from "./workflows-row-dialog"

interface WorkflowsClientProps {
  initialWorkflows?: Workflow[]
  initialVersions?: Record<string, unknown>[]
  initialInstances?: WorkflowInstance[]
  initialActivities?: Record<string, unknown>[]
  initialWorkitems?: Record<string, unknown>[]
  organizationId?: number
}

type WorkflowsClientLoadedProps = Omit<WorkflowsClientProps, "organizationId"> & {
  organizationId: number
}

export function WorkflowsClient(props: WorkflowsClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <WorkflowsClientLoaded {...props} organizationId={props.organizationId} />
}

function WorkflowsClientLoaded({
  initialWorkflows,
  initialVersions,
  initialInstances,
  organizationId,
}: WorkflowsClientLoadedProps) {
  useWorkflowsModuleSubscription()
  const { t } = useTranslation()
  const baseConfig = useMemo(() => workflowsModuleConfig(t), [t])
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const [quickActionForm, setQuickActionForm] = useState<{
    form: FormConfig
    action: string
  } | null>(null)
  const [rowDialog, setRowDialog] = useState<{
    tabId: WorkflowRowTab
    row: Record<string, unknown>
  } | null>(null)

  const workflowsRead = moduleCollection(useWorkflows(orgId, initialWorkflows))
  const workflows = workflowsRead.rows
  const versionsRead = moduleCollection(useWorkflowVersions(orgId, initialVersions))
  const versionsRaw = versionsRead.rows
  const { data: nodesRaw = [] } = useWorkflowNodes(orgId)
  const { data: edgesRaw = [] } = useWorkflowEdges(orgId)
  const instancesRead = moduleCollection(useWorkflowInstances(orgId, initialInstances))
  const instancesRaw = instancesRead.rows
  const timersRead = moduleCollection(useWorkflowTimersLate(orgId))
  const timersRaw = timersRead.rows
  const outboxRead = moduleCollection(useWorkflowOutboxDead(orgId))
  const outboxRaw = outboxRead.rows
  const { data: eventsRaw = [] } = useWorkflowDecisionEvents(orgId)
  const plansRead = moduleCollection(useWorkflowMigrationPlans(orgId))
  const plansRaw = plansRead.rows
  const resultsRead = moduleCollection(useWorkflowMigrationResults(orgId))
  const resultsRaw = resultsRead.rows

  const versions = useMemo(
    () => {
      const modelByWorkflowId = new Map<string, string>()
      for (const w of workflows) {
        modelByWorkflowId.set(String(w.id), String(w.model ?? ""))
      }
      return versionsRaw.map((row) => {
        const workflowId = String(row.workflowId ?? row.workflow_id ?? "")
        return {
          ...row,
          statusTag: versionStatusTag(row.status),
          draftRevision: row.draftRevision ?? row.draft_revision,
          schemaVersion: row.schemaVersion ?? row.schema_version,
          workflowId: row.workflowId ?? row.workflow_id,
          model: row.model ?? modelByWorkflowId.get(workflowId) ?? "",
        }
      })
    },
    [versionsRaw, workflows],
  )

  const instances = useMemo(
    () =>
      instancesRaw.map((row) => ({
        ...row,
        stateTag: instanceStateTag(row.state),
        subjectModel: row.subjectModel,
        subjectId: row.subjectId,
        workflowVersionId: row.workflowVersionId,
        startedAt: row.startedAt,
        companyId: row.companyId,
      })) as Record<string, unknown>[],
    [instancesRaw],
  )

  const instanceRevisionById = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of instances) {
      map.set(String(row.id), Number(row.revision ?? 0))
    }
    return map
  }, [instances])

  const operations = useMemo(
    () =>
      timersRaw.map((row) => {
        const instanceId = String(row.instanceId ?? row.instance_id ?? "")
        return {
          ...row,
          instanceId: row.instanceId ?? row.instance_id,
          dueAt: row.dueAt ?? row.due_at,
          semanticKey: row.semanticKey ?? row.semantic_key,
          companyId: row.companyId ?? row.company_id,
          instanceRevision: instanceRevisionById.get(instanceId) ?? 0,
        }
      }) as Record<string, unknown>[],
    [timersRaw, instanceRevisionById],
  )

  const deadLetters = useMemo(
    () =>
      outboxRaw.map((row) => ({
        ...row,
        instanceId: row.instanceId ?? row.instance_id,
        actionKey: row.actionKey ?? row.action_key,
        errorSummary: row.errorSummary ?? row.error_summary,
        companyId: row.companyId ?? row.company_id,
      })) as Record<string, unknown>[],
    [outboxRaw],
  )

  const migrations = useMemo(
    () =>
      plansRaw.map((row) => ({
        ...row,
        workflowId: row.workflowId ?? row.workflow_id,
        sourceWorkflowVersionId:
          row.sourceWorkflowVersionId ?? row.source_workflow_version_id,
        targetWorkflowVersionId:
          row.targetWorkflowVersionId ?? row.target_workflow_version_id,
        compatibilityTag: row.compatibilityTag ?? row.compatibility_tag,
        companyId: row.companyId ?? row.company_id,
      })) as Record<string, unknown>[],
    [plansRaw],
  )

  const migrationResults = useMemo(
    () =>
      resultsRaw.map((row) => ({
        ...row,
        planId: row.planId ?? row.plan_id,
        instanceId: row.instanceId ?? row.instance_id,
        outcomeTag: row.outcomeTag ?? row.outcome_tag,
        priorInstanceRevision:
          row.priorInstanceRevision ?? row.prior_instance_revision,
        nextInstanceRevision: row.nextInstanceRevision ?? row.next_instance_revision,
        errorSummary: row.errorSummary ?? row.error_summary,
      })) as Record<string, unknown>[],
    [resultsRaw],
  )

  const activePlans = useMemo(
    () =>
      migrations.filter((p) => p.active === true || p.active === "true"),
    [migrations],
  )

  const createWorkflow = useCreateWorkflow(orgId, operatingCompanyId)
  const publishVersion = usePublishWorkflowVersion(orgId, operatingCompanyId)
  const cloneVersion = useCloneWorkflowVersionToDraft(orgId, operatingCompanyId)
  const retireVersion = useRetireWorkflowVersion(orgId, operatingCompanyId)
  const startWorkflow = useStartWorkflow(orgId)
  const signalWorkflow = useSignalWorkflow(orgId)
  const importWorkflowCsv = useImportWorkflowCsv(orgId)
  const cancelWorkflow = useCancelWorkflow(orgId)
  const simulateWorkflow = useSimulateWorkflow(orgId)
  const createMigrationPlan = useCreateWorkflowMigrationPlan(orgId)
  const setPlanActive = useSetWorkflowMigrationPlanActive(orgId, operatingCompanyId)
  const preflightMigration = usePreflightWorkflowMigration(orgId)
  const migrateInstance = useMigrateWorkflowInstance(orgId)
  const fireTimer = useFireWorkflowTimer(orgId)
  const cancelTimer = useCancelWorkflowTimer(orgId)
  const cancelOutbox = useCancelWorkflowOutbox(orgId)

  const migrationPlanBaseForm = useMemo<FormConfig>(
    () => ({
      id: "create-migration-plan",
      title: "New migration plan",
      description:
        "Map a published source version to a published target. Identity node/edge mappings are generated from the source graph.",
      sections: [
        {
          id: "plan",
          title: "Versions",
          fields: [
            {
              id: "workflowId",
              name: "workflowId",
              type: "number",
              label: "Workflow id",
              required: true,
              width: "1/2",
            },
            {
              id: "sourceWorkflowVersionId",
              name: "sourceWorkflowVersionId",
              type: "number",
              label: "Source version id",
              required: true,
              width: "1/2",
            },
            {
              id: "targetWorkflowVersionId",
              name: "targetWorkflowVersionId",
              type: "number",
              label: "Target version id",
              required: true,
              width: "1/2",
            },
            {
              id: "active",
              name: "active",
              type: "checkbox",
              label: "Activate immediately",
              width: "1/2",
            },
          ],
        },
      ],
    }),
    [],
  )

  const migrationPlanForm = useMemo<FormConfig>(() => {
    const pickers = workflowVersionOptions(
      workflows as unknown as Record<string, unknown>[],
      versionsRaw as unknown as Record<string, unknown>[],
    )
    return withLinkedPickers(migrationPlanBaseForm, {
      workflowId: pickers.workflowId,
      sourceWorkflowVersionId: pickers.versionId,
      targetWorkflowVersionId: pickers.versionId,
    })
  }, [migrationPlanBaseForm, workflows, versionsRaw])

  const liveSections = useMemo(() => {
    const published = versions.filter((v) => v.statusTag === "Published").length
    const activeInst = instances.filter((i) => i.stateTag === "Active").length
    const completeInst = instances.filter((i) => i.stateTag === "Completed").length
    const cancelledInst = instances.filter((i) => i.stateTag === "Cancelled").length

    return mapDashboardWidgets(baseConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                {
                  label: t("workflows.dashboard.totalWorkflows"),
                  value: String(workflows.length),
                  icon: "GitBranch",
                },
                {
                  label: t("workflows.dashboard.active", { defaultValue: "Published versions" }),
                  value: String(published),
                  icon: "CheckCircle",
                },
                {
                  label: t("workflows.dashboard.activeInstances"),
                  value: String(activeInst),
                  icon: "Play",
                },
                {
                  label: t("workflows.dashboard.completed"),
                  value: String(completeInst + cancelledInst),
                  icon: "Flag",
                },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            new_workflow: () =>
              setQuickActionForm({ form: newWorkflowForm(t), action: "createWorkflow" }),
            import_workflow_csv: () =>
              setQuickActionForm({
                form: {
                  id: "import-csv-quick",
                  title: t("workflows.forms.importCsv.title"),
                  description: t("workflows.forms.importCsv.description"),
                  sections: [
                    {
                      id: "csv",
                      title: t("workflows.forms.importCsv.sections.data"),
                      fields: [
                        {
                          id: "csvData",
                          name: "csvData",
                          type: "textarea",
                          label: t("workflows.forms.importCsv.fields.csvData"),
                          required: true,
                          rows: 10,
                          width: "full",
                        },
                      ],
                    },
                  ],
                },
                action: "importWorkflowCsv",
              }),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({
                ...a,
                onClick: handlers[a.id],
              })),
            },
          }
        }
        return w
          })
  }, [workflows, versions, instances, baseConfig, t])

  const config = useMemo<ModuleConfig>(
    () => ({
      ...baseConfig,
      tabs: withDashboardSections(baseConfig, liveSections).tabs.map((tab) => {
        if (
          (tab.id === "instances" && instancesRead.state.status === "ready") ||
          (tab.id === "operations" &&
            timersRead.state.status === "ready" &&
            instancesRead.state.status === "ready") ||
          (tab.id === "deadLetters" && outboxRead.state.status === "ready")
        ) {
          return {
            ...tab,
            primaryAction: (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                title={t("workflows.liveQueueHint", {
                  defaultValue: "Live workflow operational queue.",
                })}
              >
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {t("common.live", { defaultValue: "Live" })}
              </span>
            ),
          }
        }
        return tab
      }),
    }),
    [
      liveSections,
      baseConfig,
      migrationPlanForm,
      instancesRead.state.status,
      timersRead.state.status,
      outboxRead.state.status,
      t,
    ],
  )

  const data = useMemo(
    () => ({
      workflows: workflows as unknown as Record<string, unknown>[],
      versions: versions as unknown as Record<string, unknown>[],
      instances,
      operations,
      deadLetters,
      migrations,
      migrationResults,
    }),
    [
      workflows,
      versions,
      instances,
      operations,
      deadLetters,
      migrations,
      migrationResults,
    ],
  )

  const dataState = {
    dashboard: mergeModuleStates([workflowsRead.state, versionsRead.state, instancesRead.state]),
    workflows: workflowsRead.state,
    versions: versionsRead.state,
    instances: instancesRead.state,
    // Late timers carry the owning instance revision used by fire/cancel.
    operations: mergeModuleStates([timersRead.state, instancesRead.state]),
    deadLetters: outboxRead.state,
    migrations: plansRead.state,
    migrationResults: resultsRead.state,
  }
  const actionTabs: Record<string, keyof typeof dataState> = {
    createWorkflow: "workflows", importWorkflowCsv: "workflows", createMigrationPlan: "migrations",
  }
  const actionUsable = (action: string) => {
    const tab = actionTabs[action]
    return tab == null || canUseModuleData(dataState[tab])
  }
  const quickActionUsable = quickActionForm == null || actionUsable(quickActionForm.action)
  const rowDialogUsable = rowDialog == null || canUseModuleData(dataState[rowDialog.tabId])
  useEffect(() => {
    // Dialogs close when the collection they act on becomes denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!rowDialogUsable) setRowDialog(null)
  }, [quickActionUsable, rowDialogUsable])

  const handleFormSubmit = (_tabId: string, action: string, formData: Record<string, unknown>) => {
    if (!actionUsable(action)) throw new Error("Required data is unavailable. Refresh and try again.")
    if (action === "createWorkflow") {
      const payload = toCreateWorkflowParams(formData)
      if (!payload) return
      createWorkflow.mutate(payload)
      return
    }
    if (action === "importWorkflowCsv") {
      const csv = String(formData.csvData ?? "")
      if (!csv.trim()) return
      importWorkflowCsv.mutate(csv)
      return
    }
    if (action === "createMigrationPlan") {
      if (operatingCompanyId == null) return
      const workflowId = Number(formData.workflowId)
      const sourceId = Number(formData.sourceWorkflowVersionId)
      const targetId = Number(formData.targetWorkflowVersionId)
      if (!workflowId || !sourceId || !targetId) return
      const sourceNodes = nodesRaw.filter(
        (n) => Number(n.workflowVersionId ?? n.workflow_version_id) === sourceId,
      )
      const sourceEdges = edgesRaw.filter(
        (e) => Number(e.workflowVersionId ?? e.workflow_version_id) === sourceId,
      )
      createMigrationPlan.mutate({
        companyId: BigInt(operatingCompanyId),
        workflowId: BigInt(workflowId),
        sourceWorkflowVersionId: BigInt(sourceId),
        targetWorkflowVersionId: BigInt(targetId),
        nodeMappings: sourceNodes.map((n) => {
          const key = String(n.nodeKey ?? n.node_key)
          return { fromNodeKey: key, toNodeKey: key }
        }),
        forkMappings: [],
        edgeMappings: sourceEdges.map((e) => {
          const key = String(e.edgeKey ?? e.edge_key)
          return { fromEdgeKey: key, toEdgeKey: key }
        }),
        active: Boolean(formData.active),
      })
    }
  }

  return (
    <>
      <ModuleView
        config={config}
        data={data}
        dataState={dataState}
        onFormSubmit={handleFormSubmit}
        onRowClick={(tabId, row) => {
          const allowed: WorkflowRowTab[] = [
            "workflows",
            "versions",
            "instances",
            "operations",
            "deadLetters",
            "migrations",
            "migrationResults",
          ]
          if (allowed.includes(tabId as WorkflowRowTab)) {
            setRowDialog({ tabId: tabId as WorkflowRowTab, row })
          }
        }}
      />
      <FormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? newWorkflowForm(t)}
        onSubmit={(formData) => {
          if (quickActionForm) {
            handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      <WorkflowsRowDialog
        key={rowDialog ? `${rowDialog.tabId}-${String(rowDialog.row.id)}` : "closed"}
        open={rowDialog !== null && rowDialogUsable}
        onOpenChange={(open) => !open && setRowDialog(null)}
        tabId={rowDialog?.tabId ?? null}
        row={rowDialog?.row ?? null}
        t={t}
        decisionEvents={eventsRaw as Record<string, unknown>[]}
        activePlans={activePlans}
        workflowEdges={edgesRaw as Record<string, unknown>[]}
        operatingCompanyId={operatingCompanyId}
        mutations={{
          publishVersion,
          cloneVersion,
          retireVersion,
          startWorkflow,
          signalWorkflow,
          cancelWorkflow,
          simulateWorkflow,
          setPlanActive,
          preflightMigration,
          migrateInstance,
          fireTimer,
          cancelTimer,
          cancelOutbox,
        }}
      />
    </>
  )
}
