import { entityEnumTag } from '@lumiere/ui/lib/entity-row-values';
import { projectTaskState } from '@lumiere/erp-shared/state-registry';

type Row = Record<string, unknown>;

/** Where a project's page lives. */
export function projectHref(project: Row): string | undefined {
  return project.id == null ? undefined : `/projects/${String(project.id)}`;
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
