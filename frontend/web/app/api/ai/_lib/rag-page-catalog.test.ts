import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { z } from "zod"

import type { QueryResourceState } from "@lumiere/api-client"
import * as uiContext from "@lumiere/erp-shared/ai-ui-context"
import * as chatAttachments from "@lumiere/erp-shared/ai-chat-attachments"
import * as assistantActions from "@lumiere/query-hooks/assistant-actions"
import type { ApiSession } from "@/lib/api-session"
import { chatReadPlan } from "../../../../lib/assistant-read-plan"
import { plannerScope } from "../../../../lib/chat-planner-scope"
import { sessionPermissionCheck } from "../../../../lib/session-permissions"
import { canReadAssistantSurface } from "../../../../lib/assistant-draft-permissions"
import * as agentSelection from "../rag/agent-selection"
import * as guideReferences from "./guide-references"
import * as historyReferences from "./history-references"
import * as importTaskReferences from "./import-task-references"
import { positiveInteger } from "./positive-integer"
import * as uiActions from "./rag-ui-actions"

function loadModule<T>(
  file: string,
  dependencies: Record<string, unknown>,
  globals: Record<string, unknown> = {},
): T {
  const compiled = ts.transpileModule(
    readFileSync(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  const module = { exports: {} as T }
  runInNewContext(compiled, {
    ...globals,
    module,
    exports: module.exports,
    TextEncoder,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency ${name}`)
      return dependencies[name]
    },
  })
  return module.exports
}

const actor = "a".repeat(64)
const session: ApiSession = {
  stdbToken: "test-session",
  identityHex: actor,
  organizationId: 7,
  opts: { token: "test-session" },
  fieldAccess: {
    identityHex: actor,
    organizationId: 7,
    roleId: 2,
    roleName: "sales-reader",
    isSuperuser: false,
    rolePermissions: ["module:sales:read", "dashboard_widget:read", "personal_page:write"],
    fieldPermissions: [],
  },
}
const params = {
  session,
  orgId: 7,
  companyId: 12,
  uiContext: { module: "sales", active_tab: "orders" },
}
const baseRow = {
  id: "42",
  organizationId: "7",
  companyId: "12",
  isActive: true,
  name: "Orders by status",
}
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

test("company add-ons require delegated access without a pack lookup", async () => {
  const permissions = new Set<string>()
  const { serverAssistantPacks } = loadModule<typeof import("@/lib/server-assistant-packs")>(
    "../../../../lib/server-assistant-packs.ts",
    {
      "server-only": {},
      "@/lib/session-permissions": {
        sessionAllowsPermission: (_session: ApiSession, resource: string, action: string) =>
          permissions.has(`${resource}:${action}`),
      },
    },
  )
  const packs = () => plain(serverAssistantPacks(session, 12))
  permissions.add("module:inventory:read")
  assert.deepEqual(packs(), { farmOperations: false, distributor: false })
  permissions.add("sale_order:read")
  assert.deepEqual(packs(), { farmOperations: false, distributor: true })
  permissions.add("farm_batch:read")
  assert.deepEqual(packs(), { farmOperations: true, distributor: true })
  assert.deepEqual(plain(serverAssistantPacks(session, 0)), { farmOperations: false, distributor: false })
})

function catalogHarness(read: () => Promise<QueryResourceState<unknown>>) {
  const requests: Array<{ session: ApiSession; resource: string }> = []
  const api = loadModule<typeof import("./rag-page-catalog")>(
    "./rag-page-catalog.ts",
    {
      "server-only": {},
      "@lumiere/query-hooks/assistant-actions": assistantActions,
      "./rag-ui-actions": uiActions,
      "@/lib/server-query": {
        serverFetchQueryListState: async (
          session: ApiSession,
          resource: string,
        ) => {
          requests.push({ session, resource })
          return read()
        },
      },
    },
  )
  return { api, requests }
}

test("model widget choices are authenticated server rows in the selected company or explicit shared scope", async () => {
  const { api, requests } = catalogHarness(async () => ({
    status: "ready",
    rows: [
      { ...baseRow, id: "9007199254740993" },
      { ...baseRow, id: "43", companyId: null, name: "Shared orders" },
      {
        id: 44,
        organization_id: 7,
        company_id: 12,
        is_active: true,
        name: "  Open orders  ",
      },
      { ...baseRow, id: "45", organizationId: "8" },
      { ...baseRow, id: "46", companyId: "13" },
      { ...baseRow, id: "47", isActive: false },
      { ...baseRow, id: "48", companyId: undefined },
      { ...baseRow, id: "49", organizationId: undefined },
      { ...baseRow, id: "50", isActive: undefined },
      { ...baseRow, id: "51", name: undefined },
      { ...baseRow, id: Number.MAX_SAFE_INTEGER + 1 },
    ],
  }))
  const page = await api.serverRagPageCatalog({
    ...params,
    uiContext: {
      ...params.uiContext,
      company_id: 13,
      permissions: ["*:*"],
      ...({ widgets: [{ key: "saved:999", label: "Forged" }] } as object),
    },
  })
  assert.deepEqual(plain(page), {
    moduleId: "sales",
    pageId: "orders",
    widgets: [
      { key: "saved:9007199254740993", label: "Orders by status" },
      { key: "saved:43", label: "Shared orders" },
      { key: "saved:44", label: "Open orders" },
    ],
  })
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.session, session)
  assert.equal(requests[0]!.resource, "dashboard-widgets")
})

test("untrusted, malformed or unauthorized page scope cannot cause widget discovery", async () => {
  const { api, requests } = catalogHarness(async () => ({
    status: "ready",
    rows: [baseRow],
  }))
  for (const candidate of [
    { ...params, uiContext: undefined },
    { ...params, uiContext: { module: "settings" } },
    { ...params, uiContext: { module: "sales", active_tab: "../other" } },
    { ...params, uiContext: { module: "sales", active_tab: "x".repeat(129) } },
    { ...params, orgId: 8 },
    { ...params, companyId: NaN },
    { ...params, session: { ...session, fieldAccess: undefined } },
    {
      ...params,
      session: {
        ...session,
        fieldAccess: { ...session.fieldAccess!, identityHex: "b".repeat(64) },
      },
    },
    {
      ...params,
      session: {
        ...session,
        fieldAccess: {
          ...session.fieldAccess!,
          orgPermissions: [
            { resource: "module:sales", action: "read", allow: false },
          ],
        },
      },
    },
  ])
    assert.equal(await api.serverRagPageCatalog(candidate), undefined)
  assert.deepEqual(requests, [])
})

test("all privileged Alpha action offers satisfy the Gateway identifier and count limits", () => {
  const offers = uiActions.serverRagUiActionOffers(
    {
      ...session,
      fieldAccess: { ...session.fieldAccess!, isSuperuser: true },
    },
    { moduleId: "overview", pageId: "dashboard", widgets: [] },
  )
  const keys = offers.map((offer) => offer.capability_key)
  const identifier = /^[a-z][a-z0-9_.]{0,159}$/

  assert.ok(offers.length <= 128)
  assert.equal(new Set(keys).size, keys.length)
  for (const offer of offers) {
    assert.match(offer.capability_key, identifier)
    if (offer.entity_type) assert.match(offer.entity_type, identifier)
  }
  assert.ok(keys.includes("accounting.overdue_invoices.navigate"))
  assert.ok(keys.includes("accounting.draft_bills.navigate"))
  assert.ok(keys.includes("warehouse.low_stock.navigate"))
  assert.ok(keys.includes("overview.widget.add"))
})

test("empty, denied and unavailable saved-widget reads preserve bare edit and add actions", async () => {
  const reads: Array<() => Promise<QueryResourceState<unknown>>> = [
    async () => ({ status: "empty", rows: [] }),
    async () => ({ status: "denied", rows: [], message: "Forbidden" }),
    async () => ({ status: "unavailable", rows: [], message: "Offline" }),
    async () => {
      throw new Error("Read failed")
    },
  ]
  for (const read of reads) {
    const { api } = catalogHarness(read)
    const page = await api.serverRagPageCatalog({
      ...params,
      uiContext: { module: "sales" },
    })
    assert.deepEqual(plain(page), {
      moduleId: "sales",
      pageId: "dashboard",
      widgets: [],
    })
    const offers = uiActions
      .serverRagUiActionOffers(session, page)
      .filter((offer) => ["edit_page", "add_widget"].includes(offer.kind))
    assert.deepEqual(
      offers.map((offer) => offer.kind),
      ["edit_page", "add_widget"],
    )
    assert.ok(offers.every((offer) => offer.widgets === undefined))
  }
})

test("server choices are bounded, deduplicated and do not contain malformed IDs or labels", async () => {
  const { api } = catalogHarness(async () => ({
    status: "ready",
    rows: [
      { ...baseRow, id: "01" },
      { ...baseRow, id: "0" },
      { ...baseRow, id: "18446744073709551616" },
      { ...baseRow, id: "43", name: "Control\ncharacter" },
      { ...baseRow, id: "43", name: "Control\u0085character" },
      { ...baseRow, id: "44", name: "x".repeat(121) },
      { ...baseRow, id: "45", name: " " },
      baseRow,
      baseRow,
      ...Array.from({ length: 80 }, (_, index) => ({
        ...baseRow,
        id: String(100 + index),
      })),
    ],
  }))
  const page = (await api.serverRagPageCatalog(params))!
  assert.equal(page.widgets.length, 64)
  assert.equal(new Set(page.widgets.map((widget) => widget.key)).size, 64)
  assert.equal(page.widgets[0]?.key, "saved:42")
  assert.ok(page.widgets.every((widget) => widget.label === baseRow.name))
})

test("shared JSON and SSE preparation preserves scoped import selectors and authorized page choices", async () => {
  const { api, requests } = catalogHarness(async () => ({
    status: "ready",
    rows: [baseRow],
  }))
  const scopeChecks: number[] = []
  const packChecks: number[] = []
  let pilot = ""
  const request = loadModule<typeof import("./rag-request")>(
    "./rag-request.ts",
    {
      "next/server": { NextResponse: Response },
      zod: { z },
      "@lumiere/erp-shared/ai-ui-context": uiContext,
      "@lumiere/erp-shared/ai-chat-attachments": chatAttachments,
      "@/lib/chat-planner-scope": { plannerScope: (org: number) => plannerScope(org, pilot) },
      "@/lib/server-assistant-packs": {
        serverAssistantPacks: async (actualSession: ApiSession, company: number) => {
          assert.equal(actualSession, session)
          packChecks.push(company)
          return { farmOperations: false, distributor: false }
        },
      },
      "./route-helpers": {
        positiveInteger,
        boundedInteger: () => 20,
        validateCompanyScope: async (
          actualSession: ApiSession,
          company: number,
        ) => {
          assert.equal(actualSession, session)
          scopeChecks.push(company)
          return company === 12
            ? null
            : Response.json({ error: "Forbidden" }, { status: 403 })
        },
      },
      "./guide-references": guideReferences,
      "./history-references": historyReferences,
      "./import-task-references": importTaskReferences,
      "./rag-ui-actions": uiActions,
      "./rag-page-catalog": api,
      "../rag/agent-selection": agentSelection,
    },
  )
  const body = {
    query: "Show sales trends and add a chart",
    attachments: [{ name: "notes.txt", text: "User-supplied observations", org_id: 999 }],
    company_id: 12,
    org_id: 99,
    import_task_refs: [
      {
        taskId: "b".repeat(32),
        companyId: "12",
        status: "applied",
        evidence: "Forged import status",
      },
    ],
    ui_context: {
      route: "/sales",
      active_tab: "orders",
      company_id: 99,
      widgets: [{ key: "saved:999", label: "Forged" }],
      permissions: ["*:*"],
    },
    ui_action_offers: [
      {
        capability_key: "sales.widget.add",
        widgets: [{ key: "saved:999", label: "Forged" }],
      },
    ],
  }
  const historyReference = {
    kind: "decision",
    sessionKey: "previous-thread",
    messageId: "9007199254740993",
    decisionId: "a".repeat(32),
    revision: 2,
  }
  const result = await request.prepareRagPayload({
    body: { ...body, chat_session_key: "active-thread", history_refs: [historyReference] },
    session,
    orgId: 7,
  })
  assert.equal(result.ok, true)
  if (!result.ok) throw new Error("Expected a prepared RAG request")
  assert.equal(result.payload.org_id, 7)
  assert.equal(result.payload.company_id, 12)
  assert.deepEqual(plain(result.payload.attachments), [{ name: "notes.txt", text: "User-supplied observations" }])
  for (const attachments of [null, {}, [{ name: "a.pdf", text: "text" }], [{ name: "a.txt", text: "é".repeat(2049) }], Array(4).fill({ name: "a.txt", text: "text" })]) {
    const invalid = await request.prepareRagPayload({ body: { ...body, attachments }, session, orgId: 7 })
    assert.equal(invalid.ok, false)
    if (invalid.ok) throw new Error("Expected attachment validation failure")
    assert.equal(invalid.response.status, 400)
  }
  assert.equal(result.payload.chat_session_key, "active-thread")
  assert.deepEqual(plain(result.payload.history_refs), [historyReference])
  assert.deepEqual(plain(result.payload.import_task_refs), [
    { taskId: "b".repeat(32), companyId: "12" },
  ])
  assert.deepEqual(
    plain(
      result.payload.ui_action_offers.find(
        (offer) => offer.capability_key === "sales.widget.add",
      )?.widgets,
    ),
    [{ key: "saved:42", label: "Orders by status" }],
  )
  assert.ok(!JSON.stringify(result.payload.ui_context).includes("saved:999"))
  const crossCompanyImport = await request.prepareRagPayload({
    body: {
      ...body,
      import_task_refs: [{ taskId: "b".repeat(32), companyId: "13" }],
    },
    session,
    orgId: 7,
  })
  assert.equal(crossCompanyImport.ok, false)
  if (crossCompanyImport.ok) throw new Error("Expected an invalid import scope")
  assert.equal(crossCompanyImport.response.status, 400)
  const rejected = await request.prepareRagPayload({
    body: {
      ...body,
      company_id: 13,
      import_task_refs: [{ taskId: "b".repeat(32), companyId: "13" }],
    },
    session,
    orgId: 7,
  })
  assert.equal(rejected.ok, false)
  if (rejected.ok) throw new Error("Expected company authorization to fail")
  assert.equal(rejected.response.status, 403)
  assert.deepEqual(scopeChecks, [12, 13])
  assert.deepEqual(packChecks, [12])
  assert.equal(requests.length, 1)

  const oversized = await request.prepareRagPayload({
    body: { ...body, query: "é".repeat(4097) },
    session,
    orgId: 7,
  })
  assert.ok(!oversized.ok)
  assert.equal(oversized.response.status, 413)
  assert.equal((await oversized.response.json()).code, "ai_chat_input_too_large")
  assert.deepEqual(scopeChecks, [12, 13])

  const spreadsheetSelection = {
    documentId: "9007199254740993",
    versionId: "15",
    current: false,
    checksum: "a".repeat(64),
    sheetName: "CSV",
    firstRow: 2,
    lastRow: 3,
    firstColumn: 1,
    lastColumn: 1,
    delimiter: ";",
    encoding: "windows-1252",
    headerRow: 1,
  }
  const spreadsheetBody = {
    ...body,
    attachments: undefined,
    query: "Check the selected spreadsheet cells for issues.",
    spreadsheet_selection: spreadsheetSelection,
  }
  const prepared = await request.prepareRagPayload({
    body: spreadsheetBody,
    session,
    orgId: 7,
  })
  assert.ok(prepared.ok)
  assert.deepEqual(
    plain(prepared.payload.spreadsheet_selection),
    spreadsheetSelection,
  )
  assert.deepEqual(plain(prepared.payload.ui_action_offers), [])
  assert.equal(prepared.payload.ui_context, undefined)
  assert.equal(prepared.payload.import_task_refs, undefined)
  assert.equal(prepared.payload.read_planner, undefined)
  assert.equal(requests.length, 1)

  for (const badBody of [
    { ...spreadsheetBody, attachments: body.attachments },
    { ...spreadsheetBody, query: "Create a product." },
    {
      ...spreadsheetBody,
      spreadsheet_selection: { ...spreadsheetSelection, cells: [["forged"]] },
    },
    {
      ...spreadsheetBody,
      spreadsheet_selection: { ...spreadsheetSelection, lastRow: 250 },
    },
  ]) {
    const invalid = await request.prepareRagPayload({
      body: badBody,
      session,
      orgId: 7,
    })
    assert.equal(invalid.ok, false)
    if (invalid.ok) throw new Error("Expected an invalid spreadsheet selection")
    assert.equal(invalid.response.status, 400)
  }
  assert.ok(request.chatLocale.safeParse("rw-x-fr").success)
  assert.ok(request.chatLocale.safeParse("rw-x-en").success)
  assert.ok(!request.chatLocale.safeParse("rw-x-extra").success)
  const direct = (read_planner: boolean) => request.prepareRagPayload({
    body: { query: "Montre la facture #42", locale: "fr", companyId: 12, read_planner },
    session, orgId: 7,
  })
  const disabled = await direct(true)
  assert.ok(disabled.ok)
  assert.equal(disabled.payload.read_planner, undefined)
  pilot = "7:12"
  const enabled = await direct(false)
  assert.ok(enabled.ok)
  assert.equal(enabled.payload.read_planner, true)
  const withFile = await request.prepareRagPayload({ body, session, orgId: 7 })
  assert.ok(withFile.ok)
  assert.equal(withFile.payload.read_planner, undefined)
})

test("cash review offers are server-owned, company scoped and filtered by the current session", async () => {
  const calls: { path: string; headers: Record<string,string>; body: Record<string,unknown> }[] = []
  const current = { ...session, fieldAccess: { ...session.fieldAccess!, rolePermissions: ["module:accounting:read"] } }
  const offer = {plan:"handoff",skill:"finance_report_review",estimate:{agent_id:5,estimated_units:"17",currency:"USD",prices:["1.2","3.4"]}}
  const api = loadModule<typeof import("../rag/plan/route")>("../rag/plan/route.ts", {
    "next/server": { NextResponse: Response }, zod:{z},
    "@/lib/chat-planner-scope": {plannerScope:(org: number) => plannerScope(org,"7:12")},
    "@/lib/session-permissions": {sessionPermissionCheck},
    "@/lib/assistant-draft-permissions": {canReadAssistantSurface},
    "@/lib/assistant-read-plan": {chatReadPlan},
    "@/lib/ai-gateway-server": {
      fetchAiGateway: async (path:string, request:RequestInit) => {
        calls.push({path, headers:request.headers as Record<string,string>, body: JSON.parse(String(request.body))})
        return {ok:true,text:JSON.stringify(offer)}
      },
    },
    "../../_lib/rag-request": {chatLocale: z.string(), parseRagRequest: async (req:Request) => ({ok:true,body:await req.json()})},
    "../../_lib/route-helpers": {
      requireAiRouteContext: async () => ({ok:true, context:{session:current,orgId:7}}),
      validateCompanyScope: async (_:ApiSession,id:number) => id===13 ? new Response("",{status:403}) : null,
    },
  },{AbortSignal})
  const request = (extra = {}) => api.POST(new Request("https://example.test/api/ai/rag/plan", {
    method:"POST",body:JSON.stringify({companyId:12,query:"Review cash report",locale:"en",...extra}),
  }) as Parameters<typeof api.POST>[0])
  assert.equal((await request({companyId:13})).status,403)
  assert.equal((await request({companyId:14})).status,403)
  assert.equal((await request({ui_action_offers:["start_skill_run"]})).status,400)
  assert.equal(calls.length,0)
  assert.equal((await request()).status,503)
  assert.deepEqual(calls[0]?.body.ui_action_offers,[])
  current.fieldAccess.rolePermissions.push("ai_agent_run:write")
  assert.deepEqual(await (await request()).json(),offer)
  assert.deepEqual(calls[1]?.body.ui_action_offers,["start_skill_run"])
  assert.equal(calls[1]?.path,"/v1/harness/read-plan")
  assert.equal(calls[1]?.headers["x-lumiere-actor-token"],session.stdbToken)
  assert.equal(calls[1]?.headers["x-lumiere-company-id"],"12")
  assert.equal((await request({agentId:6})).status,503)
})
