"use client"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import { useSearchParams } from "next/navigation"
import { canUseModuleData, mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import { ModuleView, FormModal, newWorkflowForm, MissingOrganization, useRBAC } from "@lumiere/ui"
import { buttonVariants } from "@lumiere/ui/components/button"
import { workflowImportCsvForm } from "@lumiere/ui/lib/workflows-form-configs"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useErpSession } from "@lumiere/erp-session"
import { inRunScope } from "./workflow-run-inspection"
import { simulationScope } from "./workflow-simulation-bookmark"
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
} from "@lumiere/query-hooks/hooks/workflows"
import type { Workflow, WorkflowInstance } from "@lumiere/query-hooks/hooks/workflows"
import { toCreateWorkflowParams } from "@lumiere/erp-shared/workflows-create-params"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { instanceStateTag, versionStatusTag } from "@/lib/workflow-enum"
import {
  WorkflowsRowDialog,
  type WorkflowRowTab,
} from "./workflows-row-dialog"

const WorkflowBuilder = dynamic(() => import("./workflow-builder"), { ssr: false })

const workflowCreatePermission = { resource: "workflow", action: "create" } as const
const workflowWritePermission = { resource: "workflow", action: "write" } as const

function inWorkflowCompany(value: unknown, operatingCompanyId: number | null): boolean {
  const companyId = parseStrictU64(operatingCompanyId)
  return value == null || (companyId != null && parseStrictU64(value) === companyId)
}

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
  const { identity, activeCompanyReady } = useErpSession()
  const { checkPermission, permissionsReady } = useRBAC()
  const permissionsSettled = activeCompanyReady !== false && permissionsReady !== false
  const canCreate = permissionsSettled && checkPermission("workflow", "create").allowed
  const canEdit = permissionsSettled && checkPermission("workflow", "write").allowed
  const canOpenApprovals = permissionsReady !== false && checkPermission("module:workflows", "read").allowed
  const searchParams = useSearchParams()
  const selectedVersionId = searchParams?.get("tab") === "versions" ? searchParams.get("highlight") : null
  const selectVersion = (id: string | null) => {
    const url = new URL(window.location.href)
    if (id === null) {
      url.searchParams.delete("highlight")
      window.history.replaceState(null, "", url)
    } else {
      url.searchParams.set("tab", "versions")
      url.searchParams.set("highlight", id)
      window.history.pushState(null, "", url)
    }
  }
  const [quickActionForm, setQuickActionForm] = useState<{
    form: FormConfig
    action: string
    companyId: number | null
  } | null>(null)
  const [rowDialog, setRowDialog] = useState<{
    tabId: WorkflowRowTab
    rowId: unknown
    companyId: number | null
  } | null>(null)

  const workflowsRead = moduleCollection(useWorkflows(orgId, initialWorkflows))
  const workflows = workflowsRead.rows
  const versionsRead = moduleCollection(useWorkflowVersions(orgId, initialVersions))
  const versionsRaw = versionsRead.rows
  const nodesRead = moduleCollection(useWorkflowNodes(orgId))
  const edgesRead = moduleCollection(useWorkflowEdges(orgId))
  const nodesRaw = nodesRead.rows
  const edgesRaw = edgesRead.rows
  const instancesRead = moduleCollection(useWorkflowInstances(orgId, initialInstances))
  const instancesRaw = instancesRead.rows
  const timersRead = moduleCollection(useWorkflowTimersLate(orgId))
  const timersRaw = timersRead.rows
  const outboxRead = moduleCollection(useWorkflowOutboxDead(orgId))
  const outboxRaw = outboxRead.rows
  const eventsRead = moduleCollection(useWorkflowDecisionEvents(orgId))
  const plansRead = moduleCollection(useWorkflowMigrationPlans(orgId))
  const plansRaw = plansRead.rows
  const resultsRead = moduleCollection(useWorkflowMigrationResults(orgId))
  const resultsRaw = resultsRead.rows

  const versions = useMemo<Record<string, unknown>[]>(
    () => {
      const modelByWorkflowId = new Map<string, string>()
      for (const w of workflows) {
        modelByWorkflowId.set(String(w.id), String(w.model ?? ""))
      }
      if (activeCompanyReady === false) return []
      return versionsRaw.filter((row) =>
        inWorkflowCompany(row.companyId ?? row.company_id, operatingCompanyId),
      ).map((row) => {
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
    [activeCompanyReady, operatingCompanyId, versionsRaw, workflows],
  )

  const runtimeCompany = activeCompanyReady === false ? null : operatingCompanyId
  const instances = useMemo(
    () =>
      instancesRaw.filter(row => inRunScope(row, organizationId, runtimeCompany)).map((row) => ({
        ...row,
        stateTag: instanceStateTag(row.state),
        subjectModel: row.subjectModel,
        subjectId: row.subjectId,
        workflowVersionId: row.workflowVersionId,
        startedAt: row.startedAt,
        companyId: row.companyId,
      })) as Record<string, unknown>[],
    [instancesRaw, organizationId, runtimeCompany],
  )

  const instanceById = useMemo(
    () => new Map(instances.map(row => [String(row.id), row])),
    [instances],
  )

  const operations = useMemo(
    () =>
      timersRaw.filter(row => inRunScope(row, organizationId, runtimeCompany)).map((row) => {
        const instanceId = String(row.instanceId ?? row.instance_id ?? "")
        return {
          ...row,
          instanceId: row.instanceId ?? row.instance_id,
          dueAt: row.dueAt ?? row.due_at,
          semanticKey: row.semanticKey ?? row.semantic_key,
          companyId: row.companyId ?? row.company_id,
          instanceRevision: instanceById.get(instanceId)?.revision,
          instanceActive: instanceById.get(instanceId)?.stateTag === "Active",
        }
      }) as Record<string, unknown>[],
    [timersRaw, instanceById, organizationId, runtimeCompany],
  )

  const deadLetters = useMemo(
    () =>
      outboxRaw.filter(row => inRunScope(row, organizationId, runtimeCompany)).map((row) => ({
        ...row,
        instanceId: row.instanceId ?? row.instance_id,
        actionKey: row.actionKey ?? row.action_key,
        errorSummary: row.errorSummary ?? row.error_summary,
        companyId: row.companyId ?? row.company_id,
      })) as Record<string, unknown>[],
    [outboxRaw, organizationId, runtimeCompany],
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

  const liveSections = useMemo(() => {
    const companyWorkflows = workflows.filter((row) => inWorkflowCompany(row.companyId, operatingCompanyId))
    const companyInstances = instances.filter((row) => inWorkflowCompany(row.companyId, operatingCompanyId))
    const activeDefinitions = new Set(versions.filter((v) => v.statusTag === "Published").map((v) => String(v.workflowId)))
    const activeInst = companyInstances.filter((i) => i.stateTag === "Active").length
    const completeInst = companyInstances.filter((i) => i.stateTag === "Completed").length

    return mapDashboardWidgets(baseConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                {
                  label: t("workflows.dashboard.totalWorkflows"),
                  value: String(companyWorkflows.length),
                  icon: "GitBranch",
                },
                {
                  label: t("workflows.dashboard.active"),
                  value: String(activeDefinitions.size),
                  icon: "CheckCircle",
                },
                {
                  label: t("workflows.dashboard.activeInstances"),
                  value: String(activeInst),
                  icon: "Play",
                },
                {
                  label: t("workflows.dashboard.completed"),
                  value: String(completeInst),
                  icon: "Flag",
                },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            new_workflow: () =>
              setQuickActionForm({
                form: newWorkflowForm(t),
                action: "createWorkflow",
                companyId: operatingCompanyId,
              }),
            import_workflow_csv: () =>
              setQuickActionForm({
                form: workflowImportCsvForm(t),
                action: "importWorkflowCsv",
                companyId: operatingCompanyId,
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
      }).filter((section) => canCreate || section.id !== "wf-quick-actions-section")
  }, [workflows, versions, instances, baseConfig, canCreate, operatingCompanyId, t])

  const builderState = mergeModuleStates([workflowsRead.state, versionsRead.state, nodesRead.state, edgesRead.state])
  const config = useMemo<ModuleConfig>(
    () => ({
      ...baseConfig,
      tabs: withDashboardSections(baseConfig, liveSections).tabs.flatMap<ModuleConfig["tabs"][number]>((tab) => {
        if (tab.id === "versions" && identity && operatingCompanyId && canEdit && checkPermission("workflow", "read").allowed) {
          return [{
            id: "builder",
            label: t("workflows.builder.title"),
            type: "custom" as const,
            customContent: builderState.status === "ready" ? (
              <WorkflowBuilder
                key={JSON.stringify([identity, organizationId, operatingCompanyId])}
                org={orgId}
                company={operatingCompanyId}
                identity={identity}
                workflows={workflows}
                versions={versions}
                canCreate={canCreate}
              />
            ) : null,
          }, tab]
        }
        if (tab.id === "workflows") return { ...tab, createPermission: workflowCreatePermission }
        if (tab.id === "migrations") return { ...tab, createPermission: workflowWritePermission }
        if (tab.id === "dashboard" && canOpenApprovals) {
          return {
            ...tab,
            primaryAction: (
              <Link href="/approvals" className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("aiChat.native.approvals")}
              </Link>
            ),
          }
        }
        return tab
      }),
    }),
    [liveSections, baseConfig, canOpenApprovals, t, identity, operatingCompanyId, canEdit, checkPermission, builderState.status, organizationId, orgId, workflows, versions, canCreate],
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
    builder: builderState,
    dashboard: mergeModuleStates([
      workflowsRead.state,
      versionsRead.state,
      instancesRead.state,
      { status: activeCompanyReady === false ? "loading" : "ready" },
    ]),
    workflows: workflowsRead.state,
    versions: activeCompanyReady === false ? { status: "loading" } as const : versionsRead.state,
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
    if (action === "createMigrationPlan" && !canEdit) return false
    if ((action === "createWorkflow" || action === "importWorkflowCsv") && !canCreate) return false
    return tab == null || canUseModuleData(dataState[tab])
  }
  const quickActionUsable = quickActionForm == null || (
    quickActionForm.companyId === operatingCompanyId && actionUsable(quickActionForm.action)
  )
  const rowDialogUsable = rowDialog == null || (
    activeCompanyReady !== false &&
    rowDialog.companyId === operatingCompanyId &&
    canUseModuleData(dataState[rowDialog.tabId])
  )
  const selectedVersion = selectedVersionId && dataState.versions.status === "ready"
    ? data.versions.find((row) => String(row.id) === selectedVersionId) ?? null
    : null
  const selectedRow = rowDialog && rowDialogUsable
    ? data[rowDialog.tabId].find((row) => String(row.id) === String(rowDialog.rowId))
    : null
  const activeDialog = selectedVersion
    ? { tabId: "versions" as const, row: selectedVersion }
    : rowDialog && selectedRow ? { tabId: rowDialog.tabId, row: selectedRow } : null
  const traceScope = activeDialog?.tabId === "versions" && permissionsSettled && checkPermission("workflow", "read").allowed
    ? simulationScope(identity, organizationId, operatingCompanyId, String(activeDialog.row.id))
    : null
  useEffect(() => {
    // Dialogs close when the collection they act on becomes denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!rowDialogUsable) setRowDialog(null)
  }, [quickActionUsable, rowDialogUsable])

  const handleFormSubmit = async (_tabId: string, action: string, formData: Record<string, unknown>) => {
    if (!actionUsable(action)) throw new Error("This action is unavailable. Refresh and try again.")
    if (action === "createWorkflow") {
      const payload = toCreateWorkflowParams(formData)
      if (!payload) throw new Error("Complete the workflow fields and try again.")
      await createWorkflow.mutateAsync(payload)
      return
    }
    if (action === "importWorkflowCsv") {
      const csv = String(formData.csvData ?? "")
      if (!csv.trim()) throw new Error("Enter the workflow CSV and try again.")
      await importWorkflowCsv.mutateAsync(csv)
      return
    }
    if (action === "createMigrationPlan") {
      if (operatingCompanyId == null) throw new Error("Select an operating company.")
      const workflowId = parseStrictU64(formData.workflowId)
      const sourceId = parseStrictU64(formData.sourceWorkflowVersionId)
      const targetId = parseStrictU64(formData.targetWorkflowVersionId)
      if (!workflowId || !sourceId || !targetId) throw new Error("Enter valid workflow and version IDs.")
      const sourceNodes = nodesRaw.filter(
        (n) => parseStrictU64(n.workflowVersionId ?? n.workflow_version_id) === sourceId,
      )
      const sourceEdges = edgesRaw.filter(
        (e) => parseStrictU64(e.workflowVersionId ?? e.workflow_version_id) === sourceId,
      )
      await createMigrationPlan.mutateAsync({
        companyId: BigInt(operatingCompanyId),
        workflowId,
        sourceWorkflowVersionId: sourceId,
        targetWorkflowVersionId: targetId,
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
        key={`${organizationId}-${operatingCompanyId}`}
        config={config}
        data={data}
        dataState={dataState}
        onFormSubmit={handleFormSubmit}
        onRowClick={(tabId, row) => {
          if (tabId === "versions") {
            selectVersion(String(row.id))
            return
          }
          const allowed: WorkflowRowTab[] = [
            "workflows",
            "instances",
            "operations",
            "deadLetters",
            "migrations",
            "migrationResults",
          ]
          if (allowed.includes(tabId as WorkflowRowTab)) {
            setRowDialog({ tabId: tabId as WorkflowRowTab, rowId: row.id, companyId: operatingCompanyId })
          }
        }}
      />
      {selectedVersionId !== null && dataState.versions.status === "ready" && !selectedVersion ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("common.recordsUnavailable")}
        </p>
      ) : null}
      <FormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? newWorkflowForm(t)}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      <WorkflowsRowDialog
        key={activeDialog ? traceScope ?? `${organizationId}-${operatingCompanyId}-${activeDialog.tabId}-${String(activeDialog.row.id)}` : "closed"}
        traceScope={traceScope}
        open={activeDialog !== null}
        onOpenChange={(open) => {
          if (open) return
          if (selectedVersionId !== null) selectVersion(null)
          setRowDialog(null)
        }}
        tabId={activeDialog?.tabId ?? null}
        row={activeDialog?.row ?? null}
        t={t}
        runtime={{
          events: eventsRead,
          timers: { rows: operations, state: dataState.operations },
          deliveries: { rows: deadLetters, state: dataState.deadLetters },
          instancesReady: dataState.instances.status === "ready",
        }}
        activePlans={activePlans}
        workflowNodes={nodesRaw}
        workflowEdges={edgesRaw}
        diagramState={mergeModuleStates([nodesRead.state, edgesRead.state])}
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
        }}
      />
    </>
  )
}
