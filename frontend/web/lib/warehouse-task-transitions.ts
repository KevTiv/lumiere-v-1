// Both Inventory and chat use the same one-way task transitions. The reducer
// rechecks the previous state and assignment in the write transaction.
export const warehouseTaskSources = {
  in_progress: ["pending"],
  done: ["in_progress"],
  cancelled: ["pending", "in_progress"],
} as const

export type WarehouseTaskTarget = keyof typeof warehouseTaskSources

export function canChangeWarehouseTask(state: unknown, target: string): target is WarehouseTaskTarget {
  return Object.hasOwn(warehouseTaskSources, target) &&
    warehouseTaskSources[target as WarehouseTaskTarget].some(source => source === state)
}
