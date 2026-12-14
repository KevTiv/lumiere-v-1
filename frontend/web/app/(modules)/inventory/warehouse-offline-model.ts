import type { QueryRow } from "@lumiere/api-client";
import {
  inventoryQuantity,
  scopedStockRows,
} from "@lumiere/erp-shared/replenishment-stock";
import { getRowField } from "@lumiere/erp-shared/row-values";
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp";
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64";
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values";
import type {
  WarehouseOutboxDraft,
  WarehouseOutboxItem,
} from "../../../lib/warehouse-sync-outbox";
import { cycleCountQuantity } from "./cycle-count-input";
import { countFilter, countProducts, inCountCompany } from "./cycle-count-plan";

export interface WarehouseSources {
  organizationId: bigint;
  companyId: bigint;
  warehouses: readonly QueryRow[];
  locations: readonly QueryRow[];
  cycleCounts: readonly QueryRow[];
  products: readonly QueryRow[];
  uoms: readonly QueryRow[];
  /** Only a completed stock read can establish that a quant is absent. */
  stockQuants?: readonly QueryRow[];
}

const id = (value: unknown) =>
  parseRecordId(unwrapEntityValue(value))?.toString();
const fieldId = (row: QueryRow, key: string) => id(getRowField(row, key));
const active = (row: QueryRow) =>
  row.active === true && getRowField(row, "isActive") !== false;
const label = (row: QueryRow) =>
  typeof row.name === "string" && row.name.trim() ? row.name : "#" + row.id;

export function warehouseChoices(source: WarehouseSources) {
  return scopedStockRows(source.warehouses, source).flatMap((row) => {
    const value = id(row.id);
    return value && active(row) ? [{ value, label: label(row), row }] : [];
  });
}

/** Only active internal bins descending from a verified warehouse stock location. */
export function sessionChoices(source: WarehouseSources, warehouseId: string) {
  const warehouse = warehouseChoices(source).find(
    (row) => row.value === warehouseId,
  );
  const root = warehouse && fieldId(warehouse.row, "lotStockId");
  if (!root || !source.stockQuants) return [];
  const bins = new Map(
    source.locations
      .filter(
        (location) =>
          inCountCompany(location, source) &&
          active(location) &&
          location.usage === "internal" &&
          getRowField(location, "scrapLocation") !== true &&
          id(location.id),
      )
      .map((location) => [id(location.id), location]),
  );
  function underRoot(locationId: string) {
    const visited = new Set<string>();
    let current: string | undefined = locationId;
    while (current && !visited.has(current)) {
      const row = bins.get(current);
      if (!row) return false;
      if (current === root) return true;
      visited.add(current);
      current = fieldId(row, "locationId");
    }
    return false;
  }
  return scopedStockRows(source.cycleCounts, source).flatMap((row) => {
    const value = id(row.id);
    const locationId = fieldId(row, "locationId");
    const updated = stbTimestampMicros(getRowField(row, "updatedAt"));
    const filter = countFilter(row);
    if (
      !value ||
      row.state !== "in_progress" ||
      !locationId ||
      !underRoot(locationId) ||
      !filter ||
      !updated ||
      updated < 0n
    )
      return [];
    return [
      {
        value,
        label: label(row) + " · " + label(bins.get(locationId)!),
        locationId,
        filter,
        updated: String(updated),
      },
    ];
  });
}

type Session = ReturnType<typeof sessionChoices>[number];

export function productChoices(source: WarehouseSources, session?: Session) {
  if (!session || !source.stockQuants) return [];
  const catalog = source.products.filter((row) => {
    const company = unwrapEntityValue(getRowField(row, "companyId"));
    return company == null || parseStrictU64(company) === source.companyId;
  });
  const expected = new Map<string, number | undefined>();
  for (const quant of scopedStockRows(source.stockQuants, source)) {
    if (fieldId(quant, "locationId") !== session.locationId) continue;
    const productId = fieldId(quant, "productId");
    if (!productId) continue;
    // Do not infer a plain count for lot, variant, consignment, package or duplicate stock.
    const plain = ["lotId", "productVariantId", "ownerId", "packageId"].every(
      (field) => unwrapEntityValue(getRowField(quant, field)) === null,
    );
    expected.set(
      productId,
      plain && !expected.has(productId)
        ? inventoryQuantity(quant.quantity)
        : undefined,
    );
  }
  return countProducts(catalog, [...source.uoms], source).flatMap((product) => {
    if (product.tracking !== "none" || !session.filter.includes(product))
      return [];
    const quantity = expected.has(product.value)
      ? expected.get(product.value)
      : 0;
    return quantity == null || quantity < 0
      ? []
      : [{ ...product, expected: quantity }];
  });
}

export interface CaptureInput {
  warehouseId: string;
  sessionId: string;
  productId: string;
  value: string;
  opType: WarehouseOutboxDraft["opType"];
}

/** Resolve every selected ID again against the current company snapshot on submit. */
export function prepareObservation(
  source: WarehouseSources,
  input: CaptureInput,
): WarehouseOutboxDraft | null {
  const { warehouseId, opType } = input;
  if (!warehouseChoices(source).some((row) => row.value === warehouseId))
    return null;
  if (opType === "barcode_scan") {
    const barcode = input.value.trim();
    if (!barcode || new TextEncoder().encode(barcode).length > 256) return null;
    return {
      warehouseId,
      opType,
      payload: { barcode, barcode_type: "unknown" },
    };
  }
  const session = sessionChoices(source, warehouseId).find(
    (row) => row.value === input.sessionId,
  );
  const product = productChoices(source, session).find(
    (row) => row.value === input.productId,
  );
  if (!session || !product) return null;
  let quantity: number;
  try {
    quantity = cycleCountQuantity(input.value, "Invalid count");
  } catch {
    return null;
  }
  return {
    warehouseId,
    opType,
    payload: {
      cycle_count_id: session.value,
      product_id: product.value,
      location_id: session.locationId,
      uom_id: product.uomId,
      qty_counted: quantity,
      base_cycle_updated_at_micros: session.updated,
      base_expected_qty: product.expected,
    },
  };
}

export function canSyncObservation(
  item: Pick<WarehouseOutboxItem, "syncState">,
) {
  return ["queued", "submitting", "unknown", "pending", "awaiting_approval"].includes(
    item.syncState,
  );
}
