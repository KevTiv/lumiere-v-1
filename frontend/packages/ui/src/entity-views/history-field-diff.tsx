'use client';

import { useTranslation } from '@lumiere/i18n';
import type { ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cn } from '../lib/utils';

export type HistoryDiffValue =
  | { kind: 'value'; value: string | null }
  | { kind: 'unavailable' }
  | { kind: 'restricted' }
  | { kind: 'absent'; label?: string };

export interface HistoryFieldDiffRow {
  id: string;
  label: string;
  before: HistoryDiffValue;
  after: HistoryDiffValue;
  status?: ReactNode;
  action?: ReactNode;
}

interface HistoryFieldDiffProps {
  fields: readonly HistoryFieldDiffRow[];
  beforeLabel?: string;
  afterLabel?: string;
  className?: string;
  valueTestIdPrefix?: string;
}

/** Match only whole tokens at the edges. Keep long values intact and avoid quadratic text comparisons. */
function highlightEdit(before: string, after: string) {
  if (!before || !after || before.length + after.length > 4096) return { before, after };
  const left = before.split(/(\s+)/);
  const right = after.split(/(\s+)/);
  const limit = Math.min(left.length, right.length);
  let start = 0;
  while (start < limit && left[start] === right[start]) start++;
  let end = 0;
  while (end < limit - start && left.at(-end - 1) === right.at(-end - 1)) end++;
  if (!start && !end) return { before, after };

  function side(tokens: string[], removed: boolean) {
    const stop = tokens.length - end;
    const changed = tokens.slice(start, stop).join("");
    if (!changed) return tokens.join("");
    return <>
      {tokens.slice(0, start).join("")}
      {removed
        ? <del className="rounded-sm bg-destructive/20 no-underline">{changed}</del>
        : <ins className="rounded-sm bg-success/25 no-underline">{changed}</ins>}
      {tokens.slice(stop).join("")}
    </>;
  }
  return { before: side(left, true), after: side(right, false) };
}

interface DiffValueCellProps {
  highlighted?: ReactNode;
  label: string;
  value: HistoryDiffValue;
  labelHidden: boolean;
  mark: 'added' | 'removed' | null;
  testId?: string;
}

function DiffValueCell({ label, labelHidden, value, mark, testId, highlighted }: DiffValueCellProps) {
  const { t } = useTranslation();
  let text: string;
  switch (value.kind) {
    case 'value':
      text =
        value.value === ''
          ? t('recordChanges.emptyText')
          : (value.value ?? t('recordChanges.noValue'));
      break;
    case 'absent':
      text = value.label ?? t('recordChanges.valueAbsent', { defaultValue: 'Field absent' });
      break;
    case 'restricted':
      text = t('recordChanges.valueRestricted', { defaultValue: 'Restricted' });
      break;
    case 'unavailable':
      text = t('recordChanges.valueUnavailable', {
        defaultValue: 'Value not recorded',
      });
      break;
  }

  return (
    <div
      className={cn(
        'grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-start gap-2 px-3 py-[min(0.5rem,var(--table-cell-y))]',
        mark === 'added' && 'bg-success/10 dark:bg-success/15',
        mark === 'removed' && 'bg-destructive/10 dark:bg-destructive/15',
      )}
      data-diff-mark={mark ?? undefined}
      data-value-kind={value.kind}
    >
      <div aria-hidden="true" className="mt-0.5">
        {mark === 'added' && <Plus className="size-4 text-success" />}
        {mark === 'removed' && <Minus className="size-4 text-destructive" />}
      </div>
      <div className="min-w-0 space-y-0.5">
        <span className={labelHidden ? 'sr-only' : 'block text-xs text-muted-foreground [overflow-wrap:anywhere]'}>
          {label}
        </span>
        <span
          className={cn(
            'block whitespace-pre-wrap text-sm tabular-nums [overflow-wrap:anywhere]',
            (value.kind !== 'value' ||
              value.value === null ||
              value.value === '') &&
              'text-muted-foreground',
          )}
          data-testid={testId}
        >
          {highlighted ?? text}
        </span>
      </div>
    </div>
  );
}

/** Nothing was there: a one-sided change shows only its other line, as in a code diff. */
function isEmptySide(value: HistoryDiffValue): boolean {
  return (value.kind === 'absent' && !value.label) || (value.kind === 'value' && value.value === null);
}

/** Renders captured values, removed line above added line, without assigning a change to an unavailable side. */
export function HistoryFieldDiff({
  fields,
  beforeLabel,
  afterLabel,
  className,
  valueTestIdPrefix,
}: HistoryFieldDiffProps) {
  const { t } = useTranslation();
  if (!fields.length) return null;
  return (
    <dl
      className={cn(
        'min-w-0 overflow-hidden rounded-(--panel-radius) border border-border divide-y divide-border',
        className,
      )}
      data-testid="history-field-diff"
    >
      {fields.map(({ id, label, before, after, status, action }) => {
        const edit = before.kind === 'value' && after.kind === 'value' && before.value && after.value
          ? highlightEdit(before.value, after.value) : undefined;
        const changed =
          before.kind === 'value' &&
          after.kind === 'value' &&
          before.value !== after.value;
        const removed =
          before.kind === 'value' && (changed || after.kind === 'absent');
        const added =
          after.kind === 'value' && (changed || before.kind === 'absent');
        const showBefore = !(isEmptySide(before) && after.kind === 'value' && after.value !== null);
        const showAfter = !(isEmptySide(after) && before.kind === 'value' && before.value !== null);
        return (
          <div key={id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-stretch">
            <dt className={cn("border-b border-border bg-muted/50 px-3 py-1.5 text-xs font-medium [overflow-wrap:anywhere]", !status && "col-span-full")}>
              {label}
            </dt>
            {status && <dd className="flex items-center border-b border-border bg-muted/50 pe-3">{status}</dd>}
            <dd className="col-span-full grid min-w-0 grid-cols-1">
              {showBefore && <DiffValueCell
                label={beforeLabel ?? t('recordChanges.beforeThisSave')}
                labelHidden={!beforeLabel && removed}
                value={before}
                highlighted={edit?.before}
                mark={removed ? 'removed' : null}
                testId={valueTestIdPrefix && `${valueTestIdPrefix}-before`}
              />}
              {showAfter && <DiffValueCell
                label={afterLabel ?? t('recordChanges.afterThisSave')}
                labelHidden={!afterLabel && added}
                value={after}
                highlighted={edit?.after}
                mark={added ? 'added' : null}
                testId={valueTestIdPrefix && `${valueTestIdPrefix}-after`}
              />}
            </dd>
            {action && <dd className="col-span-full px-3 py-2">{action}</dd>}
          </div>
        );
      })}
    </dl>
  );
}
