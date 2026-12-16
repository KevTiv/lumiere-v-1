import { expect, test, type Page, type Request } from "@playwright/test"
import { createHash } from "node:crypto"

import {
  chooseSelectOptionByValue,
  fillField,
  selectModuleTab,
  fetchDefaultCompanyId,
  fetchSessionOrganizationId,
  gotoModule,
  scalarQueryId,
  scalarQueryString,
  selectEntityRowById,
  signIn,
  smokeName,
  submitForm,
} from "./helpers"
import { createFixtureDocument } from "./cov18-document-fixture"
import { createDraftSaleOrder } from "./sales-order-fixtures"
import { matchesOperationResponse } from "./operation-response"

// COV-18 — see docs/plan/erp-cov18-document-lock-version-status.md.
const PERSONA_PASSWORD = process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

const some = <T,>(value: T) => ({ some: value })

type Row = Record<string, unknown>

async function replay(page: Page, request: Request, data: string | Row = request.postData() ?? "") {
  const url = new URL(request.url())
  return page.request.post(`${url.pathname}${url.search}`, {
    headers: { "Content-Type": "application/json" },
    data,
  })
}

async function openDocumentsTable(page: Page) {
  await gotoModule(page, "/documents", "documents")
  await selectModuleTab(page, "documents", "documents")
  const table = page.getByTestId("module-view-table-documents")
  await table.click()
  await expect(table).toHaveAttribute("aria-pressed", "true")
}

async function documentRows(page: Page, resource = "documents"): Promise<Row[]> {
  const response = await page.request.get(`/api/query/${resource}`)
  if (!response.ok()) throw new Error(`${resource} query failed: ${response.status()}`)
  return ((await response.json()) as { data?: Row[] }).data ?? []
}

async function operate(page: Page, operation: string, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, operation), { timeout: 60_000 }),
    action(),
  ])
  expect(response.ok(), await response.text()).toBe(true)
  return response.request()
}

function waitForReservation(page: Page) {
  return page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/documents/blobs/presign",
  )
}

async function registeredReceipt(page: Page, companyId: number, reservation: Request) {
  const { submissionId, residency } = reservation.postDataJSON() as { submissionId: string; residency?: string }
  expect(submissionId).toMatch(/^[0-9a-f]{32}$/)
  const query = new URLSearchParams({ companyId: String(companyId), submissionId })
  if (residency) query.set("residency", residency)
  const response = await page.request.get(`/api/documents/blobs/receipt?${query}`)
  expect(response.ok(), await response.text()).toBe(true)
  const receipt = (await response.json()) as Row
  expect(receipt).toMatchObject({ submissionId, registrationState: "registered", fileSaved: true })
  return receipt
}

async function documentSnapshot(page: Page, documentId: number) {
  const matches = (await documentRows(page)).filter((row) => scalarQueryId(row.id) === documentId)
  if (matches.length !== 1) throw new Error(`expected one document ${documentId}, found ${matches.length}`)
  const row = matches[0]!
  return {
    id: documentId,
    organizationId: scalarQueryId(row.organizationId ?? row.organization_id),
    isLocked: (row.isLocked ?? row.is_locked) === true,
    hasHolder: (row.lockedBy ?? row.locked_by ?? null) != null,
    lockedAt: JSON.stringify(row.lockedAt ?? row.locked_at ?? null),
  }
}

async function versionSnapshot(page: Page, companyId: number, documentId: number) {
  const response = await page.request.get(`/api/query/document-versions?companyId=${companyId}`)
  if (!response.ok()) throw new Error(`document-versions query failed: ${response.status()}`)
  const rows = ((await response.json()) as { data?: Row[] }).data ?? []
  return rows
    .filter((row) => scalarQueryId(row.documentId ?? row.document_id) === documentId)
    .map((row) => ({
      id: scalarQueryString(row.id),
      documentId: scalarQueryId(row.documentId ?? row.document_id),
      organizationId: scalarQueryId(row.organizationId ?? row.organization_id),
      versionNumber: Number(row.versionNumber ?? row.version_number),
      checksum: scalarQueryString(row.checksum),
      url: scalarQueryString(row.url),
      isCurrent: (row.isCurrent ?? row.is_current) === true,
    }))
    .sort((a, b) => a.versionNumber - b.versionNumber)
}

test.describe("COV-18 document lifecycle", { tag: ["@p0", "@cov18"] }, () => {
  test("locks and unlocks the selected document and preserves it on stale and denied replay", async ({
    browser,
    page,
  }) => {
    test.setTimeout(240_000)
    const organizationId = await fetchSessionOrganizationId(page)
    const companyId = await fetchDefaultCompanyId(page)

    const name = smokeName("cov18-document")
    await createFixtureDocument(page, organizationId, companyId, name)
    const created = (await documentRows(page)).filter((row) => row.name === name)
    expect(created).toHaveLength(1)
    const documentId = scalarQueryId(created[0]?.id)
    if (documentId == null) throw new Error("created document not found")
    const open = { id: documentId, organizationId, isLocked: false, hasHolder: false, lockedAt: "null" }
    expect(await documentSnapshot(page, documentId)).toEqual(open)

    await openDocumentsTable(page)
    await selectEntityRowById(page, documentId)
    const lock = page.getByTestId("entity-action-lock-document")
    await expect(lock).toBeEnabled()
    const [locked] = await Promise.all([
      page.waitForResponse((response) => matchesOperationResponse(response, "lock_document"), {
        timeout: 30_000,
      }),
      lock.click(),
    ])
    expect(locked.ok()).toBe(true)

    await expect
      .poll(async () => {
        const { lockedAt, ...state } = await documentSnapshot(page, documentId)
        return { ...state, hasLockTime: lockedAt !== "null" }
      })
      .toEqual({ id: documentId, organizationId, isLocked: true, hasHolder: true, hasLockTime: true })
    const lockedSnapshot = await documentSnapshot(page, documentId)

    // A replayed lock is a stale transition: rejected, row unchanged.
    const staleLock = await replay(page, locked.request())
    expect(staleLock.status()).toBe(422)
    expect(await documentSnapshot(page, documentId)).toEqual(lockedSnapshot)

    const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const readerPage = await readerContext.newPage()
    try {
      await signIn(readerPage, "fixture.reader@example.test", PERSONA_PASSWORD)
      const deniedLock = await replay(readerPage, locked.request())
      expect(deniedLock.status()).toBe(403)
      expect(await documentSnapshot(page, documentId)).toEqual(lockedSnapshot)

      await selectEntityRowById(page, documentId)
      const unlock = page.getByTestId("entity-action-unlock-document")
      await expect(unlock).toBeEnabled()
      const [unlocked] = await Promise.all([
        page.waitForResponse((response) => matchesOperationResponse(response, "unlock_document"), {
          timeout: 30_000,
        }),
        unlock.click(),
      ])
      expect(unlocked.ok()).toBe(true)
      await expect.poll(() => documentSnapshot(page, documentId)).toEqual(open)

      // Before COV-18 a replayed unlock was a silent no-op success.
      const staleUnlock = await replay(page, unlocked.request())
      expect(staleUnlock.status()).toBe(422)
      expect(await documentSnapshot(page, documentId)).toEqual(open)

      const deniedUnlock = await replay(readerPage, unlocked.request())
      expect(deniedUnlock.status()).toBe(403)
      expect(await documentSnapshot(page, documentId)).toEqual(open)
    } finally {
      await readerContext.close()
    }
  })

  test("saves one uploaded version and recovers an identical retry without duplicating it", async ({ browser, page }) => {
    test.setTimeout(240_000)
    const organizationId = await fetchSessionOrganizationId(page)
    const companyId = await fetchDefaultCompanyId(page)
    const name = smokeName("cov18-version")
    await createFixtureDocument(page, organizationId, companyId, name)
    const created = (await documentRows(page)).filter((row) => row.name === name)
    expect(created).toHaveLength(1)
    const documentId = scalarQueryId(created[0]?.id)
    if (documentId == null) throw new Error("created document not found")
    const readVersions = () => versionSnapshot(page, companyId, documentId)
    const initial = await readVersions()
    expect(initial).toEqual([
      {
        id: expect.stringMatching(/^[1-9]\d*$/),
        documentId,
        organizationId,
        versionNumber: 1,
        checksum: "b".repeat(64),
        url: "s3://lumiere-docs-test/cov18-fixture.txt",
        isCurrent: true,
      },
    ])

    await openDocumentsTable(page)
    await selectEntityRowById(page, documentId)
    await page.getByTestId("entity-action-upload-document-version").click()
    const bytes = Buffer.from(`COV-18 version 2 ${name}`)
    const checksum = createHash("sha256").update(bytes).digest("hex")
    await page.locator('input[type="file"]').first().setInputFiles({
      name: "cov18-v2.txt",
      mimeType: "text/plain",
      buffer: bytes,
    })
    const [accepted, reservation] = await Promise.all([
      page.waitForResponse((response) => matchesOperationResponse(response, "add_document_version"), {
        timeout: 60_000,
      }),
      waitForReservation(page),
      page.getByRole("button", { name: /^upload version$/i }).click(),
    ])
    expect(accepted.ok()).toBe(true)
    const acceptedRequest = accepted.request()
    const command = acceptedRequest.postDataJSON() as { documentId: number; params: Row & { url: string } }
    const { url } = command.params
    expect(command.documentId).toBe(documentId)
    expect(url).toMatch(new RegExp(`^/api/documents/blobs/object/${organizationId}/[^/]+/[0-9a-f]{32}$`))

    await expect
      .poll(readVersions)
      .toEqual([
        { ...initial[0]!, isCurrent: false },
        {
          id: expect.stringMatching(/^[1-9]\d*$/),
          documentId,
          organizationId,
          versionNumber: 2,
          checksum,
          url,
          isCurrent: true,
        },
      ])
    const after = await readVersions()
    expect(after).toHaveLength(2)
    expect(after[1]!.id).not.toBe(initial[0]!.id)

    // The same submission can recover a lost acknowledgement without another write.
    const recovered = await replay(page, acceptedRequest)
    expect(recovered.status()).toBe(200)
    expect(await readVersions()).toEqual(after)

    expect(await registeredReceipt(page, companyId, reservation)).toMatchObject({
      registration: { versionDocumentId: String(documentId) },
      documentId: String(documentId),
      versionId: after[1]!.id,
      checksum,
      url,
    })
    const downloaded = await page.request.get(`${url}?sha256=${checksum}`)
    expect(downloaded.ok()).toBe(true)
    expect(await downloaded.body()).toEqual(bytes)

    // Reusing the same blob with different version details is still rejected.
    const conflicting = await replay(page, acceptedRequest, {
      ...command,
      params: { ...command.params, changes_description: some("Conflicting revision details") },
    })
    expect(conflicting.status()).toBe(422)
    expect(await conflicting.text()).toContain("already registered with different version details")
    expect(await readVersions()).toEqual(after)

    const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const readerPage = await readerContext.newPage()
    try {
      await signIn(readerPage, "fixture.reader@example.test", PERSONA_PASSWORD)
      const denied = await replay(readerPage, acceptedRequest)
      expect(denied.status()).toBe(403)
      expect(await readVersions()).toEqual(after)
    } finally {
      await readerContext.close()
    }
  })

  test("attaches an upload to its order, reviews a hold, then recycles and restores the same file", async ({ page }) => {
    test.setTimeout(300_000)
    const organizationId = await fetchSessionOrganizationId(page)
    const companyId = await fetchDefaultCompanyId(page)
    const name = smokeName("cov18-retention")
    const orderId = await createDraftSaleOrder(page, name)
    const bytes = Buffer.from(`Attachment for order ${orderId}: ${name}`)
    const checksum = createHash("sha256").update(bytes).digest("hex")

    await openDocumentsTable(page)
    await page.getByTestId("module-create-documents-documents").click()
    const upload = page.getByTestId("form-modal-new-document")
    await fillField(upload, "name", name)
    await upload.locator('input[type="file"]').setInputFiles({ name: `${name}.txt`, mimeType: "text/plain", buffer: bytes })
    await chooseSelectOptionByValue(page, "resModel", "sale_order")
    await fillField(upload, "resId", String(orderId))
    const [reservation] = await Promise.all([
      waitForReservation(page),
      operate(page, "create_document", () => submitForm(page, "new-document")),
    ])
    const receipt = await registeredReceipt(page, companyId, reservation)
    expect(receipt).toMatchObject({ checksum, registration: { resModel: "sale_order", resId: String(orderId) } })
    const documentId = scalarQueryId(receipt.documentId)
    if (documentId == null) throw new Error("Missing registered document id")
    const versions = await versionSnapshot(page, companyId, documentId)
    expect(versions).toEqual([{
      id: expect.stringMatching(/^[1-9]\d*$/),
      documentId, organizationId, versionNumber: 1, checksum, url: receipt.url, isCurrent: true,
    }])

    const attachment = async () => (await documentRows(page))
      .filter((row) => scalarQueryId(row.id) === documentId)
      .map((row) => ({
        organizationId: scalarQueryId(row.organizationId ?? row.organization_id),
        companyId: scalarQueryId(row.companyId ?? row.company_id),
        model: row.resModel ?? row.res_model,
        orderId: scalarQueryId(row.resId ?? row.res_id),
        checksum: row.checksum,
        retentionDays: scalarQueryId(row.retentionDays ?? row.retention_days),
      }))
    const retained = [{ organizationId, companyId, model: "sale_order", orderId, checksum, retentionDays: 30 }]
    const holds = async () => (await documentRows(page, `document-legal-holds?companyId=${companyId}`))
      .filter((row) => scalarQueryId(row.documentId ?? row.document_id) === documentId)
      .map((row) => ({ id: scalarQueryId(row.id), active: row.isActive ?? row.is_active }))
    await page.goto(`/documents/${documentId}`)
    const manage = page.getByRole("button", { name: "Manage", exact: true })
    await manage.click()
    await page.getByTestId("document-action-retention").click()
    await fillField(page.getByTestId("form-modal-set-document-retention"), "retentionDays", "30")
    await operate(page, "set_document_retention", () => submitForm(page, "set-document-retention"))
    await expect.poll(attachment).toEqual(retained)

    await manage.click()
    await page.getByTestId("document-action-legal-hold").click()
    await fillField(page.getByTestId("form-modal-document-legal-hold"), "reason", `Review order ${orderId}`)
    await operate(page, "apply_document_legal_hold", () => submitForm(page, "document-legal-hold"))
    await expect(page.getByTestId("document-legal-hold-badge")).toBeVisible()
    const held = await holds()
    expect(held).toEqual([{ id: expect.any(Number), active: true }])
    await manage.click()
    await expect(page.getByTestId("document-action-delete")).toBeDisabled()
    await page.getByTestId("document-action-release-hold").click()
    await page.getByTestId("document-release-hold-note").fill("Review complete")
    const release = await operate(page, "release_document_legal_hold", () =>
      page.getByRole("button", { name: "Release hold", exact: true }).click(),
    )
    expect(scalarQueryId(release.postDataJSON().holdId)).toBe(held[0]!.id)
    const released = [{ id: held[0]!.id, active: false }]
    await expect.poll(holds).toEqual(released)
    expect((await replay(page, release)).status()).toBe(422)
    expect(await holds()).toEqual(released)

    await expect(page.getByTestId("document-legal-hold-badge")).toBeHidden()
    await manage.click()
    await page.getByTestId("document-action-delete").click()
    await operate(page, "delete_document", () =>
      page.getByTestId("document-delete-confirm").getByRole("button", { name: "Delete", exact: true }).click(),
    )
    await expect.poll(attachment).toEqual([])
    const recycled = (await documentRows(page, "documents-deleted")).filter((row) => scalarQueryId(row.id) === documentId)
    expect(recycled).toHaveLength(1)
    await operate(page, "restore_document", () => page.getByTestId("document-action-restore").click())
    await expect.poll(attachment).toEqual(retained)
    expect(await versionSnapshot(page, companyId, documentId)).toEqual(versions)
    const source = `/sales/orders/${orderId}`
    const orderLink = page.getByRole("region", { name: "File details" }).getByRole("link", { name: "Sales order" })
    await expect(orderLink).toHaveAttribute("href", source)
    await orderLink.click()
    await expect(page).toHaveURL(new RegExp(`${source}$`))
  })

  test("restores verified earlier bytes as a new version while retaining both originals", async ({ page }) => {
    test.setTimeout(240_000)
    const org = await fetchSessionOrganizationId(page)
    const company = await fetchDefaultCompanyId(page)
    const name = smokeName("cov18-restore")
    await createFixtureDocument(page, org, company, name)
    const created = (await documentRows(page)).filter((row) => row.name === name)
    expect(created).toHaveLength(1)
    const id = scalarQueryId(created[0]?.id)
    if (id == null) throw new Error("Missing document fixture")

    await page.goto(`/documents/${id}?tab=versions`)
    const versions = () => versionSnapshot(page, company, id)
    // The setup row uses a synthetic URL. Upload both real revisions through
    // the managed flow so the restore must pass blob and receipt authorization.
    for (const number of [2, 3]) {
      await page.getByTestId("document-action-upload-version").click()
      const dialog = page.getByRole("dialog")
      await dialog.locator('input[type="file"]').first().setInputFiles({
        name: `terms-${number}.txt`, mimeType: "text/plain", buffer: Buffer.from(`Terms ${number}`),
      })
      await dialog.getByRole("button", { name: /^upload version$/i }).click()
      await expect.poll(versions, { timeout: 60_000 }).toHaveLength(number)
      await expect(dialog).toBeHidden({ timeout: 60_000 })
    }

    const before = await versions()
    const source = before[1]!
    const base = before[2]!
    await page.getByTestId("document-compare-versions").click()
    const comparison = page.getByRole("dialog", { name: "Compare versions" })
    await expect(comparison.getByRole("status")).toContainText("File contents changed")
    await expect(comparison.getByRole("listitem").filter({ hasText: "Removed" })).toContainText("Terms 2")
    await expect(comparison.getByRole("listitem").filter({ hasText: "Added" })).toContainText("Terms 3")
    await page.keyboard.press("Escape")
    await expect(comparison).toBeHidden()
    await page.locator(`[data-testid="document-version-restore"][data-version-id="${source.id}"]`).click()
    const restore = page.getByRole("dialog", { name: "Restore an earlier file" })
    const save = restore.getByRole("button", { name: "Save new version" })
    await expect(save).toBeDisabled()
    await restore.getByLabel("Reason for restoring").fill("Reinstate supplier terms")
    const [response] = await Promise.all([
      page.waitForResponse((result) => matchesOperationResponse(result, "add_document_version")),
      save.click(),
    ])
    expect(response.ok(), await response.text()).toBe(true)
    await expect(restore.getByRole("status")).toContainText("saved as a new version", { timeout: 60_000 })
    expect(response.request().postDataJSON().params).toMatchObject({
      restore_from_version_id: some(Number(source.id)),
      restore_base_version_id: some(Number(base.id)),
    })
    const after = await versions()
    expect(after).toHaveLength(4)
    expect(after.slice(0, 3)).toEqual(before.map((row) => ({ ...row, isCurrent: false })))
    const restored = after[3]!
    expect(restored).toMatchObject({ versionNumber: 4, checksum: source.checksum, isCurrent: true })
    expect(restored.url).not.toBe(source.url)
    const download = await page.request.get(`${restored.url}?sha256=${source.checksum}`)
    expect(download.ok()).toBe(true)
    expect(await download.text()).toEqual("Terms 2")
    expect((await replay(page, response.request())).ok()).toBe(true)
    expect(await versions()).toEqual(after)
  })
})

test("submits a private revision, rejects self-approval and withdraws its grant", { tag: ["@p0", "@cov18"] }, async ({ page }) => {
  test.setTimeout(240_000)
  const organizationId = await fetchSessionOrganizationId(page)
  const companyId = await fetchDefaultCompanyId(page)
  const name = smokeName("cov18-publication")
  await createFixtureDocument(page, organizationId, companyId, name)
  const created = (await documentRows(page)).filter((row) => row.name === name)
  expect(created).toHaveLength(1)
  const documentId = scalarQueryId(created[0]?.id)
  if (documentId == null) throw new Error("Missing publication fixture")
  await page.goto(`/documents/${documentId}`)
  await page.getByTestId("document-action-upload-version").click()
  const dialog = page.getByRole("dialog")
  const bytes = Buffer.from(`Revision for review ${name}`)
  await dialog.locator('input[type="file"]').first().setInputFiles({
    name: "supplier-terms.txt", mimeType: "text/plain", buffer: bytes,
  })
  await dialog.getByRole("button", { name: /^upload version$/i }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  const snapshot = await versionSnapshot(page, companyId, documentId)
  expect(snapshot).toHaveLength(2)
  const revision = snapshot[1]!
  const panel = page.getByRole("region", { name: "Company publications" })
  await panel.getByRole("button", { name: /refresh/i }).click()
  await expect(panel).toContainText("supplier-terms.txt")
  await panel.getByRole("textbox").fill("Revised delivery terms")
  const [directory] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === "/api/documents/publications/reviewers"
        && url.searchParams.get("documentId") === String(documentId)
        && url.searchParams.get("versionId") === revision.id
    }),
    panel.getByRole("button", { name: "Choose a reviewer" }).click(),
  ])
  expect(directory.status()).toBe(200)
  expect(Array.isArray(await directory.json())).toBe(true)
  await expect(panel.getByRole("button", { name: "Send for review" })).toBeDisabled()
  await panel.getByRole("button", { name: "Use the shared queue" }).click()
  const nextChange = () => page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/documents/publications")
  const [submitted] = await Promise.all([
    nextChange(),
    panel.getByRole("button", { name: "Send for review" }).click(),
  ])
  expect(submitted.status()).toBe(204)
  await expect(panel).toContainText("In review")
  await expect(panel.getByRole("button", { name: "Approve and publish" })).toHaveCount(0)
  const selection = { documentId: String(documentId), versionId: revision.id, checksum: revision.checksum }
  expect(submitted.request().postDataJSON()).toMatchObject(selection)
  const self = await replay(page, submitted.request(), { ...selection, action: "publish" })
  expect(self.status()).toBe(409)
  const download = `/api/documents/publications/download?organizationId=${organizationId}&companyId=${companyId}&documentId=${documentId}&versionId=${revision.id}`
  const review = await page.request.get(download)
  expect(review.status()).toBe(200)
  expect(await review.body()).toEqual(bytes)
  await panel.getByRole("button", { name: "Add comment" }).click()
  const message = "Please verify the delivery date"
  await panel.getByRole("textbox", { name: "Private comment" }).fill(message)
  const [commented] = await Promise.all([
    nextChange(),
    panel.getByRole("button", { name: "Add comment" }).click(),
  ])
  expect(commented.status()).toBe(204)
  expect(commented.request().postDataJSON()).toMatchObject({
    ...selection, action: "comment", commentCount: 0, reviewNote: message,
  })
  await expect(panel.getByText(message, { exact: true })).toHaveCount(1)
  expect((await replay(page, commented.request())).status()).toBe(409)
  await panel.getByRole("button", { name: "Withdraw" }).click()
  await expect(panel).toContainText("Stop sharing this version?")
  const [withdrawn] = await Promise.all([
    nextChange(),
    panel.getByRole("button", { name: "Withdraw" }).click(),
  ])
  expect(withdrawn.status()).toBe(204)
  await expect(panel).toContainText("Withdrawn")
  expect((await page.request.get(download)).status()).toBe(404)
  expect(await versionSnapshot(page, companyId, documentId)).toEqual(snapshot)
})
