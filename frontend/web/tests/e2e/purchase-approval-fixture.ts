import { request as playwrightRequest, type Browser, type Page } from "@playwright/test"

import { bootstrapFixtureAccountSession } from "./fixture-account"
import {
  callReducerBff,
  fetchAdminRoleId,
  fetchDefaultCompanyId,
  fetchSessionOrganizationId,
  type seedPurchaseOrderApprovalWorkflow,
  signIn,
  smokeName,
} from "./helpers"

const APPROVER_PASSWORD = "Password123$"

// Only the fixture owner may provision the second persona and retire the seeded rule.
// The order, the approval and the rejection all run in their respective browser sessions.
export async function provisionIndependentApprover(page: Page, browser: Browser) {
  const email = `${smokeName("approval-reviewer")}@example.test`
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100"
  const signup = await playwrightRequest.newContext({ baseURL })
  let identity: string
  try {
    identity = await bootstrapFixtureAccountSession(signup, email, APPROVER_PASSWORD)
  } finally {
    await signup.dispose()
  }

  const organizationId = await fetchSessionOrganizationId(page)
  const companyId = await fetchDefaultCompanyId(page)
  const adminRoleId = await fetchAdminRoleId(page)
  await callReducerBff(page, "add_org_member", [
    identity,
    organizationId,
    {
      role_name: "admin",
      company_id: companyId,
      job_title: null,
      department_id: null,
      employee_id: null,
      is_active: true,
      is_default: true,
      metadata: null,
    },
  ])
  await callReducerBff(page, "assign_role", [
    identity,
    adminRoleId,
    organizationId,
    { expires_at_micros: null, metadata: null },
  ])

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const approverPage = await context.newPage()
  await signIn(approverPage, email, APPROVER_PASSWORD)
  return { context, page: approverPage }
}

export async function retireApprovalFixture(
  page: Page,
  workflow: Awaited<ReturnType<typeof seedPurchaseOrderApprovalWorkflow>>,
) {
  const organizationId = await fetchSessionOrganizationId(page)
  if (workflow.organizationId !== organizationId) throw new Error("Approval fixture organization changed")
  await callReducerBff(page, "retire_workflow_version", [organizationId, workflow.versionId, workflow.revision])
}
