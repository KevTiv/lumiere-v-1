"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import {
  EntityLabelsProvider,
  MissingOrganization,
  ModuleView,
  buildModuleTabHref,
  contactsTableConfig,
  leadsTableConfig,
  opportunitiesTableConfig,
  useIdentityLabelMap,
  useRBAC,
  type EntityRow,
  type FormConfig,
  type TimeRangeValue,
} from "@lumiere/ui"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import { entityTableConfigFromView } from "@lumiere/ui/lib/entity-view-types"
import { useRuntimeListConfig } from "@lumiere/ui/forms"
import { useFormDialog } from "@lumiere/ui/forms/use-form-dialog"
import {
  crmContactListFieldAliases,
  crmLeadListFieldAliases,
  crmOpportunityListFieldAliases,
} from "@lumiere/ui/lib/crm-entity-configs"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { contactPrimaryLabel } from "@lumiere/stdb/read-models"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCrmModuleSubscription } from "@/lib/module-subscription-hooks"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useModuleFilters } from "@/hooks/use-module-filters"
import { RecordCreationRecovery } from "../../../components/record-creation-recovery"
import { CompanyModuleInsights, type InsightPeriodRange } from "../../../components/module-insights"
import { ForecastSnapshotReadback } from "./forecast-snapshot-readback"
import type { CrmRecordKind } from "./crm-workflow"
import {
  leadStateFilterFromCategory,
  type CrmClientLoadedProps,
  type CrmClientProps,
  type CrmCsvImportKind,
  type WorkflowModal,
} from "./lib/crm-row-helpers"
import { submitCrmForm, submitCrmWorkflowModal } from "./lib/crm-form-submit"
import { useCrmData } from "./hooks/use-crm-data"
import { useCrmForms } from "./hooks/use-crm-forms"
import { useCrmWorkflowModals } from "./hooks/use-crm-workflow-modals"
import { useCrmRecordSheets } from "./tabs/use-crm-record-sheets"
import { useCrmModuleTabs } from "./tabs/use-crm-module-tabs"
import { useCrmDashboardSections } from "./tabs/use-crm-dashboard-sections"
import { CrmDialogs } from "./dialogs/crm-dialogs"

export { CRM_UI_REDUCERS } from "@/lib/crm-ui-reducers"

export function CrmClient(props: CrmClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <CrmClientLoaded {...props} organizationId={props.organizationId} />
}

function CrmClientLoaded(props: CrmClientLoadedProps) {
  const { organizationId } = props
  useCrmModuleSubscription()
  const { t } = useTranslation()
  const router = useRouter()
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles)
  const { orgId } = orgBigInts(organizationId)
  const ownerLabelMap = useIdentityLabelMap(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const { askForm, cancelForm, formDialog } = useFormDialog()

  const leadsTableRuntime = useRuntimeListConfig({
    base: entityTableConfigFromView(leadsTableConfig(t).view),
    moduleId: "crm",
    formId: "new-lead",
    organizationId,
    roleId: runtimeRoleId,
    listViewKey: `list-filters:crm:leads:${organizationId}`,
    fieldAliases: crmLeadListFieldAliases,
  })
  const contactsTableRuntime = useRuntimeListConfig({
    base: entityTableConfigFromView(
      contactsTableConfig(t, { formatContactDisplayName: contactPrimaryLabel }).view,
    ),
    moduleId: "crm",
    formId: "new-contact",
    organizationId,
    roleId: runtimeRoleId,
    listViewKey: `list-filters:crm:contacts:${organizationId}`,
    fieldAliases: crmContactListFieldAliases,
  })
  const opportunitiesTableRuntime = useRuntimeListConfig({
    base: entityTableConfigFromView(opportunitiesTableConfig(t, { ownerLabelMap }).view),
    moduleId: "crm",
    formId: "new-opportunity",
    organizationId,
    roleId: runtimeRoleId,
    listViewKey: `list-filters:crm:opportunities:${organizationId}`,
    fieldAliases: crmOpportunityListFieldAliases,
  })

  const [quickActionForm, setQuickActionForm] = useState<{
    form: FormConfig
    action: string
  } | null>(null)
  const [focusedRecord, setFocusedRecord] = useState<{ kind: CrmRecordKind; id: string } | null>(
    null,
  )
  const [workflowModal, setWorkflowModal] = useState<WorkflowModal>(null)
  const [workflowSubmitError, setWorkflowSubmitError] = useState<string | null>(null)
  const [csvKind, setCsvKind] = useState<CrmCsvImportKind | null>(null)
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>("30d")
  const [insightPeriodRange, setInsightPeriodRange] = useState<InsightPeriodRange | null>(null)

  const onImportContactCsv = useCallback(() => setCsvKind("contact"), [])
  const onImportLeadCsv = useCallback(() => setCsvKind("lead"), [])
  const onImportOpportunityCsv = useCallback(() => setCsvKind("opportunity"), [])

  const crmData = useCrmData({
    props,
    orgId,
    operatingCompanyId,
    workflowModal,
  })

  const crmForms = useCrmForms({
    crmData,
    csvKind,
  })

  const workflowModals = useCrmWorkflowModals({
    organizationId,
    operatingCompanyId,
    crmData,
    crmForms,
    setWorkflowModal,
  })

  const recordSheets = useCrmRecordSheets({
    organizationId,
    orgId,
    operatingCompanyId,
    crmData,
    workflowModals,
  })

  const moduleConfig = useCrmModuleTabs({
    organizationId,
    operatingCompanyId,
    ownerLabelMap,
    leadsTableRuntime,
    contactsTableRuntime,
    opportunitiesTableRuntime,
    crmData,
    crmForms,
    workflowModals,
    recordSheets,
    askForm,
    onImportLeadCsv,
    onImportOpportunityCsv,
    onImportContactCsv,
    setQuickActionForm,
    setFocusedRecord,
  })

  const crmTabIds = useMemo(() => moduleConfig.tabs.map((tab) => tab.id), [moduleConfig])
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    crmTabIds,
  )
  const urlFilters = useModuleFilters()

  const pushRoute = useCallback((href: string) => router.push(href), [router])
  const navigateToLeadsByState = useCallback(
    (category: string) => {
      router.push(
        buildModuleTabHref("crm", "leads", { state: leadStateFilterFromCategory(category) }),
      )
    },
    [router],
  )

  const { liveSections, config, data, kpiStrips } = useCrmDashboardSections({
    moduleConfig,
    orgId,
    operatingCompanyId,
    dashboardTimeRange,
    insightPeriodRange,
    crmData,
    crmForms,
    navigateToLeadsByState,
    setQuickActionForm,
  })

  type CrmTab = keyof typeof crmData.dataState
  const quickActionUsable =
    quickActionForm == null ||
    (crmData.tabUsable(crmData.actionTabs[quickActionForm.action]) &&
      (quickActionForm.action !== "createActivity" ||
        (moduleQueryState(crmData.activityTypesQuery).status === "ready" &&
          crmForms.activityTypeOptions.length > 0)))
  const quickActionDenied =
    quickActionForm != null &&
    crmData.dataState[crmData.actionTabs[quickActionForm.action]]?.status === "denied"
  const workflowTab: CrmTab | undefined =
    workflowModal == null
      ? undefined
      : workflowModal.kind === "scheduleActivity"
        ? workflowModal.targetKind === "lead"
          ? "leads"
          : workflowModal.targetKind === "opportunity"
            ? "opportunities"
            : "contacts"
        : "leadId" in workflowModal
          ? "leads"
          : "opportunityId" in workflowModal
            ? "opportunities"
            : "contacts"
  const workflowSourceState = workflowTab ? crmData.dataState[workflowTab] : undefined
  const workflowContext = workflowModals.recordActionContext(
    workflowModal?.kind === "scheduleActivity"
      ? workflowModal.targetKind
      : workflowTab === "leads"
        ? "lead"
        : workflowTab === "opportunities"
          ? "opportunity"
          : "contact",
  )
  const workflowUnavailableReason =
    workflowSourceState?.status !== "ready"
      ? "sourceUnavailable"
      : (workflowModal?.kind === "scheduleActivity"
            ? !workflowContext.canCreateActivity
            : !workflowContext.canWrite)
        ? "permissionRequired"
        : workflowModal?.kind === "scheduleActivity" && !workflowContext.activityTypesReady
          ? "activityTypeRequired"
          : (workflowModal?.kind === "convertLead" || workflowModal?.kind === "changeStage") &&
              !workflowContext.stagesReady
            ? "stagesRequired"
            : workflowModal?.kind === "convertOpp" &&
                (!workflowContext.orderSetupReady ||
                  crmData.warehouseStatus !== "ready" ||
                  crmData.warehouseSelectOptions.length === 0)
              ? "orderSetupRequired"
              : workflowModal?.kind === "markOppLost" && !workflowContext.lostReasonsReady
                ? "lostReasonRequired"
                : undefined
  const workflowUsable = workflowModal == null || workflowUnavailableReason == null

  const workflowDenied =
    workflowSourceState?.status === "denied" ||
    (workflowModal?.kind === "scheduleActivity" &&
      (crmData.activitiesRead.state.status === "denied" ||
        moduleQueryState(crmData.activityTypesQuery).status === "denied"))

  const csvSourceState = csvKind == null ? undefined : crmData.dataState[crmData.csvTabs[csvKind]]
  // Prompted category dialogs act on selected contacts and their categories.
  const promptsUsable = crmData.tabUsable("contacts") && crmData.tabUsable("contact-categories")

  useEffect(() => {
    // Creation drafts stay mounted on a source error; denied access closes them.
    if (quickActionDenied) setQuickActionForm(null)
    if (workflowDenied) setWorkflowModal(null)
    if (!promptsUsable) cancelForm()
  }, [quickActionDenied, workflowDenied, promptsUsable, cancelForm])

  const handleFormSubmit = async (
    tabId: string,
    action: string,
    formData: FormValues,
    onActivationSaved?: (recordId: string) => void,
  ) => {
    await submitCrmForm(
      {
        t,
        organizationId,
        operatingCompanyId,
        crmData,
        crmForms,
        pushRoute,
      },
      tabId,
      action,
      formData,
      onActivationSaved,
    )
  }

  const handleWorkflowSubmit = async (formData: FormValues) => {
    await submitCrmWorkflowModal(
      {
        t,
        organizationId,
        operatingCompanyId,
        workflowModal,
        workflowUsable,
        crmData,
        pushRoute,
        setWorkflowModal,
        setWorkflowSubmitError,
      },
      formData,
    )
  }

  const focusedSource =
    focusedRecord?.kind === "lead"
      ? crmData.leadsRead
      : focusedRecord?.kind === "opportunity"
        ? { rows: crmData.enrichedOpportunities, state: crmData.opportunitiesRead.state }
        : crmData.contactsRead
  const focusedLiveRecord: EntityRow | null =
    focusedRecord && focusedSource.state.status === "ready"
      ? ((focusedSource.rows.find((row) => String(row.id) === focusedRecord.id) as
          | EntityRow
          | undefined) ?? null)
      : null

  const dataLoading = useMemo(
    () => ({
      leads: crmData.leadsLoading,
      opportunities: crmData.opportunitiesLoading,
      contacts: crmData.contactsLoading,
    }),
    [crmData.leadsLoading, crmData.opportunitiesLoading, crmData.contactsLoading],
  )

  return (
    <EntityLabelsProvider value={crmForms.entityLabels}>
      <RecordCreationRecovery
        organizationId={orgId}
        companyId={operatingCompanyId}
        refreshKey={crmData.isFormMutationPending}
        models={[
          {
            model: "crm_lead",
            canRead:
              permissionsReady === true &&
              checkPermission("lead", "read").allowed &&
              crmData.leadsRead.state.status === "ready",
          },
          {
            model: "opportunity",
            canRead:
              permissionsReady === true &&
              checkPermission("opportunity", "read").allowed &&
              crmData.opportunitiesRead.state.status === "ready",
          },
          {
            model: "contact",
            canRead:
              permissionsReady === true &&
              checkPermission("contact", "read").allowed &&
              crmData.contactsRead.state.status === "ready",
          },
        ]}
      />
      <ModuleView
        assistantFormBlocked={
          quickActionForm !== null || workflowModal !== null || focusedRecord !== null
        }
        config={config}
        dashboardCompositionOwned
        dashboardContent={
          <CompanyModuleInsights
            input={{
              module: "crm",
              organizationId,
              companyId: operatingCompanyId,
              records: { rows: crmData.opportunities, state: crmData.opportunitiesRead.state },
              currencies: {
                rows: crmData.kpiCurrencies,
                state: moduleQueryState(crmData.currenciesQuery),
              },
            }}
            sections={liveSections}
            onPeriodRangeChange={setInsightPeriodRange}
            actionReadback={
              operatingCompanyId > 0n ? (
                <ForecastSnapshotReadback
                  companyId={operatingCompanyId}
                  rows={crmData.forecastSnapshotsQuery.data ?? []}
                  state={moduleQueryState(crmData.forecastSnapshotsQuery)}
                  saving={crmData.createForecastSnapshot.isPending}
                />
              ) : undefined
            }
          />
        }
        data={data}
        dataLoading={dataLoading}
        dataState={crmData.dataState}
        kpiStrips={kpiStrips}
        entityBoardContext={workflowModals.entityBoardContext}
        onFormSubmit={handleFormSubmit}
        isPending={crmData.isFormMutationPending}
        showSubmitSuccessToast={false}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        urlFilters={urlFilters}
        runtimeForms={{
          organizationId,
          roleId: runtimeRoleId,
        }}
      />
      <CrmDialogs
        organizationId={organizationId}
        runtimeRoleId={runtimeRoleId}
        crmData={crmData}
        crmForms={crmForms}
        recordSheets={recordSheets}
        focusedRecord={focusedRecord}
        focusedLiveRecord={focusedLiveRecord}
        setFocusedRecord={setFocusedRecord}
        quickActionForm={quickActionForm}
        quickActionUsable={quickActionUsable}
        setQuickActionForm={setQuickActionForm}
        handleFormSubmit={handleFormSubmit}
        promptsUsable={promptsUsable}
        formDialog={formDialog}
        workflowModal={workflowModal}
        workflowUsable={workflowUsable}
        workflowUnavailableReason={workflowUnavailableReason}
        workflowSourceState={workflowSourceState}
        workflowSubmitError={workflowSubmitError}
        setWorkflowModal={setWorkflowModal}
        setWorkflowSubmitError={setWorkflowSubmitError}
        handleWorkflowSubmit={handleWorkflowSubmit}
        csvKind={csvKind}
        csvSourceState={csvSourceState}
        setCsvKind={setCsvKind}
      />
    </EntityLabelsProvider>
  )
}
