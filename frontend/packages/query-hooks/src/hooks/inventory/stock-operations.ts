"use client"

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from '@lumiere/erp-session'
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch, fetchQueryList, coalesceQueryInitialData, type QueryRows, rqBigIntKey } from "../../http"
import { companyScopedListQueryOptions, useActiveCompanyScope } from "../../company-query"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { workflowErrorFromResponse } from "@lumiere/erp-workflows"
import { callStdbOperation } from "../stdb"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"

import { dispatchNamedOperation } from '../../operation-dispatch'
import {
  executeOperationWithCanonicalReadback,
  requireResolvedOperationEffect,
} from '../operation-effect'
import { resolveReplenishmentScheduleEffect } from '../partial-slice-effects'

// ── Shared helpers ───────────────────────────────────────────────────────────
import {
  toCreateReplenishmentRuleParams,
} from "@lumiere/erp-shared/inventory-create-params"
import {
  inventoryInitialData,
  inventoryListQueryOptions,
  companyScopeParams,
  CREATE_PRODUCT_DEFAULTS,
  CREATE_STOCK_QUANT_DEFAULTS,
  CREATE_STOCK_PICKING_DEFAULTS,
  CREATE_STOCK_LOCATION_DEFAULTS,
  invalidateFulfillmentQueries,
  invalidateInventoryQueries,
} from "./shared"
import { mergeReducerParams } from "../params-merge-utils"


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

export const stockQuantsQueryOptions = (organizationId: bigint, companyId?: bigint) =>
  inventoryListQueryOptions('stock-quants', organizationId, 'Failed to fetch stock quants', companyId);

export function useStockQuants(
  organizationId: bigint,
  initialData?: StockQuant[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<StockQuant[]>({
    enabled,
    ...stockQuantsQueryOptions(organizationId, companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

/** Picking transition commands, shared by the mutation hooks and the workflow actions. */
async function stockPickingCommand(
  reducer: 'confirm_stock_picking' | 'assign_stock_picking' | 'cancel_stock_picking' | 'validate_stock_picking' | 'validate_stock_picking_backorder',
  companyId: bigint,
  pickingId: ScalarId,
  fallback: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, {
    pickingId: toScalarU64(pickingId),
    params: companyScopeParams(companyId),
  });
  const r = await apiFetch(urlPath, init);
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ''), fallback);
}

export const confirmStockPickingCommand = (companyId: bigint, pickingId: ScalarId) =>
  stockPickingCommand('confirm_stock_picking', companyId, pickingId, 'Failed to confirm stock picking');
export const assignStockPickingCommand = (companyId: bigint, pickingId: ScalarId) =>
  stockPickingCommand('assign_stock_picking', companyId, pickingId, 'Failed to assign stock picking');
export const cancelStockPickingCommand = (companyId: bigint, pickingId: ScalarId) =>
  stockPickingCommand('cancel_stock_picking', companyId, pickingId, 'Failed to cancel stock picking');
export const validateStockPickingCommand = (companyId: bigint, pickingId: ScalarId, createBackorder = false) =>
  stockPickingCommand(
    createBackorder ? 'validate_stock_picking_backorder' : 'validate_stock_picking',
    companyId,
    pickingId,
    'Failed to validate stock picking',
  );

/**
 * Validate a picking after recording the quantities of short-shipped moves. Quantities go first
 * and any failure stops before validation, so a picking is never validated on partial data.
 * Recording a quantity sets it, so replaying after a failure is safe.
 */
export async function validateStockPickingWithQuantitiesCommand(
  companyId: bigint,
  input: {
    pickingId: ScalarId;
    shortMoves: ReadonlyArray<{ moveId: ScalarId; quantityDone: number }>;
    createBackorder: boolean;
  },
): Promise<void> {
  for (const move of input.shortMoves) await doneStockMoveCommand(companyId, move);
  await validateStockPickingCommand(companyId, input.pickingId, input.createBackorder);
}

export const stockPickingsQueryOptions = (organizationId: bigint, companyId?: bigint) =>
  inventoryListQueryOptions('stock-pickings', organizationId, 'Failed to fetch stock pickings', companyId);

export function useStockPickings(
  organizationId: bigint,
  _initialData?: StockPicking[],
  enabled = true,
  selectedCompanyId?: bigint,
) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId = selectedCompanyId ?? (
    activeCompanyReady && activeCompanyId != null ? BigInt(activeCompanyId) : undefined
  )
  const options = stockPickingsQueryOptions(organizationId, companyId)
  return useQuery<StockPicking[]>({
    ...options,
    queryFn: () => {
      if (companyId == null || companyId <= 0n) {
        throw new Error('An active company is required to query stock pickings')
      }
      return options.queryFn()
    },
    enabled: enabled && organizationId > 0n && companyId != null && companyId > 0n,
  });
}


export function useStockLocations(
  organizationId: bigint,
  _initialData?: StockLocation[],
  enabled = true,
  selectedCompanyId?: bigint,
) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId = selectedCompanyId ?? (
    activeCompanyReady && activeCompanyId != null ? BigInt(activeCompanyId) : undefined
  )
  const options = inventoryListQueryOptions('stock-locations', organizationId, 'Failed to fetch stock locations', companyId)
  return useQuery<StockLocation[]>({
    ...options,
    queryFn: () => {
      if (companyId == null || companyId <= 0n) {
        throw new Error('An active company is required to query stock locations')
      }
      return options.queryFn()
    },
    enabled: enabled && organizationId > 0n && companyId != null && companyId > 0n,
  });
}


export const stockMovesQueryOptions = (organizationId: bigint, companyId?: bigint) =>
  inventoryListQueryOptions('stock-moves', organizationId, 'Failed to fetch stock moves', companyId);

export function useStockMoves(
  organizationId: bigint,
  initialData?: StockMove[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<StockMove[]>({
    enabled,
    ...stockMovesQueryOptions(organizationId, companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/stock-move-lines`). */
export function useStockMoveLines(organizationId: bigint, companyId?: bigint) {
  return useQuery<QueryRows>({
    ...inventoryListQueryOptions(
      'stock-move-lines',
      organizationId,
      'Failed to read stock move lines',
      companyId,
    ),
  });
}

export function useStockRoutes(
  organizationId: bigint,
  initialData?: StockRoute[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<StockRoute[]>({
    enabled,
    ...inventoryListQueryOptions('stock-routes', organizationId, 'Failed to fetch stock routes', companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

export function useStockRules(
  organizationId: bigint,
  initialData?: StockRule[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<StockRule[]>({
    enabled,
    ...inventoryListQueryOptions('stock-rules', organizationId, 'Failed to fetch stock rules', companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

export function usePickingWaves(
  organizationId: bigint,
  initialData?: PickingWave[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<PickingWave[]>({
    enabled,
    ...inventoryListQueryOptions('picking-waves', organizationId, 'Failed to fetch picking waves', companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

export function useWarehouseTasks(
  organizationId: bigint,
  initialData?: WarehouseTask[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<WarehouseTask[]>({
    enabled,
    ...inventoryListQueryOptions('warehouse-tasks', organizationId, 'Failed to fetch warehouse tasks', companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

export const replenishmentRulesQueryOptions = (organizationId: bigint, companyId?: bigint) =>
  inventoryListQueryOptions('replenishment-rules', organizationId, 'Failed to fetch replenishment rules', companyId);

export function useReplenishmentRules(
  organizationId: bigint,
  initialData?: ReplenishmentRule[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<ReplenishmentRule[]>({
    enabled,
    ...replenishmentRulesQueryOptions(organizationId, companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}


export function useAssignUserToPicking(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { pickingId: ScalarId; params: { userId: string | null } }
  >({
    mutationFn: async ({ pickingId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('assign_user_to_picking', {
        pickingId: toScalarU64(pickingId),
        params: stdbParamsToJson({
          company_id: companyId,
          user_id:
            params.userId && params.userId.length > 0 ? params.userId : null,
        } as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to assign user to picking');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useCreateStockPicking(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient();
  const scopedCompanyId = options?.companyId;
  return useMutation<void, Error, CreateStockPickingParams>({
    mutationFn: async (params) => {
      const base = mergeReducerParams(
        CREATE_STOCK_PICKING_DEFAULTS,
        scopedCompanyId != null ? { companyId: scopedCompanyId } : {},
      );
      const merged = mergeReducerParams(base, params);
      const { urlPath, init } = stdbBffCommandPost('create_stock_picking', {
        params: stdbParamsToJson(merged as object, 'CreateStockPickingParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock picking');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-pickings', rqBigIntKey(organizationId)],
      }),
  });
}



export async function moveStockQuantCommand(
  companyId: bigint,
  params: {
    quantId: bigint | number | string;
    targetLocationId: bigint | number | string;
    quantity: number;
  },
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost('move_stock_quant', {
    quantId: toScalarU64(params.quantId),
    params: stdbParamsToJson({
      company_id: companyId,
      dest_location_id: toScalarU64(params.targetLocationId),
      quantity: params.quantity,
    }, 'MoveStockQuantParams'),
  });
  const r = await apiFetch(urlPath, init);
  if (!r.ok) {
    throw workflowErrorFromResponse(
      r.status,
      await r.text().catch(() => ''),
      'Failed to move stock item',
    );
  }
}

export function useMoveStockItem3D(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { quantId: bigint; targetLocationId: bigint; quantity: number }
  >({
    mutationFn: (params) => moveStockQuantCommand(companyId, params),
    onSuccess: () => {
      const orgKey = rqBigIntKey(organizationId);
      void qc.invalidateQueries({ queryKey: ['stock-quants', orgKey] });
      void qc.invalidateQueries({ queryKey: ['warehouse-3d-zones', orgKey] });
    },
  });
}


export function useValidateStockPicking(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { pickingId: ScalarId; createBackorder?: boolean } | ScalarId
  >({
    mutationFn: (arg) =>
      typeof arg === 'object' && arg !== null && 'pickingId' in arg
        ? validateStockPickingCommand(companyId, arg.pickingId, Boolean(arg.createBackorder))
        : validateStockPickingCommand(companyId, arg),
    onSuccess: () => invalidateFulfillmentQueries(qc, organizationId),
  });
}

export function useReserveStockQuant(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { quantId: ScalarId; reserveQty: number }>({
    mutationFn: async ({ quantId, reserveQty }) => {
      const { urlPath, init } = stdbBffCommandPost('reserve_stock_quant', {
        quantId: toScalarU64(quantId),
        params: stdbParamsToJson(
          { companyId, reserveQty },
          'StockQuantReserveParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to reserve stock');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useUnreserveStockQuant(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { quantId: ScalarId; unreserveQty: number }>({
    mutationFn: async ({ quantId, unreserveQty }) => {
      const { urlPath, init } = stdbBffCommandPost('unreserve_stock_quant', {
        quantId: toScalarU64(quantId),
        params: stdbParamsToJson(
          { companyId, unreserveQty },
          'StockQuantUnreserveParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to unreserve stock');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}


export function useCreateStockLocation(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateStockLocationParams>({
    mutationFn: async (params) => {
      const merged = mergeReducerParams(CREATE_STOCK_LOCATION_DEFAULTS, params);
      const paramsJson = stdbParamsToJson(merged as object, 'CreateStockLocationParams');
      if (companyId != null) {
        await dispatchNamedOperation(
          'create_company_stock_location',
          { companyId, params: paramsJson },
          'Failed to create stock location',
        );
        return;
      }
      const { urlPath, init } = stdbBffCommandPost('create_stock_location', { params: paramsJson });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock location');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useUpdateStockLocation(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { locationId: ScalarId; params: Partial<UpdateStockLocationParams> }
  >({
    mutationFn: async ({ locationId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_stock_location', {
        locationId: toScalarU64(locationId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update stock location');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useDeleteStockLocation(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (locationId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_stock_location', {
        locationId: toScalarU64(locationId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to delete stock location');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useCreateStockMove(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateStockMoveParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_stock_move', {
        params: stdbParamsToJson(params as object, 'CreateStockMoveParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock move');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useConfirmStockMove(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (moveId) => {
      const { urlPath, init } = stdbBffCommandPost('confirm_stock_move', {
        moveId: toScalarU64(moveId),
        params: companyScopeParams(companyId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to confirm stock move');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useAssignStockMove(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (moveId) => {
      const { urlPath, init } = stdbBffCommandPost('assign_stock_move', {
        moveId: toScalarU64(moveId),
        params: companyScopeParams(companyId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to assign stock move');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

/** The one `done_stock_move` invocation, shared by the mutation hook and the picking workflow. */
export async function doneStockMoveCommand(
  companyId: bigint,
  { moveId, quantityDone }: { moveId: ScalarId; quantityDone: number },
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost('done_stock_move', {
    moveId: toScalarU64(moveId),
    params: stdbParamsToJson({ companyId, quantityDone }, 'DoneStockMoveParams'),
  });
  const r = await apiFetch(urlPath, init);
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ''), 'Failed to complete stock move');
  }
}

export function useDoneStockMove(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, { moveId: ScalarId; quantityDone: number }>({
    mutationFn: (input) => doneStockMoveCommand(companyId, input),
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useCancelStockMove(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (moveId) => {
      const { urlPath, init } = stdbBffCommandPost('cancel_stock_move', {
        moveId: toScalarU64(moveId),
        params: companyScopeParams(companyId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to cancel stock move');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useConfirmStockPicking(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: (pickingId) => confirmStockPickingCommand(companyId, pickingId),
    onSuccess: () => invalidateFulfillmentQueries(qc, organizationId),
  });
}

export function useAssignStockPicking(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: (pickingId) => assignStockPickingCommand(companyId, pickingId),
    onSuccess: () => invalidateFulfillmentQueries(qc, organizationId),
  });
}

export function useCancelStockPicking(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: (pickingId) => cancelStockPickingCommand(companyId, pickingId),
    onSuccess: () => invalidateFulfillmentQueries(qc, organizationId),
  });
}


export function useCreatePickingWave(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreatePickingWaveParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_picking_wave', {
        companyId: companyId,
        params: stdbParamsToJson(params as object, 'CreatePickingWaveParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create picking wave');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['picking-waves', rqBigIntKey(organizationId)],
      }),
  });
}

/** Releases a draft wave: confirm/assign pickings and create pick tasks. */
export function useReleasePickingWave(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (waveId) => {
      const { urlPath, init } = stdbBffCommandPost('release_picking_wave', {
        companyId: companyId,
        waveId: toScalarU64(waveId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to release picking wave');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

/** UI "confirm wave" → `release_picking_wave` (orchestrate pickings + tasks). */
export function useConfirmPickingWave(
  organizationId: bigint,
  companyId: bigint,
) {
  return useReleasePickingWave(organizationId, companyId);
}

export function useCompletePickingWave(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (waveId) => {
      const { urlPath, init } = stdbBffCommandPost('complete_picking_wave', {
        companyId: companyId,
        waveId: toScalarU64(waveId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to complete picking wave');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

// ── Inventory close ──────────────────────────────────────────────────────────


export function useCreatePackagingMaterial(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreatePackagingMaterialParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_packaging_material',
        {
          companyId: companyId,
          params: stdbParamsToJson(
            params as object,
            'CreatePackagingMaterialParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create packaging material');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useRunCartonization(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, RunCartonizationParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('run_cartonization', {
        companyId: companyId,
        params: stdbParamsToJson(params as object, 'RunCartonizationParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to run cartonization');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useActivateConsignmentAgreement(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (agreementId) => {
      const { urlPath, init } = stdbBffCommandPost(
        'activate_consignment_agreement',
        { companyId: companyId, agreementId: toScalarU64(agreementId) },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to activate consignment agreement');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useReceiveConsignmentStock(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ReceiveConsignmentStockParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'receive_consignment_stock',
        {
          companyId: companyId,
          params: stdbParamsToJson(
            params as object,
            'ReceiveConsignmentStockParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to receive consignment stock');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useExecuteCrossDock(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ExecuteCrossDockParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('execute_cross_dock', {
        companyId: companyId,
        params: stdbParamsToJson(params as object, 'ExecuteCrossDockParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to execute cross-dock');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useExecuteDirectedPutaway(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ExecuteDirectedPutawayParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('execute_directed_putaway', {
        companyId: companyId,
        params: stdbParamsToJson(
          params as object,
          'ExecuteDirectedPutawayParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to execute directed putaway');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

// ── Packing ──────────────────────────────────────────────────────────────────


export function useStockPackages(
  organizationId: bigint,
  initialData?: StockPackage[],
  enabled = true,
  companyId?: bigint,
) {
  return useQuery<StockPackage[]>({
    enabled,
    ...inventoryListQueryOptions('stock-packages', organizationId, 'Failed to fetch stock packages', companyId),
    initialData: inventoryInitialData(initialData, companyId),
  });
}

/** The one `pack_stock_picking` invocation, shared by the mutation hook and the picking workflow. */
export async function packStockPickingCommand(companyId: bigint, params: PackStockPickingParams): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost('pack_stock_picking', {
    companyId: companyId,
    params: stdbParamsToJson(params as object, 'PackStockPickingParams'),
  });
  const r = await apiFetch(urlPath, init);
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ''), 'Failed to pack stock picking');
  }
}

export function usePackStockPicking(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, PackStockPickingParams>({
    mutationFn: (params) => packStockPickingCommand(companyId, params),
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useConfirmStockPackage(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (packageId) => {
      const { urlPath, init } = stdbBffCommandPost('confirm_stock_package', {
        companyId: companyId,
        packageId: toScalarU64(packageId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to confirm stock package');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useDoneStockPackage(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (packageId) => {
      const { urlPath, init } = stdbBffCommandPost('done_stock_package', {
        companyId: companyId,
        packageId: toScalarU64(packageId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to complete stock package');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

// ── Exception queues ─────────────────────────────────────────────────────────

/** Server-bounded: open short-ATP exceptions. */

export function useCreateStockRoute(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateStockRouteParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_stock_route', {
        params: stdbParamsToJson(params as object, 'CreateStockRouteParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock route');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-routes', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateStockRoute(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { routeId: ScalarId; params: Partial<UpdateStockRouteParams> }
  >({
    mutationFn: async ({ routeId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_stock_route', {
        routeId: toScalarU64(routeId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update stock route');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-routes', rqBigIntKey(organizationId)],
      }),
  });
}

export function useDeleteStockRoute(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (routeId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_stock_route', {
        routeId: toScalarU64(routeId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to delete stock route');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-routes', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCreateStockRule(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateStockRuleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_stock_rule', {
        params: stdbParamsToJson(params as object, 'CreateStockRuleParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateStockRule(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { ruleId: ScalarId; params: Partial<UpdateStockRuleParams> }
  >({
    mutationFn: async ({ ruleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_stock_rule', {
        ruleId: toScalarU64(ruleId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update stock rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useDeleteStockRule(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (ruleId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_stock_rule', {
        ruleId: toScalarU64(ruleId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to delete stock rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['stock-rules', rqBigIntKey(organizationId)],
      }),
  });
}

// ── Warehouse Tasks ────────────────────────────────────────────────────────────


export function useCreateWarehouseTask(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateWarehouseTaskParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_warehouse_task', {
        companyId: companyId,
        params: stdbParamsToJson(params as object, 'CreateWarehouseTaskParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create warehouse task');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['warehouse-tasks', rqBigIntKey(organizationId)],
      }),
  });
}

/** Start task via `update_warehouse_task_status` → `in_progress`. */
export function useStartWarehouseTask(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (taskId) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost(
        'update_warehouse_task_status',
        {
          companyId,
          taskId: toScalarU64(taskId),
          newStatus: 'in_progress',
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to start warehouse task');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['warehouse-tasks', rqBigIntKey(organizationId)],
      }),
  });
}

/** Complete task via `update_warehouse_task_status` → `done`. */
export function useCompleteWarehouseTask(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { taskId: ScalarId; result?: Record<string, unknown> }
  >({
    mutationFn: async ({ taskId }) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost(
        'update_warehouse_task_status',
        {
          companyId,
          taskId: toScalarU64(taskId),
          newStatus: 'done',
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to complete warehouse task');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

/** Cancel task via `update_warehouse_task_status` → `cancelled`. */
export function useCancelWarehouseTask(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (taskId) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost(
        'update_warehouse_task_status',
        {
          companyId,
          taskId: toScalarU64(taskId),
          newStatus: 'cancelled',
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to cancel warehouse task');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['warehouse-tasks', rqBigIntKey(organizationId)],
      }),
  });
}

// ── Product Operations ───────────────────────────────────────────────────────


/** Underlying command for the `inventory.replenishment.execute` workflow (`useReplenishmentExecutionWorkflow`). */
export async function executeReplenishmentRuleCommand(
  companyId: bigint,
  ruleId: ScalarId,
  idempotencyKey: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost('execute_replenishment_rule', {
    companyId,
    ruleId: toScalarU64(ruleId),
    idempotencyKey,
  });
  const r = await apiFetch(urlPath, init);
  if (!r.ok) {
    throw workflowErrorFromResponse(
      r.status,
      await r.text().catch(() => ''),
      'Failed to execute replenishment rule',
    );
  }
}

/** Schedule the exact replenishment rule through the generated session operation. */
export async function scheduleReplenishmentRunCommand(
  companyId: bigint,
  ruleId: ScalarId,
): Promise<void> {
  const r = await callStdbOperation('schedule_replenishment_run', {
    companyId,
    ruleId: toScalarU64(ruleId),
  });
  if (!r.ok) {
    throw workflowErrorFromResponse(
      r.status,
      await r.text().catch(() => ''),
      'Failed to schedule replenishment run',
    );
  }
}

/** Cancel the exact replenishment rule's pending scheduled run. */
export async function cancelReplenishmentRunCommand(
  companyId: bigint,
  ruleId: ScalarId,
): Promise<void> {
  const r = await callStdbOperation('cancel_replenishment_run', {
    companyId,
    ruleId: toScalarU64(ruleId),
  });
  if (!r.ok) {
    throw workflowErrorFromResponse(
      r.status,
      await r.text().catch(() => ''),
      'Failed to cancel replenishment run',
    );
  }
}


export function useCreateStockQuant(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient();
  const scopedCompanyId = options?.companyId;
  return useMutation<void, Error, CreateStockQuantParams>({
    mutationFn: async (params) => {
      const base = mergeReducerParams(
        CREATE_STOCK_QUANT_DEFAULTS,
        scopedCompanyId != null ? { companyId: scopedCompanyId } : {},
      );
      const merged = mergeReducerParams(base, params);
      const { urlPath, init } = stdbBffCommandPost('create_stock_quant', {
        params: stdbParamsToJson(merged as object, 'CreateStockQuantParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create stock quant');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useUpdateStockQuantQuantity(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { quantId: ScalarId; quantity: number }>({
    mutationFn: async ({ quantId, quantity }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'update_stock_quant_quantity',
        {
          quantId: toScalarU64(quantId),
          params: stdbParamsToJson(
            { companyId, quantity },
            'UpdateStockQuantQuantityParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update quant quantity');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}


export function useUpdateWarehouseTaskStatus(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { taskId: ScalarId; newStatus: string }>({
    mutationFn: async ({ taskId, newStatus }) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost(
        'update_warehouse_task_status',
        { companyId, taskId: toScalarU64(taskId), newStatus },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update task status');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['warehouse-tasks', rqBigIntKey(organizationId)],
      }),
  });
}


export function useCreateReplenishmentRule(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const mapped = toCreateReplenishmentRuleParams(params);
      if (!mapped) throw new Error('Invalid replenishment rule params');
      const { urlPath, init } = stdbBffCommandPost(
        'create_replenishment_rule',
        {
          companyId: companyId,
          params: stdbParamsToJson(mapped, 'CreateReplenishmentRuleParams'),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create replenishment rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['replenishment-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useReplenishmentRunJobs(organizationId: bigint) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<QueryRows>({
    ...companyScopedListQueryOptions(
      'replenishment-run-jobs',
      organizationId,
      'Failed to fetch replenishment run jobs',
      companyId,
    ),
    enabled,
  });
}

export function useScheduleReplenishmentRun(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rawRuleId: ScalarId) => {
      if (companyId <= 0n) throw new Error('A selected company is required');
      const ruleId = toScalarU64(rawRuleId);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveReplenishmentScheduleEffect(
            await fetchQueryList(
              '/api/query/replenishment-run-jobs',
              'Failed to read replenishment schedule',
            ),
            organizationId,
            companyId,
            ruleId,
          ),
        dispatch: async () => {
          return dispatchNamedOperation(
            'schedule_replenishment_run',
            { companyId, ruleId },
            'Failed to schedule replenishment run',
          );
        },
        afterDispatch: () =>
          qc.invalidateQueries({
            queryKey: ['replenishment-run-jobs', rqBigIntKey(organizationId)],
          }),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  });
}

export function useCancelReplenishmentRun(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (rawRuleId) => {
      if (companyId <= 0n) throw new Error('A selected company is required');
      const ruleId = toScalarU64(rawRuleId);
      await dispatchNamedOperation(
        'cancel_replenishment_run',
        { companyId, ruleId },
        'Failed to cancel replenishment run',
      );
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const effect = resolveReplenishmentScheduleEffect(
          await fetchQueryList(
            '/api/query/replenishment-run-jobs',
            'Failed to read replenishment schedule',
          ),
          organizationId,
          companyId,
          ruleId,
        );
        if (!effect) return;
        if (attempt < 5)
          await new Promise((resolve) => setTimeout(resolve, 150));
      }
      throw new Error('Replenishment schedule cancellation is not yet visible');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['replenishment-run-jobs', rqBigIntKey(organizationId)],
      }),
  });
}

// ── Picking Wave ─────────────────────────────────────────────────────────────
