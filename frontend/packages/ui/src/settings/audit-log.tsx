"use client"

import { useCallback, useMemo, useState } from "react"
import { downloadCsv, rowsToCsv } from "../lib/export-csv"
import { useRBAC } from "@/lib/rbac-context"
import { useErpSession } from "@lumiere/erp-session"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import {
  useAuditLog,
  useCreateUserSession,
  useLogAuditEvent,
} from "@lumiere/query-hooks/hooks/auth"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ChevronRight, Download, RefreshCw, Rows3, Search, Waypoints, X } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { ActivityHeatmap } from "../charts/activity-heatmap"
import { EventHistogram } from "../charts/event-histogram"
import { ActivityTimeline, ActivityTimelineItem, dayHeading } from "../components/activity-timeline"
import { KpiStrip } from "../components/kpi-strip"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../components/sheet"
import { Skeleton } from "../components/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table"
import { ToggleGroup, ToggleGroupItem } from "../components/toggle-group"
import { AuditEventChanges, auditFieldLabel } from "../entity-views/audit-event-changes"
import { useIdentityLabelMap } from "../hooks/use-identity-label-map"
import {
  addDays, AUDIT_LOG_ROW_LIMIT, auditEvent, auditFieldNames, countByDay, dayKey, isAccessChange, timeBuckets,
  type ActivityKind, type AuditEvent,
} from "../lib/audit-log-model"
import { humanizeEnumValue } from "../lib/entity-row-values"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"
import { FormModal } from "../forms/form-modal"
import { createUserSessionForm, logAuditEventForm } from "../lib/settings-platform-form-configs"
import { mergeSelectOptionsForFields } from "../lib/form-config-merge"

const RANGES = [7, 30, 90, 365] as const
const TIMELINE_PAGE = 50

type KindFilter = "all" | "create" | "update" | "delete" | "access"

const KIND_VARIANT: { readonly [Kind in ActivityKind]: "success" | "warning" | "destructive" | "info" | "secondary" } = {
  create: "success", update: "warning", delete: "destructive", session: "info", other: "secondary",
}

function matchesKind(event: AuditEvent, filter: KindFilter): boolean {
  if (filter === "all") return true
  return filter === "access" ? isAccessChange(event) : event.kind === filter
}

function recordLabel(event: AuditEvent): string {
  return `${humanizeEnumValue(event.tableName)} #${event.recordId || "?"}`
}

function fieldSummary(event: AuditEvent): string {
  const names = auditFieldNames(event).map(auditFieldLabel)
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ")
}

function ActionBadge({ event }: { event: AuditEvent }) {
  return <Badge variant={KIND_VARIANT[event.kind]} className="font-mono">{event.action || "EVENT"}</Badge>
}

interface AuditEventSheetProps {
  event: AuditEvent | null
  actor: string
  time: string
  onClose: () => void
}

function AuditEventSheet({ event, actor, time, onClose }: AuditEventSheetProps) {
  const { t } = useTranslation()
  const facts = event ? [
    { label: t("settings.auditLog.time"), value: time },
    { label: t("settings.auditLog.actor"), value: actor },
    { label: t("settings.auditLog.actorIdentity"), value: event.actor, mono: true },
    { label: t("settings.auditLog.eventId"), value: event.id, mono: true },
    { label: t("settings.auditLog.session"), value: event.sessionId, mono: true },
    { label: t("settings.auditLog.ipAddress"), value: event.ipAddress, mono: true },
    { label: t("settings.auditLog.userAgent"), value: event.userAgent },
  ].filter(({ value }) => value) : []
  return (
    <Sheet open={event !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      {event && (
        <SheetContent size="form" layout="bounded" data-testid="audit-log-detail">
          <SheetHeader>
            <SheetTitle tabIndex={-1}>{recordLabel(event)}</SheetTitle>
            <SheetDescription className="flex flex-wrap items-center gap-2"><ActionBadge event={event} />{time}</SheetDescription>
          </SheetHeader>
          <SheetBody className="space-y-(--group-gap)">
            <section className="space-y-3">
              <h3 className={workspaceStyles.sectionTitle}>{t("recordChanges.title")}</h3>
              <AuditEventChanges event={event} />
            </section>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 border-t border-divider pt-(--section-gap) text-sm">
              {facts.map(({ label, value, mono }) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className={cn("min-w-0 [overflow-wrap:anywhere]", mono && "font-mono text-xs leading-5")}>{value}</dd>
                </div>
              ))}
            </dl>
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  )
}

export function AuditLog() {
  const { t, i18n } = useTranslation()
  const locale = i18n?.resolvedLanguage ?? i18n?.language
  const { organizationId } = useErpSession()
  const orgReady = hasValidOrganizationId(organizationId)
  const orgBigInt = orgReady ? BigInt(organizationId) : 0n
  const auditQuery = useAuditLog(orgBigInt)
  const logAuditEvent = useLogAuditEvent(orgBigInt)
  const createUserSession = useCreateUserSession(orgBigInt)
  const { data: companies = [] } = useCompanies(organizationId ?? 0, orgReady)
  const { checkPermission } = useRBAC()
  const canManageAudit = checkPermission("admin:audit-log", "manage").allowed
  const canLogAuditEvent = checkPermission("audit_rule", "create").allowed

  const companySelectOptions = useMemo(
    () =>
      companies.map((company) => ({
        value: String(company.id),
        label: String(company.name ?? company.id),
      })),
    [companies],
  )

  const logAuditFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(logAuditEventForm(t), {
        companyId: companySelectOptions,
      }),
    [t, companySelectOptions],
  )

  const [searchQuery, setSearchQuery] = useState("")
  const [actorFilter, setActorFilter] = useState("all")
  const [tableFilter, setTableFilter] = useState("all")
  const [kindFilter, setKindFilter] = useState<KindFilter>("all")
  const [range, setRange] = useState<number>(90)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [view, setView] = useState<"table" | "timeline">("table")
  const [timelineCount, setTimelineCount] = useState(TIMELINE_PAGE)
  const [openEvent, setOpenEvent] = useState<AuditEvent | null>(null)
  const [adminModal, setAdminModal] = useState<"log" | "session" | null>(null)
  const [adminError, setAdminError] = useState<string | null>(null)

  const identityLabels = useIdentityLabelMap(orgBigInt)
  const actorNotRecorded = t("settings.auditLog.actorNotRecorded")
  const actorLabel = useCallback((actor: string) => {
    if (!actor) return actorNotRecorded
    return identityLabels.get(actor) ?? identityLabels.get(`0x${actor}`) ?? `${actor.slice(0, 8)}…${actor.slice(-6)}`
  }, [identityLabels, actorNotRecorded])

  const events = useMemo(
    () => (auditQuery.data ?? []).map(auditEvent)
      .sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0)),
    [auditQuery.data],
  )
  const actors = useMemo(
    () => [...new Set(events.map(({ actor }) => actor))]
      .map((actor) => ({ value: actor || "none", label: actorLabel(actor) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [events, actorLabel],
  )
  const tables = useMemo(
    () => [...new Set(events.map(({ tableName }) => tableName))].filter(Boolean).sort(),
    [events],
  )

  // The read stops at a fixed number of rows, so days before the oldest one are unknown rather than quiet.
  const loadedFrom = events.length >= AUDIT_LOG_ROW_LIMIT
    ? events.filter(({ occurredAt }) => occurredAt).at(-1)?.occurredAt ?? undefined : undefined
  const now = new Date()
  const today = addDays(now, 0)
  const tomorrow = addDays(now, 1)
  const rangeStart = addDays(now, 1 - range)

  const search = searchQuery.trim().toLowerCase()
  const inScope = events.filter((event) => {
    if (event.occurredAt && event.occurredAt < rangeStart) return false
    if (actorFilter !== "all" && (event.actor || "none") !== actorFilter) return false
    if (tableFilter !== "all" && event.tableName !== tableFilter) return false
    if (!search) return true
    return [
      event.id, event.action, event.tableName, recordLabel(event), actorLabel(event.actor), event.actor, event.ipAddress,
      event.rawBefore, event.rawAfter, ...event.changedFields,
      ...event.changes.flatMap(({ field, before, after }) => [field, before, after]),
    ].some((value) => value?.toLowerCase().includes(search))
  })
  const ofKind = inScope.filter((event) => matchesKind(event, kindFilter))
  const onDay = (event: AuditEvent) => !selectedDay || (event.occurredAt !== null && dayKey(event.occurredAt) === selectedDay)
  const visible = ofKind.filter(onDay)
  const kindScope = inScope.filter(onDay)
  const dates = ofKind.map(({ occurredAt }) => occurredAt)

  const selectedDate = selectedDay ? new Date(`${selectedDay}T00:00:00`) : null
  const selectedLabel = selectedDate?.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
  const hourly = selectedDate ? timeBuckets(dates, selectedDate, addDays(selectedDate, 1), 24) : null

  const dateTime = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })
  const timeOnly = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
  const formatTime = (event: AuditEvent) => event.occurredAt ? dateTime.format(event.occurredAt) : t("settings.auditLog.timeNotRecorded")

  const filtered = search !== "" || actorFilter !== "all" || tableFilter !== "all" || kindFilter !== "all" || selectedDay !== null
  const clearFilters = () => {
    setSearchQuery("")
    setActorFilter("all")
    setTableFilter("all")
    setKindFilter("all")
    setSelectedDay(null)
  }

  const tiles = (["all", "create", "update", "delete", "access"] as const).map((key) => ({
    key,
    label: t(`settings.auditLog.kinds.${key}`),
    value: kindScope.filter((event) => matchesKind(event, key)).length,
    active: kindFilter === key,
    onSelect: () => setKindFilter(key),
  }))

  const handleExport = () => {
    const csv = rowsToCsv(
      ["Event ID", "Timestamp", "Actor", "Actor identity", "Action", "Table", "Record ID", "Changed fields", "Before", "After", "IP", "User agent"],
      visible.map((event) => [
        event.id, event.occurredAt?.toISOString() ?? "", actorLabel(event.actor), event.actor, event.action, event.tableName, event.recordId,
        auditFieldNames(event).join(", "),
        event.rawBefore ?? event.changes.flatMap(({ field, before }) => before == null ? [] : [`${field}=${before}`]).join("; "),
        event.rawAfter ?? event.changes.flatMap(({ field, after }) => after == null ? [] : [`${field}=${after}`]).join("; "),
        event.ipAddress, event.userAgent,
      ]),
    )
    downloadCsv(`audit-log-${dayKey(new Date())}`, csv)
  }

  return (
    <div className="min-w-0 space-y-(--group-gap)" data-testid="audit-log-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={workspaceStyles.pageDescription}>{t("settings.auditLog.description")}</p>
        <div className="flex flex-wrap gap-2">
          {canLogAuditEvent && orgReady ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setAdminError(null)
                setAdminModal("log")
              }}
            >
              {t("settings.adminOps.audit.logEventButton")}
            </Button>
          ) : null}
          {canManageAudit && orgReady ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setAdminError(null)
                setAdminModal("session")
              }}
            >
              {t("settings.adminOps.sessions.createButton")}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={handleExport} disabled={visible.length === 0}>
            <Download aria-hidden="true" />
            {t("settings.auditLog.exportCsv")}
          </Button>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_14rem] sm:max-w-xs">
          <Search aria-hidden="true" className="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t("settings.auditLog.searchPlaceholder")}
            placeholder={t("settings.auditLog.searchPlaceholder")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="ps-9"
            data-testid="audit-log-search"
          />
        </div>
        <Select value={actorFilter} onValueChange={setActorFilter}>
          <SelectTrigger className="w-44" aria-label={t("settings.auditLog.actor")} data-testid="audit-log-actor">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("settings.auditLog.allActors")}</SelectItem>
            {actors.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={tableFilter} onValueChange={setTableFilter}>
          <SelectTrigger className="w-44" aria-label={t("settings.auditLog.record")} data-testid="audit-log-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("settings.auditLog.allRecords")}</SelectItem>
            {tables.map((table) => <SelectItem key={table} value={table}>{humanizeEnumValue(table)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={String(range)} onValueChange={(value) => { setRange(Number(value)); setSelectedDay(null) }}>
          <SelectTrigger className="w-40" aria-label={t("settings.auditLog.period")} data-testid="audit-log-range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGES.map((days) => <SelectItem key={days} value={String(days)}>{t("settings.auditLog.lastDays", { count: days })}</SelectItem>)}
          </SelectContent>
        </Select>
        {filtered && (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X aria-hidden="true" />{t("settings.auditLog.clearFilters")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ms-auto"
          aria-label={t("settings.auditLog.refresh")}
          disabled={auditQuery.isFetching}
          onClick={() => { void auditQuery.refetch() }}
        >
          <RefreshCw aria-hidden="true" className={cn(auditQuery.isFetching && "animate-spin motion-reduce:animate-none")} />
        </Button>
      </div>

      {auditQuery.isLoading ? (
        <div role="status" aria-label={t("settings.auditLog.loading")} className="space-y-(--group-gap)">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      ) : auditQuery.isError ? (
        <div role="alert" className={cn(workspaceStyles.surface, "flex flex-wrap items-center gap-3 p-(--panel-padding) text-sm")}>
          <p className="text-destructive">{auditQuery.error instanceof Error ? auditQuery.error.message : t("settings.auditLog.loadFailed")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { void auditQuery.refetch() }}>{t("common.retry")}</Button>
        </div>
      ) : (
        <>
          <section className={cn(workspaceStyles.surface, "min-w-0 space-y-4 p-(--panel-padding)")} aria-label={t("settings.auditLog.volume")}>
            <h3 className={workspaceStyles.sectionTitle}>{t("settings.auditLog.volume")}</h3>
            {range === 7 ? (
              <EventHistogram label={t("settings.auditLog.volume")} axis="date" buckets={timeBuckets(dates, rangeStart, tomorrow, 28)} />
            ) : (
              <ActivityHeatmap
                label={t("settings.auditLog.volume")}
                counts={countByDay(dates)}
                from={rangeStart}
                to={today}
                loadedFrom={loadedFrom && dayKey(loadedFrom)}
                selectedDay={selectedDay}
                onSelectDay={setSelectedDay}
              />
            )}
            {hourly && selectedLabel && (
              <div className="space-y-3 border-t border-divider pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-medium">{selectedLabel}</h4>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedDay(null)}>
                    <X aria-hidden="true" />{t("settings.auditLog.showAllDays")}
                  </Button>
                </div>
                <EventHistogram label={selectedLabel} axis="time" buckets={hourly} />
              </div>
            )}
            {loadedFrom && (
              <p className="text-xs text-muted-foreground" data-testid="audit-log-coverage">
                {t("settings.auditLog.coverage", { count: AUDIT_LOG_ROW_LIMIT, date: dateTime.format(loadedFrom) })}
              </p>
            )}
          </section>

          <KpiStrip tiles={tiles} />

          <section className={cn(workspaceStyles.surface, "min-w-0 overflow-hidden")} aria-label={t("settings.auditLog.eventList")}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider px-(--panel-padding) py-2">
              <h3 className={workspaceStyles.sectionTitle} aria-live="polite">{t("settings.auditLog.activityLog", { count: visible.length })}</h3>
              <ToggleGroup
                variant="outline"
                size="sm"
                aria-label={t("settings.auditLog.view")}
                value={[view]}
                onValueChange={([next]) => { if (next === "table" || next === "timeline") setView(next) }}
              >
                <ToggleGroupItem value="table"><Rows3 aria-hidden="true" />{t("settings.auditLog.table")}</ToggleGroupItem>
                <ToggleGroupItem value="timeline"><Waypoints aria-hidden="true" />{t("settings.auditLog.timeline")}</ToggleGroupItem>
              </ToggleGroup>
            </div>
            {visible.length === 0 ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center text-sm text-muted-foreground" data-testid="audit-log-empty">
                <p>{t(filtered ? "settings.auditLog.noMatches" : "settings.auditLog.empty")}</p>
                {filtered && <Button type="button" variant="outline" size="sm" onClick={clearFilters}>{t("settings.auditLog.clearFilters")}</Button>}
              </div>
            ) : view === "table" ? (
              <div data-testid="audit-log-list">
                <Table bounded viewportLabel={t("settings.auditLog.eventList")}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("settings.auditLog.time")}</TableHead>
                      <TableHead>{t("settings.auditLog.action")}</TableHead>
                      <TableHead>{t("settings.auditLog.record")}</TableHead>
                      <TableHead>{t("settings.auditLog.changedFields")}</TableHead>
                      <TableHead>{t("settings.auditLog.actor")}</TableHead>
                      <TableHead><span className="sr-only">{t("settings.auditLog.viewDetails")}</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((event) => (
                      <TableRow
                        key={event.id}
                        data-testid={`audit-log-entry-${event.id}`}
                        className="cursor-pointer"
                        onClick={() => setOpenEvent(event)}
                      >
                        <TableCell className="whitespace-nowrap tabular-nums text-muted-foreground">
                          <time dateTime={event.occurredAt?.toISOString()}>{formatTime(event)}</time>
                        </TableCell>
                        <TableCell><ActionBadge event={event} /></TableCell>
                        <TableCell className="whitespace-nowrap font-medium">{recordLabel(event)}</TableCell>
                        <TableCell className="max-w-72 truncate text-muted-foreground" title={auditFieldNames(event).map(auditFieldLabel).join(", ")}>
                          {fieldSummary(event) || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap" title={event.actor}>{actorLabel(event.actor)}</TableCell>
                        <TableCell className="text-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${t("settings.auditLog.viewDetails")}: ${event.action} ${recordLabel(event)}`}
                            onClick={(click) => { click.stopPropagation(); setOpenEvent(event) }}
                          >
                            <ChevronRight aria-hidden="true" className="rtl:-scale-x-100" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="p-(--panel-padding)">
                <ActivityTimeline data-testid="audit-log-list">
                  {visible.slice(0, timelineCount).map((event, index) => (
                    <ActivityTimelineItem
                      key={event.id}
                      kind={event.kind}
                      day={dayHeading(event.occurredAt, visible[index - 1]?.occurredAt, locale)}
                      data-testid={`audit-log-entry-${event.id}`}
                    >
                      <button
                        type="button"
                        onClick={() => setOpenEvent(event)}
                        className="w-full min-w-0 space-y-0.5 rounded-sm text-start text-sm hover:[&_strong]:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <span className="block [overflow-wrap:anywhere]">
                          <strong className="font-medium underline-offset-4">{recordLabel(event)}</strong>
                          <span className="text-muted-foreground"> · {event.action} · </span>
                          {actorLabel(event.actor)}
                        </span>
                        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          <time className="tabular-nums" dateTime={event.occurredAt?.toISOString()}>
                            {event.occurredAt ? timeOnly.format(event.occurredAt) : t("settings.auditLog.timeNotRecorded")}
                          </time>
                          {fieldSummary(event) && ` · ${fieldSummary(event)}`}
                        </span>
                      </button>
                    </ActivityTimelineItem>
                  ))}
                </ActivityTimeline>
                {visible.length > timelineCount && (
                  <Button type="button" variant="outline" size="sm" onClick={() => setTimelineCount((count) => count + TIMELINE_PAGE)}>
                    {t("common.showMoreRemaining", { count: visible.length - timelineCount })}
                  </Button>
                )}
              </div>
            )}
          </section>
        </>
      )}

      <AuditEventSheet
        event={openEvent}
        actor={openEvent ? actorLabel(openEvent.actor) : ""}
        time={openEvent ? formatTime(openEvent) : ""}
        onClose={() => setOpenEvent(null)}
      />

      {adminModal ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setAdminModal(null)
              setAdminError(null)
            }
          }}
          config={adminModal === "log" ? logAuditFormConfig : createUserSessionForm(t)}
          isPending={logAuditEvent.isPending || createUserSession.isPending}
          closeOnSubmit={false}
          submitError={adminError}
          onSubmit={async (data) => {
            setAdminError(null)
            try {
              if (adminModal === "log") {
                const changedRaw = String(data.changedFields ?? "")
                const companyRaw = data.companyId
                const companyId =
                  companyRaw != null && String(companyRaw).trim() !== ""
                    ? (typeof companyRaw === "object" ? null : companyRaw)
                    : null
                await logAuditEvent.mutateAsync({
                  companyId: companyId as string | number | bigint | null,
                  tableName: String(data.tableName ?? ""),
                  recordId: data.recordId as string | number,
                  action: String(data.action ?? ""),
                  oldValues: data.oldValues ? String(data.oldValues) : null,
                  newValues: data.newValues ? String(data.newValues) : null,
                  changedFields: changedRaw
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                  sessionId: null,
                  ipAddress: null,
                  userAgent: null,
                  metadata: null,
                })
              } else {
                const expiresRaw = String(data.expiresAt ?? "").trim()
                const millis = Date.parse(expiresRaw)
                if (!Number.isFinite(millis)) throw new Error("expiresAt must be a valid date/time")
                await createUserSession.mutateAsync({
                  sessionToken: String(data.sessionToken ?? ""),
                  ipAddress: data.ipAddress ? String(data.ipAddress) : null,
                  userAgent: data.userAgent ? String(data.userAgent) : null,
                  deviceInfo: null,
                  expiresAtMicros: BigInt(millis) * 1000n,
                  metadata: null,
                })
              }
              setAdminModal(null)
            } catch (error) {
              setAdminError(error instanceof Error ? error.message : String(error))
            }
          }}
        />
      ) : null}
    </div>
  )
}
