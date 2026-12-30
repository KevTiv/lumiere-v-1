"use client"
import { useSavedImportActions } from "@/lib/use-saved-import-actions"
import { TeamCapacityPanel } from "./team-capacity-panel"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { useCompanyReviewQueue } from "@/lib/use-company-review-queue"
import { accountMoveHref, moduleTabHref, projectTimesheetsHref, workspaceQueueRoutes } from "@lumiere/erp-shared/record-links"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { useProductivitySections } from "@/lib/use-productivity-sections"
import { canUseModuleData, mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import type { KpiTileDef } from "@lumiere/ui/lib/kpi-tiles"
import { withInlineEdits } from "@lumiere/ui/lib/with-inline-edits"

import { useMemo, useState, useCallback, useEffect, useRef } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { assistantRecordQuestion } from "@lumiere/query-hooks/assistant-actions"
import { useOpenErpAiChat } from "@/lib/erp-ai-context"
import type { QueryResourceState } from "@lumiere/api-client"
import { useTranslation } from "@lumiere/i18n"
import {
  EntityLabelsProvider,
  ModuleView,
  FormModal,
  CsvImportModal,
  CSV_IMPORT_CONTRACTS,
  newProjectForm,
  newTaskForm,
  editProjectForm,
  editTaskForm,
  logTimesheetForm,
  newProjectRateCardForm,
  newProjectRateCardLineForm,
  newResourceAllocationForm,
  projectExpenseRebillForm,
  linkSubcontractorCostForm,
  newProjectIntegrationIntentForm,
  queueProjectDeliveryForm,
  MissingOrganization,
  labelsFromRows,
  mergeSelectOptionsForFields,
  projectsCsvImportForm,
  ImportAssistantWizard,
} from "@lumiere/ui"
import type { EntityAction, EntityRow, EntityViewConfig, FormConfig, ModuleConfig, ModuleTab, ProjectsCsvImportKind } from "@lumiere/ui"
import {
  projectsParamsToJson,
  toCreateProjectParams,
  toCreateTaskParams,
  toUpdateProjectParams,
  toUpdateTaskParams,
  toLogTimesheetParams,
  toStartTimesheetTimerParams,
} from "@/lib/projects-create-params"
import { projectsModuleConfig } from "@/lib/module-dashboard-configs"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { commitRecordListFor } from "@lumiere/ui/lib/record-list-context"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { projectTaskState } from "@lumiere/erp-shared/state-registry"
import { taskStateChanges } from "@lumiere/query-hooks/hooks/task-state-command"
import { taskStateForm } from "@lumiere/ui/lib/projects-form-configs"
import { calendarDayKey } from "@lumiere/ui/lib/calendar-dates"
import { taskStateBadges } from "@lumiere/ui/lib/project-task-state"
import { listRouteFromQuery } from "@/lib/record-list-route"
import { getProjectFieldValue, projectRecordHref, projectRowClickTarget } from "./project-record"
import { useProjectsModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useProjects,
  useTasks,
  useTimesheets,
  useTimesheetsToValidate,
  useTimesheetsUnbilled,
  useProjectRateCards,
  useCreateProject,
  useCreateTask,
  useCreateTimesheet,
  useCreateProjectRateCard,
  useCreateProjectRateCardLine,
  useCreateResourceAllocation,
  useCreateProjectMilestone,
  useResourceAllocations,
  useResourceCapacityByEmployee,
  useProjectMarginByProject,
  useResourceUtilisationByEmployee,
  useProjectMilestones,
  useHrResources,
  useHrSkills,
  useHrEmployeeSkills,
  useUpdateProject,
  useUpdateTask,
  useUpdateTaskState,
  useStartTimesheetTimer,
  useStopTimesheetTimer,
  useSetProjectActive,
  useToggleProjectFavorite,
  useSetTaskParent,
  useAssignTaskUsers,
  useTaskAssignees,
  useBillTimesheets,
  useTimesheetApprovals,
  useEmployees,
  useProjectsCsvImportMutations,
  useCapacityForecastByEmployee,
  useProjectEarnedValueByProject,
  useProjectIntegrationIntents,
  useLinkSubcontractorCost,
  useCreateProjectIntegrationIntent,
  useQueueProjectDelivery,
  useRefreshCapacityForecast,
  useRefreshProjectEarnedValue,
  type ProjectProject,
  type ProjectTask,
  type ProjectTimesheet,
} from "@lumiere/query-hooks/hooks/projects"
import {
  useCreateExpenseProjectRebill,
  useExpenseSheets,
} from "@lumiere/query-hooks/hooks/expenses"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import { useProducts, useUoms } from "@lumiere/query-hooks/hooks/inventory"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { usePricelists, type ProductPricelist } from "@lumiere/query-hooks/hooks/sales"
import { usePurchaseOrderLines, usePurchaseOrders } from "@lumiere/query-hooks/hooks/purchasing"
import { recordOptions, withLinkedPickers } from "@/lib/linked-options"
import { useContacts, type Contact } from "@lumiere/query-hooks/hooks/crm"
import { taskAssigneeIds } from "@lumiere/query-hooks/hooks/task-assignment"
import { useAccountAccounts, useAccountJournals } from "@lumiere/query-hooks/hooks/accounting"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import {
  pricelistRowsToSelectOptions,
  contactRowsToPartnerSelectOptions,
  projectRowsToSelectOptions,
  taskRowsToSelectOptions,
  taskStagePairOptionsFromTasks,
  accountJournalRowsToSelectOptions,
  accountAccountRowsToSelectOptions,
  employeeRowsToSelectOptions,
  uomRowsToSelectOptions,
  currencyOptionsFromRows,
} from "@/lib/form-lookup"
import {
  ProjectGanttPanel,
  ResourceAllocationPanel,
  ResourceUtilisationPanel,
} from "./projects-panels"
import { allowedDeliveryTypes, deliveryProject } from "@lumiere/query-hooks/hooks/project-delivery"
import { AdvancedPsaPanel } from "./advanced-psa-panel"
import { TimesheetCapturePanel } from "./timesheet-capture-panel"
import { eligibleTimesheet } from "./timesheet-review"
import { TimesheetReviewDialog, type TimesheetSelection } from "./timesheet-review-dialog"
import {
  enqueueTimesheetCapture,
  getOrCreateTimesheetCaptureDeviceId,
  markTimesheetCaptureError,
  markTimesheetCaptureSynced,
  newTimesheetClientRequestId,
} from "@/lib/timesheet-capture-outbox"

export { PROJECTS_UI_REDUCERS } from "@/lib/projects-ui-reducers"

interface ProjectsClientProps {
  initialProjects?: ProjectProject[]
  initialTasks?: ProjectTask[]
  initialTimesheets?: ProjectTimesheet[]
  initialPricelists?: ProductPricelist[]
  initialContactsState?: QueryResourceState<Contact>
  organizationId?: number
}

type ProjectsClientLoadedProps = Omit<ProjectsClientProps, "organizationId"> & {
  organizationId: number
}

type ModalState =
  | { type: null }
  | { type: 'create'; form: FormConfig; action: string }
  | { type: 'edit'; form: FormConfig; action: string; entityId: string | number }
  | { type: 'timesheet'; form: FormConfig; action: string }

type LifecycleModalState =
  | { type: null }
  | { type: "taskState"; rows: EntityRow[]; form: FormConfig }
  | { type: "taskParent"; rows: EntityRow[]; form: FormConfig }
  | { type: "assignUsers"; rows: EntityRow[]; form: FormConfig }
  | { type: "billTimesheets"; rows: EntityRow[]; form: FormConfig }
  | { type: "expenseRebill"; rows: EntityRow[]; form: FormConfig }
  | { type: "rateCardLine"; rows: EntityRow[]; form: FormConfig }
  | { type: "resourceAllocation"; rows: EntityRow[]; form: FormConfig }
  | { type: "projectMilestone"; rows: EntityRow[]; form: FormConfig }
  | { type: "subcontractorCost"; rows: EntityRow[]; form: FormConfig }
  | { type: "integrationIntent" | "queueDelivery"; rows: EntityRow[]; form: FormConfig }

const assignUsersForm = (userOptions: Array<{ value: string; label: string; disabled?: boolean }>): FormConfig => ({
  id: "projects-assign-task-users",
  title: "Assign Task Users",
  submitLabel: "Assign users",
  description: "Choose active members of this company. An empty selection clears the assignment on the selected tasks.",
  sections: [
    {
      id: "users",
      fields: [
        {
          id: "user-ids",
          type: "multiselect",
          name: "userIds",
          label: "Assignees",
          defaultValue: [],
          width: "full",
          options: userOptions,
        },
      ],
    },
  ],
})

function buildBillTimesheetsForm(
  journalOptions: Array<{ value: string; label: string; disabled?: boolean }>,
  accountOptions: Array<{ value: string; label: string; disabled?: boolean }>,
  partnerOptions: Array<{ value: string; label: string; disabled?: boolean }>,
): FormConfig {
  return {
    id: "projects-bill-timesheets",
    title: "Bill Timesheets",
    submitLabel: "Bill timesheets",
    sections: [
      {
        id: "billing",
        fields: [
          { id: "journal", type: "select", name: "journalId", label: "Journal", required: true, width: "1/3", options: journalOptions },
          { id: "income-account", type: "select", name: "incomeAccountId", label: "Income account", required: true, width: "1/3", options: accountOptions },
          { id: "partner", type: "select", name: "partnerId", label: "Partner", required: true, width: "1/3", options: partnerOptions },
          { id: "invoice-date", type: "date", name: "invoiceDate", label: "Invoice date", required: true, width: "1/2" },
        ],
      },
    ],
  }
}

function taskParentForm(taskOptions: Array<{ value: string; label: string; disabled?: boolean }>): FormConfig {
  return {
    id: "projects-set-task-parent",
    title: "Set Task Parent",
    submitLabel: "Set parent",
    sections: [
      {
        id: "parent",
        fields: [
          {
            id: "parent-id",
            type: "select",
            name: "parentId",
            label: "Parent task",
            width: "full",
            options: taskOptions,
          },
        ],
      },
    ],
  }
}

function selectedIds(rows: Record<string, unknown>[]): Array<string | number | bigint> {
  return rows
    .map((row) => row.id as string | number | bigint | undefined)
    .filter((id): id is string | number | bigint => id != null && String(id).trim() !== "")
}

function timesheetStatus(row: Record<string, unknown>): string {
  return String(row.validationStatus ?? row.validation_status ?? "")
}

function withTimesheetLifecycleColumns(config: EntityViewConfig): EntityViewConfig {
  if (config.view.mode !== "table") return config
  const existing = new Set(config.view.columns.map((column) => column.key))
  const columns = [...config.view.columns]
  if (!existing.has("validationStatus")) {
    columns.push({
      key: "validationStatus",
      label: "Validation",
      type: "badge",
      badgeVariants: {
        draft: "secondary",
        submitted: "info",
        validated: "success",
        rejected: "destructive",
      },
    })
  }
  if (!existing.has("timesheetInvoiceId")) {
    columns.push({
      key: "timesheetInvoiceId",
      label: "Invoice",
      render: (value, row) => {
        const invoiceId = value ?? row.timesheet_invoice_id
        if (invoiceId == null || String(invoiceId).trim() === "") return "—"
        return (
          <Link
            href={accountMoveHref(String(invoiceId))}
            className="font-medium text-primary underline-offset-4 hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            Invoice {String(invoiceId)}
          </Link>
        )
      },
    })
  }
  return { ...config, view: { ...config.view, columns } }
}

export function ProjectsClient(props: ProjectsClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <ProjectsClientLoaded {...props} organizationId={props.organizationId} />
}

function ProjectsClientLoaded({
  initialProjects,
  initialTasks,
  initialTimesheets,
  initialPricelists,
  initialContactsState,
  organizationId,
}: ProjectsClientLoadedProps) {
  useProjectsModuleSubscription()
  const { t } = useTranslation()
  const session = useErpSession()
  const openAssistant = useOpenErpAiChat()
  const router = useRouter()
  const searchParams = useSearchParams()
  const projectsListHref = moduleTabHref("projects", "projects")
  const projectsReturnHref = listRouteFromQuery(projectsListHref, searchParams.toString())
  const projectsListReturn = projectsReturnHref === projectsListHref ? undefined : projectsReturnHref
  const projectPageHref = useCallback(
    (project: Record<string, unknown>) => projectRecordHref(project, projectsListReturn),
    [projectsListReturn],
  )
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC()
  const taskAuthorizationKey = JSON.stringify({ currentUser, roles, policies })
  const canValidateTimesheets = permissionsReady !== false && checkPermission("project_timesheet", "validate").allowed
  const canAssignTask = permissionsReady !== false && !!currentUser && !!session.identity && session.organizationId === organizationId && session.activeCompanyReady !== false && checkPermission("project_task", "write").allowed
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const savedImport = useSavedImportActions(organizationId, operatingCompanyId)
  const [modal, setModal] = useState<ModalState>({ type: null })
  const [timesheetSelection, setTimesheetSelection] = useState<TimesheetSelection | null>(null)
  const [lifecycleModal, setLifecycleModal] = useState<LifecycleModalState>({ type: null })
  const [lifecycleError, setLifecycleError] = useState<string | null>(null)
  const [csvKind, setCsvKind] = useState<ProjectsCsvImportKind | null>(null)
  const assignmentScopeKey = `${organizationId}:${operatingCompanyId}:${session.identity}:${taskAuthorizationKey}`
  const previousAssignmentScope = useRef(assignmentScopeKey)
  const workspaceScopeKey = `${organizationId}:${operatingCompanyId}:${session.identity}`
  const assigningTasks = useRef(false)
  const [assignmentOnline, setAssignmentOnline] = useState(true)
  useEffect(() => {
    const update = () => setAssignmentOnline(navigator.onLine)
    update()
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update) }
  }, [])
  useEffect(() => {
    if (previousAssignmentScope.current !== assignmentScopeKey) {
      previousAssignmentScope.current = assignmentScopeKey
      setTimesheetSelection(null)
      setLifecycleModal((current) => current.type === "assignUsers" ? { type: null } : current)
    }
  }, [assignmentScopeKey])

  useEffect(() => {
    setModal({ type: null })
    setLifecycleModal({ type: null })
    setLifecycleError(null)
    setCsvKind(null)
  }, [workspaceScopeKey])

  const projectsRead = moduleCollection(useProjects(orgId, initialProjects))
  const projects = projectsRead.rows
  const tasksRead = moduleCollection(useTasks(orgId, initialTasks))
  const tasks = tasksRead.rows
  const timesheetsRead = moduleCollection(useTimesheets(orgId, initialTimesheets))
  const timesheets = timesheetsRead.rows
  const timesheetsToValidateRead = useCompanyReviewQueue(
    "timesheets-to-validate", moduleCollection(useTimesheetsToValidate(orgId)), orgId, operatingCompanyId,
  )
  const timesheetsToValidate = timesheetsToValidateRead.rows
  const timesheetsUnbilledRead = moduleCollection(useTimesheetsUnbilled(orgId))
  const timesheetsUnbilled = timesheetsUnbilledRead.rows
  const rateCardsRead = moduleCollection(useProjectRateCards(orgId))
  const rateCards = rateCardsRead.rows
  const allocationsRead = moduleCollection(useResourceAllocations(orgId))
  const allocations = allocationsRead.rows
  const capacityRead = moduleCollection(useResourceCapacityByEmployee(orgId))
  const capacity = capacityRead.rows
  const projectMarginsRead = moduleCollection(useProjectMarginByProject(orgId))
  const projectMargins = projectMarginsRead.rows
  const utilisationRead = moduleCollection(useResourceUtilisationByEmployee(orgId))
  const utilisation = utilisationRead.rows
  const { data: milestones = [] } = useProjectMilestones(orgId)
  const capacityForecastRead = moduleCollection(useCapacityForecastByEmployee(orgId))
  const capacityForecast = capacityForecastRead.rows
  const earnedValueRead = moduleCollection(useProjectEarnedValueByProject(orgId))
  const earnedValue = earnedValueRead.rows
  const projectIntentsRead = useCompanyReviewQueue(
    "project-integration-intents", moduleCollection(useProjectIntegrationIntents(orgId)), orgId, operatingCompanyId,
  )
  const projectIntents = projectIntentsRead.rows
  const { data: hrResources = [] } = useHrResources(orgId)
  const { data: hrSkills = [] } = useHrSkills(orgId)
  const { data: hrEmployeeSkills = [] } = useHrEmployeeSkills(orgId)
  const { data: expenseSheets = [] } = useExpenseSheets(orgId)
  const employeesRead = moduleCollection(useEmployees(orgId))
  const employees = employeesRead.rows
  const { data: uoms = [] } = useUoms(orgId)
  const { data: pricelists = [] } = usePricelists(orgId, initialPricelists)
  const contactsQuery = useContacts(
    orgId,
    initialContactsState?.status === "ready" || initialContactsState?.status === "empty"
      ? initialContactsState.rows
      : undefined,
  )
  const { data: contacts = [] } = contactsQuery
  const contactsReferenceStatus = contactsQuery.status === "success"
    ? undefined
    : initialContactsState?.status === "denied"
      ? "Access denied"
      : contactsQuery.status === "error" || initialContactsState?.status === "unavailable"
        ? "Unavailable"
        : "Loading"
  const taskAssignees = useTaskAssignees(orgId, operatingCompanyId, undefined, canAssignTask && lifecycleModal.type === "assignUsers", { actorIdentity: session.identity ?? "", authorizationKey: taskAuthorizationKey })
  const { data: accountJournals = [] } = useAccountJournals(orgId)
  const { data: accountAccounts = [] } = useAccountAccounts(orgId)
  const currenciesQuery = useCurrencies()
  const { data: currencies = [] } = currenciesQuery

  const createProject = useCreateProject(orgId, operatingCompanyId)
  const createTask = useCreateTask(orgId, operatingCompanyId)
  const createRateCard = useCreateProjectRateCard(orgId, operatingCompanyId)
  const createRateCardLine = useCreateProjectRateCardLine(orgId, operatingCompanyId)
  const createAllocation = useCreateResourceAllocation(orgId, operatingCompanyId)
  const createMilestone = useCreateProjectMilestone(orgId, operatingCompanyId)
  const linkSubcontractor = useLinkSubcontractorCost(orgId, operatingCompanyId)
  const createProjectIntent = useCreateProjectIntegrationIntent(orgId)
  const deliveryScope = useMemo(() => ({ organizationId: orgId, companyId: operatingCompanyId }), [orgId, operatingCompanyId])
  const deliveryProjects = useMemo(
    () => projects.filter((row) => deliveryProject(row, deliveryScope)),
    [projects, deliveryScope],
  )
  const deliveryTypes = useMemo(
    () => permissionsReady !== false && session.activeCompanyReady !== false && session.organizationId === organizationId
      ? allowedDeliveryTypes((resource, action) => checkPermission(resource, action).allowed)
      : [],
    [permissionsReady, session.activeCompanyReady, session.organizationId, organizationId, checkPermission],
  )
  const canQueueDelivery = deliveryTypes.length > 0 && deliveryProjects.length > 0 && projectsRead.state.status === "ready"
  const queueDelivery = useQueueProjectDelivery(deliveryScope, deliveryProjects, deliveryTypes)
  const refreshForecast = useRefreshCapacityForecast(orgId, operatingCompanyId)
  const canRefreshCapacity = permissionsReady !== false && operatingCompanyId > 0n &&
    session.activeCompanyReady !== false && checkPermission("capacity_forecast_snapshot", "write").allowed
  const refreshCapacity = useCallback(() => {
    refreshForecast.mutate(
      { employeeId: null, periodStart: null, periodEnd: null, metadata: null },
      {
        onError: (error) => showWorkflowToast({
          kind: "error",
          title: "Capacity forecast refresh failed",
          description: error.message,
        }),
      },
    )
  }, [refreshForecast])
  const refreshEvm = useRefreshProjectEarnedValue(orgId, operatingCompanyId)
  const updateProject = useUpdateProject(orgId, operatingCompanyId)
  const updateTask = useUpdateTask(orgId, operatingCompanyId)
  const updateTaskState = useUpdateTaskState(orgId)
  const createTimesheet = useCreateTimesheet(orgId, operatingCompanyId)
  const startTimer = useStartTimesheetTimer(orgId, operatingCompanyId)
  const stopTimer = useStopTimesheetTimer(orgId)
  const setProjectActive = useSetProjectActive(orgId)
  const toggleFavorite = useToggleProjectFavorite(orgId)
  const setTaskParent = useSetTaskParent(orgId)
  const assignTaskUsers = useAssignTaskUsers(orgId)
  const billTimesheets = useBillTimesheets(orgId)
  const timesheetApprovalsRead = useCompanyReviewQueue(
    "project-timesheet-approvals", moduleCollection(useTimesheetApprovals(orgId)), orgId, operatingCompanyId,
  )
  const timesheetApprovals = timesheetApprovalsRead.rows
  const projectRebill = useCreateExpenseProjectRebill(orgId)
  const csvImports = useProjectsCsvImportMutations(orgId, operatingCompanyId)

  const moduleConfig = useMemo(() => projectsModuleConfig(t), [t])

  const addCsvToolbar = (
    ec: EntityViewConfig,
    actions: EntityAction[],
    // Tabs whose row click opens an editor keep selection off the row click;
    // tabs without one (timesheets) need it, or selection actions stay disabled.
    options: { selectOnRowClick?: boolean } = {},
  ): EntityViewConfig => {
    if (ec.view.mode !== "table") return ec
    return {
      ...ec,
      view: {
        ...ec.view,
        rowSelectionToggleOnClick: options.selectOnRowClick ?? false,
        actions,
      },
    }
  }

  const pricelistFieldOptions = useMemo(() => {
    const fromApi = pricelistRowsToSelectOptions(pricelists)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noPricelists"), disabled: true }]
  }, [pricelists, t])

  const partnerFieldOptions = useMemo(() => {
    if (contactsReferenceStatus) {
      return [{ value: "", label: `Contacts: ${contactsReferenceStatus}`, disabled: true }]
    }
    const fromApi = contactRowsToPartnerSelectOptions(contacts)
    const optional = { value: "", label: "—" }
    if (fromApi.length > 0) return [optional, ...fromApi]
    return [{ value: "", label: t("common.lookup.noPartners"), disabled: true }]
  }, [contacts, contactsReferenceStatus, t])

  const employeeFieldOptions = useMemo(() => {
    const fromApi = employeeRowsToSelectOptions(employees as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noEmployees"), disabled: true }]
  }, [employees, t])

  const currencyFieldOptions = useMemo(
    () => currencyOptionsFromRows(currencies),
    [currencies],
  )

  const uomFieldOptions = useMemo(() => {
    const fromApi = uomRowsToSelectOptions(uoms as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noUoms"), disabled: true }]
  }, [uoms, t])

  const journalFieldOptions = useMemo(() => {
    const fromApi = accountJournalRowsToSelectOptions(accountJournals)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noJournals"), disabled: true }]
  }, [accountJournals, t])

  const incomeAccountFieldOptions = useMemo(() => {
    const fromApi = accountAccountRowsToSelectOptions(accountAccounts as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noAccounts"), disabled: true }]
  }, [accountAccounts, t])

  const billTimesheetsFormConfig = useMemo(
    () => buildBillTimesheetsForm(journalFieldOptions, incomeAccountFieldOptions, partnerFieldOptions),
    [journalFieldOptions, incomeAccountFieldOptions, partnerFieldOptions],
  )

  const projectFieldOptions = useMemo(() => {
    const fromApi = projectRowsToSelectOptions(projects)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noProjects"), disabled: true }]
  }, [projects, t])

  const taskFieldOptions = useMemo(() => {
    const fromApi = taskRowsToSelectOptions(tasks)
    const optional = { value: "", label: "—" }
    if (fromApi.length > 0) return [optional, ...fromApi]
    return [{ value: "", label: t("common.lookup.noTasks"), disabled: true }]
  }, [tasks, t])

  const userFieldOptions = useMemo(() => {
    if (!canAssignTask || taskAssignees.isError || !taskAssignees.isSuccess) return []
    return taskAssignees.data.map((option) => ({ value: option.id, label: option.name }))
  }, [taskAssignees.data, taskAssignees.isError, taskAssignees.isSuccess, canAssignTask])

  const assignUsersFormConfig = useMemo(
    () => assignUsersForm(userFieldOptions),
    [userFieldOptions],
  )

  const ganttTab = useMemo(
    () => ({
      id: "gantt",
      label: t("projects.gantt.title"),
      type: "custom" as const,
      customContent: (
        <ProjectGanttPanel
          projects={projects as Record<string, unknown>[]}
          tasks={tasks as Record<string, unknown>[]}
        />
      ),
    }),
    [projects, tasks, t],
  )

  const allocationFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newResourceAllocationForm(t), {
        employeeId: employeeFieldOptions,
        resourceId:
          (hrResources as Record<string, unknown>[]).length > 0
            ? (hrResources as Record<string, unknown>[]).map((r) => ({
                value: String(r.id),
                label: String(r.name ?? r.id),
              }))
            : [{ value: "", label: "No HR resources", disabled: true }],
        projectId: projectFieldOptions,
        taskId: taskFieldOptions,
      }),
    [employeeFieldOptions, hrResources, projectFieldOptions, taskFieldOptions, t],
  )

  const entityLabels = useMemo(
    () => ({
      projectId: labelsFromRows(projects as Record<string, unknown>[]),
      partnerId: labelsFromRows(contacts as Record<string, unknown>[]),
      taskId: labelsFromRows(tasks as Record<string, unknown>[]),
      employeeId: labelsFromRows(employees as Record<string, unknown>[]),
      currencyId: labelsFromRows(currencies as Record<string, unknown>[]),
      rateCardId: labelsFromRows(rateCards as Record<string, unknown>[]),
    }),
    [projects, contacts, tasks, employees, currencies, rateCards],
  )

  const { data: purchaseOrders = [] } = usePurchaseOrders(orgId)
  const { data: purchaseOrderLines = [] } = usePurchaseOrderLines(orgId)
  const { data: products } = useProducts(orgId)
  const subcontractorFormConfig = useMemo(() => {
    const productNames = new Map(products?.map((row) => [String(row.id), row.name]))
    const orders = purchaseOrders.filter((row) => String(row.companyId) === String(operatingCompanyId))
    const orderNames = new Map(orders.map((row) => [String(row.id), row.name]))
    const available = currenciesQuery.isSuccess && currencyFieldOptions.length > 0
    const unavailable = t("projects.forms.subcontractorCost.currencyUnavailable", {
      defaultValue: "Currencies are unavailable. Refresh currency data before linking this cost.",
    })
    const form = mergeSelectOptionsForFields(withLinkedPickers(linkSubcontractorCostForm(t), {
      purchaseOrderId: recordOptions(orders, (row) => row.name),
      purchaseOrderLineId: recordOptions(
        purchaseOrderLines.filter((row) => orderNames.has(String(row.orderId))),
        (row) => [orderNames.get(String(row.orderId)), productNames.get(String(row.productId)), row.productQty].filter(Boolean).join(" · "),
      ),
    }), {
      projectId: projectFieldOptions,
      currencyId: available ? currencyFieldOptions : [{ value: "", label: unavailable, disabled: true }],
    })
    return available ? form : { ...form, description: unavailable }
  }, [projectFieldOptions, currencyFieldOptions, currenciesQuery.isSuccess, purchaseOrders, purchaseOrderLines, products, operatingCompanyId, t])

  const integrationIntentFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProjectIntegrationIntentForm(t), {
        projectId: projectFieldOptions,
      }),
    [projectFieldOptions, t],
  )

  const deliveryForm = useMemo(
    () => mergeSelectOptionsForFields(queueProjectDeliveryForm(t, deliveryTypes), {
      projectId: projectRowsToSelectOptions(deliveryProjects),
    }),
    [deliveryProjects, deliveryTypes, t],
  )

  const milestoneFieldOptions = useMemo(() => {
    const optional = { value: "", label: "—" }
    const fromApi = (milestones as Record<string, unknown>[]).map((m) => ({
      value: String(m.id),
      label: String(m.name ?? m.id),
    }))
    if (fromApi.length > 0) return [optional, ...fromApi]
    return [optional]
  }, [milestones])

  const resourceTab = useMemo(
    () => ({
      id: "resource-allocation",
      label: t("projects.resourceAllocation.title"),
      type: "custom" as const,
      customContent: (
        <ResourceAllocationPanel
          employees={employees as Record<string, unknown>[]}
          projects={projects as Record<string, unknown>[]}
          hrResources={hrResources as Record<string, unknown>[]}
          allocations={allocations as Record<string, unknown>[]}
          capacity={capacity as Record<string, unknown>[]}
          employeeSkills={hrEmployeeSkills as Record<string, unknown>[]}
          skills={hrSkills as Record<string, unknown>[]}
          refreshing={refreshForecast.isPending}
          onRefreshCapacity={canRefreshCapacity ? refreshCapacity : undefined}
          onBookAllocation={() =>
            setLifecycleModal({
              type: "resourceAllocation",
              rows: [],
              form: allocationFormConfig,
            })
          }
        />
      ),
    }),
    [
      employees,
      projects,
      hrResources,
      allocations,
      capacity,
      hrEmployeeSkills,
      hrSkills,
      refreshForecast.isPending,
      canRefreshCapacity,
      refreshCapacity,
      allocationFormConfig,
      t,
    ],
  )

  const utilisationTab = useMemo(
    () => ({
      id: "utilisation",
      label: "Utilisation",
      type: "custom" as const,
      customContent: (
        <ResourceUtilisationPanel
          employees={employees as Record<string, unknown>[]}
          utilisation={utilisation as Record<string, unknown>[]}
        />
      ),
    }),
    [employees, utilisation],
  )

  const advancedTab = useMemo(
    () => ({
      id: "advanced-psa",
      label: "Advanced PSA",
      type: "custom" as const,
      customContent: (
        <div className="space-y-(--group-gap)">
          <AdvancedPsaPanel
            forecast={capacityForecast as Record<string, unknown>[]}
            earnedValue={earnedValue as Record<string, unknown>[]}
            intents={projectIntents as Record<string, unknown>[]}
            projectLabels={entityLabels.projectId}
            employeeLabels={entityLabels.employeeId}
            onLinkSubcontractor={() =>
              setLifecycleModal({
                type: "subcontractorCost",
                rows: [],
                form: subcontractorFormConfig,
              })
            }
            onNewIntent={() =>
              setLifecycleModal({
                type: "integrationIntent",
                rows: [],
                form: integrationIntentFormConfig,
              })
            }
            deliveryScope={deliveryScope}
            onQueueDelivery={canQueueDelivery ? () => {
              setLifecycleError(null)
              setLifecycleModal({ type: "queueDelivery", rows: [], form: deliveryForm })
            } : undefined}
            onRefreshForecast={canRefreshCapacity ? refreshCapacity : undefined}
            refreshing={refreshForecast.isPending}
            onRefreshEvm={async () => {
              try {
                await refreshEvm.mutateAsync({
                  projectIds: [],
                  metadata: null,
                })
              } catch (error) {
                showWorkflowToast({
                  kind: "error",
                  title: "Earned value refresh failed",
                  description: error instanceof Error ? error.message : String(error),
                })
              }
            }}
          />
          <TimesheetCapturePanel organizationId={organizationId} />
        </div>
      ),
    }),
    [
      capacityForecast,
      earnedValue,
      projectIntents,
      entityLabels,
      subcontractorFormConfig,
      integrationIntentFormConfig,
      canQueueDelivery,
      deliveryForm,
      deliveryScope,
      refreshForecast.isPending,
      canRefreshCapacity,
      refreshCapacity,
      refreshEvm,
      organizationId,
    ],
  )

  const approvalTab = useMemo(
    () => ({
      id: "timesheet-approvals",
      label: "Approval Timeline",
      type: "entity" as const,
      entityConfig: {
        id: "timesheet-approvals-table",
        view: {
          mode: "table" as const,
          rowKey: "id",
          searchable: true,
          searchKeys: ["decision", "reason"],
          columns: [
            {
              key: "timesheetId",
              label: "Timesheet ID",
              render: (value: unknown) => value == null ? "—" : (
                <Link
                  href={moduleTabHref("projects", "timesheets", { id: String(value) })}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {String(value)}
                </Link>
              ),
            },
            {
              key: "decision",
              label: "Decision",
              type: "badge" as const,
              badgeVariants: {
                validated: "success",
                rejected: "destructive",
                reopened: "warning",
              },
            },
            { key: "hours", label: "Hours", type: "number" as const, align: "right" as const },
            { key: "reason", label: "Reason" },
            { key: "decidedAt", label: "Date", type: "datetime" as const },
          ],
          emptyMessage: "No approval events yet.",
        },
      } as EntityViewConfig,
    }),
    [],
  )

  const taskStageFieldOptions = useMemo(() => {
    const optional = { value: "", label: "—" }
    const fromPairs = taskStagePairOptionsFromTasks(
      tasks as Record<string, unknown>[],
      projects as Record<string, unknown>[],
    )
    if (fromPairs.length > 0) return [optional, ...fromPairs]
    return [{ value: "", label: t("common.lookup.noTaskStages"), disabled: true }]
  }, [tasks, projects, t])

  const taskParentFormConfig = useMemo(
    () => taskParentForm(taskFieldOptions),
    [taskFieldOptions],
  )

  const projectFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProjectForm(t), {
        pricelistId: pricelistFieldOptions,
        partnerId: partnerFieldOptions,
      }),
    [t, pricelistFieldOptions, partnerFieldOptions],
  )

  const taskFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newTaskForm(t), {
        projectId: projectFieldOptions,
        stageId: taskStageFieldOptions,
        milestoneId: milestoneFieldOptions,
      }),
    [t, projectFieldOptions, taskStageFieldOptions, milestoneFieldOptions],
  )

  const timesheetFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(logTimesheetForm(t), {
        projectId: projectFieldOptions,
        taskId: taskFieldOptions,
        employeeId: employeeFieldOptions,
        currencyId: currencyFieldOptions,
        encodingUomId: uomFieldOptions,
      }),
    [t, projectFieldOptions, taskFieldOptions, employeeFieldOptions, currencyFieldOptions, uomFieldOptions],
  )

  const rateCardFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProjectRateCardForm(t), {
        currencyId: currencyFieldOptions,
        projectId: [{ value: "", label: "—" }, ...projectFieldOptions],
      }),
    [t, currencyFieldOptions, projectFieldOptions],
  )

  const rateCardSelectOptions = useMemo(() => {
    const opts = (rateCards as Record<string, unknown>[]).map((r) => ({
      value: String(r.id ?? ""),
      label: String(r.name ?? r.id ?? ""),
    }))
    if (opts.length > 0) return opts
    return [{ value: "", label: "No rate cards", disabled: true }]
  }, [rateCards])

  const rateCardLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProjectRateCardLineForm(t), {
        rateCardId: rateCardSelectOptions,
        currencyId: currencyFieldOptions,
        employeeId: employeeFieldOptions,
        taskId: taskFieldOptions,
      }),
    [t, rateCardSelectOptions, currencyFieldOptions, employeeFieldOptions, taskFieldOptions],
  )

  const postedSheetOptions = useMemo(() => {
    const opts = (expenseSheets as Record<string, unknown>[])
      .filter((s) => {
        const st = String(s.state ?? "")
        return (st === "Posted" || st === "Done") && s.rebillMoveId == null
      })
      .map((s) => ({
        value: String(s.id ?? ""),
        label: String(s.name ?? s.id ?? ""),
      }))
    if (opts.length > 0) return opts
    return [{ value: "", label: "No posted sheets to rebill", disabled: true }]
  }, [expenseSheets])

  const expenseRebillFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(projectExpenseRebillForm(t), {
        sheetId: postedSheetOptions,
        journalId: journalFieldOptions,
        receivableAccountId: incomeAccountFieldOptions,
        incomeAccountId: incomeAccountFieldOptions,
      }),
    [t, postedSheetOptions, journalFieldOptions, incomeAccountFieldOptions],
  )

  // Helper to build edit form with initial values
  const buildEditProjectForm = useCallback((project: Record<string, unknown>): FormConfig => {
    const base = mergeSelectOptionsForFields(editProjectForm(t), {
      pricelistId: pricelistFieldOptions,
      partnerId: partnerFieldOptions,
    })
    return {
      ...base,
      sections: base.sections.map((section) => ({
        ...section,
        fields: section.fields.map((field) => {
          const updatedField = { ...field, defaultValue: getProjectFieldValue(project, field.name) }
          return updatedField as typeof field
        }),
      })) as typeof base.sections,
    }
  }, [t, pricelistFieldOptions, partnerFieldOptions])

  const buildEditTaskForm = useCallback((task: Record<string, unknown>): FormConfig => {
    const base = mergeSelectOptionsForFields(editTaskForm(t), {
      projectId: projectFieldOptions,
      stageId: taskStageFieldOptions,
      milestoneId: milestoneFieldOptions,
    })
    return {
      ...base,
      sections: base.sections.map((section) => ({
        ...section,
        fields: section.fields.map((field) => {
          const updatedField = { ...field, defaultValue: getTaskFieldValue(task, field.name) }
          return updatedField as typeof field
        }),
      })) as typeof base.sections,
    }
  }, [t, projectFieldOptions, taskStageFieldOptions, milestoneFieldOptions])

  // Row click opens the record's page when it has one (projects); tasks open the edit form.
  const handleRowClick = useCallback((tabId: string, row: Record<string, unknown>) => {
    const target = projectRowClickTarget(tabId, row, projectsListReturn)
    if (target?.kind === "navigate") {
      commitRecordListFor(target.href)
      router.push(target.href)
      return
    }
    if (target?.kind === "editTask") {
      setModal({
        type: 'edit',
        form: buildEditTaskForm(row),
        action: "updateTask",
        entityId: row.id as string | number,
      })
    }
  }, [buildEditTaskForm, projectsListReturn, router])

  const runForSelectedIds = useCallback(
    async (
      rows: Record<string, unknown>[],
      action: (id: string | number | bigint) => Promise<unknown>,
    ) => {
      const ids = selectedIds(rows)
      await Promise.all(ids.map((id) => action(id)))
    },
    [],
  )

  // Live KPI overrides from queue subscriptions + hours
  const liveSections = useMemo(() => {
    const activeProjects = projects.filter(
      (p) => p.active !== false && String(p.lastUpdateStatus) !== "Cancelled",
    ).length
    const totalHoursSpent = timesheets.reduce((s, ts) => s + Number(ts.unitAmount ?? 0), 0)
    const toValidateCount = canValidateTimesheets && timesheetsToValidateRead.state.status === "ready"
      ? timesheetsToValidate.length : null
    const unbilledHours = timesheetsUnbilled.reduce(
      (s, ts) => s + Number(ts.unitAmount ?? 0),
      0,
    )

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                { label: t("projects.dashboard.activeProjects"), value: String(activeProjects), icon: "FolderKanban", onClick: () => router.push("/projects?tab=projects") },
                ...(toValidateCount != null ? [{
                  label: t("projects.timesheets.awaitingReview", { defaultValue: "To validate" }),
                  value: String(toValidateCount),
                  icon: "CheckSquare",
                  testId: "proj-queue-to-validate",
                  onClick: () => router.push(workspaceQueueRoutes.timesheetReview.href),
                }] : []),
                { label: "Unbilled hours", value: `${Math.round(unbilledHours * 10) / 10}h`, icon: "AlertCircle", testId: "proj-queue-unbilled" },
                { label: t("projects.dashboard.hoursLogged"), value: `${Math.round(totalHoursSpent)}h`, icon: "Clock", onClick: () => router.push("/projects?tab=timesheets") },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            create_project: () => setModal({ type: 'create', form: projectFormConfig, action: "createProject" }),
            create_task: () => setModal({ type: 'create', form: taskFormConfig, action: "createTask" }),
            log_timesheet: () => setModal({ type: 'timesheet', form: timesheetFormConfig, action: "logTimesheet" }),
            start_timer: () => setModal({ type: 'timesheet', form: timesheetFormConfig, action: "startTimer" }),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
            },
          }
        }
        if (w.id === "proj-progress-bars") {
          const colors = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))", "hsl(var(--chart-5))"]
          const metrics = projects.slice(0, 5).map((p, i) => {
            const total = Number(p.taskCount ?? 0)
            const closed = Number(p.taskCountClosed ?? 0)
            const progress = total > 0 ? Math.round((closed / total) * 100) : 0
            return {
              label: String(p.name ?? t("projects.dashboard.projectFallback", { number: i + 1 })),
              value: progress,
              max: 100,
              color: colors[i] ?? "hsl(var(--chart-1))",
            }
          })
          return { ...w, data: { metrics } }
        }
        if (w.id === "proj-budget-health") {
          const projectName = new Map(
            projects.map((p) => [String(p.id), String(p.name ?? p.id)]),
          )
          const values = (projectMargins as Record<string, unknown>[])
            .slice(0, 8)
            .map((m) => ({
              project: projectName.get(String(m.projectId ?? "")) ?? String(m.projectId ?? "—"),
              Budget: Math.round(Number(m.budgetPlanned ?? 0)),
              Spent: Math.round(Number(m.budgetActual ?? 0)),
              Margin: Math.round(Number(m.marginPercent ?? 0)),
              href: m.projectId == null ? "/projects?tab=timesheets" : projectTimesheetsHref(String(m.projectId)),
            }))
          return {
            ...w,
            title: "Budget vs actual / margin",
            data: {
              categoryKey: "project",
              series: [
                { name: "Budget", color: "hsl(var(--muted-foreground))" },
                { name: "Spent", color: "hsl(var(--chart-1))" },
              ],
              values,
              testId: "proj-margin-panel",
            },
          }
        }
        if (w.id === "proj-milestones-table") {
          const nowMs = Date.now()
          const fourteenDaysMs = nowMs + 14 * 86400000
          const { badgeLabels } = taskStateBadges(t)
          const upcomingTasks = tasks
            .filter((tk) => {
              if (tk.isClosed) return false
              const deadlineMs = Number(tk.dateDeadline ?? 0) / 1000
              return deadlineMs > nowMs && deadlineMs <= fourteenDaysMs
            })
            .sort((a, b) => Number(a.dateDeadline ?? 0) - Number(b.dateDeadline ?? 0))
            .slice(0, 5)
            .map((tk) => {
              const deadlineMs = Number(tk.dateDeadline ?? 0) / 1000
              const dueStr = new Date(deadlineMs).toLocaleDateString("en", { month: "short", day: "numeric" })
              const proj = projects.find((p) => p.id === tk.projectId)
              const state = projectTaskState.id(tk.state)
              return {
                milestone: String(tk.name ?? ""),
                project: String(proj?.name ?? "—"),
                owner: "—",
                due: dueStr,
                status: state ? badgeLabels[state] : "—",
              }
            })
          return { ...w, data: { ...(w.data as Record<string, unknown>), rows: upcomingTasks } }
        }
        return w
          })
  }, [
    projects,
    tasks,
    timesheets,
    timesheetsToValidate.length,
    timesheetsToValidateRead.state.status,
    timesheetsUnbilled,
    projectMargins,
    canValidateTimesheets,
    router,
    t,
    moduleConfig,
    projectFormConfig,
    taskFormConfig,
    timesheetFormConfig,
  ])

  // "My work" widgets sit under the KPI tiles.
  const productivitySections = useProductivitySections({ organizationId: orgId, tasks, projects, idPrefix: "proj-work" })
  const showCapacity = session.activeCompanyReady === true && operatingCompanyId > 0n && permissionsReady === true &&
    checkPermission("resource_capacity_snapshot", "read").allowed && checkPermission("hr_employee", "read").allowed &&
    employeesRead.state.status === "ready" && capacityRead.state.status === "ready"
  const showBookings = allocationsRead.state.status === "ready" && projectsRead.state.status === "ready" &&
    checkPermission("resource_allocation", "read").allowed && checkPermission("project_project", "read").allowed
  const dashboardSections = useMemo(() => {
    const at = liveSections.findIndex((section) => section.id === "proj-kpis") + 1
    return [
      ...liveSections.slice(0, at),
      ...(showCapacity ? [createPageContentSection({
        id: "team-capacity",
        title: t("operationalWorkspaces.p3.capacity", { defaultValue: "Team capacity" }),
        content: <TeamCapacityPanel key={workspaceScopeKey} scope={{ organizationId: orgId, companyId: operatingCompanyId }}
          employees={employees} snapshots={capacity} allocations={showBookings ? allocations : undefined}
          projects={showBookings ? projects : undefined} />,
      })] : []),
      ...productivitySections,
      ...liveSections.slice(at),
    ]
  }, [liveSections, productivitySections, showCapacity, t, workspaceScopeKey, orgId, operatingCompanyId, employees, capacity, showBookings, allocations, projects])

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    return projectsCsvImportForm(t, csvKind)
  }, [csvKind, t])

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabGroups: [
          { label: t("projects.title", { defaultValue: "Projects" }), tabIds: ["projects", "tasks", "gantt"] },
          { label: t("projects.timesheets.title"), tabIds: ["timesheets", "timesheet-review", "timesheet-approvals"] },
          { label: t("projects.resources.title", { defaultValue: "Resources" }), tabIds: ["resources", "resource-allocation", "utilisation", "rate-cards", "advanced-psa"] },
        ],
        tabs: [
          ...withDashboardSections(moduleConfig, dashboardSections).tabs.flatMap((tab): ModuleTab | ModuleTab[] => {
          if (tab.id === "projects" && tab.entityConfig && tab.entityConfig.view.mode === "table") {
            // Clicking a project row or its name opens the project page; Edit stays in the toolbar.
            const view = tab.entityConfig.view
            return {
              ...tab,
              createForm: projectFormConfig,
              entityConfig: withInlineEdits({
                ...tab.entityConfig,
                view: {
                  ...view,
                  rowSelectionToggleOnClick: false,
                  actions: [
                    ...(view.actions ?? []),
                    {
                      id: "edit-project",
                      label: t("projects.page.edit", { defaultValue: "Edit" }),
                      permission: { resource: "project_project", action: "write" },
                      requiresSelection: true,
                      selection: "single",
                      onClick: (rows) => {
                        const row = rows[0]
                        if (!row) return
                        setModal({
                          type: "edit",
                          form: buildEditProjectForm(row),
                          action: "updateProject",
                          entityId: row.id as string | number,
                        })
                      },
                    },
                    {
                      id: "csv-project",
                      label: t("projects.toolbar.importProjectCsv"),
                      permission: { resource: CSV_IMPORT_CONTRACTS.project.resource, action: "create" },
                      onClick: () => setCsvKind("project"),
                    },
                    ...savedImport("project_project"),
                  ],
                  columns: view.columns.map((column) =>
                    column.key === "name"
                      ? {
                          ...column,
                          render: (_value: unknown, row: EntityRow) => {
                            const href = projectPageHref(row)
                            const shown = String(row.name ?? "").trim()
                            if (!href || !shown) return shown || "—"
                            return (
                              <Link
                                href={href}
                                className="font-medium text-primary hover:underline"
                                data-testid={`project-link-${String(row.id)}`}
                                onClick={(event) => event.stopPropagation()}
                              >
                                {shown}
                              </Link>
                            )
                          },
                        }
                      : column,
                  ),
                },
              }, {
                name: {
                  kind: "text",
                  save: async (row, value) => {
                    const name = String(value).trim()
                    if (!name) throw new Error(t("projects.inlineEdit.nameRequired", { defaultValue: "A project needs a name" }))
                    await updateProject.mutateAsync({ projectId: row.id as string | number, params: { name } })
                  },
                },
              }),
            }
          }
          if (tab.id === "rate-cards" && tab.entityConfig) {
            return {
              ...tab,
              createForm: rateCardFormConfig,
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "add-rate-line",
                  label: "Add rate line",
                  onClick: () => {
                    setLifecycleError(null)
                    setLifecycleModal({
                      type: "rateCardLine",
                      rows: [],
                      form: rateCardLineFormConfig,
                    })
                  },
                },
              ]),
            }
          }
          if (tab.id === "tasks" && tab.entityConfig) {
            return {
              ...tab,
              createForm: taskFormConfig,
              createPermission: { resource: "project_task", action: "create" },
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-task",
                  label: t("projects.toolbar.importTaskCsv"),
                  permission: { resource: "project_task", action: "create" },
                  onClick: () => setCsvKind("task"),
                },
                ...savedImport("project_task"),
                {
                  id: "task-state",
                  permission: { resource: "project_task", action: "write" },
                  label: "Update state",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => projectTaskState.id(row.state) !== undefined),
                  onClick: (rows) => {
                    setLifecycleError(null)
                    setLifecycleModal({ type: "taskState", rows, form: taskStateForm(t) })
                  },
                },
                {
                  id: "task-parent",
                  permission: { resource: "project_task", action: "write" },
                  label: "Set parent",
                  requiresSelection: true,
                  selection: "multiple",
                  onClick: (rows) => {
                    setLifecycleError(null)
                    setLifecycleModal({ type: "taskParent", rows, form: taskParentFormConfig })
                  },
                },
                {
                  id: "assign-users",
                  label: "Assign users",
                  permission: { resource: "project_task", action: "write" },
                  requiresSelection: true,
                  selection: "multiple",
                  onClick: (rows) => {
                    setLifecycleError(null)
                    setLifecycleModal({ type: "assignUsers", rows, form: assignUsersFormConfig })
                  },
                },
              ]),
            }
          }
          if (tab.id === "timesheets" && tab.entityConfig) {
            const question = (row?: EntityRow) => row && session.activeCompanyReady && permissionsReady
              ? assistantRecordQuestion("projects.timesheet.open", {
                id: row.id, companyId: row.companyId ?? row.company_id,
              }, operatingCompanyId, (resource, action) => checkPermission(resource, action).allowed)
              : undefined
            const entityConfig = withTimesheetLifecycleColumns(addCsvToolbar(tab.entityConfig, [
              {
                id: "ask-timesheet",
                label: t("aiChat.workspace.askAboutRecord", { defaultValue: "Ask Lumière" }),
                permission: { resource: "project_timesheet", action: "read" },
                requiresSelection: true,
                selection: "single",
                isApplicable: ([row]) => Boolean(question(row)),
                onClick: ([row]) => {
                  const selection = question(row)
                  if (selection) openAssistant({ selection })
                },
              },
              {
                id: "csv-timesheet",
                label: t("projects.toolbar.importTimesheetCsv"),
                permission: { resource: CSV_IMPORT_CONTRACTS.timesheet.resource, action: "create" },
                onClick: () => setCsvKind("timesheet"),
              },
              ...savedImport("project_timesheet"),
              {
                id: "stop-timer",
                permission: { resource: "project_timesheet", action: "write" },
                label: "Stop timer",
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) =>
                  rows.every((row) => (row.isTimerRunning ?? row.is_timer_running) === true),
                successMessage: t("common.actionCompleted", { action: "Stop timer" }),
                onClick: (rows) => runForSelectedIds(rows, (id) => stopTimer.mutateAsync(id)),
              },
              ...(["validate", "reject", "resubmit"] as const).map((action): EntityAction => ({
                id: action === "resubmit" ? "resubmit-timesheet" : `${action}-timesheets`,
                permission: { resource: "project_timesheet", action: action === "resubmit" ? "write" : "validate" },
                label: t(`projects.timesheets.${action}`),
                requiresSelection: true,
                selection: action === "resubmit" ? "single" : "multiple",
                variant: action === "reject" ? "destructive" : "outline",
                isApplicable: (rows) => rows.length > 0 && rows.every(row =>
                  eligibleTimesheet(row, action, { organizationId: orgId, companyId: operatingCompanyId }, session.identity)),
                onClick: (rows) => setTimesheetSelection({ action, rows, scopeKey: assignmentScopeKey, source: "timesheets" }),
              })),
              {
                id: "bill-timesheets",
                permission: { resource: "account_move", action: "create" },
                label: "Bill",
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) =>
                  rows.every(
                    (row) =>
                      timesheetStatus(row) === "validated" &&
                      (row.timesheetInvoiceId ?? row.timesheet_invoice_id) == null,
                  ),
                onClick: (rows) => {
                  setLifecycleError(null)
                  setLifecycleModal({ type: "billTimesheets", rows, form: billTimesheetsFormConfig })
                },
              },
            ], { selectOnRowClick: true }))
            const timesheetTab: ModuleTab = {
              ...tab,
              createForm: timesheetFormConfig,
              createAction: "logTimesheet",
              createPermission: { resource: "project_timesheet", action: "create" },
              entityConfig,
            }
            if (!canValidateTimesheets || entityConfig.view.mode !== "table") return timesheetTab

            return [timesheetTab, {
              id: "timesheet-review",
              label: t("projects.timesheets.reviewTab", { defaultValue: "Review timesheets" }),
              type: "entity",
              description: t("projects.timesheets.reviewDescription", { defaultValue: "Draft timesheets awaiting manager validation." }),
              entityConfig: {
                ...entityConfig,
                id: "timesheet-review-table",
                view: {
                  ...entityConfig.view,
                  actions: entityConfig.view.actions?.filter(({ id }) =>
                    id === "validate-timesheets" || id === "reject-timesheets" || id === "ask-timesheet"
                  ).map(action => action.id === "ask-timesheet" ? action : {
                    ...action,
                    onClick: (rows: EntityRow[]) => setTimesheetSelection({
                      action: action.id === "validate-timesheets" ? "validate" : "reject",
                      rows, scopeKey: assignmentScopeKey, source: "timesheet-review",
                    }),
                  }),
                  emptyMessage: t("projects.timesheets.reviewEmpty", { defaultValue: "No timesheets are awaiting validation." }),
                },
              },
            }]
          }
          return tab
        }),
          ganttTab,
          resourceTab,
          utilisationTab,
          advancedTab,
          approvalTab,
        ],
      }) as ModuleConfig,
    [
      savedImport,
      moduleConfig,
      ganttTab,
      resourceTab,
      utilisationTab,
      advancedTab,
      approvalTab,
      dashboardSections,
      projectFormConfig,
      taskFormConfig,
      timesheetFormConfig,
      rateCardFormConfig,
      rateCardLineFormConfig,
      expenseRebillFormConfig,
      t,
      runForSelectedIds,
      toggleFavorite,
      setProjectActive,
      taskParentFormConfig,
      assignUsersFormConfig,
      billTimesheetsFormConfig,
      stopTimer,
      assignmentScopeKey,
      orgId,
      session.identity,
      canValidateTimesheets,
      session.activeCompanyReady,
      permissionsReady,
      checkPermission,
      openAssistant,
      updateProject,
      operatingCompanyId,
      buildEditProjectForm,
      projectPageHref,
    ],
  )

  const data = useMemo(
    () => ({
      projects: projects as unknown as Record<string, unknown>[],
      tasks: tasks.map((row) => ({ ...row, state: projectTaskState.id(row.state) })),
      timesheets: timesheets as unknown as Record<string, unknown>[],
      "rate-cards": rateCards as unknown as Record<string, unknown>[],
      resources: employees as unknown as Record<string, unknown>[],
      "timesheet-approvals": timesheetApprovals as unknown as EntityRow[],
      "timesheet-review": timesheetsToValidate,
    }),
    [projects, tasks, timesheets, rateCards, employees, timesheetApprovals, timesheetsToValidate],
  )

  const kpiStrips = useMemo(() => {
    const statusTiles: KpiTileDef[] = [
      { key: "draft", label: t("projects.timesheets.awaitingReview", { defaultValue: "To validate" }), value: 0, tone: "warning" },
      { key: "validated", label: t("projects.timesheets.validated", { defaultValue: "Validated" }), value: 0, tone: "success" },
      { key: "rejected", label: t("projects.timesheets.rejected", { defaultValue: "Rejected" }), value: 0, tone: "destructive" },
    ]
    return timesheetsRead.state.status === "ready" ? {
      timesheets: {
        tiles: statusTiles.map((tile) => {
          const matches = (row: EntityRow) => timesheetStatus(row) === tile.key
          return { ...tile, matches, value: data.timesheets.filter(matches).length }
        }),
      },
    } : undefined
  }, [data.timesheets, timesheetsRead.state.status, t])

  const dataState = {
    dashboard: mergeModuleStates([
      projectsRead.state, tasksRead.state, timesheetsRead.state,
      ...(canValidateTimesheets ? [timesheetsToValidateRead.state] : []), timesheetsUnbilledRead.state, projectMarginsRead.state,
    ]),
    projects: projectsRead.state,
    tasks: tasksRead.state,
    timesheets: timesheetsRead.state,
    "rate-cards": rateCardsRead.state,
    resources: employeesRead.state,
    "timesheet-approvals": timesheetApprovalsRead.state,
    "timesheet-review": timesheetsToValidateRead.state,
    gantt: mergeModuleStates([projectsRead.state, tasksRead.state]),
    "resource-allocation": mergeModuleStates([employeesRead.state, allocationsRead.state, capacityRead.state]),
    utilisation: mergeModuleStates([employeesRead.state, utilisationRead.state]),
    "advanced-psa": mergeModuleStates([
      capacityForecastRead.state, earnedValueRead.state, projectIntentsRead.state,
    ]),
  }
  type ProjectsTab = keyof typeof dataState
  const tabUsable = (tab: ProjectsTab | undefined) => tab == null || canUseModuleData(dataState[tab])
  const actionTabs: Record<string, ProjectsTab> = {
    createProject: "projects", updateProject: "projects", createTask: "tasks", updateTask: "tasks",
    logTimesheet: "timesheets", startTimer: "timesheets",
  }
  const lifecycleTabs: Record<NonNullable<LifecycleModalState["type"]>, ProjectsTab> = {
    taskState: "tasks", taskParent: "tasks", assignUsers: "tasks", billTimesheets: "timesheets",
    expenseRebill: "projects", projectMilestone: "projects", rateCardLine: "rate-cards",
    resourceAllocation: "resource-allocation",
    subcontractorCost: "advanced-psa", integrationIntent: "advanced-psa", queueDelivery: "advanced-psa",
  }
  const csvTabs: Record<ProjectsCsvImportKind, ProjectsTab> = { project: "projects", task: "tasks", timesheet: "timesheets" }
  const modalUsable = modal.type === null || tabUsable(actionTabs[modal.action])
  const lifecycleUsable = lifecycleModal.type === null || tabUsable(lifecycleTabs[lifecycleModal.type])
  const timesheetReviewUsable = timesheetSelection != null &&
    timesheetSelection.scopeKey === assignmentScopeKey && dataState[timesheetSelection.source].status === "ready" &&
    permissionsReady !== false && !!session.identity && session.activeCompanyReady !== false &&
    (timesheetSelection.action === "resubmit" ? checkPermission("project_timesheet", "write").allowed : canValidateTimesheets)
  const csvUsable = csvKind == null || tabUsable(csvTabs[csvKind])
  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!modalUsable) setModal({ type: null })
    if (!lifecycleUsable) setLifecycleModal({ type: null })
    if (!timesheetReviewUsable) setTimesheetSelection(null)
    // Keep CSV request identity and recovery mounted when the source becomes unavailable.
  }, [modalUsable, lifecycleUsable, timesheetReviewUsable])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    if (!tabUsable(actionTabs[action])) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
    if (action === "createProject") {
      const p = toCreateProjectParams(formData, pricelists, operatingCompanyId)
      if (!p) {
        throw new Error(t("projects.forms.errors.projectIncomplete", {
          defaultValue: "Enter a project name and select a price list with a currency before saving. Your entries are retained.",
        }))
      }
      await createProject.mutateAsync(projectsParamsToJson(p))
    } else if (action === "createTask") {
      const p = toCreateTaskParams(formData, operatingCompanyId)
      if (!p) {
        throw new Error(t("projects.forms.errors.taskIncomplete", {
          defaultValue: "Select a project and enter a task name before saving. Your entries are retained.",
        }))
      }
      await createTask.mutateAsync(projectsParamsToJson(p))
    } else if (action === "updateProject" && modal.type === 'edit') {
      const p = toUpdateProjectParams(formData)
      if (!p) {
        throw new Error(t("projects.forms.errors.projectIncomplete", {
          defaultValue: "Enter a project name before saving. Your entries are retained.",
        }))
      }
      await updateProject.mutateAsync({ projectId: modal.entityId, params: projectsParamsToJson(p) })
    } else if (action === "updateTask" && modal.type === 'edit') {
      const p = toUpdateTaskParams(formData)
      if (!p) {
        throw new Error(t("projects.forms.errors.taskIncomplete", {
          defaultValue: "Enter a task name before saving. Your entries are retained.",
        }))
      }
      await updateTask.mutateAsync({ taskId: modal.entityId, params: projectsParamsToJson(p) })
    } else if (action === "logTimesheet") {
      const p = toLogTimesheetParams(
        formData,
        operatingCompanyId,
        projects as Record<string, unknown>[],
      )
      if (!p) {
        throw new Error(t("projects.forms.errors.timesheetIncomplete", {
          defaultValue: "Select a project, employee, currency, unit of measure, valid date, and hours greater than 0 before saving. Your entries are retained.",
        }))
      }
      const deviceId = getOrCreateTimesheetCaptureDeviceId()
      const clientRequestId = newTimesheetClientRequestId()
      const payload = {
        projectId: String(formData.projectId ?? ""),
        taskId: String(formData.taskId ?? ""),
        employeeId: String(formData.employeeId ?? ""),
        date: String(formData.date || calendarDayKey(new Date())),
        unitAmount: Number(formData.unitAmount ?? 0),
        name: formData.name != null ? String(formData.name) : undefined,
        description:
          formData.description != null ? String(formData.description) : undefined,
        timesheetInvoiceType:
          formData.timesheetInvoiceType != null
            ? String(formData.timesheetInvoiceType)
            : undefined,
        currencyId:
          formData.currencyId != null ? String(formData.currencyId) : undefined,
      }
      try {
        await createTimesheet.mutateAsync(projectsParamsToJson(p))
        markTimesheetCaptureSynced(organizationId, deviceId, clientRequestId)
      } catch (err) {
        enqueueTimesheetCapture(organizationId, {
          clientRequestId,
          deviceId,
          payload,
        })
        markTimesheetCaptureError(
          organizationId,
          deviceId,
          clientRequestId,
          err instanceof Error ? err.message : String(err),
        )
        throw err
      }
    } else if (action === "startTimer") {
      const p = toStartTimesheetTimerParams(
        formData,
        operatingCompanyId,
        projects as Record<string, unknown>[],
      )
      if (!p) {
        throw new Error(t("projects.forms.errors.timerIncomplete", {
          defaultValue: "Select a project, employee, currency, and unit of measure before starting the timer. Your entries are retained.",
        }))
      }
      await startTimer.mutateAsync(projectsParamsToJson(p))
    } else if (action === "createRateCard") {
      const projectRaw = formData.projectId
      await createRateCard.mutateAsync({
        name: String(formData.name ?? ""),
        currencyId: BigInt(String(formData.currencyId)),
        projectId:
          projectRaw != null && String(projectRaw).trim() !== ""
            ? BigInt(String(projectRaw))
            : null,
        active: formData.active !== false && formData.active !== "false",
        effectiveFrom: null,
        effectiveTo: null,
        metadata: null,
      })
    }
  }

  const isFormMutationPending =
    createProject.isPending ||
    createTask.isPending ||
    createRateCard.isPending ||
    createRateCardLine.isPending ||
    createAllocation.isPending ||
    createMilestone.isPending ||
    linkSubcontractor.isPending ||
    createProjectIntent.isPending ||
    queueDelivery.isPending ||
    updateProject.isPending ||
    updateTask.isPending ||
    updateTaskState.isPending ||
    createTimesheet.isPending ||
    startTimer.isPending ||
    stopTimer.isPending ||
    setProjectActive.isPending ||
    toggleFavorite.isPending ||
    setTaskParent.isPending ||
    assignTaskUsers.isPending ||
    billTimesheets.isPending ||
    projectRebill.isPending ||
    csvImports.importProject.isPending ||
    csvImports.importTask.isPending ||
    csvImports.importTimesheet.isPending

  return (
    <EntityLabelsProvider value={entityLabels}>
      {contactsReferenceStatus && (
        <p
          role="status"
          className="mb-(--section-gap) rounded-(--panel-radius) border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground"
        >
          Contacts reference data: {contactsReferenceStatus}. Partner selection requires CRM contact read access; project and timesheet workflows remain available.
        </p>
      )}
      <ModuleView
        key={workspaceScopeKey}
        quickCreate={{ companyId: operatingCompanyId }}
        config={config}
        data={data}
        dataState={dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        onRowClick={handleRowClick}
        rowClickTabs={["projects", "tasks"]}
        isPending={isFormMutationPending}
      />
      <FormModal
        open={modal.type !== null && modalUsable}
        onOpenChange={(open) => !open && setModal({ type: null })}
        config={modal.type ? modal.form : projectFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (!modal.type) return
          const tabId =
            modal.type === 'create'
              ? 'dashboard'
              : modal.type === 'edit'
                ? modal.action === 'updateProject'
                  ? 'projects'
                  : 'tasks'
                : 'timesheets'
          await handleFormSubmit(tabId, modal.action, formData)
          setModal({ type: null })
        }}
      />
      {timesheetSelection && timesheetReviewUsable && <TimesheetReviewDialog
        {...timesheetSelection}
        organizationId={orgId} companyId={operatingCompanyId} online={assignmentOnline}
        tasks={tasksRead.state.status === "ready" ? data.tasks : []}
        approvals={data["timesheet-approvals"]}
        currentRows={data[timesheetSelection.source]}
        onClose={() => setTimesheetSelection(null)}
      />}
      {lifecycleModal.type !== null && lifecycleUsable ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setLifecycleModal({ type: null })
              setLifecycleError(null)
            }
          }}
          // Billing references may finish after this modal opens; retain the
          // draft while resolving its options from the current query results.
          config={lifecycleModal.type === "billTimesheets" ? billTimesheetsFormConfig
            : lifecycleModal.type === "assignUsers" ? assignUsersFormConfig
            : lifecycleModal.type === "queueDelivery" ? deliveryForm
            : lifecycleModal.form}
          draft={lifecycleModal.type !== "assignUsers" && lifecycleModal.type !== "queueDelivery"}
          isPending={isFormMutationPending}
          submissionDisabled={lifecycleModal.type === "queueDelivery" ? !canQueueDelivery || !assignmentOnline
            : lifecycleModal.type === "assignUsers" && (!canAssignTask || !assignmentOnline || !taskAssignees.isSuccess || taskAssignees.isFetching || taskAssignees.isError)}
          closeOnSubmit={false}
          submitError={lifecycleError}
          onSubmit={async (formData) => {
            if (!lifecycleUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            setLifecycleError(null)
            try {
              const ids = selectedIds(lifecycleModal.rows)
              if (lifecycleModal.type === "taskState") {
                const changes = taskStateChanges(tasks, lifecycleModal.rows.map((row) => row.id), formData.state)
                if (!changes) throw new Error(t("tasks.board.moveFailed"))
                await Promise.all(changes.map((change) => updateTaskState.mutateAsync(change)))
              } else if (lifecycleModal.type === "taskParent") {
                const parentRaw = formData.parentId
                const parentId =
                  parentRaw != null && String(parentRaw).trim() !== ""
                    ? (parentRaw as string | number | bigint)
                    : null
                await Promise.all(
                  ids.map((taskId) =>
                    setTaskParent.mutateAsync({
                      taskId,
                      parentId,
                    }),
                  ),
                )
              } else if (lifecycleModal.type === "assignUsers") {
                if (assigningTasks.current) return
                if (!canAssignTask) throw new Error("Task assignment permission is required")
                if (!navigator.onLine) throw new Error("Connect to the network to change assignments")
                if (operatingCompanyId <= 0n) throw new Error("Select an active company")
                if (!taskAssignees.isSuccess || taskAssignees.isError || taskAssignees.isFetching) throw new Error("Eligible people could not be loaded. Close and reopen the form to retry.")
                if (lifecycleModal.rows.some((row) => String(row.companyId ?? row.company_id) !== operatingCompanyId.toString())) {
                  throw new Error("Select tasks from the current company")
                }
                const userIds = taskAssigneeIds(Array.isArray(formData.userIds) ? formData.userIds : [])
                const eligible = new Set(userFieldOptions.map((option) => option.value))
                if (userIds.some((identity) => !eligible.has(identity))) {
                  throw new Error("Select active members of this company")
                }
                assigningTasks.current = true
                try { await Promise.all(
                  ids.map((taskId) =>
                    assignTaskUsers.mutateAsync({
                      taskId,
                      userIds,
                      companyId: operatingCompanyId,
                    }),
                  ),
                ) } finally { assigningTasks.current = false }
              } else if (lifecycleModal.type === "billTimesheets") {
                if (ids.length === 0) throw new Error("Select at least one timesheet")
                if (operatingCompanyId == null) throw new Error("Select an active company")
                if (formData.invoiceDate == null || String(formData.invoiceDate).trim() === "") {
                  throw new Error("Invoice date is required")
                }
                const outcome = await billTimesheets.mutateAsync({
                  companyId: operatingCompanyId,
                  timesheetIds: ids,
                  journalId: formData.journalId as string | number,
                  incomeAccountId: formData.incomeAccountId as string | number,
                  partnerId: formData.partnerId as string | number,
                  invoiceDate: formData.invoiceDate as string | number | Date,
                })
                showWorkflowToast({
                  kind: "success",
                  title: "Timesheets billed",
                  description: `Created accounting invoice ${outcome.ref.id}.`,
                  action: {
                    label: "Open invoice",
                    onClick: () => window.location.assign(accountMoveHref(outcome.ref.id)),
                  },
                })
              } else if (lifecycleModal.type === "expenseRebill") {
                // Surface expenses reducer create_expense_project_rebill (do not reimplement).
                const sheetId = formData.sheetId
                const journalId = formData.journalId
                const receivableAccountId = formData.receivableAccountId
                const incomeAccountId = formData.incomeAccountId
                const d = formData.invoiceDate
                if (
                  sheetId == null ||
                  sheetId === "" ||
                  !journalId ||
                  !receivableAccountId ||
                  !incomeAccountId ||
                  d == null ||
                  d === ""
                ) {
                  throw new Error("Sheet, journal, accounts, and invoice date are required")
                }
                await projectRebill.mutateAsync({
                  sheetId: String(sheetId),
                  params: {
                    invoiceDate: stbTimestampFromDate(new Date(String(d))),
                    journalId: BigInt(String(journalId)),
                    receivableAccountId: BigInt(String(receivableAccountId)),
                    incomeAccountId: BigInt(String(incomeAccountId)),
                  },
                })
              } else if (lifecycleModal.type === "rateCardLine") {
                const empRaw = formData.employeeId
                const taskRaw = formData.taskId
                await createRateCardLine.mutateAsync({
                  rateCardId: BigInt(String(formData.rateCardId)),
                  scope: String(formData.scope ?? "employee"),
                  employeeId:
                    empRaw != null && String(empRaw).trim() !== ""
                      ? BigInt(String(empRaw))
                      : null,
                  taskId:
                    taskRaw != null && String(taskRaw).trim() !== ""
                      ? BigInt(String(taskRaw))
                      : null,
                  currencyId: BigInt(String(formData.currencyId)),
                  costRate: Number(formData.costRate ?? 0),
                  sellRate: Number(formData.sellRate ?? 0),
                  active: formData.active !== false && formData.active !== "false",
                  effectiveFrom: null,
                  effectiveTo: null,
                  metadata: null,
                })
              } else if (lifecycleModal.type === "resourceAllocation") {
                const empRaw = formData.employeeId
                const resRaw = formData.resourceId
                const taskRaw = formData.taskId
                const from = formData.dateFrom
                const to = formData.dateTo
                if (!formData.projectId || from == null || from === "" || to == null || to === "") {
                  throw new Error("Project, date from, and date to are required")
                }
                const skillHint =
                  formData.skillHint != null && String(formData.skillHint).trim() !== ""
                    ? String(formData.skillHint)
                    : null
                await createAllocation.mutateAsync({
                  employeeId:
                    empRaw != null && String(empRaw).trim() !== ""
                      ? BigInt(String(empRaw))
                      : null,
                  resourceId:
                    resRaw != null && String(resRaw).trim() !== ""
                      ? BigInt(String(resRaw))
                      : null,
                  projectId: BigInt(String(formData.projectId)),
                  taskId:
                    taskRaw != null && String(taskRaw).trim() !== ""
                      ? BigInt(String(taskRaw))
                      : null,
                  dateFrom: stbTimestampFromDate(new Date(String(from))),
                  dateTo: stbTimestampFromDate(new Date(String(to))),
                  allocatedHours: Number(formData.allocatedHours ?? 0),
                  allocationPercent: Number(formData.allocationPercent ?? 0),
                  name: null,
                  notes:
                    formData.notes != null && String(formData.notes).trim() !== ""
                      ? String(formData.notes)
                      : null,
                  enforceCapacity:
                    formData.enforceCapacity !== false && formData.enforceCapacity !== "false",
                  active: true,
                  metadata: skillHint ? JSON.stringify({ skillHint }) : null,
                })
              } else if (lifecycleModal.type === "projectMilestone") {
                const d = formData.deadline
                await createMilestone.mutateAsync({
                  projectId: BigInt(String(formData.projectId)),
                  name: String(formData.name ?? "").trim(),
                  description:
                    formData.description != null && String(formData.description).trim() !== ""
                      ? String(formData.description)
                      : null,
                  deadline:
                    d != null && String(d).trim() !== ""
                      ? stbTimestampFromDate(new Date(String(d)))
                      : null,
                  sequence: Number(formData.sequence ?? 10),
                  isReached: false,
                  billAmount: Number(formData.billAmount ?? 0),
                  percentComplete: Number(formData.percentComplete ?? 0),
                  active: true,
                  metadata: null,
                })
              } else if (lifecycleModal.type === "subcontractorCost") {
                const currency = currenciesQuery.isSuccess
                  ? currencyFieldOptions.find((option) => option.value === String(formData.currencyId ?? ""))
                  : undefined
                if (!currency) throw new Error(t("projects.forms.subcontractorCost.currencyRequired", {
                  defaultValue: "Choose an available currency before linking this cost. Your entries are retained.",
                }))
                const poRaw = formData.purchaseOrderId
                const poLineRaw = formData.purchaseOrderLineId
                await linkSubcontractor.mutateAsync({
                  projectId: BigInt(String(formData.projectId)),
                  purchaseOrderId:
                    poRaw != null && String(poRaw).trim() !== ""
                      ? BigInt(String(poRaw))
                      : null,
                  purchaseOrderLineId:
                    poLineRaw != null && String(poLineRaw).trim() !== ""
                      ? BigInt(String(poLineRaw))
                      : null,
                  vendorBillMoveId: null,
                  vendorBillLineId: null,
                  partnerId: null,
                  amount: Number(formData.amount ?? 0),
                  currencyId: BigInt(currency.value),
                  name:
                    formData.name != null && String(formData.name).trim() !== ""
                      ? String(formData.name)
                      : null,
                  active: true,
                  metadata: null,
                })
              } else if (lifecycleModal.type === "queueDelivery") {
                if (!canQueueDelivery || !assignmentOnline) throw new Error("Delivery is unavailable. Check your connection and permissions.")
                await queueDelivery.mutateAsync(formData)
              } else if (lifecycleModal.type === "integrationIntent") {
                const projRaw = formData.projectId
                await createProjectIntent.mutateAsync({
                  companyId: operatingCompanyId,
                  projectId:
                    projRaw != null && String(projRaw).trim() !== ""
                      ? BigInt(String(projRaw))
                      : null,
                  intentType: String(formData.intentType ?? "payroll_export"),
                  idempotencyKey: String(formData.idempotencyKey ?? "").trim(),
                  payload: String(formData.payload ?? "{}"),
                  metadata: null,
                })
              }
              setLifecycleModal({ type: null })
            } catch (e) {
              setLifecycleError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
      {csvKind === "task" ? (
        <ImportAssistantWizard
          sourceState={dataState.tasks}
          key="task-assistant"
          open
          organizationId={organizationId}
          onOpenChange={(open) => !open && setCsvKind(null)}
          targetEntity="project_task"
          title={t("projects.csvImport.taskTitle")}
          isImportPending={csvImports.importTask.isPending}
          onImport={async (csvData) => {
            if (!csvUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            await csvImports.importTask.mutateAsync(csvData)
          }}
        />
      ) : null}
      {csvKind && csvKind !== "task" && csvFormConfig ? (
        <CsvImportModal
          sourceState={dataState[csvTabs[csvKind]]}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={csvKind === "project" ? "project_project" : "project_timesheet"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={csvKind === "project" ? CSV_IMPORT_CONTRACTS.project : CSV_IMPORT_CONTRACTS.timesheet}
          templateFileName={`${csvKind}-import-template.csv`}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (!csvUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            if (csvKind === "project") await csvImports.importProject.mutateAsync(text)
            else await csvImports.importTimesheet.mutateAsync(text)
          }}
        />
      ) : null}
    </EntityLabelsProvider>
  )
}

// Helper functions to extract field values from entities
function getTaskFieldValue(task: Record<string, unknown>, fieldName: string): unknown {
  switch (fieldName) {
    case 'name':
      return task.name ?? ''
    case 'projectId':
      return String(task.projectId ?? '')
    case 'stageId':
      return task.stageId ? `${task.projectId}:${task.stageId}` : ''
    case 'priority':
      return String(task.priority ?? '0')
    case 'plannedHours':
      return task.plannedHours ?? ''
    case 'dateDeadline':
      return task.dateDeadline ? new Date(Number(task.dateDeadline) / 1000).toISOString().split('T')[0] : ''
    case 'description':
      return task.description ?? ''
    case 'kanbanState':
      return task.kanbanState ?? 'normal'
    default:
      return ''
  }
}
