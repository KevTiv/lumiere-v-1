'use client';

import { useMemo, useState } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@lumiere/ui/components/empty';
import { Badge } from '@lumiere/ui/components/badge';
import { Button } from '@lumiere/ui/components/button';
import {
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@lumiere/ui/components/dialog';
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalFooter,
  ErpModalHeader,
} from '@lumiere/ui';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumiere/ui/components/select';
import { Table, TableBody } from '@lumiere/ui/components/table';
import { formatCurrencyAmount } from '@lumiere/ui/lib/entity-row-utils';
import { formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import {
  buildApplyChangeOrderMetadata,
  buildChangeOrderApplyPreview,
  formatSignedHours,
  formatSignedPercent,
  isChangeOrderEligibleToApply,
  normalizeChangeOrderState,
  resolveRecordLabel,
  type HourAllocationMode,
  type Row,
} from './change-order-preview';

export interface ProjectChangeOrdersPanelProps {
  projectId: string;
  projectName: string;
  currencyCode?: string;
  changeOrders: readonly Row[];
  tasks: readonly Row[];
  baseline?: Row | null;
  projectLabels?: ReadonlyMap<string, string>;
  canCreate?: boolean;
  canApply?: boolean;
  isApplying?: boolean;
  onNewChangeOrder?: () => void;
  onApplyChangeOrder: (payload: {
    changeOrderId: string;
    metadata: string | null;
  }) => Promise<void>;
}

function stateBadgeVariant(state: string): 'default' | 'secondary' | 'outline' | 'destructive' {
  switch (state) {
    case 'applied':
      return 'default';
    case 'approved':
      return 'secondary';
    case 'cancelled':
      return 'destructive';
    default:
      return 'outline';
  }
}

function formatBudgetDelta(amount: number, currencyCode?: string): string {
  const formatted = formatCurrencyAmount(Math.abs(amount), currencyCode);
  if (amount > 0) return `+${formatted}`;
  if (amount < 0) return `-${formatted}`;
  return formatted;
}

function formatAppliedDate(value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'object' && 'none' in value) return '—';
  const raw =
    typeof value === 'object' && 'some' in value
      ? (value as { some?: unknown }).some
      : value;
  const date = formatTimestampLike(raw);
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : '—';
}

export function ProjectChangeOrdersPanel({
  projectId,
  projectName,
  currencyCode,
  changeOrders,
  tasks,
  baseline,
  projectLabels,
  canCreate = true,
  canApply = true,
  isApplying = false,
  onNewChangeOrder,
  onApplyChangeOrder,
}: ProjectChangeOrdersPanelProps) {
  const { t } = useTranslation();
  const [selectedForApply, setSelectedForApply] = useState<Row | null>(null);
  const [allocationMode, setAllocationMode] = useState<HourAllocationMode>('proportional');
  const [targetTaskId, setTargetTaskId] = useState<string>('');
  const [applyError, setApplyError] = useState<string | null>(null);

  const sortedTasks = useMemo(
    () =>
      [...tasks].sort((a, b) => {
        const seqDiff = Number(a.sequence ?? 0) - Number(b.sequence ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return String(a.name ?? '').localeCompare(String(b.name ?? ''));
      }),
    [tasks],
  );

  const preview = useMemo(() => {
    if (!selectedForApply) return null;
    return buildChangeOrderApplyPreview(selectedForApply, tasks, baseline, {
      currencyCode,
      hourAllocationMode: allocationMode,
      targetTaskId: targetTaskId || null,
    });
  }, [selectedForApply, tasks, baseline, currencyCode, allocationMode, targetTaskId]);

  const openApplyDialog = (row: Row) => {
    setSelectedForApply(row);
    setAllocationMode('proportional');
    setTargetTaskId(sortedTasks[0]?.id != null ? String(sortedTasks[0].id) : '');
    setApplyError(null);
  };

  const closeApplyDialog = () => {
    setSelectedForApply(null);
    setApplyError(null);
  };

  const handleConfirmApply = async () => {
    if (!selectedForApply || !preview) return;
    setApplyError(null);
    try {
      const metadata = buildApplyChangeOrderMetadata(
        preview.plannedHoursDelta,
        allocationMode,
        targetTaskId || null,
      );
      await onApplyChangeOrder({
        changeOrderId: preview.changeOrderId,
        metadata,
      });
      showWorkflowToast({
        kind: 'success',
        title: t('projects.changeOrders.applied', { defaultValue: 'Change order applied' }),
        description: preview.name,
      });
      closeApplyDialog();
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : String(error));
    }
  };

  const originalBudget = baseline ? Number(baseline.originalBudget ?? baseline.original_budget ?? 0) : null;
  const currentBudget = baseline ? Number(baseline.currentBudget ?? baseline.current_budget ?? 0) : null;
  const originalHours = baseline ? Number(baseline.originalPlannedHours ?? baseline.original_planned_hours ?? 0) : null;
  const currentHours = baseline ? Number(baseline.currentPlannedHours ?? baseline.current_planned_hours ?? 0) : null;

  return (
    <div className="space-y-4" data-testid="project-change-orders-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold tracking-[-0.01em] text-foreground">
            {t('projects.changeOrders.title', { defaultValue: 'Change orders' })}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('projects.changeOrders.description', {
              defaultValue:
                'Track scope, budget, and planned-hour revisions for this project. Applying a change order updates the current baseline while preserving the original.',
            })}
          </p>
        </div>
        {canCreate && onNewChangeOrder ? (
          <Button
            type="button"
            size="sm"
            data-testid="project-new-change-order"
            onClick={onNewChangeOrder}
          >
            {t('projects.changeOrders.newAction', { defaultValue: 'New change order' })}
          </Button>
        ) : null}
      </div>

      <section
        className={workspaceStyles.surface}
        aria-label={t('projects.changeOrders.baseline.title', { defaultValue: 'Project baseline' })}
        data-testid="project-baseline-summary"
      >
        <div className="border-b border-divider px-4 py-2.5">
          <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
            {t('projects.changeOrders.baseline.title', { defaultValue: 'Project baseline' })}
          </h3>
        </div>
        {baseline ? (
          <dl className="grid grid-cols-2 gap-4 px-4 py-3 text-[13px] sm:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">
                {t('projects.changeOrders.baseline.originalBudget', { defaultValue: 'Original budget' })}
              </dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {formatCurrencyAmount(originalBudget ?? 0, currencyCode)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {t('projects.changeOrders.baseline.currentBudget', { defaultValue: 'Current budget' })}
              </dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {formatCurrencyAmount(currentBudget ?? 0, currencyCode)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {t('projects.changeOrders.baseline.originalHours', { defaultValue: 'Original planned hours' })}
              </dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {`${originalHours ?? 0} h`}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {t('projects.changeOrders.baseline.currentHours', { defaultValue: 'Current planned hours' })}
              </dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {`${currentHours ?? 0} h`}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {t('projects.changeOrders.baseline.notCaptured', {
              defaultValue:
                'Not baselined yet — applying your first change order captures the original baseline.',
            })}
          </p>
        )}
      </section>

      {changeOrders.length === 0 ? (
        <Empty data-testid="project-change-orders-empty">
          <EmptyHeader>
            <EmptyTitle>
              {t('projects.changeOrders.emptyTitle', { defaultValue: 'No change orders yet' })}
            </EmptyTitle>
            <EmptyDescription>
              {t('projects.changeOrders.emptyDescription', {
                defaultValue:
                  'Create a change order to propose a scope, budget, or planned-hour revision before rebaselining the project.',
              })}
            </EmptyDescription>
          </EmptyHeader>
          {canCreate && onNewChangeOrder ? (
            <EmptyContent>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onNewChangeOrder}
              >
                {t('projects.changeOrders.newAction', { defaultValue: 'New change order' })}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-(--panel-radius) border" data-testid="project-change-orders-table">
          <Table className="w-full text-left text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className="px-3 py-2 font-medium">
                  {t('projects.changeOrders.columns.name', { defaultValue: 'Name' })}
                </th>
                <th className="px-3 py-2 font-medium">
                  {t('projects.changeOrders.columns.project', { defaultValue: 'Project' })}
                </th>
                <th className="px-3 py-2 font-medium">
                  {t('projects.changeOrders.columns.state', { defaultValue: 'Status' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.budgetDelta', { defaultValue: 'Budget change' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.revisedBudget', { defaultValue: 'Revised budget' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.hoursDelta', { defaultValue: 'Hours change' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.revisedHours', { defaultValue: 'Revised hours' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.rateDelta', { defaultValue: 'Rate change' })}
                </th>
                <th className="px-3 py-2 font-medium">
                  {t('projects.changeOrders.columns.appliedAt', { defaultValue: 'Applied' })}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('projects.changeOrders.columns.actions', { defaultValue: 'Actions' })}
                </th>
              </tr>
            </thead>
            <TableBody>
              {changeOrders.map((row) => {
                const rowId = String(row.id ?? '');
                const state = normalizeChangeOrderState(row.state);
                const eligible = isChangeOrderEligibleToApply(row);
                const budgetDelta = Number(row.budgetDelta ?? row.budget_delta ?? 0);
                const revisedBudget = Number(row.revisedBudget ?? row.revised_budget ?? 0);
                const hoursDelta = Number(row.plannedHoursDelta ?? row.planned_hours_delta ?? 0);
                const revisedHours = Number(row.revisedPlannedHours ?? row.revised_planned_hours ?? 0);
                const rateDelta = Number(row.rateDeltaPercent ?? row.rate_delta_percent ?? 0);
                const resolvedProject =
                  projectLabels?.get(String(row.projectId ?? row.project_id ?? '')) ??
                  (String(row.projectId ?? row.project_id ?? '') === projectId
                    ? projectName
                    : resolveRecordLabel(row.projectId ?? row.project_id, projectLabels));

                return (
                  <tr
                    key={rowId}
                    className="border-b last:border-0"
                    data-testid={`change-order-row-${rowId}`}
                  >
                    <td className="px-3 py-2 font-medium">
                      <div>{String(row.name ?? `#${rowId}`)}</div>
                      {row.scopeDelta || row.scope_delta ? (
                        <div className="text-xs font-normal text-muted-foreground">
                          {String(row.scopeDelta ?? row.scope_delta)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{resolvedProject}</td>
                    <td className="px-3 py-2">
                      <Badge variant={stateBadgeVariant(state)}>
                        {t(`projects.changeOrders.states.${state}`, {
                          defaultValue: state ? state[0]!.toUpperCase() + state.slice(1) : '—',
                        })}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatBudgetDelta(budgetDelta, currencyCode)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatCurrencyAmount(revisedBudget, currencyCode)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatSignedHours(hoursDelta)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{`${revisedHours} h`}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatSignedPercent(rateDelta)}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">
                      {formatAppliedDate(row.appliedAt ?? row.applied_at)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {eligible && canApply ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isApplying}
                          data-testid={`apply-change-order-${rowId}`}
                          onClick={() => openApplyDialog(row)}
                        >
                          {t('projects.changeOrders.applyAction', { defaultValue: 'Apply' })}
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={selectedForApply !== null} onOpenChange={(open) => !open && closeApplyDialog()}>
        <ErpModalContent size="review" data-testid="apply-change-order-dialog">
          {preview ? (
            <>
              <ErpModalHeader>
                <DialogTitle>
                  {t('projects.changeOrders.preview.title', { defaultValue: 'Apply change order' })}:{' '}
                  {preview.name}
                </DialogTitle>
                <DialogDescription>
                  {t('projects.changeOrders.preview.description', {
                    defaultValue:
                      'Review the before-and-after impact on budget, planned hours, and tasks before applying.',
                  })}
                </DialogDescription>
              </ErpModalHeader>

              <ErpModalBody className="space-y-4 text-sm">
                {preview.scopeDelta ? (
                  <p className="rounded-(--panel-radius) border bg-muted/30 px-3 py-2 text-muted-foreground">
                    {preview.scopeDelta}
                  </p>
                ) : null}

                {preview.baselineDrifted ? (
                  <p
                    role="status"
                    className="rounded-(--panel-radius) border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
                    data-testid="change-order-baseline-drift-warning"
                  >
                    {t('projects.changeOrders.preview.baselineDriftWarning', {
                      defaultValue:
                        "Another change order updated the project baseline after this one was drafted. Applying will set the baseline to this change order's revised values.",
                    })}
                  </p>
                ) : null}

                <div className="overflow-x-auto rounded-(--panel-radius) border">
                  <Table className="w-full text-left text-sm">
                    <thead className="border-b bg-muted/40">
                      <tr>
                        <th className="px-3 py-2 font-medium">
                          {t('projects.changeOrders.preview.metric', { defaultValue: 'Metric' })}
                        </th>
                        <th className="px-3 py-2 text-right font-medium">
                          {t('projects.changeOrders.preview.before', { defaultValue: 'Before' })}
                        </th>
                        <th className="px-3 py-2 text-right font-medium">
                          {t('projects.changeOrders.preview.change', { defaultValue: 'Change' })}
                        </th>
                        <th className="px-3 py-2 text-right font-medium">
                          {t('projects.changeOrders.preview.after', { defaultValue: 'After' })}
                        </th>
                      </tr>
                    </thead>
                    <TableBody>
                      <tr className="border-b">
                        <td className="px-3 py-2 font-medium">
                          {t('projects.changeOrders.preview.budget', { defaultValue: 'Budget' })}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrencyAmount(preview.beforeBudget, preview.currencyCode)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatBudgetDelta(preview.budgetDelta, preview.currencyCode)}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {formatCurrencyAmount(preview.afterBudget, preview.currencyCode)}
                        </td>
                      </tr>
                      <tr className="border-b last:border-0">
                        <td className="px-3 py-2 font-medium">
                          {t('projects.changeOrders.preview.plannedHours', {
                            defaultValue: 'Planned hours',
                          })}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {`${preview.beforePlannedHours} h`}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatSignedHours(preview.plannedHoursDelta)}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {`${preview.afterPlannedHours} h`}
                        </td>
                      </tr>
                      {Math.abs(preview.rateDeltaPercent) > 1e-9 ? (
                        <tr>
                          <td className="px-3 py-2 font-medium">
                            {t('projects.changeOrders.preview.rateAdjustment', {
                              defaultValue: 'Rate adjustment',
                            })}
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatSignedPercent(preview.rateDeltaPercent)}
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                        </tr>
                      ) : null}
                    </TableBody>
                  </Table>
                </div>

                {Math.abs(preview.plannedHoursDelta) > 1e-9 ? (
                  preview.noTasksWarning ? (
                    <p
                      className="rounded-(--panel-radius) border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                      data-testid="change-order-no-tasks-note"
                    >
                      {t('projects.changeOrders.preview.noTasksNote', {
                        defaultValue:
                          'This project has no tasks yet. Applying will update the project baseline planned hours only.',
                      })}
                    </p>
                  ) : (
                    <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
                      <div className="space-y-2">
                        <p className="font-medium text-foreground">
                          {t('projects.changeOrders.preview.hourAllocationHeading', {
                            defaultValue: 'How to allocate planned hours',
                          })}
                        </p>
                        <div className="space-y-2">
                          <label className="flex cursor-pointer items-start gap-2">
                            <input
                              type="radio"
                              name="hour-allocation-mode"
                              value="proportional"
                              checked={allocationMode === 'proportional'}
                              onChange={() => setAllocationMode('proportional')}
                              className="mt-1"
                            />
                            <span>
                              <span className="block font-medium">
                                {t('projects.changeOrders.preview.proportionalLabel', {
                                  defaultValue: 'Distribute proportionally across root tasks',
                                })}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {t('projects.changeOrders.preview.proportionalHint', {
                                  defaultValue:
                                    'Splits the hour change across top-level project tasks by their current planned hours (or evenly if none have hours yet).',
                                })}
                              </span>
                            </span>
                          </label>
                          <label className="flex cursor-pointer items-start gap-2">
                            <input
                              type="radio"
                              name="hour-allocation-mode"
                              value="target_task"
                              checked={allocationMode === 'target_task'}
                              onChange={() => setAllocationMode('target_task')}
                              className="mt-1"
                            />
                            <span className="w-full space-y-1.5">
                              <span className="block font-medium">
                                {t('projects.changeOrders.preview.targetTaskLabel', {
                                  defaultValue: 'Assign all hours to one task',
                                })}
                              </span>
                              {allocationMode === 'target_task' ? (
                                <Select
                                  value={targetTaskId}
                                  onValueChange={(value) => setTargetTaskId(value ?? '')}
                                >
                                  <SelectTrigger
                                    aria-label={t('projects.changeOrders.preview.targetTaskLabel', {
                                      defaultValue: 'Assign all hours to one task',
                                    })}
                                    className="w-full"
                                    data-testid="change-order-target-task-select"
                                  >
                                    <SelectValue
                                      placeholder={t('projects.changeOrders.preview.targetTaskPlaceholder', {
                                        defaultValue: 'Select a task',
                                      })}
                                    />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {sortedTasks.map((task) => {
                                      const tid = String(task.id ?? '');
                                      const tName = String(task.name ?? '').trim() || `#${tid}`;
                                      const planned = Number(task.plannedHours ?? task.planned_hours ?? 0);
                                      return (
                                        <SelectItem key={tid} value={tid}>
                                          {`${tName} (${planned} h)`}
                                        </SelectItem>
                                      );
                                    })}
                                  </SelectContent>
                                </Select>
                              ) : null}
                            </span>
                          </label>
                        </div>
                      </div>

                      {preview.taskAdjustments.length > 0 ? (
                        <div className="space-y-1.5">
                          <p className="text-xs font-medium text-muted-foreground">
                            {t('projects.changeOrders.preview.taskImpactHeading', {
                              defaultValue: 'Task hour adjustments',
                            })}
                          </p>
                          <div className="max-h-44 overflow-y-auto ">
                            <Table className="w-full text-left text-xs">
                              <thead className="border-b bg-muted/40">
                                <tr>
                                  <th className="px-2.5 py-1.5 font-medium">
                                    {t('projects.changeOrders.preview.taskColumn', {
                                      defaultValue: 'Task',
                                    })}
                                  </th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">
                                    {t('projects.changeOrders.preview.before', {
                                      defaultValue: 'Before',
                                    })}
                                  </th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">
                                    {t('projects.changeOrders.preview.change', {
                                      defaultValue: 'Change',
                                    })}
                                  </th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">
                                    {t('projects.changeOrders.preview.after', {
                                      defaultValue: 'After',
                                    })}
                                  </th>
                                </tr>
                              </thead>
                              <TableBody>
                                {preview.taskAdjustments.map((adj) => (
                                  <tr key={adj.taskId} className="border-b last:border-0">
                                    <td className="px-2.5 py-1.5 font-medium">{adj.taskName}</td>
                                    <td className="px-2.5 py-1.5 text-right tabular-nums">
                                      {`${adj.beforeHours} h`}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right tabular-nums">
                                      {formatSignedHours(adj.deltaHours)}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right font-medium tabular-nums">
                                      {`${adj.afterHours} h`}
                                    </td>
                                  </tr>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('projects.changeOrders.preview.noHourChangeNote', {
                      defaultValue:
                        'This change order does not change planned hours; task hours will remain unchanged.',
                    })}
                  </p>
                )}

                {applyError ? (
                  <p
                    role="alert"
                    className="rounded-(--panel-radius) border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    data-testid="apply-change-order-error"
                  >
                    {applyError}
                  </p>
                ) : null}
              </ErpModalBody>

              <ErpModalFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeApplyDialog}
                  disabled={isApplying}
                >
                  {t('projects.changeOrders.preview.cancelAction', { defaultValue: 'Cancel' })}
                </Button>
                <Button
                  type="button"
                  disabled={
                    isApplying ||
                    !preview.eligible ||
                    (Math.abs(preview.plannedHoursDelta) > 1e-9 &&
                      !preview.noTasksWarning &&
                      allocationMode === 'target_task' &&
                      !targetTaskId)
                  }
                  data-testid="confirm-apply-change-order"
                  onClick={handleConfirmApply}
                >
                  {isApplying
                    ? t('projects.changeOrders.applying', { defaultValue: 'Applying…' })
                    : t('projects.changeOrders.preview.confirmAction', {
                        defaultValue: 'Apply change order',
                      })}
                </Button>
              </ErpModalFooter>
            </>
          ) : null}
        </ErpModalContent>
      </Dialog>
    </div>
  );
}
