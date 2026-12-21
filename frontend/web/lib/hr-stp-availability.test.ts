import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { requestedOrderReducer } from "@lumiere/query-hooks/action-draft-intent"
import { resolveAssistantActionRequest } from "@lumiere/query-hooks/assistant-actions"
import { useCreateHrIntegrationIntent } from "@lumiere/query-hooks/hooks/hr/integration"
import { useConfirmPayslip, useCreatePayrollExportIntent, usePostPayslip } from "@lumiere/query-hooks/hooks/hr/payroll"
import { HR_STP_PROVIDER_UNAVAILABLE } from "@lumiere/query-hooks/hooks/hr-stp-availability"

import { toCreateHrIntegrationIntentParams } from "./hr-coverage-create-params"
import { matchingActions, reviewIntent } from "./reviewed-action-intent"
import { reviewedActionsFor } from "./reviewed-module-actions"

const intent = { idempotencyKey: "payroll-42", payslipId: 42, payload: "{}" }

test("payroll forms reject STP and preserve partner payroll integration", () => {
  for (const kind of ["stp", "STP", "  sTp\t"]) {
    assert.equal(toCreateHrIntegrationIntentParams({ ...intent, intentKind: kind }), null)
    assert.equal(toCreateHrIntegrationIntentParams({ ...intent, intent_kind: kind }), null)
  }
  const partner = toCreateHrIntegrationIntentParams({ ...intent, intentKind: "partner_payroll" })
  assert.equal(partner?.intentKind, "partner_payroll")
  assert.equal(partner?.payslipId, 42n)
})

test("a synthetic payroll cycle approves, prepares an export and posts while rejecting repeat STP attempts", async t => {
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  const scope = { organizationId: 7, companyId: 11 }
  const payslip = { ...scope, id: 42, state: "Draft", accountMoveId: null as number | null }
  const writes: string[] = []
  const fetch = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === "/api/query/payslips") return Response.json({ data: [payslip] })
    if (path === "/api/query/account-moves") {
      return Response.json({ data: payslip.accountMoveId ? [{ ...scope, id: payslip.accountMoveId }] : [] })
    }
    writes.push(path)
    assert.equal(init?.method, "POST")
    assert.equal(JSON.parse(String(init?.body)).payslipId, 42)
    if (path === "/api/operations/erp.confirm_payslip") {
      payslip.state = "Verify"
      throw new Error("Lost confirmation response")
    }
    assert.equal(payslip.state, "Verify")
    if (path === "/api/operations/erp.post_payslip") {
      payslip.state = "Done"
      payslip.accountMoveId = 99
    }
    return Response.json({ ok: true })
  })
  const client = new QueryClient()
  function usePayroll() {
    return {
      approve: useConfirmPayslip(7n, 11n).mutateAsync,
      submit: useCreateHrIntegrationIntent(7n, 11n).mutateAsync,
      prepareExport: useCreatePayrollExportIntent(7n, 11n).mutateAsync,
      post: usePostPayslip(7n, 11n).mutateAsync,
    }
  }
  let payroll!: ReturnType<typeof usePayroll>
  function Payroll() {
    payroll = usePayroll()
    return null
  }
  try {
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Payroll)))
    const approval = await payroll.approve({ payslipId: 42, grossWage: 5500, netWage: 5500 })
    assert.equal(approval.kind, "converged")
    assert.equal(approval.dispatch, "ambiguous")
    assert.deepEqual(approval.ref, { resource: "payslips", id: "42" })
    const before = fetch.mock.callCount()
    for (const intentKind of ["stp", " STP ", "stp"]) {
      await assert.rejects(payroll.submit({ ...intent, intentKind }), { message: HR_STP_PROVIDER_UNAVAILABLE })
    }
    assert.equal(fetch.mock.callCount(), before)
    await payroll.prepareExport(intent)
    const posting = {
      payslipId: 42, journalId: 3, expenseAccountId: 5, payableAccountId: 6,
      accountingDate: new Date("2026-02-28T00:00:00Z"),
    }
    const posted = await payroll.post(posting)
    assert.equal(posted.kind, "converged")
    assert.equal(posted.dispatch, "acknowledged")
    assert.deepEqual(posted.ref, { resource: "account-moves", id: "99" })
    assert.equal((await payroll.post(posting)).kind, "already-applied")
    assert.deepEqual(writes, [
      "/api/operations/erp.confirm_payslip",
      "/api/operations/erp.create_payroll_export_intent",
      "/api/operations/erp.post_payslip",
    ])
  } finally {
    client.clear()
  }
})

test("STP stays unavailable to chat even with all HR grants", () => {
  const context = {
    scope: { actorId: "payroll-approver", organizationId: "7", companyId: "11" },
    module: "hr", allowedModules: ["hr"],
  }
  const choices = reviewedActionsFor({ ...context, allows: () => true })
  assert.equal(reviewIntent("/review Submit leave request #42", choices)?.request?.record, "42")
  for (const label of ["STP", "Single Touch Payroll", "create_hr_integration_intent"]) {
    assert.deepEqual(matchingActions(choices, label), [])
    assert.equal(reviewIntent(`/review ${label} #42`, choices)?.request, undefined)
    for (const message of [`Submit ${label} #42`, `@create ${label} #42`]) {
      assert.equal(reviewIntent(message, choices)?.request, undefined)
      assert.notEqual(resolveAssistantActionRequest(message, context).kind, "action")
      assert.equal(requestedOrderReducer(message), undefined)
    }
  }
})
