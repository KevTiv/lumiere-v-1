"use client"

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from '@lumiere/erp-session'
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { responseErrorMessage } from "@lumiere/api-client/response-error"
import { apiFetch, fetchQueryList, type QueryRows, rqBigIntKey } from "../../http"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { finalizeUpdateProductParams } from "../inventory-params-merge"
import {
  toCreateProductVariantParams,
  toCreateProductSupplierInfoParams,
  toCreateProductPackagingParams,
} from "@lumiere/erp-shared/inventory-create-params"

import { productCategoryUpdateParams, renameCategory } from "../product-category-rename"

// ── Shared helpers ───────────────────────────────────────────────────────────
import {
  companyScopeParams,
  CREATE_PRODUCT_DEFAULTS,
  CREATE_STOCK_QUANT_DEFAULTS,
  CREATE_STOCK_PICKING_DEFAULTS,
  CREATE_STOCK_LOCATION_DEFAULTS,
  invalidateInventoryQueries,
  inventoryListQueryOptions,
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

export function useProducts(
  organizationId: bigint,
  _initialData?: Product[],
  enabled = true,
) {
  const { activeCompanyId, activeCompanyReady } = useErpSession();
  const companyId =
    activeCompanyReady && activeCompanyId != null && activeCompanyId > 0
      ? activeCompanyId
      : null;
  return useQuery<Product[]>({
    enabled:
      enabled && organizationId > 0n && Boolean(activeCompanyReady) && companyId != null,
    queryKey:
      companyId != null
        ? ['products', rqBigIntKey(organizationId), 'company', String(companyId)]
        : ['products', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        `/api/query/products?companyId=${encodeURIComponent(String(companyId))}`,
        'Failed to fetch products',
      ),
    staleTime: 30_000,
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/product-attributes`). */
export function useProductAttributes(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ['product-attributes', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/product-attributes', 'Failed to read product attributes'),
    staleTime: 30_000,
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/product-attribute-values`). */
export function useProductAttributeValues(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ['product-attribute-values', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/product-attribute-values', 'Failed to read product attribute values'),
    staleTime: 30_000,
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/product-attribute-lines`). */
export function useProductAttributeLines(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ['product-attribute-lines', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/product-attribute-lines', 'Failed to read product attribute lines'),
    staleTime: 30_000,
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/product-supplier-infos`). */
export function useProductSupplierInfos(
  organizationId: bigint,
  enabled = true,
) {
  return useQuery<QueryRows>({
    enabled,
    queryKey: ['product-supplier-infos', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/product-supplier-infos', 'Failed to read vendor prices'),
    staleTime: 30_000,
  });
}

/** Read-only list served by the authorized HTTP query path (`/api/query/product-packagings`). */
export function useProductPackagings(
  organizationId: bigint,
  enabled = true,
) {
  return useQuery<QueryRows>({
    enabled,
    queryKey: ['product-packagings', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/product-packagings', 'Failed to read product packagings'),
    staleTime: 30_000,
  });
}

export function useProductCategories(
  organizationId: bigint,
  initialData?: ProductCategory[],
  enabled = true,
  companyId?: bigint,
) {
  const options = inventoryListQueryOptions('product-categories', organizationId, 'Failed to fetch product categories', companyId);
  return useQuery<ProductCategory[]>({
    enabled,
    ...options,
    queryFn: async () => (await options.queryFn()).filter((row) => row.deletedAt == null),
    initialData: companyId == null ? initialData?.filter((row) => row.deletedAt == null) : undefined,
  });
}

export function useCreateProduct(
  organizationId: bigint,
  options?: { productDefaults?: Record<string, unknown> },
) {
  const qc = useQueryClient();
  const productDefaults = options?.productDefaults ?? {};
  return useMutation<void, Error, CreateProductParams>({
    mutationFn: async (params) => {
      const merged = mergeReducerParams(
        mergeReducerParams(CREATE_PRODUCT_DEFAULTS, productDefaults),
        params,
      );
      const { urlPath, init } = stdbBffCommandPost('create_product', {
        params: stdbParamsToJson(merged as object, 'CreateProductParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create product');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateProduct(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { productId: ScalarId; params: Partial<UpdateProductParams> }
  >({
    mutationFn: async ({ productId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_product', {
        productId: toScalarU64(productId),
        params: stdbParamsToJson(
          finalizeUpdateProductParams(params),
          'UpdateProductParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update product');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useDeleteProduct(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (productId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_product', {
        productId: toScalarU64(productId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to delete product');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useCreateProductVariant(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { productTmplId: ScalarId; params: Record<string, unknown> }
  >({
    mutationFn: async ({ productTmplId, params }) => {
      const mapped = toCreateProductVariantParams(params);
      if (!mapped) throw new Error('Invalid product variant params');
      const { urlPath, init } = stdbBffCommandPost('create_product_variant', {
        productTmplId: toScalarU64(productTmplId),
        params: stdbParamsToJson(mapped, 'CreateProductVariantParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create product variant');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}


export function useCreateProductCategory(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateProductCategoryParams>({
    mutationFn: async (params) => {
      const base = companyId != null ? { companyId } : {};
      const merged = mergeReducerParams(base, params);
      const { urlPath, init } = stdbBffCommandPost('create_product_category', {
        params: stdbParamsToJson(
          merged as object,
          'CreateProductCategoryParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create product category');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['product-categories', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateProductCategory(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { categoryId: ScalarId; params: Partial<UpdateProductCategoryParams> }
  >({
    mutationFn: async ({ categoryId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_product_category', {
        categoryId: toScalarU64(categoryId),
        params: productCategoryUpdateParams(params),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update product category');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['product-categories', rqBigIntKey(organizationId)],
      }),
  });
}

/** Rename only the display name; exact readback resolves lost replies. */
export function useRenameProductCategory(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: { categoryId: ScalarId; previousName: string; name: string }) => {
      const id = String(toScalarU64(args.categoryId))
      return renameCategory(id, args.previousName, args.name, async () => {
        const rows = await fetchQueryList('/api/query/product-categories', 'Category readback unavailable')
        return rows.filter(row => String(row.organizationId) === String(organizationId))
          .map(row => ({ id: String(row.id), name: row.name }))
      }, async () => {
        const { urlPath, init } = stdbBffCommandPost('update_product_category', {
          categoryId: toScalarU64(args.categoryId), params: productCategoryUpdateParams({ name: args.name.trim() }),
        })
        const response = await apiFetch(urlPath, init)
        if (!response.ok) throw new Error('The category rename request failed. Check the saved name before retrying.')
      })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['product-categories', rqBigIntKey(organizationId)] }),
  })
}

export function useDeleteProductCategory(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (categoryId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_product_category', {
        categoryId: toScalarU64(categoryId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to delete product category');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['product-categories', rqBigIntKey(organizationId)],
      }),
  });
}

// ── Stock Routes & Rules ────────────────────────────────────────────────────


export function useUpdateProductVariant(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { variantId: ScalarId; params: Partial<UpdateProductVariantParams> }
  >({
    mutationFn: async ({ variantId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_product_variant', {
        variantId: toScalarU64(variantId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await responseErrorMessage(r, 'Failed to update product variant'));
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useUpdateProductInventoryData(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { productId: ScalarId; params: Partial<UpdateProductInventoryDataParams> }
  >({
    mutationFn: async ({ productId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'update_product_inventory_data',
        {
          productId: toScalarU64(productId),
          params: stdbParamsToJson(params as object),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update product inventory data');
    },
    onSuccess: () => invalidateInventoryQueries(qc, organizationId),
  });
}

export function useUpdateProductPricing(
  organizationId: bigint,
  _companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { productId: ScalarId; params: Partial<UpdateProductPricingParams> }
  >({
    mutationFn: async ({ productId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_product_pricing', {
        productId: toScalarU64(productId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update product pricing');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCreateProductSupplierInfo(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const mapped = toCreateProductSupplierInfoParams(params);
      if (!mapped) throw new Error('Invalid supplier info params');
      const { urlPath, init } = stdbBffCommandPost(
        'create_product_supplier_info',
        { params: stdbParamsToJson(mapped, 'CreateProductSupplierInfoParams') },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create supplier info');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateProductSupplierInfo(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { supplierInfoId: ScalarId; params: Partial<UpdateProductSupplierInfoParams> }
  >({
    mutationFn: async ({ supplierInfoId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'update_product_supplier_info',
        {
          supplierInfoId: toScalarU64(supplierInfoId),
          params: stdbParamsToJson(params as object),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update supplier info');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCreateProductPackaging(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { productId: ScalarId; params: Record<string, unknown> }
  >({
    mutationFn: async ({ productId, params }) => {
      const mapped = toCreateProductPackagingParams(params);
      if (!mapped) throw new Error('Invalid packaging params');
      const { urlPath, init } = stdbBffCommandPost('create_product_packaging', {
        productId: toScalarU64(productId),
        params: stdbParamsToJson(mapped, 'CreateProductPackagingParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create packaging');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useUpdateProductPackaging(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { packagingId: ScalarId; params: Partial<UpdateProductPackagingParams> }
  >({
    mutationFn: async ({ packagingId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_product_packaging', {
        packagingId: toScalarU64(packagingId),
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update packaging');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['products', rqBigIntKey(organizationId)],
      }),
  });
}

export function useRestoreProductCategory(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (categoryId) => {
      const { urlPath, init } = stdbBffCommandPost('restore_product_category', {
        categoryId: toScalarU64(categoryId),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to restore category');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['product-categories', rqBigIntKey(organizationId)],
      }),
  });
}
