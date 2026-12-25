"use client"

import { useLayoutEffect, useRef } from "react"
import { parseAssistantActionId } from "@lumiere/query-hooks/assistant-actions"
import type {
  DispatchPresentationDestination,
  PresentationDestination,
  PresentationOutcome,
} from "./assistant-presentation-dispatcher"

type PilotOptions = {
  enabled?: boolean
  scopeKey: string | null
  canOpenImportReview: boolean
  canOpenInventoryRecord: boolean
  dispatch: DispatchPresentationDestination
}

const messages = {
  requested: "Navigation was requested. The destination has not been verified as open.",
  opened: "The destination opened.",
  cancelled: "Navigation was cancelled.",
  denied: "Navigation is not permitted in this workspace.",
  scope_changed: "The active workspace changed. Use its current tools.",
  unavailable: "The destination is unavailable.",
  invalid_input: "Pass only the required identifier in the format shown in the tool schema.",
} satisfies Record<PresentationOutcome | "invalid_input", string>

function receipt(status: keyof typeof messages) {
  return { status, message: messages[status] }
}

// Only the signal-backed, document-scoped imperative API is supported.
type ModelContext = {
  registerTool: (
    tool: {
      name: string
      description: string
      inputSchema: {
        type: "object"
        properties: Record<string, { type: "string"; description: string; pattern: string }>
        required: string[]
        additionalProperties: false
      }
      execute: (
        input: unknown,
        options?: { signal?: AbortSignal },
      ) => Promise<ReturnType<typeof receipt>>
    },
    options: { signal: AbortSignal; exposedTo: string[] },
  ) => Promise<void>
}

const activeRegistrations = new WeakSet<ModelContext>()
const taskIdPattern = "^[0-9a-f]{32}$"
const productIdPattern = "^[1-9][0-9]{0,19}$"
const importTaskId = new RegExp(taskIdPattern)

function readIdentifier(input: unknown, key: string): string | undefined {
  if (
    !input ||
    typeof input !== "object" ||
    Reflect.ownKeys(input).length !== 1 ||
    !Object.hasOwn(input, key)
  ) return undefined
  const value = (input as Record<string, unknown>)[key]
  return typeof value === "string" ? value : undefined
}

/** Register only the allowed pilot destinations for this lifetime. */
export function registerAssistantWebMcp(
  options: PilotOptions,
  surface: unknown = typeof document === "undefined" ? undefined : document,
): (() => void) | undefined {
  const { enabled, scopeKey, canOpenImportReview, canOpenInventoryRecord, dispatch } = options
  if (enabled !== true || !scopeKey || (!canOpenImportReview && !canOpenInventoryRecord)) return
  const context = (surface as { modelContext?: ModelContext } | undefined)?.modelContext
  if (
    typeof context?.registerTool !== "function" ||
    typeof AbortSignal.any !== "function" ||
    activeRegistrations.has(context)
  ) return

  const lifetime = new AbortController()
  activeRegistrations.add(context)
  const cleanup = () => {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    activeRegistrations.delete(context)
  }
  let ready = false
  const tools = [
    canOpenImportReview && {
      name: "open_saved_import_review",
      description: "Navigate to the saved import review in the current Lumiere workspace.",
      key: "taskId",
      idDescription: "Request identifier of the saved import task.",
      pattern: taskIdPattern,
      destination: (taskId: string): PresentationDestination | undefined =>
        importTaskId.test(taskId) ? { kind: "open_import_review", taskId } : undefined,
    },
    canOpenInventoryRecord && {
      name: "open_inventory_record",
      description: "Navigate to an inventory product record in the current Lumiere workspace.",
      key: "productId",
      idDescription: "The positive 64-bit product ID, passed as a decimal string.",
      pattern: productIdPattern,
      destination: (id: string): PresentationDestination | undefined => {
        const productId = parseAssistantActionId(id)
        return productId ? { kind: "open_inventory_record", productId } : undefined
      },
    },
  ]

  async function register(registry: ModelContext) {
    try {
      for (const tool of tools) {
        if (lifetime.signal.aborted) return
        if (!tool) continue
        await registry.registerTool({
          name: tool.name,
          description: tool.description,
          inputSchema: {
            type: "object",
            properties: {
              [tool.key]: { type: "string", description: tool.idDescription, pattern: tool.pattern },
            },
            required: [tool.key],
            additionalProperties: false,
          },
          async execute(input, options) {
            const signal = options?.signal
              ? AbortSignal.any([lifetime.signal, options.signal])
              : lifetime.signal
            if (signal.aborted) return receipt("cancelled")
            if (!ready) return receipt("unavailable")
            const id = readIdentifier(input, tool.key)
            const destination = id === undefined ? undefined : tool.destination(id)
            if (!destination) return receipt("invalid_input")
            try {
              return receipt(await dispatch(destination, { signal }))
            } catch {
              return receipt(signal.aborted ? "cancelled" : "unavailable")
            }
          },
        }, { signal: lifetime.signal, exposedTo: [] })
      }
      ready = true
    } catch {
      // A failing registration must not leave a partial pilot callable.
      cleanup()
    }
  }
  void register(context)
  return cleanup
}

/** Tie discovery and in-flight navigation to the committed actor/company and permissions. */
export function useAssistantWebMcp({
  enabled,
  scopeKey,
  canOpenImportReview,
  canOpenInventoryRecord,
  dispatch,
}: PilotOptions): void {
  const currentDispatch = useRef(dispatch)
  useLayoutEffect(() => {
    currentDispatch.current = dispatch
  }, [dispatch])
  useLayoutEffect(() => registerAssistantWebMcp({
    enabled,
    scopeKey,
    canOpenImportReview,
    canOpenInventoryRecord,
    dispatch: (destination, options) => currentDispatch.current(destination, options),
  }), [enabled, scopeKey, canOpenImportReview, canOpenInventoryRecord])
}
