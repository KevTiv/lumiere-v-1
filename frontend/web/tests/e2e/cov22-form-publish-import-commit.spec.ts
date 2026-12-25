import { randomUUID } from "node:crypto"

import { expect, test, type Page, type Request } from "@playwright/test"

import {
  selectModuleTab,
  expectNoAppError,
  fetchSessionOrganizationId,
  gotoModule,
  openFormConfigLeadForm,
  scalarQueryId,
  signIn,
  smokeName,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"
import { provisionActor, withActor } from "./pretenant-support"
import { bootstrapSalesFixture } from "./sales-approval-fixture"

// COV-22 — see docs/plan/erp-cov22-form-publish-import-commit-status.md.
// Needs the first-org fixture personas (fixture.reader@example.test) and an HR seed
// with an employee and a payroll structure.
const PERSONA_PASSWORD = process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

type Row = Record<string, unknown>

async function queryRows(page: Page, resource: string): Promise<Row[]> {
  const response = await page.request.get(`/api/query/${resource}`)
  if (!response.ok()) throw new Error(`${resource} query failed: ${response.status()}`)
  return ((await response.json()) as { data?: Row[] }).data ?? []
}

async function formSnapshot(page: Page, organizationId: number) {
  const rows = (await queryRows(page, "form-configs")).filter(
    (row) =>
      scalarQueryId(row.organizationId ?? row.organization_id) === organizationId &&
      String(row.moduleId ?? row.module_id) === "crm" &&
      String(row.formId ?? row.form_id) === "new-lead",
  )
  if (rows.length > 1) throw new Error(`expected at most one crm/new-lead config, found ${rows.length}`)
  const row = rows[0]
  return row
    ? {
        id: scalarQueryId(row.id),
        isActive: (row.isActive ?? row.is_active) === true,
        configVersion: Number(row.configVersion ?? row.config_version),
      }
    : null
}

async function payslipImportSnapshot(page: Page, organizationId: number, name: string) {
  const slips = (await queryRows(page, "payslips")).filter(
    (row) => scalarQueryId(row.organizationId ?? row.organization_id) === organizationId && row.name === name,
  )
  const jobs = (await queryRows(page, "import-jobs")).filter(
    (row) =>
      scalarQueryId(row.organizationId ?? row.organization_id) === organizationId &&
      String(row.tableName ?? row.table_name) === "hr_payslip",
  )
  return { payslips: slips.length, jobs: jobs.length }
}

/** Re-post a captured operation request, optionally mutated. */
async function replay(page: Page, request: Request, mutate?: (body: Record<string, unknown>) => void) {
  const url = new URL(request.url())
  const body = JSON.parse(JSON.stringify(request.postDataJSON())) as Record<string, unknown>
  mutate?.(body)
  return page.request.post(`${url.pathname}${url.search}`, {
    headers: { "Content-Type": "application/json" },
    data: body,
  })
}

async function firstId(page: Page, resource: string): Promise<number> {
  const id = scalarQueryId((await queryRows(page, resource))[0]?.id)
  if (!id) throw new Error(`no ${resource} row in session`)
  return id
}

test.describe("COV-22 form publish and idempotent import commit", { tag: ["@cov22"] }, () => {
  test("publishes one form through the UI; a stale replay is rejected and a reader is denied", async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    // The registry action is only available before first publication. A shared
    // tenant can already have custom lead fields from a different spec or retry.
    const owner = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    try {
      const page = await owner.newPage()
      const { organizationId, companyId } = await bootstrapSalesFixture(page, smokeName("form-publish"))
      const reader = await provisionActor(page, "form-reader", [], companyId)
      await openFormConfigLeadForm(page)
      const push = page.getByTestId("form-config-push-registry")
      await expect(push).toBeEnabled({ timeout: 30_000 })
      expect(await formSnapshot(page, organizationId)).toBeNull()

      const [published] = await Promise.all([
        page.waitForResponse((res) => matchesOperationResponse(res, "publish_form_configuration"), {
          timeout: 60_000,
        }),
        push.click(),
      ])
      expect(published.ok()).toBe(true)

      await expect
        .poll(() => formSnapshot(page, organizationId))
        .toMatchObject({ isActive: true, configVersion: 1 })
      const accepted = await formSnapshot(page, organizationId)

      // A replay carrying a stale concurrency token is rejected and changes nothing.
      const stale = await replay(page, published.request(), (body) => {
        const params = body.params as Record<string, unknown> | undefined
        if (!params) throw new Error("publish request has no params")
        params.expected_updated_at_micros = { some: 1 }
      })
      expect(stale.status()).toBe(422)
      expect(await formSnapshot(page, organizationId)).toEqual(accepted)

      await withActor(browser, reader, async (readerPage) => {
        const denied = await replay(readerPage, published.request())
        expect(denied.status()).toBe(403)
        expect(await formSnapshot(page, organizationId)).toEqual(accepted)
      })
      await expectNoAppError(page)
    } finally {
      await owner.close()
    }
  })

  test("imports one payslip file through the UI; replaying the same file is rejected and a reader is denied", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000)
    await gotoModule(page, "/hr", "hr")
    await selectModuleTab(page, "hr", "payslips")
    await expect(page.getByTestId("module-workspace-hr-pay")).toHaveAttribute("aria-current", "page")
    const organizationId = await fetchSessionOrganizationId(page)
    const employeeId = await firstId(page, "employees")
    const structId = await firstId(page, "payroll-structures")
    const name = smokeName("cov22-payslip")
    const csv = `employee_id,struct_id,name,basic_wage\n${employeeId},${structId},${name},1234\n`

    const before = await payslipImportSnapshot(page, organizationId, name)
    await page.getByTestId("entity-action-csv-payslip").click()
    const modal = page.getByRole("dialog", { name: "Import payslips (CSV)", exact: true })
    await expect(modal).toBeVisible()
    await modal.locator('input[type="file"]').setInputFiles({
      name: `${name}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv),
    })
    const [imported] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === "/api/import/hr_payslip" && res.request().method() === "POST", {
        timeout: 60_000,
      }),
      modal.getByRole("button", { name: /^import$/i }).click(),
    ])
    expect(imported.ok(), await imported.text()).toBe(true)
    const receipt = await imported.json() as {
      jobId: string
      requestId: string
      recordsCompanyId: string
      records: { rowNumber: number; recordId: string }[]
    }
    expect(receipt).toMatchObject({ entity: "hr_payslip", status: "success", totalRows: 1, rowsImported: 1, errorRows: 0 })
    expect(receipt.requestId).toMatch(/^[a-f0-9]{32}$/)
    expect(receipt.jobId).toMatch(/^[1-9]\d*$/)

    await expect
      .poll(() => payslipImportSnapshot(page, organizationId, name))
      .toEqual({ payslips: before.payslips + 1, jobs: before.jobs + 1 })
    const accepted = await payslipImportSnapshot(page, organizationId, name)

    const payslip = (await queryRows(page, "payslips")).find(row => row.name === name)
    const company = String(imported.request().postDataJSON().params.companyId)
    expect(receipt.recordsCompanyId).toBe(company)
    expect(String(scalarQueryId(payslip?.companyId ?? payslip?.company_id))).toBe(company)
    expect(receipt.records).toEqual([{ rowNumber: 2, recordId: String(scalarQueryId(payslip?.id)) }])

    // Recovering the identical tracked request returns its original receipt.
    const replayed = await replay(page, imported.request())
    expect(replayed.ok(), await replayed.text()).toBe(true)
    expect(await replayed.json()).toMatchObject({
      jobId: receipt.jobId, requestId: receipt.requestId, status: "success",
      records: receipt.records, recordsCompanyId: company,
    })
    expect(await payslipImportSnapshot(page, organizationId, name)).toEqual(accepted)

    // A new submission of the same committed file is still rejected by hash.
    const duplicateFile = await replay(page, imported.request(), (body) => {
      body.requestId = randomUUID().replaceAll("-", "")
    })
    expect(duplicateFile.status()).toBe(422)
    expect(await payslipImportSnapshot(page, organizationId, name)).toEqual(accepted)

    const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    try {
      const readerPage = await readerContext.newPage()
      await signIn(readerPage, "fixture.reader@example.test", PERSONA_PASSWORD)
      const denied = await replay(readerPage, imported.request())
      expect(denied.status()).toBe(403)
      expect(await payslipImportSnapshot(page, organizationId, name)).toEqual(accepted)
    } finally {
      await readerContext.close()
    }
    // A fresh job page cannot rely on the import wizard’s in-memory response.
    await page.goto(`/settings/import-jobs/${receipt.jobId}`)
    await expect(page.getByTestId("guided-import-saved-records").getByRole("link")).toHaveAttribute(
      "href", `/hr?tab=payslips&filter=id%3A${receipt.records[0].recordId}`,
    )
    await expectNoAppError(page)
  })
})
