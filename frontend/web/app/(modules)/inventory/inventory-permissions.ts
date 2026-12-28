import type { EntitySurfacePermission } from '@lumiere/ui/lib/entity-view-types';
import type { ModuleConfig } from '@lumiere/ui/lib/module-types';
import { CATALOG_ACTION_PERMISSIONS, PRODUCT_CATALOG_TAB_IDS } from './product-catalog';
import { ACTION_PERMISSIONS, CREATE_PERMISSIONS, WAREHOUSE_TAB_IDS } from './warehouse-workspace';

const catalogTabs: ReadonlySet<string> = new Set(PRODUCT_CATALOG_TAB_IDS);
const warehouseTabs: ReadonlySet<string> = new Set(WAREHOUSE_TAB_IDS);
const createPermissions: Readonly<Record<string, EntitySurfacePermission>> = {
  ...CREATE_PERMISSIONS,
  'product-categories': { resource: 'product_category', action: 'create' },
};

/**
 * The merged Inventory workspace keeps the action gates of the former Products
 * and Warehouse pages. The server remains the authority for every command.
 */
export function withInventoryPermissions(config: ModuleConfig): ModuleConfig {
  return {
    ...config,
    tabs: config.tabs.map((tab) => {
      const actions = catalogTabs.has(tab.id)
        ? CATALOG_ACTION_PERMISSIONS
        : warehouseTabs.has(tab.id)
          ? ACTION_PERMISSIONS
          : undefined;
      if (!actions) return tab;
      const gated = { ...tab, createPermission: tab.createPermission ?? createPermissions[tab.id] };
      const view = tab.entityConfig?.view;
      if (!tab.entityConfig || view?.mode !== 'table') return gated;
      return {
        ...gated,
        entityConfig: {
          ...tab.entityConfig,
          view: {
            ...view,
            actions: view.actions?.map((action) => {
              const permission = action.permission ?? actions[action.id];
              return permission ? { ...action, permission } : action;
            }),
          },
        },
      };
    }),
  };
}
