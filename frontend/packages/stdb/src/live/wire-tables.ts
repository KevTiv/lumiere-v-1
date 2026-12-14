import type { DbConnection } from "../generated"
import { RESOURCE_REGISTRY, type QueryResourceKey } from "../generated/query-registry"

import { TableWireRegistry, type TableChangeHandler } from "./table-wire-registry"

export type { TableChangeHandler } from "./table-wire-registry"

export interface WiredTableCallbacks {
  dispose: () => void
}

/**
 * Register insert/update/delete listeners for subscribed SQL tables.
 * Re-reads affected resource caches on each change (simple + correct for sort/soft-delete).
 */
export function wireSubscriptionTableCallbacks(
  conn: DbConnection,
  tables: Iterable<string>,
  onTableChange: TableChangeHandler,
): WiredTableCallbacks {
  const registry = new TableWireRegistry()
  registry.wireMore(conn, tables, onTableChange)
  return { dispose: () => registry.dispose() }
}

/** Primary SQL tables for subscribed resource keys. */
export function tablesForSubscribedResources(resources: readonly string[]): string[] {
  const tables = new Set<string>()
  for (const resource of resources) {
    const entry = RESOURCE_REGISTRY[resource as QueryResourceKey]
    if (entry?.table) tables.add(entry.table)
  }
  return [...tables]
}
