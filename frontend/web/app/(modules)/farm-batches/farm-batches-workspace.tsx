"use client"

import { useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { useErpAiSelectionReporter } from "@lumiere/query-hooks/erp-ai-selection-context"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader, RecordPage } from "@lumiere/ui"
import { useAssistantNativeForms } from "@lumiere/ui/components/assistant-native-form-provider"
import { Button } from "@lumiere/ui/components/button"
import { KpiStrip, type KpiStripTile } from "@lumiere/ui/components/kpi-strip"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@lumiere/ui/components/table"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { Plus, Upload } from "lucide-react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { jobFilters, selectedJobFilter, farmPageCursors, farmPageHref, farmSnapshotHref } from "./farm-pagination"
import { BatchProgress, WorkflowSetup } from "./batch-workflows"
import { FarmNativeLinks } from "./farm-native-links"
import { FarmMetricsView, LinkedPostedCosts } from "./farm-metric-view"
import { FarmAgeComparison } from "./farm-age-comparison-panel"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { ModulePageComposition, usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { FarmEventHistory } from "./farm-event-history"
import { farmEventPrefill, type FarmPrefill } from "./farm-assistant-prefill"
import { CreateFarmBatchForm, FarmEventForm, FarmField, fieldValue } from "./farm-forms"
import {
  eventSummary,
  farmApiPath,
  farmBatchPath,
  farmDate,
  farmDateLabel,
  farmDetailViews,
  farmEventLabels,
  farmImportHref,
  farmRecordId,
  farmRequest,
  farmResponse,
  selectedFarmEventKind,
  selectedFarmView,
  usesFlockEvents,
  type BatchWorkflow,
  type FarmBatch,
  type FarmBatchDetail,
  type FarmDetailView,
  type FarmEvent,
  type FarmEventKind,
} from "./farm-batch-model"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const views = {
  overview: "farmBatches.events",
  processing: "farmBatches.processing",
  costs: "farmBatches.costs",
  metrics: "farmBatches.metrics",
  history: "farmBatches.historySources",
} as const satisfies Record<FarmDetailView, string>
const linkClass = "font-medium text-primary underline-offset-4 hover:underline"

export function FarmBatchesWorkspace({
  organizationId,
  batchId,
}: {
  organizationId?: number
  batchId?: string
}) {
  const { identity, activeCompanyReady } = useErpSession()
  const company = useOperatingCompanyId(organizationId)
  const search = useSearchParams()
  const { t, i18n } = useTranslation()
  const locale = formattingLocale(i18n.language)
  if (!activeCompanyReady) return <FarmLoading />
  if (company == null)
    return <FarmNotice message={t("farmOperations.selectCompany")} />
  const companyId = String(company)
  const listScope = JSON.stringify([organizationId, companyId])
  if (batchId && search.has("processingEvent") && search.get("listScope") !== listScope)
    return <FarmNotice message={t("farmBatches.farmOperationsIsUnavailableForThisCompany")} />
  const scopeKey = JSON.stringify([identity, organizationId, companyId])
  return batchId ? (
    <FarmDetail
      key={`${scopeKey}:${batchId}`}
      listScope={listScope}
      scopeKey={scopeKey}
      companyId={companyId}
      batchId={batchId}
      locale={locale}
    />
  ) : (
    <FarmList key={scopeKey} listScope={listScope} scopeKey={scopeKey} companyId={companyId} locale={locale} />
  )
}

function FarmLoading() {
  const { t } = useTranslation()
  return (
    <div role="status" aria-label={t("batchFlow.loading")} className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-36 w-full" />
    </div>
  )
}

function FarmNotice({ message, retry }: { message: string; retry?: () => void }) {
  const { t } = useTranslation()
  return (
    <div role="status" className={`${workspaceStyles.surface} space-y-3 px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground`}>
      <p>{message}</p>
      {retry && (
        <Button size="sm" variant="outline" onClick={retry}>
          {t("farmBatches.tryAgain")}
        </Button>
      )}
    </div>
  )
}

function ImportLink({ companyId }: { companyId: string }) {
  const { t } = useTranslation()
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      render={<Link href={farmImportHref(companyId)} />}
      nativeButton={false}
    >
      <Upload className="size-4" aria-hidden="true" /> {t("farmBatches.importCSVOrExcel")}
    </Button>
  )
}

function FarmList({
  listScope,
  scopeKey,
  companyId,
  locale,
}: {
  listScope: string
  scopeKey: string
  companyId: string
  locale: string
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const forms = useAssistantNativeForms()
  const queryClient = useQueryClient()
  const { checkPermission, permissionsReady } = useRBAC()
  const canRead = permissionsReady !== false && checkPermission("farm_batch", "read").allowed
  const canCreate = canRead && checkPermission("farm_batch", "create").allowed
  const canConfigure = canRead && checkPermission("company", "write").allowed
  const [setupOpen, setSetupOpen] = useState(false)
  const cursors = farmPageCursors(searchParams, listScope)
  const beforeId = cursors.at(-1)
  const title = t("farmBatches.farmBatches")
  const jobs = selectedJobFilter(searchParams)
  const listHref = farmPageHref(listScope, cursors, farmBatchPath, jobs)
  const detailHref = (id: string) => farmPageHref(listScope, cursors, `${farmBatchPath}/${id}`, jobs)
  const query = useQuery({
    queryKey: ["farm-batches", scopeKey, beforeId, jobs],
    queryFn: ({ signal }) =>
      farmResponse<{ data: FarmBatch[]; workflows: BatchWorkflow[]; summary?: Record<typeof jobFilters[number], number> & { minutes: string }; asOf: string; nextBeforeId: string | null }>(
        farmApiPath(companyId, "", { ...(beforeId && { beforeId }), ...(jobs && { jobs }) }),
        { signal },
      ),
    retry: false,
    enabled: canRead,
  })
  const { slot, target } = usePageCompositionActionSlot()
  const [showComparison, setShowComparison] = useState(false)
  const [pinned, setPinned] = useState<HTMLDivElement | null>(null)
  const comparisonTitle = t("operationalWorkspaces.p1.compareAge", { defaultValue: "Compare batches by age" })
  const poultry = query.data?.data.filter((batch) => usesFlockEvents(batch.workflow)) ?? []
  const comparison = poultry.length > 0 && canRead && query.isSuccess && farmDate(query.data.asOf) ? (
    <FarmAgeComparison
      key={listHref}
      batches={poultry}
      today={query.data.asOf}
      scopeKey={scopeKey}
      companyId={companyId}
      locale={locale}
      detailHref={detailHref}
    />
  ) : null
  const [manualForm, setManualForm] = useState(false)
  const openFromUrl = searchParams.get("form") === "new-batch"
  const showForm = canCreate && query.isSuccess && (manualForm || openFromUrl)
  const { organizationId } = useErpSession()
  const products = useProducts(BigInt(organizationId ?? 0), undefined,
    showForm && organizationId != null && checkPermission("product", "read").allowed)
  const productNames = products.data?.map((product) => product.name)
  useEffect(() => {
    const pending = forms?.pending
    if (
      !pending ||
      pending.moduleId !== "farm-batches" ||
      pending.tabId !== "batches" ||
      !openFromUrl ||
      permissionsReady === false
    )
      return
    if (!forms.isCurrent(pending.requestId)) {
      forms.settle(pending.requestId, "unavailable")
      return
    }
    if (!canCreate) {
      forms.settle(pending.requestId, "denied")
      return
    }
    if (query.isPending) return
    forms.settle(pending.requestId, query.isError ? "unavailable" : "opened")
  }, [forms, openFromUrl, permissionsReady, canCreate, query.isPending, query.isError])

  function closeForm() {
    setManualForm(false)
    if (openFromUrl) router.replace(listHref, { scroll: false })
  }

  const rows = query.data?.data ?? []
  const asOf = query.data?.asOf
  const isPaginated = Boolean(beforeId || query.data?.nextBeforeId)
  const listKpis: KpiStripTile[] = [
    {
      key: "batches",
      label: t("farmBatches.farmBatches"),
      value: rows.length.toLocaleString(locale),
      hint: isPaginated ? t("farmBatches.currentPage", { defaultValue: "Current page" }) : undefined,
      active: false,
    },
    {
      key: "live-headcount",
      label: t("farmBatches.liveHeadcount"),
      value: poultry.some((batch) => batch.liveHeadcount == null)
        ? "—"
        : poultry.reduce((sum, batch) => sum + (batch.liveHeadcount ?? 0), 0).toLocaleString(locale),
      tone: "info",
      active: false,
    },
    {
      key: "species",
      label: t("farmBatches.species"),
      value: new Set(poultry.map((batch) => batch.species).filter(Boolean)).size.toLocaleString(locale),
      active: false,
    },
    {
      key: "locations",
      label: t("batchFlow.location"),
      value: new Set(rows.map((batch) => batch.location).filter(Boolean)).size.toLocaleString(locale),
      active: false,
    },
  ]

  return (
    <section className="min-w-0 space-y-5" data-testid="farm-batches-workspace">
      <DashboardHeader
        title={title}
        description={t("farmBatches.trackAnimalsGrowthProcessingAndFarmCosts")}
        primaryAction={
          canCreate && query.isSuccess ? (
            <Button size="sm" onClick={() => setManualForm(true)}>
              <Plus className="size-4" aria-hidden="true" /> {t(query.data.workflows?.length ? "batchFlow.newJob" : "farmBatches.newBatch")}
            </Button>
          ) : undefined
        }
        secondaryAction={
          <>
            {canConfigure && query.isSuccess && (
              <Button size="sm" variant="outline" aria-expanded={setupOpen} onClick={() => setSetupOpen(!setupOpen)}>
                {t("batchFlow.setup")}
              </Button>
            )}
            {comparison && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={pinned ? undefined : showComparison}
                onClick={() => {
                  if (!pinned) return setShowComparison((current) => !current)
                  pinned.focus({ preventScroll: true })
                  pinned.scrollIntoView({ block: "nearest" })
                }}
              >
                {comparisonTitle}
              </Button>
            )}
            {canCreate && query.isSuccess && <ImportLink companyId={companyId} />}
            {slot}
          </>
        }
      />
      {setupOpen && canConfigure && query.isSuccess && (
        <WorkflowSetup companyId={companyId} workflows={query.data.workflows ?? []}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: ["farm-batches", scopeKey] })} />
      )}
      {query.data?.summary && (
        <nav className="flex flex-wrap items-center gap-2" aria-label={t("batchFlow.progress")}>
          <Button size="sm" variant={!jobs ? "default" : "outline"} aria-pressed={!jobs}
            onClick={() => router.push(farmBatchPath, { scroll: false })}>{t("batchFlow.all")}</Button>
          {jobFilters.map((key) => (
            <Button key={key} size="sm" variant={jobs === key ? "default" : "outline"} aria-pressed={jobs === key}
              onClick={() => router.push(farmPageHref(listScope, [], farmBatchPath, key), { scroll: false })}>
              {t(`batchFlow.filter_${key}`)} · {query.data.summary?.[key]}
            </Button>
          ))}
          <span className="text-sm text-muted-foreground sm:ml-auto">
            {t("batchFlow.companyTime", { minutes: query.data.summary.minutes })}
          </span>
        </nav>
      )}
      {canRead && query.isSuccess && rows.length > 0 && (
        <KpiStrip tiles={poultry.length ? listKpis : listKpis.filter(({ key }) => key !== "live-headcount" && key !== "species")} />
      )}
      {showComparison && !pinned && comparison}
      {permissionsReady === false || (canRead && query.isPending) ? (
        <FarmLoading />
      ) : !canRead ? (
        <FarmNotice message={t("batchFlow.denied")} />
      ) : query.isError ? (
        <FarmNotice message={t("farmBatches.loadBatchListFailed")} retry={() => void query.refetch()} />
      ) : rows.length ? (
        <div className={workspaceStyles.surface}>
          <Table viewportLabel={title}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("batchFlow.reference")}</TableHead>
                <TableHead>{t("batchFlow.subject")}</TableHead>
                <TableHead>{t("batchFlow.location")}</TableHead>
                <TableHead>{t("batchFlow.workflow")}</TableHead>
                <TableHead>{t("farmBatches.startDate")}</TableHead>
                {poultry.length > 0 && <TableHead className="text-right">{t("farmBatches.liveHeadcount")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((batch) => (
                <TableRow key={batch.id}>
                  <TableCell className="max-w-60 whitespace-normal wrap-anywhere">
                    <Link className={linkClass} href={detailHref(batch.id)}>
                      {batch.reference}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-40 whitespace-normal wrap-anywhere">
                    {batch.productName ?? batch.species}
                  </TableCell>
                  <TableCell className="max-w-52 whitespace-normal wrap-anywhere">
                    {batch.location}
                  </TableCell>
                  <TableCell className="max-w-56 whitespace-normal wrap-anywhere">
                    {batch.workflow ? (
                      <>
                        <p>{batch.workflow.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {batch.completedSteps ?? 0}/{batch.workflow.steps.length} · {batch.workflow.steps[batch.completedSteps ?? 0]?.name ?? t("batchFlow.done")}
                        </p>
                        {batch.pendingAction && <p className="mt-1 text-xs">{t(`batchFlow.status_${batch.pendingAction}`)}</p>}
                      </>
                    ) : t("batchFlow.classic")}
                  </TableCell>
                  <TableCell className="tabular-nums">{farmDateLabel(batch.startDate, locale)}</TableCell>
                  {poultry.length > 0 && <TableCell className="text-right tabular-nums">
                    {batch.liveHeadcount == null ? "—" : asOf && farmDate(asOf) && farmRecordId(batch.id) ? (
                      <Link
                        className={`${linkClass} inline-flex items-center gap-2 pointer-coarse:min-h-11`}
                        prefetch={false}
                        href={farmSnapshotHref(detailHref(batch.id), asOf, "metrics")}
                      >
                        {batch.liveHeadcount.toLocaleString(locale)}
                        <span className="text-xs text-primary">{t("farmBatches.metrics")}</span>
                        <span className="sr-only">{batch.reference}</span>
                      </Link>
                    ) : batch.liveHeadcount.toLocaleString(locale)}
                  </TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <FarmNotice
          message={
            jobs ? t("batchFlow.noJobs") : canCreate
              ? t(canConfigure ? "batchFlow.start" : "batchFlow.noJobs")
              : t("farmBatches.thisOperatingCompanyHasNoFarmBatches")
          }
        />
      )}
      {(beforeId || query.data?.nextBeforeId) && (
        <nav aria-label={t("batchFlow.progress")} className="flex flex-wrap gap-2">
          {beforeId && (
            <Button type="button" size="sm" variant="outline" onClick={() => router.push(farmPageHref(listScope, [], farmBatchPath, jobs), { scroll: false })}>
              {t("farmBatches.firstPage")}
            </Button>
          )}
          {beforeId && (
            <Button type="button" size="sm" variant="outline"
              onClick={() => router.push(farmPageHref(listScope, cursors.slice(0, -1), farmBatchPath, jobs), { scroll: false })}
            >
              {t("farmBatches.previousPage")}
            </Button>
          )}
          {query.data?.nextBeforeId && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                const next = query.data?.nextBeforeId
                if (next) router.push(farmPageHref(listScope, [...cursors, next], farmBatchPath, jobs), { scroll: false })
              }}
            >
              {t("farmBatches.nextPage")}
            </Button>
          )}
        </nav>
      )}
      {canRead && query.isSuccess && (
        <ModulePageComposition
          moduleId="farm-batches"
          pageId="batches"
          title={title}
          placement="insights"
          actionTarget={target}
          sections={[createPageContentSection({
            id: "farm-age-comparison",
            title: comparisonTitle,
            content: <div ref={setPinned} tabIndex={-1}>{comparison ?? t("farmBatches.metricsAreUnavailableForThisBatch")}</div>,
          })]}
        />
      )}
      {showForm && (
        <CreateFarmBatchForm
          workflows={query.data?.workflows}
          companyId={companyId}
          batches={query.data?.data}
          productNames={productNames}
          today={query.data?.asOf}
          onClose={closeForm}
          onSaved={(batch) => {
            setManualForm(false)
            void queryClient.invalidateQueries({ queryKey: ["farm-batches", scopeKey] })
            if (farmRecordId(batch.id)) router.push(detailHref(batch.id))
            else closeForm()
          }}
        />
      )}
    </section>
  )
}

type FormChoice = {
  initialKind: FarmEventKind
  existing?: FarmEvent
  prefill?: FarmPrefill
  requestId?: string
}

function FarmDetail({
  listScope,
  scopeKey,
  companyId,
  batchId,
  locale,
}: {
  listScope: string
  scopeKey: string
  companyId: string
  batchId: string
  locale: string
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const forms = useAssistantNativeForms()
  const reporter = useErpAiSelectionReporter()
  const queryClient = useQueryClient()
  const { checkPermission, permissionsReady } = useRBAC()
  const canRead = permissionsReady !== false && checkPermission("farm_batch", "read").allowed
  const canCreate = canRead && checkPermission("farm_batch", "create").allowed
  const [manualForm, setManualForm] = useState<FormChoice | null>(null)
  const openFromUrl = searchParams.get("form") === "new-event"
  const eventKind = selectedFarmEventKind(searchParams.get("eventKind"))
  const pending = forms?.pending
  const assistantFormPending =
    pending?.moduleId === "farm-batches" &&
    pending.tabId === "event" &&
    pending.targetRecordId === batchId
  const form = manualForm ?? (openFromUrl && !assistantFormPending ? { initialKind: eventKind } : null)
  const listHref = farmPageHref(listScope, farmPageCursors(searchParams, listScope), farmBatchPath, selectedJobFilter(searchParams))
  const asOf = farmDate(searchParams.get("asOf"))
  const view = selectedFarmView(searchParams.get("view"))
  const query = useQuery({
    queryKey: ["farm-batch", scopeKey, batchId, asOf],
    queryFn: ({ signal }) =>
      farmRequest<FarmBatchDetail>(farmApiPath(companyId, `/${batchId}`, asOf ? { asOf } : undefined), {
        signal,
      }),
    retry: false,
    enabled: canRead,
  })
  const batch = query.data
  const production = !usesFlockEvents(batch?.workflow)
  const canAdvance = canRead && checkPermission("farm_batch", "write").allowed
  const canWrite = canAdvance && !production
  const canReview = canAdvance && (checkPermission("company", "write").allowed || checkPermission("farm_batch", "approve").allowed)
  const reference = batch?.reference
  useEffect(() => {
    if (!forms || !pending || !assistantFormPending || !openFromUrl || permissionsReady === false)
      return
    if (!forms.isCurrent(pending.requestId)) {
      forms.settle(pending.requestId, "unavailable")
      return
    }
    if (!canWrite) {
      forms.settle(pending.requestId, "denied")
      return
    }
    if (query.isPending) return
    if (query.isError || !batch) {
      forms.settle(pending.requestId, "unavailable")
      return
    }
    if (manualForm) {
      forms.settle(pending.requestId, "busy")
      return
    }
    setManualForm({
      initialKind: eventKind,
      prefill: farmEventPrefill(eventKind, pending.prompt ?? ""),
      requestId: pending.requestId,
    })
    forms.settle(pending.requestId, "opened")
  }, [
    forms,
    pending,
    assistantFormPending,
    openFromUrl,
    permissionsReady,
    canWrite,
    query.isPending,
    query.isError,
    batch,
    manualForm,
    eventKind,
  ])
  useEffect(() => {
    if (!reporter || !reference || !canRead || production) return
    reporter.setSelection({
      activeTab: view,
      entityType: "farm_batch",
      entityId: batchId,
      selectionSummary: reference,
    })
    return () => reporter.clearSelection()
  }, [batchId, reference, canRead, production, reporter, view])

  function setParams(update: Record<string, string | undefined>, history: "replace" | "push" = "replace") {
    const params = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(update)) {
      if (value) params.set(key, value)
      else params.delete(key)
    }
    const query = params.toString()
    router[history](`${farmBatchPath}/${batchId}${query ? `?${query}` : ""}`, { scroll: false })
  }

  function closeForm() {
    setManualForm(null)
    if (openFromUrl) setParams({ form: undefined, eventKind: undefined })
  }

  if (permissionsReady === false || (canRead && query.isPending)) return <FarmLoading />
  if (!canRead) return <FarmNotice message={t("batchFlow.denied")} />
  if (query.isError || !batch) {
    return (
      <div className="space-y-4">
        <Link className={linkClass} href={listHref}>
          {t("farmBatches.backToFarmBatches")}
        </Link>
        <FarmNotice
          message={t("batchFlow.missing")}
          retry={() => void query.refetch()}
        />
      </div>
    )
  }
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["farm-batch", scopeKey, batchId] })
    void queryClient.invalidateQueries({ queryKey: ["farm-batches", scopeKey] })
  }
  const progress = batch.workflow && (
    <BatchProgress key={batch.revision} batch={batch} companyId={companyId} locale={locale}
      canReview={canReview} canComplete={canAdvance && !asOf && batch.startDate <= batch.asOf} onSaved={refresh} />
  )
  const onCorrect = canWrite
    ? (existing: FarmEvent) => setManualForm({ initialKind: existing.kind, existing })
    : undefined
  const events = batch.events.filter((event) => !asOf || event.businessDate <= asOf)
  const eventId = searchParams.get("eventId")
  const historyEventId = farmRecordId(eventId) ? eventId : null
  const processingEventsCount = events.filter((event) => event.kind === "processing").length
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 })
  const detailKpis: KpiStripTile[] = [
    {
      key: "live-headcount",
      label: t("farmBatches.liveHeadcount"),
      value: batch.liveHeadcount?.toLocaleString(locale) ?? "—",
      hint: `${t("farmBatches.liveAsOf")} ${farmDateLabel(batch.asOf, locale)}`,
      tone: "info",
      active: false,
    },
    {
      key: "events",
      label: t("farmBatches.events"),
      value: events.length.toLocaleString(locale),
      active: view === "overview",
      onSelect: () => setParams({ view: undefined }),
    },
    ...(batch.metrics
      ? [
          {
            key: "recorded-deaths",
            label: t("farmBatches.recordedDeaths"),
            value: batch.metrics.recordedDeaths.toLocaleString(locale),
            hint:
              batch.metrics.mortalityRate.status === "available"
                ? percent.format(batch.metrics.mortalityRate.value)
                : undefined,
            tone: (batch.metrics.recordedDeaths > 0 ? "warning" : "default") as KpiStripTile["tone"],
            active: view === "metrics",
            onSelect: () => setParams({ view: "metrics" }),
          },
          {
            key: "processing-yield",
            label: t("farmBatches.processingYield"),
            value:
              batch.metrics.processingYield.status === "available"
                ? percent.format(batch.metrics.processingYield.value)
                : "—",
            tone: (batch.metrics.processingYield.status === "available" ? "success" : "default") as KpiStripTile["tone"],
            active: view === "processing",
            onSelect: () => setParams({ view: "processing" }),
          },
        ]
      : []),
  ]
  return (
    <>
      <RecordPage
        breadcrumbs={[{ label: t("farmBatches.farmBatches"), href: listHref }, { label: batch.reference }]}
        title={batch.reference}
        subtitle={`${batch.productName ?? batch.species} · ${batch.location} · ${t("farmBatches.started", { date: farmDateLabel(batch.startDate, locale) })}`}
        testIdPrefix="farm-batch"
        activeTab={production && view !== "costs" ? "overview" : view}
        onTabChange={(target) => setParams({ view: target === "overview" ? undefined : target, eventId: undefined })}
        actions={
          canCreate || canWrite ? (
            <>
              {canCreate ? <ImportLink companyId={companyId} /> : null}
              {canWrite ? (
                <Button
                  size="sm"
                  onClick={() =>
                    setManualForm({ initialKind: view === "processing" ? "processing" : "intake" })
                  }
                >
                  <Plus className="size-4" aria-hidden="true" /> {t("farmBatches.recordEvent")}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
        guidance={
          <div className="space-y-3">
            {!production && <KpiStrip tiles={detailKpis} />}
            <div className={`${workspaceStyles.surface} flex flex-wrap items-end justify-between gap-3 px-4 py-3`}>
              {batch.liveHeadcount != null && <p className="text-xs text-muted-foreground">
                <span className="font-medium tabular-nums text-foreground">
                  {batch.liveHeadcount.toLocaleString(locale)}
                </span>{" "}
                {t("farmBatches.liveAsOf")}{" "}
                <span className="tabular-nums">{farmDateLabel(batch.asOf, locale)}</span>
              </p>}
              <ValidatedForm
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  setParams({ asOf: farmDate(fieldValue(new FormData(event.currentTarget), "asOf")) })
                }}
              >
                <FarmField
                  key={batch.asOf}
                  label={t("farmBatches.asOf")}
                  name="asOf"
                  type="date"
                  className="h-8 text-xs"
                  defaultValue={batch.asOf}
                />
                <Button size="sm" variant="outline" type="submit">
                  {t("farmBatches.apply")}
                </Button>
                {asOf && (
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    onClick={() => setParams({ asOf: undefined })}
                  >
                    {t("farmBatches.latest")}
                  </Button>
                )}
              </ValidatedForm>
            </div>
          </div>
        }
        rail={production ? undefined :
          <>
            <section
              className={workspaceStyles.surface}
              aria-label={t("farmBatches.summary", { defaultValue: "Batch summary" })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t("farmBatches.summary", { defaultValue: "Batch summary" })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.batchReference")}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{batch.reference}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.species")}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{batch.species}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.farmOrHouse")}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{batch.location}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.startDate")}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {farmDateLabel(batch.startDate, locale)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.asOf")}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {farmDateLabel(batch.asOf, locale)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.liveHeadcount")}</dt>
                  <dd className="min-w-0 truncate text-right font-semibold tabular-nums text-foreground">
                    {batch.liveHeadcount?.toLocaleString(locale) ?? "—"}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("farmBatches.revision")}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {batch.revision.toLocaleString(locale)}
                  </dd>
                </div>
              </dl>
            </section>
            <section
              className={workspaceStyles.surface}
              aria-label={t("common.related", { defaultValue: "Related" })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t("common.related", { defaultValue: "Related" })}
                </h2>
              </div>
              <div className="divide-y divide-divider text-[13px]">
                <button
                  type="button"
                  onClick={() => setParams({ view: undefined })}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.events")}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {events.length.toLocaleString(locale)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setParams({ view: "processing" })}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.processing")}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {processingEventsCount.toLocaleString(locale)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setParams({ view: "costs" })}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.costs")}</span>
                  <span className="shrink-0 text-muted-foreground">→</span>
                </button>
                <button
                  type="button"
                  onClick={() => setParams({ view: "metrics" })}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.metrics")}</span>
                  <span className="shrink-0 text-muted-foreground">→</span>
                </button>
                <button
                  type="button"
                  onClick={() => setParams({ view: "history" })}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.historySources")}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {events.length.toLocaleString(locale)}
                  </span>
                </button>
                <Link
                  href={listHref}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t("farmBatches.backToFarmBatches")}</span>
                  <span className="shrink-0 text-muted-foreground">→</span>
                </Link>
              </div>
            </section>
          </>
        }
        tabs={production ? [
          { id: "overview", label: t("batchFlow.workflow"), content: progress },
          { id: "costs", label: t("farmBatches.costs"), content: view === "costs" && (
            <div className="space-y-5">
              <LinkedPostedCosts workflow={batch.workflow} batchId={batch.id} companyId={companyId} scopeKey={scopeKey} asOf={batch.asOf} />
              <FarmNativeLinks view="costs" listScope={listScope} batch={batch} companyId={companyId}
                scopeKey={scopeKey} canWrite={canAdvance && !asOf} locale={locale} />
            </div>
          ) },
        ] : farmDetailViews.map((id) => ({
          id,
          label: t(views[id]),
          content:
            id !== view ? null : id === "overview" ? (
              <div className="space-y-4">
                {progress}
                <FarmEventTable events={events} locale={locale} onCorrect={onCorrect} />
              </div>
            ) : id === "history" ? (
              <FarmEventHistory
                key={historyEventId}
                scopeKey={scopeKey}
                companyId={companyId}
                batchId={batchId}
                events={events}
                locale={locale}
                initialEventId={historyEventId}
              />
            ) : id === "metrics" ? (
              <FarmMetricsView
                batch={batch}
                companyId={companyId}
                scopeKey={scopeKey}
                locale={locale}
                events={events}
                onOpenEvent={(eventId) => setParams({ view: "history", eventId }, "push")}
              />
            ) : (
              <FarmNativeLinks
                listScope={listScope}
                key={id}
                view={id}
                batch={batch}
                companyId={companyId}
                scopeKey={scopeKey}
                canWrite={canWrite}
                locale={locale}
              />
            ),
        }))}
      />
      {form && canWrite && (
        <FarmEventForm
          key={form.requestId ?? form.existing?.id ?? form.initialKind}
          companyId={companyId}
          batch={batch}
          initialKind={form.initialKind}
          existing={form.existing}
          prefill={form.prefill}
          onClose={closeForm}
          onSaved={() => {
            closeForm()
            refresh()
          }}
        />
      )}
    </>
  )
}

function FarmEventTable({
  events,
  locale,
  onCorrect,
}: {
  events: FarmEvent[]
  locale: string
  onCorrect?: (event: FarmEvent) => void
}) {
  const { t } = useTranslation()
  if (events.length === 0)
    return <FarmNotice message={t("farmBatches.noFarmEventsAreRecordedForThis")} />
  return (
    <div className={workspaceStyles.surface}>
      <Table viewportLabel={t("farmBatches.farmEvents")}>
        <TableHeader>
          <TableRow>
            <TableHead>{t("farmBatches.businessDate")}</TableHead>
            <TableHead>{t("farmBatches.event")}</TableHead>
            <TableHead>{t("farmBatches.details")}</TableHead>
            {onCorrect && <TableHead className="text-right">{t("farmBatches.actions")}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...events].reverse().map((event) => (
            <TableRow key={event.id}>
              <TableCell className="tabular-nums">{farmDateLabel(event.businessDate, locale)}</TableCell>
              <TableCell>{t(farmEventLabels[event.kind])}</TableCell>
              <TableCell className="max-w-64 whitespace-normal wrap-anywhere">
                {eventSummary(event, locale, t)}
              </TableCell>
              {onCorrect && (
                <TableCell className="text-right">
                  <Button type="button" size="sm" variant="ghost" onClick={() => onCorrect(event)}>
                    {t("farmBatches.correct")}
                  </Button>
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
