"use client"

import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react"
import {
  BookOpen,
  Boxes,
  Calendar,
  FileText,
  FolderKanban,
  Package,
  Receipt,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Truck,
  Users,
  Factory,
} from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useSaleOrders } from "@lumiere/query-hooks/hooks/sales"
import { usePurchaseOrders } from "@lumiere/query-hooks/hooks/purchasing"
import { useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { useProducts, useStockPickings } from "@lumiere/query-hooks/hooks/inventory"
import { useSubscriptions } from "@lumiere/query-hooks/hooks/subscriptions"
import { useDocuments } from "@lumiere/query-hooks/hooks/documents"
import { useFleetVehicles } from "@lumiere/query-hooks/hooks/fleet"
import { useCalendarEvents } from "@lumiere/query-hooks/hooks/calendar"
import { usePosConfigs, usePosSessions } from "@lumiere/query-hooks/hooks/pos"
import { useMrpProductions } from "@lumiere/query-hooks/hooks/manufacturing"
import { useExpenseSheets } from "@lumiere/query-hooks/hooks/expenses"
import { useProjects } from "@lumiere/query-hooks/hooks/projects"
import { CommandGroup, CommandItem } from "../components/command"
import { useRBAC } from "@/lib/rbac-context"
import { matchRecordCommand, recordCommands, type RecordCommand } from "../lib/record-command"
import { isRecordSearchQuery, readRowField, searchRecords } from "../lib/record-search"
import { useWorkspaceScope } from "../lib/use-workspace-queue-links"

type Row = Record<string, unknown>
type RowsQuery = { data?: unknown; isLoading?: boolean; isError?: boolean }

const RECORDS_PER_MODEL = 5

interface RecordModelSpec {
  model: string
  /** Backend permission when the route model differs from the table name. */
  readResource?: string
  /** Same resource the module's navigation entry is gated on. */
  resource: string
  /** A bounded surface can share a capability with a larger, hidden module. */
  surfaceId?: string
  headingKey: string
  heading: string
  icon: ComponentType<{ className?: string }>
  useRows: (organizationId: bigint) => RowsQuery
  /** Row fields (camelCase) searched besides the partner name. */
  fields: readonly string[]
  /** Fields tried in order for the result title. */
  titleFields: readonly string[]
  /** Fields that hold a partner/contact id. */
  partnerField?: string
  /** Module tab for models without a record page. */
  fallbackHref?: (id: string) => string
}

export const RECORD_MODEL_SPECS: readonly RecordModelSpec[] = [
  { model: "sale_order", resource: "module:sales", headingKey: "commandPalette.records.saleOrders", heading: "Sales orders", icon: TrendingUp, useRows: useSaleOrders, fields: ["name", "reference", "origin", "clientOrderRef"], titleFields: ["name", "reference"], partnerField: "partnerId" },
  { model: "purchase_order", resource: "module:purchasing", headingKey: "commandPalette.records.purchaseOrders", heading: "Purchase orders", icon: ShoppingCart, useRows: usePurchaseOrders, fields: ["name", "partnerRef", "origin"], titleFields: ["name", "partnerRef"], partnerField: "partnerId" },
  { model: "account_move", resource: "module:accounting", headingKey: "commandPalette.records.invoices", heading: "Invoices and bills", icon: BookOpen, useRows: useAccountMoves, fields: ["name", "ref", "invoiceOrigin", "paymentReference"], titleFields: ["name", "ref"], partnerField: "partnerId" },
  { model: "contact", resource: "module:crm", headingKey: "commandPalette.records.contacts", heading: "Contacts", icon: Users, useRows: useContacts, fields: ["displayName", "name", "email", "phone"], titleFields: ["displayName", "name", "email"], fallbackHref: (id) => `/crm?tab=contacts&filter=${encodeURIComponent(`id:${id}`)}` },
  { model: "product", resource: "module:inventory", surfaceId: "products", headingKey: "commandPalette.records.products", heading: "Products", icon: Package, useRows: useProducts, fields: ["displayName", "name", "defaultCode", "code", "barcode"], titleFields: ["displayName", "name", "defaultCode"], fallbackHref: (id) => `/products?tab=products&filter=${encodeURIComponent(`id:${id}`)}` },
  { model: "stock_picking", resource: "module:inventory", surfaceId: "warehouse", headingKey: "commandPalette.records.transfers", heading: "Transfers", icon: Boxes, useRows: useStockPickings, fields: ["name", "origin"], titleFields: ["name"], partnerField: "partnerId", fallbackHref: (id) => `/warehouse?tab=transfers&filter=${encodeURIComponent(`id:${id}`)}` },
  { model: "subscription", resource: "module:subscriptions", headingKey: "commandPalette.records.subscriptions", heading: "Subscriptions", icon: RefreshCw, useRows: useSubscriptions, fields: ["code", "name", "description"], titleFields: ["code", "name"], partnerField: "partnerId" },
  { model: "document", resource: "module:documents", headingKey: "commandPalette.records.documents", heading: "Documents", icon: FileText, useRows: useDocuments, fields: ["name", "description"], titleFields: ["name"], partnerField: "partnerId" },
  { model: "fleet_vehicle", resource: "module:fleet", headingKey: "commandPalette.records.vehicles", heading: "Vehicles", icon: Truck, useRows: useFleetVehicles, fields: ["name", "licensePlate"], titleFields: ["name", "licensePlate"] },
  { model: "calendar_event", resource: "module:calendar", headingKey: "commandPalette.records.events", heading: "Calendar events", icon: Calendar, useRows: useScopedEvents, fields: ["name", "description"], titleFields: ["name"] },
  { model: "pos_session", resource: "module:pos", headingKey: "commandPalette.records.posSessions", heading: "POS sessions", icon: ShoppingCart, useRows: usePosSessions, fields: ["name"], titleFields: ["name"] },
  { model: "mrp_production", resource: "module:manufacturing", headingKey: "commandPalette.records.manufacturingOrders", heading: "Manufacturing orders", icon: Factory, useRows: useMrpProductions, fields: ["name", "origin"], titleFields: ["name", "origin"] },
  { model: "hr_expense_sheet", readResource: "expense_sheet", resource: "module:expenses", headingKey: "commandPalette.records.expenseReports", heading: "Expense reports", icon: Receipt, useRows: useExpenseSheets, fields: ["name", "description"], titleFields: ["name"] },
  { model: "project_project", resource: "module:projects", headingKey: "commandPalette.records.projects", heading: "Projects", icon: FolderKanban, useRows: useProjects, fields: ["name", "description", "partnerEmail"], titleFields: ["name"] },
]

function firstText(row: Row, keys: readonly string[]): string {
  for (const key of keys) {
    const value = readRowField(row, key)
    if (value != null && String(value).trim()) return String(value).trim()
  }
  return ""
}

function asRows(data: unknown): Row[] {
  return Array.isArray(data) ? (data as Row[]) : []
}

/** POS sessions inherit their company from the register configuration. */
function useCompanySessions(organizationId: bigint): RowsQuery {
  const { activeCompanyId } = useErpSession()
  const sessions = usePosSessions(organizationId)
  const configs = usePosConfigs(organizationId)
  const data = useMemo(() => {
    const configIds = new Set(asRows(configs.data)
      .filter((row) => parseRecordId(readRowField(row, "organizationId")) === organizationId &&
        parseRecordId(readRowField(row, "companyId")) === parseRecordId(activeCompanyId))
      .map((row) => parseRecordId(row.id)))
    return asRows(sessions.data).filter((row) => {
      const configId = parseRecordId(readRowField(row, "configId"))
      return configId !== undefined && configIds.has(configId)
    })
  }, [activeCompanyId, organizationId, sessions.data, configs.data])
  return {
    data,
    isLoading: sessions.isLoading || configs.isLoading,
    isError: sessions.isError || configs.isError,
  }
}

function useScopedEvents(organizationId: bigint): RowsQuery {
  const { identity, activeCompanyId } = useErpSession()
  const { currentUser, roles, policies } = useRBAC()
  return useCalendarEvents(organizationId, undefined, {
    key: JSON.stringify([String(organizationId), identity, activeCompanyId, currentUser?.roles, currentUser?.isSuperuser, roles, policies]),
    enabled: true,
  })
}

function matchesScope(row: Row, organizationId: bigint, companyId: number | null | undefined, command?: RecordCommand) {
  const org = readRowField(row, "organizationId")
  const company = readRowField(row, "companyId")
  if ((command || org != null) && parseRecordId(org) !== organizationId) return false
  if (company != null) return parseStrictU64(company) === parseRecordId(companyId)
  // Events are organization-wide, documents may be shared, and POS is filtered by configuration.
  return !command || command.model === "calendar_event" || command.model === "document" || command.model === "pos_session"
}

/** Manufacturing supplies origin and an ID. Its record page derives this display name. */
function recordName(spec: RecordModelSpec, row: Row) {
  if (spec.model === "mrp_production" && !row.name) return `MO-${String(row.id).slice(-6)}`
  return firstText(row, spec.titleFields) || `#${row.id}`
}

export interface RecordSearchSummary {
  loading: boolean
  count: number
  failed: boolean
}

interface RecordSearchResultsProps {
  organizationId: bigint
  query: string
  /** Resources the user may read (module navigation entries already admitted). */
  allowedResources: ReadonlySet<string>
  /** Admitted discovery surfaces; a shared module capability alone is insufficient. */
  allowedSurfaceIds: ReadonlySet<string>
  /** Record page of a model, injected by the app (`recordPageHref`). */
  recordHref: (model: string, id: string) => string | undefined
  onNavigate: (href: string, workflowKey?: string) => void
  onSummary: (summary: RecordSearchSummary) => void
}

/** Contacts double as the partner-name lookup for every other model. */
function PartnerLabels({
  organizationId,
  enabled,
  children,
}: {
  organizationId: bigint
  enabled: boolean
  children: (labels: ReadonlyMap<string, string>) => ReactNode
}) {
  return enabled ? (
    <PartnerLabelsLoaded organizationId={organizationId}>{children}</PartnerLabelsLoaded>
  ) : (
    <>{children(new Map())}</>
  )
}

function PartnerLabelsLoaded({
  organizationId,
  children,
}: {
  organizationId: bigint
  children: (labels: ReadonlyMap<string, string>) => ReactNode
}) {
  const { data, isError } = useContacts(organizationId)
  const { activeCompanyId } = useErpSession()
  const labels = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of isError ? [] : asRows(data)) {
      if (!matchesScope(row, organizationId, activeCompanyId)) continue
      const label = firstText(row, ["displayName", "name"])
      if (label) map.set(String(row.id), label)
    }
    return map
  }, [data, isError, organizationId, activeCompanyId])
  return <>{children(labels)}</>
}

function RecordModelResults({
  spec,
  organizationId,
  query,
  command,
  partnerLabels,
  recordHref,
  onNavigate,
  onStatus,
}: {
  spec: RecordModelSpec
  organizationId: bigint
  query: string
  command?: RecordCommand
  partnerLabels: ReadonlyMap<string, string>
  recordHref: RecordSearchResultsProps["recordHref"]
  onNavigate: RecordSearchResultsProps["onNavigate"]
  onStatus: (model: string, status: RecordSearchSummary) => void
}) {
  const { t } = useTranslation()
  const { activeCompanyId } = useErpSession()
  const { data, isLoading, isError } = spec.useRows(organizationId)
  const partnerOf = (row: Row): string =>
    spec.partnerField
      ? (partnerLabels.get(String(readRowField(row, spec.partnerField) ?? "")) ?? "")
      : ""
  const hits = useMemo(
    () => {
      const seen = new Set<bigint>()
      const rows = isError ? [] : asRows(data).filter((row) => {
        const id = parseRecordId(row.id)
        if (!id || seen.has(id) || !matchesScope(row, organizationId, activeCompanyId, command)) return false
        seen.add(id)
        return true
      })
      return searchRecords(
        rows,
        query,
        (row) => [
          ...spec.fields.map((key) => readRowField(row, key)),
          spec.model === "mrp_production" ? recordName(spec, row) : undefined,
          command ? row.id : partnerOf(row),
        ],
        RECORDS_PER_MODEL,
      )
    },
    // partnerOf closes over spec + partnerLabels only
    [data, isError, query, spec, partnerLabels, organizationId, activeCompanyId, command],
  )
  const loading = Boolean(isLoading)
  const count = hits.length
  const failed = Boolean(isError)
  useEffect(() => {
    onStatus(spec.model, { loading, count, failed })
  }, [onStatus, spec.model, loading, count, failed])
  useEffect(() => () => onStatus(spec.model, { loading: false, count: 0, failed: false }), [onStatus, spec.model])

  if (count === 0) return null
  const Icon = spec.icon
  return (
    <CommandGroup
      heading={t(spec.headingKey, { defaultValue: spec.heading })}
      data-testid={`erp-command-palette-records-${spec.model}`}
    >
      {hits.map(({ row }) => {
        const id = String(row.id)
        const href = command?.href(id) ?? recordHref(spec.model, id) ?? spec.fallbackHref?.(id)
        const title = recordName(spec, row)
        const subtitle = command
          ? [firstText(row, ["licensePlate", "origin"]), `#${id}`].filter((part) => part && part !== title).join(" · ")
          : partnerOf(row) || firstText(row, spec.fields.filter((f) => !spec.titleFields.includes(f)))
        return (
          <CommandItem
            key={id}
            value={`record:${spec.model}:${id}`}
            disabled={!href}
            data-testid={`erp-command-palette-record-${spec.model}-${id}`}
            onSelect={() => href && onNavigate(href, command?.key)}
          >
            <Icon className="h-4 w-4" />
            <span className="truncate">{command ? `${command.label} · ${title}` : title}</span>
            {subtitle ? <span className="truncate text-xs text-muted-foreground">{subtitle}</span> : null}
          </CommandItem>
        )
      })}
    </CommandGroup>
  )
}

/**
 * Record results of the command palette. Mount it only while the palette is open and the
 * query is long enough: the model hooks cannot be gated, so mounting is what starts the reads.
 */
export function RecordSearchResults({
  organizationId,
  query,
  allowedResources,
  allowedSurfaceIds,
  recordHref,
  onNavigate,
  onSummary,
}: RecordSearchResultsProps) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const scope = useWorkspaceScope()
  const match = useMemo(() => matchRecordCommand(query, recordCommands(t)), [query, t])
  const command = match?.command
  const reference = match?.reference ?? query
  const canRead = useCallback((spec: RecordModelSpec) =>
      parseRecordId(scope?.organizationId) === organizationId &&
      (!command || spec.model === command.model) &&
      allowedResources.has(spec.resource) &&
      allowedSurfaceIds.has(spec.surfaceId ?? spec.resource.replace(/^module:/, "")) &&
      checkPermission(spec.resource, "read").allowed &&
      checkPermission(spec.readResource ?? spec.model, "read").allowed &&
      (!command || command.permissions.every(([resource, action]) => checkPermission(resource, action).allowed)),
    [allowedResources, allowedSurfaceIds, checkPermission, command, organizationId, scope],
  )
  const specs = useMemo(() => {
    if (!isRecordSearchQuery(reference)) return []
    const permitted = RECORD_MODEL_SPECS.filter(canRead)
    if (command?.model === "pos_session") return permitted.map((spec) => ({ ...spec, useRows: useCompanySessions }))
    return permitted
  }, [canRead, command, reference])
  const [statuses, setStatuses] = useState<Record<string, RecordSearchSummary>>({})
  const [onStatus] = useState(
    () => (model: string, status: RecordSearchSummary) =>
      setStatuses((prev) => {
        const current = prev[model]
        if (current && current.loading === status.loading && current.count === status.count && current.failed === status.failed) return prev
        return { ...prev, [model]: status }
      }),
  )
  const summary = useMemo<RecordSearchSummary>(() => {
    const values = specs.map((spec) => statuses[spec.model])
    return {
      // A model that has not reported yet is still loading.
      loading: values.some((status) => !status || status.loading),
      count: values.reduce((sum, status) => sum + (status?.count ?? 0), 0),
      failed: values.some((status) => status?.failed),
    }
  }, [specs, statuses])
  const { loading: summaryLoading, count: summaryCount, failed: summaryFailed } = summary
  useEffect(() => {
    onSummary({ loading: summaryLoading, count: summaryCount, failed: summaryFailed })
  }, [onSummary, summaryLoading, summaryCount, summaryFailed])

  const canReadContacts = specs.some((spec) => spec.model === "contact")
  return (
    <PartnerLabels organizationId={organizationId} enabled={canReadContacts}>
      {(partnerLabels) => (
        <>
          {specs.map((spec) => (
            <RecordModelResults
              key={command?.key ?? spec.model}
              spec={spec}
              organizationId={organizationId}
              query={reference}
              command={command}
              partnerLabels={partnerLabels}
              recordHref={recordHref}
              onNavigate={(href, key) => {
                if (canRead(spec)) onNavigate(href, key)
              }}
              onStatus={onStatus}
            />
          ))}
          {summary.loading ? (
            <div
              role="status"
              className="px-2 py-2 text-xs text-muted-foreground"
              data-testid="erp-command-palette-records-loading"
            >
              {t("commandPalette.records.loading", { defaultValue: "Searching records..." })}
            </div>
          ) : null}
          {summary.failed ? (
            <div role="alert" className="px-2 py-2 text-xs text-destructive" data-testid="erp-command-palette-records-error">
              {t("commandPalette.records.failed", { defaultValue: "Some records could not be searched. Try again." })}
            </div>
          ) : null}
        </>
      )}
    </PartnerLabels>
  )
}
