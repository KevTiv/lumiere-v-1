"use client"

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch, fetchQueryList, coalesceQueryInitialData, type QueryRows, rqBigIntKey } from "../../http"
import { companyScopedListQueryOptions, useActiveCompanyScope } from "../../company-query"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"


// ── Shared helpers ───────────────────────────────────────────────────────────
import {
  companyScopeParams,
  CREATE_PRODUCT_DEFAULTS,
  CREATE_STOCK_QUANT_DEFAULTS,
  CREATE_STOCK_PICKING_DEFAULTS,
  CREATE_STOCK_LOCATION_DEFAULTS,
  invalidateInventoryQueries,
} from "./shared"


import type {
  UpdateProductParams,
  Product,
  ProductCategory,
  Uom,
  StockQuant,
  StockPicking,
  Warehouse,
  InventoryAdjustment,
  StockLocation,
  StockProductionLot,
  QualityCheck,
  QualityAlert,
  Warehouse3DZone,
  StockCycleCount,
  StockInventory,
  StockMove,
  StockRoute,
  StockRule,
  PickingWave,
  WarehouseTask,
  ReplenishmentRule,
  BarcodeRule,
  AdjustmentReason,
  BarcodeNomenclature,
  SerialLotTraceability,
  StockTraceabilityReport,
  InventoryValuation,
  StockProductionSerial,
  StockPackage,
  InventoryException,
  WarehouseSyncIntent,
  CreateProductParams,
  CreateWarehouseParams,
  UpdateWarehouseParams,
  CreateStockPickingParams,
  CreateInventoryAdjustmentParams,
  CreateCycleCountPlanParams,
  RecordCycleCountLineParams,
  CreateStockLocationParams,
  UpdateStockLocationParams,
  CreateStockMoveParams,
  CreateStockProductionLotParams,
  CreateStockProductionSerialParams,
  CreateQualityCheckParams,
  CreateQualityAlertParams,
  CreateQualityPointParams,
  UpdateQualityPointParams,
  CreateQualityTeamParams,
  UpdateQualityTeamParams,
  CreateBarcodeRuleParams,
  UpdateBarcodeRuleParams,
  RecordBarcodeScanParams,
  UpdateBarcodeNomenclatureParams,
  CreateAdjustmentReasonParams,
  CreateTraceabilityRecordParams,
  CreateStockTraceabilityReportParams,
  CreatePickingWaveParams,
  CreateInventoryCloseParams,
  RunInventoryCloseParams,
  CreateInventoryIntegrationIntentParams,
  RecordInventoryIntegrationResultParams,
  CreatePackagingMaterialParams,
  RunCartonizationParams,
  ReceiveConsignmentStockParams,
  ExecuteCrossDockParams,
  ExecuteDirectedPutawayParams,
  PackStockPickingParams,
  RefreshInventoryExceptionsParams,
  CreateWarehouseSyncIntentParams,
  CreateProductCategoryParams,
  UpdateProductCategoryParams,
  CreateStockRouteParams,
  UpdateStockRouteParams,
  CreateStockRuleParams,
  UpdateStockRuleParams,
  CreateWarehouseTaskParams,
  UpdateProductVariantParams,
  UpdateProductInventoryDataParams,
  UpdateProductPricingParams,
  UpdateStockProductionLotParams,
  UpdateStockProductionSerialParams,
  CreateWarehouse3DZoneParams,
  UpdateWarehouse3DZoneParams,
  UpdateProductSupplierInfoParams,
  UpdateProductPackagingParams,
  CreateStockQuantParams,
} from '@lumiere/stdb/types';

export function useCreateInventoryIntegrationIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateInventoryIntegrationIntentParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_inventory_integration_intent',
        {
          companyId: companyId,
          params: stdbParamsToJson(
            params as object,
            'CreateInventoryIntegrationIntentParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok)
        throw new Error('Failed to create inventory integration intent');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useRecordInventoryIntegrationResult(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { intentId: ScalarId; params: RecordInventoryIntegrationResultParams }
  >({
    mutationFn: async ({ intentId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'record_inventory_integration_result',
        {
          companyId: companyId,
          intentId: toScalarU64(intentId),
          params: stdbParamsToJson(
            params as object,
            'RecordInventoryIntegrationResultParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok)
        throw new Error('Failed to record inventory integration result');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

// ── Cartonization / consignment / cross-dock ─────────────────────────────────


export function useWarehouseSyncIntentsPending(
  organizationId: bigint,
  _initialData?: WarehouseSyncIntent[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<WarehouseSyncIntent[]>({
    ...companyScopedListQueryOptions(
      'warehouse-sync-intents-pending',
      organizationId,
      'Failed to fetch pending warehouse sync intents',
      companyId,
      { staleTime: 15_000 },
    ),
    enabled,
  });
}

/**
 * Offline submissions require an explicit operator gesture and a receipt.
 * Invoke these transports directly for queue work so React Query cannot
 * resume a paused mutation after the user or company changes.
 */
export function useWarehouseSyncTransport(organizationId: bigint, companyId: bigint, expectedActor?: string) {
  const qc = useQueryClient();
  const scopeHeaders = (init?: HeadersInit) => {
    const headers = new Headers(init);
    if (expectedActor) {
      headers.set('X-Lumiere-Expected-Actor', expectedActor);
      headers.set('X-Lumiere-Organization-Id', String(organizationId));
    }
    return headers;
  };
  return {
    async create(params: CreateWarehouseSyncIntentParams, signal?: AbortSignal) {
      const { urlPath, init } = stdbBffCommandPost('create_warehouse_sync_intent', {
        companyId,
        params: stdbParamsToJson(params, 'CreateWarehouseSyncIntentParams'),
      });
      const r = await apiFetch(urlPath, { ...init, headers: scopeHeaders(init.headers), signal, redirect: 'error' });
      if (!r.ok) throw new Error('Failed to create warehouse sync intent');
      invalidateInventoryQueries(qc, organizationId);
    },
    async apply(intentId: ScalarId, signal?: AbortSignal) {
      const { urlPath, init } = stdbBffCommandPost('apply_warehouse_sync_intent', {
        companyId,
        intentId: toScalarU64(intentId),
      });
      const r = await apiFetch(urlPath, { ...init, headers: scopeHeaders(init.headers), signal, redirect: 'error' });
      if (!r.ok) throw new Error('Failed to apply warehouse sync intent');
      invalidateInventoryQueries(qc, organizationId);
    },
    async fail(intentId: ScalarId, lastError: string, signal?: AbortSignal) {
      const { urlPath, init } = stdbBffCommandPost('fail_warehouse_sync_intent', {
        companyId,
        intentId: toScalarU64(intentId),
        params: stdbParamsToJson({ lastError }, 'FailWarehouseSyncIntentParams'),
      });
      const r = await apiFetch(urlPath, { ...init, headers: scopeHeaders(init.headers), signal, redirect: 'error' });
      if (!r.ok) throw new Error('Failed to reject warehouse sync intent');
      invalidateInventoryQueries(qc, organizationId);
    },
    async reviews(intentId?: string, signal?: AbortSignal): Promise<unknown[]> {
      if (!expectedActor) throw new Error('Warehouse review requires a scoped actor');
      const query = new URLSearchParams({ companyId: String(companyId) });
      if (intentId !== undefined) query.set('intentId', intentId);
      const r = await apiFetch(`/api/offline/warehouse/reviews?${query}`, {
        signal,
        headers: scopeHeaders(),
        cache: 'no-store',
        redirect: 'error',
      });
      if (!r.ok) throw new Error('Warehouse review lookup failed');
      const rows: unknown = await r.json();
      if (!Array.isArray(rows) || (intentId !== undefined && rows.length > 1)) throw new Error('Invalid warehouse review response');
      return rows;
    },
    async lookup(deviceId: string, idempotencyKey: string, signal?: AbortSignal): Promise<unknown[]> {
      const query = new URLSearchParams({ companyId: companyId.toString(), deviceId, idempotencyKey });
      const r = await apiFetch(`/api/offline/warehouse/receipts?${query}`, {
        signal,
        headers: scopeHeaders(),
        cache: 'no-store',
        redirect: 'error',
      });
      if (!r.ok) throw new Error('Warehouse receipt lookup failed');
      const rows: unknown = await r.json();
      // A malformed or ambiguous response is never proof a submission was absent.
      if (!Array.isArray(rows) || rows.length > 1) throw new Error('Invalid warehouse receipt response');
      return rows;
    },
  };
}

export function useCreateWarehouseSyncIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  const transport = useWarehouseSyncTransport(organizationId, companyId);
  return useMutation<void, Error, CreateWarehouseSyncIntentParams>({
    mutationFn: (params) => transport.create(params),
  });
}

export function useApplyWarehouseSyncIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  const transport = useWarehouseSyncTransport(organizationId, companyId);
  return useMutation<void, Error, ScalarId>({
    mutationFn: (intentId) => transport.apply(intentId),
  });
}

export function useFailWarehouseSyncIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  const transport = useWarehouseSyncTransport(organizationId, companyId);
  return useMutation<void, Error, { intentId: ScalarId; lastError: string }>({
    mutationFn: ({ intentId, lastError }) => transport.fail(intentId, lastError),
  });
}

// ── Product Category ───────────────────────────────────────────────────────────
