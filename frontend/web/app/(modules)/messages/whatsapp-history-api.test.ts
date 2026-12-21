import test from "node:test"
import assert from "node:assert/strict"
import { extractWhatsApp } from "./whatsapp-extract"
import {
  historyHref,
  importHistory,
  readApproved,
  resumeExpenseHistory,
  recordHistoryUse,
  verifyHistoryUse,
} from "./whatsapp-history-api"
import type { HistoryItem, HistoryModule } from "./whatsapp-history-types"

const scope = { actorId: "a".repeat(64), organizationId: "9007199254740993", companyId: "4" }
const message = {
  sender: "Manager",
  timestamp: "09/02/2026, 14:01",
  text: "Store: North, cash count RWF 10,000",
  occurrence: 1,
}
const item: HistoryItem = {
  ...scope,
  ...message,
  source: "North managers",
  id: "9007199254740995",
  status: "approved",
  revision: 3,
  appliedId: null,
  attachment: null,
  importedBy: "staff",
  reviewedBy: "manager",
  importedAt: "",
  reason: "checked",
  proposal: { ...extractWhatsApp(message, "DMY", []), module: "calendar" },
}

test("all approved destinations use only an opaque local reference", () => {
  const links: Record<HistoryModule, string> = {
    inventory: "/inventory?",
    purchasing: "/purchasing?",
    attendance: "/hr?",
    expense: "/expenses?",
    payment: "/accounting?",
    calendar: "/calendar?",
    task: "/calendar?tab=activities&",
    other: "",
    pos: "/pos?tab=admin&",
  }
  for (const module of Object.keys(links) as HistoryModule[]) {
    const row = { ...item, proposal: { ...item.proposal, module } }
    assert.equal(
      historyHref(row),
      !links[module]
        ? ""
        : links[module] + (module === "pos" ? "cashReportMessageId=history-" : "whatsappHistory=") + item.id,
    )
    assert.equal(historyHref({ ...row, status: "pending" }), "")
    assert.equal(historyHref({ ...row, status: "applied" }), "")
  }
  assert.equal(historyHref({ ...item, id: "12&module=payment" }), "")
})

test("history verification and linking never echo the archive and require the current scope and revision", async (t) => {
  const calls: string[] = []
  let current = item
  const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/messaging/whatsapp/history")
    assert.equal(init.redirect, "error")
    const body = JSON.parse(String(init.body))
    calls.push(body.action)
    assert.equal(body.organizationId, scope.organizationId)
    assert.equal(body.id, item.id)
    assert.ok(!String(init.body).includes("Manager"))
    if (body.action === "apply") assert.equal(body.recordId, "9007199254740997")
    return Response.json(current)
  })
  await readApproved(scope, item.id, ["calendar"], 3)
  await verifyHistoryUse(item)
  await recordHistoryUse(item, 9007199254740997n)
  await assert.rejects(recordHistoryUse(item, "0"))
  assert.deepEqual(calls, ["handoff", "verify", "apply"])
  for (const update of [
    { actorId: "other" },
    { companyId: "8" },
    { revision: 4 },
    { status: "rejected" as const },
  ]) {
    current = { ...item, ...update }
    await assert.rejects(readApproved(scope, item.id, ["calendar"], 3))
  }
  current = item
  await assert.rejects(readApproved(scope, item.id, ["task"]))
  assert.equal(mock.mock.callCount(), 8)
})

test("server conflicts propagate to callers without retrying imports", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 409 }))
  await assert.rejects(
    importHistory(scope, {
      source: "chat",
      authorized: true,
      order: "DMY",
      messages: [{ ...message, proposal: item.proposal }],
    }),
    { status: 409 },
  )
  assert.equal(mock.mock.callCount(), 1)
})

test("an interrupted expense renews its own draft or reacquires only the same approved revision", async (t) => {
  const expense = { ...item, proposal: { ...item.proposal, module: "expense" } }
  let expired = false
  const calls: string[] = []
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { action, revision } = JSON.parse(String(init.body))
    calls.push(action + (revision ?? ""))
    return expired && action === "verify" ? new Response(null, { status: 409 }) : Response.json(expense)
  })
  await resumeExpenseHistory(scope, item.id, 3)
  assert.deepEqual(calls.splice(0), ["handoff", "verify3"])
  expired = true
  await resumeExpenseHistory(scope, item.id, 3)
  assert.deepEqual(calls.splice(0), ["handoff", "verify3", "handoff3"])
  await assert.rejects(resumeExpenseHistory(scope, item.id, 2))
  assert.deepEqual(calls, ["handoff"])
})
