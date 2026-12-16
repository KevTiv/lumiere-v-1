import assert from "node:assert/strict"
import test from "node:test"
import { resolveAssistantActionRequest } from "@lumiere/query-hooks/assistant-actions"
import {
  canDisplayAssistantAction,
  dispatchAssistantPresentation,
  dispatchPresentationDestination,
  type PresentationDestination,
} from "./assistant-presentation-dispatcher"

const product: PresentationDestination = {
  kind: "open_inventory_record",
  productId: "18446744073709551615",
}
const importReview: PresentationDestination = {
  kind: "open_import_review",
  taskId: "a".repeat(32),
}
const scope = { actorId: "actor", organizationId: "7", companyId: "4097" }
const reviewHref = "/settings?section=imports&sourceReview=17"

function workspace() {
  const pushes: string[] = []
  const permissionChecks: string[] = []
  const importReads: string[] = []
  let allowed = true
  const context = {
    actionScope: scope,
    scopeKey: "actor:7:4097",
    allowedModules: ["products", "settings"],
    permissionsReady: true,
    checkPermission: (resource: string) => {
      permissionChecks.push(resource)
      return { allowed }
    },
  }
  const ports: Parameters<typeof dispatchPresentationDestination>[1] = {
    current: () => context,
    push: (href) => pushes.push(href),
    reveal: () => undefined,
    navigationGuard: null,
    readImportHref: async (current, taskId) => {
      assert.equal(current, scope)
      importReads.push(taskId)
      return reviewHref
    },
  }
  return {
    ports,
    pushes,
    permissionChecks,
    importReads,
    deny: () => {
      allowed = false
    },
    changeCompany: () => {
      context.scopeKey = "actor:7:4098"
      context.actionScope = { ...scope, companyId: "4098" }
    },
  }
}

test("inventory navigation uses the native exact-record link and reports a request", async () => {
  const { ports, pushes, permissionChecks } = workspace()
  assert.equal(
    await dispatchPresentationDestination(product, ports),
    "requested",
  )
  assert.deepEqual(pushes, [
    "/products?tab=products&filter=id%3A18446744073709551615",
  ])
  assert.deepEqual(
    new Set(permissionChecks),
    new Set(["module:inventory", "product"]),
  )
})

test("pending and restored cards are hidden after a company or permission change", () => {
  const resolved = resolveAssistantActionRequest("Open this product", {
    scope,
    selection: { entityType: "product", entityId: "48" },
  })
  if (resolved.kind !== "action") assert.fail("Expected a product action")
  const { ports, changeCompany } = workspace()
  assert.equal(
    canDisplayAssistantAction(ports.current(), resolved.action),
    true,
  )
  assert.equal(
    canDisplayAssistantAction(
      { ...ports.current(), allowedModules: [] },
      resolved.action,
    ),
    false,
  )
  changeCompany()
  assert.equal(
    canDisplayAssistantAction(ports.current(), resolved.action),
    false,
  )
})

test("a deferred exception handoff rechecks active company, pack and delegated access", async () => {
  const resolved = resolveAssistantActionRequest("Show delivery exception 78", {
    scope,
  })
  if (resolved.kind !== "action")
    assert.fail("Expected an exact delivery exception")
  for (const change of ["company", "pack", "permission", "none"]) {
    const { ports, pushes, changeCompany, deny } = workspace()
    let distributorEnabled = true
    const result = await dispatchAssistantPresentation(
      resolved.action,
      {
        ...ports,
        current: () => ({
          ...ports.current(),
          distributorEnabled,
          allowedModules: ["distributor"],
        }),
        pageComposition: () => null,
        nativeForms: null,
        navigationGuard: {
          proceed: (open) => {
            if (change === "company") changeCompany()
            if (change === "pack") distributorEnabled = false
            if (change === "permission") deny()
            open()
          },
          register: () => () => undefined,
          changed: () => undefined,
        },
      },
      { isCurrent: () => true },
    )
    assert.equal(
      result,
      change === "none"
        ? "requested"
        : change === "company"
          ? "scope_changed"
          : "denied",
    )
    assert.deepEqual(
      pushes,
      change === "none" ? ["/distributor?exception=4097%3A78"] : [],
    )
  }
})

test("an import review resolves under the active scope and respects the navigation guard", async () => {
  const { ports, pushes, importReads, permissionChecks } = workspace()
  ports.navigationGuard = {
    proceed: (_, declined) => declined?.(),
    register: () => () => undefined,
    changed: () => undefined,
  }
  assert.equal(
    await dispatchPresentationDestination(importReview, ports),
    "cancelled",
  )
  assert.deepEqual(pushes, [])
  assert.deepEqual(importReads, [importReview.taskId])
  assert.deepEqual(new Set(permissionChecks), new Set(["dashboard:settings"]))
  ports.navigationGuard = null
  assert.equal(
    await dispatchPresentationDestination(importReview, ports),
    "requested",
  )
  assert.deepEqual(pushes, [reviewHref])
})

test("scope and permission changes between a request and navigation prevent opening", async () => {
  const scopeChange = workspace()
  scopeChange.ports.readImportHref = async () => {
    scopeChange.changeCompany()
    return reviewHref
  }
  assert.equal(
    await dispatchPresentationDestination(importReview, scopeChange.ports),
    "scope_changed",
  )
  assert.deepEqual(scopeChange.pushes, [])

  const revoke = workspace()
  revoke.ports.navigationGuard = {
    proceed: (open) => {
      revoke.deny()
      open()
    },
    register: () => () => undefined,
    changed: () => undefined,
  }
  assert.equal(
    await dispatchPresentationDestination(product, revoke.ports),
    "denied",
  )
  assert.deepEqual(revoke.pushes, [])
})

test("aborting a pending guard settles the request and prevents a late navigation", async () => {
  const { ports, pushes } = workspace()
  const controller = new AbortController()
  let open: (() => void) | undefined
  ports.navigationGuard = {
    proceed: (perform) => {
      open = perform
    },
    register: () => () => undefined,
    changed: () => undefined,
  }
  const outcome = dispatchPresentationDestination(
    product,
    ports,
    controller.signal,
  )
  assert.equal(typeof open, "function")
  controller.abort()
  assert.equal(await outcome, "cancelled")
  open?.()
  assert.deepEqual(pushes, [])
})

test("bad record and task identifiers cannot reach navigation or the import reader", async () => {
  const { ports, pushes, importReads } = workspace()
  assert.equal(
    await dispatchPresentationDestination(
      { ...product, productId: "18446744073709551616" },
      ports,
    ),
    "unavailable",
  )
  assert.equal(
    await dispatchPresentationDestination(
      { ...importReview, taskId: "../import" },
      ports,
    ),
    "unavailable",
  )
  assert.deepEqual(pushes, [])
  assert.deepEqual(importReads, [])
})

test("the cycle wizard preserves only the originating company, thread and saved message", async () => {
  const resolved = resolveAssistantActionRequest("Open cycle count wizard", {
    scope,
    allowedModules: ["warehouse"],
  })
  if (resolved.kind !== "action") assert.fail("Expected a count action")
  const { ports, pushes } = workspace()
  for (const messageId of ["42", "not-saved"]) {
    const outcome = await dispatchAssistantPresentation(
      resolved.action,
      {
        ...ports,
        current: () => ({ ...ports.current(), allowedModules: ["warehouse"] }),
        pageComposition: () => null,
        nativeForms: null,
      },
      { isCurrent: () => true, origin: { sessionKey: "chat-1", messageId } },
    )
    assert.equal(outcome, "requested")
  }
  assert.deepEqual(pushes, [
    "/warehouse?tab=cycle-wizard&countOrigin=chat&assistantCompany=4097&assistantThread=chat-1&assistantMessage=42",
    "/warehouse?tab=cycle-wizard",
  ])
})
