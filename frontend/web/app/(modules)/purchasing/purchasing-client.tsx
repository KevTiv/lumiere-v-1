"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import {
  EntityLabelsProvider,
  MissingOrganization,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  purchaseOrdersTableConfig,
  removeLandedCostLineForm,
  useFormDialog,
  useRBAC,
  type EntityRow,
  type EntityTableConfig,
  type FormConfig,
  type TimeRangeValue,
} from "@lumiere/ui"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import { useRuntimeListConfig } from "@lumiere/ui/forms"
import { moduleWorkBoardTabId } from "@lumiere/ui/lib/module-types"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { purchaseOrderListFieldAliases } from "@lumiere/ui/lib/purchasing-entity-configs"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { recordRef } from "@lumiere/erp-workflows"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { purchasingModuleConfig } from "@/lib/module-dashboard-configs"
import { usePurchasingModuleSubscription } from "@/lib/module-subscription-hooks"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { listRouteFromQuery, recordHrefWithListRoute } from "@/lib/record-list-route"
import { chatterTargetFromRow, type ChatterTarget } from "@/lib/record-chatter"
import { purchaseOrderLineRowsToReceiveOptions } from "@/lib/form-lookup"
import { useModuleTab } from "@/hooks/use-module-tab"
import { WhatsAppHandoff } from "../../../components/whatsapp-handoff"
import { ModuleWorkView } from "../../../components/work-board/module-work-view"
import { CompanyModuleInsights } from "../../../components/module-insights"
import { useStockHistory } from "../inventory/use-stock-history"
import { requisitionReportForm } from "./whatsapp-requisition"
import type { PurchasingOperationDialogRequest } from "./purchasing-operation-dialogs"
import type { PurchasingConfigurationKind } from "./purchasing-configuration"
import type { PurchasingIntakeReasonKind } from "./purchasing-intake-reason-dialog"
import { purchaseOrderRecordHref } from "./purchase-order-record"
import { purchaseOrderLineCanBeReceived } from "./purchasing-action-gates"
import type {
  PurchasingClientLoadedProps,
  PurchasingClientProps,
  PurchasingClientWithCompanyProps,
  PurchasingCsvImportKind,
  PurchasingQuickActionState,
} from "./lib/purchasing-row-helpers"
import { submitPurchasingForm } from "./lib/purchasing-form-submit"
import { usePurchasingData } from "./hooks/use-purchasing-data"
import { usePurchasingForms } from "./hooks/use-purchasing-forms"
import { usePurchasingOpsPrompts } from "./hooks/use-purchasing-ops-prompts"
import { usePurchasingDashboardSections } from "./tabs/use-purchasing-dashboard-sections"
import { usePurchasingOrderConfigs } from "./tabs/use-purchasing-order-configs"
import { usePurchasingSecondaryConfigs } from "./tabs/use-purchasing-secondary-configs"
import { usePurchasingModuleTabs } from "./tabs/use-purchasing-module-tabs"
import { PurchasingDialogs } from "./dialogs/purchasing-dialogs"

export function PurchasingClient(props: PurchasingClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <PurchasingClientWithCompany {...props} organizationId={props.organizationId} />
}

function PurchasingClientWithCompany(props: PurchasingClientWithCompanyProps) {
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(props.organizationId)
  if (operatingCompanyId == null || operatingCompanyId <= 0n) {
    return <MissingOrganization />
  }
  return <PurchasingClientLoaded {...props} operatingCompanyId={operatingCompanyId} />
}

function PurchasingClientLoaded(props: PurchasingClientLoadedProps) {
  const { organizationId, operatingCompanyId } = props
  usePurchasingModuleSubscription()
  const { t, i18n } = useTranslation()
  const financialLocale = i18n.resolvedLanguage ?? i18n.language ?? "en"
  const { identity, activeCompanyId, organizationId: sessionOrganizationId } = useErpSession()
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles)
  const { orgId } = orgBigInts(organizationId)
  const { askForm, cancelForm, formDialog } = useFormDialog()

  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const ordersHref = moduleTabHref("purchasing", "orders")
  const ordersReturnHref = listRouteFromQuery(ordersHref, searchParams.toString())
  const orderHref = useCallback(
    (order: Parameters<typeof purchaseOrderRecordHref>[0]) => {
      const href = purchaseOrderRecordHref(order)
      return (
        href &&
        recordHrefWithListRoute(
          href,
          ordersReturnHref === ordersHref ? undefined : ordersReturnHref,
        )
      )
    },
    [ordersHref, ordersReturnHref],
  )
  const purchaseOrdersTableRuntime = useRuntimeListConfig({
    base: purchaseOrdersTableConfig(t, { recordHref: orderHref }).view as EntityTableConfig,
    fieldAliases: purchaseOrderListFieldAliases,
    moduleId: "purchasing",
    formId: "new-purchase-order",
    organizationId,
    roleId: runtimeRoleId,
    listViewKey: `list-filters:purchasing:orders:${organizationId}`,
  })
  const moduleConfig = useMemo(() => purchasingModuleConfig(t), [t])
  const purchasingTabIds = useMemo(() => {
    const workTabId = moduleWorkBoardTabId(moduleConfig)
    return [
      ...moduleConfig.tabs.map((tab) => tab.id),
      "discrepancies",
      "rfqs",
      "rfq-bids",
      "purchase-returns",
      "landed-costs",
      "supplier-intakes",
      "blanket-orders",
      "operations",
      ...(workTabId ? [workTabId] : []),
    ]
  }, [moduleConfig])
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    purchasingTabIds,
  )

  const [quickActionForm, setQuickActionForm] = useState<PurchasingQuickActionState | null>(null)
  const [landedCostDetailRow, setLandedCostDetailRow] = useState<EntityRow | null>(null)
  const [formModalKey, setFormModalKey] = useState(0)
  const [csvKind, setCsvKind] = useState<PurchasingCsvImportKind | null>(null)
  const [billOrderId, setBillOrderId] = useState<bigint | null>(null)
  const [chatterTarget, setChatterTarget] = useState<ChatterTarget | null>(null)
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>("30d")
  const [blanketActionRequest, setBlanketActionRequest] = useState<{
    kind: "create" | "release"
    token: number
    targetTab?: "blanket-orders" | "operations"
  } | null>(null)
  const [operationDialogRequest, setOperationDialogRequest] =
    useState<PurchasingOperationDialogRequest | null>(null)
  const [configurationActionRequest, setConfigurationActionRequest] = useState<{
    kind: PurchasingConfigurationKind
    token: number
  } | null>(null)
  const [intakeReasonRequest, setIntakeReasonRequest] = useState<{
    kind: PurchasingIntakeReasonKind
    row: EntityRow
  } | null>(null)
  const [intakeReasonError, setIntakeReasonError] = useState<string | null>(null)

  const onImportOrderCsv = useCallback(() => setCsvKind("order"), [])
  const onImportOrderLineCsv = useCallback(() => setCsvKind("orderLine"), [])
  const onImportSupplierInfoCsv = useCallback(() => setCsvKind("supplierInfo"), [])

  useEffect(() => {
    if (quickActionForm != null) {
      setFormModalKey((k) => k + 1)
    }
  }, [quickActionForm])

  useEffect(() => {
    if (permissionsReady === false) return
    if (searchParams.get("create") !== "blanket-order") return
    setBlanketActionRequest((current) => ({
      kind: "create",
      token: (current?.token ?? 0) + 1,
      targetTab: "blanket-orders",
    }))
    const nextParams = new URLSearchParams(searchParams.toString())
    nextParams.delete("create")
    nextParams.set("tab", "blanket-orders")
    const nextQuery = nextParams.toString()
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false })
  }, [pathname, permissionsReady, router, searchParams])

  const purchasingData = usePurchasingData({ props, orgId })

  const billOrder = useMemo(
    () =>
      billOrderId == null
        ? undefined
        : (purchasingData.orders as EntityRow[]).find(
            (order) => String(order.id) === String(billOrderId),
          ),
    [purchasingData.orders, billOrderId],
  )

  const receiveLineOptions = useMemo(
    () =>
      purchaseOrderLineRowsToReceiveOptions(
        (purchasingData.lines as EntityRow[]).filter((line) =>
          purchaseOrderLineCanBeReceived(line, purchasingData.orders as EntityRow[]),
        ),
        purchasingData.productLabel,
      ),
    [purchasingData.lines, purchasingData.orders, purchasingData.productLabel],
  )

  const purchasingForms = usePurchasingForms({
    orgId,
    companyId: operatingCompanyId,
    purchasingData,
    csvKind,
    receiveLineOptions,
  })

  const opsPrompts = usePurchasingOpsPrompts({
    organizationId,
    askForm,
    purchasingData,
    purchasingForms,
  })

  const openCreateRfqFromRequisition = useCallback(async (requisitionId?: string) => {
    setOperationDialogRequest({ kind: "create-rfq", requisitionId })
  }, [])

  const openAddRfqBid = useCallback(async () => {
    setOperationDialogRequest({ kind: "add-rfq-bid" })
  }, [])

  const openAwardRfqBid = useCallback(async () => {
    setOperationDialogRequest({ kind: "award-rfq-bid" })
  }, [])

  const openCreatePurchaseReturn = useCallback(async () => {
    setOperationDialogRequest({ kind: "create-purchase-return" })
  }, [])

  const releaseBlanket = useCallback(
    async (
      blanketOrderId: bigint,
      params: Parameters<
        typeof purchasingData.purchasingWorkflow.releaseBlanket.execute
      >[0]["params"],
    ) => {
      await purchasingData.purchasingWorkflow.releaseBlanket.execute(
        { blanketOrderId: String(blanketOrderId), params },
        { navigateToNext: true },
      )
    },
    [purchasingData.purchasingWorkflow.releaseBlanket],
  )

  const openPurchaseOrder = useCallback(
    (purchaseOrderId: string) =>
      purchasingData.workflowSurface.navigate(
        recordRef("purchase_order", purchaseOrderId, "purchasing"),
      ),
    [purchasingData.workflowSurface],
  )

  const openVendorCreditFromReturn = useCallback(async () => {
    setOperationDialogRequest({ kind: "create-vendor-credit" })
  }, [])

  const openBlanketOrderCreate = useCallback(async () => {
    setBlanketActionRequest((current) => ({
      kind: "create",
      token: (current?.token ?? 0) + 1,
      targetTab: "operations",
    }))
  }, [])

  const openBlanketRelease = useCallback(async () => {
    setBlanketActionRequest((current) => ({
      kind: "release",
      token: (current?.token ?? 0) + 1,
      targetTab: "operations",
    }))
  }, [])

  const openPurchaseReturns = useCallback(async () => {
    setActiveTab("purchase-returns")
  }, [setActiveTab])

  const openPurchasingConfiguration = useCallback(async (kind: PurchasingConfigurationKind) => {
    setConfigurationActionRequest((current) => ({
      kind,
      token: (current?.token ?? 0) + 1,
    }))
  }, [])

  const openCreatePurchaseOrder = useCallback(
    () =>
      setQuickActionForm({
        form: purchasingForms.purchaseOrderFormConfig,
        action: "createPurchaseOrder",
      }),
    [purchasingForms.purchaseOrderFormConfig],
  )

  const { liveSections, vendorInsights } = usePurchasingDashboardSections({
    moduleConfig,
    dashboardTimeRange,
    orgId,
    operatingCompanyId,
    financialLocale,
    purchasingData,
    purchasingForms,
    setQuickActionForm,
    setActiveTab,
    openBlanketOrderCreate,
    openPurchasingConfiguration,
  })

  const { purchaseOrderRecordSheet, ordersEntityConfig, linesEntityConfig } =
    usePurchasingOrderConfigs({
      orgId,
      operatingCompanyId,
      purchaseOrdersTableRuntime,
      orderHref,
      openCreatePurchaseOrder,
      onImportOrderCsv,
      onImportOrderLineCsv,
      setQuickActionForm,
      setBillOrderId,
      purchasingData,
      purchasingForms,
    })

  const {
    requisitionsEntityConfig,
    landedCostsEntityConfig,
    rfqBidsEntityConfig,
    purchaseReturnsEntityConfig,
    supplierIntakesEntityConfig,
  } = usePurchasingSecondaryConfigs({
    identity,
    purchasingData,
    purchasingForms,
    openCreateRfqFromRequisition,
    promptAddRequisitionLine: opsPrompts.promptAddRequisitionLine,
    setQuickActionForm,
    setLandedCostDetailRow,
    setOperationDialogRequest,
    setIntakeReasonRequest,
    setIntakeReasonError,
  })

  const { configWithOperations, data, kpiStrips } = usePurchasingModuleTabs({
    organizationId,
    orgId,
    operatingCompanyId,
    financialLocale,
    moduleConfig,
    liveSections,
    vendorInsights,
    purchasingData,
    purchasingForms,
    ordersEntityConfig,
    purchaseOrderRecordSheet,
    linesEntityConfig,
    requisitionsEntityConfig,
    landedCostsEntityConfig,
    rfqBidsEntityConfig,
    purchaseReturnsEntityConfig,
    supplierIntakesEntityConfig,
    blanketActionRequest,
    configurationActionRequest,
    onImportSupplierInfoCsv,
    setQuickActionForm,
    setOperationDialogRequest,
    openCreateRfqFromRequisition,
    openAddRfqBid,
    openAwardRfqBid,
    openCreatePurchaseReturn,
    openPurchaseReturns,
    openVendorCreditFromReturn,
    openBlanketOrderCreate,
    openBlanketRelease,
    openPurchasingConfiguration,
    promptRecordIntegrationResult: opsPrompts.promptRecordIntegrationResult,
    releaseBlanket,
    openPurchaseOrder,
  })

  const historyReady =
    permissionsReady !== false &&
    !!currentUser &&
    checkPermission("purchase_requisition", "create").allowed &&
    String(activeCompanyId) === String(operatingCompanyId) &&
    String(sessionOrganizationId) === String(orgId) &&
    [purchasingData.requisitionsRead, purchasingData.productsRead, purchasingData.uomsRead].every(
      (read) => read.state.status === "ready",
    )
  const stockHistory = useStockHistory(
    { module: "purchasing", organizationId: orgId, companyId: operatingCompanyId, actor: identity },
    historyReady,
    quickActionForm?.history,
    purchasingData.requisitionsQuery.refetch,
  )
  const requisitionDraft = quickActionForm?.history
  const applyApprovedDefaults = useMemo(
    () =>
      requisitionDraft
        ? (base: FormConfig) => requisitionReportForm(base, requisitionDraft)
        : undefined,
    [requisitionDraft],
  )
  const quickActionUsable =
    stockHistory.usable &&
    (quickActionForm == null ||
      purchasingData.tabUsable(purchasingData.actionTabs[quickActionForm.action]))
  const csvSourceState =
    csvKind == null ? undefined : purchasingData.dataState[purchasingData.csvTabs[csvKind]]
  const operationUsable =
    operationDialogRequest == null ||
    purchasingData.tabUsable(purchasingData.operationTab(operationDialogRequest))
  const ordersUsable = purchasingData.tabUsable("orders")
  const landedCostsUsable = purchasingData.tabUsable("landed-costs")
  const intakesUsable = purchasingData.tabUsable("supplier-intakes")
  // Chatter and prompted row commands act on the active tab's rows.
  const activeTabUsable = purchasingData.tabUsable(activeTab)

  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!operationUsable) setOperationDialogRequest(null)
    if (!ordersUsable) setBillOrderId(null)
    if (!landedCostsUsable) setLandedCostDetailRow(null)
    if (!intakesUsable) setIntakeReasonRequest(null)
    if (!activeTabUsable) {
      setChatterTarget(null)
      cancelForm()
    }
  }, [
    quickActionUsable,
    operationUsable,
    ordersUsable,
    landedCostsUsable,
    intakesUsable,
    activeTabUsable,
    cancelForm,
  ])

  const handleFormSubmit = async (tabId: string, action: string, formData: FormValues) => {
    await submitPurchasingForm({ t, purchasingData }, tabId, action, formData)
  }

  const openLandedCostLineForm = useCallback(
    (action: "addLandedCostLine" | "removeLandedCostLine", landedCostId?: string) => {
      if (action === "addLandedCostLine") {
        const form =
          landedCostId != null
            ? mergeFieldDefaultValues(purchasingForms.addLandedCostLineFormConfig, { landedCostId })
            : purchasingForms.addLandedCostLineFormConfig
        setLandedCostDetailRow(null)
        setQuickActionForm({ form, action, preserveForm: true })
        return
      }
      const linesForCost =
        landedCostId != null
          ? purchasingData.landedCostLines.filter(
              (line) => String(line.landedCostId ?? "") === landedCostId,
            )
          : purchasingData.landedCostLines
      const form = mergeSelectOptionsForFields(removeLandedCostLineForm(t), {
        lineId: linesForCost.map((line) => ({
          value: String(line.id ?? ""),
          label: `#${String(line.id ?? "")} · ${typeof line.priceUnit === "number" && Number.isFinite(line.priceUnit) ? line.priceUnit.toLocaleString() : "—"}`,
        })),
      })
      setLandedCostDetailRow(null)
      setQuickActionForm({ form, action, preserveForm: true })
    },
    [purchasingForms.addLandedCostLineFormConfig, purchasingData.landedCostLines, t],
  )

  return (
    <EntityLabelsProvider value={purchasingForms.entityLabels}>
      {activeTabUsable && formDialog}
      {historyReady && (
        <WhatsAppHandoff
          modules={["purchasing"]}
          onUseLabel={t("purchasing.historyDraft.begin", {
            defaultValue: "Prepare purchase request",
          })}
          onUse={(item) => {
            const history = stockHistory.open(item)
            if (history) {
              setQuickActionForm({
                form: purchasingForms.purchaseRequisitionFormConfig,
                action: "createPurchaseRequisition",
                history,
              })
            }
          }}
        />
      )}
      {purchasingData.contactsReferenceStatus && (
        <p
          role="status"
          className="mb-(--section-gap) rounded-(--panel-radius) border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground"
        >
          Contacts reference data: {purchasingData.contactsReferenceStatus}. Supplier selection
          requires CRM contact read access; existing purchasing records remain available.
        </p>
      )}
      <ModuleWorkView
        organizationId={organizationId}
        assistantFormBlocked={
          quickActionForm !== null ||
          billOrderId !== null ||
          operationDialogRequest !== null ||
          configurationActionRequest !== null ||
          intakeReasonRequest !== null ||
          blanketActionRequest !== null ||
          chatterTarget !== null
        }
        config={configWithOperations}
        dashboardCompositionOwned
        dashboardContent={
          <CompanyModuleInsights
            input={{
              module: "purchasing",
              organizationId,
              companyId: operatingCompanyId,
              records: { rows: purchasingData.orders, state: purchasingData.ordersRead.state },
              currencies: {
                rows: purchasingData.currencies,
                state: moduleQueryState(purchasingData.currenciesQuery),
              },
            }}
            sections={liveSections}
          />
        }
        data={data}
        dataLoading={{ orders: purchasingData.ordersLoading }}
        dataState={purchasingData.dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        isPending={purchasingData.isFormMutationPending}
        runtimeForms={{
          organizationId,
          roleId: runtimeRoleId,
        }}
        onRowClick={(tabId, row) => {
          const target = chatterTargetFromRow("purchasing", tabId, row)
          if (target) setChatterTarget(target)
        }}
      />
      <PurchasingDialogs
        organizationId={organizationId}
        orgId={orgId}
        operatingCompanyId={operatingCompanyId}
        runtimeRoleId={runtimeRoleId}
        financialLocale={financialLocale}
        purchasingData={purchasingData}
        purchasingForms={purchasingForms}
        operationDialogRequest={operationDialogRequest}
        operationUsable={operationUsable}
        setOperationDialogRequest={setOperationDialogRequest}
        intakeReasonRequest={intakeReasonRequest}
        intakeReasonError={intakeReasonError}
        intakesUsable={intakesUsable}
        setIntakeReasonRequest={setIntakeReasonRequest}
        setIntakeReasonError={setIntakeReasonError}
        chatterTarget={chatterTarget}
        activeTabUsable={activeTabUsable}
        setChatterTarget={setChatterTarget}
        quickActionForm={quickActionForm}
        quickActionUsable={quickActionUsable}
        formModalKey={formModalKey}
        applyApprovedDefaults={applyApprovedDefaults}
        stockHistory={stockHistory}
        setQuickActionForm={setQuickActionForm}
        handleFormSubmit={handleFormSubmit}
        csvKind={csvKind}
        csvSourceState={csvSourceState}
        setCsvKind={setCsvKind}
        billOrder={billOrder}
        ordersUsable={ordersUsable}
        setBillOrderId={setBillOrderId}
        landedCostDetailRow={landedCostDetailRow}
        landedCostsUsable={landedCostsUsable}
        setLandedCostDetailRow={setLandedCostDetailRow}
        openLandedCostLineForm={openLandedCostLineForm}
      />
    </EntityLabelsProvider>
  )
}
