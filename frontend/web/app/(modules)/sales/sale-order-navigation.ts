import { saleOrderState } from '@lumiere/erp-shared/state-registry';

/** Upgrade direct order-state links to the module filter format so clearing a filter also clears the URL. */
export function legacyOrderFilterHref(query: string): string | null {
  const params = new URLSearchParams(query);
  if (params.has('tab') && params.get('tab') !== 'orders') return null;
  const values = params.getAll('state');
  if (values.length !== 1) return null;
  const state = saleOrderState.decode(values[0]);
  if (state.kind !== 'known') return null;

  params.delete('state');
  params.set('tab', 'orders');
  if (!params.getAll('filter').some((entry) => entry.startsWith('state:'))) {
    params.append('filter', `state:${state.id}`);
  }
  return `/sales?${params}`;
}
