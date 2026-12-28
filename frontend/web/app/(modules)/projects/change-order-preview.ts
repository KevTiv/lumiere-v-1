import { entityEnumTag } from '@lumiere/ui/lib/entity-row-values';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';

export type Row = EntityRow;

type OptionWrapper = { some?: unknown; none?: unknown };

export type ChangeOrderState = 'draft' | 'approved' | 'applied' | 'cancelled' | string;

export type ChangeOrderIneligibleReason = 'already_applied' | 'cancelled' | 'invalid_state';

export type HourAllocationMode = 'proportional' | 'target_task';

export interface TaskHourAdjustment {
  taskId: string;
  taskName: string;
  beforeHours: number;
  deltaHours: number;
  afterHours: number;
}

export interface ChangeOrderApplyPreview {
  changeOrderId: string;
  name: string;
  description: string;
  scopeDelta: string;
  state: ChangeOrderState;
  eligible: boolean;
  ineligibleReason?: ChangeOrderIneligibleReason;
  currencyCode?: string;
  beforeBudget: number;
  budgetDelta: number;
  afterBudget: number;
  snapshotBaselineBudget: number;
  beforePlannedHours: number;
  plannedHoursDelta: number;
  afterPlannedHours: number;
  snapshotBaselineHours: number;
  baselineDrifted: boolean;
  rateDeltaPercent: number;
  hourAllocationMode: HourAllocationMode;
  targetTaskId: string | null;
  taskAdjustments: TaskHourAdjustment[];
  noTasksWarning: boolean;
}

function readNum(row: Row | undefined, camel: string, snake: string): number {
  if (!row) return 0;
  const raw = row[camel] ?? row[snake];
  const parsed = Number(raw ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function readOptionalText(row: Row | undefined, camel: string, snake: string): string {
  if (!row) return '';
  const raw = row[camel] ?? row[snake];
  if (raw == null) return '';
  if (typeof raw === 'object' && 'some' in raw) {
    const inner = (raw as OptionWrapper).some;
    return inner == null ? '' : String(inner).trim();
  }
  if (typeof raw === 'object' && 'none' in raw) {
    return '';
  }
  return String(raw).trim();
}

export function normalizeChangeOrderState(raw: unknown): ChangeOrderState {
  const tag = entityEnumTag(raw);
  if (tag) return tag.trim().toLowerCase();
  if (typeof raw === 'string') return raw.trim().toLowerCase();
  return '';
}

/** Matches server rules in `apply_project_change_order`: draft and approved change orders can be applied. */
export function isChangeOrderEligibleToApply(row: Row): boolean {
  const state = normalizeChangeOrderState(row.state);
  return state === 'draft' || state === 'approved';
}

export function getChangeOrderIneligibleReason(row: Row): ChangeOrderIneligibleReason | undefined {
  const state = normalizeChangeOrderState(row.state);
  if (state === 'draft' || state === 'approved') return undefined;
  if (state === 'applied') return 'already_applied';
  if (state === 'cancelled') return 'cancelled';
  return 'invalid_state';
}

function hasParentTask(task: Row): boolean {
  const raw = task.parentId ?? task.parent_id;
  if (raw == null || raw === '') return false;
  if (typeof raw === 'object') {
    const record = raw as OptionWrapper;
    if ('none' in record) return false;
    if ('some' in record) return record.some != null && String(record.some).trim() !== '';
  }
  return true;
}

function roundHoursHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

function compareTaskOrder(a: Row, b: Row): number {
  const seqA = readNum(a, 'sequence', 'sequence');
  const seqB = readNum(b, 'sequence', 'sequence');
  if (seqA !== seqB) return seqA - seqB;
  const idA = String(a.id ?? '');
  const idB = String(b.id ?? '');
  if (/^\d+$/.test(idA) && /^\d+$/.test(idB)) {
    const bigA = BigInt(idA);
    const bigB = BigInt(idB);
    if (bigA < bigB) return -1;
    if (bigA > bigB) return 1;
    return 0;
  }
  return idA.localeCompare(idB);
}

/** Deterministic candidate tasks mirroring `apply_project_change_order` on the server. */
export function selectProportionalCandidateTasks(tasks: readonly Row[]): Row[] {
  const rootTasks = tasks.filter((task) => !hasParentTask(task));
  const candidates = rootTasks.length > 0 ? [...rootTasks] : [...tasks];
  candidates.sort(compareTaskOrder);
  return candidates;
}

export function computeTaskHourAdjustments(
  tasks: readonly Row[],
  plannedHoursDelta: number,
  mode: HourAllocationMode,
  targetTaskId: string | null,
): TaskHourAdjustment[] {
  if (Math.abs(plannedHoursDelta) <= 1e-9 || tasks.length === 0) {
    return [];
  }

  if (mode === 'target_task') {
    if (!targetTaskId) return [];
    const target = tasks.find((task) => String(task.id ?? '') === targetTaskId);
    if (!target) return [];
    const beforeHours = readNum(target, 'plannedHours', 'planned_hours');
    const afterHours = roundHoursHundredths(Math.max(0, beforeHours + plannedHoursDelta));
    return [
      {
        taskId: String(target.id),
        taskName: String(target.name ?? '').trim() || `#${String(target.id)}`,
        beforeHours,
        deltaHours: roundHoursHundredths(afterHours - beforeHours),
        afterHours,
      },
    ];
  }

  const candidates = selectProportionalCandidateTasks(tasks);
  if (candidates.length === 0) return [];

  if (candidates.length === 1) {
    const only = candidates[0]!;
    const beforeHours = readNum(only, 'plannedHours', 'planned_hours');
    const afterHours = roundHoursHundredths(Math.max(0, beforeHours + plannedHoursDelta));
    return [
      {
        taskId: String(only.id),
        taskName: String(only.name ?? '').trim() || `#${String(only.id)}`,
        beforeHours,
        deltaHours: roundHoursHundredths(afterHours - beforeHours),
        afterHours,
      },
    ];
  }

  const totalPlanned = candidates.reduce(
    (sum, task) => sum + Math.max(0, readNum(task, 'plannedHours', 'planned_hours')),
    0,
  );
  const count = candidates.length;
  let allocatedDelta = 0;

  return candidates.map((task, index) => {
    const beforeHours = readNum(task, 'plannedHours', 'planned_hours');
    const share =
      index + 1 === count
        ? roundHoursHundredths(plannedHoursDelta - allocatedDelta)
        : totalPlanned > 1e-9
          ? roundHoursHundredths(plannedHoursDelta * (Math.max(0, beforeHours) / totalPlanned))
          : roundHoursHundredths(plannedHoursDelta / count);
    allocatedDelta = roundHoursHundredths(allocatedDelta + share);
    const afterHours = roundHoursHundredths(Math.max(0, beforeHours + share));
    return {
      taskId: String(task.id),
      taskName: String(task.name ?? '').trim() || `#${String(task.id)}`,
      beforeHours,
      deltaHours: roundHoursHundredths(afterHours - beforeHours),
      afterHours,
    };
  });
}

export function buildChangeOrderApplyPreview(
  changeOrder: Row,
  projectTasks: readonly Row[],
  baseline?: Row | null,
  options?: {
    currencyCode?: string;
    hourAllocationMode?: HourAllocationMode;
    targetTaskId?: string | null;
  },
): ChangeOrderApplyPreview {
  const state = normalizeChangeOrderState(changeOrder.state);
  const eligible = isChangeOrderEligibleToApply(changeOrder);
  const ineligibleReason = getChangeOrderIneligibleReason(changeOrder);

  const snapshotBaselineBudget = readNum(changeOrder, 'baselineBudget', 'baseline_budget');
  const budgetDelta = readNum(changeOrder, 'budgetDelta', 'budget_delta');
  const afterBudget = readNum(changeOrder, 'revisedBudget', 'revised_budget');

  const snapshotBaselineHours = readNum(
    changeOrder,
    'baselinePlannedHours',
    'baseline_planned_hours',
  );
  const plannedHoursDelta = readNum(changeOrder, 'plannedHoursDelta', 'planned_hours_delta');
  const afterPlannedHours = readNum(changeOrder, 'revisedPlannedHours', 'revised_planned_hours');
  const rateDeltaPercent = readNum(changeOrder, 'rateDeltaPercent', 'rate_delta_percent');

  const beforeBudget = baseline
    ? readNum(baseline, 'currentBudget', 'current_budget')
    : snapshotBaselineBudget;
  const beforePlannedHours = baseline
    ? readNum(baseline, 'currentPlannedHours', 'current_planned_hours')
    : snapshotBaselineHours;

  const baselineDrifted =
    baseline != null &&
    (Math.abs(beforeBudget - snapshotBaselineBudget) > 0.005 ||
      Math.abs(beforePlannedHours - snapshotBaselineHours) > 0.005);

  const hourAllocationMode: HourAllocationMode = options?.hourAllocationMode ?? 'proportional';
  const targetTaskId = options?.targetTaskId ?? null;
  const taskAdjustments = computeTaskHourAdjustments(
    projectTasks,
    plannedHoursDelta,
    hourAllocationMode,
    targetTaskId,
  );

  return {
    changeOrderId: String(changeOrder.id ?? ''),
    name: String(changeOrder.name ?? '').trim() || `#${String(changeOrder.id ?? '')}`,
    description: readOptionalText(changeOrder, 'description', 'description'),
    scopeDelta: readOptionalText(changeOrder, 'scopeDelta', 'scope_delta'),
    state,
    eligible,
    ineligibleReason,
    currencyCode: options?.currencyCode,
    beforeBudget,
    budgetDelta,
    afterBudget,
    snapshotBaselineBudget,
    beforePlannedHours,
    plannedHoursDelta,
    afterPlannedHours,
    snapshotBaselineHours,
    baselineDrifted,
    rateDeltaPercent,
    hourAllocationMode,
    targetTaskId,
    taskAdjustments,
    noTasksWarning: Math.abs(plannedHoursDelta) > 1e-9 && projectTasks.length === 0,
  };
}

/** Encodes the chosen hour allocation strategy into `ApplyProjectChangeOrderParams.metadata`. */
export function buildApplyChangeOrderMetadata(
  plannedHoursDelta: number,
  mode: HourAllocationMode,
  targetTaskId: string | null,
): string | null {
  if (Math.abs(plannedHoursDelta) <= 1e-9) {
    return null;
  }
  if (mode === 'target_task') {
    const trimmed = (targetTaskId ?? '').trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new Error('Choose a target task before applying.');
    }
    const numeric = Number(trimmed);
    return JSON.stringify({
      hour_allocation_mode: 'target_task',
      target_task_id: Number.isSafeInteger(numeric) ? numeric : trimmed,
    });
  }
  return JSON.stringify({ hour_allocation_mode: 'proportional' });
}

/** Resolves a related-record ID to its display name, `#id` if unknown, or `—` when blank. */
export function resolveRecordLabel(
  id: unknown,
  labels?: ReadonlyMap<string, string>,
): string {
  if (id == null) return '—';
  if (typeof id === 'object') {
    const rec = id as OptionWrapper;
    if ('none' in rec) return '—';
    if ('some' in rec) return resolveRecordLabel(rec.some, labels);
  }
  const key = String(id).trim();
  if (!key) return '—';
  return labels?.get(key) ?? `#${key}`;
}

export function formatSignedHours(value: number): string {
  const rounded = roundHoursHundredths(value);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded} h`;
}

export function formatSignedPercent(value: number): string {
  const rounded = roundHoursHundredths(value);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded}%`;
}
