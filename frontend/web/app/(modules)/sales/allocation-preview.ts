/**
 * SALES-01 — Reviewable Channel & Warehouse Allocation Preview Model.
 *
 * Mirrors the deterministic routing, warehouse tie-breaking, split fulfillment,
 * and bounded backorder quantity-conservation rules in
 * `spacetimedb/src/sales/channel_allocation.rs` so operators can inspect the
 * exact proposed warehouse split, reserved vs backordered quantities, and
 * routing rationale before order confirmation.
 */

export type AllocationChannel =
  | 'direct'
  | 'web'
  | 'store'
  | 'pos'
  | 'marketplace'
  | 'b2b';

export type AllocationStatus = 'preview' | 'reserved' | 'fulfilled' | 'cancelled';

export interface AllocationWarehouseInput {
  id: string;
  code: string;
  name: string;
  lotStockId: string;
  sequence: number;
  active: boolean;
  resupplyWhIds: readonly string[];
}

export interface AllocationQuantInput {
  productId: string;
  locationId: string;
  quantity: number;
  reservedQuantity: number;
  availableQuantity?: number;
  ownerId?: string | null;
}

export interface AllocationLineInput {
  lineId: string;
  productId: string;
  productName: string;
  requestedQty: number;
  sequence: number;
  isService?: boolean;
  displayType?: string | null;
}

export interface RankedAllocationWarehouse {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  locationId: string;
  priorityRank: number;
  routingReason: string;
}

export interface AllocationWarehouseSlice {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  locationId: string;
  priorityRank: number;
  reservedQty: number;
  availableBefore: number;
  availableAfter: number;
  rationale: string;
}

export interface AllocationBackorderSlice {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  backorderedQty: number;
  rationale: string;
}

export interface AllocationLinePlan {
  lineId: string;
  productId: string;
  productName: string;
  requestedQty: number;
  allocatedQty: number;
  backorderedQty: number;
  splits: AllocationWarehouseSlice[];
  backorder: AllocationBackorderSlice | null;
}

export interface AllocationPreviewPlan {
  source: 'preview' | 'persisted';
  requestId: string;
  orderId: string;
  channel: string;
  preferredRouteId?: string;
  primaryWarehouseId: string;
  status: AllocationStatus;
  allowSplit: boolean;
  allowBackorder: boolean;
  pickingsCreated: boolean;
  totalRequestedQty: number;
  totalAllocatedQty: number;
  totalBackorderedQty: number;
  conserved: boolean;
  blockedShortfall: boolean;
  lines: AllocationLinePlan[];
  routingSummary: string[];
  rankedWarehouses: RankedAllocationWarehouse[];
}

export interface PlanOrderAllocationInput {
  orderId: string;
  primaryWarehouseId: string;
  channel: AllocationChannel;
  preferredRouteId?: string;
  allowSplit: boolean;
  allowBackorder: boolean;
  explicitWarehousePriorities?: ReadonlyMap<string, number>;
  warehouses: readonly AllocationWarehouseInput[];
  quants: readonly AllocationQuantInput[];
  lines: readonly AllocationLineInput[];
}

const QTY_EPSILON = 1e-9;

export const ALLOCATION_CHANNEL_OPTIONS: ReadonlyArray<{
  value: AllocationChannel;
  label: string;
}> = [
  { value: 'direct', label: 'Direct sales' },
  { value: 'web', label: 'Web / E-commerce' },
  { value: 'store', label: 'Store / Retail' },
  { value: 'pos', label: 'POS' },
  { value: 'marketplace', label: 'Marketplace' },
  { value: 'b2b', label: 'B2B / Wholesale' },
];

function prefersHubSequence(channel: AllocationChannel): boolean {
  return channel === 'web' || channel === 'marketplace';
}

function numericId(id: string): bigint {
  try {
    return BigInt(id);
  } catch {
    return 0n;
  }
}

function compareWarehouseIds(a: string, b: string): number {
  const ai = numericId(a);
  const bi = numericId(b);
  if (ai !== bi) return ai < bi ? -1 : 1;
  return a.localeCompare(b);
}

/**
 * Deterministic warehouse ranking matching `channel_allocation::rank_warehouses`.
 * Tie-breaks strictly by `warehouseId` ascending.
 */
export function rankAllocationWarehouses(
  warehouses: readonly AllocationWarehouseInput[],
  primaryWarehouseId: string,
  channel: AllocationChannel,
  explicitPriorities?: ReadonlyMap<string, number>,
): RankedAllocationWarehouse[] {
  const primary = warehouses.find((wh) => wh.id === primaryWarehouseId);
  const resupplyIds = primary?.resupplyWhIds ?? [];
  const resupplyIndex = new Map<string, number>();
  resupplyIds.forEach((id, idx) => {
    if (id && id !== primaryWarehouseId && !resupplyIndex.has(id)) {
      resupplyIndex.set(id, idx);
    }
  });

  const active = warehouses.filter((wh) => wh.active);

  const sorted = [...active].sort((a, b) => {
    const prioA = explicitPriorities?.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const prioB = explicitPriorities?.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    if (prioA !== prioB) return prioA - prioB;

    const hub = prefersHubSequence(channel);
    const affA = hub
      ? a.id === primaryWarehouseId || resupplyIndex.has(a.id)
        ? 0
        : 1
      : a.id === primaryWarehouseId
        ? 0
        : resupplyIndex.has(a.id)
          ? 1 + (resupplyIndex.get(a.id) ?? 0)
          : 1000;
    const affB = hub
      ? b.id === primaryWarehouseId || resupplyIndex.has(b.id)
        ? 0
        : 1
      : b.id === primaryWarehouseId
        ? 0
        : resupplyIndex.has(b.id)
          ? 1 + (resupplyIndex.get(b.id) ?? 0)
          : 1000;
    if (affA !== affB) return affA - affB;

    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    return compareWarehouseIds(a.id, b.id);
  });

  return sorted.map((wh, index) => {
    const rank = index + 1;
    let routingReason: string;
    const explicit = explicitPriorities?.get(wh.id);
    if (explicit !== undefined) {
      routingReason = `Channel '${channel}' explicit priority ${explicit} (rank #${rank})`;
    } else if (prefersHubSequence(channel)) {
      routingReason = `Channel '${channel}' fulfillment hub sequence ${wh.sequence} (rank #${rank})`;
    } else if (wh.id === primaryWarehouseId) {
      routingReason = `Order primary warehouse for channel '${channel}' (rank #${rank})`;
    } else if (resupplyIndex.has(wh.id)) {
      routingReason = `Resupply network warehouse #${(resupplyIndex.get(wh.id) ?? 0) + 1} for channel '${channel}' (rank #${rank})`;
    } else {
      routingReason = `Secondary company warehouse (sequence ${wh.sequence}, id ${wh.id}, rank #${rank})`;
    }

    return {
      warehouseId: wh.id,
      warehouseCode: wh.code,
      warehouseName: wh.name,
      locationId: wh.lotStockId,
      priorityRank: rank,
      routingReason,
    };
  });
}

export function buildAllocationRequestId(
  orderId: string,
  channel: AllocationChannel,
  preferredRouteId?: string,
  allowSplit = true,
  allowBackorder = true,
): string {
  const routeSegment = preferredRouteId?.trim() || '0';
  return `alloc-ui:${orderId}:${channel}:r${routeSegment}:s${allowSplit ? 1 : 0}:b${allowBackorder ? 1 : 0}`;
}

export function buildOmnichannelAllocationMetadata(input: {
  requestId: string;
  action?: 'allocate' | 'preview' | 'cancel';
  allowSplit: boolean;
  allowBackorder: boolean;
  warehousePriorities?: ReadonlyMap<string, number>;
}): string {
  const prioritiesObj: { [warehouseId: string]: number } = {};
  if (input.warehousePriorities) {
    for (const [whId, prio] of input.warehousePriorities.entries()) {
      prioritiesObj[whId] = prio;
    }
  }
  return JSON.stringify({
    request_id: input.requestId,
    action: input.action ?? 'allocate',
    allow_split: input.allowSplit,
    allow_backorder: input.allowBackorder,
    ...(Object.keys(prioritiesObj).length > 0
      ? { warehouse_priorities: prioritiesObj }
      : {}),
  });
}

/**
 * Computes a deterministic, reviewable allocation preview for an order against
 * current warehouse stock quants (on-hand minus reserved).
 */
export function planOrderAllocation(
  input: PlanOrderAllocationInput,
): AllocationPreviewPlan {
  const ranked = rankAllocationWarehouses(
    input.warehouses,
    input.primaryWarehouseId,
    input.channel,
    input.explicitWarehousePriorities,
  );
  const requestId = buildAllocationRequestId(
    input.orderId,
    input.channel,
    input.preferredRouteId,
    input.allowSplit,
    input.allowBackorder,
  );

  // Aggregate live available stock per (locationId, productId) for company-owned quants.
  const availableBySlot = new Map<string, number>();
  for (const quant of input.quants) {
    if (quant.ownerId != null && quant.ownerId !== '') continue;
    const avail =
      quant.availableQuantity != null && Number.isFinite(quant.availableQuantity)
        ? Math.max(0, quant.availableQuantity)
        : Math.max(0, quant.quantity - quant.reservedQuantity);
    const key = `${quant.locationId}:${quant.productId}`;
    availableBySlot.set(key, (availableBySlot.get(key) ?? 0) + avail);
  }

  const storableLines = [...input.lines]
    .filter(
      (line) =>
        !line.isService &&
        (line.displayType == null || line.displayType === '') &&
        Number.isFinite(line.requestedQty) &&
        line.requestedQty > 0,
    )
    .sort((a, b) => {
      if (a.sequence !== b.sequence) return a.sequence - b.sequence;
      return compareWarehouseIds(a.lineId, b.lineId);
    });

  const fallbackWh = ranked[0];
  const linePlans: AllocationLinePlan[] = [];
  const routingSummary: string[] = [];
  let totalRequested = 0;
  let totalAllocated = 0;
  let totalBackordered = 0;
  let firstAllocatedWh: string | undefined;
  let blockedShortfall = false;

  for (const line of storableLines) {
    let remaining = line.requestedQty;
    const splits: AllocationWarehouseSlice[] = [];

    if (input.allowSplit) {
      for (const wh of ranked) {
        if (remaining <= QTY_EPSILON) break;
        const slotKey = `${wh.locationId}:${line.productId}`;
        const availBefore = availableBySlot.get(slotKey) ?? 0;
        if (availBefore <= QTY_EPSILON) continue;

        const take = Math.min(remaining, availBefore);
        const availAfter = Math.max(0, availBefore - take);
        availableBySlot.set(slotKey, availAfter);
        remaining = Math.max(0, remaining - take);
        if (!firstAllocatedWh) firstAllocatedWh = wh.warehouseId;

        splits.push({
          warehouseId: wh.warehouseId,
          warehouseCode: wh.warehouseCode,
          warehouseName: wh.warehouseName,
          locationId: wh.locationId,
          priorityRank: wh.priorityRank,
          reservedQty: take,
          availableBefore: availBefore,
          availableAfter: availAfter,
          rationale: `${wh.routingReason}: reserves ${take} of ${line.requestedQty} (${availAfter} left available)`,
        });
      }
    } else {
      const fullWh = ranked.find((wh) => {
        const avail = availableBySlot.get(`${wh.locationId}:${line.productId}`) ?? 0;
        return avail + QTY_EPSILON >= remaining;
      });
      const chosen =
        fullWh ??
        (input.allowBackorder
          ? ranked.find(
              (wh) => (availableBySlot.get(`${wh.locationId}:${line.productId}`) ?? 0) > QTY_EPSILON,
            )
          : undefined);
      if (chosen) {
        const slotKey = `${chosen.locationId}:${line.productId}`;
        const availBefore = availableBySlot.get(slotKey) ?? 0;
        const take = Math.min(remaining, availBefore);
        if (take > QTY_EPSILON) {
          const availAfter = Math.max(0, availBefore - take);
          availableBySlot.set(slotKey, availAfter);
          remaining = Math.max(0, remaining - take);
          if (!firstAllocatedWh) firstAllocatedWh = chosen.warehouseId;
          splits.push({
            warehouseId: chosen.warehouseId,
            warehouseCode: chosen.warehouseCode,
            warehouseName: chosen.warehouseName,
            locationId: chosen.locationId,
            priorityRank: chosen.priorityRank,
            reservedQty: take,
            availableBefore: availBefore,
            availableAfter: availAfter,
            rationale: `${chosen.routingReason} (single-warehouse mode): reserves ${take} of ${line.requestedQty}`,
          });
        }
      }
    }

    const allocatedQty = splits.reduce((sum, slice) => sum + slice.reservedQty, 0);
    const backorderedQty = remaining > QTY_EPSILON ? remaining : 0;
    if (backorderedQty > QTY_EPSILON && !input.allowBackorder) {
      blockedShortfall = true;
    }

    const backorder: AllocationBackorderSlice | null =
      backorderedQty > QTY_EPSILON && fallbackWh
        ? {
            warehouseId: fallbackWh.warehouseId,
            warehouseCode: fallbackWh.warehouseCode,
            warehouseName: fallbackWh.warehouseName,
            backorderedQty,
            rationale:
              allocatedQty > QTY_EPSILON
                ? `Partial fulfillment: ${allocatedQty} reserved across ${splits.length} warehouse(s); ${backorderedQty} bounded backorder at ${fallbackWh.warehouseName} (${fallbackWh.warehouseCode})`
                : `0 available across ${ranked.length} eligible warehouse(s); ${backorderedQty} bounded backorder at ${fallbackWh.warehouseName} (${fallbackWh.warehouseCode})`,
          }
        : null;

    if (splits.length > 1 && backorderedQty > QTY_EPSILON) {
      routingSummary.push(
        `${line.productName}: split across ${splits.length} warehouses (${allocatedQty} reserved) + ${backorderedQty} backordered`,
      );
    } else if (splits.length > 1) {
      routingSummary.push(
        `${line.productName}: split across ${splits.length} warehouses (${allocatedQty} reserved)`,
      );
    } else if (backorderedQty > QTY_EPSILON) {
      routingSummary.push(
        `${line.productName}: ${allocatedQty} reserved, ${backorderedQty} backordered`,
      );
    } else if (splits[0]) {
      routingSummary.push(
        `${line.productName}: ${allocatedQty} reserved at ${splits[0].warehouseName} (${splits[0].warehouseCode})`,
      );
    }

    totalRequested += line.requestedQty;
    totalAllocated += allocatedQty;
    totalBackordered += backorderedQty;

    linePlans.push({
      lineId: line.lineId,
      productId: line.productId,
      productName: line.productName,
      requestedQty: line.requestedQty,
      allocatedQty,
      backorderedQty,
      splits,
      backorder,
    });
  }

  const conserved =
    Math.abs(totalAllocated + totalBackordered - totalRequested) <= QTY_EPSILON &&
    linePlans.every(
      (line) =>
        Math.abs(line.allocatedQty + line.backorderedQty - line.requestedQty) <= QTY_EPSILON,
    );

  return {
    source: 'preview',
    requestId,
    orderId: input.orderId,
    channel: input.channel,
    preferredRouteId: input.preferredRouteId,
    primaryWarehouseId: firstAllocatedWh ?? fallbackWh?.warehouseId ?? input.primaryWarehouseId,
    status: 'preview',
    allowSplit: input.allowSplit,
    allowBackorder: input.allowBackorder,
    pickingsCreated: false,
    totalRequestedQty: totalRequested,
    totalAllocatedQty: totalAllocated,
    totalBackorderedQty: totalBackordered,
    conserved,
    blockedShortfall,
    lines: linePlans,
    routingSummary,
    rankedWarehouses: ranked,
  };
}

// ── Persisted Metadata Parser ─────────────────────────────────────────────────

interface RawJsonObject {
  [key: string]: unknown;
}

function asObject(value: unknown): RawJsonObject | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as RawJsonObject;
  }
  return null;
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return value == null ? fallback : String(value);
}

function parseStatus(raw: unknown): AllocationStatus {
  const s = asString(raw).toLowerCase();
  if (s === 'reserved' || s === 'fulfilled' || s === 'cancelled') return s;
  return 'preview';
}

/**
 * Parses a persisted Rust `AllocationPlan` stored under
 * `order.metadata["omnichannel_allocation"]`, returning null when absent.
 */
export function parsePersistedAllocationPlan(
  metadata: unknown,
): AllocationPreviewPlan | null {
  if (typeof metadata !== 'string' || !metadata.trim()) return null;
  let root: unknown;
  try {
    root = JSON.parse(metadata);
  } catch {
    return null;
  }
  const rootObj = asObject(root);
  const rawPlan = asObject(rootObj?.omnichannel_allocation);
  if (!rawPlan) return null;

  const rawLines = Array.isArray(rawPlan.lines) ? rawPlan.lines : [];
  const lines: AllocationLinePlan[] = rawLines
    .map((item): AllocationLinePlan | null => {
      const obj = asObject(item);
      if (!obj) return null;
      const rawSplits = Array.isArray(obj.splits) ? obj.splits : [];
      const splits: AllocationWarehouseSlice[] = rawSplits
        .map((s): AllocationWarehouseSlice | null => {
          const so = asObject(s);
          if (!so) return null;
          return {
            warehouseId: asString(so.warehouse_id),
            warehouseCode: asString(so.warehouse_code),
            warehouseName: asString(so.warehouse_name),
            locationId: asString(so.location_id),
            priorityRank: asNumber(so.priority_rank, 1),
            reservedQty: asNumber(so.reserved_qty),
            availableBefore: asNumber(so.available_before),
            availableAfter: asNumber(so.available_after),
            rationale: asString(so.rationale),
          };
        })
        .filter((s): s is AllocationWarehouseSlice => s !== null);

      const rawBo = asObject(obj.backorder);
      const backorder: AllocationBackorderSlice | null = rawBo
        ? {
            warehouseId: asString(rawBo.warehouse_id),
            warehouseCode: asString(rawBo.warehouse_code),
            warehouseName: asString(rawBo.warehouse_name),
            backorderedQty: asNumber(rawBo.backordered_qty),
            rationale: asString(rawBo.rationale),
          }
        : null;

      return {
        lineId: asString(obj.line_id),
        productId: asString(obj.product_id),
        productName: asString(obj.product_name),
        requestedQty: asNumber(obj.requested_qty),
        allocatedQty: asNumber(obj.allocated_qty),
        backorderedQty: asNumber(obj.backordered_qty),
        splits,
        backorder,
      };
    })
    .filter((l): l is AllocationLinePlan => l !== null);

  const totalRequestedQty = asNumber(rawPlan.total_requested_qty);
  const totalAllocatedQty = asNumber(rawPlan.total_allocated_qty);
  const totalBackorderedQty = asNumber(rawPlan.total_backordered_qty);
  const routingSummary = Array.isArray(rawPlan.routing_summary)
    ? rawPlan.routing_summary.map((item) => asString(item)).filter(Boolean)
    : [];

  return {
    source: 'persisted',
    requestId: asString(rawPlan.request_id),
    orderId: asString(rawPlan.order_id),
    channel: asString(rawPlan.channel, 'direct'),
    preferredRouteId:
      rawPlan.preferred_route_id != null ? asString(rawPlan.preferred_route_id) : undefined,
    primaryWarehouseId: asString(rawPlan.primary_warehouse_id),
    status: parseStatus(rawPlan.status),
    allowSplit: rawPlan.allow_split !== false,
    allowBackorder: rawPlan.allow_backorder !== false,
    pickingsCreated: Boolean(rawPlan.pickings_created),
    totalRequestedQty,
    totalAllocatedQty,
    totalBackorderedQty,
    conserved:
      Math.abs(totalAllocatedQty + totalBackorderedQty - totalRequestedQty) <= QTY_EPSILON,
    blockedShortfall: false,
    lines,
    routingSummary,
    rankedWarehouses: [],
  };
}
