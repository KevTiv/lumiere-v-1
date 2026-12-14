/** Static audit only. Neither this inventory nor a client descriptor grants access. */
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { ASSISTANT_CAPABILITIES } from "../../packages/query-hooks/src/assistant-actions"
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
  reports: ["create_scheduled_report"],
  documents: ["save_knowledge_guide"],
  "ai-skills": ["create_ai_skill", "create_ai_skill_version"],
  "ai-assistant": ["create_ai_chat_session", "append_ai_chat_message"],
}

// These are worker/internal adapters. They must never become session tools implicitly.
const internal = [
  "enqueue_job",
  "complete_queue_job",
  "record_workflow_outbox_result",
  "run_owner_report_schedule",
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

export function automationCoverage(root: string) {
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
  const files = readdirSync(resolve(root, "spacetimedb/src/workflow"), { recursive: true })
  const entryPoints = files
    .filter((file) => file.endsWith(".rs") && file !== "delivery.rs")
    .map((file) => workflow(file.slice(0, -3)).split("#[cfg(test)]")[0])
    .join("\n")
  const history = readFileSync(resolve(root, "crates/stdb-client/src/chat_history.rs"), "utf8")
  const registry = readFileSync(resolve(root, "ai-gateway/src/harness/skill_registry.rs"), "utf8")
  const manifests = [...registry.matchAll(/registry\.insert\(([a-z_]+::[a-z_]+)\(\)\);/g)].map(
    (match) => match[1],
  )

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
    return {
      id: surface.id,
      route: surface.href,
      owner: surface.owner,
      role: surface.requiredRole,
      permission: surface.requiredCapability,
      evidence: surface.minimumEvidence,
      read: actions.some((a) => a.kind === "open_record") ? "partial" : "missing",
      draft: actions.some((a) => a.kind === "open_form") ? "partial" : "missing",
      execute: executable.length ? "partial" : "missing",
      subscribe: "missing",
      simulate: surface.id === "workflows" ? "supported" : "missing",
      render: actions.length ? "supported" : "missing",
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
      ...subjects.map((model) => model + " has a snapshot but cannot start."),
      ...adapterWarnings(workflow("simulation"), entryPoints, history),
    ],
    staticManifestFactories: manifests,
    operations: auditOperations(descriptors.operations),
    agentCapabilities: agents.map(({ capability_key, resource, risk, requires_confirmation }) => ({
      capability_key,
      resource,
      risk,
      requires_confirmation,
    })),
    workflow: { snapshots: [...snapshots], starts: [...starts], missingStart: subjects },
  }
}
