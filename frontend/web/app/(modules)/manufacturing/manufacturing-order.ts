import { manufacturingOrderLabels } from '@lumiere/i18n/state-labels';
import type { TFunction } from 'i18next';
import { manufacturingOrderState } from '@lumiere/erp-shared/state-registry';
import { compatNumberToDate, isoToDate, stdbTimestampToDate } from '@lumiere/erp-shared/timestamp-values';
import { recordHrefWithListRoute } from '../../../lib/record-list-route';

type Row = Record<string, unknown>;

/** Only released, non-terminal orders contribute to material or workcenter plans. */
export function productionPlanningState(value: unknown) {
  const state = manufacturingOrderState.decode(value);
  if (state.kind === 'unknown') return 'unknown';
  switch (state.id) {
    case 'Confirmed':
    case 'Planned':
    case 'Progress':
    case 'ToClose':
      return 'open';
    case 'Draft':
    case 'Cancelled':
    case 'Done':
      return 'excluded';
  }
}

/** Where a manufacturing order's page lives. */
export function manufacturingOrderHref(order: Row): string | undefined {
  return order.id == null ? undefined : `/manufacturing/orders/${String(order.id)}`;
}

/** Manufacturing order page href preserving the originating list route when present. */
export function manufacturingOrderRecordHref(order: Row, returnHref?: string): string | undefined {
  const href = manufacturingOrderHref(order);
  return href ? recordHrefWithListRoute(href, returnHref) : undefined;
}

export type ManufacturingRowClickTarget =
  | { kind: 'navigate'; href: string }
  | { kind: 'dialog' }
  | undefined;

/** Orders open their detail page on row click; BOMs, work orders and work centers open the action dialog. */
export function manufacturingRowClickTarget(
  tabId: string,
  row: Row,
  returnHref?: string,
): ManufacturingRowClickTarget {
  if (tabId === 'orders') {
    const href = manufacturingOrderRecordHref(row, returnHref);
    return href ? { kind: 'navigate', href } : undefined;
  }
  if (tabId === 'boms' || tabId === 'workorders' || tabId === 'workcenters') {
    return { kind: 'dialog' };
  }
  return undefined;
}

/**
 * Draft → confirmed → in progress → to close → done, with a planned stage between confirmed and
 * in progress only while the order is planned; a cancelled order is shown outside the flow.
 */
export function manufacturingOrderStatusBar(
  order: Row,
  t: TFunction,
): { steps: Array<{ id: string; label: string }>; current: string; terminal?: { label: string } } {
  const state = manufacturingOrderState.id(order.state);
  const steps = manufacturingOrderState.ids
    .filter((id) => id !== 'Cancelled' && (id !== 'Planned' || state === 'Planned'))
    .map((id) => ({ id, label: manufacturingOrderLabels.label(id, t) }));
  if (state === 'Cancelled') {
    return { steps, current: '', terminal: { label: manufacturingOrderLabels.label(state, t) } };
  }
  return { steps, current: state ?? '' };
}

/** Share of the planned quantity already produced, 0 to 100, or null when nothing is planned. */
export function producedPercent(order: Row): number | null {
  const planned = Number(order.productQty ?? order.product_qty);
  const produced = Number(order.qtyProduced ?? order.qty_produced ?? 0);
  if (!Number.isFinite(planned) || planned <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((produced / planned) * 100)));
}

/** The work orders of one manufacturing order. */
export function workordersOfOrder(workorders: ReadonlyArray<Row>, orderId: string): Row[] {
  return workorders.filter((row) => String(row.productionId ?? row.production_id ?? '') === orderId);
}

/** Read dates from both canonical timestamp objects and older row projections. */
export function manufacturingOrderDate(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'some' in value) {
    return manufacturingOrderDate(value.some);
  }
  if (typeof value === 'string') return compatNumberToDate(value) ?? isoToDate(value);
  return stdbTimestampToDate(value) ?? compatNumberToDate(value);
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Count orders planned to finish and orders actually finished by UTC week. */
export function manufacturingCompletionTrend(orders: readonly Row[], now: Date) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const currentMonday = today - ((now.getUTCDay() + 6) % 7) * DAY_MS;
  const start = currentMonday - 7 * WEEK_MS;
  const values = Array.from({ length: 8 }, (_, index) => ({
    week: new Date(start + index * WEEK_MS).toISOString().slice(0, 10),
    planned: 0,
    finished: 0,
  }));

  for (const order of orders) {
    const state = manufacturingOrderState.decode(order.state);
    if (state.kind === 'unknown' || state.id === 'Cancelled') continue;
    const planned = manufacturingOrderDate(order.datePlannedFinished);
    const finished = state.id === 'Done' ? manufacturingOrderDate(order.dateFinished) : null;
    const plannedWeek = planned ? values[Math.floor((planned.getTime() - start) / WEEK_MS)] : undefined;
    const finishedWeek = finished ? values[Math.floor((finished.getTime() - start) / WEEK_MS)] : undefined;
    if (plannedWeek) plannedWeek.planned += 1;
    if (finishedWeek) finishedWeek.finished += 1;
  }
  return values.some((value) => value.planned > 0 || value.finished > 0) ? values : [];
}
