"use client"
import { WhatsAppHandoff } from "../../../components/whatsapp-handoff"
import { useStockHistory } from "../inventory/use-stock-history"
import type { StockDraft } from "../inventory/whatsapp-stock"
import { requisitionReportForm, requisitionReportValues } from "./whatsapp-requisition"
import { entityColumnLayouts } from "@lumiere/ui/lib/entity-column-layouts"
import {
  entityScalarText,
  formatEntityReference,
} from "@lumiere/ui/lib/entity-row-values"
import { ModuleWorkView } from "../../../components/work-board/module-work-view"
import { moduleWorkBoardTabId } from "@lumiere/ui/lib/module-types"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { CompanyModuleInsights } from "../../../components/module-insights"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { VendorPerformancePanel } from "./vendor-performance-panel"
import { PurchaseDiscrepancyPanel } from "./purchase-discrepancy-panel"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Plus } from "lucide-react"
import { canUseModuleData, mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import type { QueryResourceState } from "@lumiere/api-client"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useSearchParams } from "next/navigation"
import { listRouteFromQuery, recordHrefWithListRoute } from "@/lib/record-list-route"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { toast } from "sonner"
import { useErpSession } from "@lumiere/erp-session"
import { useAuthorizedPeople } from "@/lib/use-authorized-people"
import { Badge } from "@lumiere/ui/components/badge"
import {
  CsvImportModal,
  CSV_IMPORT_CONTRACTS,
  RuntimeFormModal,
  useRBAC,
  workflowActionsToEntityActions,
  EntityView,
  newPurchaseOrderForm,
  newPurchaseRequisitionForm,
  newPartnerBankForm,
  editPartnerBankForm,
  newLandedCostForm,
  editLandedCostForm,
  addLandedCostLineForm,
  removeLandedCostLineForm,
  newSupplierIntakeForm,
  reviewSupplierIntakeForm,
  editSupplierIntakeForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
  Dialog,
  DialogTitle,
  Button,
  purchaseOrdersTableConfig,
  purchaseOrderDetailConfig,
  purchaseOrderStatusBadges,
  purchaseOrderLinesTableConfig,
  purchaseRequisitionsTableConfig,
  purchaseRfqsTableConfig,
  purchaseRfqBidsTableConfig,
  purchaseReturnsTableConfig,
  csvImportForm,
  RecordChatterDialog,
  type TimeRangeValue,
  previousPeriodMs,
  timeRangeToMs,
  formNumber,
  formText,
  useFormDialog,
} from "@lumiere/ui"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import type { EntityRow, EntityViewConfig, EntityTableConfig, EntityRecordSheetConfig, FormConfig, ModuleConfig } from "@lumiere/ui"
import { EntityLabelsProvider, labelsFromOptions } from "@lumiere/ui"
import type { Product, Uom } from "@lumiere/stdb/types"
import { purchasingModuleConfig } from "@/lib/module-dashboard-configs"
import { usePurchasingModuleSubscription } from "@/lib/module-subscription-hooks"
import { purchaseMatchRecovery, type PoLineMatchStatus } from "./purchase-match-recovery"
import { PurchasingOpsSod } from "./purchasing-ops-sod"
import {
  purchaseOrderLineCanBeRemoved,
  requisitionCanApprove,
  requisitionCanCreateRfq,
} from "./purchasing-action-gates"
import { requisitionCanAddLine, toRequisitionLineInput } from "./purchase-requisition-line"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { PurchasingBlanketWorkspace } from "./purchasing-blanket-workspace"
import {
  PurchasingOperationDialogs,
  type PurchasingOperationDialogRequest,
} from "./purchasing-operation-dialogs"
import { PurchasingConfigurationWorkspace } from "./purchasing-configuration-workspace"
import type { PurchasingConfigurationKind } from "./purchasing-configuration"
import {
  PurchasingIntakeReasonDialog,
  type PurchasingIntakeReasonKind,
} from "./purchasing-intake-reason-dialog"
import { RecordDocumentAttachments } from "../../../components/record-document-attachments"
import { chatterTargetFromRow, type ChatterTarget } from "@/lib/record-chatter"
import { useWorkflowSurface } from "@/hooks/use-workflow-surface"
import { purchaseOrderRecordHref } from "./purchase-order-record"
import {
  CreateBillFromPurchaseOrderDialog,
  billLookupOptions,
  purchaseOrderFormConfigs,
} from "./purchase-order-dialogs"
import {
  canEditPurchaseOrder,
  canLockPurchaseOrder,
  canUnlockPurchaseOrder,
  purchaseOrderHeaderDefaults,
  toReceiveLineInput,
  toUpdatePurchaseOrderHeaderArgs,
} from "./purchase-order-forms"
import { usePurchasingWorkflow } from "@lumiere/query-hooks/hooks/purchasing-workflow"
import { useCreateWorkflowDelegation } from "@lumiere/query-hooks/hooks/approvals"
import { isIntakeOpen, isIntakeReviewable, isLandedCostDraft, recordRef, type TransitionNotice } from "@lumiere/erp-workflows"
import {
  usePurchaseOrders,
  usePurchaseOrdersToApprove,
  usePurchaseOrdersPartialReceipt,
  usePurchaseOrderLinesOverBilled,
  usePurchaseOrderLines,
  usePurchaseRequisitions,
  usePurchaseRfqs,
  usePurchaseRfqBids,
  usePurchaseReturns,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type PurchaseRequisition,
  type ResPartnerBank,
  useCreatePurchaseOrder,
  useCreatePurchaseRequisition,
  useAddPurchaseRequisitionLine,
  useAddPurchaseOrderLine,
  useRemovePurchaseOrderLine,
  useInvoicePurchaseOrderLine,
  useUpdatePurchaseOrder,
  useComputePurchaseOrderTotals,
  useComputePurchaseOrderLineTotals,
  useContacts,
  // Landed costs
  useLandedCosts,
  useLandedCostLines,
  useCreateLandedCost,
  useUpdateLandedCost,
  useDeleteLandedCost,
  useAddLandedCostLine,
  useRemoveLandedCostLine,
  // Supplier intake
  useSupplierIntakes,
  useSubmitSupplierIntake,
  useUpdateSupplierIntake,
  useDeleteSupplierIntake,
  // Bill creation
  useLockPurchaseOrder,
  useUnlockPurchaseOrder,
  useUpdatePurchaseOrderLine,
  usePurchasingCsvImportMutations,
  usePartnerBanks,
  useUpdatePoReceiptStatus,
  useUpdatePoInvoiceStatus,
  useCreatePartnerBank,
  useUpdatePartnerBank,
  useDeletePartnerBank,
  useCreatePurchaseRfq,
  useAddPurchaseRfqBid,
  useCreatePurchaseReturn,
  useCreatePurchaseBlanketOrder,
  usePurchaseBlanketOrders,
  usePurchaseBlanketOrderLines,
  usePurchaseBlanketReleases,
  useCreatePurchaseContract,
  useUpsertVendorScorecard,
  useSetVendorRiskFlag,
  useCreateConsignmentAgreement,
  useSetCommodityPriceIndex,
  useSetPurchaseApprovalDelegate,
  useCreatePurchasingIntegrationIntent,
  useRecordPurchasingIntegrationResult,
} from "@lumiere/query-hooks/hooks/purchasing"
import { usePricelists, type ProductPricelist } from "@lumiere/query-hooks/hooks/sales"
import type { Contact } from "@lumiere/query-hooks/hooks/crm"
import { useAccountAccounts, useAccountJournals, useAccountPaymentTerms, useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { useProducts, useUoms, useStockPickings, useWarehouses } from "@lumiere/query-hooks/hooks/inventory"
import { useDepartments, type HrDepartment } from "@lumiere/query-hooks/hooks/hr"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useRuntimeListConfig } from "@lumiere/ui/forms"
import {
  landedCostState,
  purchaseInvoiceStatus,
  purchaseOrderLineState,
  purchaseOrderState,
  purchaseRequisitionState,
} from "@lumiere/erp-shared/state-registry"
import { landedCostLabels, purchaseOrderLabels } from "@lumiere/i18n/state-labels"
import { purchaseOrderLineStatusBadges, purchaseOrderListFieldAliases } from "@lumiere/ui/lib/purchasing-entity-configs"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { currencyCodeMap, type KpiTileDef } from "@lumiere/ui/lib/kpi-tiles"
import { purchaseOrderKpis } from "./purchase-order-kpis"
import { purchasingFinancialSummary, purchasingReviewCounts } from "./purchasing-financial-summary"
import {
  contactRowsToVendorSelectOptions,
  pricelistRowsToSelectOptions,
  productRowsToSelectOptions,
  warehouseRowsToSelectOptions,
  uomRowsToSelectOptions,
  purchaseOrderRowsToSelectOptions,
  purchaseOrderLineRowsToEditOptions,
  purchaseOrderLineRowsToReceiveOptions,
  purchaseOrderLineRowsToInvoiceOptions,
  partnerBankRowsToSelectOptions,
  departmentRowsToSelectOptions,
  paymentTermRowsToSelectOptions,
  currencyOptionsFromRows,
} from "@/lib/form-lookup"
import {
  toAddLandedCostLineParams,
  toAddPurchaseOrderLineParams,
  toCreateLandedCostParams,
  toCreatePurchaseOrderParams,
  toCreatePurchaseRequisitionParams,
  toInvoicePoLineArgs,
  toReceivePoLineArgs,
  toUpdateLandedCostParams,
  toUpdatePurchaseOrderLineParams,
} from "@/lib/purchasing-create-params"
import { purchaseOrderHandoffs } from "@lumiere/query-hooks/hooks/purchase-order-handoffs"
import { OrderHandoffLinks } from "../../../components/order-handoff-links"
import {
  toCreatePartnerBankParams,
  toUpdatePartnerBankParams,
} from "@/lib/purchasing-partner-bank-params"

/** Forms that render their own failure inline instead of a toast. */
const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set(["purchasing.order.create-bill"])

/** Copy for the confirmation shown before destructive/confirm-kind workflow actions. */
const WORKFLOW_CONFIRMATION = (t: (key: string) => string) => ({
  description: t("erpWorkflow.confirm.description"),
  confirmLabel: t("erpWorkflow.confirm.confirm"),
  cancelLabel: t("erpWorkflow.confirm.dismiss"),
})

function optionalFormString(v: unknown): string | undefined {
  if (v == null || v === "") return undefined
  return String(v)
}

function draftLandedCostRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter(isLandedCostDraft)
    .map((row) => ({
      value: String(row.id),
      label: String(row.description ?? `Landed cost ${row.id}`),
    }))
}

function supplierIntakeRowsToSelectOptions(
  rows: Record<string, unknown>[],
  opts?: { reviewableOnly?: boolean },
): Array<{ value: string; label: string }> {
  const list = opts?.reviewableOnly === true ? rows.filter(isIntakeReviewable) : rows.filter(isIntakeOpen)
  return list.map((row) => ({
    value: String(row.id),
    label: String(row.companyName ?? row.company_name ?? `Intake ${row.id}`),
  }))
}

function stockPickingRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? `Transfer ${row.id}`),
  }))
}


function isDropshipPo(row: Record<string, unknown>): boolean {
  const origin = String(row.origin ?? "")
  if (origin.toLowerCase().startsWith("dropship:")) return true
  const metaRaw = row.metadata
  if (typeof metaRaw === "string" && metaRaw.trim()) {
    try {
      const parsed = JSON.parse(metaRaw) as Record<string, unknown>
      if (parsed.dropship === true) return true
    } catch {
      /* ignore */
    }
  }
  return false
}

function poLineMatchBadges(t: (key: string) => string) {
  return {
    badgeVariants: {
      unavailable: "destructive",
      matched: "default",
      pending: "secondary",
      under_received: "outline",
      under_billed: "outline",
      over_received: "destructive",
      over_billed: "destructive",
    },
    badgeLabels: {
      unavailable: t("purchasing.orderLines.matchStatus.unavailable"),
      matched: t("purchasing.orderLines.matchStatus.matched"),
      pending: t("purchasing.orderLines.matchStatus.pending"),
      under_received: t("purchasing.orderLines.matchStatus.under_received"),
      under_billed: t("purchasing.orderLines.matchStatus.under_billed"),
      over_received: t("purchasing.orderLines.matchStatus.over_received"),
      over_billed: t("purchasing.orderLines.matchStatus.over_billed"),
    },
  } as const
}

function poLineMatchTooltip(t: (key: string, opts?: Record<string, unknown>) => string, raw: string): string {
  const [key, variancePart] = raw.split(":var=")
  if (variancePart != null) {
    return t(key, { variance: variancePart })
  }
  return t(key)
}

interface PurchasingClientProps {
  initialOrders?: PurchaseOrder[]
  initialLines?: PurchaseOrderLine[]
  initialRequisitions?: PurchaseRequisition[]
  initialContactsState?: QueryResourceState<Contact>
  initialPricelists?: ProductPricelist[]
  initialProducts?: Product[]
  initialUoms?: Uom[]
  initialPartnerBanks?: ResPartnerBank[]
  initialDepartments?: HrDepartment[]
  organizationId?: number
}

type PurchasingClientLoadedProps = Omit<PurchasingClientProps, "organizationId"> & {
  organizationId: number
  operatingCompanyId: bigint
}

type PurchasingClientWithCompanyProps = Omit<PurchasingClientLoadedProps, "operatingCompanyId">

type PurchasingCsvImportKind = "order" | "orderLine" | "supplierInfo"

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

function PurchasingClientLoaded({
  initialOrders,
  initialLines,
  initialRequisitions,
  initialContactsState,
  initialPricelists,
  initialProducts,
  initialUoms,
  initialPartnerBanks,
  initialDepartments,
  organizationId,
  operatingCompanyId,
}: PurchasingClientLoadedProps) {
  usePurchasingModuleSubscription()
  const { t, i18n } = useTranslation()
  const financialLocale = i18n.resolvedLanguage ?? i18n.language ?? "en"
  const { identity, activeCompanyId, organizationId: sessionOrganizationId } = useErpSession()
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles)
  const { orgId } = orgBigInts(organizationId)
  const { askForm, cancelForm, formDialog } = useFormDialog()

  const searchParams = useSearchParams()
  const ordersHref = moduleTabHref("purchasing", "orders")
  const ordersReturnHref = listRouteFromQuery(ordersHref, searchParams.toString())
  const orderHref = useCallback((order: Parameters<typeof purchaseOrderRecordHref>[0]) => {
    const href = purchaseOrderRecordHref(order)
    return href && recordHrefWithListRoute(href, ordersReturnHref === ordersHref ? undefined : ordersReturnHref)
  }, [ordersHref, ordersReturnHref])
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
  const purchasingTabIds = useMemo(
    () => {
      const workTabId = moduleWorkBoardTabId(moduleConfig)
      return [...moduleConfig.tabs.map((tab) => tab.id), "discrepancies", "rfqs", "rfq-bids", "purchase-returns", "landed-costs", "supplier-intakes", "blanket-orders", "operations", ...(workTabId ? [workTabId] : [])]
    },
    [moduleConfig],
  )
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    purchasingTabIds,
  )
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string; history?: StockDraft } | null>(
    null,
  )
  const [landedCostDetailRow, setLandedCostDetailRow] = useState<Record<string, unknown> | null>(
    null,
  )
  const [formModalKey, setFormModalKey] = useState(0)
  const [csvKind, setCsvKind] = useState<PurchasingCsvImportKind | null>(null)
  const [billOrderId, setBillOrderId] = useState<bigint | null>(null)
  const [chatterTarget, setChatterTarget] = useState<ChatterTarget | null>(null)
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>("30d")
  const [blanketActionRequest, setBlanketActionRequest] = useState<{
    kind: "create" | "release"
    token: number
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

  useEffect(() => {
    if (quickActionForm != null) {
      setFormModalKey((k) => k + 1)
    }
  }, [quickActionForm])

  const ordersRead = moduleCollection(usePurchaseOrders(orgId, initialOrders))
  const orders = ordersRead.rows
  const ordersLoading = ordersRead.state.status === "loading"
  const billOrder = useMemo(
    () =>
      billOrderId == null
        ? undefined
        : (orders as Record<string, unknown>[]).find((order) => String(order.id) === String(billOrderId)),
    [orders, billOrderId],
  )
  const ordersToApproveRead = moduleCollection(usePurchaseOrdersToApprove(orgId))
  const ordersToApprove = ordersToApproveRead.rows
  const ordersPartialReceiptRead = moduleCollection(usePurchaseOrdersPartialReceipt(orgId))
  const ordersPartialReceipt = ordersPartialReceiptRead.rows
  const linesOverBilledRead = moduleCollection(usePurchaseOrderLinesOverBilled(orgId))
  const linesOverBilled = linesOverBilledRead.rows
  const linesRead = moduleCollection(usePurchaseOrderLines(orgId, initialLines))
  const lines = linesRead.rows
  const requisitionsQuery = usePurchaseRequisitions(orgId, initialRequisitions)
  const requisitionsRead = moduleCollection(requisitionsQuery)
  const requisitions = requisitionsRead.rows
  const contactsQuery = useContacts(
    orgId,
    initialContactsState?.status === "ready" || initialContactsState?.status === "empty"
      ? initialContactsState.rows
      : undefined,
  )
  const contactsRead = moduleCollection(contactsQuery)
  const allContacts = contactsRead.rows
  const contactsReferenceStatus = contactsQuery.status === "success"
    ? undefined
    : initialContactsState?.status === "denied"
      ? "Access denied"
      : contactsQuery.status === "error" || initialContactsState?.status === "unavailable"
        ? "Unavailable"
        : "Loading"
  const pricelistsRead = moduleCollection(usePricelists(orgId, initialPricelists))
  const pricelists = pricelistsRead.rows
  const productsRead = moduleCollection(useProducts(orgId, initialProducts))
  const products = productsRead.rows
  const uomsRead = moduleCollection(useUoms(orgId, initialUoms))
  const uoms = uomsRead.rows
  const receiptQuery = useStockPickings(orgId)
  const { data: stockPickings = [] } = receiptQuery
  const billQuery = useAccountMoves(orgId)
  const { data: accountMoves = [] } = billQuery
  const landedCostsRead = moduleCollection(useLandedCosts(orgId))
  const landedCosts = landedCostsRead.rows
  const landedCostLinesRead = moduleCollection(useLandedCostLines(orgId))
  const landedCostLines = landedCostLinesRead.rows
  const supplierIntakesRead = moduleCollection(useSupplierIntakes(orgId))
  const supplierIntakes = supplierIntakesRead.rows
  const rfqsRead = moduleCollection(usePurchaseRfqs(orgId))
  const rfqs = rfqsRead.rows
  const rfqBidsRead = moduleCollection(usePurchaseRfqBids(orgId))
  const rfqBids = rfqBidsRead.rows
  const purchaseReturnsRead = moduleCollection(usePurchaseReturns(orgId))
  const purchaseReturns = purchaseReturnsRead.rows
  const partnerBanksRead = moduleCollection(usePartnerBanks(orgId, initialPartnerBanks))
  const partnerBanks = partnerBanksRead.rows
  const { data: departments = [] } = useDepartments(orgId, initialDepartments)
  const { data: accountJournals = [] } = useAccountJournals(orgId)
  const { data: accountAccounts = [] } = useAccountAccounts(orgId)
  const { data: paymentTerms = [] } = useAccountPaymentTerms(orgId)
  const currenciesQuery = useCurrencies()
  const { data: currencies = [] } = currenciesQuery
  const { data: blanketOrders = [] } = usePurchaseBlanketOrders(orgId)
  const { data: blanketOrderLines = [] } = usePurchaseBlanketOrderLines(orgId)
  const { data: blanketReleases = [] } = usePurchaseBlanketReleases(orgId)
  const { data: warehouses = [] } = useWarehouses(orgId)

  const createPurchaseOrder = useCreatePurchaseOrder(orgId, { companyId: operatingCompanyId ?? undefined })
  const createPurchaseRequisition = useCreatePurchaseRequisition(orgId, { companyId: operatingCompanyId ?? undefined })
  const addRequisitionLine = useAddPurchaseRequisitionLine(orgId, operatingCompanyId)
  const workflowSurface = useWorkflowSurface({ organizationId })
  const purchasingWorkflow = usePurchasingWorkflow(
    orgId,
    operatingCompanyId,
    {
      submitRequisition: t("purchasing.actions.submitSelected"),
      approveRequisition: t("purchasing.actions.approveSelected"),
      convertRequisition: t("purchasing.actions.convertToPo", { defaultValue: "Convert to PO" }),
      closeRequisition: t("purchasing.actions.closeSelected"),
      cancelRequisition: t("purchasing.actions.cancelRequisitions"),
      sendOrder: t("purchasing.actions.sendSelected"),
      confirmOrder: t("purchasing.actions.confirmSelected"),
      cancelOrder: t("purchasing.actions.cancelSelected"),
      createBill: t("purchasing.actions.createBillsFromSelected"),
      receiveLine: t("purchasing.actions.receiveFullOpenQty"),
      awardBid: t("purchasing.ops.awardRfqBid", { defaultValue: "Award RFQ bid" }),
      reviewIntake: t("purchasing.actions.reviewSelected", { defaultValue: "Start review" }),
      approveIntake: t("purchasing.actions.approveSelected"),
      holdIntake: t("purchasing.actions.holdSelected"),
      rejectIntake: t("purchasing.actions.rejectSelected"),
      // Table row actions collect an operator-authored reason before executing.
      holdIntakeReason: "",
      rejectIntakeReason: "",
      computeLandedCost: t("purchasing.actions.recalculateTotals"),
      postLandedCost: t("purchasing.actions.postSelected"),
      applyLandedCost: t("purchasing.actions.applySelected"),
      cancelLandedCost: t("purchasing.actions.cancelSelected"),
      confirmReturn: t("purchasing.ops.confirmPurchaseReturn", { defaultValue: "Confirm purchase return" }),
      createVendorCredit: t("purchasing.ops.createVendorCredit", { defaultValue: "Create vendor credit" }),
      releaseBlanket: t("purchasing.blanketOrders.release", { defaultValue: "Release to PO" }),
    },
    {
      navigate: workflowSurface.navigate,
    record: workflowSurface.record,
      notify: (notice: TransitionNotice) => {
        // The bill form renders its own failure inline.
        if (notice.kind === "error" && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return
        workflowSurface.notify(notice)
      },
    },
  )
  const addPurchaseOrderLine = useAddPurchaseOrderLine(orgId)
  const removePurchaseOrderLine = useRemovePurchaseOrderLine(orgId)
  const invoicePurchaseOrderLine = useInvoicePurchaseOrderLine(orgId)
  const updatePurchaseOrder = useUpdatePurchaseOrder(orgId, operatingCompanyId ?? undefined)
  const computePoTotals = useComputePurchaseOrderTotals(orgId)
  const computePoLineTotals = useComputePurchaseOrderLineTotals(orgId)

  // Landed costs mutations
  const createLandedCost = useCreateLandedCost(orgId, operatingCompanyId ?? undefined)
  const updateLandedCost = useUpdateLandedCost(orgId)
  const deleteLandedCost = useDeleteLandedCost(orgId)
  const addLandedCostLine = useAddLandedCostLine(orgId)
  const removeLandedCostLine = useRemoveLandedCostLine(orgId)

  // Supplier intake mutations
  const submitSupplierIntake = useSubmitSupplierIntake(orgId)
  const updateSupplierIntake = useUpdateSupplierIntake(orgId)
  const deleteSupplierIntake = useDeleteSupplierIntake(orgId)

  // Additional PO operations
  const lockPurchaseOrder = useLockPurchaseOrder(orgId)
  const unlockPurchaseOrder = useUnlockPurchaseOrder(orgId)
  const updatePurchaseOrderLine = useUpdatePurchaseOrderLine(orgId)
  const csvImports = usePurchasingCsvImportMutations(orgId, operatingCompanyId)

  const updatePoReceiptStatus = useUpdatePoReceiptStatus(orgId)
  const updatePoInvoiceStatus = useUpdatePoInvoiceStatus(orgId)
  const createPartnerBank = useCreatePartnerBank(orgId, {
    companyId: operatingCompanyId > 0n ? operatingCompanyId : undefined,
  })
  const updatePartnerBank = useUpdatePartnerBank(orgId)
  const deletePartnerBank = useDeletePartnerBank(orgId)

  // RFQ / purchase-return commands, presented through typed dialogs and list actions.
  const createPurchaseRfq = useCreatePurchaseRfq(orgId, operatingCompanyId)
  const addPurchaseRfqBid = useAddPurchaseRfqBid(orgId, operatingCompanyId)
  const createPurchaseReturn = useCreatePurchaseReturn(orgId, operatingCompanyId)

  // One-off advanced purchasing configuration commands.
  const createPurchaseBlanketOrder = useCreatePurchaseBlanketOrder(
    orgId,
    operatingCompanyId,
  )
  const createPurchaseContract = useCreatePurchaseContract(
    orgId,
    operatingCompanyId,
  )
  const upsertVendorScorecard = useUpsertVendorScorecard(
    orgId,
    operatingCompanyId,
  )
  const setVendorRiskFlag = useSetVendorRiskFlag(orgId, operatingCompanyId)
  const createConsignmentAgreement = useCreateConsignmentAgreement(
    orgId,
    operatingCompanyId,
  )
  const createWorkflowDelegation = useCreateWorkflowDelegation(organizationId, Number(operatingCompanyId))
  const setPurchaseApprovalDelegate = useSetPurchaseApprovalDelegate(orgId, operatingCompanyId)
  const setCommodityPriceIndex = useSetCommodityPriceIndex(
    orgId,
    operatingCompanyId,
  )
  const createPurchasingIntegrationIntent = useCreatePurchasingIntegrationIntent(
    orgId,
    operatingCompanyId,
  )
  const recordPurchasingIntegrationResult = useRecordPurchasingIntegrationResult(
    orgId,
    operatingCompanyId,
  )

  const promptAddRequisitionLine = async (requisitionId: string) => {
    const title = t("purchasing.requisition.addLine.title", { defaultValue: "Add requisition line" })
    const values = await askForm({
      title,
      fields: [
        { id: "productId", name: "productId", label: t("purchasing.ops.prompt.productId", { defaultValue: "Product" }), type: "select", required: true, searchable: true, options: productFieldOptions },
        { id: "uomId", name: "uomId", label: t("purchasing.requisition.addLine.uom", { defaultValue: "Unit of measure" }), type: "select", required: true, searchable: true, options: uomFieldOptions },
        { id: "quantity", name: "quantity", label: t("purchasing.requisition.addLine.quantity", { defaultValue: "Quantity" }), type: "number", required: true, min: 0, defaultValue: 1, width: "1/2" },
        { id: "name", name: "name", label: t("purchasing.requisition.addLine.description", { defaultValue: "Description (optional)" }), type: "text" },
      ],
    })
    if (values == null) return
    const input = toRequisitionLineInput(values)
    if (input == null) {
      showWorkflowToast({
        kind: "error",
        title: t("purchasing.requisition.addLine.failed", { defaultValue: "Add requisition line failed" }),
        description: t("purchasing.requisition.addLine.invalid", { defaultValue: "Choose a product, a unit and a quantity above zero." }),
      })
      return
    }
    try {
      await addRequisitionLine.mutateAsync({ requisitionId, ...input })
      showWorkflowToast({ kind: "success", title: t("purchasing.requisition.addLine.done", { defaultValue: "Requisition line added" }) })
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: t("purchasing.requisition.addLine.failed", { defaultValue: "Add requisition line failed" }),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const openCreateRfqFromRequisition = async (requisitionId?: string) => {
    setOperationDialogRequest({ kind: "create-rfq", requisitionId })
  }

  const openAddRfqBid = async () => {
    setOperationDialogRequest({ kind: "add-rfq-bid" })
  }

  const openAwardRfqBid = async () => {
    setOperationDialogRequest({ kind: "award-rfq-bid" })
  }

  const openCreatePurchaseReturn = async () => {
    setOperationDialogRequest({ kind: "create-purchase-return" })
  }

  const releaseBlanket = async (
    blanketOrderId: bigint,
    params: Parameters<typeof purchasingWorkflow.releaseBlanket.execute>[0]["params"],
  ) => {
    await purchasingWorkflow.releaseBlanket.execute(
      { blanketOrderId: String(blanketOrderId), params },
      { navigateToNext: true },
    )
  }

  const openPurchaseOrder = (purchaseOrderId: string) =>
    workflowSurface.navigate(recordRef("purchase_order", purchaseOrderId, "purchasing"))

  const openVendorCreditFromReturn = async () => {
    setOperationDialogRequest({ kind: "create-vendor-credit" })
  }

  const openBlanketOrderCreate = async () => {
    setBlanketActionRequest((current) => ({ kind: "create", token: (current?.token ?? 0) + 1 }))
  }

  const openBlanketRelease = async () => {
    setBlanketActionRequest((current) => ({ kind: "release", token: (current?.token ?? 0) + 1 }))
  }

  const openPurchaseReturns = async () => {
    setActiveTab("purchase-returns")
  }

  const openPurchasingConfiguration = async (kind: PurchasingConfigurationKind) => {
    setConfigurationActionRequest((current) => ({
      kind,
      token: (current?.token ?? 0) + 1,
    }))
  }

  const promptCreatePurchaseContract = async () => {
    const values = await askForm({
      title: t("purchasing.ops.createContract", { defaultValue: "New purchase contract" }),
      fields: [
        { id: "name", name: "name", label: t("purchasing.ops.prompt.contractName", { defaultValue: "Purchase contract name" }), type: "text", required: true },
        { id: "partnerId", name: "partnerId", label: t("purchasing.ops.prompt.partnerId", { defaultValue: "Vendor" }), type: "select", required: true, searchable: true, options: vendorFieldOptions },
      ],
    })
    const name = formText(values?.name)
    const partnerId = formText(values?.partnerId)
    if (name == null || partnerId == null) return
    await createPurchaseContract.mutateAsync({
      name,
      partnerId: BigInt(partnerId),
      dateStart: null,
      dateEnd: null,
      metadata: null,
    })
  }

  const promptUpsertVendorScorecard = async () => {
    const values = await askForm({
      title: t("purchasing.ops.vendorScorecard", { defaultValue: "Vendor scorecard" }),
      fields: [
        { id: "partnerId", name: "partnerId", label: t("purchasing.ops.prompt.partnerId", { defaultValue: "Vendor" }), type: "select", required: true, searchable: true, options: vendorFieldOptions },
        { id: "otif", name: "otif", label: t("purchasing.ops.prompt.otifScore", { defaultValue: "OTIF score (0–100)" }), type: "number", required: true, min: 0, max: 100, defaultValue: 95, width: "1/2" },
        { id: "quality", name: "quality", label: t("purchasing.ops.prompt.qualityScore", { defaultValue: "Quality score (0–100)" }), type: "number", required: true, min: 0, max: 100, defaultValue: 90, width: "1/2" },
      ],
    })
    const partnerId = formText(values?.partnerId)
    const otifScore = formNumber(values?.otif)
    const qualityScore = formNumber(values?.quality)
    if (partnerId == null || otifScore == null || qualityScore == null) return
    await upsertVendorScorecard.mutateAsync({
      partnerId: BigInt(partnerId),
      otifScore,
      qualityScore,
      metadata: null,
    })
  }

  const promptSetVendorRiskFlag = async () => {
    const values = await askForm({
      title: t("purchasing.ops.vendorRiskFlag", { defaultValue: "Flag vendor risk" }),
      fields: [
        { id: "partnerId", name: "partnerId", label: t("purchasing.ops.prompt.partnerId", { defaultValue: "Vendor" }), type: "select", required: true, searchable: true, options: vendorFieldOptions },
        {
          id: "riskLevel",
          name: "riskLevel",
          label: t("purchasing.ops.prompt.riskLevel", { defaultValue: "Risk level" }),
          type: "select",
          required: true,
          defaultValue: "medium",
          options: [
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ],
        },
      ],
    })
    const partnerId = formText(values?.partnerId)
    const riskLevel = formText(values?.riskLevel)
    if (partnerId == null || riskLevel == null) return
    await setVendorRiskFlag.mutateAsync({
      partnerId: BigInt(partnerId),
      isFlagged: true,
      riskLevel,
      reason: "set via Ops",
      metadata: null,
    })
  }

  const promptCreateConsignmentAgreement = async () => {
    const values = await askForm({
      title: t("purchasing.ops.createConsignment", { defaultValue: "New consignment agreement" }),
      fields: [
        { id: "name", name: "name", label: t("purchasing.ops.prompt.consignmentName", { defaultValue: "Consignment agreement name" }), type: "text", required: true },
        { id: "partnerId", name: "partnerId", label: t("purchasing.ops.prompt.partnerId", { defaultValue: "Vendor" }), type: "select", required: true, searchable: true, options: vendorFieldOptions },
        { id: "productId", name: "productId", label: t("purchasing.ops.prompt.productId", { defaultValue: "Product" }), type: "select", required: true, searchable: true, options: productFieldOptions },
        { id: "warehouseId", name: "warehouseId", label: t("purchasing.ops.prompt.warehouseId", { defaultValue: "Warehouse" }), type: "select", required: true, options: warehouseSelectOptions },
      ],
    })
    const name = formText(values?.name)
    const partnerId = formText(values?.partnerId)
    const productId = formText(values?.productId)
    const warehouseId = formText(values?.warehouseId)
    if (name == null || partnerId == null || productId == null || warehouseId == null) return
    await createConsignmentAgreement.mutateAsync({
      name,
      partnerId: BigInt(partnerId),
      productId: BigInt(productId),
      warehouseId: BigInt(warehouseId),
      metadata: null,
    })
  }

  const delegationPeople = useAuthorizedPeople(organizationId)
  const promptSetApprovalDelegate = async () => {
    if (delegationPeople.status !== "ready" || delegationPeople.options.length === 0) {
      showWorkflowToast({ kind: "error", title: t("purchasing.ops.approvalDelegate", { defaultValue: "Set approval delegate" }), description: t("peoplePicker.unavailable", { defaultValue: "Named active people could not be verified. Check organization people access and retry." }) })
      return
    }
    const values = await askForm({
      title: t("purchasing.ops.approvalDelegate", { defaultValue: "Set approval delegate" }),
      fields: [
        { id: "principal", name: "principal", label: t("peoplePicker.principal", { defaultValue: "Person delegating approval" }), type: "select", searchable: true, required: true, options: delegationPeople.options },
        { id: "delegate", name: "delegate", label: t("peoplePicker.delegate", { defaultValue: "Person receiving delegation" }), type: "select", searchable: true, required: true, options: delegationPeople.options },
        { id: "validFrom", name: "validFrom", label: t("purchasing.ops.delegationStarts", { defaultValue: "Starts" }), type: "datetime", required: true },
        { id: "validUntil", name: "validUntil", label: t("purchasing.ops.delegationEnds", { defaultValue: "Ends" }), type: "datetime", required: true },
        { id: "reason", name: "reason", label: t("purchasing.ops.delegationReason", { defaultValue: "Reason" }), type: "textarea", required: true },
      ],
    })
    if (values == null) return
    const [principalIdentity, delegateIdentity] = await delegationPeople.validateSelection([values.principal, values.delegate])
    if (principalIdentity === delegateIdentity) throw new Error(t("peoplePicker.different", { defaultValue: "Choose two different people." }))
    await createWorkflowDelegation.mutateAsync({
      principalIdentity,
      delegateIdentity,
      validFrom: String(values?.validFrom ?? ""),
      validUntil: String(values?.validUntil ?? ""),
      reason: String(values?.reason ?? ""),
    })
  }

  const promptSetCommodityPriceIndex = async () => {
    const values = await askForm({
      title: t("purchasing.ops.commodityPriceIndex", { defaultValue: "Commodity price index" }),
      fields: [
        { id: "code", name: "code", label: t("purchasing.ops.prompt.commodityCode", { defaultValue: "Commodity code (e.g. WTI, CU)" }), type: "text", required: true },
        { id: "rate", name: "rate", label: t("purchasing.ops.prompt.commodityRate", { defaultValue: "Rate" }), type: "number", required: true, step: 0.0001, defaultValue: 1 },
      ],
    })
    const code = formText(values?.code)
    const rate = formNumber(values?.rate)
    if (code == null || rate == null) return
    await setCommodityPriceIndex.mutateAsync({
      code,
      rate,
      asOf: new Date(),
      metadata: null,
    })
  }

  const promptCreateIntegrationIntent = async () => {
    const orderOptions = [
      { value: "", label: t("purchasing.ops.noOrder", { defaultValue: "No purchase order" }) },
      ...purchaseOrderRowsToSelectOptions(orders as Record<string, unknown>[]),
    ]
    const values = await askForm({
      title: t("purchasing.ops.createIntegrationIntent", { defaultValue: "New integration intent" }),
      fields: [
        { id: "provider", name: "provider", label: t("purchasing.ops.prompt.intentProvider", { defaultValue: "Provider (e.g. customs, e-invoice)" }), type: "text", required: true, defaultValue: "customs" },
        { id: "intentType", name: "intentType", label: t("purchasing.ops.prompt.intentType", { defaultValue: "Intent type (e.g. submit, declare)" }), type: "text", required: true, defaultValue: "submit" },
        { id: "orderId", name: "orderId", label: t("purchasing.ops.prompt.intentPoId", { defaultValue: "Purchase order (optional)" }), type: "select", searchable: true, options: orderOptions },
        { id: "idempotencyKey", name: "idempotencyKey", label: t("purchasing.ops.prompt.idempotencyKey", { defaultValue: "Idempotency key" }), type: "text", required: true, defaultValue: `pur-intent-${Date.now()}` },
      ],
    })
    const provider = formText(values?.provider)
    const intentType = formText(values?.intentType)
    const idempotencyKey = formText(values?.idempotencyKey)
    if (provider == null || intentType == null || idempotencyKey == null) return
    const orderRaw = formText(values?.orderId)
    await createPurchasingIntegrationIntent.mutateAsync({
      provider,
      intentType,
      purchaseOrderId: orderRaw ? BigInt(orderRaw) : null,
      idempotencyKey,
      requestPayload: null,
      metadata: null,
    })
  }

  // Integration intents have no list query yet, so an intent is still identified by its id.
  const promptRecordIntegrationResult = async () => {
    const values = await askForm({
      title: t("purchasing.ops.recordIntegrationResult", { defaultValue: "Record integration result" }),
      fields: [
        { id: "intentId", name: "intentId", label: t("purchasing.ops.prompt.intentId", { defaultValue: "Integration intent id" }), type: "number", required: true, min: 1 },
        { id: "status", name: "status", label: t("purchasing.ops.prompt.intentStatus", { defaultValue: "Status (e.g. succeeded, failed)" }), type: "text", required: true, defaultValue: "succeeded" },
        { id: "externalReference", name: "externalReference", label: t("purchasing.ops.prompt.externalRef", { defaultValue: "External reference (optional)" }), type: "text" },
      ],
    })
    const intentId = formText(values?.intentId)
    const status = formText(values?.status)
    if (intentId == null || status == null) return
    await recordPurchasingIntegrationResult.mutateAsync({
      intentId,
      params: {
        status,
        externalReference: formText(values?.externalReference) ?? null,
        lastError: status === "failed" ? "recorded via Ops" : null,
        metadata: null,
      },
    })
  }

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    const titleKey: Record<PurchasingCsvImportKind, string> = {
      order: "purchasing.csvImport.ordersTitle",
      orderLine: "purchasing.csvImport.orderLinesTitle",
      supplierInfo: "purchasing.csvImport.supplierInfoTitle",
    }
    return csvImportForm(t, t(titleKey[csvKind]))
  }, [csvKind, t])

  const vendors = useMemo(
    () => allContacts.filter((c) => c.isVendor || (c.supplierRank != null && Number(c.supplierRank) > 0)),
    [allContacts],
  )

  const productLabel = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of products) {
      m.set(
        String(p.id),
        String(p.displayName ?? p.name ?? p.defaultCode ?? p.code ?? p.id),
      )
    }
    return (id: string) => m.get(id) ?? `Product ${id}`
  }, [products])

  const vendorFieldOptions = useMemo(() => {
    if (contactsReferenceStatus) {
      return [{ value: "", label: `Contacts: ${contactsReferenceStatus}`, disabled: true }]
    }
    const fromApi = contactRowsToVendorSelectOptions(allContacts)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noVendors"), disabled: true }]
  }, [allContacts, contactsReferenceStatus, t])

  const departmentFieldOptions = useMemo(() => {
    const fromApi = departmentRowsToSelectOptions(departments as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noDepartments"), disabled: true }]
  }, [departments, t])

  const pricelistFieldOptions = useMemo(() => {
    if (pricelistsRead.state.status === "loading" || pricelistsRead.state.status === "denied" || pricelistsRead.state.status === "error") {
      const label = pricelistsRead.state.status === "loading"
        ? t("purchasing.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : pricelistsRead.state.status === "denied"
          ? t("purchasing.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("purchasing.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." })
      return [{ value: "", label, disabled: true }]
    }
    const currencyCodes = currencyCodeMap(currencies)
    const fromApi = pricelistRowsToSelectOptions(pricelists).map((option) => {
      const row = pricelists.find((candidate) => String(candidate.id) === option.value)
      const code = currencyCodes.get(String(row?.currencyId))
      return { ...option, label: code ? `${option.label} · ${code}` : option.label }
    })
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noPricelists"), disabled: true }]
  }, [pricelists, t, pricelistsRead.state.status, currencies])

  const warehouseSelectOptions = useMemo(() => {
    const fromApi = warehouseRowsToSelectOptions(warehouses as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noWarehouses", { defaultValue: "No warehouses" }), disabled: true }]
  }, [warehouses, t])

  const productFieldOptions = useMemo(() => {
    if (productsRead.state.status === "loading" || productsRead.state.status === "denied" || productsRead.state.status === "error") {
      const label = productsRead.state.status === "loading"
        ? t("purchasing.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : productsRead.state.status === "denied"
          ? t("purchasing.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("purchasing.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." })
      return [{ value: "", label, disabled: true }]
    }
    const fromApi = productRowsToSelectOptions(products)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noProducts"), disabled: true }]
  }, [products, t, productsRead.state.status])

  const {
    journalOptions: purchaseJournalFieldOptions,
    expenseOptions: expenseAccountFieldOptions,
    payableOptions: payableAccountFieldOptions,
  } = useMemo(
    () => billLookupOptions(t, accountJournals as Record<string, unknown>[], accountAccounts as Record<string, unknown>[]),
    [t, accountJournals, accountAccounts],
  )

  const uomFieldOptions = useMemo(() => {
    if (uomsRead.state.status === "loading" || uomsRead.state.status === "denied" || uomsRead.state.status === "error") {
      const label = uomsRead.state.status === "loading"
        ? t("purchasing.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : uomsRead.state.status === "denied"
          ? t("purchasing.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("purchasing.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." })
      return [{ value: "", label, disabled: true }]
    }
    const fromApi = uomRowsToSelectOptions(uoms)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noUoms"), disabled: true }]
  }, [uoms, t, uomsRead.state.status])

  const paymentTermFieldOptions = useMemo(() => {
    const fromApi = paymentTermRowsToSelectOptions(paymentTerms as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: "—" }]
  }, [paymentTerms])

  const draftPoOptions = useMemo(
    () => purchaseOrderRowsToSelectOptions(orders as Record<string, unknown>[], { draftOnly: true }),
    [orders],
  )

  const receiveLineOptions = useMemo(
    () => purchaseOrderLineRowsToReceiveOptions(lines as Record<string, unknown>[], productLabel),
    [lines, productLabel],
  )

  const invoiceLineOptions = useMemo(
    () => purchaseOrderLineRowsToInvoiceOptions(lines as Record<string, unknown>[], productLabel),
    [lines, productLabel],
  )

  const purchaseOrderFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPurchaseOrderForm(t), {
        partnerId: vendorFieldOptions,
        pricelistId: pricelistFieldOptions,
        paymentTermId: paymentTermFieldOptions,
      }),
    [t, vendorFieldOptions, pricelistFieldOptions, paymentTermFieldOptions],
  )

  const openCreatePurchaseOrder = useCallback(
    () =>
      setQuickActionForm({ form: purchaseOrderFormConfig, action: "createPurchaseOrder" }),
    [purchaseOrderFormConfig],
  )

  const vendorLabelById = useMemo(() => {
    // Any contact can be a PO partner, not only those flagged as vendors.
    const map = new Map<string, string>()
    for (const contact of [...(allContacts as Record<string, unknown>[]), ...(vendors as Record<string, unknown>[])]) {
      const label = contact.name ?? contact.displayName
      if (contact.id != null && label != null) map.set(String(contact.id), String(label))
    }
    return map
  }, [allContacts, vendors])

  const purchaseOrderRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = purchaseOrderStatusBadges(t)
    const linesConfig = purchaseOrderLinesTableConfig(t)
    const baseDetail = purchaseOrderDetailConfig(t)
    const detailConfig = {
      ...baseDetail,
      sections: baseDetail.sections.map((section) =>
        section.id === "vendor"
          ? {
              ...section,
              fields: section.fields.map((field) =>
                field.key === "partnerId"
                  ? {
                      ...field,
                      render: (_value: unknown, record: Record<string, unknown>) => {
                        const partnerId = record.partnerId ?? record.partner_id
                        if (partnerId == null) return "—"
                        return (
                          vendorLabelById.get(String(partnerId)) ?? `Vendor ${String(partnerId)}`
                        )
                      },
                    }
                  : field,
              ),
            }
          : section,
      ),
    }
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: "purchase_order",
      openHref: orderHref,
      discussion: {
        attachments: (record) => (
          <RecordDocumentAttachments
            organizationId={orgId}
            resModel="purchase_order"
            resId={BigInt(String(record.id))}
            title="Attachments"
          />
        ),
      },
      customTabs: [
        {
          id: "lines",
          label: t("purchasing.orderLines.title"),
          content: (record) => {
            const orderId = String(record.id ?? "")
            const orderLines = (lines as Record<string, unknown>[]).filter(
              (line) => String(line.orderId ?? line.order_id) === orderId,
            )
            return (
              <EntityView
                config={{
                  ...linesConfig,
                  title: "",
                  description: undefined,
                }}
                data={orderLines}
                useCard={false}
              />
            )
          },
        },
        {
          id: "handoffs",
          label: t("purchasing.handoffs.title"),
          content: (record) => (
            <div className="p-4" data-testid="purchase-order-handoffs">
              {receiptQuery.isError || billQuery.isError ? (
                <p role="alert">{t("purchasing.handoffs.error")}</p>
              ) : receiptQuery.isPending || billQuery.isPending ? (
                <p role="status">{t("purchasing.handoffs.loading")}</p>
              ) : (
                <OrderHandoffLinks
                  testIdPrefix="purchase-order-handoff"
                  emptyLabel={t("purchasing.handoffs.empty")}
                  pickingLabel={t("purchasing.handoffs.receipt")}
                  invoiceLabel={t("purchasing.handoffs.bill")}
                  handoffs={purchaseOrderHandoffs(
                    record,
                    { organizationId: orgId, companyId: operatingCompanyId },
                    stockPickings,
                    accountMoves,
                  )}
                />
              )}
            </div>
          ),
        },
      ],
    }
  }, [t, orderHref, lines, vendorLabelById, orgId, operatingCompanyId, stockPickings, accountMoves, receiptQuery.isError, receiptQuery.isPending, billQuery.isError, billQuery.isPending])

  const purchaseRequisitionFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPurchaseRequisitionForm(t), {
        vendorId: vendorFieldOptions,
        departmentId: departmentFieldOptions,
        productId: productFieldOptions,
        uomId: uomFieldOptions,
      }),
    [t, vendorFieldOptions, departmentFieldOptions, productFieldOptions, uomFieldOptions],
  )

  const editPurchaseOrderFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.editHeader(t, {
        orderOptions: draftPoOptions,
        vendorOptions: vendorFieldOptions,
        paymentTerms: paymentTerms as Record<string, unknown>[],
      }),
    [t, draftPoOptions, vendorFieldOptions, paymentTerms],
  )

  const addLineFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.addLine(t, {
        orderOptions: draftPoOptions,
        productOptions: productFieldOptions,
        uomOptions: uomFieldOptions,
      }),
    [t, draftPoOptions, productFieldOptions, uomFieldOptions],
  )

  const receiveLineFormConfig = useMemo(
    () => purchaseOrderFormConfigs.receive(t, { lineOptions: receiveLineOptions }),
    [t, receiveLineOptions],
  )

  const invoiceLineFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.invoiceLine(t, { lineOptions: invoiceLineOptions }),
    [t, invoiceLineOptions],
  )

  const editLineOptions = useMemo(
    () => purchaseOrderLineRowsToEditOptions(lines as Record<string, unknown>[], productLabel),
    [lines, productLabel],
  )

  const editLineFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.editLine(t, {
        lineOptions: editLineOptions,
        productOptions: productFieldOptions,
        uomOptions: uomFieldOptions,
      }),
    [t, editLineOptions, productFieldOptions, uomFieldOptions],
  )

  const currencyFieldOptions = useMemo(
    () => currencyOptionsFromRows(currencies),
    [currencies],
  )
  const defaultCurrencyId = currencyFieldOptions[0]?.value ?? ""
  const operationDialogOptions = useMemo(() => {
    const submittedBids = (rfqBids as EntityRow[]).filter(
      (row) => String(row.state ?? "").toLowerCase() === "submitted",
    )
    return {
      requisitions: (requisitions as EntityRow[]).filter(requisitionCanCreateRfq).map((row) => ({
        value: String(row.id ?? ""),
        label: String(row.name ?? row.origin ?? `Requisition ${String(row.id ?? "")}`),
      })),
      rfqs: (rfqs as EntityRow[])
        .filter((row) => !["awarded", "cancelled"].includes(String(row.state ?? "")))
        .map((row) => ({
          value: String(row.id ?? ""),
          label: String(row.name ?? `RFQ ${String(row.id ?? "")}`),
          currencyId: String(row.currencyId ?? row.currency_id ?? ""),
        })),
      rfqBids: submittedBids.map((row) => ({
        value: String(row.id ?? ""),
        rfqId: String(row.rfqId ?? row.rfq_id ?? ""),
        label: `Bid ${String(row.id ?? "")} · Vendor ${String(row.partnerId ?? row.partner_id ?? "")} · ${String(row.priceUnit ?? row.price_unit ?? "")}`,
      })),
      vendors: vendorFieldOptions.filter((option) => option.value !== ""),
      products: productFieldOptions.filter((option) => option.value !== ""),
      uoms: uomFieldOptions.filter((option) => option.value !== ""),
      purchaseOrders: (orders as EntityRow[]).map((row) => ({
        value: String(row.id ?? ""),
        label: String(row.name ?? `Purchase order ${String(row.id ?? "")}`),
      })),
      purchaseReturns: purchaseReturns.map((row) => ({
        value: String(row.id ?? ""),
        label: String(row.name ?? `Purchase return ${String(row.id ?? "")}`),
      })),
      journals: purchaseJournalFieldOptions.filter((option) => option.value !== ""),
      expenseAccounts: expenseAccountFieldOptions.filter((option) => option.value !== ""),
      payableAccounts: payableAccountFieldOptions.filter((option) => option.value !== ""),
    }
  }, [
      requisitions,
      rfqs,
      rfqBids,
      vendorFieldOptions,
      productFieldOptions,
      uomFieldOptions,
      orders,
      purchaseReturns,
      purchaseJournalFieldOptions,
      expenseAccountFieldOptions,
      payableAccountFieldOptions,
    ])

  const entityLabels = useMemo(
    () => ({
      partnerId: labelsFromOptions(vendorFieldOptions),
      vendorId: labelsFromOptions(vendorFieldOptions),
      productId: labelsFromOptions(productFieldOptions),
      currencyId: labelsFromOptions(currencyFieldOptions),
    }),
    [vendorFieldOptions, productFieldOptions, currencyFieldOptions],
  )

  const partnerBankFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newPartnerBankForm(t), {
          partnerId: vendorFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: defaultCurrencyId },
      ),
    [t, vendorFieldOptions, currencyFieldOptions, defaultCurrencyId],
  )

  const partnerBankEditOptions = useMemo(
    () => partnerBankRowsToSelectOptions(partnerBanks as Record<string, unknown>[]),
    [partnerBanks],
  )

  const editPartnerBankFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editPartnerBankForm(t), {
        bankId: partnerBankEditOptions,
      }),
    [t, partnerBankEditOptions],
  )

  const stockPickingFieldOptions = useMemo(() => {
    const fromApi = stockPickingRowsToSelectOptions(stockPickings as Record<string, unknown>[])
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("purchasing.forms.newLandedCost.fields.pickingPlaceholder"), disabled: true }]
  }, [stockPickings, t])

  const draftLandedCostOptions = useMemo(
    () => draftLandedCostRowsToSelectOptions(landedCosts as Record<string, unknown>[]),
    [landedCosts],
  )

  const supplierIntakeOptions = useMemo(
    () => supplierIntakeRowsToSelectOptions(supplierIntakes as Record<string, unknown>[]),
    [supplierIntakes],
  )

  const reviewableSupplierIntakeOptions = useMemo(
    () =>
      supplierIntakeRowsToSelectOptions(supplierIntakes as Record<string, unknown>[], {
        reviewableOnly: true,
      }),
    [supplierIntakes],
  )

  const landedCostFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newLandedCostForm(t), {
          pickingId: stockPickingFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: String(defaultCurrencyId) },
      ),
    [t, stockPickingFieldOptions, currencyFieldOptions, defaultCurrencyId],
  )

  const editLandedCostFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editLandedCostForm(t), {
        landedCostId: draftLandedCostOptions,
        currencyId: currencyFieldOptions,
      }),
    [t, draftLandedCostOptions, currencyFieldOptions],
  )

  const addLandedCostLineFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(addLandedCostLineForm(t), {
          landedCostId: draftLandedCostOptions,
          productId: productFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: String(defaultCurrencyId) },
      ),
    [t, draftLandedCostOptions, productFieldOptions, currencyFieldOptions, defaultCurrencyId],
  )

  const removeLandedCostLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(removeLandedCostLineForm(t), {
        lineId: landedCostLines.map((line) => ({
          value: String(line.id ?? ""),
          label: `#${String(line.id ?? "")} · LC ${String(line.landedCostId ?? "")} · ${typeof line.priceUnit === "number" && Number.isFinite(line.priceUnit) ? line.priceUnit.toLocaleString() : "—"}`,
        })),
      }),
    [t, landedCostLines],
  )

  const supplierIntakeFormConfig = useMemo(() => newSupplierIntakeForm(t), [t])

  const reviewSupplierIntakeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(reviewSupplierIntakeForm(t), {
        intakeId: reviewableSupplierIntakeOptions,
      }),
    [t, reviewableSupplierIntakeOptions],
  )

  const editSupplierIntakeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editSupplierIntakeForm(t), {
        intakeId: supplierIntakeOptions,
      }),
    [t, supplierIntakeOptions],
  )

  const ordersEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseOrdersTableConfig(t, { onEmptyAction: openCreatePurchaseOrder, recordHref: orderHref })
    const runtimeView = purchaseOrdersTableRuntime
    return {
      ...base,
      view: {
        ...runtimeView,
        emptyState: {
          ...runtimeView.emptyState,
          onAction: openCreatePurchaseOrder,
        },
        actions: [
          {
            id: "csv-purchase-orders",
            label: t("purchasing.csvImport.toolbarOrders"),
            permission: { resource: CSV_IMPORT_CONTRACTS.purchaseOrder.resource, action: "create" },
            onClick: () => setCsvKind("order"),
          },
          {
            id: "po-edit-header",
            label: t("purchasing.actions.editHeader", {
              defaultValue: "Edit header",
            }),
            requiresSelection: true,
            isApplicable: (rows) => rows.every(canEditPurchaseOrder),
            onClick: (rows) => {
              const first = rows[0]
              if (!first || !canEditPurchaseOrder(first)) return
              setQuickActionForm({
                form: mergeFieldDefaultValues(editPurchaseOrderFormConfig, purchaseOrderHeaderDefaults(first)),
                action: "updatePurchaseOrder",
              })
            },
          },
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActionsToEntityActions(purchasingWorkflow.orderActions, {
            ids: {
              "purchasing.order.send": "po-send",
              "purchasing.order.confirm": "po-confirm",
              "purchasing.order.cancel": "po-cancel",
            },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
          {
            id: "po-recalc",
            label: t("purchasing.actions.recalculateTotals"),
            requiresSelection: true,
            selection: "multiple",
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.recalculateTotals") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await computePoTotals.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-recalc-lines",
            label: t("purchasing.actions.recalculateLineTotals"),
            requiresSelection: true,
            selection: "multiple",
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.recalculateLineTotals") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await computePoLineTotals.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-refresh-receipt-status",
            label: t("purchasing.actions.refreshReceiptStatus"),
            requiresSelection: true,
            selection: "multiple",
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.refreshReceiptStatus") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await updatePoReceiptStatus.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-refresh-invoice-status",
            label: t("purchasing.actions.refreshInvoiceStatus"),
            requiresSelection: true,
            selection: "multiple",
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.refreshInvoiceStatus") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await updatePoInvoiceStatus.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-lock",
            label: t("purchasing.actions.lockSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.every(canLockPurchaseOrder),
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.lockSelected") }),
            onClick: async (rows) => {
              if (!rows.every(canLockPurchaseOrder)) return
              for (const r of rows) {
                await lockPurchaseOrder.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-unlock",
            label: t("purchasing.actions.unlockSelected"),
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.every(canUnlockPurchaseOrder),
            successMessage: t("common.actionCompleted", { action: t("purchasing.actions.unlockSelected") }),
            onClick: async (rows) => {
              if (!rows.every(canUnlockPurchaseOrder)) return
              for (const r of rows) {
                await unlockPurchaseOrder.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "po-create-bill",
            label: t("purchasing.actions.createBillsFromSelected"),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 && purchasingWorkflow.createBill.canPresent(rows[0] as EntityRow),
            onClick: (rows) => {
              if (rows.length !== 1) return
              if (!purchasingWorkflow.createBill.canPresent(rows[0] as EntityRow)) return
              const id = rows[0]?.id
              if (id == null) return
              setBillOrderId(BigInt(String(id)))
            },
          },
        ],
      },
    }
  }, [
    t,
    purchaseOrdersTableRuntime,
    orderHref,
    openCreatePurchaseOrder,
    editPurchaseOrderFormConfig,
    purchasingWorkflow.orderActions,
    purchasingWorkflow.createBill,
    computePoTotals,
    computePoLineTotals,
    updatePoReceiptStatus,
    updatePoInvoiceStatus,
    lockPurchaseOrder,
    unlockPurchaseOrder,
    updatePurchaseOrderLine,
  ])

  const linesEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseOrderLinesTableConfig(t)
    const view = base.view as EntityTableConfig
    const matchBadges = poLineMatchBadges(t)
    return {
      ...base,
      view: {
        ...view,
        columns: [
          { key: "orderId", label: t("purchasing.orderLines.columns.orderId"), layout: entityColumnLayouts.reference },
          { key: "productId", label: t("purchasing.orderLines.columns.productId"), layout: entityColumnLayouts.identity },
          {
            key: "productQty",
            label: t("purchasing.orderLines.columns.productQty"),
            type: "number",
            align: "right",
          },
          {
            key: "qtyReceived",
            label: t("purchasing.orderLines.columns.qtyReceived"),
            type: "number",
            align: "right",
          },
          {
            key: "qtyInvoiced",
            label: t("purchasing.orderLines.columns.qtyBilled"),
            type: "number",
            align: "right",
          },
          {
            key: "matchStatus",
            label: t("purchasing.orderLines.columns.matchStatus"),
            type: "badge",
            ...matchBadges,
            render: (value, row) => {
              const status = String(value ?? "") as PoLineMatchStatus
              const variant = (matchBadges.badgeVariants[status] ?? "secondary") as
                | "default"
                | "secondary"
                | "destructive"
                | "outline"
              const label = matchBadges.badgeLabels[status] ?? status
              const tooltip = poLineMatchTooltip(
                t,
                String(row.matchTooltip ?? `purchasing.orderLines.matchStatus.tooltips.${status}`),
              )
              return (
                <span
                  title={tooltip}
                  className={
                    status === "over_billed" || status === "over_received"
                      ? "inline-flex rounded-sm ring-1 ring-destructive/40"
                      : undefined
                  }
                >
                  <Badge variant={variant}>{label}</Badge>
                </span>
              )
            },
          },
          {
            key: "matchRecovery",
            label: t("purchasing.orderLines.recovery.title"),
            render: (_value, row) => {
              const order = (orders as EntityRow[]).find((o) => String(o.id) === String(row.orderId ?? row.order_id))
              const recovery = purchaseMatchRecovery(row, order)
              return (
                <div className="max-w-xs space-y-1" data-testid={`po-match-recovery-${String(row.id)}`}>
                  <p className="text-sm">{t(`purchasing.orderLines.recovery.${recovery.guidance}`)}</p>
                  {order ? <a className="text-sm font-medium text-primary underline-offset-4 hover:underline" href={purchaseOrderRecordHref(order)}>{t("purchasing.orderLines.recovery.reviewOrder")}</a> : null}
                </div>
              )
            },
          },
          {
            key: "qtyToInvoice",
            label: t("purchasing.orderLines.columns.qtyToInvoice"),
            type: "number",
            align: "right",
          },
          {
            key: "priceUnit",
            label: t("purchasing.orderLines.columns.priceUnit"),
            type: "currency",
            align: "right",
          },
          {
            key: "priceSubtotal",
            label: t("purchasing.orderLines.columns.priceSubtotal"),
            type: "currency",
            align: "right",
          },
          {
            key: "state",
            label: t("purchasing.orderLines.columns.state"),
            type: "badge",
            layout: entityColumnLayouts.status,
            ...purchaseOrderLineStatusBadges(t),
          },
          { key: "datePlanned", label: t("purchasing.orderLines.columns.datePlanned"), type: "date" },
        ],
        actions: [
          {
            id: "csv-purchase-order-lines",
            toolbarGroup: {
              id: "more-line-actions",
              label: t("common.moreActions", { defaultValue: "More actions" }),
            },
            label: t("purchasing.csvImport.toolbarOrderLines"),
            permission: { resource: CSV_IMPORT_CONTRACTS.purchaseOrderLine.resource, action: "create" },
            onClick: () => setCsvKind("orderLine"),
          },
          {
            id: "pol-add-form",
            label: t("purchasing.actions.addLineForm"),
            onClick: () =>
              setQuickActionForm({ form: addLineFormConfig, action: "addPurchaseOrderLine" }),
          },
          {
            id: "pol-edit-form",
            toolbarGroup: {
              id: "more-line-actions",
              label: t("common.moreActions", { defaultValue: "More actions" }),
            },
            label: t("purchasing.actions.editLineForm"),
            onClick: () =>
              setQuickActionForm({ form: editLineFormConfig, action: "updatePurchaseOrderLine" }),
          },
          {
            id: "pol-receive-form",
            label: t("purchasing.actions.receiveGoodsForm"),
            onClick: () =>
              setQuickActionForm({ form: receiveLineFormConfig, action: "receivePurchaseOrderLine" }),
          },
          {
            id: "pol-invoice-form",
            toolbarGroup: {
              id: "more-line-actions",
              label: t("common.moreActions", { defaultValue: "More actions" }),
            },
            label: t("purchasing.actions.invoiceQtyForm"),
            onClick: () =>
              setQuickActionForm({ form: invoiceLineFormConfig, action: "invoicePurchaseOrderLine" }),
          },
          {
            id: "pol-remove",
            label: t("common.delete"),
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.every((r) => purchaseOrderLineCanBeRemoved(r, orders as Record<string, unknown>[])),
            successMessage: t("common.actionCompleted", { action: t("common.delete") }),
            onClick: async (rows) => {
              for (const r of rows) {
                await removePurchaseOrderLine.mutateAsync(r.id as string | number | bigint)
              }
            },
          },
          {
            id: "pol-recover-match",
            label: t("purchasing.orderLines.recovery.receiveMissing"),
            requiresSelection: true,
            selection: "single",
            isApplicable: (rows) => rows.length === 1 && purchasingWorkflow.receiveLine.canPresent(rows[0] as EntityRow) && purchaseMatchRecovery(rows[0], (orders as EntityRow[]).find((o) => String(o.id) === String(rows[0].orderId ?? rows[0].order_id))).receiptQty != null,
            onClick: (rows) => {
              const selected = rows[0]
              // Re-read the current query row rather than the selection's older snapshot.
              const line = selected && (lines as EntityRow[]).find((l) => String(l.id) === String(selected.id))
              if (!line || !purchasingWorkflow.receiveLine.canPresent(line as EntityRow)) return
              const order = (orders as EntityRow[]).find((o) => String(o.id) === String(line.orderId ?? line.order_id))
              const recovery = purchaseMatchRecovery(line, order)
              if (recovery.receiptQty == null) return
              setQuickActionForm({
                form: mergeFieldDefaultValues({ ...receiveLineFormConfig, description: t("purchasing.orderLines.recovery.confirmReceipt") }, { lineId: String(line.id), qty: recovery.receiptQty }),
                action: "receivePurchaseOrderLine",
              })
            },
          },
          {
            id: "pol-receive-qty",
            label: t("purchasing.actions.receiveFullOpenQty"),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && purchasingWorkflow.receiveLine.canPresent(rows[0] as EntityRow),
            onClick: async (rows) => {
              const first = rows[0] as EntityRow | undefined
              const receiveLine = purchasingWorkflow.receiveLine
              if (!first || !receiveLine.canPresent(first) || !receiveLine.prepare) return
              await receiveLine.execute(receiveLine.prepare(first), { navigateToNext: true }).catch(() => undefined)
            },
          },
          {
            id: "pol-resolve-receipt",
            label: t("purchasing.actions.resolveReceipt"),
            requiresSelection: true,
            selection: "single",
            isApplicable: (rows) =>
              rows.length === 1 &&
              purchasingWorkflow.canResolveReceipt(String(rows[0].id)),
            onClick: async (rows) => {
              if (rows[0]) {
                await purchasingWorkflow
                  .resolveReceipt(String(rows[0].id))
                  .catch(() => undefined)
              }
            },
          },
        ],
      },
    }
  }, [
    t,
    addLineFormConfig,
    editLineFormConfig,
    receiveLineFormConfig,
    invoiceLineFormConfig,
    removePurchaseOrderLine,
    orders,
    lines,
    purchasingWorkflow.receiveLine,
    purchasingWorkflow.canResolveReceipt,
    purchasingWorkflow.resolveReceipt,
  ])

  const requisitionsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseRequisitionsTableConfig(t)
    const view = base.view as EntityTableConfig
    const workflowActions = workflowActionsToEntityActions(purchasingWorkflow.requisitionActions, {
      ids: {
        "purchasing.requisition.submit": "req-submit",
        "purchasing.requisition.approve": "req-approve",
        "purchasing.requisition.convert": "req-convert-po",
        "purchasing.requisition.close": "req-close",
        "purchasing.requisition.cancel": "req-cancel",
      },
      confirmation: WORKFLOW_CONFIRMATION(t),
    }).map((action) =>
      action.id === "req-approve"
        ? {
            ...action,
            isApplicable: (rows: EntityRow[]) =>
              rows.length > 0 && rows.every((row) => requisitionCanApprove(row, identity)),
          }
        : action,
    )
    return {
      ...base,
      view: {
        ...view,
        actions: [
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActions,
          {
            id: "req-add-line",
            label: t("purchasing.requisition.addLine.title", { defaultValue: "Add requisition line" }),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && rows.every((r) => requisitionCanAddLine(r)),
            onClick: async (rows) => {
              const first = rows[0]
              if (!first) return
              await promptAddRequisitionLine(String(first.id))
            },
          },
          {
            id: "req-create-rfq",
            label: t("purchasing.actions.createRfq", {
              defaultValue: "Create RFQ",
            }),
            requiresSelection: true,
            isApplicable: (rows) => rows.every((r) => requisitionCanCreateRfq(r)),
            onClick: async (rows) => {
              const first = rows[0]
              if (!first) return
              await openCreateRfqFromRequisition(String(first.id)).catch(
                (e: unknown) => {
                  toast.error(e instanceof Error ? e.message : String(e))
                },
              )
            },
          },
        ],
      },
    }
  }, [t, identity, purchasingWorkflow.requisitionActions, openCreateRfqFromRequisition, promptAddRequisitionLine])

  const landedCostsEntityConfig = useMemo((): EntityViewConfig => {
    const view: EntityTableConfig = {
      mode: "table",
      rowKey: "id",
      searchable: true,
      searchPlaceholder: t("purchasing.landedCosts.searchPlaceholder"),
      searchKeys: ["name", "description"],
      columns: [
        { key: "description", label: t("purchasing.landedCosts.columns.name"), layout: entityColumnLayouts.identity },
        { key: "state", label: t("purchasing.landedCosts.columns.state"), layout: entityColumnLayouts.status },
        { key: "amountTotal", label: t("purchasing.landedCosts.columns.amountTotal"), type: "currency", align: "right" },
        { key: "vendorBillId", label: t("purchasing.landedCosts.columns.vendorBillId"), layout: entityColumnLayouts.reference },
      ],
      emptyMessage: t("purchasing.landedCosts.emptyMessage"),
      actions: [
        {
          id: "lc-manage-lines",
          label: t("purchasing.actions.manageLandedCostLines"),
          requiresSelection: true,
          onClick: (rows) => {
            const first = rows[0]
            if (!first) return
            setLandedCostDetailRow(first)
          },
        },
        {
          id: "lc-add-line-form",
          toolbarGroup: {
            id: "manage-landed-costs",
            label: t("common.moreActions", { defaultValue: "More actions" }),
          },
          label: t("purchasing.actions.addLandedCostLineForm"),
          onClick: () =>
            setQuickActionForm({ form: addLandedCostLineFormConfig, action: "addLandedCostLine" }),
        },
        {
          id: "lc-remove-line-form",
          toolbarGroup: {
            id: "manage-landed-costs",
            label: t("common.moreActions", { defaultValue: "More actions" }),
          },
          label: t("purchasing.actions.removeLandedCostLineForm"),
          onClick: () =>
            setQuickActionForm({ form: removeLandedCostLineFormConfig, action: "removeLandedCostLine" }),
        },
        {
          id: "lc-edit-form",
          toolbarGroup: {
            id: "manage-landed-costs",
            label: t("common.moreActions", { defaultValue: "More actions" }),
          },
          label: t("purchasing.actions.editLandedCostForm"),
          onClick: () =>
            setQuickActionForm({ form: editLandedCostFormConfig, action: "updateLandedCost" }),
        },
        // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
        ...workflowActionsToEntityActions(purchasingWorkflow.landedCostActions, {
          ids: {
            "purchasing.landed-cost.compute": "lc-compute",
            "purchasing.landed-cost.post": "lc-post",
            "purchasing.landed-cost.apply": "lc-apply",
            "purchasing.landed-cost.cancel": "lc-cancel",
          },
          confirmation: WORKFLOW_CONFIRMATION(t),
        }),
        {
          id: "lc-delete",
          label: t("common.delete"),
          requiresSelection: true,
          selection: "multiple",
          variant: "destructive",
          isApplicable: (rows) => rows.some(isLandedCostDraft),
          successMessage: t("common.actionCompleted", { action: t("common.delete") }),
          onClick: async (rows) => {
            for (const r of rows) {
              if (isLandedCostDraft(r)) {
                await deleteLandedCost.mutateAsync(r.id as string | number | bigint)
              }
            }
          },
        },
      ],
    }
    return {
      id: "landed-costs-table",
      title: t("purchasing.landedCosts.title"),
      description: t("purchasing.landedCosts.description"),
      view,
    }
  }, [
    t,
    addLandedCostLineFormConfig,
    removeLandedCostLineFormConfig,
    editLandedCostFormConfig,
    purchasingWorkflow.landedCostActions,
    deleteLandedCost,
  ])

  const rfqBidsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseRfqBidsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          ...workflowActionsToEntityActions([purchasingWorkflow.awardBid], {
            ids: { "purchasing.rfq.award": "rfq-award-bid" },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
        ],
      },
    }
  }, [t, purchasingWorkflow.awardBid])

  const purchaseReturnsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseReturnsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          ...workflowActionsToEntityActions(purchasingWorkflow.purchaseReturnActions, {
            ids: { "purchasing.return.confirm": "purchase-return-confirm" },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
          {
            id: "purchase-return-vendor-credit",
            label: t("purchasing.ops.createVendorCredit", { defaultValue: "Create vendor credit" }),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 && purchasingWorkflow.createVendorCredit.canPresent(rows[0]),
            onClick: (rows) => {
              const row = rows[0]
              if (!row) return
              setOperationDialogRequest({
                kind: "create-vendor-credit",
                purchaseReturnId: String(row.id ?? ""),
              })
            },
          },
        ],
      },
    }
  }, [t, purchasingWorkflow.purchaseReturnActions, purchasingWorkflow.createVendorCredit])

  const supplierIntakesEntityConfig = useMemo((): EntityViewConfig => {
    const view: EntityTableConfig = {
      mode: "table",
      rowKey: "id",
      searchable: true,
      searchPlaceholder: t("purchasing.supplierIntakes.searchPlaceholder"),
      searchKeys: ["companyName", "email", "contactName", "notes"],
      columns: [
        { key: "companyName", label: t("purchasing.supplierIntakes.columns.companyName"), layout: entityColumnLayouts.identity },
        { key: "contactName", label: t("purchasing.supplierIntakes.columns.contactName"), layout: entityColumnLayouts.identity },
        { key: "state", label: t("purchasing.supplierIntakes.columns.state"), layout: entityColumnLayouts.status },
        { key: "email", label: t("purchasing.supplierIntakes.columns.email"), layout: entityColumnLayouts.identity },
      ],
      emptyMessage: t("purchasing.supplierIntakes.emptyMessage"),
      actions: [
        {
          id: "si-review-form",
          toolbarGroup: {
            id: "manage-supplier-intakes",
            label: t("common.moreActions", { defaultValue: "More actions" }),
          },
          label: t("purchasing.actions.reviewSupplierIntakeForm"),
          onClick: () =>
            setQuickActionForm({ form: reviewSupplierIntakeFormConfig, action: "reviewSupplierIntake" }),
        },
        {
          id: "si-edit-form",
          toolbarGroup: {
            id: "manage-supplier-intakes",
            label: t("common.moreActions", { defaultValue: "More actions" }),
          },
          label: t("purchasing.actions.editSupplierIntakeForm"),
          onClick: () =>
            setQuickActionForm({ form: editSupplierIntakeFormConfig, action: "updateSupplierIntake" }),
        },
        ...workflowActionsToEntityActions(
          purchasingWorkflow.supplierIntakeActions.filter(
            (action) =>
              action.id !== "purchasing.supplier-intake.reject" &&
              action.id !== "purchasing.supplier-intake.hold" &&
              action.id !== "purchasing.supplier-intake.approve",
          ),
          {
          ids: {
            "purchasing.supplier-intake.approve": "si-approve",
          },
          confirmation: WORKFLOW_CONFIRMATION(t),
          },
        ),
        {
          id: "si-approve",
          label: t("purchasing.actions.approveSelected"),
          requiresSelection: true,
          isApplicable: (rows) => rows.length === 1 &&
            purchasingWorkflow.supplierIntakeActions.some((action) =>
              action.id === "purchasing.supplier-intake.approve" && action.canPresent(rows[0])),
          onClick: (rows) => {
            const row = rows[0]
            if (!row) return
            setOperationDialogRequest({
              kind: "approve-supplier-intake",
              intakeId: String(row.id),
              intakeLabel: String(row.companyName ?? row.id),
            })
          },
        },
        ...(["hold", "reject"] as const).map((kind) => {
          const action = purchasingWorkflow.supplierIntakeActions.find(
            (candidate) => candidate.id === `purchasing.supplier-intake.${kind}`,
          )
          return {
            id: `si-${kind}`,
            label: action?.label ?? kind,
            requiresSelection: true,
            variant: kind === "reject" ? ("destructive" as const) : undefined,
            isApplicable: (rows: EntityRow[]) =>
              rows.length === 1 && action != null && action.canPresent(rows[0]),
            onClick: (rows: EntityRow[]) => {
              const row = rows[0]
              if (!row) return
              setIntakeReasonError(null)
              setIntakeReasonRequest({ kind, row })
            },
          }
        }),
        {
          id: "si-delete",
          label: t("common.delete"),
          requiresSelection: true,
          selection: "multiple",
          variant: "destructive",
          isApplicable: (rows) => rows.every(isIntakeOpen),
          successMessage: t("common.actionCompleted", { action: t("common.delete") }),
          onClick: async (rows) => {
            if (!rows.every(isIntakeOpen)) return
            for (const r of rows) {
              await deleteSupplierIntake.mutateAsync(r.id as string | number | bigint)
            }
          },
        },
      ],
    }
    return {
      id: "supplier-intakes-table",
      title: t("purchasing.supplierIntakes.title"),
      description: t("purchasing.supplierIntakes.description"),
      view,
    }
  }, [
    t,
    reviewSupplierIntakeFormConfig,
    editSupplierIntakeFormConfig,
    purchasingWorkflow.supplierIntakeActions,
    deleteSupplierIntake,
  ])

  const liveSections = useMemo(() => {
    const now = new Date()
    const { startMs, endMs } = timeRangeToMs(dashboardTimeRange, now)
    const previousRange = previousPeriodMs(dashboardTimeRange, now)
    const scope = { organizationId: orgId, companyId: operatingCompanyId }
    const review = purchasingReviewCounts({
      orders: { rows: orders, state: ordersRead.state },
      toApprove: { rows: ordersToApprove, state: ordersToApproveRead.state },
      partialReceipt: { rows: ordersPartialReceipt, state: ordersPartialReceiptRead.state },
      overBilled: { rows: linesOverBilled, state: linesOverBilledRead.state },
    }, scope, { startMs, endMs }, previousRange, now.getTime())
    const financial = purchasingFinancialSummary(orders, currencyCodeMap(currencies), scope, { startMs, endMs }, previousRange,
      financialLocale, { orders: ordersRead.state, currencies: moduleQueryState(currenciesQuery) })
    const vendorLabel = (id: string) => vendorLabelById.get(id) ?? (id
      ? t("purchasing.dashboard.exactVendor", { defaultValue: "Vendor #{{id}}", id })
      : t("purchasing.dashboard.vendorUnavailable", { defaultValue: "Vendor unavailable" }))

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                {
                  label: t("purchasing.dashboard.openPOs"),
                  value: review.open?.toString() ?? "—",
                  change: review.change,
                  icon: "FileText",
                },
                {
                  label: t("purchasing.dashboard.confirmedOrderValue", { defaultValue: "Confirmed order value" }),
                  value: financial.value,
                  change: financial.change,
                  icon: "DollarSign",
                },
                { label: t("purchasing.dashboard.pendingReceipt"), value: review.pendingReceipt?.toString() ?? "—", icon: "Truck" },
                { label: t("purchasing.dashboard.awaitingApproval"), value: review.toApprove?.toString() ?? "—", icon: "Clock" },
                {
                  label: t("purchasing.dashboard.partialReceipt", {
                    defaultValue: "Partial receipt",
                  }),
                  value: review.partialReceipt?.toString() ?? "—",
                  icon: "Package",
                },
                {
                  label: t("purchasing.dashboard.overBilled", {
                    defaultValue: "Over-billed lines",
                  }),
                  value: review.overBilled?.toString() ?? "—",
                  icon: "AlertTriangle",
                },
                {
                  label: t("purchasing.dashboard.receivedOrNotDue", {
                    defaultValue: "Received or not yet due",
                  }),
                  value: review.receivedOrNotDue == null ? "—" : `${review.receivedOrNotDue}%`,
                  icon: "Gauge",
                },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            create_purchase_order: () =>
              setQuickActionForm({ form: purchaseOrderFormConfig, action: "createPurchaseOrder" }),
            create_requisition: () =>
              setQuickActionForm({ form: purchaseRequisitionFormConfig, action: "createPurchaseRequisition" }),
            receive_goods: () =>
              setQuickActionForm({ form: receiveLineFormConfig, action: "receivePurchaseOrderLine" }),
            view_vendors: () => setActiveTab("vendors"),
            create_purchase_blanket_order: () => {
              void openBlanketOrderCreate().catch((e: unknown) => {
                toast.error(e instanceof Error ? e.message : String(e))
              })
            },
            create_purchase_contract: () => {
              void openPurchasingConfiguration("contract")
            },
            create_purchasing_integration_intent: () => {
              void openPurchasingConfiguration("integrationIntent")
            },
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
            },
          }
        }
        if (w.id === "pur-by-vendor") {
          return { ...w, type: "table" as const,
            title: t("purchasing.dashboard.vendorValueByCurrency", { defaultValue: "Confirmed order value by vendor and currency" }),
            data: { columns: [{ key: "vendor", label: t("purchasing.dashboard.vendor", { defaultValue: "Vendor" }) },
              { key: "currency", label: t("purchasing.dashboard.currency", { defaultValue: "Currency" }) },
              { key: "value", label: t("purchasing.dashboard.orderValue", { defaultValue: "Order value" }), align: "right" as const }],
            rows: financial.status === "ready" && financial.vendorsStatus === "ready" ? financial.vendors.map((vendor) => ({ vendor: vendorLabel(vendor.vendorId), currency: vendor.currency, value: vendor.value }))
              : [{ vendor: t("common.recordsUnavailable"), currency: "—", value: "—" }] } }
        }
        if (w.id === "pur-po-table") {
          const dateLabel = (date: Date | null) => date ? new Intl.DateTimeFormat(financialLocale, { month: "short", day: "numeric", year: "numeric" }).format(date) : "—"
          const openRows = financial.status === "ready" ? financial.openOrders.map((order) => ({ po: order.name, vendor: vendorLabel(order.vendorId),
            amount: order.value, ordered: dateLabel(order.ordered), expected: dateLabel(order.expected), status: purchaseOrderLabels.label(order.state, t) }))
            : [{ po: t("common.recordsUnavailable"), vendor: "—", amount: "—", ordered: "—", expected: "—", status: "—" }]
          return { ...w, data: { ...(w.data as Record<string, unknown>), rows: openRows } }
        }
        return w
          })
  }, [
    orders,
    ordersToApprove,
    ordersPartialReceipt,
    linesOverBilled,
    lines,
    moduleConfig,
    t,
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    receiveLineFormConfig,
    setActiveTab,
    openBlanketOrderCreate,
    openPurchasingConfiguration,
    dashboardTimeRange,
    orgId,
    operatingCompanyId,
    ordersRead.state,
    ordersToApproveRead.state,
    ordersPartialReceiptRead.state,
    linesOverBilledRead.state,
    currencies,
    currenciesQuery,
    financialLocale,
    vendorLabelById,
  ])

  const vendorInsights = useMemo(() => {
    if (operatingCompanyId <= 0n || !permissionsReady || !["purchase_order", "purchase_order_line"].every((key) => checkPermission(key, "read").allowed)) {
      return []
    }
    return [createPageContentSection({
      id: "purchasing-vendor-performance",
      title: t("operationalWorkspaces.purchasing.title"),
      shortcut: t("operationalWorkspaces.purchasing.shortcut", { defaultValue: "Vendor performance" }),
      content: (
        <VendorPerformancePanel
          key={String(orgId) + "/" + String(operatingCompanyId)}
          scope={{ organizationId: orgId, companyId: operatingCompanyId }}
          vendors={vendorLabelById}
          products={new Map(products.map((row) => [String(row.id), String(row.displayName ?? row.name ?? row.id)]))}
          units={new Map(uoms.map((row) => [String(row.id), String(row.name ?? row.id)]))}
          currencies={currencyCodeMap(currencies)}
        />
      ),
    })]
  }, [permissionsReady, checkPermission, t, orgId, operatingCompanyId, vendorLabelById, products, uoms, currencies])

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: [
          ...withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
            if (tab.type === "dashboard") {
              return { ...tab, insightSections: [...(tab.insightSections ?? []), ...vendorInsights] }
            }
            if (tab.id === "orders" && tab.type === "entity") {
              return {
                ...tab,
                insightSections: [...(tab.insightSections ?? []), ...vendorInsights],
                entityConfig: ordersEntityConfig,
                createForm: purchaseOrderFormConfig,
                recordSheet: purchaseOrderRecordSheet,
              }
            }
            if (tab.id === "lines" && tab.type === "entity") {
              return { ...tab, entityConfig: linesEntityConfig }
            }
            if (tab.id === "requisitions" && tab.type === "entity") {
              return { ...tab, entityConfig: requisitionsEntityConfig, createForm: purchaseRequisitionFormConfig }
            }
            if (tab.id === "vendors" && tab.type === "entity" && tab.entityConfig) {
              const base = tab.entityConfig
              const view = base.view as EntityTableConfig
              return {
                ...tab,
                entityConfig: {
                  ...base,
                  view: {
                    ...view,
                    rowSelectionToggleOnClick: false,
                    actions: [
                      {
                        id: "csv-supplier-info",
                        label: t("purchasing.csvImport.toolbarSupplierInfo"),
                        permission: { resource: CSV_IMPORT_CONTRACTS.supplierInfo.resource, action: "create" },
                        onClick: () => setCsvKind("supplierInfo"),
                      },
                      ...(view.actions ?? []),
                    ],
                  },
                },
              }
            }
            if (tab.id === "partner-banks" && tab.type === "entity" && tab.entityConfig) {
              const base = tab.entityConfig
              const view = base.view as EntityTableConfig
              return {
                ...tab,
                createForm: partnerBankFormConfig,
                entityConfig: {
                  ...base,
                  view: {
                    ...view,
                    actions: [
                      {
                        id: "pb-edit-form",
                        label: t("purchasing.partnerBanks.editForm"),
                        onClick: () =>
                          setQuickActionForm({
                            form: editPartnerBankFormConfig,
                            action: "updatePartnerBank",
                          }),
                      },
                      {
                        id: "pb-delete",
                        label: t("common.delete"),
                        requiresSelection: true,
                        selection: "multiple",
                        variant: "destructive",
                        successMessage: t("common.actionCompleted", { action: t("common.delete") }),
                        confirm: {
                          title: t("common.delete"),
                          description: (rows: Record<string, unknown>[]) => t("purchasing.partnerBanks.deleteConfirm", { count: rows.length }),
                          confirmLabel: t("common.confirm"),
                          cancelLabel: t("common.cancel"),
                        },
                        onClick: async (rows: Record<string, unknown>[]) => {
                          for (const r of rows) {
                            await deletePartnerBank.mutateAsync(r.id as string | number | bigint)
                          }
                        },
                      },
                      ...(view.actions ?? []),
                    ],
                  },
                },
              }
            }
            return tab
          }),
          {
            id: "discrepancies",
            label: t("purchasing.discrepancies.title", { defaultValue: "Discrepancies" }),
            type: "custom" as const,
            customContent: <PurchaseDiscrepancyPanel
              scope={{ organizationId: orgId, companyId: operatingCompanyId }}
              partialQueue={ordersPartialReceipt} overBilledQueue={linesOverBilled} orders={orders} lines={lines}
              pickings={stockPickings} bills={accountMoves}
              states={{ partial: ordersPartialReceiptRead.state, overBilled: linesOverBilledRead.state,
                orders: ordersRead.state, lines: linesRead.state,
                receipts: moduleQueryState(receiptQuery), bills: moduleQueryState(billQuery) }} />,
          },
          {
            id: "blanket-orders",
            label: t("purchasing.blanketOrders.tab", { defaultValue: "Blanket Orders" }),
            type: "custom" as const,
            customContent: (
              <PurchasingBlanketWorkspace
                blanketOrders={blanketOrders as Record<string, unknown>[]}
                blanketLines={blanketOrderLines as Record<string, unknown>[]}
                blanketReleases={blanketReleases as Record<string, unknown>[]}
                vendors={vendors as Record<string, unknown>[]}
                products={products as Record<string, unknown>[]}
                uoms={uoms as Record<string, unknown>[]}
                currencies={currencies as Record<string, unknown>[]}
                createBlanket={(params) => createPurchaseBlanketOrder.mutateAsync(params)}
                releaseBlanket={releaseBlanket}
                onOpenPurchaseOrder={openPurchaseOrder}
              />
            ),
          },
          {
            id: "rfqs",
            label: t("purchasing.rfqs.title"),
            type: "entity",
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: "create-rfq" })}
                data-testid="module-create-purchasing-rfqs"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t("purchasing.actions.createRfq", { defaultValue: "Create RFQ" })}
              </Button>
            ),
            entityConfig: purchaseRfqsTableConfig(t),
          },
          {
            id: "rfq-bids",
            label: t("purchasing.rfqBids.title"),
            type: "entity",
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: "add-rfq-bid" })}
                data-testid="module-create-purchasing-rfq-bids"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t("purchasing.ops.addRfqBid", { defaultValue: "Add RFQ bid" })}
              </Button>
            ),
            entityConfig: rfqBidsEntityConfig,
          },
          {
            id: "purchase-returns",
            label: t("purchasing.purchaseReturns.title", { defaultValue: "Purchase returns" }),
            type: "entity",
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: "create-purchase-return" })}
                data-testid="module-create-purchasing-purchase-returns"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t("purchasing.ops.createPurchaseReturn", { defaultValue: "Create purchase return" })}
              </Button>
            ),
            entityConfig: purchaseReturnsEntityConfig,
          },
          {
            id: "landed-costs",
            label: t("purchasing.landedCosts.title"),
            type: "entity",
            entityConfig: landedCostsEntityConfig,
            createForm: landedCostFormConfig,
            createLabel: t("purchasing.actions.newLandedCost", { defaultValue: "Create landed cost" }),
            createAction: "createLandedCost",
          },
          {
            id: "supplier-intakes",
            label: t("purchasing.supplierIntakes.title"),
            type: "entity",
            entityConfig: supplierIntakesEntityConfig,
            createForm: supplierIntakeFormConfig,
            createLabel: t("purchasing.actions.newSupplierIntake", { defaultValue: "Submit supplier intake" }),
            createAction: "submitSupplierIntake",
          },
        ],
      }) as ModuleConfig,
    [
      moduleConfig,
      liveSections,
      purchaseOrderFormConfig,
      purchaseRequisitionFormConfig,
      ordersEntityConfig,
      vendorInsights,
      purchaseOrderRecordSheet,
      linesEntityConfig,
      requisitionsEntityConfig,
      landedCostsEntityConfig,
      rfqBidsEntityConfig,
      purchaseReturnsEntityConfig,
      supplierIntakesEntityConfig,
      landedCostFormConfig,
      supplierIntakeFormConfig,
      partnerBankFormConfig,
      blanketOrders,
      blanketOrderLines,
      blanketReleases,
      vendors,
      products,
      uoms,
      currencies,
      orgId,
      operatingCompanyId,
      ordersPartialReceipt,
      linesOverBilled,
      orders,
      lines,
      stockPickings,
      accountMoves,
      ordersPartialReceiptRead.state,
      linesOverBilledRead.state,
      ordersRead.state,
      linesRead.state,
      receiptQuery,
      billQuery,
      createPurchaseBlanketOrder,
      editPartnerBankFormConfig,
      deletePartnerBank,
      t,
    ],
  )

  const enrichedLines = useMemo(
    () =>
      (lines as Record<string, unknown>[]).map((line) => {
        const order = (orders as EntityRow[]).find((o) => String(o.id) === String(line.orderId ?? line.order_id))
        const match = purchaseMatchRecovery(line, order)
        return {
          ...line,
          state: purchaseOrderLineState.id(line.state) ?? "",
          matchStatus: match.status,
          matchTooltip: `purchasing.orderLines.matchStatus.tooltips.${match.status}${match.variance !== 0 ? `:var=${match.variance.toFixed(4)}` : ""}`,
        }
      }),
    [lines, orders],
  )

  const enrichedOrders = useMemo(
    () =>
      (orders as Record<string, unknown>[]).map((order) => {
        const dropship = isDropshipPo(order)
        const saleOrderId = (() => {
          const metaRaw = order.metadata
          if (typeof metaRaw === "string" && metaRaw.trim()) {
            try {
              const parsed = JSON.parse(metaRaw) as Record<string, unknown>
              if (parsed.sale_order_id != null) return String(parsed.sale_order_id)
            } catch {
              /* ignore */
            }
          }
          const origin = String(order.origin ?? "")
          const m = origin.match(/^dropship:SO\/(.+)$/i)
          return m?.[1] ?? null
        })()
        return {
          ...order,
          state: purchaseOrderState.id(order.state) ?? "",
          invoiceStatus: purchaseInvoiceStatus.id(order.invoiceStatus ?? order.invoice_status) ?? "",
          fulfillmentLabel: dropship ? "Dropship" : "Standard",
          dropshipSaleOrderRef: saleOrderId,
          originDisplay:
            dropship && saleOrderId
              ? `${String(order.origin ?? "dropship")} → SO ${saleOrderId}`
              : String(order.origin ?? ""),
        }
      }),
    [orders],
  )

  const data = useMemo(
    () => ({
      orders: enrichedOrders,
      lines: enrichedLines,
      requisitions: requisitions.map((row) => ({ ...row, state: purchaseRequisitionState.id(row.state) ?? "" })),
      vendors: vendors as unknown as Record<string, unknown>[],
      rfqs: rfqs as unknown as EntityRow[],
      "rfq-bids": rfqBids as unknown as EntityRow[],
      "purchase-returns": purchaseReturns,
      "landed-costs": landedCosts as unknown as Record<string, unknown>[],
      "supplier-intakes": supplierIntakes as unknown as Record<string, unknown>[],
      "partner-banks": partnerBanks as unknown as Record<string, unknown>[],
    }),
    [enrichedOrders, enrichedLines, requisitions, vendors, rfqs, rfqBids, purchaseReturns, landedCosts, supplierIntakes, partnerBanks],
  )

  const kpiStrips = useMemo<Record<string, { tiles: KpiTileDef[]; loading?: boolean }>>(
    () => ({
      orders: {
        tiles: purchaseOrderKpis(enrichedOrders as Record<string, unknown>[], {
          t,
          now: new Date(),
          locale: financialLocale,
          currencyCodeById: currencyCodeMap(currencies),
        }),
        loading: ordersLoading,
      },
    }),
    [enrichedOrders, currencies, ordersLoading, t, financialLocale],
  )

  const dataState = {
    dashboard: mergeModuleStates([
      ordersRead.state, ordersToApproveRead.state, ordersPartialReceiptRead.state, linesOverBilledRead.state, linesRead.state, moduleQueryState(currenciesQuery),
    ]),
    orders: ordersRead.state,
    lines: linesRead.state,
    requisitions: requisitionsRead.state,
    vendors: contactsRead.state,
    rfqs: rfqsRead.state,
    "rfq-bids": rfqBidsRead.state,
    "purchase-returns": purchaseReturnsRead.state,
    "landed-costs": mergeModuleStates([landedCostsRead.state, landedCostLinesRead.state]),
    "supplier-intakes": supplierIntakesRead.state,
    "partner-banks": partnerBanksRead.state,
  }
  type PurchasingTab = keyof typeof dataState
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as PurchasingTab])
  const actionTabs: Record<string, PurchasingTab> = {
    updatePurchaseOrder: "orders", createPurchaseOrder: "orders", createPurchaseRequisition: "requisitions",
    addPurchaseOrderLine: "lines", updatePurchaseOrderLine: "lines", receivePurchaseOrderLine: "lines",
    invoicePurchaseOrderLine: "lines", createPartnerBank: "partner-banks", updatePartnerBank: "partner-banks",
    createLandedCost: "landed-costs", updateLandedCost: "landed-costs", addLandedCostLine: "landed-costs",
    removeLandedCostLine: "landed-costs", submitSupplierIntake: "supplier-intakes",
    reviewSupplierIntake: "supplier-intakes", updateSupplierIntake: "supplier-intakes",
  }
  const csvTabs: Record<PurchasingCsvImportKind, PurchasingTab> = { order: "orders", orderLine: "lines", supplierInfo: "vendors" }
  const operationTab = (request: PurchasingOperationDialogRequest): PurchasingTab =>
    request.kind === "create-purchase-return" || request.kind === "create-vendor-credit" ? "purchase-returns"
      : request.kind === "create-rfq" ? "rfqs" : "rfq-bids"
  const historyReady = permissionsReady !== false && !!currentUser && checkPermission("purchase_requisition", "create").allowed &&
    String(activeCompanyId) === String(operatingCompanyId) && String(sessionOrganizationId) === String(orgId) &&
    [requisitionsRead, productsRead, uomsRead].every(read => read.state.status === "ready")
  const stockHistory = useStockHistory(
    { module: "purchasing", organizationId: orgId, companyId: operatingCompanyId, actor: identity },
    historyReady, quickActionForm?.history, requisitionsQuery.refetch,
  )
  const requisitionDraft = quickActionForm?.history
  const applyApprovedDefaults = useMemo(() => requisitionDraft
    ? (base: FormConfig) => requisitionReportForm(base, requisitionDraft)
    : undefined, [requisitionDraft])
  const quickActionUsable = stockHistory.usable && (quickActionForm == null || tabUsable(actionTabs[quickActionForm.action]))
  const csvSourceState = csvKind == null ? undefined : dataState[csvTabs[csvKind]]
  const operationUsable = operationDialogRequest == null || tabUsable(operationTab(operationDialogRequest))
  const ordersUsable = tabUsable("orders")
  const landedCostsUsable = tabUsable("landed-costs")
  const intakesUsable = tabUsable("supplier-intakes")
  // Chatter and prompted row commands act on the active tab's rows.
  const activeTabUsable = tabUsable(activeTab)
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
  }, [quickActionUsable, operationUsable, ordersUsable, landedCostsUsable, intakesUsable, activeTabUsable, cancelForm])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    const invalidInput = () => new Error(t("purchasing.forms.refinement.invalidInput", { defaultValue: "Check the required choices and entered values. Your entries have been retained." }))
    if (!tabUsable(actionTabs[action])) throw new Error("Required data is unavailable. Refresh and try again.")
    if (action === "updatePurchaseOrder") {
      const args = toUpdatePurchaseOrderHeaderArgs(formData)
      if (args == null) throw invalidInput()
      await updatePurchaseOrder.mutateAsync(args)
    } else if (action === "createPurchaseOrder") {
      if ([contactsRead.state, pricelistsRead.state].some((state) => state.status !== "ready")) throw new Error(t("purchasing.forms.refinement.requiredChoicesUnavailable", { defaultValue: "Required choices are not available. Wait for loading to finish or refresh to try again. Your entries have been retained." }))
      const params = toCreatePurchaseOrderParams(
        formData,
        pricelists as Array<{ id: unknown; currencyId?: unknown }>,
      )
      if (params == null) throw new Error(t("purchasing.forms.refinement.requiredOrderContext", { defaultValue: "Choose a vendor and an available price list with a currency, then check the expected delivery date. Your entries have been retained." }))
      await createPurchaseOrder.mutateAsync(params)
    } else if (action === "createPurchaseRequisition") {
      const params = toCreatePurchaseRequisitionParams(formData)
      if (params.lines.length === 0) throw invalidInput()
      await createPurchaseRequisition.mutateAsync(params)
    } else if (action === "addPurchaseOrderLine") {
      const params = toAddPurchaseOrderLineParams(formData)
      const orderId = formData.orderId
      if (params == null || orderId === "" || orderId == null) throw new Error(t("purchasing.forms.refinement.requiredLineContext", { defaultValue: "Choose the order, product and unit of measure, then check quantity and unit cost. Your entries have been retained." }))
      await addPurchaseOrderLine.mutateAsync({
        orderId: orderId as string | number | bigint,
        params,
      })
    } else if (action === "updatePurchaseOrderLine") {
      const lineId = formData.lineId
      const params = toUpdatePurchaseOrderLineParams(formData)
      if (params == null || lineId === "" || lineId == null) throw new Error(t("purchasing.forms.refinement.requiredLineContext", { defaultValue: "Choose the order, product and unit of measure, then check quantity and unit cost. Your entries have been retained." }))
      await updatePurchaseOrderLine.mutateAsync({
        lineId: lineId as string | number | bigint,
        params,
      })
    } else if (action === "receivePurchaseOrderLine") {
      const input = toReceiveLineInput(toReceivePoLineArgs(formData))
      if (input == null) throw new Error(t("purchasing.forms.refinement.requiredReceiptContext", { defaultValue: "Choose a purchase line and enter a positive quantity. Check the lot or serial reference if supplied. Your entries have been retained." }))
      await purchasingWorkflow.receiveLine.execute(input, { navigateToNext: true })
    } else if (action === "invoicePurchaseOrderLine") {
      const args = toInvoicePoLineArgs(formData)
      if (args == null) throw new Error(t("purchasing.forms.refinement.requiredInvoiceContext", { defaultValue: "Choose a received purchase line and enter a positive invoiced quantity. Your entries have been retained." }))
      await invoicePurchaseOrderLine.mutateAsync(args)
    } else if (action === "createPartnerBank") {
      const bankParams = toCreatePartnerBankParams(formData)
      if (!bankParams) throw invalidInput()
      await createPartnerBank.mutateAsync(bankParams)
    } else if (action === "updatePartnerBank") {
      const u = toUpdatePartnerBankParams(formData)
      if (!u) throw invalidInput()
      await updatePartnerBank.mutateAsync(u)
    } else if (action === "createLandedCost") {
      const params = toCreateLandedCostParams(formData)
      if (!params) throw invalidInput()
      await createLandedCost.mutateAsync(params)
    } else if (action === "updateLandedCost") {
      const landedCostId = formData.landedCostId
      if (landedCostId === "" || landedCostId == null) throw invalidInput()
      const params = toUpdateLandedCostParams(formData)
      if (!params) throw invalidInput()
      await updateLandedCost.mutateAsync({
        landedCostId: landedCostId as string | number | bigint,
        params,
      })
    } else if (action === "addLandedCostLine") {
      const landedCostId = formData.landedCostId
      if (landedCostId === "" || landedCostId == null) throw invalidInput()
      const params = toAddLandedCostLineParams(formData)
      if (!params) throw invalidInput()
      await addLandedCostLine.mutateAsync({
        landedCostId: landedCostId as string | number | bigint,
        params,
      })
    } else if (action === "removeLandedCostLine") {
      const lineId = formData.lineId
      if (lineId === "" || lineId == null) throw invalidInput()
      const line = landedCostLines.find((row) => String(row.id) === String(lineId))
      const landedCostId = line?.landedCostId
      if (landedCostId == null || String(landedCostId) === "") throw invalidInput()
      await removeLandedCostLine.mutateAsync({
        landedCostId: landedCostId as string | number | bigint,
        lineId: lineId as string | number | bigint,
      })
    } else if (action === "submitSupplierIntake") {
      const companyName = formData.companyName
      const contactName = formData.contactName
      const email = formData.email
      if (!companyName || !contactName || !email) throw invalidInput()
      await submitSupplierIntake.mutateAsync({
        companyName: String(companyName),
        contactName: String(contactName),
        email: String(email),
        phone: optionalFormString(formData.phone),
        website: optionalFormString(formData.website),
        industry: optionalFormString(formData.industry),
        notes: optionalFormString(formData.notes),
        productCategories: [],
        qualityCertificates: [],
        documents: [],
      })
    } else if (action === "reviewSupplierIntake") {
      const intakeId = formData.intakeId
      if (intakeId === "" || intakeId == null) throw invalidInput()
      await purchasingWorkflow.reviewIntake.execute({
        intakeId: String(intakeId),
        notes: optionalFormString(formData.reviewerNotes),
      })
    } else if (action === "updateSupplierIntake") {
      const intakeId = formData.intakeId
      if (intakeId === "" || intakeId == null) throw invalidInput()
      const params: Record<string, unknown> = {}
      const companyName = optionalFormString(formData.companyName)
      if (companyName != null) params.companyName = companyName
      const contactName = optionalFormString(formData.contactName)
      if (contactName != null) params.contactName = contactName
      const email = optionalFormString(formData.email)
      if (email != null) params.email = email
      const phone = optionalFormString(formData.phone)
      if (phone != null) params.phone = phone
      const notes = optionalFormString(formData.notes)
      if (notes != null) params.notes = notes
      if (Object.keys(params).length === 0) throw invalidInput()
      await updateSupplierIntake.mutateAsync({
        intakeId: intakeId as string | number | bigint,
        params,
      })
    } else {
      throw new Error(t("purchasing.forms.refinement.unsupportedAction"))
    }
  }

  const isFormMutationPending =
    createPurchaseOrder.isPending ||
    updatePurchaseOrder.isPending ||
    createPurchaseRequisition.isPending ||
    purchasingWorkflow.isPending ||
    addPurchaseOrderLine.isPending ||
    removePurchaseOrderLine.isPending ||
    invoicePurchaseOrderLine.isPending ||
    computePoTotals.isPending ||
    computePoLineTotals.isPending ||
    createLandedCost.isPending ||
    updateLandedCost.isPending ||
    deleteLandedCost.isPending ||
    addLandedCostLine.isPending ||
    removeLandedCostLine.isPending ||
    submitSupplierIntake.isPending ||
    updateSupplierIntake.isPending ||
    deleteSupplierIntake.isPending ||
    lockPurchaseOrder.isPending ||
    unlockPurchaseOrder.isPending ||
    updatePurchaseOrderLine.isPending ||
    csvImports.importPurchaseOrder.isPending ||
    csvImports.importPurchaseOrderLine.isPending ||
    csvImports.importSupplierInfo.isPending ||
    createPartnerBank.isPending ||
    updatePartnerBank.isPending ||
    deletePartnerBank.isPending ||
    updatePoReceiptStatus.isPending ||
    updatePoInvoiceStatus.isPending

  const defaultQuickForm = purchaseOrderFormConfig

  const openLandedCostLineForm = useCallback(
    (action: "addLandedCostLine" | "removeLandedCostLine", landedCostId?: string) => {
      if (action === "addLandedCostLine") {
        const form =
          landedCostId != null
            ? mergeFieldDefaultValues(addLandedCostLineFormConfig, { landedCostId })
            : addLandedCostLineFormConfig
        setLandedCostDetailRow(null)
        setQuickActionForm({ form, action })
        return
      }
      const linesForCost =
        landedCostId != null
          ? landedCostLines.filter((line) => String(line.landedCostId ?? "") === landedCostId)
          : landedCostLines
      const form = mergeSelectOptionsForFields(removeLandedCostLineForm(t), {
        lineId: linesForCost.map((line) => ({
          value: String(line.id ?? ""),
          label: `#${String(line.id ?? "")} · ${typeof line.priceUnit === "number" && Number.isFinite(line.priceUnit) ? line.priceUnit.toLocaleString() : "—"}`,
        })),
      })
      setLandedCostDetailRow(null)
      setQuickActionForm({ form, action })
    },
    [addLandedCostLineFormConfig, landedCostLines, removeLandedCostLineForm, t],
  )

  const detailState = landedCostState.id(landedCostDetailRow?.state)
  const landedCostDetailLines = useMemo(() => {
    if (landedCostDetailRow == null) return []
    const costId = String(landedCostDetailRow.id ?? "")
    return landedCostLines.filter((line) => String(line.landedCostId ?? "") === costId)
  }, [landedCostDetailRow, landedCostLines])

  // RFQs, returns, blanket orders and supplier configuration get their own
  // tab instead of a toolbar above the module header.
  // Built each render: the action handlers below are not memoized.
  const configWithOperations = {
        ...config,
        tabs: [
          ...config.tabs,
          {
            id: "operations",
            label: t("purchasing.operationsTab", { defaultValue: "Operations" }),
            type: "custom" as const,
            description: t("purchasing.operationsTabDescription", {
              defaultValue: "RFQs, returns, blanket orders and supplier configuration",
            }),
            customContent: (
          <PurchasingOpsSod
            orders={enrichedOrders}
            ordersToApprove={
              ordersToApprove.length > 0
                ? (ordersToApprove as Record<string, unknown>[])
                : undefined
            }
            onCreatePurchaseRfq={() => openCreateRfqFromRequisition()}
            onAddPurchaseRfqBid={openAddRfqBid}
            onAwardPurchaseRfqBid={openAwardRfqBid}
            onCreatePurchaseReturn={openCreatePurchaseReturn}
            onConfirmPurchaseReturn={openPurchaseReturns}
            onCreateVendorCreditFromReturn={openVendorCreditFromReturn}
            onCreateBlanketOrder={openBlanketOrderCreate}
            onReleaseBlanketToPo={openBlanketRelease}
            onCreatePurchaseContract={() => openPurchasingConfiguration("contract")}
            onUpsertVendorScorecard={() => openPurchasingConfiguration("scorecard")}
            onSetVendorRiskFlag={() => openPurchasingConfiguration("riskFlag")}
            onCreateConsignmentAgreement={() => openPurchasingConfiguration("consignment")}
            onSetApprovalDelegate={() => openPurchasingConfiguration("approvalDelegate")}
            onSetCommodityPriceIndex={() => openPurchasingConfiguration("commodityIndex")}
            onCreateIntegrationIntent={() => openPurchasingConfiguration("integrationIntent")}
            onRecordIntegrationResult={promptRecordIntegrationResult}
          >
            <>
              <PurchasingBlanketWorkspace
                embedded
                actionRequest={blanketActionRequest}
                blanketOrders={blanketOrders as EntityRow[]}
                blanketLines={blanketOrderLines as EntityRow[]}
                blanketReleases={blanketReleases as EntityRow[]}
                vendors={vendors as EntityRow[]}
                products={products as EntityRow[]}
                uoms={uoms as EntityRow[]}
                currencies={currencies as EntityRow[]}
                createBlanket={(params) => createPurchaseBlanketOrder.mutateAsync(params)}
                releaseBlanket={releaseBlanket}
                onOpenPurchaseOrder={openPurchaseOrder}
              />
              <PurchasingConfigurationWorkspace
                organizationId={organizationId}
                embedded
                actionRequest={configurationActionRequest}
                vendors={vendors as EntityRow[]}
                products={products as EntityRow[]}
                warehouses={warehouses as EntityRow[]}
                purchaseOrders={orders as EntityRow[]}
                onCreateContract={(params) => createPurchaseContract.mutateAsync(params)}
                onUpsertScorecard={(params) => upsertVendorScorecard.mutateAsync(params)}
                onSetRiskFlag={(params) => setVendorRiskFlag.mutateAsync(params)}
                onSetApprovalDelegate={(params) => setPurchaseApprovalDelegate.mutateAsync(params)}
                onSetCommodityIndex={(params) => setCommodityPriceIndex.mutateAsync(params)}
                onCreateConsignment={(params) => createConsignmentAgreement.mutateAsync(params)}
                onCreateIntegrationIntent={(params) => createPurchasingIntegrationIntent.mutateAsync(params)}
              />
            </>
          </PurchasingOpsSod>
            ),
          },
        ],
  } as ModuleConfig

  return (
    <EntityLabelsProvider value={entityLabels}>
      {activeTabUsable && formDialog}
      {historyReady && <WhatsAppHandoff
        modules={["purchasing"]}
        onUseLabel={t("purchasing.historyDraft.begin", { defaultValue: "Prepare purchase request" })}
        onUse={(item) => {
          const history = stockHistory.open(item)
          if (history) setQuickActionForm({
            form: purchaseRequisitionFormConfig, action: "createPurchaseRequisition", history,
          })
        }}
      />}
      {contactsReferenceStatus && (
        <p
          role="status"
          className="mb-3 rounded-lg border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground"
        >
          Contacts reference data: {contactsReferenceStatus}. Supplier selection requires CRM contact read access; existing purchasing records remain available.
        </p>
      )}
      <ModuleWorkView
        organizationId={organizationId}
        assistantFormBlocked={quickActionForm !== null || billOrderId !== null || operationDialogRequest !== null || configurationActionRequest !== null || intakeReasonRequest !== null || blanketActionRequest !== null || chatterTarget !== null}
        config={configWithOperations}
        dashboardCompositionOwned
        dashboardContent={<CompanyModuleInsights input={{ module: "purchasing", organizationId, companyId: operatingCompanyId, records: { rows: orders, state: ordersRead.state }, currencies: { rows: currencies, state: moduleQueryState(currenciesQuery) } }} sections={liveSections} />}
        data={data}
        dataLoading={{ orders: ordersLoading }}
        dataState={dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        isPending={isFormMutationPending}
        runtimeForms={{
          organizationId,
          roleId: runtimeRoleId,
        }}
        onRowClick={(tabId, row) => {
          const target = chatterTargetFromRow("purchasing", tabId, row)
          if (target) setChatterTarget(target)
        }}
      />
      <PurchasingOperationDialogs
        request={operationUsable ? operationDialogRequest : null}
        defaultCurrencyId={defaultCurrencyId ? BigInt(defaultCurrencyId) : null}
        options={operationDialogOptions}
        t={t}
        onDismiss={() => setOperationDialogRequest(null)}
        onApproveSupplierIntake={async (input) => {
          const action = purchasingWorkflow.supplierIntakeActions.find(
            (candidate) => candidate.id === "purchasing.supplier-intake.approve",
          )
          if (!action) throw new Error("Supplier approval is unavailable")
          await action.execute(input)
        }}
        onCreateRfq={(params) => createPurchaseRfq.mutateAsync(params)}
        onAddRfqBid={(params) => addPurchaseRfqBid.mutateAsync(params)}
        onAwardRfqBid={(input) =>
          purchasingWorkflow.awardBid.execute(input, { navigateToNext: true })
        }
        onCreatePurchaseReturn={(params) => createPurchaseReturn.mutateAsync(params)}
        onCreateVendorCredit={(input) =>
          purchasingWorkflow.createVendorCredit.execute(input, { navigateToNext: true })
        }
      />
      {intakeReasonRequest && intakesUsable ? (
        <PurchasingIntakeReasonDialog
          kind={intakeReasonRequest.kind}
          open
          pending={purchasingWorkflow.isPending}
          error={intakeReasonError}
          intakeLabel={String(
            intakeReasonRequest.row.companyName ?? intakeReasonRequest.row.name ?? intakeReasonRequest.row.id ?? "",
          )}
          onOpenChange={(open) => {
            if (!open) {
              setIntakeReasonRequest(null)
              setIntakeReasonError(null)
            }
          }}
          onSubmit={async (reason) => {
            const action = purchasingWorkflow.supplierIntakeActions.find(
              (candidate) =>
                candidate.id === `purchasing.supplier-intake.${intakeReasonRequest.kind}`,
            )
            if (!action) return
            setIntakeReasonError(null)
            try {
              await action.execute({
                intakeId: String(intakeReasonRequest.row.id ?? ""),
                reason,
              })
              setIntakeReasonRequest(null)
            } catch (error) {
              setIntakeReasonError(error instanceof Error ? error.message : String(error))
            }
          }}
        />
      ) : null}
      {chatterTarget && activeTabUsable ? (
        <>
          <RecordChatterDialog
            key={`${chatterTarget.resModel}-${chatterTarget.resId.toString()}`}
            open
            onOpenChange={(open) => {
              if (!open) setChatterTarget(null)
            }}
            organizationId={organizationId}
            resModel={chatterTarget.resModel}
            resId={chatterTarget.resId}
            recordTitle={chatterTarget.recordTitle}
          />
          <div className="mx-4 mb-4 max-w-3xl">
            <RecordDocumentAttachments
              organizationId={orgId}
              resModel={chatterTarget.resModel}
              resId={chatterTarget.resId}
              title={`Attachments — ${chatterTarget.recordTitle ?? chatterTarget.resModel}`}
            />
          </div>
        </>
      ) : null}
      <RuntimeFormModal
        key={quickActionForm?.history?.reference ?? formModalKey}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        staticConfig={quickActionForm?.form ?? defaultQuickForm}
        moduleId="purchasing"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        isPending={isFormMutationPending}
        draft={quickActionForm?.history ? false : undefined}
        showSubmitSuccessToast={quickActionForm?.history ? false : undefined}
        transformConfig={applyApprovedDefaults}
        onSubmit={async (formData) => {
          if (quickActionForm?.history) {
            const values = requisitionReportValues(purchaseRequisitionFormConfig, quickActionForm.history, formData)
            if (!values) throw new Error(t("purchasing.historyDraft.invalid", {
              defaultValue: "Choose an available product and unit, then enter a positive quantity.",
            }))
            await stockHistory.save(quickActionForm.history, () => handleFormSubmit("dashboard", quickActionForm.action, values))
            setQuickActionForm(null)
          } else if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={csvKind === "order" ? "purchase_order" : csvKind === "orderLine" ? "purchase_order_line" : "product_supplier_info"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={CSV_IMPORT_CONTRACTS[csvKind === "order" ? "purchaseOrder" : csvKind === "orderLine" ? "purchaseOrderLine" : "supplierInfo"]}
          templateFileName={`purchasing-${csvKind}-import-template.csv`}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === "order") await csvImports.importPurchaseOrder.mutateAsync(text)
            else if (csvKind === "orderLine") await csvImports.importPurchaseOrderLine.mutateAsync(text)
            else await csvImports.importSupplierInfo.mutateAsync(text)
          }}
        />
      ) : null}
      {billOrder && ordersUsable ? (
        <CreateBillFromPurchaseOrderDialog
          order={billOrder}
          organizationId={organizationId}
          workflow={purchasingWorkflow}
          onClose={() => setBillOrderId(null)}
        />
      ) : null}
      <Dialog open={landedCostDetailRow != null && landedCostsUsable} onOpenChange={(open) => !open && setLandedCostDetailRow(null)}>
        <ErpModalContent size="record">
          <ErpModalHeader>
            <DialogTitle>{t("purchasing.landedCostDetail.title")}</DialogTitle>
          </ErpModalHeader>
          {landedCostDetailRow ? (
            <ErpModalBody spacing="compact">
              <p>{formatEntityReference(landedCostDetailRow.id, { label: entityScalarText(landedCostDetailRow.description) })}</p>
              <p>
                {t("purchasing.landedCostDetail.state")}: {detailState ? landedCostLabels.label(detailState, t) : "—"}
              </p>
              <p>
                {t("purchasing.landedCostDetail.amountTotal")}:{" "}
                {typeof landedCostDetailRow.amountTotal === "number" && Number.isFinite(landedCostDetailRow.amountTotal) ? landedCostDetailRow.amountTotal.toLocaleString() : "—"}
              </p>
              {landedCostDetailLines.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium">{t("purchasing.landedCostDetail.lines")}</p>
                  <ul className="space-y-1 text-muted-foreground">
                    {landedCostDetailLines.map((line) => (
                      <li key={String(line.id ?? "")} className="flex items-baseline justify-between gap-3 px-3.5 py-2">
                        <span className="min-w-0 truncate text-foreground">
                          {formatEntityReference(line.id)} · {formatEntityReference(line.productId, { formatId: productLabel })}
                        </span>
                        <span className="shrink-0 font-medium tabular-nums text-foreground">
                          {typeof line.priceUnit === "number" && Number.isFinite(line.priceUnit)
                            ? line.priceUnit.toLocaleString(financialLocale)
                            : "—"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-muted-foreground">{t("purchasing.landedCostDetail.noLines")}</p>
              )}
            </ErpModalBody>
          ) : null}
          <ErpModalFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openLandedCostLineForm("removeLandedCostLine")}
            >
              {t("purchasing.landedCostDetail.removeLine")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                openLandedCostLineForm("addLandedCostLine", String(landedCostDetailRow?.id ?? ""))
              }
            >
              {t("purchasing.landedCostDetail.addLine")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => openLandedCostLineForm("removeLandedCostLine")}
            >
              {t("purchasing.landedCostDetail.removeLine")}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </EntityLabelsProvider>
  )
}
