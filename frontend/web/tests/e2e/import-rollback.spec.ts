import { createHash } from "node:crypto"

import { expect, test, type Page } from "@playwright/test"

import {
  selectModuleTab,
  expectNoAppError,
  expectRecordAbsentFromQuery,
  fetchSessionOrganizationId,
  gotoModule,
  smokeName,
  scalarQueryId,
  scalarQueryString,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"

async function mockContactImportAssistantAi(
  page: Page,
  contactName: string,
  email: string,
  validationErrors: Array<{ row_index: number; field: string; message: string; severity: string }> = [],
) {
  await page.route("**/api/ai/import/analyze", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        target_entity: "contact",
        mappings: [
          { source_column: "name", target_field: "name", confidence: 1, required: true },
          { source_column: "email", target_field: "email", confidence: 1, required: false },
        ],
        unmapped_source_columns: [],
        unmapped_target_fields: [],
        metadata_suggestions: [],
        structure: {
          column_count: 2,
          sample_row_count: 1,
          duplicate_headers: [],
          empty_columns: [],
          delimiter_hint: ",",
        },
        safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
        warnings: [],
        bundle: null,
      }),
    })
  })

  await page.route("**/api/ai/import/preview", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        target_entity: "contact",
        rows: [{ name: validationErrors.length > 0 ? "" : contactName, email }],
        validation_errors: validationErrors,
        safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
        warnings: [],
      }),
    })
  })
}

function contactImportCsv(contactName: string, email: string) {
  return {
    name: "contacts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`name,email\n${contactName},${email}\n`),
  }
}

async function contactImportSnapshot(page: Page, organizationId: number, name: string, digest: string) {
  async function rows(resource: "contacts" | "import-jobs") {
    const response = await page.request.get(`/api/query/${resource}`)
    expect(response.ok(), `${resource} query returned ${response.status()}`).toBe(true)
    const result = await response.json() as { data: Record<string, unknown>[] }
    return result.data.filter((row) => scalarQueryId(row.organizationId ?? row.organization_id) === organizationId)
  }

  const [contacts, jobs] = await Promise.all([rows("contacts"), rows("import-jobs")])
  return {
    contactIds: contacts.filter((row) => row.name === name).map((row) => String(row.id)),
    jobs: jobs.filter((row) => {
      if ((row.tableName ?? row.table_name) !== "contact") return false
      try {
        return JSON.parse(scalarQueryString(row.metadata))?.sha256 === digest
      } catch {
        return false
      }
    }).map((row) => ({ id: String(row.id), status: row.status })),
  }
}

test.describe("Import rollback", { tag: ["@phase-4", "@import"] }, () => {
  test("imports contacts then rolls back via import assistant UI", async ({ page }) => {
    test.setTimeout(180_000)

    const contactName = smokeName("import-rollback")
    const email = `${contactName}@example.test`
    const csv = contactImportCsv(contactName, email)

    await mockContactImportAssistantAi(page, contactName, email)

    await gotoModule(page, "/crm", "crm")
    await selectModuleTab(page, "crm", "contacts")
    await page.getByTestId("entity-action-csv-contacts").click()

    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible()
    await dialog.locator("#import-assistant-file").setInputFiles(csv)
    await dialog.getByRole("button", { name: /^Analyze columns$/i }).click()
    await expect(dialog.getByText("name").first()).toBeVisible({ timeout: 30_000 })
    await dialog.getByRole("button", { name: /^Preview import$/i }).click()
    await expect(dialog.getByText(/Preview looks good/i)).toBeVisible({ timeout: 30_000 })

    const [importRes] = await Promise.all([
      page.waitForResponse(
        (res) => matchesOperationResponse(res, "import_contact_csv") && res.ok(),
        { timeout: 60_000 },
      ),
      dialog.getByRole("button", { name: /^Confirm import$/i }).click(),
    ])
    expect(importRes.ok()).toBe(true)

    const organizationId = await fetchSessionOrganizationId(page)
    const { csvData } = importRes.request().postDataJSON() as { csvData: string }
    const digest = createHash("sha256").update(csvData).digest("hex")
    const snapshot = () => contactImportSnapshot(page, organizationId, contactName, digest)
    await expect.poll(snapshot, { timeout: 30_000 }).toEqual({
      contactIds: [expect.stringMatching(/^[1-9]\d*$/)],
      jobs: [{ id: expect.stringMatching(/^[1-9]\d*$/), status: "success" }],
    })
    const beforeReplay = await snapshot()
    const jobId = beforeReplay.jobs[0]!.id
    const jobLink = dialog.getByTestId("submitted-import-job")
    await expect(jobLink).toHaveAttribute("href", `/settings/import-jobs/${jobId}`)

    // The canonical CSV produced by upload → map → preview has one exact file
    // identity. A lost-response replay must not create a second contact/job.
    const replayUrl = new URL(importRes.request().url())
    const replay = await page.request.post(`${replayUrl.pathname}${replayUrl.search}`, {
      headers: { "Content-Type": "application/json" },
      data: importRes.request().postDataJSON(),
    })
    expect(replay.status()).toBe(422)
    expect(await snapshot()).toEqual(beforeReplay)

    const importStatus = dialog.getByRole("region", { name: "Import job status", exact: true })
    const rollbackBtn = importStatus.getByRole("button", { name: /^Rollback import$/i })
    await expect(rollbackBtn).toBeVisible({ timeout: 30_000 })

    const [rollbackRes] = await Promise.all([
      page.waitForResponse(
        (res) => matchesOperationResponse(res, "rollback_import_job") && res.ok(),
        { timeout: 60_000 },
      ),
      rollbackBtn.click(),
    ])
    expect(rollbackRes.ok()).toBe(true)
    expect(String(rollbackRes.request().postDataJSON().jobId)).toBe(jobId)

    await expect(importStatus.getByText("This import was rolled back.", { exact: true })).toBeVisible({ timeout: 30_000 })
    await expectRecordAbsentFromQuery(page, "/api/query/contacts", (row) => {
      const rowName = String(row.name ?? row.displayName ?? row.display_name ?? "")
      return rowName === contactName
    })
    await jobLink.click()
    await expect(page).toHaveURL((url) => url.pathname === `/settings/import-jobs/${jobId}`)
    await expect(page.locator("main").getByRole("paragraph").filter({ hasText: new RegExp(`^#${jobId}$`) })).toBeVisible()
    await expect(page.getByText("This import was rolled back.", { exact: true })).toBeVisible()
    await expectNoAppError(page)
  })

  test("blocks a malformed mapped row at preview without dispatching an import", async ({ page }) => {
    const submissions: string[] = []
    page.on("request", (request) => {
      if (matchesOperationResponse(request, "import_contact_csv")) submissions.push(request.url())
    })
    const contactName = smokeName("import-malformed")
    const email = `${contactName}@example.test`
    const csv = contactImportCsv("", email)
    await mockContactImportAssistantAi(page, contactName, email, [{
      row_index: 0,
      field: "name",
      message: "name is required",
      severity: "error",
    }])

    await gotoModule(page, "/crm", "crm")
    await selectModuleTab(page, "crm", "contacts")
    await page.getByTestId("entity-action-csv-contacts").click()
    const dialog = page.getByRole("dialog")
    await dialog.locator("#import-assistant-file").setInputFiles(csv)
    await dialog.getByRole("button", { name: /^Analyze columns$/i }).click()
    await dialog.getByRole("button", { name: /^Preview import$/i }).click()
    await expect(dialog.getByText("name is required")).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByRole("button", { name: /^Confirm import$/i })).toBeDisabled()
    expect(submissions).toEqual([])
    await expectRecordAbsentFromQuery(page, "/api/query/contacts", (row) => row.email === email)
  })
})
