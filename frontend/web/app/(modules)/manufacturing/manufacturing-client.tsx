"use client"
import { useSavedImportActions } from "@/lib/use-saved-import-actions"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { WorkcenterBacklogPanel } from "./workcenter-backlog-panel"
import { ProductionDemandPanel } from "./production-demand-panel"
import { useErpSession } from "@lumiere/erp-session"
import { useWarehouseChoice } from "@/lib/use-warehouse-choice"
import { withFormChoiceSetup } from "@lumiere/ui/lib/form-choice-setup"

import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { canUseModuleData, mergeModuleStates, moduleCollection, moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { manufacturingResultLinks, type ManufacturingResultLink } from "@/lib/manufacturing-result-links"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { commitRecordListFor } from "@lumiere/ui/lib/record-list-context"
import { listRouteFromQuery } from "@/lib/record-list-route"
import type { QueryResourceState } from "@lumiere/api-client"
import { useModuleTab } from "@/hooks/use-module-tab"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import {
  ModuleView,
  useRBAC,
  FormModal,
  CsvImportModal,
  CSV_IMPORT_CONTRACTS,
  newManufacturingOrderForm,
  newBomForm,
  newWorkcenterForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  manufacturingCsvImportForm,
  manufacturingOrdersWithBoard,
} from "@lumiere/ui"
import type { ManufacturingCsvImportKind } from "@lumiere/ui"
import type { EntityRow, EntitySurfacePermission, EntityViewConfig, FormConfig, ModuleConfig } from "@lumiere/ui"
import type { Product, StockPicking, StockQuant } from "@lumiere/stdb/types"
import { manufacturingModuleConfig } from "@/lib/module-dashboard-configs"
import { useManufacturingModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useMrpProductions,
  useMrpBoms,
  useMrpBomLines,
  useMrpBomByproducts,
  useMrpWorkorders,
  useMrpWorkcenters,
  useMrpRoutingWorkcenters,
  useQualityChecks,
  useManufacturingMutations,
} from "@lumiere/query-hooks/hooks/manufacturing"
import type {
  MrpBom,
  MrpBomLine,
  MrpProduction,
  MrpRoutingWorkcenter,
  MrpWorkcenter,
  MrpWorkorder,
} from "@lumiere/query-hooks/hooks/manufacturing"
import Link from "next/link"
import { manufacturingOrderState, manufacturingWorkorderState } from "@lumiere/erp-shared/state-registry"
import { manufacturingOrderLabels } from "@lumiere/i18n/state-labels"
import {
  productionPlanningState,
  manufacturingCompletionTrend,
  manufacturingOrderDate,
  manufacturingOrderHref,
  manufacturingOrderRecordHref,
  manufacturingRowClickTarget,
  producedPercent,
} from "./manufacturing-order"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { availabilitySourceState, useAvailabilitySource } from "../inventory/use-availability-source"
import { canPreviewBomQuantity } from "./bom-quantity-preview"
import { ManufacturingRowDialog } from "./manufacturing-row-dialog"
import { createBomComponentsField } from "./bom-components-field"
import { ManufacturingActionResult } from "./manufacturing-action-result"
import { ManufacturingCostSettings } from "./manufacturing-cost-settings"
import { bomComponentOptions, withManufacturingLiveCreateForm } from "./manufacturing-live-create-forms"
import { useMrpWorkcenterCostRates } from "@lumiere/query-hooks/hooks/manufacturing-costs"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import {
  toCreateBomParams,
  toCreateMrpProductionParams,
  toCreateWorkcenterParams,
} from "@lumiere/erp-shared/manufacturing-create-params"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import {
  useProducts,
  useStockQuants,
  useStockPickings,
  useStockLocations,
  useUoms,
} from "@lumiere/query-hooks/hooks/inventory"
import { useIotDevices } from "@lumiere/query-hooks/hooks/iot"
import type { IoTDevice } from "@lumiere/query-hooks/hooks/iot"
import {
  productRowsToSelectOptions,
  pickingTypeOptionsFromTransfers,
  locationOptionsFromQuantsAndTransfers,
  mrpBomRowsToSelectOptions,
} from "@/lib/form-lookup"
import { recordOptions, withLinkedPickers } from "@/lib/linked-options"

interface ManufacturingClientProps {
  initialProductions?: MrpProduction[]
  initialBoms?: MrpBom[]
  initialBomLines?: MrpBomLine[]
  initialWorkorders?: MrpWorkorder[]
  initialWorkcenters?: MrpWorkcenter[]
  initialRoutingOperations?: MrpRoutingWorkcenter[]
  initialIotDevicesState?: QueryResourceState<IoTDevice>
  initialProducts?: Product[]
  initialStockPickings?: StockPicking[]
  initialStockQuants?: StockQuant[]
  organizationId?: number
}

type ManufacturingClientLoadedProps = Omit<ManufacturingClientProps, "organizationId"> & {
  organizationId: number
}

export function ManufacturingClient(props: ManufacturingClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <ManufacturingClientLoaded {...props} organizationId={props.organizationId} />
}

function ManufacturingClientLoaded({
  initialProductions,
  initialBoms,
  initialBomLines,
  initialWorkorders,
  initialWorkcenters,
  initialRoutingOperations,
  initialIotDevicesState,
  initialProducts,
  initialStockPickings,
  initialStockQuants,
  organizationId,
}: ManufacturingClientLoadedProps) {
  useManufacturingModuleSubscription()
  const { t, i18n } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const ordersListHref = moduleTabHref("manufacturing", "orders")
  const ordersReturnHref = listRouteFromQuery(ordersListHref, searchParams.toString())
  const ordersListReturn = ordersReturnHref === ordersListHref ? undefined : ordersReturnHref
  const orderPageHref = useCallback(
    (order: EntityRow) => manufacturingOrderRecordHref(order, ordersListReturn),
    [ordersListReturn],
  )
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const savedImport = useSavedImportActions(organizationId, operatingCompanyId)
  const hasActiveCompany = operatingCompanyId > 0n
  const { checkPermission, permissionsReady } = useRBAC()
  const { activeCompanyReady } = useErpSession()
  const canPlan = (...resources: string[]) => permissionsReady === true && activeCompanyReady && hasActiveCompany &&
    ["mrp_production", ...resources].every((resource) => checkPermission(resource, "read").allowed)
  const canCheckDemand = canPlan("mrp_bom", "mrp_bom_line", "stock_quant", "product", "uom")
  const canCheckBacklog = canPlan("mrp_workorder", "mrp_workcenter")
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string } | null>(null)
  const [rowPick, setRowPick] = useState<{ tabId: string; row: EntityRow } | null>(null)
  const [resultLinks, setResultLinks] = useState<ManufacturingResultLink[]>([])
  const [csvKind, setCsvKind] = useState<ManufacturingCsvImportKind | null>(null)
  useEffect(() => {
    setResultLinks([])
    setRowPick(null)
    setQuickActionForm(null)
    setCsvKind(null)
  }, [orgId, operatingCompanyId])
  // activeTab is now URL-synced via useModuleTab below (after moduleConfig is defined)

  const productionsRead = moduleCollection(useMrpProductions(orgId, initialProductions))
  const productions = useMemo(() => productionsRead.rows.filter((row) =>
    parseStrictU64(row.companyId) === operatingCompanyId &&
    parseStrictU64(row.organizationId) === orgId,
  ), [productionsRead.rows, operatingCompanyId, orgId])
  const bomsQuery = useMrpBoms(orgId, initialBoms)
  const bomsRead = moduleCollection(bomsQuery)
  const boms = bomsRead.rows
  const previewBom = rowPick?.tabId === "boms" && activeCompanyReady === true && hasActiveCompany &&
    canPreviewBomQuantity(permissionsReady, checkPermission) && bomsRead.state.status === "ready" &&
    !bomsQuery.isFetching && !bomsQuery.isPaused
  const bomScope = { organizationId: orgId, companyId: operatingCompanyId }
  const bomSource = useAvailabilitySource("mrp-boms", bomScope, previewBom)
  const bomPreviewSource = previewBom && availabilitySourceState([bomSource]).status === "ready" &&
    !bomSource.isStale && bomSource.data
    ? { ...bomScope, boms, verifiedBoms: bomSource.data.rows, locale: formattingLocale(i18n.language) }
    : undefined
  const bomLinesRead = moduleCollection(useMrpBomLines(orgId, initialBomLines))
  const bomLines = bomLinesRead.rows
  const byproductsQuery = useMrpBomByproducts(orgId)
  const byproductsState = moduleQueryState(byproductsQuery)
  const byproducts = canUseModuleData(byproductsState) ? byproductsQuery.data ?? [] : []
  const costRatesQuery = useMrpWorkcenterCostRates(orgId)
  const costRatesState = moduleQueryState(costRatesQuery)
  const costRates = canUseModuleData(costRatesState) ? costRatesQuery.data ?? [] : []
  const workordersRead = moduleCollection(useMrpWorkorders(orgId, initialWorkorders))
  const workorders = useMemo(() => workordersRead.rows.filter((row) =>
    parseStrictU64(row.companyId) === operatingCompanyId &&
    parseStrictU64(row.organizationId) === orgId,
  ), [workordersRead.rows, operatingCompanyId, orgId])
  const workcentersRead = moduleCollection(useMrpWorkcenters(orgId, initialWorkcenters))
  const workcenters = useMemo(() => workcentersRead.rows.filter((row) =>
    parseStrictU64(row.companyId) === operatingCompanyId &&
    parseStrictU64(row.organizationId) === orgId,
  ), [workcentersRead.rows, operatingCompanyId, orgId])
  const routingOperationsRead = moduleCollection(useMrpRoutingWorkcenters(orgId, initialRoutingOperations))
  const routingOperations = routingOperationsRead.rows
  const iotDevicesQuery = useIotDevices(
    orgId,
    initialIotDevicesState?.status === "ready" || initialIotDevicesState?.status === "empty"
      ? initialIotDevicesState.rows
      : undefined,
  )
  const { data: iotDevices = [] } = iotDevicesQuery
  const iotReferenceStatus = iotDevicesQuery.status === "success"
    ? undefined
    : initialIotDevicesState?.status === "denied"
      ? "Access denied"
      : iotDevicesQuery.status === "error" || initialIotDevicesState?.status === "unavailable"
        ? "Unavailable"
        : "Loading"
  const qualityChecksRead = moduleCollection(useQualityChecks(orgId))
  const qualityChecks = qualityChecksRead.rows
  const { data: products = [] } = useProducts(orgId, initialProducts);
  const { data: stockLocations = [] } = useStockLocations(orgId, undefined, rowPick !== null)
  const { data: uoms = [] } = useUoms(orgId, undefined, rowPick !== null)
  const { options: warehouseFieldOptions, help: warehouseChoiceHelp } = useWarehouseChoice(orgId, operatingCompanyId);
  const { data: transfers = [] } = useStockPickings(
    orgId,
    initialStockPickings,
  );
  const { data: stockQuants = [] } = useStockQuants(orgId, initialStockQuants);

  const m = useManufacturingMutations(orgId, operatingCompanyId)

  const moduleConfig = useMemo(() => manufacturingModuleConfig(t), [t])
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    moduleConfig.tabs.map((tab) => tab.id),
  )

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    return manufacturingCsvImportForm(t, csvKind)
  }, [csvKind, t])

  const addCsvToolbar = (
    ec: EntityViewConfig,
    actions: Array<{ id: string; label: string; permission?: EntitySurfacePermission; onClick: () => void }>,
  ): EntityViewConfig => {
    if (ec.view.mode !== "table") return ec
    return {
      ...ec,
      view: {
        ...ec.view,
        rowSelectionToggleOnClick: false,
        actions,
      },
    }
  }

  const productFieldOptions = useMemo(() => {
    const fromApi = productRowsToSelectOptions(products)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noProducts"), disabled: true }]
  }, [products, t])

  const bomFieldOptions = useMemo(() => {
    const fromApi = mrpBomRowsToSelectOptions(boms)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noBoms"), disabled: true }]
  }, [boms, t])

  const pickingAndLocations = useMemo(() => {
    const picking = pickingTypeOptionsFromTransfers(transfers)
    const locs = locationOptionsFromQuantsAndTransfers(stockQuants, transfers)
    const emptyPicking =
      picking.length > 0
        ? picking
        : [{ value: "", label: t("common.lookup.noStockMoves"), disabled: true }]
    const emptyLocs =
      locs.length > 0 ? locs : [{ value: "", label: t("common.lookup.noStockMoves"), disabled: true }]
    return { picking: emptyPicking, locs: emptyLocs }
  }, [transfers, stockQuants, t])

  // Orders, BOMs and blocking steps may only use routing operations of the active company.
  const routingOperationOptions = useMemo(
    () => recordOptions(
      routingOperations.filter((operation) => String(operation.companyId) === String(operatingCompanyId)),
      (operation) => [operation.name, workcenters.find((center) => center.id === operation.workcenterId)?.name].filter(Boolean).join(" · "),
    ),
    [routingOperations, workcenters, operatingCompanyId],
  )
  const routingLoaded = canUseModuleData(routingOperationsRead.state)

  const moFormConfig = useMemo(
    () =>
      withFormChoiceSetup(mergeSelectOptionsForFields(withLinkedPickers(newManufacturingOrderForm(t), routingLoaded ? { routingId: routingOperationOptions } : {}), {
        productId: productFieldOptions,
        bomId: bomFieldOptions,
        warehouseId: warehouseFieldOptions,
        pickingTypeId: pickingAndLocations.picking,
        locationSrcId: pickingAndLocations.locs,
        locationDestId: pickingAndLocations.locs,
      }), { warehouseId: warehouseChoiceHelp }),
    [t, productFieldOptions, bomFieldOptions, warehouseFieldOptions, warehouseChoiceHelp, pickingAndLocations, routingLoaded, routingOperationOptions],
  )

  const bomFormConfig = useMemo(
    () => {
      const config = mergeSelectOptionsForFields(withLinkedPickers(newBomForm(t), routingLoaded ? { routingId: routingOperationOptions } : {}), {
        productTmplId: productFieldOptions,
      })
      const component = createBomComponentsField(bomComponentOptions(products))
      return { ...config, sections: [...config.sections, {
        id: "bom-components", title: t("manufacturing.forms.newBom.components.title"),
        fields: [{ type: "custom" as const, id: "bomLines", name: "bomLines", width: "full" as const, component }],
      }] }
    },
    [t, productFieldOptions, products, routingLoaded, routingOperationOptions],
  )

  const workcenterFormConfig = useMemo(() => newWorkcenterForm(t), [t])

  // Enrich rows with resolved relation labels so entity tables show names, not IDs.
  const enrichedProductions = useMemo(
    () =>
      productions.map((p) => ({
        ...p,
        state: manufacturingOrderState.id(p.state),
        name: (p as Record<string, unknown>).name ?? `MO-${String(p.id).slice(-6)}`,
        plannedStartDate: manufacturingOrderDate(p.datePlannedStart)?.toISOString().slice(0, 10) ?? "",
        productName: (() => {
          const product = products.find((pr) => String(pr.id) === String(p.productId))
          return product != null ? String(product.name ?? p.productId) : String(p.productId ?? "—")
        })(),
        workcenterName: (() => {
          // Pre-existing bug: MrpProduction has no `workcenterId` field (only workorders
          // do); this lookup has always resolved to `undefined`. Cast preserves that
          // behavior — flagged for a follow-up to fix the actual enrichment logic.
          const pWorkcenterId = (p as Record<string, unknown>).workcenterId
          const workcenter = workcenters.find((wc) => String(wc.id) === String(pWorkcenterId))
          return workcenter != null ? String(workcenter.name ?? pWorkcenterId) : undefined
        })(),
      })) as Record<string, unknown>[],
    [productions, products, workcenters],
  )

  const enrichedWorkorders = useMemo(
    () =>
      workorders.map((wo) => ({
        ...wo,
        state: manufacturingWorkorderState.id(wo.state),
        workcenterName: (() => {
          const workcenter = workcenters.find((wc) => String(wc.id) === String(wo.workcenterId))
          return workcenter != null ? String(workcenter.name ?? wo.workcenterId) : String(wo.workcenterId ?? "—")
        })(),
        productionRef: (() => {
          const production = productions.find((p) => String(p.id) === String(wo.productionId))
          // Pre-existing bug: MrpProduction has no `name` field, so this has always
          // fallen through to the `MO-<id suffix>` form. Cast preserves that behavior —
          // flagged for a follow-up to fix the actual enrichment logic.
          const productionName = (production as Record<string, unknown> | undefined)?.name
          return production != null
            ? String(productionName ?? `MO-${String(production.id).slice(-6)}`)
            : String(wo.productionId ?? "—")
        })(),
      })) as Record<string, unknown>[],
    [workorders, workcenters, productions],
  )

  const enrichedBoms = useMemo(
    () =>
      boms.map((b) => ({
        ...b,
        productName: (() => {
          const product = products.find((pr) => String(pr.id) === String(b.productId))
          return product != null ? String(product.name ?? b.productId) : String(b.productId ?? "—")
        })(),
      })) as Record<string, unknown>[],
    [boms, products],
  )

  const enrichedRoutingOperations = useMemo(
    () =>
      routingOperations.map((op) => ({
        ...op,
        workcenterName: (() => {
          const workcenter = workcenters.find((wc) => String(wc.id) === String(op.workcenterId))
          return workcenter != null ? String(workcenter.name ?? op.workcenterId) : String(op.workcenterId ?? "—")
        })(),
      })) as Record<string, unknown>[],
    [routingOperations, workcenters],
  )

  const liveSections = useMemo(() => {
    const activeOrders = enrichedProductions.filter((order) =>
      productionPlanningState(order.state) === "open",
    )
    const completedWithDates = enrichedProductions.flatMap((order) => {
      if (order.state !== "Done") return []
      const expected = manufacturingOrderDate(order.datePlannedFinished)
      const actual = manufacturingOrderDate(order.dateFinished)
      return expected && actual ? [actual <= expected] : []
    })
    const onTimeRate = completedWithDates.length
      ? Math.round((completedWithDates.filter(Boolean).length / completedWithDates.length) * 100)
      : null
    const avgOee = workcenters.length
      ? Math.round(workcenters.reduce((sum, center) => sum + Number(center.oee ?? 0), 0) / workcenters.length)
      : null
    const readyWorkorders = enrichedWorkorders.filter((order) => order.state === "Ready").length

    return mapDashboardWidgets(moduleConfig, (w) => {
      if (w.type === "stat-cards") {
        return {
          ...w,
          data: {
            stats: [
              { label: t("manufacturing.dashboard.activeOrders"), value: activeOrders.length.toString(), icon: "Factory" },
              { label: t("manufacturing.dashboard.onTimeRate"), value: onTimeRate == null ? "—" : `${onTimeRate}%`, icon: "CheckCircle" },
              { label: t("manufacturing.dashboard.oeeEfficiency"), value: avgOee == null ? "—" : `${avgOee}%`, icon: "Settings" },
              { label: t("manufacturing.dashboard.readyWorkOrders"), value: readyWorkorders.toString(), icon: "Wrench" },
            ],
          },
        }
      }
      if (w.type === "quick-actions") {
        const handlers: Record<string, () => void> = {
          create_mo: () => setQuickActionForm({ form: moFormConfig, action: "createManufacturingOrder" }),
          create_bom: () => setQuickActionForm({ form: bomFormConfig, action: "createBom" }),
          create_workcenter: () => setQuickActionForm({ form: workcenterFormConfig, action: "createWorkcenter" }),
          schedule_production: () => setActiveTab("orders"),
        }
        return {
          ...w,
          data: {
            ...w.data,
            actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
          },
        }
      }
      if (w.id === "mfg-work-centers") {
        const colors = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))", "hsl(var(--chart-5))"]
        const metrics = workcenters.slice(0, 5).map((wc, i) => ({
          label: String(wc.name ?? t("manufacturing.dashboard.workCenterFallback", { number: i + 1 })),
          value: Math.round(Number(wc.oee ?? 0)),
          max: 100,
          color: colors[i] ?? "hsl(var(--chart-1))",
        }))
        return { ...w, data: { metrics } }
      }
      if (w.id === "mfg-output-trend" && w.type === "area-chart") {
        return {
          ...w,
          title: t("manufacturing.dashboard.completions", { defaultValue: "Weekly order completions (UTC)" }),
          data: {
            ...w.data,
            allowDecimals: false,
            series: [
              { name: "Planned", color: "hsl(var(--muted-foreground))" },
              { name: "Actual", color: "hsl(var(--chart-1))" },
            ],
            values: manufacturingCompletionTrend(enrichedProductions, new Date()).map(({ week, planned, finished }) => ({
              week,
              Planned: planned,
              Actual: finished,
            })),
          },
        }
      }
      if (w.id === "mfg-orders-table" && w.type === "table") {
        const rows = activeOrders.slice(0, 4).map((order) => {
          const href = manufacturingOrderHref(order)
          const reference = String(order.name)
          const progress = producedPercent(order)
          return {
            ref: href ? <Link className="text-primary hover:underline" href={href}>{reference}</Link> : reference,
            product: String(order.productName ?? "—"),
            qty: typeof order.productQty === "number" ? order.productQty : "—",
            progress: progress == null ? "—" : `${progress}%`,
            due: manufacturingOrderDate(order.datePlannedFinished)?.toISOString().slice(0, 10) ?? "—",
            status: manufacturingOrderState.isId(order.state) ? manufacturingOrderLabels.label(order.state, t) : "—",
          }
        })
        return { ...w, data: { ...w.data, rows } }
      }
      return w
    })
  }, [
    enrichedProductions,
    enrichedWorkorders,
    workcenters,
    t,
    moduleConfig,
    moFormConfig,
    bomFormConfig,
    workcenterFormConfig,
    setActiveTab,
  ])

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((staticTab) => {
          let tab = withManufacturingLiveCreateForm(staticTab, {
            orders: moFormConfig,
            boms: bomFormConfig,
            workcenters: workcenterFormConfig,
          })
          if (canCheckDemand && (tab.id === "dashboard" || tab.id === "orders")) {
            tab = {
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                createPageContentSection({
                  id: "manufacturing-material-demand",
                  title: t("operationalWorkspaces.p2.manufacturing.title", { defaultValue: "Shared material demand" }),
                  shortcut: t("operationalWorkspaces.p2.manufacturing.checkMaterials", { defaultValue: "Check materials" }),
                  content: <ProductionDemandPanel scope={{ organizationId: orgId, companyId: operatingCompanyId }} />,
                }),
              ],
            }
          }
          if (tab.id === "cost-settings") return { ...tab, customContent: <ManufacturingCostSettings organizationId={orgId} companyId={operatingCompanyId} /> }
          if (tab.id === "orders" && tab.entityConfig && tab.entityConfig.view.mode === "table") {
            // Clicking an order row or its name opens the order page; workflow actions stay in the toolbar and on the page.
            const view = tab.entityConfig.view
            return {
              ...tab,
              createForm: moFormConfig,
              entityConfig: manufacturingOrdersWithBoard(t, {
                ...tab.entityConfig,
                view: {
                  ...view,
                  rowSelectionToggleOnClick: false,
                  filters: [
                    ...(view.filters ?? []),
                    {
                      key: "plannedStartDate",
                      label: t("manufacturing.page.plannedStartDateFilter", { defaultValue: "Planned start (UTC)" }),
                      type: "text",
                      placeholder: "YYYY-MM-DD",
                    },
                  ],
                  actions: [
                    {
                      id: "order-actions",
                      label: t("manufacturing.rowActions.open", { defaultValue: "Order actions" }),
                      permission: { resource: "mrp_production", action: "write" },
                      requiresSelection: true,
                      selection: "single",
                      onClick: (rows) => {
                        const row = rows[0]
                        if (!row) return
                        setRowPick({ tabId: "orders", row })
                        setResultLinks([])
                      },
                    },
                    {
                      id: "csv-mo",
                      label: t("manufacturing.toolbar.importMoCsv"),
                      permission: { resource: CSV_IMPORT_CONTRACTS.manufacturingOrder.resource, action: "create" },
                      onClick: () => setCsvKind("mo"),
                    },
                    ...savedImport("mrp_production"),
                  ],
                  columns: view.columns.map((column) =>
                    column.key === "name"
                      ? {
                          ...column,
                          render: (_value: unknown, row: EntityRow) => {
                            const href = orderPageHref(row)
                            const shown = String(row.name ?? "").trim()
                            if (!href || !shown) return shown || "—"
                            return (
                              <Link
                                href={href}
                                className="font-medium text-primary hover:underline"
                                data-testid={`manufacturing-order-link-${String(row.id)}`}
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
              }),
            }
          }
          if (tab.id === "boms" && tab.entityConfig) {
            return {
              ...tab,
              createForm: bomFormConfig,
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-bom",
                  label: t("manufacturing.toolbar.importBomCsv"),
                  permission: { resource: CSV_IMPORT_CONTRACTS.bom.resource, action: "create" },
                  onClick: () => setCsvKind("bom"),
                },
                ...savedImport("mrp_bom"),
                {
                  id: "csv-bom-line",
                  label: t("manufacturing.toolbar.importBomLineCsv"),
                  permission: { resource: CSV_IMPORT_CONTRACTS.bomLine.resource, action: "create" },
                  onClick: () => setCsvKind("bom_line"),
                },
              ]),
            }
          }
          if (tab.id === "workorders" && canCheckBacklog) {
            return {
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                createPageContentSection({
                  id: "manufacturing-workcenter-backlog",
                  shortcut: t("operationalWorkspaces.p2.manufacturing.backlog", { defaultValue: "Work center backlog" }),
                  title: t("operationalWorkspaces.p2.manufacturing.backlog", { defaultValue: "Work center backlog" }),
                  content: (
                    <WorkcenterBacklogPanel
                      state={mergeModuleStates([productionsRead.state, workordersRead.state, workcentersRead.state])}
                      sources={{ organizationId: orgId, companyId: operatingCompanyId, productions, workorders, workcenters }}
                    />
                  ),
                }),
              ],
            }
          }
          if (tab.id === "workcenters" && tab.entityConfig) {
            return {
              ...tab,
              createForm: workcenterFormConfig,
              entityConfig: addCsvToolbar(tab.entityConfig, [
                {
                  id: "csv-wc",
                  label: t("manufacturing.toolbar.importWorkcenterCsv"),
                  permission: { resource: CSV_IMPORT_CONTRACTS.workcenter.resource, action: "create" },
                  onClick: () => setCsvKind("workcenter"),
                },
                ...savedImport("mrp_workcenter"),
              ]),
            }
          }
          return tab
        }),
      }) as ModuleConfig,
    [
      savedImport,
      moduleConfig, liveSections, moFormConfig, bomFormConfig, workcenterFormConfig, t, orgId, operatingCompanyId,
      canCheckDemand, canCheckBacklog, productions, workorders, workcenters,
      productionsRead.state, workordersRead.state, workcentersRead.state,
      orderPageHref,
    ],
  )

  const data = useMemo(
    () => ({
      orders: enrichedProductions as unknown as Record<string, unknown>[],
      boms: enrichedBoms as unknown as Record<string, unknown>[],
      "bom-lines": bomLines as unknown as Record<string, unknown>[],
      "bom-byproducts": byproducts as unknown as Record<string, unknown>[],
      workorders: enrichedWorkorders as unknown as Record<string, unknown>[],
      workcenters: workcenters as unknown as Record<string, unknown>[],
      "routing-operations": enrichedRoutingOperations as unknown as Record<string, unknown>[],
      quality: qualityChecks as unknown as Record<string, unknown>[],
    }),
    [enrichedProductions, enrichedBoms, bomLines, byproducts, enrichedWorkorders, workcenters, enrichedRoutingOperations, qualityChecks],
  )

  const dataState = {
    dashboard: mergeModuleStates([productionsRead.state, workordersRead.state, workcentersRead.state]),
    orders: productionsRead.state,
    boms: bomsRead.state,
    "bom-lines": bomLinesRead.state,
    "bom-byproducts": byproductsState,
    workorders: workordersRead.state,
    workcenters: workcentersRead.state,
    "routing-operations": routingOperationsRead.state,
    quality: qualityChecksRead.state,
  }
  const tabUsable = (tabId: string | null | undefined) =>
    tabId == null || !(tabId in dataState) || canUseModuleData(dataState[tabId as keyof typeof dataState])
  const actionTabs: Record<string, keyof typeof dataState> = {
    createManufacturingOrder: "orders", createBom: "boms", createWorkcenter: "workcenters",
  }
  const csvTabs: Record<ManufacturingCsvImportKind, keyof typeof dataState> = {
    mo: "orders", bom: "boms", bom_line: "bom-lines", workcenter: "workcenters",
  }
  const quickActionUsable = quickActionForm == null || tabUsable(actionTabs[quickActionForm.action])
  const rowPickUsable = rowPick == null || tabUsable(rowPick.tabId)
  const csvUsable = csvKind == null || tabUsable(csvTabs[csvKind])
  useEffect(() => {
    // Dialogs close when the collection they were opened from becomes denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!rowPickUsable) setRowPick(null)
    // Keep CSV request identity and recovery mounted when the source becomes unavailable.
  }, [quickActionUsable, rowPickUsable])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>
  ) => {
    if (!tabUsable(actionTabs[action])) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
    if (!hasActiveCompany) {
      throw new Error(t("manufacturing.errors.noActiveCompany"))
    }
    if (action === "createManufacturingOrder") {
      const warehouseId = String(formData.warehouseId ?? "");
      if (warehouseId && !warehouseFieldOptions.some(choice => choice.value === warehouseId)) {
        throw new Error(warehouseChoiceHelp.message);
      }
      const prodRaw = formData.productId
      const matches = products.filter((p) => String(p.id) === String(prodRaw))
      if (matches.length !== 1) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      const productRow = matches[0]
      const uomFromProduct =
        productRow?.uomId != null
          ? optionalBigIntU64(productRow.uomId)
          : productRow?.uomPoId != null
            ? optionalBigIntU64(productRow.uomPoId)
            : undefined
      if (uomFromProduct == null) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      const params = toCreateMrpProductionParams(formData, {
        productUomId: uomFromProduct,
        companyId: operatingCompanyId > 0n ? operatingCompanyId : undefined,
      })
      if (!params) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      await m.createManufacturingOrder.mutateAsync(params)
    } else if (action === "createBom") {
      const tmplRaw = formData.productTmplId
      const matches = products.filter((p) => String(p.id) === String(tmplRaw))
      if (matches.length !== 1) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      const productRow = matches[0]
      const uomFromProduct =
        productRow?.uomId != null
          ? optionalBigIntU64(productRow.uomId)
          : productRow?.uomPoId != null
            ? optionalBigIntU64(productRow.uomPoId)
            : undefined
      if (uomFromProduct == null) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      if (Array.isArray(formData.bomLines)) {
        for (const line of formData.bomLines) {
          const components = products.filter((product) => String(product.id) === String(line.productId))
          if (components.length !== 1 || String(components[0]!.uomId) !== String(line.productUomId)) {
            throw new Error(t("manufacturing.forms.newBom.components.invalid"))
          }
        }
      }
      const params = toCreateBomParams(formData, {
        productUomId: uomFromProduct,
        companyId: operatingCompanyId > 0n ? operatingCompanyId : undefined,
      })
      if (!params) throw new Error(t("manufacturing.forms.newBom.components.invalid"))
      await m.createBom.mutateAsync(params)
    } else if (action === "createWorkcenter") {
      const params = toCreateWorkcenterParams(
        formData,
        operatingCompanyId > 0n ? operatingCompanyId : undefined,
      )
      if (!params) {
        throw new Error("Enter a workcenter name and valid settings before saving. Your entries are retained.")
      }
      await m.createWorkcenter.mutateAsync(params)
    }
  }

  const isFormMutationPending = Object.values(m).some(
    (mutation) =>
      mutation != null &&
      typeof mutation === "object" &&
      "isPending" in mutation &&
      Boolean((mutation as { isPending: boolean }).isPending),
  )

  return (
    <>
      <ManufacturingActionResult links={resultLinks} onDismiss={() => setResultLinks([])} />
      {iotReferenceStatus && (
        <p role="status" className="text-sm text-muted-foreground">
          IoT device reference data: {iotReferenceStatus}. Device linking requires IoT device read access; manufacturing order and BOM workflows remain available.
        </p>
      )}
      <ModuleView
        config={config}
        data={data}
        dataState={dataState}
        onFormSubmit={handleFormSubmit}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        isPending={isFormMutationPending}
        rowClickTabs={["orders", "boms", "workorders", "workcenters"]}
        onRowClick={(tabId, row) => {
          const target = manufacturingRowClickTarget(tabId, row, ordersListReturn)
          if (target?.kind === "navigate") {
            commitRecordListFor(target.href)
            router.push(target.href)
            return
          }
          if (target?.kind === "dialog") {
            setRowPick({ tabId, row })
            setResultLinks([])
          }
        }}
      />
      <ManufacturingRowDialog
        onActionResult={(outcome) => setResultLinks(manufacturingResultLinks(outcome.ref))}
        open={rowPick !== null && rowPickUsable}
        onOpenChange={(o) => {
          if (!o) setRowPick(null)
        }}
        tabId={rowPickUsable ? rowPick?.tabId ?? null : null}
        row={rowPickUsable ? rowPick?.row ?? null : null}
        bomPreviewSource={bomPreviewSource}
        workcenters={workcenters}
        workcenterCostRates={costRates}
        iotDevices={iotDevices}
        iotReferenceStatus={iotReferenceStatus}
        qualityChecks={qualityChecks}
        productOptions={productFieldOptions}
        routingOperationOptions={routingOperationOptions}
        linkedOptions={{
          scrapLocationId: recordOptions(
            stockLocations.filter((row) => row.scrapLocation && String(row.companyId) === String(operatingCompanyId)),
            (row) => row.completeName || row.name,
          ),
          byproductUomId: recordOptions(uoms, (row) => row.name),
          logWorkorderId: recordOptions(
            workorders.filter((row) => String(row.workcenterId) === String(rowPick?.row.id)),
            (row) => [products.find((product) => product.id === row.productId)?.name, manufacturingWorkorderState.id(row.state)]
              .filter(Boolean).join(" · "),
          ),
        }}
        mutations={m}
        t={t}
      />
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          sourceState={dataState[csvTabs[csvKind]]}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={csvKind === "mo" ? "mrp_production" : csvKind === "bom" ? "mrp_bom" : csvKind === "bom_line" ? "mrp_bom_line" : "mrp_workcenter"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={
            CSV_IMPORT_CONTRACTS[
              csvKind === "mo" ? "manufacturingOrder" : csvKind === "bom" ? "bom" : csvKind === "bom_line" ? "bomLine" : "workcenter"
            ]
          }
          templateFileName={`manufacturing-${csvKind}-import-template.csv`}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (!csvUsable) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
            if (csvKind === "mo") await m.importMoCsv.mutateAsync(text)
            else if (csvKind === "bom") await m.importBomCsv.mutateAsync(text)
            else if (csvKind === "bom_line") await m.importBomLineCsv.mutateAsync(text)
            else await m.importWorkcenterCsv.mutateAsync(text)
          }}
        />
      ) : null}
      <FormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.action === "createManufacturingOrder" ? moFormConfig : quickActionForm?.form ?? moFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
    </>
  )
}
