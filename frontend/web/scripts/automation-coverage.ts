/** Static audit only. Neither this inventory nor a client descriptor grants access. */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import {
  ASSISTANT_CAPABILITIES,
  assistantActionHref,
  assistantSurfaceNavigationKey,
} from "../../packages/query-hooks/src/assistant-actions"
import { inventoryWorkspaceResourceKeys } from "../../packages/stdb/src/subscriptions/inventory-workspace"
import { PRODUCT_SURFACES } from "../../packages/ui/src/lib/product-surface-catalog"
import { isWorkspaceSurfaceVisible } from "../../packages/ui/src/lib/workspace-profile"

type Operation = {
  contract_operation_id: string
  application: { exposure: string; scope: Record<string, unknown> }
}

type Capability = {
  capability_key: string
  resource?: string
  risk: string
  requires_confirmation: boolean
}

const operations = {
  workflows: [
    "create_workflow",
    "request_workflow_subject_snapshot",
    "start_workflow",
    "signal_workflow",
    "simulate_workflow",
    "publish_workflow_version",
    "fire_workflow_timer",
  ],
  approvals: ["decide_workflow_human_task"],
  inventory: ["create_cycle_count_plan", "post_cycle_count_adjustments"],
  reports: [
    "create_scheduled_report",
    "update_owner_report_schedule",
    "run_owner_report_schedule",
  ],
  documents: ["save_knowledge_guide"],
  "ai-skills": ["create_ai_skill", "create_ai_skill_version"],
  "ai-assistant": ["create_ai_chat_session", "append_ai_chat_message"],
}

// These are worker/internal adapters. They must never become session tools implicitly.
const internal = [
  "enqueue_job",
  "complete_queue_job",
  "record_workflow_outbox_result",
  "upsert_workflow_node",
  "upsert_workflow_edge",
]

export function auditOperations(descriptors: Operation[]) {
  const byId = new Map(descriptors.map((entry) => [entry.contract_operation_id, entry]))
  return Object.entries({ ...operations, internal }).flatMap(([owner, names]) =>
    names.map((name) => {
      const id = "erp." + name
      const descriptor = byId.get(id)
      const expected = owner === "internal" ? "denied" : "session"
      if (
        !descriptor ||
        descriptor.application.exposure !== expected ||
        !descriptor.application.scope?.organization
      ) {
        throw new Error(id + " must be organization scoped with " + expected + " exposure")
      }
      return { owner, id, exposure: expected, scope: Object.keys(descriptor.application.scope).sort() }
    }),
  )
}

export function subjectGaps(snapshots: Set<string>, starts: Set<string>) {
  return [...snapshots].filter((model) => !starts.has(model))
}

function readModels(source: string) {
  return new Set([...source.matchAll(/^\s*"([a-z_]+)"\s*=>/gm)].map((match) => match[1]!))
}

function functionBody(source: string, name: string) {
  const definition = source.split("fn " + name + "(")[1]
  if (!definition) throw Error("Missing workflow adapter " + name)
  return definition.split("\n}")[0]!
}

export function adapterWarnings(simulation: string, runtime: string, history: string) {
  const simulatedTimer = simulation.includes("WorkflowNodeKind::Timer")
  const createsTimer = /\bcreate_workflow_timer_internal\s*\(/.test(runtime)
  const onlyCreatedOrder =
    /select_ids\(\s*self,\s*"ai_chat_session",/.test(history) && !history.includes("mod session_order")
  return [
    ...(simulatedTimer && !createsTimer
      ? ["Simulation recognizes timers but node entry never schedules one."]
      : []),
    ...(onlyCreatedOrder ? ["Chat pages use session IDs. New replies cannot promote older threads."] : []),
  ]
}

const web = "frontend/web"
const modules = web + "/app/(modules)"
const assistant = "frontend/packages/query-hooks/src/assistant-actions"
const subscriptionHooks = web + "/lib/module-subscription-hooks.ts"
const simulationHook = "frontend/packages/query-hooks/src/hooks/workflows.ts"
const simulationReducer = "spacetimedb/src/workflow/simulation.rs"

export function checkRouteClassification(routes: string[], catalog = PRODUCT_SURFACES) {
  const known = new Set(catalog.map((surface) => surface.href))
  for (const route of routes) {
    if (!known.has(`/${route}`)) throw Error(`Classify /${route} in the product surface catalog`)
  }
  for (const surface of catalog) {
    if (
      surface.href &&
      isWorkspaceSurfaceVisible("finance-alpha", surface.id) &&
      !routes.includes(surface.href.slice(1))
    ) {
      throw Error(`Missing finance-alpha module page for ${surface.href}`)
    }
  }
}

/** Source wiring and test references are static evidence only. No test result or tenant grant is implied. */
export function auditEvidence(
  root: string,
  status: "supported" | "partial" | "missing" | "unknown",
  bindings: string[],
  sources: string[],
  tests: string[],
) {
  const absent = [...sources, ...tests].filter((path) => !existsSync(resolve(root, path)))
  const unverified = !bindings.length || !sources.length || !tests.length || absent.length > 0
  return {
    status: status === "missing" || !unverified ? status : "unknown",
    bindings,
    sources: sources.filter((path) => !absent.includes(path)),
    tests: tests.filter((path) => !absent.includes(path)),
    absent,
  }
}

/** A mounted subscription refreshes UI resources. It cannot dispatch a durable workflow. */
export function liveBindings(client: string, hooks: string) {
  const calls = [...client.matchAll(/\b(use\w*ModuleSubscription)\s*\(/g)].map((match) => match[1]!)
  return [...new Set(calls)].filter((name) => {
    if (name === "useModuleSubscription") return true
    const body = hooks.split("function " + name + "(")[1]?.split("}")[0]
    return body && /\buseModuleSubscription\s*\(/.test(body)
  })
}

/** A declared enum or a matching token alone cannot prove a module has an event consumer. */
export function recordTriggerReferences(source: string) {
  return [
    ...new Set(
      [...source.matchAll(/\bWorkflowTrigger::(RecordCreated|RecordChanged)\b/g)].map((hit) => hit[1]!),
    ),
  ]
}

/** Require the mounted workspace, local enqueue, explicit replay and scoped transport together. */
export function hasWarehouseCapture(inventory: string, panel: string): boolean {
  return (
    /workspace\s*===\s*['"]warehouse['"][^;]*?<WarehouseOfflinePanel\b/.test(inventory) &&
    /\benqueueWarehouseOutboxItem\s*\(/.test(panel) &&
    /\bsyncWarehouseOutboxItem\s*\(/.test(panel) &&
    /\buseWarehouseSyncTransport\s*\(/.test(panel)
  )
}

const captures = [
  {
    mode: "expense-capture",
    call: "enqueueExpenseCapture",
    source: web + "/lib/expense-capture-outbox.ts",
    test: web + "/lib/expense-capture-outbox.test.ts",
  },
  {
    mode: "timesheet-retry",
    call: "enqueueTimesheetCapture",
    source: web + "/lib/timesheet-capture-outbox.ts",
    test: web + "/lib/local-outbox.test.ts",
  },
]

function moduleWiring(root: string, id: string, hooks: string) {
  const directory = modules + "/" + id
  const read = (file: string) => readFileSync(resolve(root, file), "utf8")
  const clients = new Map(
    readdirSync(resolve(root, directory))
      .filter((name) => /\.tsx?$/.test(name) && !/\.(spec|test)\./.test(name))
      .map((name) => {
        const path = directory + "/" + name
        return [path, read(path)] as const
      }),
  )
  const contains = (pattern: RegExp) =>
    [...clients].filter(([, source]) => pattern.test(source)).map(([file]) => file)
  // Products and Warehouse mount the same InventoryClient with different authorized resource sets.
  const inventory =
    (id === "inventory" || id === "products" || id === "warehouse") &&
    (id === "inventory" || contains(/<InventoryClient\b/).length > 0)
  if (inventory) {
    const shared = modules + "/inventory/inventory-client.tsx"
    clients.set(shared, read(shared))
  }
  const listeners = [...clients].flatMap(([file, source]) =>
    liveBindings(source, hooks).map((binding) => ({ file, binding })),
  )
  const listen = auditEvidence(
    root,
    "partial",
    listeners.map((row) => row.binding),
    [
      ...listeners.map((row) => row.file),
      subscriptionHooks,
      "frontend/packages/stdb/src/live/use-module-subscription.ts",
    ],
    ["frontend/packages/stdb/src/live/wire-tables.test.ts"],
  )

  const modes: string[] = []
  const sources: string[] = []
  const tests: string[] = []
  const reader = contains(/['"]\/offline\/categories\/index\.html['"]/)
  if (inventory && inventoryWorkspaceResourceKeys(id).includes("product-categories") && reader.length) {
    modes.push("product-categories-read")
    sources.push(
      ...reader,
      "frontend/packages/offline/src/sync-engine.ts",
      "frontend/packages/offline/src/offline-grant.ts",
    )
    tests.push(
      "frontend/packages/offline/tests/browser/app.spec.ts",
      "frontend/packages/offline/tests/browser/grants.spec.ts",
    )
  }
  if (inventory && id === "warehouse") {
    const client = modules + "/inventory/inventory-client.tsx"
    const panel = modules + "/inventory/warehouse-offline-panel.tsx"
    if (existsSync(resolve(root, panel)) && hasWarehouseCapture(clients.get(client) ?? "", read(panel))) {
      modes.push("warehouse-observations")
      sources.push(
        client, panel, web + "/lib/warehouse-sync-outbox.ts", web + "/lib/warehouse-sync-store.ts",
        "frontend/packages/query-hooks/src/hooks/inventory/integration.ts",
        "api-server/src/routes/offline/warehouse.rs", "spacetimedb/src/inventory/warehouse_sync.rs",
      )
      tests.push(
        modules + "/inventory/warehouse-offline-panel.test.ts", web + "/lib/warehouse-sync-outbox.test.ts",
        "spacetimedb/tests/inventory/tests/warehouse_sync_test.rs",
      )
    }
  }
  for (const capture of captures) {
    const callers = contains(new RegExp("\\b" + capture.call + "\\s*\\("))
    if (!callers.length) continue
    modes.push(capture.mode)
    sources.push(...callers, capture.source)
    tests.push(capture.test)
  }
  const offline = auditEvidence(root, "partial", modes, sources, tests)
  const simulator = contains(/\buseSimulateWorkflow\s*\(/)
  const simulationCalls = contains(/\bsimulateWorkflow\.mutateAsync\s*\(/)
  const simulate = auditEvidence(
    root,
    "supported",
    simulator.length &&
      simulationCalls.length &&
      /stdbBffCommandPost\(\s*["']simulate_workflow["']/.test(read(simulationHook)) &&
      /pub fn simulate_workflow\(/.test(read(simulationReducer))
      ? ["erp.simulate_workflow"]
      : [],
    [...simulator, ...simulationCalls, simulationHook, simulationReducer],
    [web + "/tests/e2e/workflows-gate-ui.spec.ts", "spacetimedb/tests/workflow/evaluator_simulation_test.rs"],
  )
  return { listen, offline, simulate }
}

export function automationCoverage(root: string) {
  checkRouteClassification(
    readdirSync(resolve(root, modules)).filter((name) =>
      existsSync(resolve(root, modules, name, "page.tsx")),
    ),
  )
  const contracts = createRequire(resolve(root, "frontend/packages/stdb/package.json"))
  const descriptors: { operations: Operation[] } = contracts("@lumiere/contracts/application-operations.json")
  const { AGENT_CAPABILITIES: agents }: { AGENT_CAPABILITIES: Capability[] } = contracts(
    "@lumiere/contracts/generated/agent-capability-registry",
  )
  const workflow = (file: string) =>
    readFileSync(resolve(root, "spacetimedb/src/workflow", file + ".rs"), "utf8")
  const snapshots = readModels(functionBody(workflow("subject_snapshot"), "load_subject_row"))
  const runtime = workflow("runtime")
  const start = functionBody(
    runtime,
    runtime.includes("fn scoped_workflow_subject(") ? "scoped_workflow_subject" : "validate_subject_id_fk",
  )
  const starts = readModels(start)
  if (start.includes("load_subject_row(")) for (const model of snapshots) starts.add(model)
  const subjects = subjectGaps(snapshots, starts)
  const files = readdirSync(resolve(root, "spacetimedb/src/workflow"), { recursive: true, encoding: "utf8" })
  const entryPoints = files
    .filter((file) => file.endsWith(".rs") && file !== "delivery.rs")
    .map((file) => workflow(file.slice(0, -3)).split("#[cfg(test)]")[0])
    .join("\n")
  const history = readFileSync(resolve(root, "crates/stdb-client/src/chat_history.rs"), "utf8")
  const registry = readFileSync(resolve(root, "ai-gateway/src/harness/skill_registry.rs"), "utf8")
  const manifests = [...registry.matchAll(/registry\.insert\(([a-z_]+::[a-z_]+)\(\)\);/g)].map(
    (match) => match[1],
  )

  const auditedOperations = auditOperations(descriptors.operations)
  const triggerSources = ["runtime", "runtime/automatic"]
  const runtimeTriggers = recordTriggerReferences(triggerSources.map(workflow).join("\n"))
  const subscribe = auditEvidence(
    root,
    runtimeTriggers.length ? "unknown" : "missing",
    runtimeTriggers,
    triggerSources.map((file) => "spacetimedb/src/workflow/" + file + ".rs"),
    [],
  )
  const hooks = readFileSync(resolve(root, subscriptionHooks), "utf8")
  const surfaces = PRODUCT_SURFACES.filter((surface) =>
    isWorkspaceSurfaceVisible("finance-alpha", surface.id),
  ).map((surface) => {
    const actions = ASSISTANT_CAPABILITIES.filter((action) => action.module === surface.id)
    const review = actions.filter((a) => a.kind === "prepare_workflow")
    const models = [
      ...new Set(review.map((a) => a.entityType).filter((value): value is string => Boolean(value))),
    ]
    const executable = models.filter((model) => snapshots.has(model) && starts.has(model))
    const mismatches = models.filter((model) => subjects.includes(model))
    const binding = (kind: "open_record" | "open_form") =>
      actions.filter((action) => action.kind === kind).map((a) => a.key)
    const native = (keys: string[]) =>
      auditEvidence(
        root,
        keys.length ? "partial" : "missing",
        keys,
        [assistant + ".ts"],
        [assistant + ".test.ts"],
      )
    const navigation = assistantSurfaceNavigationKey(surface.id)
    const href = assistantActionHref({
      version: 1,
      kind: "navigate",
      capabilityKey: navigation,
      scope: { actorId: "audit", organizationId: "1", companyId: "1" },
    })
    const proof = {
      read: native(binding("open_record")),
      draft: native(binding("open_form")),
      execute: auditEvidence(
        root,
        executable.length ? "partial" : "missing",
        executable,
        [
          assistant + ".ts",
          "spacetimedb/src/workflow/subject_snapshot.rs",
          "spacetimedb/src/workflow/runtime.rs",
        ],
        [assistant + ".test.ts", "spacetimedb/tests/workflow/subject_snapshot_test.rs"],
      ),
      render: auditEvidence(
        root,
        "supported",
        href && href === surface.href ? [navigation] : [],
        [assistant + ".ts", ...(surface.href ? [modules + surface.href + "/page.tsx"] : [])],
        [assistant + ".test.ts"],
      ),
      subscribe,
      ...(surface.href
        ? moduleWiring(root, surface.href.slice(1), hooks)
        : {
            listen: auditEvidence(root, "unknown", [], [], []),
            offline: auditEvidence(root, "unknown", [], [], []),
            simulate: auditEvidence(root, "unknown", [], [], []),
          }),
    }
    return {
      id: surface.id,
      route: surface.href,
      owner: surface.owner,
      role: surface.requiredRole,
      permission: surface.requiredCapability,
      evidence: surface.minimumEvidence,
      proof,
      read: proof.read.status,
      draft: proof.draft.status,
      execute: proof.execute.status,
      subscribe: proof.subscribe.status,
      listen: proof.listen.status,
      simulate: proof.simulate.status,
      render: proof.render.status,
      offline: proof.offline.status,
      actions: actions.map(({ key, kind, entityType, permission }) => ({
        key,
        kind,
        entityType,
        permission,
      })),
      executable,
      mismatches,
    }
  })
  return {
    surfaces,
    warnings: [
      ...(runtimeTriggers.length
        ? ["Classify workflow record triggers by source, target and replay test."]
        : []),
      ...[
        ...new Set(surfaces.flatMap((row) => Object.values(row.proof).flatMap((proof) => proof.absent))),
      ].map((file) => "Missing evidence file " + file),
      ...subjects.map((model) => model + " has a snapshot but cannot start."),
      ...adapterWarnings(workflow("simulation"), entryPoints, history),
    ],
    staticManifestFactories: manifests,
    operations: auditedOperations,
    agentCapabilities: agents.map(({ capability_key, resource, risk, requires_confirmation }) => ({
      capability_key,
      resource,
      risk,
      requires_confirmation,
    })),
    workflow: { snapshots: [...snapshots], starts: [...starts], missingStart: subjects },
  }
}
