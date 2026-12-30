import assert from "node:assert/strict";
import test from "node:test";
import type { TFunction } from "i18next";
import type { EntityRow, EntityViewConfig } from "@lumiere/ui/lib/entity-view-types";
import { replenishmentRulesTableConfig } from "@lumiere/ui/lib/inventory-entity-configs";
import { moduleCollection, type ModuleDataState } from "@lumiere/ui/lib/module-data-state";
import type { ModuleConfig } from "@lumiere/ui/lib/module-types";
import { moduleTabDestination } from "@/lib/module-tab-navigation";
import { INVENTORY_OPERATIONAL_LISTS } from "./lib/inventory-client-helpers";
import { inventoryOperationalTable, STOCK_LOCATION_FILTER_KEY, WAREHOUSE_TAB_IDS, warehouseDataStates, warehouseRows, warehouseStockDetail, warehouseTable, warehouseTransferRows, warehouseWorkspace } from "./warehouse-workspace";

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as TFunction;
const ready: ModuleDataState = { status: "ready" };

test("warehouse joins preserve exact identifiers, source quantities and historical units", () => {
  const source = {
    id: 4n,
    product_id: "90071992547409931",
    location_id: { some: "90071992547409932" },
    location_dest_id: 7n,
    product_uom: 3n,
    quantity: "0.000001",
    inventory_quantity: 0,
    inventory_quantity_set: true,
    available_quantity: "-2.125",
    product_uom_qty: "24.75",
  };
  const [row] = warehouseRows(
    [source],
    [{ id: "90071992547409931", name: "Coffee", default_code: "COF-01", uom_id: 2n }],
    [{ id: "90071992547409932", complete_name: "Main / Shelf 1" }, { id: 7n, name: "Packing" }],
    [{ id: 2n, name: "Kilogram" }, { id: 3n, name: "Gram" }],
  );
  assert.equal(row?.id, source.id);
  assert.equal(row?.product_id, source.product_id);
  assert.equal(row?.location_id, source.location_id);
  assert.equal(row?.warehouseProductName, "Coffee");
  assert.equal(row?.warehouseProductCode, "COF-01");
  assert.equal(row?.warehouseLocationId, "90071992547409932");
  assert.equal(row?.warehouseLocationName, "Main / Shelf 1");
  assert.equal(row?.warehouseDestinationName, "Packing");
  assert.equal(row?.warehouseUnitName, "Gram");
  assert.equal(row?.warehouseCountedQuantity, 0);
  for (const key of ["quantity", "inventory_quantity", "available_quantity", "product_uom_qty"] as const) {
    assert.equal(row?.[key], source[key]);
  }
  assert.equal("warehouseProductName" in source, false);
});

test("missing references stay unavailable and never manufacture a zero quantity or default unit", () => {
  const [row] = warehouseRows([{ id: 1n, productId: 9n, locationId: 10n, productUom: 99n }], [], [], []);
  assert.equal(row?.warehouseProductName, null);
  assert.equal(row?.warehouseLocationName, null);
  assert.equal(row?.warehouseUnitName, null);
  assert.equal(row?.quantity, undefined);
  assert.equal(row?.warehouseCountedQuantity, null);
  const [uncounted] = warehouseRows([{ id: 2n, inventoryQuantity: 0, inventoryQuantitySet: false }], [], []);
  assert.equal(uncounted?.inventoryQuantity, 0);
  assert.equal(uncounted?.warehouseCountedQuantity, null);
  const [malformed] = warehouseRows([{ id: 1n, productId: Number.MAX_SAFE_INTEGER + 1 }], [{ id: "9007199254740992", name: "Must not join rounded ID" }], []);
  assert.equal(malformed?.warehouseProductName, null);
});

test("denied and failed dependencies cannot supply cached labels or a ready stock view", () => {
  const denied = moduleCollection({ isLoading: false, isError: true, error: { status: 403 }, data: [{ id: 2n, name: "Cached secret product" }], refetch: () => undefined });
  const [row] = warehouseRows([{ id: 1n, productId: 2n }], denied.rows, []);
  assert.equal(row?.warehouseProductName, null);
  const states = { stock: ready, products: denied.state, locations: ready, uoms: ready, transfers: ready };
  assert.equal(warehouseDataStates(states).stock.status, "denied");
  assert.deepEqual(warehouseDataStates(states).transfers, ready);
  assert.equal(warehouseDataStates({ ...states, products: { status: "partial" } as ModuleDataState }).stock.status, "error");
  assert.equal(warehouseDataStates({ stock: ready, products: ready, locations: ready }).stock.status, "error");
  assert.equal(warehouseDataStates({ ...states, products: { status: "loading" } as ModuleDataState }).stock.status, "loading");
});

test("stock view leads with named identity and filters by exact location without relabeling counts as on-hand", () => {
  const execute = () => undefined;
  const table: EntityViewConfig = {
    id: "stock-quants-table", title: "Stock", view: {
      mode: "table", rowKey: "id", columns: [
        { key: "productId", label: "Product ID" }, { key: "locationId", label: "Location" },
        { key: "availableQuantity", label: "Available", type: "number" },
        { key: "inventoryQuantity", label: "On hand", type: "number" },
      ], actions: [{ id: "move-stock-quant", label: "Move", onClick: execute }],
    },
  };
  const result = warehouseTable(table, "stock", [{ id: 1n, name: "Shelf" }, { id: 2n, name: "Shelf" }], t);
  if (result.view.mode !== "table") assert.fail("Expected stock table");
  assert.deepEqual(result.view.columns.slice(0, 4).map((column) => column.key), ["warehouseProductName", "warehouseLocationName", "warehouseUnitName", "quantity"]);
  assert.equal(result.view.columns.find((column) => column.key === "warehouseProductCode")?.defaultHidden, true);
  assert.equal(result.view.columns.find((column) => column.key === "warehouseCountedQuantity")?.label, "Counted");
  assert.deepEqual(result.view.filters?.[0]?.options, [{ value: "1", label: "Shelf" }, { value: "2", label: "Shelf" }]);
  assert.equal(result.view.actions?.[0]?.onClick, execute);
  assert.deepEqual(result.view.actions?.[0]?.permission, { resource: "stock_quant", action: "write" });
  assert.equal(result.view.columns[0]?.render?.(null, {}), "Unavailable");
  assert.equal(table.view.mode === "table" && table.view.columns[0]?.key, "productId");
});

test("Inventory stock adopts the shared presentation while keeping its stock actions", () => {
  const openCreate = () => undefined;
  const actions = [{ id: "csv-stock-quant", label: "Import stock", onClick: openCreate }];
  const source: EntityViewConfig = {
    id: "stock-quants-table",
    title: "Stock",
    description: "Stock levels",
    view: {
      mode: "table",
      columns: [
        { key: "productId", label: "Product" },
        { key: "locationId", label: "Location" },
        { key: "inventoryQuantity", label: "On hand", type: "number" },
      ],
      actions,
      emptyState: { actionLabel: "Create", onAction: openCreate },
    },
  };
  const locations = [{ id: "90071992547409931", name: "Receiving" }];
  const inventory = inventoryOperationalTable(source, "stock", locations, t);
  const warehouse = warehouseTable(source, "stock", locations, t);
  if (inventory.view.mode !== "table" || warehouse.view.mode !== "table") assert.fail("Expected stock tables");

  assert.deepEqual(inventory.view.columns.map(({ key }) => key), warehouse.view.columns.map(({ key }) => key));
  assert.equal(inventory.view.filters?.[0]?.key, STOCK_LOCATION_FILTER_KEY);
  assert.equal(inventory.view.filters?.[0]?.options?.[0]?.value, locations[0]?.id);
  assert.equal(inventory.view.actions, actions);
  assert.equal(inventory.view.emptyState?.onAction, openCreate);
  assert.equal(inventory.description, source.description);
  assert.deepEqual(warehouse.view.actions, []);
  assert.equal(warehouse.view.emptyState?.onAction, undefined);
});

test("warehouse projection keeps existing operation and record owners, and its groups cannot resurrect excluded tabs", () => {
  const transferHref = (row: Record<string, unknown>) => `/inventory/transfers/${String(row.id)}`;
  const source: ModuleConfig = {
    id: "inventory", title: "Inventory", defaultTab: "dashboard",
    tabs: [...WAREHOUSE_TAB_IDS, "products", "dashboard", "3d-view", "quality", "routes", "warehouse-tasks"].map((id) => ({
      id, label: id, type: "entity" as const,
      ...(id === "transfers" ? { createAction: "createStockPicking", recordSheet: { titleKey: "name", detailConfig: { mode: "detail" as const, sections: [] }, openHref: transferHref } } : {}),
      ...(id === "locations" ? { createAction: "createStockLocation" } : {}),
    })),
    tabGroups: [{ label: "Old", tabIds: ["products", "3d-view"] }],
    workspaceNav: { workspaces: [{ id: "old", label: "Old", tabIds: ["warehouse-tasks"] }] },
  };
  const result = warehouseWorkspace(source, t);
  assert.equal(result.id, "warehouse");
  assert.equal(result.defaultTab, "stock");
  assert.deepEqual(result.tabs.map((tab) => tab.id), WAREHOUSE_TAB_IDS);
  assert.deepEqual(result.workspaceNav?.workspaces.flatMap((group) => group.tabIds), WAREHOUSE_TAB_IDS);
  assert.equal(result.tabGroups, undefined);
  assert.equal(result.workBoard, undefined);
  assert.equal(result.tabs.find((tab) => tab.id === "transfers")?.recordSheet?.openHref, transferHref);
  assert.equal(result.tabs.find((tab) => tab.id === "locations")?.createAction, "createStockLocation");
  assert.deepEqual(result.tabs.find((tab) => tab.id === "locations")?.createPermission, { resource: "stock_location", action: "create" });
  assert.deepEqual(result.tabs.find((tab) => tab.id === "warehouses")?.createPermission, { resource: "warehouse", action: "create" });
  assert.equal(source.defaultTab, "dashboard");
  for (const tab of ["products", "dashboard", "3d-view", "quality", "routes", "warehouse-tasks", "unknown"]) {
    assert.equal(moduleTabDestination({ pathname: "/warehouse", query: "", tab, defaultTab: "stock", validTabs: WAREHOUSE_TAB_IDS }), null);
  }
  assert.equal(moduleTabDestination({ pathname: "/warehouse", query: "company=4&filter=id:1", tab: "transfers", defaultTab: "stock", validTabs: WAREHOUSE_TAB_IDS }), "/warehouse?company=4&tab=transfers");
});

test("sparse projections only navigate tabs that the source actually supplies", () => {
  const result = warehouseWorkspace({ id: "inventory", title: "Inventory", tabs: [{ id: "stock", label: "Stock", type: "entity" }] }, t);
  assert.deepEqual(result.workspaceNav?.workspaces.map((group) => group.tabIds), [["stock"]]);
});

test("replenishment rules are listed and searched by product and location names, never IDs", () => {
  const rules = warehouseRows(
    [{ id: 9n, product_id: 41n, location_id: 119n, product_min_qty: 10, product_max_qty: 20 }, { id: 10n, productId: 42n, locationId: 120n }],
    [{ id: 41n, name: "Layer feed", default_code: "FEED-1" }],
    [{ id: 119n, complete_name: "Main / Shelf 1" }],
  );
  const { view } = inventoryOperationalTable(replenishmentRulesTableConfig(t), "replenishment", [], t);
  if (view.mode !== "table") assert.fail("Expected replenishment table");
  assert.deepEqual(view.columns.slice(0, 4).map((column) => column.key), [
    "warehouseProductName", "warehouseLocationName", "productMinQty", "productMaxQty",
  ]);
  const cells = (row: EntityRow) => view.columns.slice(0, 2).map((column) => column.render?.(row[column.key], row));
  assert.deepEqual(cells(rules[0]!), ["Layer feed", "Main / Shelf 1"]);
  assert.deepEqual(cells(rules[1]!), ["Unavailable", "Unavailable"]);
  for (const key of ["warehouseProductName", "warehouseProductCode", "warehouseLocationName"]) {
    assert.ok(view.searchKeys?.includes(key), key);
  }
  assert.ok(INVENTORY_OPERATIONAL_LISTS.has("replenishment"));
});

test("bounded replenishment keeps native scheduling owners and gates each command by its exact permission", () => {
  const schedule = () => undefined;
  const table: EntityViewConfig = {
    id: "replenishment", title: "Replenishment", view: {
      mode: "table", columns: [], actions: [
        { id: "execute-replenishment-rule", label: "Execute", onClick: schedule },
        { id: "schedule-replenishment-run", label: "Schedule", onClick: schedule },
        { id: "cancel-replenishment-run", label: "Cancel", onClick: schedule },
      ],
    },
  };
  const result = warehouseTable(table, "replenishment", [], t);
  if (result.view.mode !== "table" || table.view.mode !== "table") assert.fail("Expected replenishment table");
  assert.deepEqual(result.view.actions?.map((action) => action.id), ["execute-replenishment-rule", "schedule-replenishment-run", "cancel-replenishment-run"]);
  assert.ok(result.view.actions?.every((action) => action.onClick === schedule));
  assert.deepEqual(result.view.actions?.map((action) => action.permission), [
    { resource: "replenishment_rule", action: "execute" },
    { resource: "replenishment_rule", action: "write" },
    { resource: "replenishment_rule", action: "write" },
  ]);
  assert.equal(table.view.actions?.length, 3);
});

test("Warehouse stock detail matches the list's on-hand/count distinction without changing legacy detail", () => {
  const otherSection = { id: "other", fields: [{ key: "value", label: "Value" }] };
  const source = {
    mode: "detail" as const, sections: [
      { id: "stock", fields: [{ key: "productId", label: "Product ID" }, { key: "locationId", label: "Location" }, { key: "inventoryQuantity", label: "On hand" }] },
      otherSection,
    ],
  };
  const result = warehouseStockDetail(source, t);
  assert.deepEqual(result.sections[0]?.fields.map((field) => field.key), ["warehouseProductName", "warehouseLocationName", "warehouseUnitName", "quantity", "warehouseCountedQuantity"]);
  assert.equal(result.sections[0]?.fields.find((field) => field.key === "warehouseCountedQuantity")?.label, "Counted");
  assert.equal(result.sections[0]?.fields[2]?.render?.(null, {}), "Unavailable");
  assert.equal(result.sections[1], otherSection);
  assert.equal(source.sections[0]?.fields[2]?.key, "inventoryQuantity");
});

test("transfer tasks follow readable location routes, including returns, without guessing operation IDs", () => {
  const locations = [
    { id: "90071992547409931", usage: "supplier" },
    { id: 2n, usage: "internal" },
    { id: 3n, usage: "customer" },
    { id: 4n, usage: "production" },
    { id: 5n },
  ];
  const rows = [
    { id: 1n, location_id: { some: "90071992547409931" }, location_dest_id: 2n, picking_type_id: 999n },
    { id: 2n, locationId: 2n, locationDestId: 3n, pickingTypeId: 999n },
    { id: 3n, locationId: 2n, locationDestId: 2n },
    { id: 4n, locationId: 3n, locationDestId: 2n, isReturn: true },
    { id: 5n, locationId: 2n, locationDestId: "90071992547409931", isReturn: true },
    { id: 6n, locationId: 4n, locationDestId: 2n },
    { id: 7n, locationId: 5n, locationDestId: 2n },
    { id: 8n, locationId: 2n, locationDestId: 404n, pickingTypeId: 1n },
  ];
  const result = warehouseTransferRows(rows, locations);
  assert.deepEqual(result.map((row) => row.warehouseTransferTask), ["receive", "deliver", "internal", "receive", "deliver", "other", "unavailable", "unavailable"]);
  result.forEach((row, index) => {
    const { warehouseTransferTask: _task, warehouseLocationName: _location, warehouseDestinationName: _destination, ...source } = row;
    assert.deepEqual(source, rows[index]);
  });
  assert.equal("warehouseTransferTask" in rows[0]!, false);
  assert.equal(warehouseTransferRows(rows.slice(0, 1), [])[0]?.warehouseTransferTask, "unavailable");
});

test("authorized receipt rows survive an unavailable optional location lookup without using cached task labels", () => {
  const receipt = { id: 24n, name: "IN-00024", state: "done", locationId: 1n, locationDestId: 2n };
  const cachedLocations = [
    { id: 1n, usage: "supplier", name: "Vendor dock" },
    { id: 2n, usage: "internal", completeName: "Main / Receiving" },
  ];
  for (const status of ["denied", "error", "partial", "loading"] as const) {
    const locations: ModuleDataState = { status };
    const states: Record<"transfers" | "locations", ModuleDataState> = warehouseDataStates({ transfers: ready, locations });
    assert.deepEqual(states.transfers, ready, status);
    assert.equal(states.locations, locations, status);
    const rows = warehouseTransferRows([receipt], cachedLocations, status);
    assert.deepEqual(rows, [{
      ...receipt, warehouseTransferTask: "unavailable", warehouseLocationName: null, warehouseDestinationName: null,
    }], status);
  }
  const [authorized] = warehouseTransferRows([receipt], cachedLocations, "ready");
  assert.equal(authorized?.warehouseTransferTask, "receive");
  assert.equal(authorized?.warehouseLocationName, "Vendor dock");
  assert.equal(authorized?.warehouseDestinationName, "Main / Receiving");
  assert.equal(warehouseDataStates({ transfers: ready }).transfers, ready);
  for (const status of ["denied", "error", "partial", "loading"] as const) {
    const transferState: ModuleDataState = { status };
    assert.equal(warehouseDataStates({ transfers: transferState, locations: ready }).transfers, transferState);
  }
});

test("transfer task facets preserve lifecycle filters and canonical operation owners", () => {
  const execute = () => undefined;
  const stateFilter = { key: "state", label: "State", type: "select" as const };
  const source: EntityViewConfig = {
    id: "transfers", title: "Transfers", view: {
      mode: "table", columns: [{ key: "name", label: "Transfer" }],
      filters: [stateFilter], actions: [{ id: "validate-picking", label: "Validate", onClick: execute }],
    },
  };
  const result = warehouseTable(source, "transfers", [], t);
  if (result.view.mode !== "table" || source.view.mode !== "table") assert.fail("Expected table");
  assert.equal(result.view.filters?.[0], stateFilter);
  assert.equal(result.view.filters?.[1]?.key, "warehouseTransferTask");
  assert.deepEqual(result.view.filters?.[1]?.options?.slice(0, 3), [
    { value: "receive", label: "Receive" }, { value: "deliver", label: "Deliver" }, { value: "internal", label: "Internal transfer" },
  ]);
  const taskColumn = result.view.columns.find((column) => column.key === "warehouseTransferTask");
  assert.equal(taskColumn?.render?.("internal", {}), "Internal transfer");
  assert.equal(taskColumn?.render?.(null, {}), "Unavailable");
  assert.equal(result.view.actions?.[0]?.onClick, execute);
  assert.equal(source.view.filters?.length, 1);
});

test("Warehouse stock uses movement and count owners instead of direct quantity creation or editing", () => {
  const execute = () => undefined;
  const createForm = { id: "stock", title: "Create stock", sections: [] };
  const source: ModuleConfig = {
    id: "inventory", title: "Inventory", tabs: [{
      id: "stock", label: "Stock", type: "entity", createForm, createAction: "createStockQuant", createLabel: "Create stock",
      entityConfig: {
        id: "stock", title: "Stock", view: {
          mode: "table", columns: [], emptyState: { actionLabel: "Create stock", onAction: execute },
          actions: ["move-stock-quant", "set-quant-qty", "csv-stock-quant", "reserve-qty"].map((id) => ({ id, label: id, onClick: execute })),
        },
      },
    }],
  };
  const stock = warehouseWorkspace(source, t).tabs[0]!;
  assert.equal(stock.createForm, undefined);
  assert.equal(stock.createAction, undefined);
  const view = stock.entityConfig?.view;
  if (view?.mode !== "table") assert.fail("Expected stock table");
  assert.deepEqual(view.actions?.map((action) => action.id), ["move-stock-quant", "reserve-qty"]);
  assert.equal(view.emptyState?.onAction, undefined);
  assert.match(view.emptyState?.description ?? "", /Use Counts/);
  assert.equal(source.tabs[0]?.createForm, createForm);
  assert.equal(source.tabs[0]?.entityConfig?.view.mode === "table" && source.tabs[0].entityConfig.view.actions?.length, 4);
});
