import { entityEnumTag } from '@lumiere/ui/lib/entity-row-values';
import { projectTaskState } from '@lumiere/erp-shared/state-registry';
import { recordHrefWithListRoute } from '../../../lib/record-list-route';

type Row = Record<string, unknown>;

/** Where a project's page lives. */
export function projectHref(project: Row): string | undefined {
  return project.id == null ? undefined : `/projects/${String(project.id)}`;
}

/** Project detail page href preserving the originating list route when present. */
export function projectRecordHref(project: Row, returnHref?: string): string | undefined {
  const href = projectHref(project);
  return href ? recordHrefWithListRoute(href, returnHref) : undefined;
}

export type ProjectRowClickTarget =
  | { kind: 'navigate'; href: string }
  | { kind: 'editTask' }
  | undefined;

/** Projects navigate to their detail page on row click; tasks (no detail page) open edit. */
export function projectRowClickTarget(
  tabId: string,
  row: Row,
  returnHref?: string,
): ProjectRowClickTarget {
  if (tabId === 'projects') {
    const href = projectRecordHref(row, returnHref);
    return href ? { kind: 'navigate', href } : undefined;
  }
  if (tabId === 'tasks') {
    return { kind: 'editTask' };
  }
  return undefined;
}

/* Project.lastUpdateStatus is free text. Task state has its own enum. */
export function projectStatusTag(value: unknown): string {
  return entityEnumTag(value) ?? '';
}

/** The rows of a related list (tasks, timesheets) that belong to one project. */
export function rowsOfProject(rows: ReadonlyArray<Row>, projectId: string): Row[] {
  return rows.filter((row) => String(row.projectId ?? row.project_id ?? '') === projectId);
}

/** Hours logged on a set of timesheet rows. */
export function hoursLogged(timesheets: ReadonlyArray<Row>): number {
  return timesheets.reduce((sum, row) => sum + (Number(row.unitAmount ?? row.unit_amount ?? 0) || 0), 0);
}

export function getProjectFieldValue(project: Record<string, unknown>, fieldName: string): unknown {
  switch (fieldName) {
    case 'name':
      return project.name ?? ''
    case 'pricelistId':
      return String(project.pricelistId ?? '')
    case 'partnerId':
      return String(project.partnerId ?? '')
    case 'billType':
      return String(project.billType ?? 'customer_task')
    case 'pricingType':
      return String(project.pricingType ?? 'task_rate')
    case 'allocatedHours':
      return project.allocatedHours ?? ''
    case 'dateStart':
      return project.dateStart ? new Date(Number(project.dateStart) / 1000).toISOString().split('T')[0] : ''
    case 'dateEnd':
      return project.dateEnd ? new Date(Number(project.dateEnd) / 1000).toISOString().split('T')[0] : ''
    case 'description':
      return project.description ?? ''
    case 'active':
      return project.active ?? true
    default:
      return ''
  }
}


/** Layout fallback only. Unknown states cannot authorize moves or settle pending writes. */
export function taskBoardState(task: Row) {
  return projectTaskState.id(task.state) ?? 'InProgress';
}
