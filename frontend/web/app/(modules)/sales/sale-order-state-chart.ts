import { saleOrderState, type SaleOrderStateId } from '@lumiere/erp-shared/state-registry';
import { saleOrderLabels } from '@lumiere/i18n/state-labels';
import type { DonutChartWidget } from '@lumiere/ui/lib/dashboard-types';
import type { TFunction } from 'i18next';

const colors: Record<SaleOrderStateId, string> = {
  Draft: '#94a3b8',
  Sent: '#6366f1',
  ToApprove: '#f59e0b',
  Sale: '#22c55e',
  Done: '#8b5cf6',
  Cancelled: '#ef4444',
};

/** Preserve the total for unresolved rows without linking them to a guessed state. */
export function saleOrderStateChart(
  orders: readonly { state?: unknown }[],
  t: TFunction,
  navigate: (id: SaleOrderStateId) => void,
): DonutChartWidget['data'] {
  const counts = new Map<SaleOrderStateId, number>();
  let unresolved = 0;
  for (const order of orders) {
    const state = saleOrderState.decode(order.state);
    if (state.kind === 'known') counts.set(state.id, (counts.get(state.id) ?? 0) + 1);
    else unresolved++;
  }

  const segments: DonutChartWidget['data']['segments'] = Array.from(counts, ([id, value]) => ({
    id,
    name: saleOrderLabels.label(id, t),
    value,
    color: colors[id],
  }));
  if (unresolved) segments.push({ name: t('sales.workspace.amountUnavailable'), value: unresolved });
  return {
    segments: segments.sort((a, b) => b.value - a.value),
    onSegmentIdClick(id) {
      const state = saleOrderState.decode(id);
      if (state.kind === 'known' && counts.has(state.id)) navigate(state.id);
    },
  };
}
