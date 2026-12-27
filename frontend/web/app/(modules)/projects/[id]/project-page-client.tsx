'use client';

import { RelatedProductionJobs } from '../../../../components/related-production-jobs';
import { AskAboutWorkspaceRecord } from '../../../../components/ask-about-record-button';
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Clock, FileDiff, ListTodo, MoreHorizontal } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  EntityDetail,
  EntityLabelsProvider,
  EntityView,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FormModal,
  KanbanBoard,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordPage,
  SmartButtons,
  buildModuleTabHref,
  editProjectForm,
  labelsFromRows,
  mergeSelectOptionsForFields,
  newProjectForm,
  projectScopedChangeOrderForm,
  projectsTableConfig,
  tasksTableConfig,
  timesheetsTableConfig,
  type FormConfig,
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
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { formatTimestampLike, humanizeEnumValue } from '@lumiere/ui/lib/entity-row-values';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { useContacts } from '@lumiere/query-hooks/hooks/crm';
import { usePricelists } from '@lumiere/query-hooks/hooks/sales';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import {
  useApplyProjectChangeOrder,
  useCreateProject,
  useCreateProjectChangeOrder,
  useEmployees,
  useProjectBaselines,
  useProjectChangeOrders,
  useProjects,
  useSetProjectActive,
  useTasks,
  useTimesheets,
  useUpdateProject,
  useUpdateTaskState,
} from '@lumiere/query-hooks/hooks/projects';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { contactRowsToPartnerSelectOptions, pricelistRowsToSelectOptions } from '@/lib/form-lookup';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { recordListRoute } from '@/lib/record-list-route';
import { useProjectsModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { projectsParamsToJson, toCreateProjectParams, toUpdateProjectParams } from '@/lib/projects-create-params';
import { archiveAction, archiveTargetActive, duplicateName } from '@/lib/record-standard-actions';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { projectTaskState } from '@lumiere/erp-shared/state-registry';
import { taskStateChanges } from '@lumiere/query-hooks/hooks/task-state-command';
import { taskStateOptions } from '@lumiere/ui/lib/project-task-state';
import {
  getProjectFieldValue,
  hoursLogged,
  projectStatusTag,
  rowsOfProject,
  taskBoardState,
} from '../project-record';
import { ProjectChangeOrdersPanel } from '../project-change-orders-panel';

interface ProjectPageClientProps {
  projectId: string;
  initialProjects?: unknown[];
  initialTasks?: unknown[];
  initialTimesheets?: unknown[];
  initialPricelists?: unknown[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'tasks', 'board', 'timesheets', 'change-orders', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function ProjectPageClient(props: ProjectPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <ProjectPageLoaded {...props} organizationId={props.organizationId} />;
}

function ProjectPageLoaded({
  projectId,
  initialProjects,
  initialTasks,
  initialTimesheets,
  initialPricelists,
  organizationId,
}: ProjectPageClientProps & { organizationId: number }) {
  useProjectsModuleSubscription();
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;

  const projectsQuery = useProjects(orgId, initialProjects as never);
  const projectsState = moduleQueryState(projectsQuery);
  const projects = projectsQuery.data ?? [];
  const isLoading = projectsQuery.isLoading;
  const { data: tasks = [] } = useTasks(orgId, initialTasks as never);
  const { data: timesheets = [] } = useTimesheets(orgId, initialTimesheets as never);
  const { data: pricelists = [] } = usePricelists(orgId, initialPricelists as never);
  const { data: contacts = [] } = useContacts(orgId);
  const { data: employees = [] } = useEmployees(orgId);
  const { data: currencies = [] } = useCurrencies();
  const { data: changeOrders = [] } = useProjectChangeOrders(orgId);
  const { data: projectBaselines = [] } = useProjectBaselines(orgId);
  const { checkPermission, permissionsReady } = useRBAC();
  const updateProject = useUpdateProject(orgId, operatingCompanyId);
  const updateTaskState = useUpdateTaskState(orgId);
  const setProjectActive = useSetProjectActive(orgId);
  const createProject = useCreateProject(orgId, operatingCompanyId);
  const createChangeOrder = useCreateProjectChangeOrder(orgId, operatingCompanyId);
  const applyChangeOrder = useApplyProjectChangeOrder(orgId, operatingCompanyId);

  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [creatingChangeOrder, setCreatingChangeOrder] = useState(false);
  const [createChangeOrderError, setCreateChangeOrderError] = useState<string | null>(null);

  const project = useMemo(
    () => (projects as unknown as Row[]).find((row) => String(row.id) === projectId),
    [projects, projectId],
  );
  const ownTasks = useMemo(
    () => rowsOfProject(tasks as unknown as Row[], projectId).map((row): Row => ({
      ...row, state: projectTaskState.id(row.state),
    })),
    [tasks, projectId],
  );
  const ownTimesheets = useMemo(() => rowsOfProject(timesheets as unknown as Row[], projectId), [timesheets, projectId]);
  const ownChangeOrders = useMemo(
    () => rowsOfProject(changeOrders as unknown as Row[], projectId),
    [changeOrders, projectId],
  );
  const ownBaseline = useMemo(
    () =>
      (projectBaselines as unknown as Row[]).find(
        (row) => String(row.projectId ?? row.project_id ?? '') === projectId,
      ) ?? null,
    [projectBaselines, projectId],
  );
  const entityLabels = useMemo(
    () => ({
      projectId: labelsFromRows(projects as unknown as Row[]),
      partnerId: labelsFromRows(contacts as unknown as Row[]),
      taskId: labelsFromRows(tasks as unknown as Row[]),
      employeeId: labelsFromRows(employees as unknown as Row[]),
      currencyId: labelsFromRows(currencies as unknown as Row[]),
    }),
    [projects, contacts, tasks, employees, currencies],
  );
  const projectCurrencyCode = useMemo(() => {
    const cid = project?.currencyId ?? project?.currency_id;
    if (cid == null) return undefined;
    const match = (currencies as unknown as Row[]).find((c) => String(c.id) === String(cid));
    const code = String(match?.code ?? match?.name ?? '').trim();
    return code || undefined;
  }, [project, currencies]);
  const canCreateChangeOrder =
    permissionsReady !== false &&
    operatingCompanyId > 0n &&
    checkPermission('project_change_order', 'create').allowed;
  const canApplyChangeOrder =
    permissionsReady !== false &&
    operatingCompanyId > 0n &&
    checkPermission('project_change_order', 'write').allowed;

  const projectsFallbackHref = buildModuleTabHref('projects', 'projects');
  const projectsReturnHref = recordListRoute(searchParams.get('returnTo'), projectsFallbackHref);
  const navigation = useRecordNavigation<Row>({
    rows: projects as unknown as Row[],
    currentId: projectId,
    basePath: '/projects',
    returnHref: projectsReturnHref === projectsFallbackHref ? undefined : projectsReturnHref,
    labelOf: (row) => String(row.name || row.id),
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

  if (projectsState.status === 'denied' || projectsState.status === 'error') {
    return <ModuleDataNotice state={projectsState} />;
  }

  if (!project) {
    if (projectsState.status === 'partial') {
      return <ModuleDataNotice state={projectsState} />;
    }
    if (isLoading) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="project-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="project-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('projects.page.notFound', { defaultValue: 'Project not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('projects.page.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another organization.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" render={<Link href={projectsReturnHref} />} nativeButton={false}>
            {t('projects.page.backToProjects', { defaultValue: 'Back to projects' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(projectId);
  const label = String(project.name || '').trim() || `#${projectId}`;
  const status = projectStatusTag(project.lastUpdateStatus);
  const hours = hoursLogged(ownTimesheets);
  const partnerId = project.partnerId ?? project.partner_id;
  const partner = (contacts as unknown as Row[]).find((row) => String(row.id) === String(partnerId));
  const pricelistId = project.pricelistId ?? project.pricelist_id;
  const pricelist = (pricelists as unknown as Row[]).find((row) => String(row.id) === String(pricelistId));
  const pricelistLabel = pricelist ? String(pricelist.name ?? pricelistId) : undefined;
  const allocatedRaw = project.allocatedHours ?? project.allocated_hours;
  const allocatedHours =
    allocatedRaw != null && allocatedRaw !== '' && Number.isFinite(Number(allocatedRaw))
      ? Number(allocatedRaw)
      : null;
  const formatProjectDate = (value: unknown): string | null => {
    if (value == null || value === '') return null;
    if (typeof value === 'number' || typeof value === 'bigint') {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric === 0) return null;
      const date = numeric > 1e14 ? new Date(numeric / 1000) : formatTimestampLike(numeric);
      return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : null;
    }
    const date = formatTimestampLike(value);
    return date ? date.toLocaleDateString() : null;
  };
  const startDateLabel = formatProjectDate(project.dateStart ?? project.date_start);
  const endDateLabel = formatProjectDate(project.dateEnd ?? project.date_end);
  const billTypeRaw = String(project.billType ?? project.bill_type ?? '').trim();
  const billTypeLabel = billTypeRaw ? humanizeEnumValue(billTypeRaw) : null;
  const partnerLabel = partner ? String(partner.name ?? partner.displayName ?? '').trim() : '';

  const table = projectsTableConfig(t);
  const columns = table.view.mode === 'table' ? table.view.columns : [];
  const detailConfig = {
    mode: 'detail' as const,
    sections: [
      {
        id: 'project',
        fields: columns
          .filter((column) => column.key !== 'name')
          .map(({ width: _width, ...field }) =>
            field.key === 'partnerId' ? { ...field, render: () => String(partner?.name ?? partner?.displayName ?? partnerId ?? '—') } : field,
          ),
      },
    ],
  };

  const boardColumns = taskStateOptions(t).map(({ value, label }, index) => ({
    id: value,
    title: label,
    colorClass: ['bg-info', 'bg-warning', 'bg-category-3', 'bg-success', 'bg-destructive'][index],
  }));

  const base = mergeSelectOptionsForFields(editProjectForm(t), {
    pricelistId: pricelistRowsToSelectOptions(pricelists as never),
    partnerId: [{ value: '', label: '—' }, ...contactRowsToPartnerSelectOptions(contacts as never)],
  });
  const editForm: FormConfig = {
    ...base,
    sections: base.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => ({ ...field, defaultValue: getProjectFieldValue(project, field.name) }) as typeof field),
    })) as typeof base.sections,
  };

  const archive = archiveAction('projects', project);
  const archiveLabel =
    archive === 'unarchive'
      ? t('projects.page.unarchive', { defaultValue: 'Unarchive' })
      : t('projects.page.archive', { defaultValue: 'Archive' });
  const duplicateBase = mergeSelectOptionsForFields(newProjectForm(t), {
    pricelistId: pricelistRowsToSelectOptions(pricelists as never),
    partnerId: [{ value: '', label: '—' }, ...contactRowsToPartnerSelectOptions(contacts as never)],
  });
  const duplicateForm: FormConfig = {
    ...duplicateBase,
    sections: duplicateBase.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => {
        const value = field.name === 'name' ? duplicateName('projects', project.name) : getProjectFieldValue(project, field.name);
        return { ...field, defaultValue: value } as typeof field;
      }),
    })) as typeof duplicateBase.sections,
  };
  const changeActive = (action: 'archive' | 'unarchive') =>
    setProjectActive.mutate(
      { projectId: id, active: archiveTargetActive(action) },
      {
        onSuccess: () => {
          showWorkflowToast({ kind: 'success', title: action === 'archive' ? t('projects.page.archived', { defaultValue: 'Project archived' }) : t('projects.page.unarchived', { defaultValue: 'Project unarchived' }), description: label });
          if (action === 'archive') router.push(projectsReturnHref);
        },
        onError: (error) => showWorkflowToast({ kind: 'error', title: t('common.error.title'), description: error.message }),
      },
    );

  return (
    <EntityLabelsProvider value={entityLabels}>
      <div className="min-w-0 space-y-(--section-gap)">
      <RelatedProductionJobs source="project" recordId={String(projectId)} companyId={operatingCompanyId} />
      <RecordPage
        testIdPrefix="project"
        breadcrumbs={[
          { label: t('nav.projects', { defaultValue: 'Projects' }), href: '/projects' },
          { label: t('projects.projects.title'), href: projectsReturnHref },
          { label },
        ]}
        title={label}
        subtitle={[partner ? String(partner.name ?? '') : '', `${hours} h`].filter(Boolean).join(' · ')}
        badge={status ? <Badge variant={status === 'Cancelled' ? 'destructive' : 'secondary'}>{status}</Badge> : undefined}
        navigation={navigation}
        smartButtons={
          <SmartButtons
            testIdPrefix="project"
            buttons={[
              {
                id: 'tasks',
                label: t('projects.tasks.title', { defaultValue: 'Tasks' }),
                count: ownTasks.length,
                icon: <ListTodo className="h-4 w-4" />,
                onClick: () => setActiveTab('tasks'),
              },
              {
                id: 'timesheets',
                label: t('projects.timesheets.title', { defaultValue: 'Timesheets' }),
                count: ownTimesheets.length,
                icon: <Clock className="h-4 w-4" />,
                onClick: () => setActiveTab('timesheets'),
              },
              {
                id: 'change-orders',
                label: t('projects.changeOrders.title', { defaultValue: 'Change orders' }),
                count: ownChangeOrders.length,
                icon: <FileDiff className="h-4 w-4" />,
                onClick: () => setActiveTab('change-orders'),
              },
            ]}
          />
        }
        actions={
          <>
            <AskAboutWorkspaceRecord actionKey="projects.project.open" recordId={projectId}
              companyId={project.companyId ?? project.company_id} label={label} activeTab={activeTab} />
            <Button size="sm" data-testid="project-edit" onClick={() => setEditing(true)}>
              {t('projects.page.edit', { defaultValue: 'Edit' })}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" data-testid="project-more-actions">
                  <MoreHorizontal className="mr-1 h-4 w-4" />
                  {t('projects.page.moreActions', { defaultValue: 'More' })}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem data-testid="project-action-duplicate" onSelect={() => setDuplicating(true)}>
                  {t('projects.page.duplicate', { defaultValue: 'Duplicate' })}
                </DropdownMenuItem>
                {archive ? (
                  <DropdownMenuItem
                    data-testid={`project-action-${archive}`}
                    disabled={setProjectActive.isPending}
                    onSelect={() => (archive === 'archive' ? setConfirmArchive(true) : changeActive('unarchive'))}
                  >
                    {archiveLabel}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
        rail={
          <>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.summary', { defaultValue: 'Summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.summary', { defaultValue: 'Summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{status || '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('projects.projects.columns.partner', { defaultValue: 'Customer' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{partnerLabel || '—'}</dd>
                </div>
                {pricelistLabel ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.projects.columns.pricelist', { defaultValue: 'Pricelist' })}</dt>
                    <dd className="min-w-0 truncate text-right text-foreground">{pricelistLabel}</dd>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('projects.page.hoursLogged', { defaultValue: 'Hours logged' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{`${hours} h`}</dd>
                </div>
                {allocatedHours != null ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.page.allocatedHours', { defaultValue: 'Allocated' })}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{`${allocatedHours} h`}</dd>
                  </div>
                ) : null}
                {startDateLabel ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.page.startDate', { defaultValue: 'Start date' })}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{startDateLabel}</dd>
                  </div>
                ) : null}
                {endDateLabel ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.page.endDate', { defaultValue: 'End date' })}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{endDateLabel}</dd>
                  </div>
                ) : null}
                {billTypeLabel ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.page.billType', { defaultValue: 'Billing' })}</dt>
                    <dd className="min-w-0 truncate text-right text-foreground">{billTypeLabel}</dd>
                  </div>
                ) : null}
                {project.active === false ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('projects.page.state', { defaultValue: 'State' })}</dt>
                    <dd className="min-w-0 truncate text-right font-medium text-muted-foreground">
                      {t('projects.page.archivedBadge', { defaultValue: 'Archived' })}
                    </dd>
                  </div>
                ) : null}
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
                  onClick={() => setActiveTab('tasks')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.tasks.title', { defaultValue: 'Tasks' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{ownTasks.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('board')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.page.board', { defaultValue: 'Board' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{ownTasks.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('timesheets')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.timesheets.title', { defaultValue: 'Timesheets' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{ownTimesheets.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('change-orders')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.changeOrders.title', { defaultValue: 'Change orders' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{ownChangeOrders.length}</span>
                </button>
                <Link
                  href="/tasks"
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.page.openTasksBoard', { defaultValue: 'Open tasks board' })}</span>
                  <span className="shrink-0 font-medium text-primary">→</span>
                </Link>
                <Link
                  href={projectsReturnHref}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('projects.page.allProjects', { defaultValue: 'All projects' })}</span>
                  <span className="shrink-0 font-medium text-primary">→</span>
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
            content: <EntityDetail config={detailConfig} data={project} />,
          },
          {
            id: 'tasks',
            label: t('projects.tasks.title', { defaultValue: 'Tasks' }),
            content: (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <Button variant="outline" size="sm" render={<Link href="/tasks" />} nativeButton={false} data-testid="project-open-tasks-board">
                    {t('projects.page.openTasksBoard', { defaultValue: 'Open tasks board' })}
                  </Button>
                </div>
                <EntityView config={{ ...tasksTableConfig(t), title: '', description: undefined }} data={ownTasks} useCard={false} />
              </div>
            ),
          },
          {
            id: 'board',
            fullWidth: true,
            label: t('projects.page.board', { defaultValue: 'Board' }),
            content: (
              <div data-testid="project-board">
                <KanbanBoard
                  columns={boardColumns}
                  items={ownTasks}
                  getItemId={(item) => String(item.id ?? '')}
                  getColumnId={(item) => taskBoardState(item)}
                  renderCard={(item) => (
                    <div className="space-y-1 text-sm">
                      <p className="font-medium">{String(item.name ?? `#${String(item.id)}`)}</p>
                    </div>
                  )}
                  onMove={async ({ itemId, toColumnId }) => {
                    try {
                      const changes = taskStateChanges(ownTasks, [itemId], toColumnId);
                      if (!changes) throw new Error(t('tasks.board.moveFailed'));
                      if (changes[0]) await updateTaskState.mutateAsync(changes[0]);
                    } catch (error) {
                      showWorkflowToast({
                        kind: 'error',
                        title: t('common.error.title'),
                        description: error instanceof Error ? error.message : String(error),
                      });
                    }
                  }}
                />
              </div>
            ),
          },
          {
            id: 'timesheets',
            label: t('projects.timesheets.title', { defaultValue: 'Timesheets' }),
            content: (
              <EntityView config={{ ...timesheetsTableConfig(t), title: '', description: undefined }} data={ownTimesheets} useCard={false} />
            ),
          },
          {
            id: 'change-orders',
            label: t('projects.changeOrders.title', { defaultValue: 'Change orders' }),
            content: (
              <ProjectChangeOrdersPanel
                projectId={projectId}
                projectName={label}
                currencyCode={projectCurrencyCode}
                changeOrders={ownChangeOrders}
                tasks={ownTasks}
                baseline={ownBaseline}
                projectLabels={entityLabels.projectId}
                canCreate={canCreateChangeOrder}
                canApply={canApplyChangeOrder}
                isApplying={applyChangeOrder.isPending}
                onNewChangeOrder={() => {
                  setCreateChangeOrderError(null);
                  setCreatingChangeOrder(true);
                }}
                onApplyChangeOrder={async ({ changeOrderId, metadata }) => {
                  await applyChangeOrder.mutateAsync({ changeOrderId, metadata });
                }}
              />
            ),
          },
          {
            id: 'discussion',
            label: t('projects.page.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="project-discussion">
                <RecordChatter organizationId={organizationId} resModel="project_project" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('common.audit', { defaultValue: 'Audit' }),
            content: <RecordAuditTab tableName="project_project" recordId={projectId} />,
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
          config={editForm}
          isPending={updateProject.isPending}
          closeOnSubmit={false}
          submitError={editError}
          onSubmit={async (formData) => {
            setEditError(null);
            const params = toUpdateProjectParams(formData);
            if (!params) {
              setEditError(t('common.validation.required'));
              return;
            }
            try {
              await updateProject.mutateAsync({ projectId, params: projectsParamsToJson(params) });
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
          config={duplicateForm}
          isPending={createProject.isPending}
          closeOnSubmit={false}
          submitError={duplicateError}
          onSubmit={async (formData) => {
            setDuplicateError(null);
            const params = toCreateProjectParams(formData, pricelists as unknown as Row[], operatingCompanyId);
            if (!params) {
              setDuplicateError(t('common.validation.required'));
              return;
            }
            try {
              await createProject.mutateAsync(projectsParamsToJson(params));
              setDuplicating(false);
              showWorkflowToast({
                kind: 'success',
                title: t('projects.page.duplicated', { defaultValue: 'Project duplicated' }),
                description: String(formData.name ?? ''),
              });
            } catch (error) {
              setDuplicateError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}

      {creatingChangeOrder ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setCreatingChangeOrder(false);
              setCreateChangeOrderError(null);
            }
          }}
          config={projectScopedChangeOrderForm(t)}
          isPending={createChangeOrder.isPending}
          closeOnSubmit={false}
          submitError={createChangeOrderError}
          onSubmit={async (formData) => {
            setCreateChangeOrderError(null);
            const name = String(formData.name ?? '').trim();
            if (!name) {
              const message = t('projects.changeOrders.nameRequired', {
                defaultValue: 'Enter a name for the change order before saving.',
              });
              setCreateChangeOrderError(message);
              throw new Error(message);
            }
            const budgetDelta = Number(formData.budgetDelta ?? 0);
            const plannedHoursDelta = Number(formData.plannedHoursDelta ?? 0);
            const rateDeltaPercent = Number(formData.rateDeltaPercent ?? 0);
            try {
              await createChangeOrder.mutateAsync({
                projectId: id,
                name,
                description:
                  formData.description != null && String(formData.description).trim() !== ''
                    ? String(formData.description).trim()
                    : null,
                scopeDelta:
                  formData.scopeDelta != null && String(formData.scopeDelta).trim() !== ''
                    ? String(formData.scopeDelta).trim()
                    : null,
                budgetDelta: Number.isFinite(budgetDelta) ? budgetDelta : 0,
                plannedHoursDelta: Number.isFinite(plannedHoursDelta) ? plannedHoursDelta : 0,
                rateDeltaPercent: Number.isFinite(rateDeltaPercent) ? rateDeltaPercent : 0,
                metadata: null,
              });
              setCreatingChangeOrder(false);
              showWorkflowToast({
                kind: 'success',
                title: t('projects.changeOrders.created', { defaultValue: 'Change order created' }),
                description: name,
              });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              setCreateChangeOrderError(message);
              throw error;
            }
          }}
        />
      ) : null}

      <AlertDialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <AlertDialogContent data-testid="project-archive-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('projects.page.archiveConfirm', { defaultValue: 'Archive this project?' })}</AlertDialogTitle>
            <AlertDialogDescription>{label}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('erpWorkflow.confirm.dismiss')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmArchive(false);
                changeActive('archive');
              }}
            >
              {t('projects.page.archive', { defaultValue: 'Archive' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </EntityLabelsProvider>
  );
}
