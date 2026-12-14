import assert from "node:assert/strict"
import test from "node:test"

import { encodeIdentity, stdbParamsToJson } from "../stdb-params-json"
import {
  SESSION_OPERATION_DESCRIPTORS,
  SESSION_OPERATION_NAMES,
  type SessionOperationName,
} from "@lumiere/contracts/generated/operation-descriptors"
import { SESSION_OPERATION_IDS } from "../generated/browser-operation-ids"
import {
  STDB_BFF_REDUCERS,
  stdbBffCallUrl,
  stdbBffCommandPost,
} from "./stdb-http"

test("compact browser IDs and names match every pinned session descriptor", () => {
  assert.deepEqual(STDB_BFF_REDUCERS, SESSION_OPERATION_NAMES)
  assert.deepEqual(
    SESSION_OPERATION_IDS,
    Object.fromEntries(Object.entries(SESSION_OPERATION_DESCRIPTORS).map(
      ([name, descriptor]) => [name, descriptor.contractOperationId],
    )),
  )
  for (const name of SESSION_OPERATION_NAMES) {
    assert.equal(
      stdbBffCallUrl(name),
      `/api/operations/${encodeURIComponent(SESSION_OPERATION_DESCRIPTORS[name].contractOperationId)}`,
    )
  }
})

test("denied, unknown, and inherited object keys cannot produce an operation URL", () => {
  for (const name of [
    "apply_global_migrations",
    "claim_project_delivery",
    "record_project_delivery",
    "not_an_operation",
    "toString",
    "constructor",
    "__proto__",
  ]) {
    assert.throws(() => stdbBffCallUrl(name as SessionOperationName), /Unknown session operation/)
  }
})

test("operator commands carry company scope and leave organization and actor binding to the server", () => {
  const companyId = 9n
  const sessionId = 21n
  const requestId = "587aeb05-21a1-44b2-80d5-3d3f61fe3e90"
  const commands = [
    stdbBffCommandPost("cancel_approved_leave", { companyId, leaveId: 11n, reason: "Changed dates" }),
    stdbBffCommandPost("set_pos_cash_variance_limit", { companyId, configId: 1n, limit: 500 }),
    stdbBffCommandPost("request_pos_session_close", {
      companyId, sessionId, requestId, cashRegisterBalanceEndReal: 1500, varianceReason: "Recounted",
    }),
    stdbBffCommandPost("review_pos_session_close", {
      companyId, sessionId, requestId, approve: false, reviewReason: "Recount after shift handover",
    }),
  ]
  const bodies = commands.map(({ init }) => JSON.parse(String(init.body)))
  for (const body of bodies) {
    assert.equal(body.companyId, 9)
    assert.equal(Object.hasOwn(body, "organizationId"), false)
    assert.equal(Object.hasOwn(body, "actor"), false)
  }
  assert.equal(bodies[2].requestId, requestId)
  assert.equal(bodies[3].requestId, requestId)
  assert.equal(bodies[3].approve, false)
  assert.notEqual(commands[2]!.urlPath, commands[3]!.urlPath)
})

test("assign_ticket accepts and emits the SpacetimeDB identity wire shape", () => {
  const identity = "ab".repeat(32)
  const { init } = stdbBffCommandPost("assign_ticket", {
    ticketId: 42n,
    agentId: encodeIdentity(identity),
  })

  assert.deepEqual(JSON.parse(String(init.body)), {
    ticketId: 42,
    agentId: { __identity__: `0x${identity}` },
  })
})

test("unreconcile accounting command uses the immutable descriptor URL", () => {
  const { urlPath, init } = stdbBffCommandPost("unreconciled_account_bank_statement_line", {
    companyId: 3n,
    lineId: 7n,
    params: { moveIds: [11n, 13n], amountResidual: 42.5 },
  })

  assert.equal(
    urlPath,
    `/api/operations/${encodeURIComponent(SESSION_OPERATION_DESCRIPTORS.unreconciled_account_bank_statement_line.contractOperationId)}`,
  )
  assert.deepEqual(JSON.parse(String(init.body)), {
    companyId: 3,
    lineId: 7,
    params: { moveIds: [11, 13], amountResidual: 42.5 },
  })
})

test("AI run cancellation uses its released immutable ID and named company input", () => {
  const { urlPath, init } = stdbBffCommandPost("cancel_ai_agent_run", {
    companyId: 3n,
    runId: 7n,
    reason: "Cancelled from UI",
  })

  assert.equal(
    urlPath,
    `/api/operations/${encodeURIComponent(SESSION_OPERATION_DESCRIPTORS.cancel_ai_agent_run.contractOperationId)}`,
  )
  assert.deepEqual(JSON.parse(String(init.body)), {
    companyId: 3,
    runId: 7,
    reason: "Cancelled from UI",
  })
})

test("documents and workflow snapshot reducers use released named contracts", () => {
  const release = stdbBffCommandPost("release_document_legal_hold", {
    holdId: 17n,
    params: { metadata: { some: "case-17" } },
  })
  assert.equal(
    release.urlPath,
    `/api/operations/${encodeURIComponent(SESSION_OPERATION_DESCRIPTORS.release_document_legal_hold.contractOperationId)}`,
  )
  assert.deepEqual(JSON.parse(String(release.init.body)), {
    holdId: 17,
    params: { metadata: { some: "case-17" } },
  })

  const snapshot = stdbBffCommandPost("request_workflow_subject_snapshot", {
    companyId: 4n,
    params: {
      subjectModel: "sale_order",
      subjectId: 23n,
      workflowVersionId: 29n,
    },
  })
  assert.equal(
    snapshot.urlPath,
    `/api/operations/${encodeURIComponent(SESSION_OPERATION_DESCRIPTORS.request_workflow_subject_snapshot.contractOperationId)}`,
  )
  assert.deepEqual(JSON.parse(String(snapshot.init.body)), {
    companyId: 4,
    params: {
      subjectModel: "sale_order",
      subjectId: 23,
      workflowVersionId: 29,
    },
  })
})

test("statement import named command sends decimal row amounts inside SATS Some", () => {
  const { init } = stdbBffCommandPost("stage_bank_statement_import", {
    companyId: 2n, journalId: 3n, currencyId: 4n,
    params: stdbParamsToJson({
      idempotencyKey: "actual-reviewed-import", fileName: "bank.csv", openingBalance: 10,
      rows: [{ rowNumber: 2, amount: 125.5 }],
    }, "StageBankStatementImportParams"),
  })
  assert.deepEqual(JSON.parse(String(init.body)), {
    companyId: 2, journalId: 3, currencyId: 4,
    params: { idempotency_key: "actual-reviewed-import", file_name: { some: "bank.csv" }, opening_balance: 10,
      rows: [{ row_number: 2, amount: { some: 125.5 }, date: { none: [] }, reference: { none: [] }, description: { none: [] } }],
    },
  })
})
