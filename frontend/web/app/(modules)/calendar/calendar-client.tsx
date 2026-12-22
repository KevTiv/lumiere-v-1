"use client"
import { useFormalWork } from "../formalities/work-list"
import { asDeadline, href, openWork } from "../formalities/work"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { calendarModuleConfig } from "@/lib/module-dashboard-configs"
import { useCalendarModuleSubscription } from "@/lib/module-subscription-hooks"
import { toCreateCalendarEventParams } from "@/lib/calendar-create-params"
import { toCreateActivityParams } from "@/lib/crm-create-params"
import { WhatsAppHandoff, recordHistoryUse, verifyHistoryUse } from "../../../components/whatsapp-handoff"
import type { HistoryItem } from "@/app/(modules)/messages/whatsapp-history-types"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { CalendarClock, Plus } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { useCalendarEvents, useCalendarActivities, useCalendarContacts, useCreateCalendarEvent, useUpdateCalendarEvent, useDeleteCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import type { CalendarEvent as StdbCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import { useCreateActivity } from "@lumiere/query-hooks/hooks/crm"
import type { FormConfig, CalendarEvent as UICalendarEvent } from "@lumiere/ui"
import { FormModal, ModuleView, newCalendarEventForm, newActivityForm, MissingOrganization } from "@lumiere/ui"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { calendarDate, calendarDayKey, calendarMode, shiftCalendarDate, shiftCalendarMonth } from "@lumiere/ui/lib/calendar-dates"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import type { EntityColumn, EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { CalendarView } from "../../../../packages/ui/src/calendar-components/calendar-view"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { calendarEventCreationDefaults, calendarEventForView, calendarEventHref, eventAttendees, eventBoundaryLabel, eventInputValue, eventStateTag, eventText, updateCalendarEventParams } from "./calendar-event"
import { withInlineEdits } from "@lumiere/ui/lib/with-inline-edits"
import { variantTag } from "@lumiere/erp-workflows"
import { useCalendarTimezone } from "@/lib/use-calendar-timezone"
import { requiredInlineText } from "@/lib/inline-edit-params"
import { CalendarImport } from "./calendar-import"
import { CalendarSyncPanel } from "./calendar-sync-panel"
import { calendarSyncScope } from "./calendar-sync"
import { ActivityPlanner } from "./activity-planner"
import { blockActivityId, plannableActivities } from "./activity-block"
import { historyEventDefaults, historyMetadata, prefillActivity, saveHistoryDraft, type HistoryTarget } from "./whatsapp-draft"
import { identityKey } from "../crm/my-activities"

interface CalendarClientProps {
  initialEvents?: StdbCalendarEvent[]
  organizationId?: number
}

type CalendarClientLoadedProps = Omit<CalendarClientProps, "organizationId"> & {
  organizationId: number
}

export function CalendarClient(props: CalendarClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <CalendarClientLoaded {...props} organizationId={props.organizationId} />
}

function CalendarClientLoaded({ initialEvents, organizationId }: CalendarClientLoadedProps) {
  useCalendarModuleSubscription()
  const { t, i18n } = useTranslation()
  const session = useErpSession()
  const formal = useFormalWork()
  const calendarTimezone = useCalendarTimezone()
  const { timeZone } = calendarTimezone
  const { checkPermission, currentUser, roles, policies, permissionsReady } = useRBAC()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [initialDate] = useState(() => new Date())
  const updateParams = useCallback((values: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(params.toString())
    for (const [key, value] of Object.entries(values)) {
      if (value == null || value === "") next.delete(key)
      else next.set(key, value)
    }
    const href = `${pathname}?${next}`
    // Next observes native history updates. Presentation-only replacements must
    // not make a controlled search input wait for an RSC navigation per key.
    if (replace) window.history.replaceState(window.history.state, "", href)
    else router.push(href, { scroll: false })
  }, [params, pathname, router])
  const viewMode = calendarMode(params.get("calendarView"))
  const currentDate = calendarDate(params.get("calendarDate"), initialDate, timeZone)
  const selectedDate = params.has("calendarDay") ? calendarDate(params.get("calendarDay"), currentDate, timeZone) : null
  const newEventDay = calendarDayKey(selectedDate ?? currentDate, timeZone)
  const searchTerm = params.get("calendarSearch") ?? ""
  const selectedEventId = params.get("calendarEvent")
  const setSelectedEventId = useCallback((id: string | null) => updateParams({ calendarEvent: id }), [updateParams])
  const scopeKey = JSON.stringify([organizationId, session.organizationId, session.identity, session.activeCompanyId, currentUser, roles, policies])
  const scopeReady = session.organizationId === organizationId && session.activeCompanyReady === true && Boolean(session.identity) && session.identity !== "unknown" && permissionsReady === true && currentUser?.id === session.identity
  const canCreateEvent = scopeReady && calendarTimezone.ready && checkPermission("calendar_event", "create").allowed
  const canEditEvent = scopeReady && calendarTimezone.ready && checkPermission("calendar_event", "write").allowed
  const canDeleteEvent = scopeReady && checkPermission("calendar_event", "delete").allowed
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const moduleConfig = useMemo(() => calendarModuleConfig(t), [t])
  const { orgId } = orgBigInts(organizationId)
  const syncScope = useMemo(() => scopeReady ? calendarSyncScope(orgId, session.activeCompanyId, session.identity) : null,
    [scopeReady, orgId, session.activeCompanyId, session.identity])
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string; eventId?: string; history?: HistoryItem } | null>(null)
  const [savingDraft, setSavingDraft] = useState(false)
  const activeScope = useRef<string | null>(null)
  const historyId = params.get("whatsappHistory")
  const activeHistoryId = useRef<string | null>(null)
  useLayoutEffect(() => {
    activeScope.current = scopeReady ? scopeKey : null
    activeHistoryId.current = historyId
    return () => { activeScope.current = null; activeHistoryId.current = null }
  }, [scopeReady, scopeKey, historyId])
  const [formModalKey, setFormModalKey] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (quickActionForm != null) {
      setFormModalKey((k) => k + 1)
    }
  }, [quickActionForm])
  const readScope = { key: scopeKey, enabled: scopeReady }
  const eventsQuery = useCalendarEvents(orgId, initialEvents, readScope)
  const activitiesQuery = useCalendarActivities(orgId, readScope)
  const eventsRead = moduleCollection({ ...eventsQuery, isLoading: !scopeReady || !calendarTimezone.ready || eventsQuery.isLoading })
  const events = scopeReady && eventsRead.state.status === "ready" ? eventsRead.rows : []
  const eventRecordsTab = params.get("tab") === "events"
  const contactsQuery = useCalendarContacts(orgId, {
    ...readScope,
    enabled: scopeReady && eventsRead.state.status === "ready" && (eventRecordsTab || selectedEventId != null),
  })
  const contactsRead = moduleCollection(contactsQuery)
  const contacts = useMemo(() => scopeReady && contactsRead.state.status === "ready"
    ? contactsRead.rows.map((contact) => ({
        id: contact.id,
        name: contact.name,
        displayName: "displayName" in contact ? contact.displayName : undefined,
        display_name: "display_name" in contact ? contact.display_name : undefined,
      }))
    : [], [scopeReady, contactsRead.state.status, contactsRead.rows])
  const returnContext = params.size ? `${pathname}?${params}` : pathname
  const openNewEvent = useCallback(() => setQuickActionForm({
    form: newCalendarEventForm(t, calendarEventCreationDefaults(newEventDay), "create", timeZone),
    action: "createEvent",
  }), [newEventDay, t, timeZone])
  const activitiesRead = moduleCollection({ ...activitiesQuery, isLoading: !scopeReady || activitiesQuery.isLoading })
  const activities = scopeReady && activitiesRead.state.status === "ready" ? activitiesRead.rows : []
  const canPlan = canCreateEvent && eventsRead.state.status === "ready" && activitiesRead.state.status === "ready"
  const planActivity = params.get("planActivity")
  const planBlock = params.get("planBlock")
  const planIds = useMemo(() => new Set(plannableActivities(activities, session.identity ?? "").map(row => String(row.id))), [activities, session.identity])
  const activityTypes = useQuery({
    queryKey: ["activity-types", organizationId, "calendar-workspace", scopeKey],
    queryFn: () => fetchQueryList("/api/query/activity-types", "Could not load activity types"),
    enabled: scopeReady && checkPermission("activity", "create").allowed,
    staleTime: 60_000,
  })
  const activityTypeOptions = useMemo(() => scopeReady && activityTypes.isSuccess
    ? activityTypes.data.filter(row => row.isActive === true).map(row => ({ value: String(row.id), label: String(row.name) }))
    : [], [activityTypes.data, activityTypes.isSuccess, scopeReady])
  const activityForm = useMemo(() => newActivityForm(t, activityTypeOptions), [t, activityTypeOptions])
  const canCreateActivity = scopeReady && activitiesRead.state.status === "ready" && checkPermission("activity", "create").allowed && activityTypeOptions.length > 0
  const createCalendarEvent = useCreateCalendarEvent(orgId)
  const updateCalendarEvent = useUpdateCalendarEvent(orgId)
  const deleteCalendarEvent = useDeleteCalendarEvent(orgId)
  const createActivity = useCreateActivity(orgId)

  const liveSections = useMemo(() => {
    const confirmed = events?.filter((e) => eventStateTag(e) === "confirmed").length
    const drafts = events.filter((event) => eventStateTag(event) === "draft").length
    const allDay = events?.filter((e) => e.allday).length

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                { label: t("calendar.dashboard.totalEvents"), value: String(events.length), icon: "Calendar" },
                { label: t("calendar.dashboard.confirmed"), value: String(confirmed), icon: "CheckCircle" },
                { label: t("calendar.dashboard.allDayEvents"), value: String(allDay), icon: "Sun" },
                { label: t("calendar.dashboard.draftEvents"), value: String(drafts), icon: "Clock" },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            new_event: () => setQuickActionForm({ form: newCalendarEventForm(t, calendarEventCreationDefaults(newEventDay), "create", timeZone), action: "createEvent" }),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
            },
          }
        }
        return w
          })
  }, [events, moduleConfig, t, newEventDay, timeZone])

  const renderEventBoundary = useCallback(
    (boundary: "start" | "stop"): NonNullable<EntityColumn["render"]> =>
      (_value, row) => eventBoundaryLabel({ start: row.start, stop: row.stop, allday: row.allday }, boundary, i18n.language, timeZone),
    [i18n.language, timeZone],
  )

  const config = useMemo(
    () => ({
      ...moduleConfig,
      tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
        if (tab.id === "activities") {
          const activityView = tab.entityConfig?.view
          return {
            ...tab,
            label: t("calendar.activitiesTab"),
            entityConfig: canPlan && tab.entityConfig && activityView?.mode === "table" ? {
              ...tab.entityConfig,
              view: {
                ...activityView,
                columns: [...activityView.columns, {
                  key: "reserveTime",
                  label: t("calendar.plan.column", { defaultValue: "Calendar" }),
                  render: (_: unknown, row: EntityRow) => planIds.has(String(row.id)) ? (
                    <Button size="sm" variant="outline" onClick={event => {
                      event.stopPropagation()
                      updateParams({ planActivity: String(row.id), planBlock: null })
                    }}>
                      {t("calendar.plan.reserve", { defaultValue: "Reserve time" })}
                    </Button>
                  ) : null,
                }],
              },
            } : tab.entityConfig,
            createForm: canCreateActivity ? activityForm : undefined,
            createPermission: { resource: "activity", action: "create" as const },
          }
        }
        if (tab.id === "events") {
          return {
            ...tab,
            description: t("calendar.workspace.listTimezone", { defaultValue: "Event times use {{timezone}}. All-day events display dates.", timezone: timeZone }),
            createForm: newCalendarEventForm(t, calendarEventCreationDefaults(newEventDay), "create", timeZone),
            createPermission: { resource: "calendar_event", action: "create" as const },
            entityConfig: tab.entityConfig
              ? withInlineEdits({ ...tab.entityConfig, view: "columns" in tab.entityConfig.view ? { ...tab.entityConfig.view, columns: tab.entityConfig.view.columns.map((column) => column.key === "start" || column.key === "stop" ? { ...column, render: renderEventBoundary(column.key) } : column) } : tab.entityConfig.view }, {
                  name: {
                    kind: "text",
                    save: async (row, value) => {
                      const name = requiredInlineText(
                        value,
                        t("calendar.inlineEdit.nameRequired", { defaultValue: "An event needs a title" }),
                      )
                      await updateCalendarEvent.mutateAsync({ eventId: row.id as string | number, params: { name } })
                    },
                  },
                })
              : tab.entityConfig,
            recordSheet: {
              titleKey: "name",
              auditTableName: "calendar_event",
              discussion: {},
              openHref: (row: EntityRow) => calendarEventHref({ id: row.id }, returnContext),
              detailConfig: {
                mode: "detail" as const,
                sections: [
                  {
                    id: "event",
                    fields: [
                      { key: "start", label: t("calendar.events.columns.start"), type: "datetime" as const, render: renderEventBoundary("start") },
                      { key: "stop", label: t("calendar.events.columns.stop"), type: "datetime" as const, render: renderEventBoundary("stop") },
                      { key: "location", label: t("calendar.events.columns.location"), render: (value: unknown) => eventText(value) ?? "—" },
                      { key: "partnerIds", label: t("calendar.eventDetail.attendees", { defaultValue: "Attendees" }), render: (_: unknown, row: EntityRow) =>
                        <span className="[overflow-wrap:anywhere]">{eventAttendees({ partner_ids: row.partner_ids, partnerIds: row.partnerIds }, contacts).map(({ label }) => label).join(", ") || t("calendar.eventDetail.noAttendees", { defaultValue: "No attendees" })}</span> },
                      { key: "description", type: "markdown" as const, label: t("calendar.forms.newEvent.fields.description", { defaultValue: "Description" }), render: (value: unknown, row: EntityRow) => blockActivityId(row) ? t("calendar.plan.block", { defaultValue: "Activity time block" }) : eventText(value) },
                    ],
                  },
                ],
              },
            },
          }
        }
        if (tab.id === "calendar") {
          const uiEvents = events.map((event) => calendarEventForView({
            id: event.id,
            name: event.name,
            description: blockActivityId(event) ? t("calendar.plan.block", { defaultValue: "Activity time block" }) : event.description,
            location: event.location,
            start: event.start,
            stop: event.stop,
            allday: event.allday,
            state: event.state,
            privacy: event.privacy,
            recurrency: "recurrency" in event ? event.recurrency : undefined,
            rrule: "rrule" in event ? event.rrule : undefined,
            partnerIds: "partnerIds" in event ? event.partnerIds : undefined,
            partner_ids: "partner_ids" in event ? event.partner_ids : undefined,
          }, contacts)).filter((event): event is UICalendarEvent => event != null)
          return {
            ...tab,
            type: "custom" as const,
            primaryAction: canCreateEvent && eventsRead.state.status === "ready" ? (
              <div className="flex flex-wrap items-center gap-2">
                <CalendarImport key={scopeKey + timeZone} orgId={orgId} scopeKey={scopeKey} timeZone={timeZone} />
                {canPlan && (
                  <Button variant="outline" size="sm" onClick={() => updateParams({ planActivity: "choose", planBlock: null })}>
                    <CalendarClock aria-hidden="true" />
                    {t("calendar.plan.reserve", { defaultValue: "Reserve time" })}
                  </Button>
                )}
                <Button size="sm" onClick={openNewEvent} disabled={createCalendarEvent.isPending}>
                  <Plus aria-hidden="true" />
                  {t("calendar.view.newEvent")}
                </Button>
              </div>
            ) : undefined,
            customContent: (
              <>
              {syncScope && eventsRead.state.status === "ready" && (
                <CalendarSyncPanel key={JSON.stringify([scopeKey, timeZone, canEditEvent])} orgId={orgId} scope={syncScope} scopeKey={scopeKey} timeZone={timeZone} canWrite={canEditEvent} />
              )}
              <CalendarView
                timeZone={timeZone}
                timezoneSource={calendarTimezone.source}
                timezoneReady={calendarTimezone.ready}
                timezoneNotice={calendarTimezone.fallbackReason ? t(`calendar.workspace.timezoneFallback.${calendarTimezone.fallbackReason}`, { defaultValue: "The account timezone is unavailable. The labelled fallback timezone is in use." }) : undefined}
                events={[...uiEvents, ...openWork(formal.rows, formal.actor, "overview").map(asDeadline)]}
                viewMode={viewMode}
                currentDate={currentDate}
                selectedDate={selectedDate}
                searchTerm={searchTerm}
                selectedEventId={selectedEventId}
                onViewModeChange={(mode) => updateParams({ calendarView: mode, calendarDate: calendarDayKey(mode === "day" && selectedDate ? selectedDate : currentDate, timeZone) })}
                onPrevMonth={() => updateParams({ calendarDate: calendarDayKey(viewMode === "month" ? shiftCalendarMonth(currentDate, -1, timeZone) : shiftCalendarDate(currentDate, viewMode === "week" ? -7 : viewMode === "day" ? -1 : -30, timeZone), timeZone), calendarDay: null })}
                onNextMonth={() => updateParams({ calendarDate: calendarDayKey(viewMode === "month" ? shiftCalendarMonth(currentDate, 1, timeZone) : shiftCalendarDate(currentDate, viewMode === "week" ? 7 : viewMode === "day" ? 1 : 30, timeZone), timeZone), calendarDay: null })}
                onToday={() => updateParams({ calendarDate: calendarDayKey(new Date(), timeZone), calendarDay: calendarDayKey(new Date(), timeZone) })}
                onSelectDate={(date) => updateParams({ calendarDay: calendarDayKey(date, timeZone) })}
                onSearchChange={(value) => updateParams({ calendarSearch: value }, true)}
                onSelectEvent={(id) => {
                  if (id?.startsWith("formality-")) router.push(href(id.slice(10), formal.company))
                  else setSelectedEventId(id)
                }}
                onEditEvent={canEditEvent ? (eventId) => {
                  const event = events.find((e) => String(e.id) === eventId)
                  if (event) {
                    const activityId = blockActivityId(event)
                    if (activityId) {
                      updateParams({ planActivity: activityId, planBlock: eventId, calendarEvent: null })
                      return
                    }
                    setQuickActionForm({
                      form: newCalendarEventForm(t, {
                        name: eventText(event.name) ?? "",
                        start: eventInputValue(event.start, timeZone),
                        stop: eventInputValue(event.stop, timeZone),
                        allday: Boolean(event.allday),
                        privacy: variantTag(event.privacy).toLowerCase(),
                        location: eventText(event.location) ?? "",
                        description: eventText(event.description) ?? "",
                      }, "edit", timeZone),
                      action: "editEvent",
                      eventId,
                    })
                  }
                } : undefined}
                eventHref={(eventId) => calendarEventHref({ id: eventId }, returnContext)}
                onDeleteEvent={canDeleteEvent ? async (eventId) => {
                  const row = events.find(event => String(event.id) === eventId)
                  const cancelBlock = row && blockActivityId(row) && canEditEvent
                  const description = cancelBlock ? t("calendar.sync.cancel", { defaultValue: "Cancel this activity block? The cancelled record stays in Lumière so sync can release its linked reservation." }) : t("calendar.confirmDelete")
                  if (await confirmDialog({ description })) {
                    setActionError(null)
                    try {
                      if (cancelBlock) await updateCalendarEvent.mutateAsync({ eventId, params: { state: "cancelled" } })
                      else await deleteCalendarEvent.mutateAsync(eventId)
                      setSelectedEventId(null)
                    } catch (cause) {
                      setActionError(cause instanceof Error ? cause.message : t("calendar.errors.deleteFailed", { defaultValue: "The event could not be deleted. It is still selected." }))
                    }
                  }
                } : undefined}
              />
              </>
            ),
          }
        }
        return tab
      }),
    }),
    [formal, router, viewMode, selectedEventId, selectedDate, searchTerm, events, currentDate, newEventDay, liveSections, moduleConfig, t, updateCalendarEvent, deleteCalendarEvent, confirmDialog, canCreateEvent, canEditEvent, canDeleteEvent, contacts, returnContext, openNewEvent, createCalendarEvent.isPending, eventsRead.state.status, updateParams, setSelectedEventId, timeZone, renderEventBoundary, calendarTimezone.source, calendarTimezone.ready, calendarTimezone.fallbackReason, orgId, scopeKey, canPlan, planIds, canCreateActivity, activityForm, syncScope],
  )

  const data = useMemo(
    () => ({
      events: events as unknown as Record<string, unknown>[],
      activities: activities as unknown as Record<string, unknown>[],
    }),
    [events, activities],
  )

  const dataState = {
    dashboard: eventsRead.state,
    calendar: eventsRead.state,
    events: eventsRead.state,
    activities: activitiesRead.state,
  }
  const eventsUsable = scopeReady && eventsRead.state.status === "ready"
  const actionUsable = (action: string) => scopeReady && (
    action === "createActivity" ? canCreateActivity
      : eventsUsable && (action === "createEvent" ? canCreateEvent : canEditEvent)
  )
  const historyInScope = (item: HistoryItem) => item.organizationId === String(orgId)
    && Boolean(session.activeCompanyId) && item.companyId === String(session.activeCompanyId)
    && identityKey(item.actorId) === identityKey(session.identity)
    && item.id === historyId && item.status === "approved" && !item.appliedId
  const quickActionUsable = quickActionForm == null || (actionUsable(quickActionForm.action)
    && (!quickActionForm.history || historyInScope(quickActionForm.history)))
  useEffect(() => {
    // Event dialogs and selection must not outlive a denied or failed events read.
    if (!quickActionUsable) setQuickActionForm(null)
    if (["error", "denied", "partial"].includes(eventsRead.state.status) && selectedEventId) updateParams({ calendarEvent: null }, true)
  }, [quickActionUsable, eventsRead.state.status, selectedEventId, updateParams])
  const previousScope = useRef<string | null>(null)
  useEffect(() => {
    if (!scopeReady) return
    // Let deep links survive initial session resolution.
    if (previousScope.current == null) {
      previousScope.current = scopeKey
      return
    }
    if (previousScope.current === scopeKey) return
    previousScope.current = scopeKey
    setQuickActionForm(null)
    if (selectedEventId || planActivity) updateParams({ calendarEvent: null, planActivity: null, planBlock: null }, true)
  }, [scopeKey, scopeReady, selectedEventId, planActivity, updateParams])
  const createIntentOpened = useRef(false)
  useEffect(() => {
    const intent = params.get("create")
    if (intent === "activity") {
      if (!canCreateActivity || createIntentOpened.current) return
      createIntentOpened.current = true
      // Only a fixed handoff token is accepted. No register or staff data travels in the URL.
      const form = params.get("source") === "register-review"
        ? prefillActivity(activityForm, { title: t("calendar.plan.reviewRegister", { defaultValue: "Review register count" }) })
        : activityForm
      setQuickActionForm({ form, action: "createActivity" })
      updateParams({ create: null, source: null, tab: "activities" }, true)
      return
    }
    if (intent !== "event") {
      createIntentOpened.current = false
      return
    }
    if (!eventsUsable || !canCreateEvent || createIntentOpened.current) return
    createIntentOpened.current = true
    setQuickActionForm({ form: newCalendarEventForm(t, calendarEventCreationDefaults(newEventDay), "create", timeZone), action: "createEvent" })
    updateParams({ create: null, tab: "calendar" }, true)
  }, [params, eventsUsable, canCreateEvent, t, updateParams, newEventDay, timeZone, canCreateActivity, activityForm])

  const unavailableDraft = t("calendar.history.unavailable", { defaultValue: "This draft is unavailable. Check your company, permissions and activity types." })
  const openHistoryDraft = (history: HistoryItem) => {
    if (activeScope.current !== scopeKey || activeHistoryId.current !== history.id) return
    const proposal = history.proposal
    const task = proposal.module === "task"
    const action = task ? "createActivity" : "createEvent"
    if ((!task && proposal.module !== "calendar") || !historyInScope(history) || !actionUsable(action) || quickActionForm || planActivity) {
      setActionError(unavailableDraft)
      return
    }
    setActionError(null)
    setQuickActionForm({
      action, history,
      form: task ? prefillActivity(activityForm, proposal)
        : newCalendarEventForm(t, historyEventDefaults(proposal, timeZone), "create", timeZone),
    })
  }

  const createWithReceipt = async (history: HistoryItem, target: HistoryTarget, create: () => Promise<void>) => {
    if (!historyInScope(history) || target.module !== history.proposal.module) throw new Error(unavailableDraft)
    const current = () => activeScope.current === scopeKey && activeHistoryId.current === history.id
    setSavingDraft(true)
    try {
      const linked = await saveHistoryDraft({
        actor: session.identity ?? "", organizationId: orgId, target, create, current,
        read: async () => {
          const query = target.module === "task" ? activitiesQuery : eventsQuery
          const result = await query.refetch({ throwOnError: true })
          if (!result.isSuccess) throw new Error(unavailableDraft)
          return result.data
        },
        verify: () => verifyHistoryUse(history),
        receipt: id => recordHistoryUse(history, id),
      })
      if (!current()) return
      if (!linked) setActionError(t("calendar.history.unlinked", { defaultValue: "Saved in Lumière. The link to the WhatsApp history could not be verified. Check the saved record before creating another." }))
      updateParams({ whatsappHistory: null, tab: target.module === "task" ? "activities" : "calendar" }, true)
    } finally {
      setSavingDraft(false)
    }
  }

  const handleFormSubmit = async (action: string, formData: Record<string, unknown>, history?: HistoryItem) => {
    if (!actionUsable(action)) throw new Error("Required data is unavailable. Refresh and try again.")
    if (action === "createActivity") {
      const p = toCreateActivityParams(formData)
      if (!p) throw new Error(t("calendar.errors.activityIncomplete", { defaultValue: "Complete the activity details before saving. Your entries are retained." }))
      if (history) return createWithReceipt(history, { module: "task", ...p },
        () => createActivity.mutateAsync({ ...p, metadata: historyMetadata(history.id) }))
      await createActivity.mutateAsync(p)
      void activitiesQuery.refetch()
      return
    }
    if (action === "createEvent") {
      const params = toCreateCalendarEventParams(history ? { ...formData, privacy: formData.privacy || "private" } : formData, timeZone)
      if (!params) throw new Error(t("calendar.errors.eventIncomplete", { defaultValue: "Enter an event title and valid times. The end must not be before the start. Your entries are retained." }))
      if (history) return createWithReceipt(history, { module: "calendar", ...params },
        () => createCalendarEvent.mutateAsync({ ...params, metadata: historyMetadata(history.id) }))
      await createCalendarEvent.mutateAsync(params)
    } else if (action === "editEvent" && quickActionForm?.eventId) {
      const event = events.find((event) => String(event.id) === quickActionForm.eventId)
      const params = updateCalendarEventParams(formData, eventStateTag(event ?? {}), timeZone, event ? { start: event.start, stop: event.stop, privacy: event.privacy } : undefined)
      if (!params) throw new Error(t("calendar.errors.eventIncomplete", { defaultValue: "Enter an event title and valid times. The end must not be before the start. Your entries are retained." }))
      await updateCalendarEvent.mutateAsync({ eventId: quickActionForm.eventId, params })
    }
  }

  const isPending =
    savingDraft ||
    createCalendarEvent.isPending ||
    updateCalendarEvent.isPending ||
    deleteCalendarEvent.isPending ||
    createActivity.isPending

  return (
    <>
      {scopeReady && <WhatsAppHandoff key={scopeKey} modules={["calendar", "task"]} onUse={openHistoryDraft} />}
      {actionError ? <p role="alert" className="mb-3 break-words text-sm text-destructive">{actionError}</p> : null}
      <ModuleView
        assistantFormBlocked={quickActionForm !== null || Boolean(planActivity && canPlan)}
        config={config}
        data={data}
        dataState={dataState}
        onFormSubmit={(_tab, action, formData) => handleFormSubmit(action, formData)}
        isPending={isPending}
      />

      {(params.get("tab") === "activities" || params.get("create") === "activity") && scopeReady && checkPermission("activity", "create").allowed && !activityTypes.isPending && !activityTypeOptions.length && (
        <p role="status" className="text-sm text-muted-foreground">{t("crm.workflow.reasons.activityTypeRequired", { defaultValue: "An active activity type is required to create an activity." })}</p>
      )}
      {planActivity && !canPlan && scopeReady && eventsRead.state.status !== "loading" && activitiesRead.state.status !== "loading" && (
        <p role="status" className="text-sm text-muted-foreground">{t("calendar.plan.cannotOpen", { defaultValue: "Activity scheduling is unavailable. Check your calendar and activity access." })}</p>
      )}
      {planActivity && canPlan && (
        <ActivityPlanner
          key={JSON.stringify([scopeKey, timeZone, planActivity, planBlock])}
          orgId={orgId}
          identity={session.identity ?? ""}
          timeZone={timeZone}
          initialDay={newEventDay}
          syncScope={syncScope}
          initialActivity={planActivity === "choose" ? "" : planActivity}
          initialBlock={planBlock ?? undefined}
          events={events}
          activities={activities}
          canWrite={canEditEvent}
          refresh={async () => {
            const [nextEvents, nextActivities] = await Promise.all([eventsQuery.refetch(), activitiesQuery.refetch()])
            return nextEvents.isSuccess && nextActivities.isSuccess
              ? { events: nextEvents.data, activities: nextActivities.data } : null
          }}
          close={day => updateParams({
            planActivity: null, planBlock: null,
            ...(day ? { tab: "calendar", calendarDate: day, calendarDay: day, calendarEvent: null, calendarSearch: null } : {}),
          }, true)}
        />
      )}
      <FormModal
        key={formModalKey}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? newCalendarEventForm(t, undefined, "create", timeZone)}
        isPending={isPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit(quickActionForm.action, formData, quickActionForm.history)
            if (activeScope.current === scopeKey) setQuickActionForm(null)
          }
        }}
      />
      {confirmDialogNode}
    </>
  )
}
