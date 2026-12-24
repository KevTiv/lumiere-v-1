'use client';

import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { MoreHorizontal } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import { isCalendarRecurrenceRule } from '@lumiere/ui/lib/calendar-recurrence';
import {
  Button,
  EntityDetail,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FormModal,
  type FormConfig,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordPage,
  StatusBar,
  newCalendarEventForm,
} from '@lumiere/ui';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@lumiere/ui/components/alert-dialog';
import { Badge } from '@lumiere/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumiere/ui/components/dropdown-menu';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import {
  useCalendarEvents,
  useCalendarContacts,
  type CalendarReadScope,
  useCreateCalendarEvent,
  useDeleteCalendarEvent,
  useUpdateCalendarEvent,
  type CalendarEvent,
} from '@lumiere/query-hooks/hooks/calendar';
import { useCalendarTimezone } from "@/lib/use-calendar-timezone";
import { toCreateCalendarEventParams } from '@/lib/calendar-create-params';
import { duplicateName } from '@/lib/record-standard-actions';
import { useCalendarModuleSubscription } from '@/lib/module-subscription-hooks';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { useErpSession } from '@lumiere/erp-session';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { variantTag } from '@lumiere/erp-workflows';
import {
  eventAttendees,
  calendarReturnHref,
  eventInputValue,
  eventBoundaryLabel,
  eventText,
  eventMicros,
  eventStateActions,
  eventStateParams,
  eventStateTag,
  eventStatusBar,
  recurrenceParams,
  updateCalendarEventParams,
} from '../../calendar-event';
import { blockActivityId } from '../../activity-block';
import { calendarEventIcs } from '../../ical-export';

interface CalendarEventPageClientProps {
  eventId: string;
  initialEvents?: CalendarEvent[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function CalendarEventPageClient(props: CalendarEventPageClientProps) {
  const session = useErpSession();
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC();
  const enabled = session.organizationId === props.organizationId && session.activeCompanyReady === true && Boolean(session.identity) && session.identity !== 'unknown' && permissionsReady === true && currentUser?.id === session.identity;
  const readScope = { key: JSON.stringify([props.organizationId, session.identity, session.activeCompanyId, currentUser, roles, policies]), enabled };
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <CalendarEventPageLoaded key={`${readScope.key}:${props.eventId}`} {...props} organizationId={props.organizationId} readScope={readScope} canWrite={enabled && checkPermission('calendar_event', 'write').allowed} canDelete={enabled && checkPermission('calendar_event', 'delete').allowed} canCreate={enabled && checkPermission('calendar_event', 'create').allowed} />;
}

function CalendarEventPageLoaded({
  eventId,
  initialEvents,
  organizationId,
  readScope,
  canWrite,
  canDelete,
  canCreate,
}: CalendarEventPageClientProps & { organizationId: number; readScope: CalendarReadScope; canWrite: boolean; canDelete: boolean; canCreate: boolean }) {
  useCalendarModuleSubscription();
  const { t, i18n } = useTranslation();
  const calendarTimezone = useCalendarTimezone();
  const { timeZone } = calendarTimezone;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const returnHref = calendarReturnHref(searchParams.get('returnTo'));
  const { orgId } = orgBigInts(organizationId);

  const eventsQuery = useCalendarEvents(orgId, initialEvents, readScope);
  const contactsQuery = useCalendarContacts(orgId, readScope);
  const eventsRead = moduleCollection({ ...eventsQuery, isLoading: !readScope.enabled || eventsQuery.isLoading });
  const contactsRead = moduleCollection({ ...contactsQuery, isLoading: !readScope.enabled || contactsQuery.isLoading });
  const events = readScope.enabled && eventsRead.state.status === 'ready' ? eventsRead.rows : [];
  const contacts = readScope.enabled && contactsRead.state.status === 'ready' ? contactsRead.rows : [];
  const updateEvent = useUpdateCalendarEvent(orgId);
  const deleteEvent = useDeleteCalendarEvent(orgId);
  const createEvent = useCreateCalendarEvent(orgId);

  const [editing, setEditing] = useState(false);
  const [formTimezone, setFormTimezone] = useState<string | null>(null);
  const [editingRecurrence, setEditingRecurrence] = useState(false);
  const [recurrenceError, setRecurrenceError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);


  const event = useMemo(
    () => (events as unknown as Row[]).find((row) => String(row.id) === eventId),
    [events, eventId],
  );
  useEffect(() => {
    if (eventsRead.state.status === 'ready' && event) return;
    setEditing(false);
    setEditingRecurrence(false);
    setDuplicating(false);
    setConfirmDelete(false);
    setConfirmCancel(false);
  }, [eventsRead.state.status, event]);

  const navigation = useRecordNavigation<Row>({
    rows: events as unknown as Row[],
    currentId: eventId,
    basePath: '/calendar/events',
    labelOf: (row) => String(row.name || row.id),
    compare: (a, b) => eventMicros(a.start) - eventMicros(b.start),
  });

  const requestedTab = searchParams.get('tab');
  const activeTab: TabId = (TAB_IDS as readonly string[]).includes(requestedTab ?? '')
    ? (requestedTab as TabId)
    : 'overview';
  const setActiveTab = useCallback(
    (tab: string) => {
      const next = new URLSearchParams(searchParams.toString());
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  if (!event || !calendarTimezone.ready) {
    if (eventsRead.state.status !== 'loading' && eventsRead.state.status !== 'ready') return <ModuleDataNotice state={eventsRead.state} />;
    if (eventsRead.state.status === 'loading' || !calendarTimezone.ready) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="calendar-event-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="calendar-event-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('calendar.page.notFound', { defaultValue: 'Event not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('calendar.page.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another organization.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={returnHref} />} nativeButton={false}>
            {t('calendar.page.backToCalendar', { defaultValue: 'Back to calendar' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(eventId);
  const label = eventText(event.name)?.trim() || `#${eventId}`;
  const activityId = blockActivityId(event);
  const downloadSnapshot = () => {
    const text = calendarEventIcs(event, organizationId, timeZone, new Date());
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `event-${id}.ics`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const status = eventStatusBar(event, t);
  const statusLabel = status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? '—';
  const privacyLabel = variantTag(event.privacy) || String(event.privacy ?? '').trim() || '—';
  const locationLabel = eventText(event.location) || '—';
  const recurrenceLabel = event.recurrency
    ? (String(event.rrule ?? '').trim() || t('common.yes', { defaultValue: 'Yes' }))
    : t('common.no', { defaultValue: 'No' });
  const stateActions = eventStateActions(event);
  const attendees = eventAttendees(event, contacts as unknown as Row[]);
  const changeState = (state: 'confirmed' | 'cancelled', title: string) =>
    updateEvent.mutate(
      { eventId: id, params: eventStateParams(state) },
      {
        onSuccess: () => showWorkflowToast({ kind: 'success', title, description: label }),
        onError: (error) => showWorkflowToast({ kind: 'error', title, description: error.message }),
      },
    );
  const when = (boundary: 'start' | 'stop') => eventBoundaryLabel(event, boundary, i18n.language, timeZone);
  const startLabel = when('start');
  const endLabel = when('stop');
  const subtitle = event.allday
    ? `${startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`} · ${t('calendar.events.columns.allday')}`
    : `${startLabel} – ${endLabel}`;

  const detailConfig = {
    mode: 'detail' as const,
    sections: [
      {
        id: 'event',
        fields: [
          { key: 'start', label: t('calendar.events.columns.start'), type: 'datetime' as const, render: () => startLabel },
          { key: 'stop', label: t('calendar.events.columns.stop'), type: 'datetime' as const, render: () => endLabel },
          { key: 'location', label: t('calendar.events.columns.location'), render: (value: unknown) => eventText(value) ?? '—' },
          { key: 'allday', label: t('calendar.events.columns.allday'), type: 'boolean' as const },
          { key: 'privacy', label: t('calendar.events.columns.privacy') },
          { key: 'recurrency', label: t('calendar.events.columns.recurrency'), type: 'boolean' as const },
          { key: 'rrule', label: t('calendar.eventDetail.rrule', { defaultValue: 'Recurrence rule' }) },
          { key: 'rruleType', label: t('calendar.eventDetail.rruleType', { defaultValue: 'Recurrence type' }) },
          ...(activityId ? [] : [{ key: 'description', type: 'markdown' as const, label: t('calendar.forms.newEvent.fields.description', { defaultValue: 'Description' }) }]),
        ],
      },
    ],
  };

  const recurrenceForm: FormConfig = {
    id: 'edit-calendar-event-recurrence',
    title: t('calendar.eventDetail.editRecurrence', { defaultValue: 'Edit recurrence' }),
    submitLabel: t('common.save', { defaultValue: 'Save' }),
    sections: [
      {
        id: 'recurrence',
        fields: [
          {
            id: 'recurrency',
            name: 'recurrency',
            type: 'checkbox',
            label: t('calendar.events.columns.recurrency'),
            width: 'full',
            defaultValue: Boolean(event.recurrency),
          },
          {
            id: 'rrule',
            name: 'rrule',
            type: 'text',
            label: t('calendar.eventDetail.rrule', { defaultValue: 'Recurrence rule' }),
            placeholder: 'FREQ=WEEKLY;BYDAY=MO',
            width: 'full',
            defaultValue: String(event.rrule ?? ''),
          },
          {
            id: 'rruleType',
            name: 'rruleType',
            type: 'text',
            label: t('calendar.eventDetail.rruleType', { defaultValue: 'Recurrence type' }),
            width: 'full',
            defaultValue: String(event.rruleType ?? event.rrule_type ?? ''),
          },
        ],
      },
    ],
  };

  return (
    <>
      <div className="min-w-0 space-y-(--section-gap)">
      {calendarTimezone.fallbackReason && <p role="status" className="break-words text-sm text-muted-foreground">{t(`calendar.workspace.timezoneFallback.${calendarTimezone.fallbackReason}`, { defaultValue: "The account timezone is unavailable. The labelled fallback timezone is in use." })}</p>}
      <RecordPage
        testIdPrefix="calendar-event"
        breadcrumbs={[
          { label: t('nav.calendar', { defaultValue: 'Calendar' }), href: '/calendar' },
          { label: t('calendar.events.title'), href: returnHref },
          { label },
        ]}
        title={label}
        subtitle={`${subtitle} · ${t(`calendar.workspace.timezoneSource.${calendarTimezone.source}`, { defaultValue: "Times shown in {{timezone}}", timezone: timeZone })}`}
        badge={
          <Badge variant={status.terminal ? 'destructive' : 'secondary'}>
            {status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? ''}
          </Badge>
        }
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        navigation={navigation}
        actions={
          <>
            <AskAboutRecordButton entityType="calendar_event" recordId={eventId} label={label} activeTab={activeTab} />
            {activityId ? (
              canCreate && canWrite && stateActions.cancel && (
                <Button size="sm" render={<Link href={`/calendar?tab=calendar&planActivity=${activityId}&planBlock=${id}`} />} nativeButton={false}>
                  {t('calendar.plan.move', { defaultValue: 'Move this block' })}
                </Button>
              )
            ) : (
              <Button variant="outline" size="sm" disabled={!canWrite} data-testid="calendar-event-recurrence" onClick={() => { setRecurrenceError(null); setEditingRecurrence(true); }}>
                {t('calendar.eventDetail.editRecurrence', { defaultValue: 'Edit recurrence' })}
              </Button>
            )}
            {stateActions.cancel ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!canWrite || updateEvent.isPending}
                data-testid="calendar-event-cancel"
                onClick={() => setConfirmCancel(true)}
              >
                {t('calendar.eventDetail.cancel', { defaultValue: 'Cancel event' })}
              </Button>
            ) : null}
            {!activityId && <Button
              variant="outline"
              size="sm"
              disabled={!canDelete || deleteEvent.isPending}
              data-testid="calendar-event-delete"
              onClick={() => setConfirmDelete(true)}
            >
              {t('calendar.eventDetail.delete')}
            </Button>}
            {!activityId && <Button variant={stateActions.confirm ? 'outline' : 'default'} size="sm" disabled={!canWrite || !calendarTimezone.ready} data-testid="calendar-event-edit" onClick={() => { setFormTimezone(timeZone); setEditing(true); }}>
              {t('calendar.eventDetail.edit')}
            </Button>}
            {stateActions.confirm && !activityId ? (
              <Button
                size="sm"
                disabled={!canWrite || updateEvent.isPending}
                data-testid="calendar-event-confirm"
                onClick={() => changeState('confirmed', t('calendar.eventDetail.confirm', { defaultValue: 'Confirm event' }))}
              >
                {t('calendar.eventDetail.confirm', { defaultValue: 'Confirm event' })}
              </Button>
            ) : null}
            {!activityId && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={!canCreate} data-testid="calendar-event-more-actions">
                  <MoreHorizontal className="mr-1 h-4 w-4" />
                  {t('calendar.eventDetail.moreActions', { defaultValue: 'More' })}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!canCreate || !calendarTimezone.ready} data-testid="calendar-event-action-duplicate" onSelect={() => { setFormTimezone(timeZone); setDuplicating(true); }}>
                  {t('calendar.eventDetail.duplicate', { defaultValue: 'Duplicate' })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </>
        }
        rail={
          <>
            <section
              className={workspaceStyles.surface}
              aria-label={t('calendar.eventDetail.summary', { defaultValue: 'Event summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('calendar.eventDetail.summary', { defaultValue: 'Event summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.events.columns.start')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{startLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.events.columns.stop')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{endLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.eventDetail.timezone', { defaultValue: 'Timezone' })}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{timeZone}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.events.columns.location')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{locationLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.events.columns.privacy')}</dt>
                  <dd className="min-w-0 truncate text-right capitalize text-foreground">{privacyLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.events.columns.recurrency')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{recurrenceLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('calendar.eventDetail.attendees', { defaultValue: 'Attendees' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">
                    {contactsRead.state.status === 'ready' ? attendees.length : '—'}
                  </dd>
                </div>
              </dl>
            </section>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.related', { defaultValue: 'Related' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.related', { defaultValue: 'Related' })}
                </h2>
              </div>
              <div className="divide-y divide-divider text-[13px]">
                <button
                  type="button"
                  onClick={() => setActiveTab('discussion')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('calendar.page.discussion', { defaultValue: 'Discussion' })}</span>
                  <span className="shrink-0 font-medium text-primary">{t('common.open', { defaultValue: 'Open' })}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('audit')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('businessHistory.title', { defaultValue: 'History & sources' })}</span>
                  <span className="shrink-0 font-medium text-primary">{t('common.open', { defaultValue: 'Open' })}</span>
                </button>
                <Link
                  href={returnHref}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('calendar.events.title')}</span>
                  <span className="shrink-0 font-medium text-primary">{t('common.viewAll', { defaultValue: 'View all' })}</span>
                </Link>
              </div>
            </section>
          </>
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={[
          {
            id: 'overview',
            label: t('common.overview', { defaultValue: 'Overview' }),
            content: (
              <div className="space-y-(--group-gap)">
                <div className="flex flex-wrap gap-2">
                  {activityId && (
                    <Button size="sm" variant="outline" render={<Link href={`/calendar?tab=activities&filter=id:${activityId}`} />} nativeButton={false}>
                      {t('calendar.plan.openActivity', { defaultValue: 'Open activity #{{id}}', id: activityId })}
                    </Button>
                  )}
                  {event.recurrency === false && stateActions.cancel && eventInputValue(event.start, timeZone) && eventInputValue(event.stop, timeZone) && (
                    <Button size="sm" variant="outline" onClick={downloadSnapshot}>
                      {t('calendar.eventDetail.download', { defaultValue: 'Download event (.ics)' })}
                    </Button>
                  )}
                </div>
                <EntityDetail config={detailConfig} data={event} />
                <section data-testid="calendar-event-attendees" className="space-y-2">
                  <h3 className="text-sm font-medium">{t('calendar.eventDetail.attendees', { defaultValue: 'Attendees' })}</h3>
                  {contactsRead.state.status !== 'ready' ? <ModuleDataNotice state={contactsRead.state} /> : attendees.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t('calendar.eventDetail.noAttendees', { defaultValue: 'No attendees' })}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {attendees.map((attendee) => (
                        <Badge key={attendee.id} variant="secondary" className="h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]">
                          {attendee.label}
                        </Badge>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ),
          },
          {
            id: 'discussion',
            label: t('calendar.page.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="calendar-event-discussion">
                <RecordChatter organizationId={organizationId} resModel="calendar_event" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="calendar_event" recordId={eventId} />,
          },
        ]}
      />
      </div>

      {editing ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setEditing(false);
              setEditError(null);
            }
          }}
          config={newCalendarEventForm(t, {
            name: String(event.name ?? ''),
            start: eventInputValue(event.start, formTimezone ?? timeZone),
            stop: eventInputValue(event.stop, formTimezone ?? timeZone),
            allday: Boolean(event.allday),
            privacy: variantTag(event.privacy).toLowerCase(),
            location: eventText(event.location) ?? '',
            description: eventText(event.description) ?? '',
          }, 'edit', formTimezone ?? timeZone)}
          isPending={updateEvent.isPending || !calendarTimezone.ready}
          closeOnSubmit={false}
          submitError={editError}
          onSubmit={async (formData) => {
            setEditError(null);
            const params = updateCalendarEventParams(formData, eventStateTag(event) || 'confirmed', timeZone, event);
            if (!params) {
              setEditError(t('common.validation.required'));
              return;
            }
            try {
              await updateEvent.mutateAsync({ eventId: id, params });
              setEditing(false);
            } catch (error) {
              setEditError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}

      {duplicating ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setDuplicating(false);
              setDuplicateError(null);
            }
          }}
          config={newCalendarEventForm(t, {
            name: duplicateName('calendar.events', event.name),
            start: eventInputValue(event.start, formTimezone ?? timeZone),
            stop: eventInputValue(event.stop, formTimezone ?? timeZone),
            allday: Boolean(event.allday),
            privacy: variantTag(event.privacy).toLowerCase() || 'private',
            location: eventText(event.location) ?? '',
            description: eventText(event.description) ?? '',
          }, 'create', formTimezone ?? timeZone)}
          isPending={createEvent.isPending || !calendarTimezone.ready}
          closeOnSubmit={false}
          submitError={duplicateError}
          onSubmit={async (formData) => {
            setDuplicateError(null);
            const params = toCreateCalendarEventParams(formData, timeZone);
            if (!params) {
              setDuplicateError(t('common.validation.required'));
              return;
            }
            try {
              await createEvent.mutateAsync(params);
              setDuplicating(false);
              showWorkflowToast({
                kind: 'success',
                title: t('calendar.eventDetail.duplicated', { defaultValue: 'Event duplicated' }),
                description: String(formData.name ?? ''),
              });
            } catch (error) {
              setDuplicateError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}

      {editingRecurrence ? (
        <FormModal
          open
          onOpenChange={(open) => !open && setEditingRecurrence(false)}
          config={recurrenceForm}
          isPending={updateEvent.isPending}
          submitError={recurrenceError}
          onSubmit={async (formData) => {
            setRecurrenceError(null);
            const params = recurrenceParams(formData);
            const rule = String(params.rrule ?? event.rrule ?? '');
            if (params.recurrency && !isCalendarRecurrenceRule(rule)) {
              setRecurrenceError(t('calendar.eventDetail.invalidRecurrence', {
                defaultValue: 'Enter a valid daily, weekly, monthly or yearly recurrence rule.',
              }));
              return;
            }
            try {
              await updateEvent.mutateAsync({ eventId: id, params });
              setEditingRecurrence(false);
              showWorkflowToast({
                kind: 'success',
                title: t('common.actionCompleted', {
                  action: t('calendar.eventDetail.editRecurrence', { defaultValue: 'Edit recurrence' }),
                }),
                description: label,
              });
            } catch (error) {
              setRecurrenceError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent data-testid="calendar-event-cancel-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('calendar.eventDetail.cancelConfirm', { defaultValue: 'Cancel this event?' })}</AlertDialogTitle>
            <AlertDialogDescription>{label}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('erpWorkflow.confirm.dismiss')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmCancel(false);
                changeState('cancelled', t('calendar.eventDetail.cancel', { defaultValue: 'Cancel event' }));
              }}
            >
              {t('calendar.eventDetail.cancel', { defaultValue: 'Cancel event' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent data-testid="calendar-event-delete-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('calendar.confirmDelete')}</AlertDialogTitle>
            <AlertDialogDescription>{label}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('erpWorkflow.confirm.dismiss')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmDelete(false);
                deleteEvent.mutate(id, {
                  onSuccess: () => router.push(calendarReturnHref(returnHref, true)),
                  onError: (error) =>
                    showWorkflowToast({ kind: 'error', title: t('calendar.eventDetail.delete'), description: error.message }),
                });
              }}
            >
              {t('calendar.eventDetail.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
