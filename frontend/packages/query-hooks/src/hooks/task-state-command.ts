import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { encodeTaggedUnitEnum } from "@lumiere/erp-shared/stdb-params-json"
import { projectTaskState, type ProjectTaskStateId } from "@lumiere/erp-shared/state-registry"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

type TaskStateChange = { taskId: string; state: ProjectTaskStateId }

function taskKey(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return undefined
  const id = parseStrictU64(value)
  return id && String(id) === String(value) ? String(id) : undefined
}

/**
 * Check every requested task against the latest visible rows before dispatch.
 * Missing, ambiguous or unknown sources reject the whole selection. Already
 * matched rows need no write. Only exact IDs are allowed as destinations.
 */
export function taskStateChanges(
  rows: readonly { id?: unknown; state?: unknown }[],
  selected: readonly unknown[],
  state: unknown,
): TaskStateChange[] | undefined {
  if (!projectTaskState.isId(state) || !selected.length) return undefined
  const pending = new Set<string>()
  for (const id of selected) {
    const taskId = taskKey(id)
    if (!taskId || pending.has(taskId)) return undefined
    pending.add(taskId)
  }

  const changes: TaskStateChange[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const taskId = taskKey(row.id)
    if (!taskId || !pending.has(taskId)) continue
    const current = projectTaskState.id(row.state)
    if (!current || seen.has(taskId)) return undefined
    seen.add(taskId)
    if (current !== state) changes.push({ taskId, state })
  }
  return seen.size === pending.size ? changes : undefined
}

/** Preserve the SDK's exact { tag } input as well as controlled choice IDs. */
export function buildTaskStateCommand(taskId: string | number | bigint, state: unknown) {
  const tag = projectTaskState.id(state)
  const sdkTag = tag && typeof state === "object" && state && "tag" in state && state.tag === tag
  if (!tag || (tag !== state && !sdkTag)) throw new Error("Invalid task state")
  return stdbBffCommandPost("update_task_state", {
    taskId,
    state: encodeTaggedUnitEnum({ tag }),
  })
}
