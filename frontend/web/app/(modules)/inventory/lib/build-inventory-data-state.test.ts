import assert from 'node:assert/strict';
import test from 'node:test';
import type { TFunction } from 'i18next';
import { buildInventoryDataState } from './build-inventory-tab-data';

/** Every read is ready unless the test names another state. */
const states = (overrides: Record<string, string>) => {
  const queries = new Proxy({} as Record<string, unknown>, {
    get: (_, key: string) => {
      const state = { status: overrides[key] ?? 'ready' };
      if (key === 'stockQueue') return { incomplete: 0 };
      return key.endsWith('State') ? state : { state };
    },
  });
  return buildInventoryDataState({
    workspace: 'inventory',
    queries: queries as never,
    lowStockQueue: false,
    t: ((key: string) => key) as TFunction,
  });
};

test('Inventory lists wait for the names they join, as Products and Warehouse did', () => {
  const loadingUnits = states({ uomsRead: 'loading' });
  assert.equal(loadingUnits.products.status, 'loading');
  assert.equal(loadingUnits.stock.status, 'loading');
  assert.equal(loadingUnits.lots.status, 'ready');

  const deniedLocations = states({ locationsRead: 'denied' });
  assert.equal(deniedLocations.stock.status, 'denied');
  assert.equal(deniedLocations.transfers.status, 'ready');

  const deniedCategories = states({ productCategoriesRead: 'denied' });
  assert.equal(deniedCategories.products.status, 'denied');
  assert.equal(deniedCategories.stock.status, 'ready');
  assert.equal(states({}).stock.status, 'ready');
});
