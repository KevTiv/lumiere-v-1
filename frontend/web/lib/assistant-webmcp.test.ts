import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import test from "node:test"
import {
  dispatchPresentationDestination,
  type DispatchPresentationDestination,
} from "./assistant-presentation-dispatcher"
import { registerAssistantWebMcp } from "./assistant-webmcp"

type FixtureTool = {
  name: string
  inputSchema: { required: string[]; additionalProperties: boolean }
  execute: (
    input: unknown,
    options?: { signal: AbortSignal },
  ) => Promise<{ status: string; message: string }>
}

function browser() {
  const tools = new Map<string, FixtureTool>()
  const registrationAttempts: string[] = []
  const modelContext = {
    async registerTool(
      tool: FixtureTool,
      { signal, exposedTo }: { signal: AbortSignal; exposedTo: string[] },
    ) {
      if (signal.aborted) return
      registrationAttempts.push(tool.name)
      assert.deepEqual(exposedTo, [], "no cross-origin exposure")
      assert.ok(!tools.has(tool.name), "a previous registration should have been removed")
      tools.set(tool.name, tool)
      signal.addEventListener("abort", () => tools.delete(tool.name), { once: true })
    },
  }
  return { tools, modelContext, registrationAttempts }
}

const allowed = {
  enabled: true,
  scopeKey: "actor:7:4097",
  canOpenImportReview: true,
  canOpenInventoryRecord: true,
  dispatch: async () => "requested" as const,
}
const importTool = "open_saved_import_review"
const inventoryTool = "open_inventory_record"
const taskId = "ab".repeat(16)
const productId = "18446744073709551615"

test("no tools are registered without explicit opt-in, an active scope, and a compatible document", () => {
  const surface = {
    get modelContext(): never {
      throw new Error("should not probe when disabled or unauthorized")
    },
  }
  for (const options of [
    { ...allowed, enabled: undefined },
    { ...allowed, enabled: false },
    { ...allowed, scopeKey: null },
    { ...allowed, canOpenImportReview: false, canOpenInventoryRecord: false },
  ]) {
    assert.equal(registerAssistantWebMcp(options, surface), undefined)
  }
  assert.equal(registerAssistantWebMcp(allowed), undefined, "SSR does not have document")
  assert.equal(registerAssistantWebMcp(allowed, { navigator: browser() }), undefined)
  assert.equal(registerAssistantWebMcp(allowed, { modelContext: {} }), undefined)
})

test("only currently permitted navigation tools are advertised", async () => {
  const surface = browser()
  const cleanup = registerAssistantWebMcp({ ...allowed, canOpenImportReview: false }, surface)
  await setImmediate()
  assert.deepEqual([...surface.tools.keys()], [inventoryTool])
  cleanup?.()
  const next = registerAssistantWebMcp({
    ...allowed,
    scopeKey: "actor:7:4098",
    canOpenInventoryRecord: false,
  }, surface)
  await setImmediate()
  assert.deepEqual([...surface.tools.keys()], [importTool])
  next?.()
  assert.equal(surface.tools.size, 0)
})

test("an overlapping mount cannot register tools on the same document twice", async (t) => {
  const surface = browser()
  const cleanup = registerAssistantWebMcp(allowed, surface)
  t.after(() => cleanup?.())

  assert.equal(registerAssistantWebMcp(allowed, surface), undefined)
  await setImmediate()
  assert.deepEqual(surface.registrationAttempts, [importTool, inventoryTool])
  assert.deepEqual([...surface.tools.keys()], [importTool, inventoryTool])
})

test("the two tools accept exact identifiers and preserve the dispatcher's requested receipt", async (t) => {
  const surface = browser()
  const calls: Parameters<DispatchPresentationDestination>[0][] = []
  const cleanup = registerAssistantWebMcp({
    ...allowed,
    async dispatch(destination, options) {
      assert.ok(options?.signal && !options.signal.aborted)
      calls.push(destination)
      return "requested"
    },
  }, surface)
  t.after(() => cleanup?.())
  await setImmediate()
  assert.deepEqual([...surface.tools.keys()], [importTool, inventoryTool])
  const review = surface.tools.get(importTool)!
  const inventory = surface.tools.get(inventoryTool)!
  assert.deepEqual(review.inputSchema.required, ["taskId"])
  assert.deepEqual(inventory.inputSchema.required, ["productId"])
  assert.equal(review.inputSchema.additionalProperties, false)
  assert.equal(inventory.inputSchema.additionalProperties, false)

  for (const input of [
    null, taskId, {},
    { taskId: "../review" },
    { taskId: taskId.toUpperCase() },
    { taskId, companyId: "2" },
    Object.create({ taskId }, { other: { value: taskId } }),
    { get taskId() { throw new Error("identifier accessors must not run") } },
  ]) {
    assert.equal((await review.execute(input)).status, "invalid_input")
  }
  for (const input of [
    { productId: 42 },
    { productId: "0042" },
    { productId: "18446744073709551616" },
    { productId, href: "/approvals" },
    { productId, intent: "execute" },
  ]) {
    assert.equal((await inventory.execute(input)).status, "invalid_input")
  }
  assert.deepEqual(calls, [])

  const requested = {
    status: "requested",
    message: "Navigation was requested. The destination has not been verified as open.",
  }
  assert.deepEqual(await review.execute({ taskId }), requested)
  assert.deepEqual(await inventory.execute({ productId }), requested)
  assert.deepEqual(calls, [
    { kind: "open_import_review", taskId },
    { kind: "open_inventory_record", productId },
  ])
})

test("scope cleanup and browser cancellation stop pending native navigation; old callbacks cannot act", async (t) => {
  const surface = browser()
  const pushes: string[] = []
  let proceed: (() => void) | undefined
  const importReads: string[] = []
  let permitted = true
  const context = {
    scopeKey: allowed.scopeKey,
    actionScope: { actorId: "actor", organizationId: "7", companyId: "4097" },
    allowedModules: ["products", "settings"],
    allows: () => permitted,
  }
  const cleanup = registerAssistantWebMcp({
    ...allowed,
    dispatch: (destination, options) => dispatchPresentationDestination(destination, {
      current: () => context,
      push: (href) => pushes.push(href),
      reveal: () => undefined,
      readImportHref: async (scope, id, signal) => {
        assert.equal(scope, context.actionScope)
        assert.ok(signal && !signal.aborted)
        importReads.push(id)
        return "/settings?section=imports&sourceReview=17"
      },
      navigationGuard: {
        proceed: (open) => { proceed = open },
        register: () => () => undefined,
        changed: () => undefined,
      },
    }, options?.signal),
  }, surface)
  t.after(() => cleanup?.())
  await setImmediate()
  const inventory = surface.tools.get(inventoryTool)!

  const controller = new AbortController()
  const browserCancelled = inventory.execute({ productId }, { signal: controller.signal })
  assert.equal(typeof proceed, "function")
  controller.abort()
  assert.equal((await browserCancelled).status, "cancelled")
  proceed?.()
  assert.deepEqual(pushes, [])
  assert.equal(surface.tools.size, 2)

  const denied = inventory.execute({ productId })
  permitted = false
  proceed?.()
  assert.equal((await denied).status, "denied")
  assert.deepEqual(pushes, [])
  permitted = true

  const requested = inventory.execute({ productId })
  proceed?.()
  assert.equal((await requested).status, "requested")
  assert.deepEqual(pushes, [`/products?tab=products&filter=id%3A${productId}`])

  const reviewRequested = surface.tools.get(importTool)!.execute({ taskId })
  await setImmediate()
  proceed?.()
  assert.equal((await reviewRequested).status, "requested")
  assert.deepEqual(importReads, [taskId])
  assert.equal(pushes[1], "/settings?section=imports&sourceReview=17")

  const scopeCancelled = inventory.execute({ productId })
  cleanup?.()
  assert.equal((await scopeCancelled).status, "cancelled")
  proceed?.()
  assert.equal(surface.tools.size, 0)
  assert.equal((await inventory.execute({ productId })).status, "cancelled")
  assert.equal(pushes.length, 2)
})

test("a failed registration rolls back the batch, and a pending batch cannot dispatch", async () => {
  const surface = browser()
  const install = surface.modelContext.registerTool
  const failure = Promise.withResolvers<void>()
  surface.modelContext.registerTool = async (tool, options) => {
    if (tool.name === inventoryTool) return failure.promise
    return install(tool, options)
  }
  let dispatches = 0
  const cleanup = registerAssistantWebMcp({
    ...allowed,
    async dispatch() {
      dispatches += 1
      return "requested"
    },
  }, surface)
  try {
    await setImmediate()
    const captured = surface.tools.get(importTool)!
    assert.equal((await captured.execute({ taskId })).status, "unavailable")
    failure.reject(new Error("browser refused the inventory tool"))
    await setImmediate()
    assert.equal(surface.tools.size, 0)
    assert.equal((await captured.execute({ taskId })).status, "cancelled")
    assert.equal(dispatches, 0)
  } finally {
    cleanup?.()
  }
})
