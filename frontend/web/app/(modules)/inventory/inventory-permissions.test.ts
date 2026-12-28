import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModuleConfig } from '@lumiere/ui/lib/module-types';
import { withInventoryPermissions } from './inventory-permissions';

const tab = (id: string, ...actions: { id: string; permission?: unknown }[]) => ({
  id, label: id, type: 'entity', entityConfig: { id, title: id, view: { mode: 'table', columns: [], actions } },
});

test('merged Inventory keeps the Products and Warehouse action gates', () => {
  const own = { resource: 'custom', action: 'read' };
  const { tabs } = withInventoryPermissions({
    id: 'inventory',
    tabs: [
      tab('products', { id: 'edit-product' }, { id: 'delete-product' }, { id: 'compare', permission: own }),
      tab('product-categories', { id: 'delete-category' }),
      tab('warehouses', { id: 'delete-warehouse' }),
      tab('transfers', { id: 'validate-picking' }, { id: 'unlisted' }),
      tab('routes', { id: 'edit-route' }),
      tab('replenishment', { id: 'execute-replenishment-rule' }),
    ],
  } as unknown as ModuleConfig);
  const permissions = tabs.map(({ entityConfig }) =>
    entityConfig?.view.mode === 'table' ? entityConfig.view.actions?.map(({ permission }) => permission) : null,
  );
  assert.deepEqual(permissions, [
    [{ resource: 'product', action: 'write' }, { resource: 'product', action: 'delete' }, own],
    [{ resource: 'product_category', action: 'delete' }],
    [{ resource: 'warehouse', action: 'delete' }],
    [{ resource: 'stock_picking', action: 'write' }, undefined],
    [undefined],
    [{ resource: 'replenishment_rule', action: 'execute' }],
  ]);
  assert.deepEqual(tabs.map(({ createPermission }) => createPermission?.resource), [
    undefined, 'product_category', 'warehouse', 'stock_picking', undefined, 'replenishment_rule',
  ]);
});
