import { expect, test, type Page } from "@playwright/test"
import { chooseOption } from "./choose-option"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { mockCsvInspection, mockProductVocabulary, SOURCE_ADMISSION_ID } from "./import-inspection-fixture"
import type {
  ReviewDetail,
  ReviewHistory,
  ReviewRow,
} from "../lib/import-review-model"
import type { ReviewDecision } from "../lib/import-review-uncertainty"

function source(id = "11"): ReviewRow {
  const values = {
    quantity: null,
    unit_price: "4800",
    amount: "4800",
    sale_price: "4800",
    cost_price: null,
    source_unit: null,
    stored_unit: "kg",
    category_id: "12",
    uom_id: "13",
    uom_po_id: "13",
    metadata: "{}",
  }
  return {
    id,
    source: {
      key: `sausage-${id}`,
      label: "Synthetic sausage",
      source: { file: "historic-shop.csv", row: 8, sha256: "a".repeat(64) },
      issue: "Actual weight, original quantity unit and cost are unknown.",
      fields: [
        {
          key: "quantity",
          label: "Recorded quantity / proposed weight",
          kind: "decimal",
          sourceValue: "8",
          required: true,
        },
        {
          key: "unit_price",
          label: "Recorded price / proposed price (RWF)",
          kind: "decimal",
          sourceValue: "600",
          required: true,
        },
        {
          key: "amount",
          label: "Total (RWF)",
          kind: "decimal",
          sourceValue: "4800",
          required: true,
        },
        {
          key: "sale_price",
          label: "Product sale price (RWF)",
          kind: "decimal",
          sourceValue: "600",
          required: true,
        },
        {
          key: "cost_price",
          label: "Cost (RWF)",
          kind: "decimal",
          sourceValue: null,
          required: true,
        },
        {
          key: "source_unit",
          label: "Original quantity unit",
          kind: "text",
          sourceValue: null,
          required: true,
          export: false,
        },
        {
          key: "stored_unit",
          label: "Stored unit",
          kind: "choice",
          sourceValue: null,
          required: true,
          options: ["kg", "unit"],
          export: false,
        },
        {
          key: "category_id",
          label: "Category reference",
          kind: "text",
          sourceValue: null,
          required: true,
        },
        {
          key: "uom_id",
          label: "Unit reference",
          kind: "text",
          sourceValue: null,
          required: true,
        },
        {
          key: "uom_po_id",
          label: "Purchase unit reference",
          kind: "text",
          sourceValue: null,
          required: true,
        },
        {
          key: "metadata",
          label: "Import evidence",
          kind: "text",
          sourceValue: null,
          required: false,
        },
      ],
      proposed: { ...values },
    },
    values,
    confirmedFields: [],
    state: "needs_review",
    revision: 1,
    reason: null,
    reviewedAt: null,
    reviewedBy: null,
  }
}

async function mockReview(
  page: Page,
  initial: ReviewRow[],
  options: {
    stale?: boolean
    loseBulkReply?: boolean
    loseRowReply?: boolean
    targetEntity?: string
    incompleteBulkReceipt?: boolean
    comparisonTaskId?: string | null
    reviewOperations?: ReviewDetail["reviewOperations"]
  } = {},
) {
  const items = new Map(initial.map((item) => [item.id, item]))
  const history: ReviewHistory[] = []
  const requests: string[] = []
  const rowRequests: string[] = []
  const receipts = new Map<string, string>()
  let writes = 0
  let lostRowReceipt: string | undefined
  let bulkReplies = 0
  let productReferencesDenied = false
  let readGate: Promise<void> | undefined
  let readsDenied = false
  const detail = (): ReviewDetail => ({
    id: "1",
    title: "Historic source review",
    targetEntity: options.targetEntity ?? "product",
    sourceFile: "farm-review.json",
    items: [...items.values()],
    history: history.slice().reverse().slice(0, 100),
    comparisonTaskId: options.comparisonTaskId,
    reviewOperations: options.reviewOperations,
  })
  const apply = (decision: ReviewDecision) => {
    const before = items.get(decision.itemId)!
    const item = {
      ...before,
      values: decision.values,
      confirmedFields: decision.confirmedFields,
      state: decision.state,
      reason: decision.reason,
      revision: before.revision + 1,
      reviewedBy: "ab".repeat(32),
      reviewedAt: "2026-10-31T12:00:00Z",
    }
    items.set(item.id, item)
    history.push({
      itemId: item.id,
      revision: item.revision,
      values: item.values,
      confirmedFields: item.confirmedFields,
      state: item.state,
      reason: item.reason,
      actor: item.reviewedBy,
      createdAt: item.reviewedAt,
      previousValues: before.values,
      previousConfirmedFields: before.confirmedFields,
      previousState: before.state,
    })
    writes++
    return item
  }
  const problem = (decision: ReviewDecision) => {
    const item = items.get(decision.itemId)
    if (!item || options.stale || decision.expectedRevision !== item.revision)
      return "This item changed. Reload the saved review before applying your correction."
    const missing = item.source.fields.find(
      (field) => field.required && !decision.values[field.key],
    )
    return decision.state === "confirmed" && missing
      ? `${missing.label} is required before confirmation`
      : null
  }
  await page.route("**/api/query/**", (route) => {
    const path = new URL(route.request().url()).pathname
    if (productReferencesDenied && /\/(?:product-categories|uoms)$/.test(path))
      return route.fulfill({
        status: 503,
        json: { error: "Product references are temporarily unavailable." },
      })
    const data = path.endsWith("product-categories")
      ? [{ id: 12, organizationId: 8001, name: "Historic products" }]
      : path.endsWith("uoms")
        ? [
            {
              id: 13,
              organizationId: 8001,
              name: "Kilogram",
              symbol: "kg",
              categoryId: 1,
            },
            {
              id: 14,
              organizationId: 8001,
              name: "Unit",
              symbol: "unit",
              categoryId: 2,
            },
            {
              id: 15,
              organizationId: 8002,
              name: "Foreign unit",
              symbol: "kg",
              categoryId: 1,
            },
          ]
        : []
    return route.fulfill({ json: { data } })
  })
  await page.route("**/api/import-reviews**", async (route) => {
    const requestUrl = new URL(route.request().url())
    const path = requestUrl.pathname
    if (route.request().method() === "GET") {
      if (readGate) await readGate
      if (readsDenied)
        return route.fulfill({
          status: 403,
          json: {
            error: "Full administrative access is required for source review.",
          },
        })
      if (requestUrl.searchParams.get("companyId") === "9002")
        return route.fulfill({
          status: path.endsWith("/1") ? 404 : 200,
          json: path.endsWith("/1")
            ? { error: "Source review is not in the current company." }
            : { data: [] },
        })
    }
    if (path.endsWith("/history"))
      return route.fulfill({
        json: {
          history: history
            .filter((entry) => entry.itemId === path.split("/").at(-2))
            .reverse(),
          nextBeforeRevision: null,
        },
      })
    if (route.request().method() === "PATCH") {
      const raw = route.request().postData()!
      rowRequests.push(raw)
      const body = route.request().postDataJSON() as ReviewDecision
      const decision = { ...body, itemId: path.split("/").at(-1)! }
      if (raw === lostRowReceipt)
        return route.fulfill({
          json: { item: items.get(decision.itemId), replayed: true },
        })
      const issue = problem(decision)
      if (issue)
        return route.fulfill({
          status: issue.startsWith("This item") ? 409 : 400,
          json: { error: issue },
        })
      const item = apply(decision)
      if (options.loseRowReply && !lostRowReceipt) {
        lostRowReceipt = raw
        return route.abort("failed")
      }
      return route.fulfill({ json: { item, replayed: false } })
    }
    if (path.endsWith("/decisions")) {
      const raw = route.request().postData()!
      requests.push(raw)
      const body = route.request().postDataJSON() as {
        decisions: ReviewDecision[]
        requestKey: string
      }
      const receipt = receipts.get(body.requestKey)
      if (receipt && receipt !== raw)
        return route.fulfill({
          status: 409,
          json: { error: "Request changed" },
        })
      if (!receipt) {
        const issue = body.decisions.map(problem).find(Boolean)
        if (issue) return route.fulfill({ status: 409, json: { error: issue } })
        for (const decision of body.decisions) apply(decision)
        receipts.set(body.requestKey, raw)
      }
      const firstReply = bulkReplies++ === 0
      if (options.loseBulkReply && firstReply)
        return route.abort("failed")
      return route.fulfill({
        json: {
          results: body.decisions
            .slice(0, options.incompleteBulkReceipt && firstReply ? -1 : undefined)
            .map((decision) => ({
            item: items.get(decision.itemId),
            replayed: !!receipt,
          })),
        },
      })
    }
    if (path.endsWith("/1")) return route.fulfill({ json: detail() })
    const rows = [...items.values()]
    return route.fulfill({
      json: {
        data: [
          {
            id: "1",
            title: "Historic source review",
            targetEntity: options.targetEntity ?? "product",
            sourceFile: "farm-review.json",
            total: rows.length,
            pending: rows.filter((item) => item.state === "needs_review")
              .length,
            confirmed: rows.filter((item) => item.state === "confirmed").length,
            excluded: rows.filter((item) => item.state === "excluded").length,
          },
        ],
      },
    })
  })
  return {
    items,
    history,
    requests,
    rowRequests,
    writes: () => writes,
    denyProductReferences: () => { productReferencesDenied = true },
    holdReadsUntilDenied: () => {
      let release!: () => void
      readGate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        readsDenied = true
        readGate = undefined
        release()
      }
    },
  }
}

function editor(page: Page) {
  return page.getByRole("region", {
    name: "Review Synthetic sausage",
    exact: true,
  })
}

const unresolvedIssueTest = test.extend<{
  unresolvedReviewServer: Awaited<ReturnType<typeof mockReview>>
}>({
  // Cold compilation of the import page has its own setup budget; keep the
  // work-board interaction timeout and assertions unchanged.
  unresolvedReviewServer: [async ({ page }, use) => {
    const missing = source("11")
    missing.source.fields = missing.source.fields.filter(
      ({ key }) => key === "quantity",
    )
    missing.source.label = "Unknown quantity"
    const proposed = source("12")
    proposed.source.fields = proposed.source.fields.filter(
      ({ key }) => key === "unit_price",
    )
    proposed.source.label = "Proposed unit price"
    proposed.source.source.sheet = "Shop Sales"
    const server = await mockReview(page, [missing, proposed])
    await page.goto("/import-review", { timeout: 90_000 })
    await use(server)
  }, { timeout: 120_000 }],
})

unresolvedIssueTest("unresolved issue navigation shows the exact source and proposed values", async ({
  page,
  unresolvedReviewServer: server,
}) => {
  await page
    .getByRole("button", { name: "Review next unresolved issue", exact: true })
    .click()
  await expect(page.getByText("Unknown quantity", { exact: true })).toBeVisible()
  await expect(page.getByText("Proposed unit price", { exact: true })).toHaveCount(
    0,
  )
  await page
    .getByRole("button", { name: "Next unresolved issue", exact: true })
    .click()
  await page.getByText("Source examples · 1 to review", { exact: true }).click()
  await expect(
    page.getByText("Original 600 · proposed 4800", { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(/historic-shop\.csv · Shop Sales/).first(),
  ).toBeVisible()
  expect(server.writes()).toBe(0)
})

test("the review renders and dispatches server-registered operations", async ({
  page,
}) => {
  const selected = source("11")
  const unregistered = source("12")
  const excluded: ReviewRow = { ...source("13"), state: "excluded" }
  await mockReview(page, [selected, unregistered, excluded], {
    targetEntity: "source_observation",
    reviewOperations: [
      {
        key: "fleet_odometer",
        version: 1,
        label: "Odometer readings",
        destination: "/fleet?tab=odometer",
        reviewedRecord: {
          dispatch: "fleet_odometer",
          inputs: [],
          previewFields: [{ key: "mileage", label: "Mileage" }],
        },
        itemIds: [selected.id, excluded.id],
      },
    ],
  })
  const requests: unknown[] = []
  const digest = "c".repeat(64)
  await page.route("**/api/import-reviews/1/module-backfill", (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    const result = request.preview
      ? {
          itemId: selected.id,
          status: "ready",
          digest,
          periodStart: "2024-06-03",
          periodEnd: "2024-06-03",
          facts: { mileage: "1258.00" },
        }
      : { itemId: selected.id, status: "saved", recordId: "55" }
    return route.fulfill({ json: { results: [result] } })
  })
  await page.goto("/import-review")
  await expect(
    page.getByRole("link", { name: "Open odometer readings" }),
  ).toHaveAttribute("href", "/fleet?tab=odometer")
  await expect(
    page.getByRole("button", { name: "Match customers" }),
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Preview odometer readings" }).click()
  await expect(page.getByText("Mileage 1258.00", { exact: false })).toBeVisible()
  await page.getByRole("button", { name: /Save and verify 1 record/ }).click()
  await expect(
    page.getByText("1 saved · 0 matched existing records", { exact: false }),
  ).toBeVisible()
  expect(requests).toEqual([
    {
      companyId: 9001,
      module: "fleet_odometer",
      preview: true,
      rows: [{ itemId: "11", revision: 1 }],
    },
    {
      companyId: 9001,
      module: "fleet_odometer",
      preview: false,
      rows: [{ itemId: "11", revision: 1, expectedDigest: digest }],
    },
  ])
})

test("connecting reviewed sources pins a selected copy, retries and preserves decisions", async ({ page }) => {
  const row = source()
  const server = await mockReview(page, [row], { targetEntity: "source_observation" })
  const checksum = row.source.source.sha256
  const document = {
    id: 21,
    organizationId: 8001,
    companyId: 9001,
    name: "Original shop report",
    fileName: row.source.source.file,
    mimetype: "text/csv",
    fileSize: 321,
    checksum,
    url: "/api/documents/blobs/object/8001/default/csv-current",
    isDeleted: false,
    currentVersionId: 23,
    versionCount: 1,
  }
  await page.route("**/api/query/documents**", (route) =>
    route.fulfill({ json: { data: [
      document,
      { ...document, id: 22, currentVersionId: 24 },
      { ...document, id: 30, companyId: 9002 },
      { ...document, id: 31, checksum: "b".repeat(64) },
    ] } }),
  )
  const taskId = "c".repeat(32)
  const requests: unknown[] = []
  await page.route("**/api/import-reviews/1/connect", (route) => {
    requests.push(route.request().postDataJSON())
    return requests.length === 1
      ? route.fulfill({ status: 409, json: { error: "Review changed" } })
      : route.fulfill({ json: { companyId: 9001, reviewId: "1", taskId } })
  })
  await page.goto("/import-review")
  await page.getByRole("button", { name: "Connect reviewed source" }).click()
  const choice = page.getByRole("combobox", { name: /historic-shop\.csv/ })
  await choice.click()
  await expect(page.getByRole("option")).toHaveCount(3)
  await page.keyboard.press("Escape")
  const save = page.getByRole("button", { name: "Save for comparison" })
  await expect(save).toBeDisabled()
  await chooseOption(choice, "22:24")
  await save.click()
  await expect(page.getByText(/Could not connect/)).toBeVisible()
  await save.click()
  const link = page.getByRole("link", { name: "Open saved comparison" })
  await expect(link).toHaveAttribute("href", new RegExp("importTask=" + taskId + ".*sourceReview=1"))
  const expected = {
    companyId: 9001,
    documents: [{ documentId: "22", versionId: "24", checksum }],
    revisions: [{ itemId: row.id, revision: row.revision }],
  }
  expect(requests).toEqual([expected, expected])
  expect(server.writes()).toBe(0)
})

test("review progress distinguishes confirmed source evidence from importable records", async ({
  page,
}) => {
  const confirmed = source("11")
  confirmed.state = "confirmed"
  confirmed.source.businessDate = {
    precision: "month",
    from: "2024-04-01",
    toExclusive: "2024-05-01",
  }
  const partial = source("12")
  partial.confirmedFields = ["unit_price"]
  const excluded = source("13")
  excluded.state = "excluded"
  excluded.source.source.sha256 = "b".repeat(64)
  await mockReview(page, [confirmed, partial, excluded], {
    targetEntity: "source_observation",
    comparisonTaskId: "a".repeat(32),
  })
  await page.goto("/import-review")
  const summary = page.getByRole("region", { name: "Review progress and scope" })
  await expect(summary.getByText("Company 9001")).toBeVisible()
  await expect(summary.getByText("2024-04-01 to 2024-04-30")).toBeVisible()
  await expect(summary.getByText("Rows without a usable date (2)")).toBeVisible()
  await expect(summary.getByRole("status")).toContainText(
    "Source rows (3) · 1 in review · 1 confirmed · 1 excluded",
  )
  await expect(summary.getByText("Rows still in review with some fields confirmed (1)")).toBeVisible()
  await summary.getByText("Source file versions (2)").click()
  await expect(summary.getByText("aaaaaaaaaaaa")).toBeVisible()
  await expect(summary.getByText("bbbbbbbbbbbb")).toBeVisible()
  await expect(page.getByRole("button", { name: /Continue import/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Open saved comparison" })).toBeVisible()
  await expect(page.getByRole("link", { name: "View confirmed historical facts" })).toBeVisible()
  await page.getByRole("button", { name: "Select all 1 matching rows", exact: true }).click()
  const bulk = page.getByRole("region", { name: "Bulk corrections" })
  await expect(bulk).toBeVisible()
  await page.getByRole("button", { name: "Confirmed", exact: true }).click()
  await expect(bulk).toHaveCount(0)
})

test("continuing a review checks the exact confirmed revisions before opening import", async ({
  page,
}) => {
  const item = source()
  item.state = "confirmed"
  item.values = { ...item.values, cost_price: "3000", quantity: "1", source_unit: "kg" }
  const server = await mockReview(page, [item])
  await page.goto("/import-review")
  const continueButton = page.getByRole("button", { name: "Continue import (1 confirmed)" })
  await expect(continueButton).toBeEnabled()
  server.items.set(item.id, {
    ...item,
    values: { ...item.values, cost_price: "3500" },
    revision: item.revision + 1,
  })
  await continueButton.click()
  const review = page.getByRole("region", { name: "Source data review" })
  await expect(review.getByRole("alert")).toContainText(
    "The confirmed rows changed. Review the latest decisions before continuing the import.",
  )
  await expect(page.getByTestId("reviewed-csv")).toBeEmpty()
  await review.getByRole("button", { name: "Confirmed", exact: true }).click()
  await continueButton.click()
  await expect(page.getByTestId("reviewed-csv")).toContainText("3500")
  expect(server.writes()).toBe(0)
})

test("confirming a proposed price preserves unknown weight, original unit and cost after refresh", async ({
  page,
}, testInfo) => {
  // mockReview intercepts requests, so the refresh loads the uncached fixture a second time.
  test.setTimeout(90_000)
  const next = source("12")
  next.source.label = "Next unresolved product"
  const server = await mockReview(page, [source(), next])
  await page.goto("/import-review")
  const firstRow = page.getByRole("row").filter({
    has: page.getByRole("cell", { name: "Synthetic sausage", exact: true }),
  })
  await firstRow
    .getByRole("button", { name: "Review and correct", exact: true })
    .click()
  const panel = editor(page)
  const quantity = panel.getByRole("group", {
    name: "Recorded quantity / proposed weight *",
    exact: true,
  })
  await expect(quantity.getByTestId("review-original-value")).toHaveText("8")
  await expect(panel.getByRole("heading")).toBeFocused()
  await expect(firstRow).toBeVisible()
  const [queueBox, editorBox] = await Promise.all([
    firstRow.boundingBox(),
    panel.boundingBox(),
  ])
  expect(queueBox!.x + queueBox!.width).toBeLessThan(editorBox!.x)
  await panel
    .getByRole("combobox", { name: "Unit for corrected prices", exact: true })
    .click()
  await page.getByRole("option", { name: "unit", exact: true }).click()
  await expect(
    panel.getByLabel("Recorded quantity / proposed weight", { exact: true }),
  ).toHaveValue("")
  await expect(
    panel.getByLabel("Recorded price / proposed price (RWF)", { exact: true }),
  ).toHaveValue("4800")
  await panel
    .getByRole("combobox", { name: "Unit for corrected prices", exact: true })
    .click()
  await page.getByRole("option", { name: "kg", exact: true }).click()
  await panel
    .getByRole("checkbox", {
      name: "Confirm Recorded price / proposed price (RWF)",
      exact: true,
    })
    .check()
  await panel
    .getByLabel("Reason or supporting evidence")
    .fill(
      "Confirmed 4800 RWF per kg; weight, original unit and cost remain unknown",
    )
  await panel
    .getByRole("button", { name: "Save and next item", exact: true })
    .click()
  await expect(panel).not.toBeVisible()
  const nextEditor = page.getByRole("region", {
    name: "Review Next unresolved product",
    exact: true,
  })
  await expect(nextEditor.getByRole("heading")).toBeFocused()
  await nextEditor.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(
    page
      .getByRole("row", { name: /Next unresolved product/ })
      .getByRole("button", { name: "Review and correct", exact: true }),
  ).toBeFocused()
  await page.reload()
  await firstRow
    .getByRole("button", { name: "Review and correct", exact: true })
    .click()
  await expect(
    editor(page).getByRole("checkbox", {
      name: "Confirm Recorded price / proposed price (RWF)",
      exact: true,
    }),
  ).toBeChecked()
  for (const label of [
    "Recorded quantity / proposed weight",
    "Original quantity unit",
    "Cost (RWF)",
  ])
    await expect(editor(page).getByLabel(label, { exact: true })).toHaveValue(
      "",
    )
  await expect(
    page.getByRole("button", {
      name: "Continue import (0 confirmed)",
      exact: true,
    }),
  ).toBeDisabled()
  await page.screenshot({
    path: testInfo.outputPath("partial-price-confirmation.png"),
    fullPage: true,
  })
  expect(server.items.get("11")?.state).toBe("needs_review")
  expect(server.items.get("11")?.confirmedFields).toEqual(["unit_price"])
  expect(server.items.get("11")?.source.fields[0].sourceValue).toBe("8")
  expect(server.writes()).toBe(1)
  const denyReads = server.holdReadsUntilDenied()
  try {
    await page.getByRole("button", { name: "Change review actor" }).click()
    await expect(editor(page)).not.toBeVisible()
    await expect(
      page.getByRole("cell", { name: "Synthetic sausage", exact: true }),
    ).toHaveCount(0)
  } finally {
    denyReads()
  }
  await expect(
    page.getByText(
      "Full administrative access is required for source review.",
      { exact: true },
    ),
  ).toBeVisible()
  await expect(
    page.getByRole("cell", { name: "Synthetic sausage", exact: true }),
  ).toHaveCount(0)
})

test("complete-row confirmation requires explicit values and named product references", async ({
  page,
}) => {
  const server = await mockReview(page, [source()])
  await page.goto("/import-review")
  await page
    .getByRole("button", { name: "Review and correct", exact: true })
    .click()
  const panel = editor(page)
  await expect(
    panel.getByRole("combobox", { name: "Product category", exact: true }),
  ).toContainText("Historic products")
  await expect(
    panel.getByRole("combobox", { name: "Product catalog unit", exact: true }),
  ).toContainText("Kilogram (kg)")
  await panel.getByRole("combobox", { name: "Status", exact: true }).click()
  await page
    .getByRole("option", {
      name: "Confirm all entered values and complete this row",
      exact: true,
    })
    .click()
  await panel
    .getByLabel("Reason or supporting evidence")
    .fill("Verified source with owner")
  await panel.getByRole("button", { name: "Save review", exact: true }).click()
  await expect(panel.getByRole("alert")).toHaveText(
    "Recorded quantity / proposed weight is required before confirmation",
  )
  await panel
    .getByLabel("Recorded quantity / proposed weight", { exact: true })
    .fill("1")
  await panel.getByLabel("Cost (RWF)", { exact: true }).fill("3000")
  await panel.getByLabel("Original quantity unit", { exact: true }).fill("pack")
  await panel.getByRole("combobox", { name: "Status", exact: true }).click()
  await page
    .getByRole("option", {
      name: "Confirm all entered values and complete this row",
      exact: true,
    })
    .click()
  await panel.getByRole("button", { name: "Save review", exact: true }).click()
  await expect(panel).not.toBeVisible()
  await page
    .getByRole("button", { name: "Continue import (1 confirmed)", exact: true })
    .click()
  await expect(page.getByTestId("reviewed-csv")).toContainText("1,4800,4800")
  await expect(page.getByTestId("reviewed-csv")).toContainText("source_file")
  expect(server.items.get("11")?.source.fields[0].sourceValue).toBe("8")
})

test("narrow correction keeps evidence and actions in view and advances onto the next queue page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 })
  const rows = Array.from({ length: 51 }, (_, index) => {
    const row = source(String(index + 1))
    row.source.label = `Product ${index + 1}`
    return row
  })
  rows[49]!.source.fields[0]!.sourceColumn = 4
  const server = await mockReview(page, rows, { loseRowReply: true })
  await page.goto("/import-review")
  const correct = (name: string) =>
    page
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name, exact: true }) })
      .getByRole("button", { name: "Review and correct", exact: true })
  await correct("Product 50").click()

  const panel = page.getByRole("region", { name: "Review Product 50" })
  await expect(panel.getByRole("heading")).toBeFocused()
  await expect(page.getByRole("table")).toBeHidden()
  await expect(page.getByText("This row’s decision history", { exact: true })).toBeVisible()
  const quantity = panel.getByRole("group", {
    name: "Recorded quantity / proposed weight *",
    exact: true,
  })
  const original = quantity.getByTestId("review-original-value")
  const proposed = quantity.getByRole("textbox")
  await expect(original).toHaveText("8")
  await expect(quantity.getByText("Source column 4")).toBeVisible()
  const [originalBox, proposedBox] = await Promise.all([
    original.boundingBox(),
    proposed.boundingBox(),
  ])
  expect(originalBox!.y + originalBox!.height).toBeLessThan(proposedBox!.y)
  await expect(panel.getByRole("button", { name: "Save and next item" })).toBeInViewport()
  await proposed.fill("1")
  await expect(panel.getByRole("button", { name: "Next item", exact: true })).toBeDisabled()
  await panel.getByRole("button", { name: "Save and next item" }).click()
  const retry = panel.getByRole("button", { name: "Retry same review submission" })
  await expect(retry).toBeInViewport()
  await expect(proposed).toBeDisabled()
  await retry.click()

  const next = page.getByRole("region", { name: "Review Product 51" })
  await expect(next.getByRole("heading")).toBeFocused()
  await expect(next.getByLabel("Recorded quantity / proposed weight", { exact: true })).toHaveValue("")
  await next.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(correct("Product 51")).toBeFocused()
  expect(server.items.get("50")?.values.quantity).toBe("1")
  expect(server.rowRequests).toHaveLength(2)
  expect(server.rowRequests[0]).toBe(server.rowRequests[1])
  expect(server.writes()).toBe(1)
})

test("stale inline saves retain entered values and never report success", async ({
  page,
}) => {
  const item = source()
  item.source.fields.find((field) => field.key === "stored_unit")!.sourceValue =
    "kg"
  const server = await mockReview(page, [item], { stale: true })
  await page.goto("/import-review")
  await page
    .getByRole("button", { name: "Review and correct", exact: true })
    .click()
  const panel = editor(page)
  await panel
    .getByLabel("Recorded quantity / proposed weight", { exact: true })
    .fill("1")
  await panel
    .getByRole("combobox", { name: "Product catalog unit", exact: true })
    .click()
  await expect(
    page.getByRole("option", { name: "Unit (unit)", exact: true }),
  ).not.toBeVisible()
  await expect(
    page.getByRole("option", { name: "Foreign unit (kg)", exact: true }),
  ).not.toBeVisible()
  await page.getByRole("option", { name: "Kilogram (kg)", exact: true }).click()
  await panel.getByRole("button", { name: "Save review", exact: true }).click()
  await expect(panel.getByRole("alert")).toHaveText(
    "This item changed. Reload the saved review before applying your correction.",
  )
  await expect(
    panel.getByLabel("Recorded quantity / proposed weight", { exact: true }),
  ).toHaveValue("1")
  expect(server.writes()).toBe(0)
})

test("838 rows support bulk preview exceptions, safe retry, refresh and per-row undo", async ({
  page,
}) => {
  // This case reloads the full fixture after saving 836 decisions. Request
  // interception disables the browser cache, so budget for two cold page loads.
  test.setTimeout(90_000)
  const rows = Array.from({ length: 838 }, (_, index) => {
    const item = source(String(index + 1))
    item.source.label = `Synthetic product ${index + 1}`
    item.source.source.file = `farm-${String((index % 15) + 1).padStart(2, "0")}.csv`
    item.source.source.row = index + 2
    return item
  })
  rows[1].values.unit_price = "4600"
  rows[1].confirmedFields = ["unit_price"]
  const server = await mockReview(page, rows, { loseBulkReply: true })
  await page.goto("/import-review")
  await page
    .getByRole("combobox", { name: "Group by issue", exact: true })
    .click()
  await expect(
    page.getByRole("option", {
      name: "Unknown: Recorded quantity / proposed weight (838)",
      exact: true,
    }),
  ).toBeVisible()
  await page.getByRole("option", { name: "All issues", exact: true }).click()
  await page
    .getByRole("button", { name: "Select all 838 matching rows", exact: true })
    .click()
  const bulk = page.getByRole("region", {
    name: "Bulk corrections",
    exact: true,
  })
  await bulk
    .getByRole("combobox", { name: "Field to correct", exact: true })
    .click()
  await page
    .getByRole("option", {
      name: "Recorded price / proposed price (RWF)",
      exact: true,
    })
    .click()
  await bulk.getByLabel("New value", { exact: true }).fill("4900")
  await bulk
    .getByLabel("Bulk correction reason", { exact: true })
    .fill("Confirmed supplier price for these rows only")
  await bulk
    .getByRole("button", { name: "Preview affected rows", exact: true })
    .click()
  await expect(
    bulk.getByText("837 rows will change; 1 exceptions stay unchanged.", {
      exact: true,
    }),
  ).toBeVisible()
  await bulk
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: "Synthetic product 1", exact: true }),
    })
    .getByRole("button", { name: "Leave unchanged", exact: true })
    .click()
  await bulk
    .getByRole("button", { name: "Apply to 836 rows", exact: true })
    .click()
  await expect(
    bulk.getByRole("button", {
      name: "Retry same review submission",
      exact: true,
    }),
  ).toBeVisible()
  await bulk
    .getByRole("button", { name: "Retry same review submission", exact: true })
    .click()
  await expect(bulk).not.toBeVisible()
  expect(server.requests).toHaveLength(2)
  expect(server.requests[0]).toBe(server.requests[1])
  expect(server.writes()).toBe(836)
  expect(server.items.get("1")?.revision).toBe(1)
  expect(server.items.get("2")?.values.unit_price).toBe("4600")
  expect(server.items.get("3")?.values.quantity).toBeNull()
  expect(server.items.get("3")?.values.cost_price).toBeNull()
  await page.reload()
  const row = page.getByRole("row").filter({
    has: page.getByRole("cell", { name: "Synthetic product 3", exact: true }),
  })
  await row.getByRole("button", { name: "History", exact: true }).click()
  await page.getByText("This row’s decision history", { exact: true }).click()
  await page
    .getByRole("button", { name: "Undo latest correction", exact: true })
    .click()
  await expect.poll(() => server.items.get("3")?.revision).toBe(3)
  expect(server.items.get("3")?.values.unit_price).toBe("4800")
  expect(server.items.get("3")?.confirmedFields).toEqual([])
  expect(server.items.get("3")?.source.source.file).toBe("farm-03.csv")
  expect(server.items.get("3")?.source.source.row).toBe(4)
  expect(server.items.get("3")?.source.fields[1].sourceValue).toBe("600")
})

function volumeSource(index: number): ReviewRow {
  const id = String(index + 1)
  const values: Record<string, string | null> = {
    product: "BREAST",
    quantity: `${index + 1}.125000`,
    unit_price: `${8000 + index}.000000`,
    amount: String((index + 1.125) * (8000 + index)),
    source_unit: "kg",
    period_start: "2022-06-13",
    period_end: "2022-06-18",
    interpretation: "Historical sales volume; included in the report subtotal",
  }
  const fields = [
    ["product", "Original product label", "text"],
    ["quantity", "Recorded sold quantity (kg)", "decimal"],
    ["unit_price", "Recorded sales unit price (RWF/kg)", "decimal"],
    ["amount", "Recorded sales amount (RWF)", "decimal"],
    ["source_unit", "Source quantity unit", "text"],
    ["period_start", "Report period start", "date"],
    ["period_end", "Report period end", "date"],
    ["interpretation", "Historical scope", "text"],
  ] as const
  return {
    id,
    source: {
      key: `volume-${id}`,
      label: `Historical breast volume ${id}`,
      source: {
        file: `source-${(index % 3) + 1}.csv`,
        row: index + 10,
        sha256: "b".repeat(64),
      },
      issue: "Confirm the reported historical values only.",
      fields: fields.map(([key, label, kind]) => ({
        key,
        label,
        kind,
        sourceValue: key === "interpretation" ? null : values[key] ?? null,
        required: key !== "interpretation",
        export: false,
      })),
      proposed: { ...values },
    },
    values,
    confirmedFields: [],
    state: "needs_review",
    revision: 1,
    reason: null,
    reviewedAt: null,
    reviewedBy: null,
  }
}

async function openBatchConfirmation(
  page: Page,
  count: number,
  action: "Confirm existing values" | "Confirm selected fields",
) {
  await page.goto("/import-review")
  await page
    .getByRole("button", {
      name: `Select all ${count} matching rows`,
      exact: true,
    })
    .click()
  const bulk = page.getByRole("region", { name: "Bulk corrections", exact: true })
  await bulk.getByRole("button", { name: action, exact: true }).click()
  await bulk
    .getByLabel("Bulk correction reason", { exact: true })
    .fill("Checked original rows, explicit units, report dates and source trace")
  return bulk
}

test("133 distinct historical volumes use one confirmation preview and one bulk save", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000)
  const rows = Array.from({ length: 133 }, (_, index) => volumeSource(index))
  const originals = structuredClone(rows)
  const server = await mockReview(page, rows, {
    targetEntity: "source_observation",
  })
  const bulk = await openBatchConfirmation(page, 133, "Confirm existing values")
  await bulk
    .getByRole("button", { name: "Preview affected rows", exact: true })
    .click()
  await expect(bulk).toContainText("1.125000")
  await expect(bulk).toContainText("8000.000000")
  expect(server.writes()).toBe(0)
  await bulk
    .getByRole("button", { name: "Save review for 133 rows", exact: true })
    .click()
  await expect
    .poll(() => [...server.items.values()].filter((row) => row.state === "confirmed").length)
    .toBe(133)
  await expect(page.getByRole("region", { name: "Saved review results", exact: true }))
    .toContainText("Saved")
  expect(server.requests).toHaveLength(1)
  expect(JSON.parse(server.requests[0]!).decisions).toHaveLength(133)
  for (const original of originals) {
    const saved = server.items.get(original.id)!
    expect(saved.values).toEqual(original.values)
    expect(saved.source).toEqual(original.source)
    expect(saved.confirmedFields?.slice().sort())
      .toEqual(original.source.fields.map((field) => field.key).sort())
    expect(saved.revision).toBe(2)
  }
  await page.screenshot({
    path: testInfo.outputPath("multi-entry-saved-results.png"),
    fullPage: true,
  })
  await page.reload()
  const summary = page.getByRole("region", { name: "Review progress and scope" })
  await expect(summary.getByText("2022-06-13 to 2022-06-18")).toBeVisible()
  await expect(page.getByRole("button", { name: /Continue import/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Connect reviewed source" })).toBeVisible()
  expect(server.writes()).toBe(133)
})

test("confirmation skips an unknown row and a held row stays unchanged", async ({ page }) => {
  const rows = [volumeSource(0), volumeSource(1), volumeSource(2)]
  rows[1].values.period_end = null
  const originals = structuredClone(rows)
  const server = await mockReview(page, rows, { targetEntity: "source_observation" })
  const bulk = await openBatchConfirmation(page, 3, "Confirm existing values")
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await expect(bulk).toContainText("Report period end")
  await bulk.getByRole("button", { name: "Hold Historical breast volume 3", exact: true }).click()
  await bulk.getByRole("button", { name: "Save review for 1 rows", exact: true }).click()
  await expect.poll(() => server.writes()).toBe(1)
  expect(server.items.get("1")?.state).toBe("confirmed")
  expect(server.items.get("2")).toEqual(originals[1])
  expect(server.items.get("3")).toEqual(originals[2])
  expect(JSON.parse(server.requests[0]!).decisions.map((row: ReviewDecision) => row.itemId))
    .toEqual(["1"])
})

test("confirm selected fields retains different prices and keeps unknown quantities unresolved", async ({ page }) => {
  const rows = [volumeSource(0), volumeSource(1)]
  rows[0].values.quantity = null
  rows[0].confirmedFields = ["source_unit"]
  const originals = structuredClone(rows)
  const server = await mockReview(page, rows, { targetEntity: "source_observation" })
  const bulk = await openBatchConfirmation(page, 2, "Confirm selected fields")
  await bulk.getByRole("checkbox", {
    name: "Confirm existing Recorded sales unit price (RWF/kg)", exact: true,
  }).check()
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await expect(bulk).toContainText("8000.000000")
  await expect(bulk).toContainText("8001.000000")
  await bulk.getByRole("button", { name: "Save review for 2 rows", exact: true }).click()
  await expect.poll(() => server.writes()).toBe(2)
  for (const original of originals) {
    const saved = server.items.get(original.id)!
    expect(saved.values).toEqual(original.values)
    expect(saved.state).toBe("needs_review")
    expect(saved.confirmedFields?.slice().sort())
      .toEqual([...original.confirmedFields!, "unit_price"].sort())
  }
  expect(server.items.get("1")?.values.quantity).toBeNull()
  expect(server.items.get("1")?.values.source_unit).toBe("kg")
})

test("a stale confirmation preview saves no rows", async ({ page }) => {
  const rows = [volumeSource(0), volumeSource(1)]
  const originals = structuredClone(rows)
  const server = await mockReview(page, rows, { stale: true, targetEntity: "source_observation" })
  const bulk = await openBatchConfirmation(page, 2, "Confirm existing values")
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await bulk.getByRole("button", { name: "Save review for 2 rows", exact: true }).click()
  await expect(bulk.getByRole("alert")).toContainText("This item changed")
  expect(server.writes()).toBe(0)
  expect([...server.items.values()]).toEqual(originals)
  await expect(page.getByRole("region", { name: "Saved review results", exact: true })).toHaveCount(0)
})

test("bulk row confirmation cannot bypass named product-reference validation", async ({ page }) => {
  const item = source()
  Object.assign(item.values, {
    quantity: "1",
    cost_price: "3000",
    source_unit: "pack",
    category_id: "999",
  })
  const server = await mockReview(page, [item])
  const bulk = await openBatchConfirmation(page, 1, "Confirm existing values")
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await bulk.getByRole("button", { name: "Save review for 1 rows", exact: true }).click()
  await expect(bulk.getByRole("alert")).toContainText(/category|reference/i)
  expect(server.writes()).toBe(0)
  expect(server.requests).toEqual([])
  expect(server.items.get(item.id)?.state).toBe("needs_review")
})

test("a committed product confirmation retries without requiring a new reference lookup", async ({ page }) => {
  const item = source()
  Object.assign(item.values, {
    quantity: "1",
    cost_price: "3000",
    source_unit: "pack",
  })
  const server = await mockReview(page, [item], { loseBulkReply: true })
  const bulk = await openBatchConfirmation(page, 1, "Confirm existing values")
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await bulk.getByRole("button", { name: "Save review for 1 rows", exact: true }).click()
  await expect(bulk.getByRole("button", {
    name: "Retry same review submission", exact: true,
  })).toBeVisible()
  expect(server.writes()).toBe(1)
  server.denyProductReferences()
  await bulk.getByRole("button", {
    name: "Retry same review submission", exact: true,
  }).click()
  await expect(page.getByRole("region", { name: "Saved review results", exact: true }))
    .toContainText("Saved")
  expect(server.requests).toHaveLength(2)
  expect(server.requests[1]).toBe(server.requests[0])
  expect(server.writes()).toBe(1)
  expect(server.items.get(item.id)?.revision).toBe(2)
})

for (const receipt of ["lost", "incomplete"] as const) {
  test(`${receipt} confirmation receipt retries the exact submission without duplicate decisions`, async ({ page }) => {
    const rows = [volumeSource(0), volumeSource(1)]
    const server = await mockReview(page, rows, {
      targetEntity: "source_observation",
      loseBulkReply: receipt === "lost",
      incompleteBulkReceipt: receipt === "incomplete",
    })
    const bulk = await openBatchConfirmation(page, 2, "Confirm existing values")
    await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
    await bulk.getByRole("button", { name: "Save review for 2 rows", exact: true }).click()
    await expect(bulk.getByRole("button", {
      name: "Retry same review submission", exact: true,
    })).toBeVisible()
    await expect(bulk.getByRole("button", { name: "Edit correction", exact: true })).toBeDisabled()
    await bulk.getByRole("button", {
      name: "Retry same review submission", exact: true,
    }).click()
    await expect(page.getByRole("region", { name: "Saved review results", exact: true }))
      .toContainText("Saved")
    expect(server.requests).toHaveLength(2)
    expect(server.requests[1]).toBe(server.requests[0])
    expect(server.writes()).toBe(2)
    expect(server.items.get("1")?.revision).toBe(2)
    expect(server.items.get("2")?.revision).toBe(2)
  })
}

test("changing company discards the confirmation preview before any save", async ({ page }) => {
  const server = await mockReview(page, [volumeSource(0), volumeSource(1)], {
    targetEntity: "source_observation",
  })
  const bulk = await openBatchConfirmation(page, 2, "Confirm existing values")
  await bulk.getByRole("button", { name: "Preview affected rows", exact: true }).click()
  await page.getByRole("button", { name: "Change review company", exact: true }).click()
  await expect(bulk).not.toBeVisible()
  await expect(page.getByRole("cell", { name: "Historical breast volume 1", exact: true })).toHaveCount(0)
  expect(server.requests).toEqual([])
  expect(server.writes()).toBe(0)
})

async function importHandoffFixture(
  page: Page,
  options: { deferAnalysis?: boolean; startOnly?: boolean } = {},
) {
  await mockProductVocabulary(page)
  await mockCsvInspection(page, "draft-products.csv", "name,price,cost\nDraft product,12.50,8.25")
  const original = source()
  // The reviewed export goes straight through the native product preview.
  // Quantity and sale totals are review context, not product columns.
  const values = {
    ...original.values,
    name: "Reviewed sausage",
    active: "true",
    quantity: "1",
    unit_price: "4800",
    amount: "4800",
    sale_price: "4800",
    cost_price: "3000",
    source_unit: "pack",
  }
  const item: ReviewRow = {
    ...original,
    source: {
      ...original.source,
      fields: [
        { key: "name", label: "Name", kind: "text", required: true, sourceValue: values.name },
        { key: "active", label: "Active", kind: "text", required: true, sourceValue: values.active },
        ...original.source.fields.map(field =>
          ["quantity", "unit_price", "amount"].includes(field.key) ? { ...field, export: false } : field,
        ),
      ],
      proposed: values,
    },
    values,
    state: "confirmed",
    revision: 2,
    reason: "Confirmed source values",
  }
  const detail: ReviewDetail = {
    id: "1",
    title: "Confirmed source",
    targetEntity: "product",
    sourceFile: "historic-shop.csv",
    items: [item],
    history: [],
  }
  const analyses: Array<{
    targetEntity: string
    headers: string[]
    csvText: string
  }> = []
  const previews: Array<{
    targetEntity: string
    headers: string[]
    rows: string[][]
    mapping: Record<string, string>
  }> = []
  const imports: Array<{
    requestId: string
    sourceAdmissionId: string
    csvData: string
    fileName: string
    params: { companyId: string; currencyId: string }
  }> = []
  const lookups: string[] = []
  let releaseAnalysis = () => {}
  let releaseImport = () => {}
  const analysisGate = new Promise<void>((resolve) => {
    releaseAnalysis = resolve
  })
  const importGate = new Promise<void>((resolve) => {
    releaseImport = resolve
  })
  if (!options.deferAnalysis) releaseAnalysis()
  const safety = { findings: [], blocked_cell_count: 0, is_safe_for_ai: true }
  await page.route("**/api/query/**", (route) => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith("/companies")
      ? [
          {
            id: 9001,
            organizationId: 8001,
            name: "Fixture company",
            currencyId: 9102,
          },
        ]
      : path.endsWith("/product-categories")
        ? [{ id: 12, organizationId: 8001, name: "Historic products" }]
        : path.endsWith("/uoms")
          ? [
              {
                id: 13,
                organizationId: 8001,
                name: "Kilogram",
                symbol: "kg",
                categoryId: 1,
              },
            ]
          : []
    return route.fulfill({ json: { data } })
  })
  await page.route("**/api/import-reviews**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/1")
        ? detail
        : {
            data: [
              {
                id: "1",
                title: detail.title,
                pending: 0,
                total: 1,
                confirmed: 1,
                excluded: 0,
                targetEntity: "product",
                sourceFile: detail.sourceFile,
              },
            ],
          },
    }),
  )
  await page.route("**/api/ai/import/analyze", async (route) => {
    const body = route.request().postDataJSON() as (typeof analyses)[number]
    analyses.push(body)
    await analysisGate
    const target = (header: string) =>
      header === "price"
        ? "sale_price"
        : header === "cost"
          ? "cost_price"
          : header
    await route.fulfill({
      json: {
        target_entity: body.targetEntity,
        mappings: body.headers
          .filter((header) => !header.startsWith("_"))
          .map((header) => ({
            source_column: header,
            target_field: target(header),
            confidence: 1,
            required: ["name", "sale_price", "cost_price"].includes(
              target(header),
            ),
          })),
        unmapped_source_columns: body.headers.filter((header) =>
          header.startsWith("_"),
        ),
        unmapped_target_fields: [],
        metadata_suggestions: [],
        structure: {
          column_count: body.headers.length,
          sample_row_count: 1,
          duplicate_headers: [],
          empty_columns: [],
          delimiter_hint: ",",
        },
        safety,
        warnings: [],
      },
    })
  })
  await page.route("**/api/ai/import/preview", (route) => {
    const body = route.request().postDataJSON() as (typeof previews)[number]
    previews.push(body)
    return route.fulfill({
      json: {
        target_entity: body.targetEntity,
        rows: body.rows.map((row) =>
          Object.fromEntries(
            body.headers.flatMap((header, index) =>
              body.mapping[header] && body.mapping[header] !== "__skip__"
                ? [[body.mapping[header], row[index]]]
                : [],
            ),
          ),
        ),
        validation_errors: [],
        safety,
        warnings: [],
      },
    })
  })
  await page.route("**/api/import/product**", async (route) => {
    if (route.request().method() === "POST") {
      imports.push(route.request().postDataJSON())
      await importGate
      return route.abort("connectionreset")
    }
    lookups.push(new URL(route.request().url()).pathname)
    return route.fulfill({
      status: 404,
      json: {
        error:
          "This submission is not visible yet. Retry the same import request to recover its result.",
      },
    })
  })
  await page.goto("/import-review")
  await page
    .getByRole("button", { name: "Open import handoff fixture" })
    .click()
  const continuation = page.getByRole("button", {
    name: "Continue import (1 confirmed)",
    exact: true,
  })
  const wizard = page.getByTestId("guided-import-wizard")
  const sourceName = (name: string) =>
    wizard.getByTestId("guided-import-source-summary").getByRole("button", {
      name: `Show original filename: ${name}`,
      exact: true,
    })
  if (!options.startOnly) {
    await page.getByRole("button", { name: "Confirmed source (0 to review)", exact: true }).click()
    await expect(continuation).toBeEnabled()
    await wizard.getByTestId("guided-import-entity").click()
    await page.getByRole("option", { name: "Products", exact: true }).click()
    await wizard.getByTestId("guided-import-file").setInputFiles({
      name: "draft-products.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("name,price,cost\nDraft product,12.50,8.25"),
    })
    await expect(sourceName("draft-products.csv")).toBeVisible()
  }
  return {
    wizard,
    sourceName,
    continuation,
    analyses,
    previews,
    imports,
    lookups,
    releaseAnalysis,
    releaseImport,
  }
}

test("guided Sale order import previews a published custom column and submits it with the original admission", async ({
  page,
}) => {
  const { wizard } = await importHandoffFixture(page)
  const name = "sales-register.csv"
  const csv = "name,partner_id,Route to market,Original comment\nApril order,42,Wholesale,Original-only detail"
  await mockCsvInspection(page, name, csv)
  await page.route("**/api/sales/order-custom-fields", (route) =>
    route.fulfill({
      json: {
        fields: [{ key: "custom:sales_channel", label: "Sales channel", type: "Text", options: [], showInList: false }],
        values: [],
      },
    }),
  )
  await page.route("**/api/import/sale_order", (route) =>
    route.fulfill({
      status: 202,
      json: {
        ok: true,
        entity: "sale_order",
        requestId: route.request().postDataJSON().requestId,
        jobId: "123",
        status: "pending",
        totalRows: 1,
        rowsImported: 0,
        errorRows: 0,
        errors: [],
        errorsRedacted: false,
      },
    }),
  )
  await wizard.getByTestId("guided-import-entity").click()
  await page.getByRole("option", { name: "Sale orders", exact: true }).click()
  await wizard.getByTestId("guided-import-file").setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  })
  await wizard.getByRole("button", { name: "Analyze with AI", exact: true }).click()

  const mapping = wizard.getByTestId("guided-import-mapping")
  await mapping.getByRole("combobox", { name: "Route to market", exact: true }).click()
  await page.getByRole("option", { name: /Sales channel.*custom:sales_channel/ }).click()
  await mapping.getByRole("combobox", { name: "Original comment", exact: true }).click()
  await page.getByRole("option", { name: "Keep with source", exact: true }).click()

  const previewRequest = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/ai/import/preview",
  )
  await wizard.getByRole("button", { name: "Preview import", exact: true }).click()
  const preview = (await previewRequest).postDataJSON()
  expect(preview.mapping).not.toHaveProperty("Route to market")
  expect(preview.headers).not.toContain("Route to market")
  await expect(wizard.getByTestId("guided-import-custom-fields-preview")).toContainText("Wholesale")

  const submission = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/import/sale_order" && request.method() === "POST",
  )
  await wizard.getByRole("button", { name: "Import", exact: true }).click()
  const body = (await submission).postDataJSON()
  expect(body).toMatchObject({ fileName: name, sourceAdmissionId: SOURCE_ADMISSION_ID })
  const derivative = parseCsvText(body.csvData)
  expect(derivative.headers).not.toContain("Original comment")
  expect(derivative.rows[0]?.[derivative.headers.indexOf("custom:sales_channel")]).toBe("Wholesale")
  await expect(wizard.getByRole("button", { name: "Check import result", exact: true })).toBeVisible()
})

test("connected Sales review retains an opaque proposal and retries the same revision after reload", async ({ page }) => {
  const { wizard } = await importHandoffFixture(page, { startOnly: true })
  const fileName = "sales-workbook.csv"
  const csv = "name,partner_id,client_order_ref\nApril order,42,001"
  const workbookId = "b".repeat(32)
  const proposalId = "c".repeat(32)
  const sourceSha256 = createHash("sha256").update(csv).digest("hex")
  const proposal = { workbookId, proposalId, expectedRevision: 0, fileName, sourceSha256,
    rowKeyColumn: "client_order_ref", rows: [{ rowKey: "001", sourceRow: 2, state: "new" }] }
  const apply: unknown[] = []
  await mockCsvInspection(page, fileName, csv)
  await page.route("**/api/import/sale-order-workbooks**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith("/preview")) {
      expect(request.postDataJSON()).toEqual({
        companyId: 9001, sourceAdmissionId: SOURCE_ADMISSION_ID, fileName,
        rowKeyColumn: "client_order_ref", name: fileName, expectedRevision: 0,
        mapping: { name: "name", partner_id: "partner_id", client_order_ref: "client_order_ref" },
      })
      return route.fulfill({ json: proposal })
    }
    if (url.pathname.endsWith(`/proposals/${proposalId}`)) {
      expect(url.searchParams.get("companyId")).toBe("9001")
      return route.fulfill({ json: proposal })
    }
    if (url.pathname.endsWith(`/${workbookId}/apply`)) {
      apply.push(request.postDataJSON())
      if (apply.length === 1) return route.abort("connectionreset")
      return route.fulfill({ json: { workbookId, revision: 1, sourceSha256, fileName,
        rows: [{ rowKey: "001", orderId: "43", sourceRow: 2, status: "created" }] } })
    }
    return route.fulfill({ json: { workbooks: [] } })
  })
  await wizard.getByTestId("guided-import-entity").click()
  await page.getByRole("option", { name: "Sale orders", exact: true }).click()
  await chooseOption(wizard.getByRole("combobox", { name: "Workbook connection" }), "new")
  await wizard.getByTestId("guided-import-file").setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(csv) })
  await chooseOption(wizard.getByRole("combobox", { name: "Stable row key" }), "client_order_ref")
  await wizard.getByRole("button", { name: "Analyze with AI", exact: true }).click()
  await wizard.getByRole("button", { name: "Compare workbook revision", exact: true }).click()
  const review = wizard.getByTestId("guided-workbook-preview")
  await expect(review).toContainText("001")
  const submit = review.getByRole("button", { name: "Apply workbook revision" })
  await expect(submit).toBeDisabled()
  await review.getByRole("checkbox").check()
  await submit.click()
  await expect.poll(() => apply.length).toBe(1)
  const retained = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.endsWith(":workbook-proposal"))
    return key ? JSON.parse(localStorage.getItem(key)!) : null
  })
  expect(retained).toEqual({ workbookId, proposalId })

  await page.reload()
  await page.getByRole("button", { name: "Open import handoff fixture" }).click()
  await expect(review).toContainText("001")
  await expect(submit).toBeDisabled()
  await review.getByRole("checkbox").check()
  await submit.click()
  await expect(wizard.getByText("Workbook revision 1 saved.", { exact: false })).toBeVisible()
  expect(apply).toEqual([
    { companyId: 9001, proposalId },
    { companyId: 9001, proposalId },
  ])
})

test("review handoff keeps the selected file and edited mapping on cancel, and replaces only a confirmed idle draft", async ({
  page,
}) => {
  const fixture = await importHandoffFixture(page)
  const { wizard, sourceName, continuation } = fixture
  try {
    await wizard
      .getByRole("button", { name: "Analyze with AI", exact: true })
      .click()
    const mapping = wizard.getByTestId("guided-import-mapping")
    await expect(mapping).toBeVisible()
    const price = mapping
      .getByRole("cell", { name: "price", exact: true })
      .locator("..")
      .getByRole("combobox")
    await price.click()
    await page.getByRole("option", { name: "metadata", exact: true }).click()
    await continuation.click()
    const confirmation = page.getByTestId("confirm-dialog")
    await expect(confirmation).toContainText(
      "Your current file, mapping and preview will be replaced",
    )
    await page.getByTestId("confirm-dialog-cancel").click()
    await expect(confirmation).toBeHidden()
    await expect(sourceName("draft-products.csv")).toBeVisible()
    await expect(price).toContainText("metadata")
    const previewButton = wizard.getByRole("button", {
      name: "Preview import",
      exact: true,
    })
    await previewButton.click()
    await expect(
      wizard.getByText("Map one distinct source column each to sale_price and cost_price."),
    ).toBeVisible()
    expect(fixture.previews).toHaveLength(0)

    await price.click()
    await page.getByRole("option", { name: "sale_price", exact: true }).click()
    await previewButton.click()
    const preview = wizard.getByTestId("guided-import-preview")
    await expect(preview).toBeVisible()
    expect(fixture.previews).toMatchObject([
      {
        targetEntity: "product",
        headers: ["name", "price", "cost"],
        rows: [["Draft product", "12.50", "8.25"]],
        mapping: { name: "name", price: "list_price", cost: "__skip__" },
      },
    ])
    await expect(preview.getByText("12.50", { exact: true })).toBeVisible()
    await expect(preview.getByText("8.25", { exact: true })).toBeVisible()
    expect(fixture.analyses).toHaveLength(1)
    expect(fixture.imports).toEqual([])

    await continuation.click()
    await page.getByTestId("confirm-dialog-confirm").click()
    await expect(sourceName("reviewed-1.csv")).toBeVisible()
    await expect(sourceName("draft-products.csv")).toHaveCount(0)
    await expect(preview).toBeHidden()
    await expect(mapping).toBeHidden()
    await expect(wizard.getByRole("button", { name: "Analyze with AI", exact: true })).toHaveCount(0)
    await wizard
      .getByRole("button", { name: "Preview prepared product CSV", exact: true })
      .click()
    await expect(preview).toBeVisible()
    await expect(preview).toContainText("Reviewed sausage")
    await expect(preview).not.toContainText("Draft product")
    await expect(preview.getByRole("columnheader", { name: "sale_price" })).toBeVisible()
    await expect(preview.getByRole("columnheader", { name: "cost_price" })).toBeVisible()
    await expect(preview.getByText("4800", { exact: true })).toBeVisible()
    await expect(preview.getByText("3000", { exact: true })).toBeVisible()
    await expect(wizard.getByRole("button", { name: "Import", exact: true })).toBeEnabled()
    expect(fixture.analyses).toHaveLength(1)
    expect(fixture.previews).toHaveLength(1)
    expect(fixture.imports).toEqual([])
  } finally {
    fixture.releaseAnalysis()
    fixture.releaseImport()
    await page.unrouteAll({ behavior: "wait" })
  }
})

test("review handoff cannot replace a busy or unknown import and explicit recovery keeps the same request identity", async ({
  page,
}) => {
  const fixture = await importHandoffFixture(page, { deferAnalysis: true })
  const { wizard, sourceName, continuation } = fixture
  try {
    await wizard
      .getByRole("button", { name: "Analyze with AI", exact: true })
      .click()
    await expect.poll(() => fixture.analyses.length).toBe(1)
    await expect(continuation).toBeDisabled()
    await expect(
      page.getByTestId("import-review-handoff-status"),
    ).toContainText("Please wait")
    fixture.releaseAnalysis()
    await expect(wizard.getByTestId("guided-import-mapping")).toBeVisible()
    await expect(continuation).toBeEnabled()
    await wizard
      .getByRole("button", { name: "Preview import", exact: true })
      .click()
    await expect(wizard.getByTestId("guided-import-preview")).toBeVisible()
    await wizard.getByRole("button", { name: "Import", exact: true }).click()
    await expect.poll(() => fixture.imports.length).toBe(1)
    const submitted = fixture.imports[0]!
    expect(submitted.requestId).toMatch(/^[a-f0-9]{32}$/)
    expect(submitted.fileName).toBe("draft-products.csv")
    expect(submitted.sourceAdmissionId).toBe(SOURCE_ADMISSION_ID)
    expect(submitted.params).toEqual({ companyId: "9001", currencyId: "9102" })
    const submittedCsv = parseCsvText(submitted.csvData)
    expect(submittedCsv.rows).toHaveLength(1)
    expect(
      Object.fromEntries(
        submittedCsv.headers.map((header, index) => [
          header,
          submittedCsv.rows[0]![index],
        ]),
      ),
    ).toEqual({
      name: "Draft product",
      sale_price: "12.50",
      cost_price: "8.25",
    })
    await expect(continuation).toBeDisabled()
    await expect(
      page.getByTestId("import-review-handoff-status"),
    ).toContainText("Please wait")
    await expect(page.getByTestId("confirm-dialog")).toBeHidden()
    await expect(sourceName("draft-products.csv")).toBeVisible()

    fixture.releaseImport()
    const check = wizard.getByRole("button", {
      name: "Check import result",
      exact: true,
    })
    await expect(check).toBeEnabled()
    await expect(continuation).toBeDisabled()
    await expect(
      page.getByTestId("import-review-handoff-status"),
    ).toContainText("Check the current import result")
    await check.click()
    await expect.poll(() => fixture.lookups.length).toBe(1)
    expect(fixture.lookups[0]).toBe(
      `/api/import/product/requests/${submitted.requestId}`,
    )
    await expect(check).toBeEnabled()
    await expect(continuation).toBeDisabled()
    await wizard
      .getByRole("button", { name: "Retry same submission", exact: true })
      .click()
    await expect.poll(() => fixture.imports.length).toBe(2)
    expect(fixture.imports[1]).toEqual(submitted)
    await expect(check).toBeEnabled()
    await expect(continuation).toBeDisabled()
    await expect(sourceName("draft-products.csv")).toBeVisible()
    await expect(page.getByTestId("confirm-dialog")).toBeHidden()
  } finally {
    fixture.releaseAnalysis()
    fixture.releaseImport()
    await page.unrouteAll({ behavior: "wait" })
  }
})

test("a saved issue reopens on another device without replaying a decision", async ({ context, page }) => {
  // Three devices each load the uncached fixture.
  test.setTimeout(90_000)
  let saved: Record<string, unknown> | null = null
  let item = source()
  let checkpointWrites = 0
  const setup = async (target: Page) => {
    await mockReview(target, [item])
    await target.route("**/api/import-tasks/" + "e".repeat(32) + "/review-checkpoint**", async route => {
      if (route.request().method() === "PUT") {
        const { companyId, expectedRevision, ...position } = route.request().postDataJSON()
        expect(companyId).toBe(9001)
        expect(expectedRevision).toBe(0)
        expect(position).toMatchObject({ reviewId: "1", itemId: "11", itemRevision: 1 })
        saved = { ...position, revision: 1 }
        checkpointWrites += 1
      }
      await route.fulfill({ json: {
        organizationId: "8001", companyId: "9001", taskId: "e".repeat(32), checkpoint: saved,
        status: !saved ? "empty" : saved.itemRevision === item.revision ? "saved" : "stale",
      } })
    })
    await target.goto("/import-review")
    await target.getByRole("button", { name: "Open review checkpoint fixture" }).click()
  }
  await setup(page)
  await page.getByRole("button", { name: "Review and correct", exact: true }).click()
  await page.getByRole("button", { name: "Save my place" }).click()
  await expect(page.getByText("Review position saved.")).toBeVisible()

  const recipient = await context.newPage()
  await setup(recipient)
  await recipient.getByRole("button", { name: "Change review actor" }).click()
  await recipient.getByRole("button", { name: "Resume saved issue" }).click()
  await expect(recipient.locator('[data-state="selected"]').filter({ hasText: "Synthetic sausage" })).toBeVisible()
  expect(checkpointWrites).toBe(1)

  item = { ...item, revision: 2 }
  const stale = await context.newPage()
  await setup(stale)
  await expect(stale.getByText("The saved issue has changed.", { exact: false })).toBeVisible()
  await expect(stale.getByRole("button", { name: "Resume saved issue" })).toHaveCount(0)
  expect(checkpointWrites).toBe(1)
})

test("guided Sale order workbook lets users choose a sheet and confirm its saved formula results", async ({ page }) => {
  const { wizard } = await importHandoffFixture(page)
  const file = await readFile("../../api-server/tests/fixtures/sales-formula-sheets.xlsx")
  const sourceSha256 = createHash("sha256").update(file).digest("hex")
  const digest = "f".repeat(64)
  const confirmations: string[] = []
  await page.route("**/api/import/inspect-file?*workbookReview=sale_order*", (route) => {
    const query = new URL(route.request().url()).searchParams
    expect(route.request().postDataBuffer()).toEqual(file)
    const base = { sourceSha256, companyId: "9001", format: "xlsx", policyVersion: "sales-workbook-cached-v1" }
    if (!query.has("worksheetIndex"))
      return route.fulfill({ json: { ...base, worksheetNames: ["Summary", "Orders"] } })
    expect(query.get("worksheetIndex")).toBe("1")
    const confirmed = query.get("reviewedWorkbookSha256")
    if (confirmed) confirmations.push(confirmed)
    return route.fulfill({ json: {
      ...base, sheetName: "Orders", worksheetIndex: 1, workbookReviewSha256: digest,
      workbookReview: { containsVba: false, formulas: [{ cell: "B8", formula: "40+1", savedValue: "42" }] },
      csvText: '"name","partner_id"\n"April order","42"\n', headers: ["name", "partner_id"], rows: [["April order", "42"]],
      ...(confirmed === digest ? { sourceAdmissionId: SOURCE_ADMISSION_ID } : {}),
    } })
  })
  await wizard.getByTestId("guided-import-entity").click()
  await page.getByRole("option", { name: "Sale orders", exact: true }).click()
  await wizard.getByTestId("guided-import-file").setInputFiles({
    name: "orders.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file,
  })
  await chooseOption(wizard.getByRole("combobox", { name: "Choose a worksheet from orders.xlsx" }), "1")
  const evidence = wizard.getByTestId("sales-workbook-formula-review")
  const formula = evidence.getByRole("row", { name: /B8/ })
  await expect(formula).toContainText("=40+1")
  await expect(formula).toContainText("42")
  await expect(wizard.getByRole("button", { name: "Analyze with AI", exact: true })).toHaveCount(0)
  await evidence.getByRole("button", { name: "Use these saved values" }).click()
  await expect(wizard.getByTestId("guided-import-source-summary")).toContainText("Orders")
  await expect(wizard.getByRole("button", { name: "Analyze with AI", exact: true })).toBeEnabled()
  expect(confirmations).toEqual([digest])
})

test("connected Sales workbook requires confirmation before publishing to Drive", async ({ page }) => {
  const { wizard } = await importHandoffFixture(page, { startOnly: true })
  const workbookId = "a".repeat(32)
  const digest = "c".repeat(64)
  const workbook = {
    id: workbookId, name: "Sales source", rowKeyColumn: "Ref", revision: 1,
    mapping: { Customer: "partner_id" }, fileName: "Orders.xlsx", sourceSha256: digest,
    sheetName: "Orders", rows: [{ rowKey: "S1", orderId: "23", status: "updated", sourceRow: 2 }],
  }
  await page.route("**/api/import/sale-order-workbooks**", route => route.fulfill({ json: { workbooks: [workbook] } }))
  const file = await readFile("../../api-server/tests/fixtures/sales-formula-sheets.xlsx")
  const pulledDigest = createHash("sha256").update(file).digest("hex")
  await page.route("**/api/import/inspect-file?*workbookReview=sale_order*", route => {
    expect(route.request().postDataBuffer()).toEqual(file)
    return route.fulfill({ json: { sourceSha256: pulledDigest, companyId: "9001", format: "xlsx",
      policyVersion: "sales-workbook-cached-v1", worksheetNames: ["Summary", "Orders"] } })
  })
  let previews = 0
  let publications = 0
  await page.route(`**/api/documents/workbook-remote/${workbookId}/*`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    expect(url.searchParams.get("companyId")).toBe("9001")
    switch (url.pathname.split("/").at(-1)) {
      case "status": return route.fulfill({ json: { documentId: null } })
      case "bind":
        expect(request.postDataJSON()).toEqual({ documentId: "201" })
        return route.fulfill({ json: { documentId: "201" } })
      case "pull": return route.fulfill({ json: { name: "Orders.xlsx", sha256: pulledDigest, contentBase64: file.toString("base64") } })
      case "preview":
        expect(request.postDataJSON()).toEqual({ field: "importStatus", valueHeader: "Import result" })
        previews++
        return route.fulfill({ json: { reviewId: `review-${previews}`, outputSha256: digest,
          changes: [{ key: "S1", coordinate: "C2", previous: "created", value: "updated" }] } })
      case "publish":
        expect(request.postDataJSON()).toEqual({ reviewId: `review-${previews}`, expectedOutputSha256: digest })
        publications++
        if (publications === 1) return route.fulfill({ status: 409, json: { error: "The Drive workbook changed." } })
        return route.fulfill({ json: { publishedSha256: digest, replayed: false } })
      default: return route.fulfill({ status: 404, json: { error: "unexpected test route" } })
    }
  })
  await wizard.getByTestId("guided-import-entity").click()
  await page.getByRole("option", { name: "Sale orders", exact: true }).click()
  await chooseOption(wizard.getByRole("combobox", { name: "Workbook connection" }), workbookId)
  const panel = wizard.getByRole("group", { name: "Original Google Drive workbook" })
  await panel.getByLabel("Linked document ID").fill("201")
  await panel.getByRole("button", { name: "Connect original" }).click()
  await panel.getByRole("combobox", { name: "Write to original" }).click()
  await page.getByRole("option", { name: "Import result", exact: true }).click()
  await panel.getByLabel("Workbook column").fill("Import result")
  const preview = panel.getByRole("button", { name: "Preview changes" })
  const publish = panel.getByRole("button", { name: "Confirm write to original file" })
  await preview.click()
  await expect(panel.getByRole("row", { name: "C2 S1 created updated" })).toBeVisible()
  expect(publications).toBe(0)
  await publish.click()
  await expect(panel.getByText("The Drive workbook changed.", { exact: true })).toBeVisible()
  await expect(publish).toHaveCount(0)
  await preview.click()
  await publish.click()
  await expect(panel.getByText("Reviewed changes saved to the original Drive workbook.", { exact: true })).toBeVisible()
  expect(publications).toBe(2)
  await panel.getByRole("button", { name: "Pull latest for review" }).click()
  await expect(wizard.getByRole("combobox", { name: "Choose a worksheet from Orders.xlsx" })).toBeVisible()
  expect(publications).toBe(2)
})

test("connected Sales review opens an earlier original from the Documents library", async ({ page }) => {
  const workbookId = "c".repeat(32)
  const checksum = "e".repeat(64)
  const scope = { companyId: "9001", organizationId: "8001", hasMore: false }
  await page.route("**/api/sales-workbook-directory?**", route => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get("companyId")).toBe("9001")
    return route.fulfill({ json: { ...scope, workbooks: [{ id: workbookId, name: "Branch sales", revision: 2 }] } })
  })
  await page.route("**/api/sales-workbook-directory/*/versions?**", route => route.fulfill({ json: {
    ...scope, workbookId, versions: [
      { revision: 2, jobId: "18", sha256: "d".repeat(64), fileName: "June.xlsx" },
      { revision: 1, jobId: "17", sha256: checksum, fileName: "May.xlsx" },
    ],
  } }))
  await page.goto("/import-review")
  await page.getByRole("button", { name: "Open workbook library fixture" }).click()
  await expect(page.getByRole("link", { name: "Branch sales" })).toHaveAttribute("href", new RegExp(workbookId))
  await page.getByRole("button", { name: "Version history (2)" }).click()
  await expect(page.getByRole("link", { name: "May.xlsx" })).toHaveAttribute("href",
    `/api/import/sale-order-workbooks/${workbookId}/source?companyId=9001&revision=1&sha256=${checksum}`)
  await expect(page.getByRole("link", { name: "June.xlsx" })).toBeVisible()
})

test("linked workbook automation hands a prepared revision to its reviewer and requires the saved-value acknowledgment", async ({ page }) => {
  const { wizard } = await importHandoffFixture(page, { startOnly: true })
  const workbookId = "e".repeat(32), proposalId = "b".repeat(32), sourceSha256 = "d".repeat(64), evidence = "c".repeat(64)
  const workbook = { id: workbookId, name: "Sales Ledger", revision: 1, rowKeyColumn: "Ref",
    sourceSha256: "f".repeat(64), mapping: { Customer: "partner_id" }, sheetName: "Orders", rows: [] }
  const proposal = { workbookId, proposalId, expectedRevision: 1, fileName: "Sales.xlsx", sourceSha256, sheetName: "Orders",
    workbookReviewSha256: evidence, workbookReview: { containsVba: false, formulas: [{ cell: "C2", formula: "2+3", savedValue: "5" }] },
    rows: [{ state: "changed", rowKey: "S1", sourceRow: 2, orderId: "9",
      changes: [{ field: "custom:quantity", before: "3", after: "5", erp: "3" }] }] }
  let applies = 0, grant = false
  await page.route("**/api/ai/workbooks/prepare", route => {
    expect(route.request().postDataJSON()).toEqual({ companyId: 9001, workbookId })
    return route.fulfill({ json: { status: "unchanged", workbookId, expectedRevision: 1, sourceSha256: workbook.sourceSha256 } })
  })
  await page.route("**/api/import/sale-order-workbooks**", route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith("/apply")) {
      expect(route.request().postDataJSON()).toEqual({ companyId: 9001, proposalId, reviewedWorkbookSha256: evidence })
      applies++
      return route.fulfill({ json: { workbookId, revision: 2, sourceSha256, rows: [] } })
    }
    expect(url.searchParams.get("companyId")).toBe("9001")
    if (url.pathname.endsWith(`/proposals/${proposalId}`)) return route.fulfill({ json: proposal })
    return route.fulfill({ json: { workbooks: [workbook] } })
  })
  await page.route(`**/api/documents/workbook-remote/${workbookId}/*`, route => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1)
    if (action === "status") return route.fulfill({ json: { documentId: "201" } })
    if (action === "watch-status") return route.fulfill({ json: { available: false, state: "off", expiresAt: null, lastChangeAt: null } })
    expect(new URL(route.request().url()).searchParams.get("companyId")).toBe("9001")
    if (action === "automation-enable" || action === "automation-disable") {
      expect(route.request().method()).toBe("POST")
      grant = action === "automation-enable"
    } else {
      expect(action).toBe("automation-status")
      expect(route.request().method()).toBe("GET")
    }
    return route.fulfill({ json: { enabled: grant, lastCheckedAt: null, nextCheckAt: null, proposalId: grant ? proposalId : null,
      lastOutcome: grant ? "prepared" : null } })
  })
  await wizard.getByTestId("guided-import-entity").click()
  await page.getByRole("option", { name: "Sale orders", exact: true }).click()
  await chooseOption(wizard.getByRole("combobox", { name: "Workbook connection" }), workbookId)
  const panel = wizard.getByRole("region", { name: "Automatic review preparation" })
  await panel.getByRole("button", { name: "Prepare a review now" }).click()
  await expect(panel.getByText("The original matches the approved revision.")).toBeVisible()
  expect(grant).toBe(false)
  await panel.getByRole("button", { name: "Enable automatic reviews" }).click()
  const link = panel.getByRole("link", { name: "Review proposed changes" })
  const expected = `/settings?section=imports&workbookId=${workbookId}&companyId=9001&proposalId=${proposalId}#guided-import`
  await expect(link).toHaveAttribute("href", expected)
  await panel.getByRole("button", { name: "Turn off automatic reviews" }).click()
  await expect(link).toHaveCount(0)
  expect(grant).toBe(false)
  expect(applies).toBe(0)

  const localDraftKey = `lumiere.import-recovery.v1:${"ab".repeat(32)}:8001:9001:workbook-proposal`
  const localDraft = JSON.stringify({ workbookId: "2".repeat(32), proposalId: "3".repeat(32) })
  await page.evaluate(([key, draft]) => localStorage.setItem(key!, draft!), [localDraftKey, localDraft])
  await page.goto(expected.replace("/settings?", "/import-review?"))
  await page.getByRole("button", { name: "Open import handoff fixture" }).click()
  const review = wizard.getByTestId("guided-workbook-preview")
  const submit = review.getByRole("button", { name: "Apply workbook revision" })
  await expect(review.getByRole("row", { name: "C2 =2+3 5" })).toBeVisible()
  await review.locator("summary").filter({ hasText: "Field changes" }).click()
  await expect(review.getByText("custom:quantity")).toBeVisible()
  await review.getByRole("checkbox").last().check()
  await expect(submit).toBeDisabled()
  await review.getByLabel("I reviewed the selected worksheet and its saved values.").check()
  await submit.click()
  await expect(wizard.getByText("Workbook revision 2 saved.", { exact: false })).toBeVisible()
  expect(applies).toBe(1)
  expect(await page.evaluate(key => localStorage.getItem(key), localDraftKey)).toBe(localDraft)
})

test("workbook conflicts stay reachable beyond page four and reopen without consent", async ({ page }) => {
  const { wizard } = await importHandoffFixture(page, { startOnly: true })
  const workbookId = "e".repeat(32), proposalId = "b".repeat(32), sourceSha256 = "d".repeat(64)
  const workbook = { id: workbookId, name: "Sales Ledger", revision: 1, rowKeyColumn: "Ref",
    sourceSha256: "f".repeat(64), mapping: { Customer: "partner_id" }, sheetName: "Orders", rows: [] }
  const rows = Array.from({ length: 500 }, (_, i) => ({
    rowKey: `S-${i + 1}`, sourceRow: i + 1, orderId: String(i + 1),
    state: i === 400 || i === 496 ? "conflict" : "changed",
    changes: [{ field: "quantity", before: "12", erp: "15", after: "16" }],
  }))
  const proposal = { workbookId, proposalId, expectedRevision: 1, sourceSha256, rows }
  await page.route("**/api/import/sale-order-workbooks**", route => {
    const url = new URL(route.request().url())
    expect(route.request().method()).toBe("GET")
    return route.fulfill({ json: url.pathname.endsWith(`/proposals/${proposalId}`) ? proposal : { workbooks: [workbook] } })
  })
  await page.goto(`/import-review?section=imports&workbookId=${workbookId}&companyId=9001&proposalId=${proposalId}#guided-import`)
  const open = page.getByRole("button", { name: "Open import handoff fixture" })
  await open.click()
  const review = wizard.getByTestId("guided-workbook-preview")
  const selected = review.locator('tr[aria-current="true"]')
  await expect(selected).toContainText("S-401")
  await expect(selected.getByText("Last approved")).toBeVisible()
  await expect(selected.getByText("Sales now")).toBeVisible()
  await expect(selected.getByText("Worksheet")).toBeVisible()
  await review.getByRole("button", { name: "Next conflict" }).click()
  await expect(selected.getByRole("link")).toHaveAttribute("href", "/sales/orders/497")
  await page.reload()
  await open.click()
  await expect(selected).toContainText("S-497")
  await review.getByRole("button", { name: /All rows/ }).click()
  await expect(review.locator("tbody tr")).toHaveCount(100)
  await expect(review.getByRole("button", { name: "Apply workbook revision" })).toBeDisabled()
})
