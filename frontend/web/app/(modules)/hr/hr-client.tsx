"use client"
import type { HistoryItem } from "../messages/whatsapp-history-types"
import { WhatsAppHandoff, recordHistoryUse, verifyHistoryUse } from "../../../components/whatsapp-handoff"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { attendanceDefaults, historyMarker, saveHistoryEntry, useHistoryGuard } from "@/lib/whatsapp-submit"
import { useSavedImportActions } from "@/lib/use-saved-import-actions"
import { SubmissionReview } from "../../../components/submission-review"
import { useLeaveSubmission } from "./use-leave-submission"
import { AbsenceCalendarPanel } from "./absence-calendar-panel"
import { HrCapacityPanel } from "../projects/team-capacity-panel"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { workspaceQueueRoutes } from "@lumiere/erp-shared/record-links"
import { useCompanyReviewQueue } from "@/lib/use-company-review-queue"
import { AskAboutWorkspaceRecord } from "../../../components/ask-about-record-button"
import { recordOptions, withLinkedPickers } from "@/lib/linked-options"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { canUseModuleData, mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import type { KpiTileDef } from "@lumiere/ui/lib/kpi-tiles"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { withDetailInlineEdits, withInlineEdits } from "@lumiere/ui/lib/with-inline-edits"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { hrLeaveLabels } from "@lumiere/i18n/state-labels"
import { useErpSession } from "@lumiere/erp-session"
import { useRouter } from "next/navigation"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Badge } from "@lumiere/ui/components/badge"
import { Button } from "@lumiere/ui/components/button"
import {
  ModuleView,
  FormModal,
  CsvImportModal,
  newEmployeeForm,
  newLeaveRequestForm,
  newContractForm,
  newPayslipForm,
  newJobPositionForm,
  newDepartmentForm,
  newLeaveTypeForm,
  newPayrollStructureForm,
  newSalaryRuleForm,
  newAttendancePunchForm,
  editEmployeeForm,
  editDepartmentForm,
  editJobPositionForm,
  editContractForm,
  editLeaveTypeForm,
  postPayslipForm,
  MissingOrganization,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  hrCsvImportForm,
  employeeDetailConfig,
  leaveDetailConfig,
  contractDetailConfig,
  leaveAllocationsTableConfig,
  employeeStatusBadges,
  leaveRequestStatusBadges,
  contractStatusBadges,
  dashboardActivityRanges,
  percentChange,
} from "@lumiere/ui"
import { useHistoryPeriod } from "@/lib/use-history-period"
import { InvalidHistoryPeriod } from "../../../components/invalid-history-period"
import { cancellableLeaveId, cancellationReason } from "@lumiere/query-hooks/hooks/hr-leave-approval"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { canCancelContract, canCancelPayslip, contractState, isOpenJobPosition, isPendingLeave, leaveRowState, payslipState } from "./hr-states"
import {
  buildArchiveEmployeeExecutionPlan,
  buildArchiveEmployeeForm,
  canArchiveEmployeeRow,
  isEmployeeActiveRow,
} from "./employee-archive"
import { buildApprovePayslipForm, buildConfirmPayslipPayloads } from "./payslip-approval"
import { buildPostPayslipFormConfig, buildPostPayslipPayloads } from "./payroll-posting"
import { hrOperationsQueueHref } from "./hr-operations-nav"
import { headcountHistory, leaveInHistory } from "./hr-history"
import { allocationOptionalColumns, mapAllocationRows } from "@lumiere/query-hooks/hooks/hr-allocations"
import { HrOffboardingPanel } from "./hr-offboarding-panel"
import { HrStatutoryIdsPanel } from "./hr-statutory-ids-panel"
import type { QueryResourceState } from "@lumiere/api-client"
import type { EntityAction, EntityInlineEdit, EntityRecordSheetConfig, EntityViewConfig, FormConfig, HrCsvImportKind, ModuleConfig, ModuleTab } from "@lumiere/ui"
import type { QueryRows } from "@lumiere/query-hooks/http"
import { hrModuleConfig } from "@/lib/module-dashboard-configs"
import { useHrModuleSubscription } from "@/lib/module-subscription-hooks"
import { groupBy } from "@/lib/utils"
import {
  useEmployees,
  useDepartments,
  useLeaveRequests,
  useLeavesToApprove,
  useContracts,
  usePayslips,
  usePayslipsToExport,
  useHrIntegrationIntentsPending,
  useJobPositions,
  useLeaveTypes,
  useLeaveAllocations,
  useOffboardingChecklists,
  useStatutoryIds,
  usePayrollStructures,
  useSalaryRules,
  useAttendance,
  useCompensationEvents,
  useLaborCostSnapshots,
  useShiftOptJobs,
  useGlobalAssignments,
  useHrCapacityForecast,
  useCreateEmployee,
  useCreateLeaveRequest,
  useCreateContract,
  useCreatePayslip,
  useCreateJobPosition,
  useCreateDepartment,
  useCreateLeaveType,
  useCreatePayrollStructure,
  useCreateSalaryRule,
  useCreateAttendancePunch,
  useUpdateEmployee,
  useUpdateDepartment,
  useUpdateJobPosition,
  useUpdateContract,
  useUpdateLeaveType,
  useArchiveEmployee,
  useStartOffboarding,
  useCompleteOffboardingItem,
  useCancelApprovedLeave,
  useOpenContract,
  useExpireContract,
  useCancelContract,
  useConfirmPayslip,
  useCancelPayslip,
  useCreatePayrollExportIntent,
  usePostPayslip,
  useHrCsvImportMutations,
  useOnboardingTemplates,
  useCreateOnboardingTemplate,
  useApplicants,
  type HrEmployee,
  type HrDepartment,
  type HrLeave,
  type HrContract,
  type HrPayslip,
} from "@lumiere/query-hooks/hooks/hr"
import { OrgChartPanel, CompensationTimelinePanel, HrOpsQueuePanel, HrAdvancedWfmPanel, LeaveApprovalTimelinePanel } from "./hr-panels"
import { HrOnboardingPanel } from "./hr-onboarding-panel"
import { HrDocumentsPanel } from "./hr-documents-panel"
import { HrPerformancePanel } from "./hr-performance-panel"
import { HrBenefitsPanel } from "./hr-benefits-panel"
import { HrRecruitmentPanel } from "./hr-recruitment-panel"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useAccountAccounts, useAccountJournals } from "@lumiere/query-hooks/hooks/accounting"
import { usePricelists, type ProductPricelist } from "@lumiere/query-hooks/hooks/sales"
import {
  toCreateContractParams,
  toCreateDepartmentParams,
  toCreateEmployeeParams,
  toCreateJobPositionParams,
  toCreateLeaveRequestParams,
  toCreateLeaveTypeParams,
  toCreatePayrollStructureParams,
  toCreatePayslipParams,
  toCreateSalaryRuleParams,
  toCreateAttendancePunchParams,
} from "@/lib/hr-create-params"
import {
  contractRowToFormDefaults,
  departmentRowToFormDefaults,
  employeeRowToFormDefaults,
  jobPositionRowToFormDefaults,
  leaveTypeRowToFormDefaults,
  toUpdateContractParams,
  toUpdateDepartmentParams,
  toUpdateEmployeeParams,
  toUpdateJobPositionParams,
  toUpdateLeaveTypeParams,
} from "@/lib/hr-update-params"
import {
  pricelistRowsToSelectOptions,
  employeeRowsToSelectOptions,
  departmentRowsToSelectOptions,
  leaveTypeRowsToSelectOptions,
  payrollStructureRowsToSelectOptions,
} from "@/lib/form-lookup"

export { HR_UI_REDUCERS } from "@/lib/hr-ui-reducers"

type HrUpdateAction =
  | "updateEmployee"
  | "updateDepartment"
  | "updateJobPosition"
  | "updateContract"
  | "updateLeaveType"

type HrRowAction =
  | { action: "cancelApprovedLeave"; leaveId: bigint; form: FormConfig }
  | { action: "archiveEmployee"; rows: EntityRow[]; form: FormConfig }
  | { action: "confirmPayslip"; rows: EntityRow[]; form: FormConfig }
  | { action: "postPayslip"; rows: EntityRow[] }
  | { action: HrUpdateAction; row: EntityRow; form: FormConfig }
  | null

function employeeRowId(row: EntityRow): number {
  return Number(row.id ?? row.Id ?? 0)
}

const newOnboardingTemplateForm: FormConfig = {
  id: "new-onboarding-template",
  title: "New onboarding template",
  submitLabel: "Create template",
  sections: [
    {
      id: "template-fields",
      fields: [
        {
          id: "template-name",
          type: "text",
          name: "name",
          label: "Template name",
          required: true,
        },
        {
          id: "template-description",
          type: "text",
          name: "description",
          label: "Description",
        },
      ],
    },
  ],
}

function attachEmptyStateAction(
  ec: EntityViewConfig,
  onAction: () => void,
): EntityViewConfig {
  if (ec.view.mode !== "table") return ec
  if (!ec.view.emptyState) return ec
  return {
    ...ec,
    view: {
      ...ec.view,
      emptyState: { ...ec.view.emptyState, onAction },
    },
  }
}

interface HrClientProps {
  initialEmployees?: HrEmployee[]
  initialDepartments?: HrDepartment[]
  initialLeaves?: HrLeave[]
  initialContracts?: HrContract[]
  initialPayslips?: HrPayslip[]
  initialPricelists?: ProductPricelist[]
  organizationId?: number
}

type HrClientLoadedProps = Omit<HrClientProps, "organizationId"> & {
  organizationId: number
}

export function HrClient(props: HrClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <HrClientLoaded {...props} organizationId={props.organizationId} />
}

function HrClientLoaded({
  initialEmployees,
  initialDepartments,
  initialLeaves,
  initialContracts,
  initialPayslips,
  initialPricelists,
  organizationId,
}: HrClientLoadedProps) {
  useHrModuleSubscription()
  const { t } = useTranslation()
  const { identity, activeCompanyReady, activeCompanyId, organizationId: sessionOrganizationId } = useErpSession()
  const { checkPermission, permissionsReady, currentUser, roles, policies } = useRBAC()
  const router = useRouter()
  const canApproveLeave = permissionsReady !== false && checkPermission("hr_leave", "approve").allowed
  const canConfirmPayroll = permissionsReady !== false && checkPermission("hr_payroll", "confirm").allowed
  const canUpdateEmployee = permissionsReady !== false && checkPermission("hr_employee", "update").allowed
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const savedImport = useSavedImportActions(organizationId, operatingCompanyId)
  const workspaceScopeKey = `${organizationId}:${operatingCompanyId}:${identity}`
  const canRecordPunch = permissionsReady !== false && checkPermission("hr_attendance", "create").allowed
  const historyGuard = useHistoryGuard({ module: "attendance", organizationId: orgId, companyId: operatingCompanyId, identity, allowed: canRecordPunch })
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string; history?: HistoryItem } | null>(null)
  const [csvKind, setCsvKind] = useState<HrCsvImportKind | null>(null)
  const [toolbarError, setToolbarError] = useState<string | null>(null)
  const [rowAction, setRowAction] = useState<HrRowAction>(null)
  const [rowActionError, setRowActionError] = useState<string | null>(null)
  const [dashboardTimeRange, setDashboardTimeRange, invalidHistoryPeriod] = useHistoryPeriod("all")

  useEffect(() => {
    setQuickActionForm(null)
    setRowAction(null)
    setRowActionError(null)
    setToolbarError(null)
    setCsvKind(null)
  }, [workspaceScopeKey])

  const employeesRead = moduleCollection(useEmployees(orgId, initialEmployees))
  const employees = employeesRead.rows
  const teamReady = activeCompanyReady === true && operatingCompanyId > 0n && permissionsReady === true &&
    employeesRead.state.status === "ready" && checkPermission("hr_employee", "read").allowed
  const canReadCapacity = teamReady && checkPermission("module:projects", "read").allowed &&
    checkPermission("resource_capacity_snapshot", "read").allowed
  const departmentsRead = moduleCollection(useDepartments(orgId, initialDepartments))
  const departments = departmentsRead.rows
  const leavesRead = moduleCollection(useLeaveRequests(orgId, initialLeaves))
  const leaves = leavesRead.rows
  const canReadAbsences = teamReady && leavesRead.state.status === "ready" && checkPermission("hr_leave", "read").allowed
  const leavesToApproveRead = useCompanyReviewQueue(
    "leaves-to-approve", moduleCollection(useLeavesToApprove(orgId)), orgId, operatingCompanyId,
  )
  const leavesToApprove = leavesToApproveRead.rows
  const pendingLeaves = canApproveLeave && leavesToApproveRead.state.status === "ready" ? leavesToApprove.length : null
  const contractsRead = moduleCollection(useContracts(orgId, initialContracts))
  const contracts = contractsRead.rows
  const payslipsRead = moduleCollection(usePayslips(orgId, initialPayslips))
  const payslips = payslipsRead.rows
  const payslipsToExportRead = moduleCollection(usePayslipsToExport(orgId))
  const payslipsToExport = payslipsToExportRead.rows
  const { data: hrIntegrationIntentsPending = [] } = useHrIntegrationIntentsPending(orgId)
  const jobPositionsRead = moduleCollection(useJobPositions(orgId))
  const jobPositions = jobPositionsRead.rows
  const applicantsRead = moduleCollection(useApplicants(orgId))
  const applicants = applicantsRead.rows
  const leaveTypesRead = moduleCollection(useLeaveTypes(orgId))
  const leaveTypes = leaveTypesRead.rows
  const leaveAllocationsQuery = useLeaveAllocations(orgId)
  const leaveAllocationsRead = moduleCollection(leaveAllocationsQuery)
  const leaveAllocations = leaveAllocationsRead.rows
  const leaveAllocationsLoading = leaveAllocationsQuery.isLoading
  const leaveAllocationsError = leaveAllocationsQuery.isError
  const offboardingQuery = useOffboardingChecklists(orgId)
  const statutoryIdsQuery = useStatutoryIds(orgId)
  const payrollStructuresRead = moduleCollection(usePayrollStructures(orgId))
  const payrollStructures = payrollStructuresRead.rows
  const salaryRulesRead = moduleCollection(useSalaryRules(orgId))
  const salaryRules = salaryRulesRead.rows
  const onboardingTemplatesRead = moduleCollection(useOnboardingTemplates(orgId))
  const onboardingTemplates = onboardingTemplatesRead.rows
  const attendanceRead = moduleCollection(useAttendance(orgId))
  const attendance = attendanceRead.rows
  const compensationEventsRead = moduleCollection(useCompensationEvents(orgId))
  const compensationEvents = compensationEventsRead.rows
  const { data: laborCostSnapshots = [] } = useLaborCostSnapshots(orgId)
  const { data: shiftOptJobs = [] } = useShiftOptJobs(orgId)
  const { data: globalAssignments = [] } = useGlobalAssignments(orgId)
  const { data: hrCapacityForecast = [] } = useHrCapacityForecast(orgId)
  const { data: pricelists = [] } = usePricelists(orgId, initialPricelists)
  const accountJournalsQuery = useAccountJournals(orgId, { enabled: canConfirmPayroll })
  const accountAccountsQuery = useAccountAccounts(orgId, { enabled: canConfirmPayroll })
  const accountJournalsRead = moduleCollection(accountJournalsQuery)
  const accountAccountsRead = moduleCollection(accountAccountsQuery)
  const accountJournals = accountJournalsRead.rows
  const accountAccounts = accountAccountsRead.rows

  const createEmployee = useCreateEmployee(orgId, operatingCompanyId)
  const createLeaveRequest = useCreateLeaveRequest(orgId, operatingCompanyId)
  const createContract = useCreateContract(orgId, operatingCompanyId)
  const createPayslip = useCreatePayslip(orgId, operatingCompanyId)
  const createJobPosition = useCreateJobPosition(orgId, operatingCompanyId)
  const createDepartment = useCreateDepartment(orgId, operatingCompanyId)
  const createLeaveType = useCreateLeaveType(orgId, operatingCompanyId)
  const createPayrollStructure = useCreatePayrollStructure(orgId, operatingCompanyId)
  const createSalaryRule = useCreateSalaryRule(orgId, operatingCompanyId)
  const createAttendancePunch = useCreateAttendancePunch(orgId, operatingCompanyId)
  const updateEmployee = useUpdateEmployee(orgId, operatingCompanyId)
  const updateDepartment = useUpdateDepartment(orgId, operatingCompanyId)
  const updateJobPosition = useUpdateJobPosition(orgId, operatingCompanyId)
  const updateContract = useUpdateContract(orgId, operatingCompanyId)
  const updateLeaveType = useUpdateLeaveType(orgId, operatingCompanyId)
  const archiveEmployee = useArchiveEmployee(orgId, operatingCompanyId)
  const startOffboarding = useStartOffboarding(orgId, operatingCompanyId)
  const completeOffboardingItem = useCompleteOffboardingItem(orgId, operatingCompanyId)
  const cancelApprovedLeave = useCancelApprovedLeave(orgId, operatingCompanyId, t("hr.leaveCancellation.unverified", {
    defaultValue: "Cancellation could not be verified. Refresh the leave list before retrying.",
  }))
  const openContract = useOpenContract(orgId, operatingCompanyId)
  const expireContract = useExpireContract(orgId, operatingCompanyId)
  const cancelContract = useCancelContract(orgId, operatingCompanyId)
  const confirmPayslip = useConfirmPayslip(orgId, operatingCompanyId)
  const cancelPayslip = useCancelPayslip(orgId, operatingCompanyId)
  const createPayrollExportIntent = useCreatePayrollExportIntent(orgId, operatingCompanyId)
  const postPayslip = usePostPayslip(orgId, operatingCompanyId)
  const createOnboardingTemplate = useCreateOnboardingTemplate(orgId, operatingCompanyId)
  const csvImports = useHrCsvImportMutations(orgId)

  const moduleConfig = useMemo(() => hrModuleConfig(t), [t])

  const addCsvToolbar = (
    ec: EntityViewConfig,
    actions: EntityAction[],
  ): EntityViewConfig => {
    if (ec.view.mode !== "table") return ec
    // No HR tab opens an editor on row click, so let the table's default apply:
    // clicking a row selects it whenever an action needs a selection.
    return {
      ...ec,
      view: {
        ...ec.view,
        actions,
      },
    }
  }

  const runSelectedRows = async (
    rows: Record<string, unknown>[],
    label: string,
    fn: (row: Record<string, unknown>) => Promise<unknown>,
  ) => {
    setToolbarError(null)
    if (rows.length === 0) {
      setToolbarError(`Select at least one ${label}.`)
      return
    }
    try {
      for (const row of rows) await fn(row)
    } catch (e) {
      setToolbarError(e instanceof Error ? e.message : String(e))
      throw e
    }
  }

  const openEditRow = useCallback(
    (
      rows: Record<string, unknown>[],
      action: HrUpdateAction,
      buildForm: (row: Record<string, unknown>) => FormConfig,
    ) => {
      setToolbarError(null)
      if (rows.length !== 1) {
        setToolbarError("Select one row to edit.")
        return
      }
      setRowActionError(null)
      setRowAction({ action, row: rows[0]!, form: buildForm(rows[0]!) })
    },
    [],
  )

  const pricelistFieldOptions = useMemo(() => {
    const fromApi = pricelistRowsToSelectOptions(pricelists)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noPricelists"), disabled: true }]
  }, [pricelists, t])

  const employeeFieldOptions = useMemo(() => {
    const fromApi = employeeRowsToSelectOptions(employees as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noEmployees"), disabled: true }]
  }, [employees, t])

  const departmentFieldOptions = useMemo(() => {
    const fromApi = departmentRowsToSelectOptions(departments as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noDepartments"), disabled: true }]
  }, [departments, t])

  const leaveTypeFieldOptions = useMemo(() => {
    const fromApi = leaveTypeRowsToSelectOptions((leaveTypes as QueryRows).filter(row =>
      parseRecordId(row.organizationId ?? row.organization_id) === orgId
      && parseRecordId(row.companyId ?? row.company_id) === operatingCompanyId
      && (row.isActive ?? row.is_active) !== false))
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noLeaveTypes"), disabled: true }]
  }, [leaveTypes, t, orgId, operatingCompanyId])

  const payrollStructureFieldOptions = useMemo(() => {
    const fromApi = payrollStructureRowsToSelectOptions(payrollStructures as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noPayrollStructures"), disabled: true }]
  }, [payrollStructures, t])

  const employeeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newEmployeeForm(t), {
        departmentId: departmentFieldOptions,
      }),
    [t, departmentFieldOptions],
  )

  const leaveFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newLeaveRequestForm(t), {
        employeeId: employeeFieldOptions,
        leaveTypeId: leaveTypeFieldOptions,
      }),
    [t, employeeFieldOptions, leaveTypeFieldOptions],
  )
  const leaveReady = activeCompanyReady === true && permissionsReady === true && operatingCompanyId > 0n
    && sessionOrganizationId === organizationId && parseRecordId(activeCompanyId) === operatingCompanyId
    && !!identity && identity !== "unknown" && currentUser?.id === identity && checkPermission("hr_leave", "read").allowed
  const leaveSubmission = useLeaveSubmission({
    organizationId: orgId, companyId: operatingCompanyId, workspace: JSON.stringify([workspaceScopeKey, roles, policies]),
    ready: leaveReady, canApprove: canApproveLeave, canUpdate: checkPermission("hr_leave", "update").allowed,
    form: leaveFormConfig,
  })

  const contractFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newContractForm(t), {
        pricelistId: pricelistFieldOptions,
        employeeId: employeeFieldOptions,
      }),
    [t, pricelistFieldOptions, employeeFieldOptions],
  )

  const attendanceFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newAttendancePunchForm(t), {
        employeeId: employeeFieldOptions,
      }),
    [t, employeeFieldOptions],
  )

  const jobFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newJobPositionForm(t), {
        departmentId: departmentFieldOptions,
      }),
    [t, departmentFieldOptions],
  )

  // Employee, structure and contract are number fields in the config, so they become searchable pickers here.
  const payslipFormConfig = useMemo(
    () =>
      withLinkedPickers(newPayslipForm(t), {
        employeeId: recordOptions(employees as Record<string, unknown>[], (row) => row.name ?? row.workEmail ?? row.workPhone),
        structId: recordOptions(
          (payrollStructures as Record<string, unknown>[]).filter((row) => row.isActive !== false && row.isActive !== 0),
          (row) => row.name,
        ),
        contractId: recordOptions(contracts as Record<string, unknown>[], (row) => row.name),
      }),
    [t, employees, payrollStructures, contracts],
  )

  const salaryRuleFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newSalaryRuleForm(t), {
        structureId: payrollStructureFieldOptions,
      }),
    [t, payrollStructureFieldOptions],
  )

  const editEmployeeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editEmployeeForm(t), {
        departmentId: departmentFieldOptions,
      }),
    [t, departmentFieldOptions],
  )

  const editDepartmentFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editDepartmentForm(t), {
        parentId: departmentFieldOptions,
        managerId: employeeFieldOptions,
      }),
    [t, departmentFieldOptions, employeeFieldOptions],
  )

  const editJobPositionFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editJobPositionForm(t), {
        departmentId: departmentFieldOptions,
      }),
    [t, departmentFieldOptions],
  )

  const buildEditEmployeeForm = useCallback(
    (row: Record<string, unknown>) =>
      mergeFieldDefaultValues(editEmployeeFormConfig, employeeRowToFormDefaults(row)),
    [editEmployeeFormConfig],
  )

  const buildEditDepartmentForm = useCallback(
    (row: Record<string, unknown>) =>
      mergeFieldDefaultValues(editDepartmentFormConfig, departmentRowToFormDefaults(row)),
    [editDepartmentFormConfig],
  )

  const buildEditJobPositionForm = useCallback(
    (row: Record<string, unknown>) =>
      mergeFieldDefaultValues(editJobPositionFormConfig, jobPositionRowToFormDefaults(row)),
    [editJobPositionFormConfig],
  )

  const buildEditContractForm = useCallback(
    (row: Record<string, unknown>) =>
      mergeFieldDefaultValues(editContractForm(t), contractRowToFormDefaults(row)),
    [t],
  )

  const buildEditLeaveTypeForm = useCallback(
    (row: Record<string, unknown>) =>
      mergeFieldDefaultValues(editLeaveTypeForm(t), leaveTypeRowToFormDefaults(row)),
    [t],
  )

  const openCreateEmployee = useCallback(
    () => setQuickActionForm({ form: employeeFormConfig, action: "createEmployee" }),
    [employeeFormConfig],
  )

  const openCreateLeaveRequest = useCallback(
    () => setQuickActionForm({ form: leaveFormConfig, action: "createLeaveRequest" }),
    [leaveFormConfig],
  )

  const openCreateContract = useCallback(
    () => setQuickActionForm({ form: contractFormConfig, action: "createContract" }),
    [contractFormConfig],
  )

  const allocationRows = useMemo(
    () =>
      mapAllocationRows(
        leaveAllocations as Record<string, unknown>[],
        employees as unknown as Record<string, unknown>[],
        leaveTypes as unknown as Record<string, unknown>[],
      ),
    [leaveAllocations, employees, leaveTypes],
  )

  // The employee list and the employee record sheet edit the same fields with the same command.
  const updateEmployeeAsync = updateEmployee.mutateAsync
  const employeeInlineEdits = useMemo(
    (): Record<string, EntityInlineEdit> => ({
      name: {
        kind: "text",
        save: async (row, value) => {
          const name = String(value).trim()
          if (!name) throw new Error(t("hr.inlineEdit.nameRequired", { defaultValue: "An employee needs a name" }))
          await updateEmployeeAsync({ employeeId: Number(row.id), params: { name } })
        },
      },
      jobTitle: {
        kind: "text",
        save: async (row, value) => {
          const jobTitle = String(value).trim()
          if (!jobTitle) throw new Error(t("hr.inlineEdit.jobTitleRequired", { defaultValue: "Enter a job title" }))
          await updateEmployeeAsync({ employeeId: Number(row.id), params: { jobTitle } })
        },
      },
    }),
    [t, updateEmployeeAsync],
  )

  const openArchiveEmployee = useCallback(
    (rows: Record<string, unknown>[]) => {
      const eligible = rows.filter(canArchiveEmployeeRow)
      if (eligible.length === 0) {
        setToolbarError(
          t("hr.employees.archive.alreadyArchived", {
            defaultValue: "Only active employees can be archived. Refresh the employee list and try again.",
          }),
        )
        return
      }
      setToolbarError(null)
      setRowActionError(null)
      setRowAction({
        action: "archiveEmployee",
        rows: eligible,
        form: buildArchiveEmployeeForm(eligible, t),
      })
    },
    [t],
  )

  const employeeRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = employeeStatusBadges(t)
    return {
      titleKey: "name",
      statusKey: "employmentType",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: withDetailInlineEdits(employeeDetailConfig(t), employeeInlineEdits),
      auditTableName: "hr_employee",
      discussion: {},
      actions: (record, close) => {
        if (!isEmployeeActiveRow(record)) {
          return (
            <Badge variant="secondary" data-testid="employee-sheet-archived-badge">
              {t("hr.employees.archive.archivedBadge", { defaultValue: "Archived" })}
            </Badge>
          )
        }
        if (!canUpdateEmployee || !canArchiveEmployeeRow(record)) return null
        return (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="employee-sheet-archive"
            onClick={() => {
              close()
              openArchiveEmployee([record])
            }}
          >
            {t("hr.employees.archive.action", { defaultValue: "Archive employee" })}
          </Button>
        )
      },
      customTabs: [
        {
          id: "onboarding",
          label: "Onboarding",
          content: (record) => (
            <HrOnboardingPanel
              organizationId={orgId}
              companyId={operatingCompanyId}
              employeeId={employeeRowId(record)}
            />
          ),
        },
        {
          id: "documents",
          label: "Documents",
          content: (record) => (
            <HrDocumentsPanel
              organizationId={orgId}
              companyId={operatingCompanyId}
              employeeId={employeeRowId(record)}
            />
          ),
        },
        // Hidden entirely when the user cannot read the resource.
        ...(offboardingQuery.data?.status === "denied"
          ? []
          : [
              {
                id: "offboarding",
                label: t("hr.offboarding.tab", { defaultValue: "Offboarding" }),
                content: (record: Record<string, unknown>) => (
                  <HrOffboardingPanel
                    state={offboardingQuery.data as QueryResourceState<Record<string, unknown>> | undefined}
                    isLoading={offboardingQuery.isLoading}
                    isError={offboardingQuery.isError}
                    employeeId={employeeRowId(record)}
                  />
                ),
              },
            ]),
        ...(statutoryIdsQuery.data?.status === "denied"
          ? []
          : [
              {
                id: "statutory-ids",
                label: t("hr.statutoryIds.tab", { defaultValue: "Statutory IDs" }),
                content: (record: Record<string, unknown>) => (
                  <HrStatutoryIdsPanel
                    state={statutoryIdsQuery.data as QueryResourceState<Record<string, unknown>> | undefined}
                    isLoading={statutoryIdsQuery.isLoading}
                    isError={statutoryIdsQuery.isError}
                    employeeId={employeeRowId(record)}
                  />
                ),
              },
            ]),
      ],
    }
  }, [
    t,
    orgId,
    operatingCompanyId,
    canUpdateEmployee,
    openArchiveEmployee,
    employeeInlineEdits,
    offboardingQuery.data,
    offboardingQuery.isLoading,
    offboardingQuery.isError,
    statutoryIdsQuery.data,
    statutoryIdsQuery.isLoading,
    statutoryIdsQuery.isError,
  ])

  const leaveRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = leaveRequestStatusBadges(t)
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: leaveDetailConfig(t),
      auditTableName: "hr_leave",
      actions: (row, close) => <AskAboutWorkspaceRecord actionKey="hr.leave.open"
        companyId={row.companyId ?? row.company_id} recordId={row.id}
        label={String(row.name ?? "")} closeRecord={close} />,
      discussion: {},
      customTabs: [
        {
          id: "approval",
          label: t("hr.workflow.approvalTimeline", { defaultValue: "Approval timeline" }),
          content: (record) => <div className="space-y-3">
            {leaveReady && canApproveLeave && <SubmissionReview kind="leave" subjectId={record.id}
              organizationId={orgId} companyId={record.companyId ?? record.company_id} />}
            <LeaveApprovalTimelinePanel record={record} />
          </div>,
        },
      ],
    }
  }, [t, leaveReady, canApproveLeave, orgId])

  const contractRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = contractStatusBadges(t)
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: contractDetailConfig(t),
      auditTableName: "hr_contract",
      discussion: {},
      customTabs: [
        {
          id: "compensation",
          label: t("hr.contracts.compensationTimeline"),
          content: (record) => (
            <CompensationTimelinePanel
              contractId={String(record.id ?? "")}
              events={compensationEvents as QueryRows}
            />
          ),
        },
      ],
    }
  }, [t, compensationEvents])

  const recruitmentPositions = useMemo(
    () => jobPositions.filter((j) => isOpenJobPosition(j, operatingCompanyId)),
    [jobPositions, operatingCompanyId],
  )

  const orgChartTab = useMemo(
    () => ({
      id: "org-chart",
      label: "Org Chart",
      type: "custom" as const,
      customContent: (
        <OrgChartPanel
          departments={departments as Record<string, unknown>[]}
          employees={employees as Record<string, unknown>[]}
        />
      ),
    }),
    [departments, employees],
  )

  const performanceTab = useMemo(
    () => ({
      id: "performance",
      label: "Performance",
      type: "custom" as const,
      customContent: (
        <HrPerformancePanel
          organizationId={orgId}
          companyId={operatingCompanyId}
          employees={employees as QueryRows}
        />
      ),
    }),
    [orgId, operatingCompanyId, employees],
  )

  const benefitsTab = useMemo(
    () => ({
      id: "benefits",
      label: "Benefits",
      type: "custom" as const,
      customContent: (
        <HrBenefitsPanel
          organizationId={orgId}
          companyId={operatingCompanyId}
          employees={employees as QueryRows}
        />
      ),
    }),
    [orgId, operatingCompanyId, employees],
  )

  const recruitmentTab = useMemo(
    () => ({
      id: "recruitment",
      label: "Recruitment",
      type: "custom" as const,
      customContent: (
        <HrRecruitmentPanel
          organizationId={orgId}
          companyId={operatingCompanyId}
        />
      ),
    }),
    [orgId, operatingCompanyId],
  )

  const liveSections = useMemo(() => {
    const { previousRange, inCurrentRange, inPreviousRange } = dashboardActivityRanges(dashboardTimeRange)

    const activeEmployees = employees.filter((e) => e.isActive)
    const payslipExportQueue = payslipsToExport.length
    const runningContracts = contracts.filter((c) => contractState(c) === "Open").length
    const openPositions = jobPositions.filter((j) => isOpenJobPosition(j, operatingCompanyId)).length

    const visibleLeaves = leaves.filter(l => leaveInHistory(l, dashboardTimeRange))
    const currentContracts = contracts.filter((c) => inCurrentRange(c as Record<string, unknown>)).length
    const previousContracts = contracts.filter((c) => inPreviousRange(c as Record<string, unknown>)).length

    return mapDashboardWidgets(moduleConfig, (w) => {
            if (w.type === "stat-cards") {
              return {
                ...w,
                data: {
                  stats: [
                    { label: t("hr.dashboard.totalHeadcount"), value: activeEmployees.length.toString(), icon: "Users" },
                    { label: t("hr.dashboard.openPositions"), value: openPositions.toString(), icon: "UserPlus" },
                    ...(pendingLeaves != null ? [{
                      label: t("hr.dashboard.pendingLeaveRequests"),
                      value: pendingLeaves.toString(),
                      icon: "Calendar",
                      onClick: () => router.push(workspaceQueueRoutes.leaveReview.href),
                    }] : []),
                    {
                      label: t("hr.dashboard.payslipsToExport", { defaultValue: "Payslips to export" }),
                      value: payslipExportQueue.toString(),
                      icon: "Banknote",
                      onClick: () => router.push(hrOperationsQueueHref("payslipsToExport")),
                    },
                    {
                      label: t("hr.dashboard.runningContracts"),
                      value: runningContracts.toString(),
                      change: previousRange ? percentChange(currentContracts, previousContracts) : undefined,
                      icon: "FileText",
                    },
                  ],
                },
              }
            }
            if (w.type === "quick-actions") {
              const handlers: Record<string, () => void> = {
                create_employee: () => setQuickActionForm({ form: employeeFormConfig, action: "createEmployee" }),
                create_leave: () => setQuickActionForm({ form: leaveFormConfig, action: "createLeaveRequest" }),
                create_contract: () => setQuickActionForm({ form: contractFormConfig, action: "createContract" }),
                create_payslip: () => setQuickActionForm({ form: payslipFormConfig, action: "createPayslip" }),
                create_job_position: () => setQuickActionForm({ form: jobFormConfig, action: "createJobPosition" }),
              }
              return {
                ...w,
                data: {
                  ...w.data,
                  actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
                },
              }
            }
            if (w.id === "hr-by-department") {
              const byDept = groupBy(
                employees.filter((e) => e.isActive),
                (e) => {
                  if (!e.departmentId) return "Other"
                  const dept = departments.find((d) => d.id === e.departmentId)
                  return String(dept?.name ?? `Dept ${String(e.departmentId).slice(-4)}`)
                },
              )
              const values = Object.entries(byDept)
                .map(([dept, emps]) => ({ dept, Employees: emps.length }))
                .sort((a, b) => b.Employees - a.Employees)
                .slice(0, 7)
              return { ...w, data: { ...(w.data as Record<string, unknown>), values } }
            }
            if (w.id === "hr-leave-usage") {
              const leaveTypeNames = new Map(
                (leaveTypes as Record<string, unknown>[]).map((lt) => [String(lt.id), String(lt.name ?? "")]),
              )
              const byType = groupBy(
                visibleLeaves,
                (l) => leaveTypeNames.get(String(l.leaveTypeId ?? "")) || t("hr.dashboard.unspecifiedLeaveType"),
              )
              const colors = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))"]
              const totalDays = visibleLeaves.reduce((s, l) => s + Number(l.numberOfDays ?? 0), 0)
              const metrics = Object.entries(byType)
                .map(([label, typeLeaves]) => ({
                  label,
                  value: Math.round(typeLeaves.reduce((s, l) => s + Number(l.numberOfDays ?? 0), 0)),
                  max: Math.max(1, Math.round(totalDays)),
                  color: "hsl(var(--chart-1))",
                }))
                .sort((a, b) => b.value - a.value)
                .slice(0, 4)
                .map((m, i) => ({ ...m, color: colors[i] ?? "hsl(var(--chart-1))" }))
              return { ...w, title: t("hr.dashboard.requestedLeaveDays"), data: { metrics } }
            }
            if (w.type === "line-chart" && w.id === "hr-headcount-trend") {
              const headcountLabel = t("hr.dashboard.headcount")
              const values = headcountHistory(employees, dashboardTimeRange).map(point => ({
                month: point.month, [headcountLabel]: point.Headcount,
              }))
              return {
                ...w,
                title: t("hr.dashboard.headcountTrend"),
                data: { ...w.data, series: w.data.series.map(series => ({ ...series, name: headcountLabel })), values },
              }
            }
            if (w.id === "hr-open-roles") {
              const applicantRows = applicants as QueryRows
              const rows = jobPositions
                .filter((j) => isOpenJobPosition(j, operatingCompanyId))
                .slice(0, 5)
                .map((j) => {
                  const dept = departments.find((d) => d.id === j.departmentId)
                  const jobId = Number(j.id)
                  const candidates = applicantRows.filter((a) => {
                    const row = a as Record<string, unknown>
                    return Number(row.job_position_id ?? row.jobPositionId ?? 0) === jobId
                  }).length
                  return {
                    role: String(j.name ?? ""),
                    dept: String(dept?.name ?? "—"),
                    candidates,
                    stage: "Open",
                    posted: "—",
                  }
                })
              return { ...w, data: { ...(w.data as Record<string, unknown>), rows } }
            }
            return w
              })
  }, [
    employees,
    router,
    leaveTypes,
    departments,
    leaves,
    pendingLeaves,
    payslipsToExport,
    contracts,
    jobPositions,
    operatingCompanyId,
    applicants,
    moduleConfig,
    dashboardTimeRange,
    t,
    employeeFormConfig,
    leaveFormConfig,
    contractFormConfig,
    jobFormConfig,
  ])

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    return hrCsvImportForm(t, csvKind)
  }, [csvKind, t])

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabGroups: moduleConfig.tabGroups?.map((group) => group.tabIds.includes("leaves")
          ? { ...group, tabIds: [...group.tabIds, "leave-review"] }
          : group),
        tabs: [
          ...withDashboardSections(moduleConfig, [
            ...liveSections.flatMap((section) => section.id === "hr-kpis" && canReadAbsences
              ? [section, createPageContentSection({
                  id: "approved-absences",
                  title: t("operationalWorkspaces.p3.absences", { defaultValue: "Approved absences" }),
                  content: <AbsenceCalendarPanel key={workspaceScopeKey} scope={{ organizationId: orgId, companyId: operatingCompanyId }}
                    employees={employees} leaves={leaves} />,
                })]
              : [section]),
            createPageContentSection({
              id: "hr-history-basis",
              title: t("hr.dashboard.historyBasisTitle"),
              content: <p className="text-sm text-muted-foreground">{t("hr.dashboard.historyBasis")}</p>,
            }),
          ]).tabs.flatMap((tab): ModuleTab | ModuleTab[] => {
          if (tab.id === "recruitment") return []
          if (tab.id === "departments" && tab.entityConfig) {
            return {
              ...tab,
              createForm: newDepartmentForm(t),
              createLabel: "New Department",
              createAction: "createDepartment",
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-department",
                  label: t("hr.toolbar.importDepartmentCsv"),
                  onClick: () => setCsvKind("department"),
                },
                {
                  id: "edit-department",
                  label: "Edit",
                  requiresSelection: true,
                  onClick: (rows) => openEditRow(rows, "updateDepartment", buildEditDepartmentForm),
                },
              ]),
            }
          }
          if (tab.id === "leaves" && tab.entityConfig) {
            const entityConfig = addCsvToolbar(tab.entityConfig, [
              {
                id: "csv-leave-type",
                permission: { resource: "hr_leave_type", action: "create" },
                label: t("hr.toolbar.importLeaveTypeCsv"),
                onClick: () => setCsvKind("leave_type"),
              },
              {
                id: "csv-leave",
                permission: { resource: "hr_leave", action: "create" },
                label: t("hr.toolbar.importLeaveCsv"),
                onClick: () => setCsvKind("leave"),
              },
              ...savedImport("hr_leave"),
              {
                id: "submit-leave",
                permission: { resource: "hr_leave", action: "update" },
                label: leaveSubmission.labels.submit,
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) => leaveSubmission.can("submit", rows),
                onClick: (rows) => leaveSubmission.open("submit", rows),
              },
              {
                id: "approve-leave",
                permission: { resource: "hr_leave", action: "approve" },
                label: leaveSubmission.labels.approve,
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) => leaveSubmission.can("approve", rows),
                onClick: (rows) => leaveSubmission.open("approve", rows),
              },
              {
                id: "refuse-leave",
                permission: { resource: "hr_leave", action: "approve" },
                label: leaveSubmission.labels.refuse,
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) => leaveSubmission.can("refuse", rows),
                onClick: (rows) => leaveSubmission.open("refuse", rows),
              },
              {
                id: "cancel-approved-leave",
                permission: { resource: "hr_leave", action: "approve" },
                label: t("hr.leaveCancellation.action", { defaultValue: "Cancel approved leave" }),
                requiresSelection: true,
                selection: "single",
                isApplicable: (rows) => canApproveLeave && rows.length === 1
                  && cancellableLeaveId(rows[0]!, orgId, operatingCompanyId) != null,
                onClick: (rows) => {
                  const leaveId = rows.length === 1 && cancellableLeaveId(rows[0]!, orgId, operatingCompanyId)
                  if (!canApproveLeave || !leaveId) return
                  setToolbarError(null)
                  setRowActionError(null)
                  setRowAction({
                    action: "cancelApprovedLeave",
                    leaveId,
                    form: {
                      id: "cancel-approved-leave",
                      title: t("hr.leaveCancellation.action", { defaultValue: "Cancel approved leave" }),
                      submitLabel: t("hr.leaveCancellation.submit", { defaultValue: "Confirm cancellation" }),
                      sections: [{
                        id: "cancellation",
                        description: t("hr.leaveCancellation.description", {
                          id: leaveId.toString(),
                          defaultValue: "Cancel leave #{{id}}. This restores the reserved balance and updates capacity. Prior approvals stay in the audit history.",
                        }),
                        fields: [{
                          id: "cancellation-reason",
                          name: "reason",
                          label: t("hr.leaveCancellation.reason", { defaultValue: "Reason for cancellation" }),
                          type: "textarea",
                          format: "plain",
                          required: true,
                        }],
                      }],
                    },
                  })
                },
              },
              {
                id: "reset-leave",
                permission: { resource: "hr_leave", action: "update" },
                label: leaveSubmission.labels.reset,
                requiresSelection: true,
                selection: "multiple",
                isApplicable: (rows) => leaveSubmission.can("reset", rows),
                onClick: (rows) => leaveSubmission.open("reset", rows),
              },
            ])
            const requestTab: ModuleTab = {
              ...tab,
              createForm: leaveFormConfig,
              createPermission: { resource: "hr_leave", action: "create" },
              recordSheet: leaveRecordSheet,
              entityConfig: attachEmptyStateAction(entityConfig, openCreateLeaveRequest),
            }
            if (!canApproveLeave || entityConfig.view.mode !== "table") return requestTab

            return [requestTab, {
              id: "leave-review",
              label: t("hr.leaveRequests.reviewTab", { defaultValue: "Review leave" }),
              type: "entity",
              description: t("hr.leaveRequests.reviewDescription", { defaultValue: "Submitted leave requests awaiting a decision." }),
              recordSheet: leaveRecordSheet,
              entityConfig: {
                ...entityConfig,
                id: "leave-review-table",
                view: {
                  ...entityConfig.view,
                  actions: entityConfig.view.actions?.filter(({ id }) =>
                    id === "approve-leave" || id === "refuse-leave"
                  ),
                  emptyState: undefined,
                  emptyMessage: t("hr.leaveRequests.reviewEmpty", { defaultValue: "No leave requests are awaiting approval." }),
                },
              },
            }]
          }
          if (tab.id === "leave-allocations") {
            const cols = allocationOptionalColumns(allocationRows)
            return {
              ...tab,
              entityConfig: leaveAllocationsTableConfig(t, {
                employeeOptions: employeeRowsToSelectOptions(employees as unknown as Record<string, unknown>[]),
                leaveTypeOptions: leaveTypeRowsToSelectOptions(leaveTypes as unknown as Record<string, unknown>[]),
                showPeriod: cols.period,
                showValidity: cols.validity,
                showState: cols.state,
                emptyMessage: leaveAllocationsError
                  ? t("hr.leaveAllocations.loadError", { defaultValue: "Could not load leave allocations." })
                  : undefined,
              }),
            }
          }
          if (tab.id === "attendance" && tab.entityConfig) {
            return {
              ...tab,
              createForm: attendanceFormConfig,
              entityConfig: attachEmptyStateAction(tab.entityConfig, () =>
                setQuickActionForm({ form: attendanceFormConfig, action: "createAttendancePunch" }),
              ),
            }
          }
          if (tab.id === "contracts" && tab.entityConfig) {
            return {
              ...tab,
              createForm: contractFormConfig,
              recordSheet: contractRecordSheet,
              entityConfig: attachEmptyStateAction(
                addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-contract",
                  label: t("hr.toolbar.importContractCsv"),
                  onClick: () => setCsvKind("contract"),
                },
                ...savedImport("hr_contract"),
                {
                  id: "edit-contract",
                  label: "Edit",
                  requiresSelection: true,
                  onClick: (rows) => openEditRow(rows, "updateContract", buildEditContractForm),
                },
                {
                  id: "open-contract",
                  label: "Open",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => contractState(row) === "New"),
                  successMessage: t("common.actionCompleted", { action: "Open" }),
                  onClick: (rows) => runSelectedRows(rows, "contract", (row) => openContract.mutateAsync(Number(row.id))),
                },
                {
                  id: "expire-contract",
                  label: "Expire",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => contractState(row) === "Open"),
                  successMessage: t("common.actionCompleted", { action: "Expire" }),
                  onClick: (rows) => runSelectedRows(rows, "contract", (row) => expireContract.mutateAsync({ contractId: Number(row.id) })),
                },
                {
                  id: "cancel-contract",
                  label: "Cancel",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every(canCancelContract),
                  successMessage: t("common.actionCompleted", { action: "Cancel" }),
                  onClick: (rows) => runSelectedRows(rows, "contract", (row) => cancelContract.mutateAsync(Number(row.id))),
                },
              ]),
                openCreateContract,
              ),
            }
          }
          if (tab.id === "payslips" && tab.entityConfig) {
            return {
              ...tab,
              createForm: payslipFormConfig,
              createPermission: { resource: "hr_payroll", action: "create" },
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-payroll-structure",
                  permission: { resource: "hr_payroll", action: "create" },
                  label: t("hr.toolbar.importPayrollStructureCsv"),
                  onClick: () => setCsvKind("payroll_structure"),
                },
                {
                  id: "csv-salary-rule",
                  permission: { resource: "hr_payroll", action: "create" },
                  label: t("hr.toolbar.importSalaryRuleCsv"),
                  onClick: () => setCsvKind("salary_rule"),
                },
                {
                  id: "csv-payslip",
                  permission: { resource: "hr_payroll", action: "create" },
                  label: t("hr.toolbar.importPayslipCsv"),
                  onClick: () => setCsvKind("payslip"),
                },
                ...savedImport("hr_payslip"),
                {
                  id: "approve-payslip",
                  permission: { resource: "hr_payroll", action: "confirm" },
                  label: "Approve for export",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.some((row) => payslipState(row) === "Draft"),
                  onClick: (rows) => {
                    setToolbarError(null)
                    const draftRows = rows.filter((row) => payslipState(row) === "Draft")
                    if (draftRows.length === 0) {
                      setToolbarError("Select at least one draft payslip.")
                      return
                    }
                    setRowActionError(null)
                    setRowAction({
                      action: "confirmPayslip",
                      rows: draftRows,
                      form: buildApprovePayslipForm(draftRows),
                    })
                  },
                },
                {
                  id: "export-payslip",
                  permission: { resource: "hr_payroll", action: "confirm" },
                  label: "Create payroll export",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.some((row) => payslipState(row) === "Verify"),
                  successMessage: t("common.actionCompleted", { action: "Create payroll export" }),
                  onClick: async (rows) => {
                    setToolbarError(null)
                    const verifyRows = rows.filter((row) => payslipState(row) === "Verify")
                    if (verifyRows.length === 0) {
                      setToolbarError("Select Verify (approved) payslips to export.")
                      return
                    }
                    try {
                      for (const row of verifyRows) {
                        const payslipId = Number(row.id)
                        await createPayrollExportIntent.mutateAsync({
                          payslipId,
                          idempotencyKey: `payslip-export-${payslipId}-${Date.now()}`,
                          payload: JSON.stringify({
                            payslipId,
                            grossWage: row.grossWage ?? row.gross_wage,
                            netWage: row.netWage ?? row.net_wage,
                          }),
                        })
                      }
                    } catch (e) {
                      setToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "post-payslip",
                  permission: { resource: "hr_payroll", action: "confirm" },
                  label: "Post to GL",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.some((row) => payslipState(row) === "Verify"),
                  onClick: (rows) => {
                    setToolbarError(null)
                    const verifyRows = rows.filter((row) => payslipState(row) === "Verify")
                    if (verifyRows.length === 0) {
                      setToolbarError("Select Verify (approved) payslips to post.")
                      return
                    }
                    setRowActionError(null)
                    setRowAction({ action: "postPayslip", rows: verifyRows })
                  },
                },
                {
                  id: "cancel-payslip",
                  permission: { resource: "hr_payroll", action: "cancel" },
                  label: "Cancel",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every(canCancelPayslip),
                  successMessage: t("common.actionCompleted", { action: "Cancel" }),
                  onClick: (rows) => runSelectedRows(rows, "payslip", (row) => cancelPayslip.mutateAsync(Number(row.id))),
                },
              ]),
            }
          }
          if (tab.id === "job-positions" && tab.entityConfig) {
            return {
              ...tab,
              createForm: jobFormConfig,
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-job-position",
                  label: t("hr.toolbar.importJobPositionCsv"),
                  onClick: () => setCsvKind("job_position"),
                },
                {
                  id: "csv-resource",
                  label: t("hr.toolbar.importResourceCsv"),
                  onClick: () => setCsvKind("resource"),
                },
                {
                  id: "edit-job-position",
                  label: "Edit",
                  requiresSelection: true,
                  onClick: (rows) => openEditRow(rows, "updateJobPosition", buildEditJobPositionForm),
                },
              ]),
            }
          }
          if (tab.id === "leave-types" && tab.entityConfig) {
            return {
              ...tab,
              createForm: newLeaveTypeForm(t),
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-leave-type",
                  label: t("hr.toolbar.importLeaveTypeCsv"),
                  onClick: () => setCsvKind("leave_type"),
                },
                {
                  id: "edit-leave-type",
                  label: "Edit",
                  requiresSelection: true,
                  onClick: (rows) => openEditRow(rows, "updateLeaveType", buildEditLeaveTypeForm),
                },
              ]),
            }
          }
          if (tab.id === "payroll-structures" && tab.entityConfig) {
            return {
              ...tab,
              createForm: newPayrollStructureForm(t),
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-payroll-structure",
                  permission: { resource: "hr_payroll", action: "create" },
                  label: t("hr.toolbar.importPayrollStructureCsv"),
                  onClick: () => setCsvKind("payroll_structure"),
                },
              ]),
            }
          }
          if (tab.id === "salary-rules" && tab.entityConfig) {
            return {
              ...tab,
              createForm: salaryRuleFormConfig,
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-salary-rule",
                  permission: { resource: "hr_payroll", action: "create" },
                  label: t("hr.toolbar.importSalaryRuleCsv"),
                  onClick: () => setCsvKind("salary_rule"),
                },
              ]),
            }
          }
          if (tab.id === "onboarding-templates" && tab.entityConfig) {
            return {
              ...tab,
              createForm: newOnboardingTemplateForm,
              createLabel: "New template",
              createAction: "createOnboardingTemplate",
            }
          }
          if (tab.id === "employees" && tab.entityConfig) {
            const employeeEntityConfig: EntityViewConfig =
              tab.entityConfig.view.mode === "table"
                ? {
                    ...tab.entityConfig,
                    view: {
                      ...tab.entityConfig.view,
                      rowSelectionToggleOnClick: false,
                      filters: [
                        ...(tab.entityConfig.view.filters ?? []),
                        ...((tab.entityConfig.view.filters ?? []).some((f) => f.key === "isActive")
                          ? []
                          : [
                              {
                                key: "isActive",
                                label: t("hr.employees.filters.status.label", { defaultValue: "Status" }),
                                type: "select" as const,
                                options: [
                                  {
                                    value: "true",
                                    label: t("hr.employees.filters.status.active", { defaultValue: "Active" }),
                                  },
                                  {
                                    value: "false",
                                    label: t("hr.employees.filters.status.archived", { defaultValue: "Archived" }),
                                  },
                                ],
                              },
                            ]),
                      ],
                      actions: [
                        ...(tab.entityConfig.view.actions ?? []),
                        {
                          id: "edit-employee",
                          permission: { resource: "hr_employee", action: "update" },
                          label: t("common.edit", { defaultValue: "Edit" }),
                          requiresSelection: true,
                          selection: "single",
                          onClick: (rows) => openEditRow(rows, "updateEmployee", buildEditEmployeeForm),
                        },
                        {
                          id: "archive-employee",
                          permission: { resource: "hr_employee", action: "update" },
                          label: t("hr.employees.archive.action", { defaultValue: "Archive employee" }),
                          variant: "destructive",
                          requiresSelection: true,
                          selection: "single",
                          isApplicable: (rows) => rows.length === 1 && canArchiveEmployeeRow(rows[0]!),
                          onClick: openArchiveEmployee,
                        },
                      ],
                    },
                  }
                : tab.entityConfig
            return {
              ...tab,
              createForm: employeeFormConfig,
              recordSheet: employeeRecordSheet,
              insightSections: canReadCapacity ? [...(tab.insightSections ?? []), createPageContentSection({
                id: "team-capacity",
                shortcut: t("operationalWorkspaces.p3.capacity", { defaultValue: "Team capacity" }),
                title: t("operationalWorkspaces.p3.capacity", { defaultValue: "Team capacity" }),
                content: <HrCapacityPanel key={workspaceScopeKey} scope={{ organizationId: orgId, companyId: operatingCompanyId }}
                  employees={employees} />,
              })] : tab.insightSections,
              entityConfig: attachEmptyStateAction(
                withInlineEdits(employeeEntityConfig, employeeInlineEdits),
                openCreateEmployee,
              ),
            }
          }
          return tab
        }),
          orgChartTab,
          performanceTab,
          benefitsTab,
          recruitmentTab,
          {
            // Work queues and workforce-planning counters, kept off the header.
            id: "operations",
            label: t("hr.operationsTab", { defaultValue: "Operations" }),
            type: "custom" as const,
            description: t("hr.operationsTabDescription", {
              defaultValue: "Approval and export queues, workforce planning",
            }),
            customContent: (
              <div className="space-y-4">
                <HrOpsQueuePanel
                  leavesToApprove={pendingLeaves}
                  payslipsToExport={payslipsToExport.length}
                  hrIntegrationIntentsPending={hrIntegrationIntentsPending.length}
                  onOpenLeavesToApprove={() => router.push(hrOperationsQueueHref("leavesToApprove", { canApproveLeave }))}
                  onOpenPayslipsToExport={() => router.push(hrOperationsQueueHref("payslipsToExport"))}
                />
                <HrAdvancedWfmPanel
                  laborCostSnapshots={laborCostSnapshots.length}
                  shiftOptJobs={shiftOptJobs.length}
                  globalAssignments={globalAssignments.length}
                  capacityForecast={hrCapacityForecast.length}
                />
              </div>
            ),
          },
        ],
      }) as ModuleConfig,
    [
      savedImport,
      moduleConfig,
      allocationRows,
      orgId,
      operatingCompanyId,
      workspaceScopeKey,
      canReadCapacity,
      canReadAbsences,
      leaves,
      leaveAllocationsError,
      employees,
      leaveTypes,
      orgChartTab,
      performanceTab,
      benefitsTab,
      recruitmentTab,
      pendingLeaves,
      payslipsToExport.length,
      hrIntegrationIntentsPending.length,
      laborCostSnapshots.length,
      shiftOptJobs.length,
      globalAssignments.length,
      hrCapacityForecast.length,
      liveSections,
      employeeFormConfig,
      leaveFormConfig,
      contractFormConfig,
      attendanceFormConfig,
      payslipFormConfig,
      jobFormConfig,
      salaryRuleFormConfig,
      departmentFieldOptions,
      employeeRecordSheet,
      leaveRecordSheet,
      contractRecordSheet,
      openCreateEmployee,
      openCreateLeaveRequest,
      openCreateContract,
      t,
      leaveSubmission,
      canApproveLeave,
      orgId,
      operatingCompanyId,
      openContract,
      expireContract,
      cancelContract,
      cancelPayslip,
      openEditRow,
      openArchiveEmployee,
      buildEditEmployeeForm,
      buildEditDepartmentForm,
      buildEditJobPositionForm,
      buildEditContractForm,
      buildEditLeaveTypeForm,
      employeeInlineEdits,
    ],
  )

  const data = useMemo(
    () => ({
      employees: employees as unknown as Record<string, unknown>[],
      departments: departments as unknown as Record<string, unknown>[],
      leaves: leaves.map((row) => ({ ...row, state: leaveRowState(row) })),
      "leave-review": leavesToApprove.map((row) => ({ ...row, state: leaveRowState(row) })),
      contracts: contracts.map((row) => ({ ...row, state: contractState(row) })),
      payslips: payslips.map((row) => ({ ...row, state: payslipState(row) })),
      "job-positions": jobPositions as unknown as Record<string, unknown>[],
      recruitment: recruitmentPositions as unknown as Record<string, unknown>[],
      "leave-types": leaveTypes as unknown as Record<string, unknown>[],
      "leave-allocations": allocationRows as unknown as Record<string, unknown>[],
      "payroll-structures": payrollStructures as unknown as Record<string, unknown>[],
      "salary-rules": salaryRules as unknown as Record<string, unknown>[],
      "onboarding-templates": onboardingTemplates as unknown as Record<string, unknown>[],
      attendance: attendance as unknown as Record<string, unknown>[],
      "compensation-events": compensationEvents as unknown as Record<string, unknown>[],
    }),
    [employees, departments, leaves, leavesToApprove, contracts, payslips, jobPositions, recruitmentPositions, leaveTypes, allocationRows, payrollStructures, salaryRules, onboardingTemplates, attendance, compensationEvents]
  )

  const kpiStrips = useMemo(() => {
    const tiles: KpiTileDef[] = [
      {
        key: "pending",
        label: t("hr.dashboard.pendingLeaveRequests"),
        value: data.leaves.filter(isPendingLeave).length,
        tone: "warning",
        matches: isPendingLeave,
      },
      {
        key: "validated",
        label: hrLeaveLabels.label("Validated", t),
        value: data.leaves.filter((row) => leaveRowState(row) === "Validated").length,
        tone: "success",
        matches: (row) => leaveRowState(row) === "Validated",
      },
    ]
    return leavesRead.state.status === "ready" ? { leaves: { tiles } } : undefined
  }, [data.leaves, leavesRead.state.status, t])

  const dataState = {
    dashboard: mergeModuleStates([
      employeesRead.state, leaveTypesRead.state, departmentsRead.state, leavesRead.state,
      ...(canApproveLeave ? [leavesToApproveRead.state] : []),
      payslipsToExportRead.state, contractsRead.state, jobPositionsRead.state, applicantsRead.state,
    ]),
    employees: employeesRead.state,
    departments: departmentsRead.state,
    leaves: leavesRead.state,
    "leave-review": leavesToApproveRead.state,
    "leave-allocations": leaveAllocationsRead.state,
    attendance: attendanceRead.state,
    contracts: contractsRead.state,
    payslips: payslipsRead.state,
    "job-positions": jobPositionsRead.state,
    recruitment: jobPositionsRead.state,
    "leave-types": leaveTypesRead.state,
    "payroll-structures": payrollStructuresRead.state,
    "salary-rules": salaryRulesRead.state,
    "onboarding-templates": onboardingTemplatesRead.state,
    "compensation-events": compensationEventsRead.state,
    "org-chart": mergeModuleStates([departmentsRead.state, employeesRead.state]),
  }
  type HrTab = keyof typeof dataState
  const tabUsable = (tab: HrTab | undefined) => tab == null || canUseModuleData(dataState[tab])
  const actionTabs: Record<string, HrTab> = {
    createEmployee: "employees", createLeaveRequest: "leaves", createContract: "contracts",
    createPayslip: "payslips", createJobPosition: "job-positions", createDepartment: "departments",
    createLeaveType: "leave-types", createPayrollStructure: "payroll-structures",
    createSalaryRule: "salary-rules", createAttendancePunch: "attendance",
    createOnboardingTemplate: "onboarding-templates",
  }
  const rowActionTabs: Record<NonNullable<HrRowAction>["action"], HrTab> = {
    cancelApprovedLeave: "leaves",
    archiveEmployee: "employees", updateEmployee: "employees", confirmPayslip: "payslips",
    postPayslip: "payslips", updateDepartment: "departments", updateJobPosition: "job-positions",
    updateContract: "contracts", updateLeaveType: "leave-types",
  }
  const csvTabs: Record<HrCsvImportKind, HrTab> = {
    resource: "employees", employee: "employees", department: "departments", job_position: "job-positions",
    contract: "contracts", leave_type: "leave-types", leave: "leaves",
    payroll_structure: "payroll-structures", salary_rule: "salary-rules", payslip: "payslips",
  }
  const quickActionUsable = quickActionForm == null || (tabUsable(actionTabs[quickActionForm.action])
    && (!quickActionForm.history || historyGuard.current(quickActionForm.history)))
  const rowActionUsable = rowAction == null || tabUsable(rowActionTabs[rowAction.action])
  const csvUsable = csvKind == null || tabUsable(csvTabs[csvKind])
  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!rowActionUsable) setRowAction(null)
    // Keep CSV request identity and recovery mounted when the source becomes unavailable.
  }, [quickActionUsable, rowActionUsable])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
    history?: HistoryItem,
  ) => {
    if (!tabUsable(actionTabs[action])) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
    if (action === "createEmployee") {
      await createEmployee.mutateAsync(toCreateEmployeeParams(formData))
    } else if (action === "createLeaveRequest") {
      const empRaw = formData.employeeId
      const ltRaw = formData.leaveTypeId
      if (empRaw === "" || empRaw == null || ltRaw === "" || ltRaw == null) {
        throw new Error(t("hr.forms.errors.leaveRequestIncomplete", {
          defaultValue: "Select an employee, leave type, and valid dates before saving. Your entries are retained.",
        }))
      }
      const params = toCreateLeaveRequestParams(formData)
      if (params === null) {
        throw new Error(t("hr.forms.errors.leaveRequestIncomplete", {
          defaultValue: "Select an employee, leave type, and valid dates before saving. Your entries are retained.",
        }))
      }
      await createLeaveRequest.mutateAsync(params)
    } else if (action === "createContract") {
      const plRaw = formData.pricelistId
      const empRaw = formData.employeeId
      if (plRaw === "" || plRaw == null || empRaw === "" || empRaw == null) {
        throw new Error(t("hr.forms.errors.contractIncomplete", {
          defaultValue: "Select an employee, a price list with a currency, and a valid start date before saving. Your entries are retained.",
        }))
      }
      const pl = pricelists.find((p) => String(p.id) === String(plRaw))
      if (pl == null || pl.currencyId === undefined || pl.currencyId === null) {
        throw new Error(t("hr.forms.errors.contractIncomplete", {
          defaultValue: "Select an employee, a price list with a currency, and a valid start date before saving. Your entries are retained.",
        }))
      }
      const params = toCreateContractParams(formData, {
        currencyId: pl.currencyId,
        pricelistId: plRaw,
      })
      if (params === null) {
        throw new Error(t("hr.forms.errors.contractIncomplete", {
          defaultValue: "Select an employee, a price list with a currency, and a valid start date before saving. Your entries are retained.",
        }))
      }
      await createContract.mutateAsync(params)
    } else if (action === "createPayslip") {
      const params = toCreatePayslipParams(formData)
      if (params === null) {
        throw new Error(t("hr.forms.errors.payslipIncomplete", {
          defaultValue: "Select an employee, payroll structure, and valid period dates before saving. Your entries are retained.",
        }))
      }
      await createPayslip.mutateAsync(params)
    } else if (action === "createJobPosition") {
      await createJobPosition.mutateAsync(toCreateJobPositionParams(formData))
    } else if (action === "createDepartment") {
      await createDepartment.mutateAsync(toCreateDepartmentParams(formData))
    } else if (action === "createLeaveType") {
      const params = toCreateLeaveTypeParams(formData)
      await createLeaveType.mutateAsync(params)
    } else if (action === "createPayrollStructure") {
      await createPayrollStructure.mutateAsync(toCreatePayrollStructureParams(formData))
    } else if (action === "createSalaryRule") {
      const params = toCreateSalaryRuleParams(formData)
      if (!params) {
        throw new Error(t("hr.forms.errors.salaryRuleIncomplete", {
          defaultValue: "Select a payroll structure and complete the salary rule fields before saving. Your entries are retained.",
        }))
      }
      await createSalaryRule.mutateAsync(params)
    } else if (action === "createAttendancePunch") {
      const params = toCreateAttendancePunchParams(formData)
      if (!params || !params.employeeId || (formData.checkOut && !params.checkOut)) {
        throw new Error(t("hr.history.invalid", { defaultValue: "Select an employee and check the punch times before saving." }))
      }
      if (!history) return createAttendancePunch.mutateAsync(params)
      const punch = { ...params, source: historyMarker(history) }
      await historyGuard.run(history, async () => {
        const linked = await saveHistoryEntry({
          item: history, target: { module: "attendance", params: punch }, current: historyGuard.current,
          read: () => fetchQueryList("/api/query/attendance", "Attendance could not be verified."),
          verify: verifyHistoryUse, create: () => createAttendancePunch.mutateAsync(punch), receipt: recordHistoryUse,
        })
        if (!historyGuard.current(history)) return
        if (!linked) setToolbarError(t("hr.history.unlinked", { defaultValue: "Attendance saved. The link to the report could not be verified. Check the existing punch before adding another." }))
        historyGuard.finish(history)
      })
    } else if (action === "createOnboardingTemplate") {
      const name = String(formData.name ?? "").trim()
      if (!name) {
        throw new Error(t("hr.forms.errors.onboardingTemplateIncomplete", {
          defaultValue: "Enter a template name before saving. Your entries are retained.",
        }))
      }
      await createOnboardingTemplate.mutateAsync({
        name,
        description: formData.description ? String(formData.description) : undefined,
        active: true,
        items: [
          { title: "HR paperwork", sequence: 10, required: true },
          { title: "IT access & equipment", sequence: 20, required: true },
          { title: "Team introduction", sequence: 30, required: false },
        ],
      })
    }
  }

  const isFormMutationPending =
    createEmployee.isPending ||
    createLeaveRequest.isPending ||
    createContract.isPending ||
    createPayslip.isPending ||
    createJobPosition.isPending ||
    createDepartment.isPending ||
    createLeaveType.isPending ||
    createPayrollStructure.isPending ||
    createSalaryRule.isPending ||
    createAttendancePunch.isPending ||
    createOnboardingTemplate.isPending ||
    updateEmployee.isPending ||
    updateDepartment.isPending ||
    updateJobPosition.isPending ||
    updateContract.isPending ||
    updateLeaveType.isPending ||
    archiveEmployee.isPending ||
    startOffboarding.isPending ||
    completeOffboardingItem.isPending ||
    leaveSubmission.pending ||
    cancelApprovedLeave.isPending ||
    openContract.isPending ||
    expireContract.isPending ||
    cancelContract.isPending ||
    confirmPayslip.isPending ||
    cancelPayslip.isPending ||
    postPayslip.isPending ||
    Object.values(csvImports).some((m) => m.isPending)

  const postPayslipRows = rowAction?.action === "postPayslip" ? rowAction.rows : null
  const postPayslipFormConfig = useMemo(
    () =>
      postPayslipRows
        ? buildPostPayslipFormConfig(postPayslipForm(t), {
            journals: accountJournals,
            accounts: accountAccounts,
            operatingCompanyId,
            rows: postPayslipRows,
            noJournalsLabel: t("common.lookup.noJournals", { defaultValue: "No journals available" }),
            noAccountsLabel: t("common.lookup.noAccounts", { defaultValue: "No accounts available" }),
            noTaxWithholdingLabel: t("hr.forms.postPayslip.fields.noTaxWithholding", {
              defaultValue: "None (gross equals net)",
            }),
          })
        : null,
    [t, postPayslipRows, accountJournals, accountAccounts, operatingCompanyId],
  )
  const postPayslipLookupsReady =
    accountJournalsRead.state.status === "ready" && accountAccountsRead.state.status === "ready"
  const postPayslipInitialState = useMemo(() => {
    if (rowAction?.action !== "postPayslip") return undefined
    if (accountJournalsRead.state.status === "denied" || accountAccountsRead.state.status === "denied") {
      return {
        status: "error" as const,
        message: t("hr.forms.postPayslip.lookupsDenied", {
          defaultValue: "You do not have access to the journals or accounts needed to post payslips.",
        }),
      }
    }
    if (accountJournalsRead.state.status === "loading" || accountAccountsRead.state.status === "loading") {
      return {
        status: "loading" as const,
        label: t("hr.forms.postPayslip.loadingLookups", {
          defaultValue: "Loading journals and accounts…",
        }),
      }
    }
    if (accountJournalsRead.state.status === "error" || accountAccountsRead.state.status === "error") {
      return {
        status: "error" as const,
        message: t("hr.forms.postPayslip.lookupsFailed", {
          defaultValue: "Journals or accounts could not be loaded.",
        }),
        onRetry: () => {
          void accountJournalsQuery.refetch()
          void accountAccountsQuery.refetch()
        },
      }
    }
    return undefined
  }, [
    rowAction?.action,
    accountJournalsRead.state.status,
    accountAccountsRead.state.status,
    accountJournalsQuery,
    accountAccountsQuery,
    t,
  ])

  const dataLoading = useMemo(
    () => ({ "leave-allocations": leaveAllocationsLoading }),
    [leaveAllocationsLoading],
  )

  return (
    <>
      {leaveSubmission.modal}
      {toolbarError ? (
        <p className="text-sm text-destructive mb-2" role="alert">
          {toolbarError}
        </p>
      ) : null}
      {canRecordPunch && attendanceRead.state.status === "ready" && employeesRead.state.status === "ready" && (
        <WhatsAppHandoff modules={["attendance"]} onUseLabel={t("hr.history.use", { defaultValue: "Review attendance punch" })} onUse={history => {
          if (!historyGuard.current(history) || quickActionForm) return
          if (/\b(?:absent[e]?|absence|sick leave|hajafika)\b/i.test(history.proposal.title)) {
            setToolbarError(t("hr.history.absence", { defaultValue: "This report describes an absence. Review leave records instead of creating a punch." }))
            return
          }
          setToolbarError(null)
          const form = mergeFieldDefaultValues(attendanceFormConfig, attendanceDefaults(history.proposal))
          setQuickActionForm({ action: "createAttendancePunch", history, form: {
            ...form,
            description: t("hr.history.confirm", { defaultValue: "Select the employee and verify local times. Saving records an attendance punch linked to the approved report." }),
            sections: form.sections.map(section => ({ ...section, fields: section.fields.map(field =>
              field.name === "source" ? { ...field, disabled: true } : field) })),
          } })
        }} />
      )}
      <ModuleView
        key={workspaceScopeKey}
        quickCreate={{ companyId: operatingCompanyId }}
        config={config}
        data={data}
        dataState={dataState}
        kpiStrips={kpiStrips}
        dataLoading={dataLoading}
        onFormSubmit={(tab, action, values) => handleFormSubmit(tab, action, values)}
        isPending={isFormMutationPending}
        dashboardContent={invalidHistoryPeriod ? <InvalidHistoryPeriod onClear={() => setDashboardTimeRange("all")} /> : undefined}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        historyTimeZone="UTC"
      />
      <FormModal
        key={quickActionForm?.history?.id ?? "native"}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && !historyGuard.busy && setQuickActionForm(null)}
        config={quickActionForm?.form ?? employeeFormConfig}
        draft={quickActionForm?.history ? false : undefined}
        isPending={isFormMutationPending || historyGuard.busy}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData, quickActionForm.history)
            setQuickActionForm(null)
          }
        }}
      />
      {rowAction && rowActionUsable ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setRowAction(null)
              setRowActionError(null)
            }
          }}
          config={rowAction.action === "postPayslip" ? (postPayslipFormConfig ?? postPayslipForm(t)) : rowAction.form}
          initialState={postPayslipInitialState}
          draft={
            rowAction.action === "postPayslip" ||
            rowAction.action === "archiveEmployee" ||
            (rowAction.action === "confirmPayslip" && rowAction.rows.length > 1)
              ? false
              : undefined
          }
          isPending={isFormMutationPending}
          closeOnSubmit={false}
          submitError={rowActionError}
          onSubmit={async (formData) => {
            if (!rowActionUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            setRowActionError(null)
            try {
              if (rowAction.action === "cancelApprovedLeave") {
                const { leaveId } = rowAction
                if (!canApproveLeave || !leaves.some((row) => cancellableLeaveId(row, orgId, operatingCompanyId) === leaveId)) {
                  throw new Error(t("hr.leaveCancellation.changed", {
                    defaultValue: "This request is no longer eligible for cancellation. Refresh the leave list.",
                  }))
                }
                const reason = cancellationReason(formData.reason)
                if (!reason) {
                  throw new Error(t("hr.leaveCancellation.reasonRequired", {
                    defaultValue: "Enter a reason of 1 to 500 characters.",
                  }))
                }
                await cancelApprovedLeave.mutateAsync({ leaveId, reason })
              } else if (rowAction.action === "archiveEmployee") {
                const plan = buildArchiveEmployeeExecutionPlan(rowAction.rows, formData, {
                  alreadyArchived: t("hr.employees.archive.alreadyArchived", {
                    defaultValue: "Only active employees can be archived. Refresh the employee list and try again.",
                  }),
                  overrideRequired: t("hr.employees.archive.overrideRequired", {
                    defaultValue: "Enter an override reason when any offboarding checklist item is unchecked.",
                  }),
                  invalidDate: t("hr.employees.archive.invalidDate", {
                    defaultValue: "Enter a valid termination date before archiving.",
                  }),
                })
                for (const entry of plan) {
                  await startOffboarding.mutateAsync(entry.employeeId)
                  for (const item of entry.completedItems) {
                    await completeOffboardingItem.mutateAsync({
                      employeeId: entry.employeeId,
                      item,
                    })
                  }
                  await archiveEmployee.mutateAsync({
                    employeeId: entry.employeeId,
                    terminationDate: entry.terminationDate,
                    overrideIncompleteChecklist: entry.overrideIncompleteChecklist,
                    overrideReason: entry.overrideReason,
                  })
                  showWorkflowToast({
                    kind: "success",
                    title: t("hr.employees.archive.success", {
                      name: entry.employeeName,
                      defaultValue: "{{name}} archived",
                    }),
                  })
                }
              } else if (rowAction.action === "confirmPayslip") {
                for (const payload of buildConfirmPayslipPayloads(rowAction.rows, formData)) {
                  await confirmPayslip.mutateAsync(payload)
                }
              } else if (rowAction.action === "postPayslip") {
                if (!postPayslipLookupsReady) {
                  throw new Error(
                    t("hr.forms.postPayslip.lookupsFailed", {
                      defaultValue: "Journals or accounts could not be loaded.",
                    }),
                  )
                }
                const payloads = buildPostPayslipPayloads(rowAction.rows, formData, {
                  requiredFields: t("hr.forms.postPayslip.errors.requiredFields", {
                    defaultValue:
                      "Select a journal, payroll expense account, salaries payable account, and accounting date before posting.",
                  }),
                  taxWithholdingRequired: t("hr.forms.postPayslip.errors.taxWithholdingRequired", {
                    defaultValue:
                      "Select a tax withholding account when gross wage differs from net wage.",
                  }),
                  invalidTaxWithholding: t("hr.forms.postPayslip.errors.invalidTaxWithholding", {
                    defaultValue:
                      "Select a valid tax withholding account or leave it blank when gross equals net.",
                  }),
                })
                for (const payload of payloads) {
                  await postPayslip.mutateAsync(payload)
                }
              } else if (rowAction.action === "updateEmployee") {
                await updateEmployee.mutateAsync({
                  employeeId: Number(rowAction.row.id),
                  params: toUpdateEmployeeParams(formData),
                })
              } else if (rowAction.action === "updateDepartment") {
                await updateDepartment.mutateAsync({
                  departmentId: Number(rowAction.row.id),
                  params: toUpdateDepartmentParams(formData),
                })
              } else if (rowAction.action === "updateJobPosition") {
                await updateJobPosition.mutateAsync({
                  jobId: Number(rowAction.row.id),
                  params: toUpdateJobPositionParams(formData),
                })
              } else if (rowAction.action === "updateContract") {
                await updateContract.mutateAsync({
                  contractId: Number(rowAction.row.id),
                  params: toUpdateContractParams(formData),
                })
              } else if (rowAction.action === "updateLeaveType") {
                await updateLeaveType.mutateAsync({
                  leaveTypeId: rowAction.row.id as string | number,
                  params: toUpdateLeaveTypeParams(formData),
                })
              }
              setRowAction(null)
            } catch (e) {
              setRowActionError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          sourceState={dataState[csvTabs[csvKind]]}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={{ resource: "hr_resource", department: "hr_department", job_position: "hr_job_position", employee: "hr_employee", contract: "hr_contract", leave_type: "hr_leave_type", leave: "hr_leave", payroll_structure: "hr_payroll_structure", salary_rule: "hr_salary_rule", payslip: "hr_payslip" }[csvKind]}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (!csvUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            switch (csvKind) {
              case "resource":
                await csvImports.importResource.mutateAsync(text)
                break
              case "department":
                await csvImports.importDepartment.mutateAsync(text)
                break
              case "job_position":
                await csvImports.importJobPosition.mutateAsync(text)
                break
              case "employee":
                await csvImports.importEmployee.mutateAsync(text)
                break
              case "contract":
                await csvImports.importContract.mutateAsync(text)
                break
              case "leave_type":
                await csvImports.importLeaveType.mutateAsync(text)
                break
              case "leave":
                await csvImports.importLeave.mutateAsync(text)
                break
              case "payroll_structure":
                await csvImports.importPayrollStructure.mutateAsync(text)
                break
              case "salary_rule":
                await csvImports.importSalaryRule.mutateAsync(text)
                break
              case "payslip":
                await csvImports.importPayslip.mutateAsync(text)
                break
              default:
                break
            }
          }}
        />
      ) : null}
    </>
  )
}
