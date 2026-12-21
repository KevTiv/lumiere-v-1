export type { CategoryRepository } from "./projection-store";
export { ProjectionStore } from "./projection-store";
export { SyncEngine, type SyncResult } from "./sync-engine";
export {
  connectCategoryTransport,
  ProjectionResetError,
  ProjectionUnavailableError,
  type HttpProjectionOptions,
} from "./http-transport";
export type {
  Change,
  ProjectionScope,
  ProjectionTransport,
  PullBatch,
  Snapshot,
} from "./contracts";
export type { SqliteConnection, SqlValue } from "./sqlite";
export {
  projectionResource,
  projectionSchemaHash,
  type ProductCategory,
} from "./generated/product-category";
export {
  WAREHOUSE_SHELL_RESOURCE,
  WAREHOUSE_SHELL_SCHEMA_HASH,
  WarehouseShellError,
  WarehouseShellStore,
  buildObservationIdempotencyKey,
  isActiveCountSessionState,
  warehouseScopeKey,
  type OfflineCategoryRef,
  type OfflineCountSessionRef,
  type OfflineLocationRef,
  type OfflineProductRef,
  type QueuedWarehouseObservation,
  type WarehouseCountObservationInput,
  type WarehouseObservationStatus,
  type WarehouseShellSnapshot,
} from "./warehouse-shell";
