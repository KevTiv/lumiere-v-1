'use client';

import { useState } from 'react';
import { parseRecordId } from '@lumiere/erp-shared/u64';
import { formattingLocale, useTranslation } from '@lumiere/i18n';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lumiere/ui/components/select';
import { HistoryFieldDiff, type HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff';
import { kpiDate } from '@lumiere/ui/lib/kpi-tiles';
import type { SubscriptionScope, WorkflowRow } from './subscription-workflow';

interface Amendment extends WorkflowRow {
  version?: unknown;
  amendmentType?: unknown; amendment_type?: unknown;
  effectiveDate?: unknown; effective_date?: unknown;
  beforeJson?: unknown; before_json?: unknown;
  afterJson?: unknown; after_json?: unknown;
  lineId?: unknown; line_id?: unknown;
}

interface Line extends WorkflowRow {
  productUomQty?: unknown; product_uom_qty?: unknown;
  discount?: unknown;
}

interface Snapshot {
  state?: unknown;
  recurring_next_date?: unknown;
  product_uom_qty?: unknown;
  discount?: unknown;
}

interface Props {
  scope: SubscriptionScope;
  subscription: WorkflowRow;
  amendments: readonly Amendment[];
  lines: readonly Line[];
}

function snapshot(value: unknown): Snapshot | null {
  if (typeof value !== 'string') return null;
  try {
    const data: unknown = JSON.parse(value);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function sameScope(row: WorkflowRow, scope: SubscriptionScope) {
  return parseRecordId(row.organizationId ?? row.organization_id) === scope.organizationId
    && parseRecordId(row.companyId ?? row.company_id) === scope.companyId;
}

function lineKey(value: unknown) {
  if (value && typeof value === 'object') {
    return Object.keys(value).length === 1 && 'some' in value ? parseRecordId(value.some) : undefined;
  }
  return parseRecordId(value);
}

function validQuantity(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= Number.MAX_SAFE_INTEGER;
}

function validDiscount(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 100;
}

function validSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 253402300799;
}

function contractState(value: unknown) {
  return value === 'active' || value === 'paused' || value === 'closed' || value === 'draft';
}

function change(id: string, label: string, before: string, after: string): HistoryFieldDiffRow {
  return { id, label, before: { kind: 'value', value: before }, after: { kind: 'value', value: after } };
}

/** Current projections establish field visibility only. Both values must come from one immutable amendment. */
export function SubscriptionAmendmentReview({ scope, subscription, amendments, lines }: Props) {
  const { t, i18n } = useTranslation();
  const [selected, setSelected] = useState('');
  const subscriptionId = parseRecordId(subscription.id);
  if (!subscriptionId || !sameScope(subscription, scope)) return null;
  const belongs = (row: WorkflowRow) => sameScope(row, scope)
    && parseRecordId(row.subscriptionId ?? row.subscription_id) === subscriptionId;

  const versions = new Set<bigint>();
  const ids = new Set<bigint>();
  const entries: { id: string; version: number; label: string; fields: HistoryFieldDiffRow[] }[] = [];
  const locale = formattingLocale(i18n.language);
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 });
  const percentages = new Intl.NumberFormat(locale, { style: 'unit', unit: 'percent', maximumSignificantDigits: 17 });
  for (const row of amendments) {
    if (!belongs(row)) continue;
    const id = parseRecordId(row.id);
    const version = parseRecordId(row.version);
    if (!id || !version || version > 4294967295n || ids.has(id) || versions.has(version)) return null;
    ids.add(id);
    versions.add(version);

    const effective = kpiDate(row.effectiveDate ?? row.effective_date);
    const before = snapshot(row.beforeJson ?? row.before_json);
    const after = snapshot(row.afterJson ?? row.after_json);
    if (!effective || !Number.isFinite(effective.getTime()) || !before || !after) continue;

    const type = row.amendmentType ?? row.amendment_type;
    const fields: HistoryFieldDiffRow[] = [];
    let title: string;
    if (type === 'pause' || type === 'resume' || type === 'cancel') {
      if (!contractState(subscription.state) || !contractState(before.state) || !contractState(after.state)) continue;
      if (type === 'pause' && !(before.state === 'active' && after.state === 'paused')) continue;
      if (type === 'resume' && !(before.state === 'paused' && after.state === 'active')) continue;
      if (type === 'cancel' && !(before.state !== 'closed' && after.state === 'closed')) continue;
      title = t(`subscriptions.workflow.completed.${type}`);
      fields.push(change('state', t('subscriptions.subscriptions.columns.state'),
        t(`subscriptions.subscriptions.states.${before.state}`), t(`subscriptions.subscriptions.states.${after.state}`)));
    } else if (type === 'renew') {
      const current = kpiDate(subscription.recurringNextDate ?? subscription.recurring_next_date);
      if (!current || !Number.isFinite(current.getTime())) continue;
      const previous = before.recurring_next_date;
      const next = after.recurring_next_date;
      if (!validSeconds(previous) || !validSeconds(next) || next <= previous) continue;
      title = t('subscriptions.workflow.completed.renew');
      fields.push(change('recurringNextDate', t('subscriptions.subscriptions.columns.recurringNextDate'),
        dates.format(previous * 1000), dates.format(next * 1000)));
    } else if (type === 'upgrade' || type === 'downgrade' || type === 'quantity' || type === 'price') {
      const lineId = lineKey(row.lineId ?? row.line_id);
      if (!lineId) continue;
      const matches = lines.filter((line) => belongs(line) && parseRecordId(line.id) === lineId);
      const line = matches[0];
      if (!line || matches.length !== 1) continue;
      title = t('recordChanges.lineUpdated', { id: String(lineId) });
      // These snapshots carry neither currency nor unit of measure. Keep monetary values out.
      if (validQuantity(line.productUomQty ?? line.product_uom_qty)
        && validQuantity(before.product_uom_qty) && validQuantity(after.product_uom_qty)) {
        fields.push(change('quantity', t('subscriptions.forms.ingestUsage.fields.quantity'),
          numbers.format(before.product_uom_qty), numbers.format(after.product_uom_qty)));
      }
      if (validDiscount(line.discount) && validDiscount(before.discount) && validDiscount(after.discount)) {
        fields.push(change('discount', t('subscriptions.amendments.discount'),
          percentages.format(before.discount), percentages.format(after.discount)));
      }
    } else continue;

    const changes = fields.filter((field) => field.before.kind === 'value' && field.after.kind === 'value'
      && field.before.value !== field.after.value);
    if (changes.length === 0) continue;
    const label = t('subscriptions.lifecycle.renewalRecorded', { date: dates.format(effective), version: Number(version) });
    entries.push({ id: String(id), version: Number(version), label: `${label} · ${title}`, fields: changes });
  }
  entries.sort((a, b) => b.version - a.version);
  const entry = entries.find((item) => item.id === selected) ?? entries[0];
  if (!entry) return null;
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" aria-label={t('recordChanges.title')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t('recordChanges.title')}</h2>
        {entries.length === 1 ? <span className="text-sm text-muted-foreground">{entry.label}</span> : (
          <Select value={entry.id} onValueChange={setSelected}>
            <SelectTrigger aria-label={t('subscriptions.amendments.title')} className="h-auto min-h-(--control-height) max-w-full gap-2 text-start [&>span]:line-clamp-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {entries.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
      <HistoryFieldDiff fields={entry.fields} beforeLabel={t('recordChanges.before')} afterLabel={t('recordChanges.after')} />
    </section>
  );
}
