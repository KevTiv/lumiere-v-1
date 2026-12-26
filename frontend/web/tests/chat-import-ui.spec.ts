import { createHash } from "node:crypto"
import { expect, test, type Locator, type Page } from "@playwright/test"
import type { ChatImportReviewedRecords } from "@lumiere/ui/lib/import-task-status"
import type { ChatImportTask as Task } from "../lib/chat-import-task"

// Production chat/task components, synthetic HTTP only. Original private farm
// files and deployed backend behavior are separate acceptance requirements.
type DecisionBody = {
  companyId: number; decisionId: string; expectedRevision: number;
  optionId: "prepare_import" | "inspect_only" | "other"; otherText?: string;
}

async function mockTasks(page: Page, options: {
  losePostReply?: boolean
  loseDecisionReply?: boolean
  seedPendingTask?: boolean
  waitForScan?: Promise<void>
  reviewedRecords?: () => ChatImportReviewedRecords | undefined
  coverage?: (task: Task) => Task["coverage"]
} = {}) {
  const tasks = new Map<string, Task>()
  const pending = ({
    requestId, companyId, conversationKey, files,
  }: {
    requestId: string; companyId: number; conversationKey: string
    files: { fileName: string; contentBase64: string }[]
  }): Task => ({
    requestId,
    companyId: String(companyId),
    conversationKey,
    status: "awaiting_decision",
    decision: {
      id: `${requestId}:purpose`, revision: 1, status: "pending",
      question: "How would you like to use these files?", allowOther: true,
      options: [{ id: "prepare_import", label: "Prepare an import for review" }, { id: "inspect_only", label: "Inspect files only" }],
      selectedOptionId: null, otherText: null, decisionId: null,
    },
    decisionReceipt: null,
    decisionHistory: [],
    createdAt: "2026-11-01T10:00:00Z",
    warnings: [],
    error: null,
    files: files.map((file, ordinal) => {
      const bytes = Buffer.from(file.contentBase64, "base64")
      return { ordinal, fileName: file.fileName, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }
    }),
    reviews: [],
  })
  if (options.seedPendingTask) {
    const task = pending({
      requestId: "a".repeat(32), companyId: 9001, conversationKey: "fixture-import-conversation",
      files: [{ fileName: "synthetic-farm-1.csv", contentBase64: Buffer.from("name\nEggs").toString("base64") }],
    })
    tasks.set(task.requestId, task)
  }
  const requests = {
    posts: 0, exactReads: 0, decisionReads: 0, preparations: 0, inspections: 0, businessWrites: 0,
    decisionPosts: [] as DecisionBody[], hideStoredTasks: false, savedReads: 0, resumePosts: 0,
    body: null as Record<string, unknown> | null,
  }
  const finishPreparation = (task: Task, preparing: boolean) => {
    if (preparing) requests.preparations += 1
    else requests.inspections += 1
    task.status = preparing ? "needs_review" : "inspection_ready"
    delete task.backgroundPreparation
    task.reviews = [{
      id: "71", title: preparing ? "Synthetic farm history" : "Synthetic file inspection",
      targetEntity: "source_observation", total: 15, pending: 15, confirmed: 0, excluded: 0,
    }]
    if (preparing && options.coverage) task.coverage = options.coverage(task)
  }
  await page.route("**/api/import-tasks**", async route => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/v1\//, "/api/")
    if (route.request().method() === "POST" && path.endsWith("/decision")) {
      const task = tasks.get(path.split("/")[3])
      const body = route.request().postDataJSON() as DecisionBody
      requests.decisionPosts.push(body)
      if (!task || requests.hideStoredTasks || task.companyId !== String(body.companyId)) return route.fulfill({ status: 403, json: { error: "This decision belongs to another actor or company." } })
      const replay = task.decisionHistory.find(receipt => receipt.decisionId === body.decisionId)
      if (replay) return route.fulfill({ json: { ...task, decisionReceipt: replay } })
      if (body.expectedRevision !== task.decision.revision) return route.fulfill({ status: 409, json: { error: "The question changed." } })
      if (body.optionId === "other" && !body.otherText?.trim()) return route.fulfill({ status: 400, json: { error: "Enter your instructions." } })
      const revision = body.expectedRevision + 1
      const receipt = { decisionId: body.decisionId, optionId: body.optionId, otherText: body.otherText ?? null, revision, createdAt: "2026-11-01T10:01:00Z" }
      task.decision = {
        ...task.decision, revision, status: body.optionId === "other" ? "pending" : "approved",
        selectedOptionId: body.optionId, otherText: body.otherText ?? null, decisionId: body.decisionId,
      }
      task.decisionReceipt = receipt
      task.decisionHistory.push(receipt)
      if (body.optionId !== "other") {
        finishPreparation(task, body.optionId === "prepare_import")
        task.warnings = ["Synthetic historical quantities require review; no current stock was created."]
      }
      if (options.loseDecisionReply) return route.abort("failed")
      return route.fulfill({ json: task })
    }
    if (route.request().method() === "POST" && path === "/api/import-tasks") {
      requests.posts += 1
      const body = route.request().postDataJSON() as {
        requestId: string; companyId: number; conversationKey: string;
        files: { fileName: string; contentBase64: string }[];
        initialMode?: "assess_import" | "inspect_only" | "prepare_import"
      }
      requests.body = body
      const task = pending(body)
      if (body.initialMode) {
        const optionId = body.initialMode === "assess_import" ? "prepare_import" : body.initialMode
        const receipt = {
          decisionId: "d".repeat(32), optionId, otherText: null,
          revision: 2, createdAt: "2026-11-01T10:00:00Z",
        }
        task.status = "saved"
        task.decision = { ...task.decision, revision: 2, status: "approved", selectedOptionId: optionId, decisionId: receipt.decisionId }
        task.decisionReceipt = receipt
        task.decisionHistory.push(receipt)
      }
      tasks.set(task.requestId, task)
      if (body.initialMode === "assess_import") {
        task.initialMode = body.initialMode
        if (options.waitForScan) {
          task.backgroundPreparation = true
          void options.waitForScan.then(() => finishPreparation(task, true))
        } else {
          finishPreparation(task, true)
        }
      }
      if (options.losePostReply) return route.abort("failed")
      return route.fulfill({ json: task })
    }
    if (route.request().method() === "GET" && path === "/api/import-tasks") {
      const conversationKey = url.searchParams.get("conversationKey")
      if (!conversationKey) requests.savedReads += 1
      return route.fulfill({ json: { tasks: requests.hideStoredTasks ? [] : [...tasks.values()].filter(task => task.companyId === url.searchParams.get("companyId") && (!conversationKey || task.conversationKey === conversationKey)), nextCursor: null } })
    }
    const requestId = path.split("/")[3]
    const task = tasks.get(requestId)
    requests.exactReads += 1
    if (path.includes("/workflow") && route.request().method() !== "GET") {
      requests.businessWrites += 1
      return route.fulfill({ status: 500, json: { error: "Source preparation must not dispatch ERP workflow actions" } })
    }
    if (!task || requests.hideStoredTasks || task.companyId !== url.searchParams.get("companyId")) return route.fulfill({ status: 404, json: { error: "Not found" } })
    if (path.endsWith("/runs") && route.request().method() === "GET") {
      return route.fulfill({ json: {
        runs: [], coverage: {
          reviewRowCount: task.reviews.reduce((sum, review) => sum + review.total, 0),
          verifiedRowCount: 0, complete: false,
        },
      } })
    }
    if (path.endsWith("/resume") && route.request().method() === "POST") {
      requests.resumePosts += 1
      if (task.status === "saved" && !task.backgroundPreparation) {
        finishPreparation(task, task.decision.selectedOptionId === "prepare_import")
      }
      return route.fulfill({ json: task })
    }
    if (path.includes("/workflow")) {
      if (!path.endsWith("/workflow")) return route.fulfill({ status: 404, json: { error: "No saved proposal request" } })
      return route.fulfill({ json: {
        version: 1, organizationId: "8001", companyId: task.companyId, requestId: task.requestId,
        capabilities: [], proposals: [], nativeResults: [], nativeResultsMore: false,
        reviewedRecords: options.reviewedRecords?.(),
      } })
    }
    const decisionId = url.searchParams.get("decisionId")
    if (decisionId) {
      requests.decisionReads += 1
      const receipt = task.decisionHistory.find(receipt => receipt.decisionId === decisionId)
      return receipt ? route.fulfill({ json: { ...task, decisionReceipt: receipt } }) : route.fulfill({ status: 404, json: { error: "Decision not accepted" } })
    }
    return route.fulfill({ json: { ...task, organizationId: "8001" } })
  })
  await page.route("**/api/import/*", route => {
    if (route.request().method() === "POST") requests.businessWrites += 1
    return route.fulfill({ status: 500, json: { error: "Preparation must not import records" } })
  })
  await page.route("**/api/import-recipes**", route => route.request().method() === "GET"
    ? route.fulfill({ json: { recipes: [] } })
    : route.fulfill({ status: 500, json: { error: "No recipe mutation is expected in this fixture" } }))
  return requests
}

async function openChat(page: Page) {
  await page.goto("/chat-import")
  await expect(page.getByTestId("erp-ai-chat-attach")).toBeEnabled()
  await expect(page.getByTestId("erp-ai-chat-input")).toHaveValue("")
}

async function dropCsvFiles(page: Page, count = 1) {
  await page.getByTestId("erp-ai-chat-panel").evaluate((panel, fileCount) => {
    const transfer = new DataTransfer()
    for (let index = 0; index < fileCount; index += 1) {
      transfer.items.add(new File(["date,description,quantity,amount\n2022-10-01,Sausage,8,4800\n"], `synthetic-farm-${index + 1}.csv`, { type: "text/csv" }))
    }
    panel.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }))
  }, count)
}

async function approvePreparation(page: Page) {
  await page.getByRole("button", { name: "Approve preparation", exact: true }).click()
  await expect(page.getByRole("button", { name: "Review Synthetic farm history", exact: true })).toBeVisible()
}

async function openFarmReview(page: Page) {
  // The saved receipt renders above the review button and can move it during a click.
  const receipt = page.getByRole("region", { name: "Saved import status" })
  await expect(receipt.getByRole("button", { name: "Check outcome", exact: true })).toBeEnabled()
  await page.getByRole("button", { name: "Review Synthetic farm history", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Review source and prepare import", exact: true })).toBeVisible()
  return dialog
}

async function expectPanelBelowImportTabs(workspace: Locator, stage: string) {
  const tabs = workspace.getByRole("tablist", { name: "Import task stages" })
  const panel = workspace.getByRole("tabpanel", { name: stage, exact: true })
  await expect(panel).toBeVisible()
  await expect.poll(async () => {
    const [tabBounds, panelBounds] = await Promise.all([
      tabs.boundingBox(),
      panel.boundingBox(),
    ])
    return tabBounds && panelBounds
      ? panelBounds.y - (tabBounds.y + tabBounds.height)
      : Number.NEGATIVE_INFINITY
  }).toBeGreaterThanOrEqual(0)
}

async function mockSourceReview(page: Page, inspection = false) {
  await page.route("**/api/query/**", route => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith("/companies") ? [{ id: 9001, organizationId: 8001, name: "Synthetic farm company", currencyId: 1 }] : []
    return route.fulfill({ json: { data } })
  })
  await page.route("**/api/bootstrap/currencies", route => route.fulfill({ json: { data: [{ id: "1", code: "RWF", decimalPlaces: 0 }] } }))
  const review = {
    id: "71", title: inspection ? "Synthetic file inspection" : "Synthetic farm history", targetEntity: "source_observation", sourceFile: "synthetic-farm-1.csv",
    total: 1, pending: inspection ? 0 : 1, confirmed: inspection ? 1 : 0, excluded: 0,
  }
  const source = {
    key: "historical-row-2", label: "Synthetic historical sausage",
    source: { file: "synthetic-farm-1.csv", row: 2, sha256: "a".repeat(64), rowBasis: "source_line" },
    issue: "Historical observation: actual weight remains unknown.",
    fields: [{ key: "quantity", label: "Recorded quantity", kind: "decimal", sourceValue: "8", required: false, export: false }],
    proposed: { quantity: inspection ? "8" : null },
  }
  await page.route("**/api/import-reviews**", route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/history")) return route.fulfill({ json: { history: [], nextBeforeRevision: null } })
    if (path.endsWith("/71")) return route.fulfill({ json: {
      ...review, history: [], items: [{
        id: "711", source, values: source.proposed, confirmedFields: inspection ? ["quantity"] : [], state: inspection ? "confirmed" : "needs_review",
        revision: inspection ? 2 : 1, reason: inspection ? "Verified observation only" : null, reviewedBy: inspection ? "ab".repeat(32) : null, reviewedAt: inspection ? "2026-11-01T10:05:00Z" : null,
      }],
    } })
    return route.fulfill({ json: { data: [review] } })
  })
}

test("an older file task can still wait for manual preparation or inspection", async ({ page }) => {
  const requests = await mockTasks(page, { seedPendingTask: true })
  await openChat(page)
  const card = page.getByTestId("chat-decision-card")
  await expect(card.getByRole("heading", { name: "How would you like to use these files?", exact: true })).toBeVisible()
  await expect(card.getByRole("radio", { name: "Other", exact: true })).toBeVisible()
  await expect(card.getByRole("button", { name: "Submit answer", exact: true })).toBeDisabled()
  await card.getByRole("radio", { name: "Prepare an import for review", exact: true }).check()
  await expect(card.getByRole("button", { name: "Approve preparation", exact: true })).toBeEnabled()
  expect(requests.posts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.preparations).toBe(0)
  expect(requests.inspections).toBe(0)
  expect(requests.businessWrites).toBe(0)
})

test("refresh restores the pending question without uploading or processing again", async ({ page }) => {
  const requests = await mockTasks(page, { seedPendingTask: true })
  await openChat(page)
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  await expect(page.getByTestId("chat-decision-card").getByRole("heading", { name: "How would you like to use these files?", exact: true })).toBeVisible()
  expect(requests.posts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.preparations).toBe(0)
  expect(requests.businessWrites).toBe(0)
})

test("a lost POST reply checks the exact task instead of submitting twice", async ({ page }) => {
  const requests = await mockTasks(page, { losePostReply: true })
  await openChat(page)
  await dropCsvFiles(page)
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  expect(requests.posts).toBe(1)
  expect(requests.exactReads).toBeGreaterThanOrEqual(1)
  await page.reload()
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  expect(requests.posts).toBe(1)
})

test("switching company hides the previous task and leaves no automatic import", async ({ page }) => {
  const requests = await mockTasks(page)
  await openChat(page)
  await dropCsvFiles(page)
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Change import company", exact: true }).click()
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toHaveCount(0)
  await expect(page.getByTestId("chat-decision-card")).toHaveCount(0)
  await expect(page.getByTestId("erp-ai-chat-attach")).toBeEnabled()
  expect(requests.posts).toBe(1)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.businessWrites).toBe(0)
})

test("unsupported files report an error before making an upload request", async ({ page }) => {
  const requests = await mockTasks(page)
  await openChat(page)
  const panel = page.getByTestId("erp-ai-chat-panel")
  await panel.getByRole("button", { name: "Files", exact: true }).click()
  const importFiles = panel.getByRole("region", { name: "Import files", exact: true })
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    importFiles.getByTestId("erp-ai-chat-attach").click(),
  ])
  await chooser.setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Not a spreadsheet") })
  await expect(importFiles.getByRole("alert")).toBeVisible()
  await expect(importFiles.getByRole("alert")).toContainText("notes.txt is not a CSV or XLSX file.")
  expect(requests.posts).toBe(0)
  expect(requests.businessWrites).toBe(0)
})

test("changing actor discards the previous actor's task cards", async ({ page }) => {
  const requests = await mockTasks(page, { seedPendingTask: true })
  await openChat(page)
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toBeVisible()
  await page.getByTestId("chat-decision-card").getByRole("radio", { name: "Other", exact: true }).check()
  await page.getByRole("textbox", { name: "Tell us what you want to do", exact: true }).fill("Do not reuse this actor's answer")
  // The simulated backend resolves the next session to a different actor and
  // returns only that actor's tasks. Actual authorization is covered server-side.
  requests.hideStoredTasks = true
  await page.getByRole("button", { name: "Change import actor", exact: true }).click()
  await expect(page.getByText("synthetic-farm-1.csv", { exact: true })).toHaveCount(0)
  await expect(page.getByTestId("chat-decision-card")).toHaveCount(0)
  await expect(page.getByTestId("erp-ai-chat-attach")).toBeEnabled()
  expect(requests.posts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(0)
})

test("a prepared task opens its exact source in the existing review workspace", async ({ page }) => {
  const requests = await mockTasks(page)
  await mockSourceReview(page)
  await openChat(page)
  await dropCsvFiles(page)
  const dialog = await openFarmReview(page)
  await expectPanelBelowImportTabs(dialog.getByTestId("saved-import-workspace"), "Decisions")
  const row = dialog.getByRole("row").filter({ has: page.getByRole("cell", { name: "Synthetic historical sausage", exact: true }) })
  await expect(row).toContainText("Historical observation: actual weight remains unknown.")
  await row.getByRole("button", { name: "Review and correct", exact: true }).click()
  await expect(dialog.getByRole("region", { name: "Review Synthetic historical sausage", exact: true })).toContainText("8")
  expect(requests.posts).toBe(1)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.preparations).toBe(1)
  expect(requests.businessWrites).toBe(0)
})

test("Trace held rows opens only the held source revisions from the Shop Sales receipt", async ({ page }) => {
  const requests = await mockTasks(page)
  await mockSourceReview(page)
  const runId = "e".repeat(64)
  await page.route(/\/api\/import-tasks\/[a-f0-9]{32}\/runs(?:\/([a-f0-9]{64}))?\?/, (route) => {
    const url = new URL(route.request().url())
    const [, , , taskId, , requestedRun] = url.pathname.split("/")
    expect(route.request().method()).toBe("GET")
    expect(url.searchParams.get("companyId")).toBe("9001")
    const run = {
      id: runId, taskId, adapter: "shop_sales", status: "partial",
      rowCount: 3, verifiedRowCount: 1, heldRows: 1, failedRows: 1,
    }
    if (!requestedRun) {
      return route.fulfill({ json: {
        runs: [run], coverage: { reviewRowCount: 15, verifiedRowCount: 1, complete: false },
      } })
    }
    expect(requestedRun).toBe(runId)
    return route.fulfill({ json: {
      ...run,
      chunks: [{
        sourceRows: ["711", "712", "713"].map((itemId) => ({ batchId: "71", itemId, revision: 3 })),
        receipt: {
          module: "shop_sales", verifiedItemIds: ["711"],
          results: [
            { itemId: "711", status: "saved", recordId: "65" },
            { itemId: "712", status: "held", reason: "Confirm the product." },
            { itemId: "713", status: "conflict" },
          ],
        },
      }],
    } })
  })

  await openChat(page)
  await dropCsvFiles(page)
  await openFarmReview(page)
  const workspace = page.getByTestId("saved-import-workspace")
  await workspace.getByRole("button", { name: "Trace held rows", exact: true }).click()
  const trace = workspace.getByTestId("saved-import-trace")
  await expect(trace.getByRole("link", { name: "Open source review" })).toHaveAttribute(
    "href", "/settings?section=imports&sourceReview=71&sourceReviewCompany=9001&sourceReviewItem=712&sourceReviewRevision=3#source-review-history",
  )
  await expect(trace).toContainText("Confirm the product.")
  await expect(trace).not.toContainText("Source row #711")
  await expect(trace).not.toContainText("Source row #713")
  await expect(trace.getByRole("link", { name: /Open saved record/ })).toHaveCount(0)
  expect(requests.businessWrites).toBe(0)
})

test("assessment explains source product matches and held variants", async ({ page }) => {
  const requests = await mockTasks(page, { coverage: task => {
    const sources = task.files.map((file, index) => ({
      fileName: file.fileName, sourceSha256: file.sha256, record: 2,
      rowStart: 2, rowEnd: 2, sectionKey: "sales", itemKey: `sales-${index}`,
    }))
    const variants = sources.map(source => ({
      ...source, record: 3, rowStart: 3, rowEnd: 3, itemKey: `${source.itemKey}-variant`,
    }))
    const files = task.files.map((file, index) => ({
      fileName: file.fileName, sourceSha256: file.sha256, byteCount: file.size, worksheet: null,
      status: "prepared" as const, recordCount: 3, reviewRecords: 2, blankRecords: 0, headerRecords: 1,
      records: [
        { record: 1, rowStart: 1, rowEnd: 1, columns: 2, sectionKeys: ["sales"], disposition: "header" as const, itemKeys: [] },
        ...[sources[index], variants[index]].map(({ record, rowStart, rowEnd, itemKey }) => ({
          record, rowStart, rowEnd, columns: 2, sectionKeys: ["sales"], disposition: "review" as const, itemKeys: [itemKey],
        })),
      ],
      sections: [{
        key: "sales", targetEntity: "source_observation", headerRecord: 1, firstRecord: 2, lastRecord: 3,
        firstColumn: 1, lastColumn: 2, headerSha256: null,
      }],
      layoutSha256: null, error: null,
    }))
    return {
      version: 1, complete: true, files, reconciliation: [
        {
          status: "same_record", identitySha256: "1".repeat(64), sources, retainedSource: sources[0],
          productEvidence: { kind: "source_sku", value: "000042", labels: ["Whole chicken", "Poulet entier"] },
        },
        {
          status: "conflicting_version", identitySha256: "2".repeat(64), sources: variants,
          productConflict: { kind: "conflicting_variant", labels: ["Whole chicken 1 kg", "Poulet entier 2 kg"] },
        },
      ],
    }
  } })
  await mockSourceReview(page)
  await openChat(page)
  await page.getByTestId("erp-ai-chat-file-input").setInputFiles([
    { name: "register.csv", mimeType: "text/csv", buffer: Buffer.from("product,sku\nWhole chicken,000042\nWhole chicken 1 kg,000099\n") },
    { name: "ventes.csv", mimeType: "text/csv", buffer: Buffer.from("produit,code\nPoulet entier,000042\nPoulet entier 2 kg,000099\n") },
  ])
  const dialog = await openFarmReview(page)
  await dialog.getByRole("tab", { name: "Sources", exact: true }).click()
  await dialog.getByText("2 source overlap or identity groups", { exact: true }).click()
  const matched = dialog.getByRole("listitem").filter({ has: page.getByText("Matching source SKU 000042", { exact: true }) })
  await expect(matched).toContainText("Whole chicken")
  await expect(matched).toContainText("Poulet entier")
  await expect(matched).toContainText("Kept as duplicate evidence")
  const held = dialog.getByRole("listitem").filter({
    has: page.getByText("Check which product variant was sold. The source rows describe different variants.", { exact: true }),
  })
  await expect(held).toContainText("Whole chicken 1 kg")
  await expect(held).toContainText("Poulet entier 2 kg")
  expect(requests.businessWrites).toBe(0)
})

test("Shop Sales queues only ready rows and resumes the same run after reload", async ({ page }) => {
  test.slow()
  await page.clock.install()
  let reviewedRecords: ChatImportReviewedRecords | undefined = undefined
  const requests = await mockTasks(page, { reviewedRecords: () => reviewedRecords })
  await mockSourceReview(page)

  const item = (id: string, sheet: string, product: string, price: string, amount: string, row = 11) => {
    const values = {
      shop: sheet === "Ventes Kimironko" ? "KIMIRONKO" : "ZINIA",
      sale_date: "2024-04-12", currency_code: "RWF", product_label: product,
      sold_quantity: "2", sale_unit_price: price, sale_amount: amount,
    }
    const fields = Object.entries(values).map(([key, sourceValue]) => ({
      key, label: key.replaceAll("_", " "), kind: "text", sourceValue, required: true, export: false,
    }))
    return {
      id, revision: 3, state: "confirmed", values, confirmedFields: Object.keys(values),
      reason: null, reviewedBy: "ab".repeat(32), reviewedAt: "2026-11-01T10:05:00Z",
      source: {
        key: `shop-${id}`, label: product, fields, proposed: values,
        issue: "Reviewed historical quantity and price.",
        source: { file: "synthetic-farm-1.xlsx", row, sheet, multiWorksheet: true, sha256: "a".repeat(64), rowBasis: "import_row" },
      },
    }
  }
  const sales = [
    item("711", "Ventes Kimironko", "Inkoko", "16250", "32500"),
    item("712", "Ibyagurishijwe Zinia", "Brochette", "5000.225", "10000.45"),
    item("713", "Ibyagurishijwe Zinia", "Doubtful amount", "1500", "2999.50", 13),
    item("714", "Ventes Kimironko", "Poulet entier", "16250", "32500", 14),
  ]
  const review = {
    id: "71", title: "Synthetic farm history", targetEntity: "source_observation",
    sourceFile: "synthetic-farm-1.xlsx", total: 4, pending: 0, confirmed: 4, excluded: 0,
    items: sales, history: [], reviewOperations: [{
      key: "shop_sales_backfill", version: 1, label: "Shop sales", destination: "/sales?tab=shop-sales",
      itemIds: sales.map(row => row.id), reviewedRecord: {
        dispatch: "shop_sales", inputs: [], previewFields: [
          { key: "product", label: "Source product" }, { key: "canonicalProductName", label: "Catalog product" },
          { key: "sku", label: "SKU" }, { key: "amount", label: "Total" }, { key: "currency", label: "Currency" },
        ],
      },
    }],
  }
  await page.route(/\/api\/import-reviews\/71(?:\?|$)/, route => route.fulfill({ json: review }))
  const previewDigests = ["c".repeat(64), "d".repeat(64)]
  const recordIds = ["9007199254740993", "62"]
  const productChoice = { productId: "9007199254740995", variantId: "87" }
  const duplicateApproval = { recordIds: ["65"], note: "Receipt 65 and this receipt are separate sales." }
  const previews: unknown[] = []
  const enqueues: unknown[] = []
  const runReads: Array<{ taskId: string; runId: string }> = []
  const runId = "e".repeat(64)
  let savedTaskId: string | undefined
  let finished = false
  const runReceipt = (taskId: string) => ({
    id: runId, taskId, adapter: "shop_sales", actor: "ab".repeat(32),
    status: finished ? "verified" : "running",
    createdAt: "2026-11-01T10:06:00Z", approvedAt: "2026-11-01T10:06:00Z",
    rowCount: 2, verifiedRowCount: finished ? 2 : 0, failedRows: 0, heldRows: 0,
    chunks: [{
      id: "e".repeat(32), ordinal: 0, status: finished ? "verified" : "running",
      attempts: 1, rowCount: 2, error: null,
      ...(finished && {
        sourceRows: sales.slice(0, 2).map((row) => ({ batchId: review.id, itemId: row.id, revision: row.revision })),
      }),
      receipt: finished ? {
        module: "shop_sales", verifiedItemIds: ["711", "712"], failedRows: 0, heldRows: 0,
        results: sales.slice(0, 2).map((row, index) => ({
          itemId: row.id, status: index ? "matched" : "saved", recordId: recordIds[index],
        })),
      } : null,
    }],
  })
  await page.route(/\/api\/import-tasks\/([a-f0-9]{32})\/runs(?:\?|$)/, route => {
    const url = new URL(route.request().url())
    const taskId = url.pathname.split("/")[3]!
    if (route.request().method() === "POST") {
      enqueues.push(route.request().postDataJSON())
      savedTaskId = taskId
      return route.fulfill({ status: 202, json: runReceipt(taskId) })
    }
    expect(url.searchParams.get("companyId")).toBe("9001")
    const runs = savedTaskId === taskId ? [runReceipt(taskId)] : []
    for (const run of runs) runReads.push({ taskId, runId: run.id })
    return route.fulfill({
      json: { runs, coverage: { reviewRowCount: 4, verifiedRowCount: finished ? 2 : 0, complete: false } },
    })
  })
  await page.route(/\/api\/import-tasks\/([a-f0-9]{32})\/runs\/([a-f0-9]{64})\?/, (route) => {
    const url = new URL(route.request().url())
    const [, , , taskId, , requestedRunId] = url.pathname.split("/")
    expect(taskId).toBe(savedTaskId)
    expect(requestedRunId).toBe(runId)
    expect(url.searchParams.get("companyId")).toBe("9001")
    return route.fulfill({ json: runReceipt(taskId!) })
  })
  await page.route("**/api/import-reviews/71/module-backfill", route => {
    const request = route.request().postDataJSON()
    previews.push(request)
    expect(request.preview, "a saved Shop Sales task may only preview through the direct route").toBe(true)
    const hasProductChoice = request.rows[0].productId === productChoice.productId
    const approvalNote = request.rows[1].duplicateApproval?.note
    return route.fulfill({ json: { results: [
      ...sales.slice(0, 2).map((row, index) => index === 1 && !approvalNote ? {
        itemId: row.id, status: "held", recordId: recordIds[index],
        reason: "These sales may be duplicates.",
        duplicateReview: { recordIds: duplicateApproval.recordIds },
      } : index === 0 && !hasProductChoice ? {
        itemId: row.id, status: "held",
        reason: "Confirm the catalog product for the source wording.",
        productCandidates: [{ ...productChoice, name: "Whole chicken", sku: "0004", reason: "similar_wording" }],
      } : {
        itemId: row.id, status: "ready", digest: previewDigests[index],
        periodStart: row.values.sale_date, periodEnd: row.values.sale_date,
        facts: {
          product: row.values.product_label, amount: row.values.sale_amount, currency: "RWF",
          ...(index === 1 || hasProductChoice
            ? { ...productChoice, canonicalProductName: "Whole chicken", sku: "0004" }
            : {}),
        },
        recordId: index ? recordIds[index] : undefined,
        duplicateReview: index === 1 ? { recordIds: duplicateApproval.recordIds, approvalNote } : undefined,
      }),
      { itemId: "713", status: "held", reason: "Quantity times price differs from the source amount." },
      {
        itemId: "714", status: "conflict", reason: "A saved record has a different product mapping.",
        mappingChange: {
          recordId: "51",
          previous: { product: "Wholle chicken", productId: "52", sku: "A-9" },
          proposed: { product: "Poulet entier", ...productChoice, sku: "0004" },
        },
      },
    ] } })
  })

  await openChat(page)
  await page.getByTestId("erp-ai-chat-file-input").setInputFiles([
    {
      name: review.sourceFile,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from("Simulated workbook bytes. Real workbook parsing is verified separately."),
    },
    {
      name: "synthetic-farm-revised.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("sale_line_reference,sale_amount\n0001,32500\n"),
    },
  ])
  expect(requests.businessWrites).toBe(0)
  const dialog = await openFarmReview(page)
  await dialog.getByRole("button", { name: "Preview shop sales" }).click()
  await expect(dialog.getByText("Quantity times price differs from the source amount.", { exact: false })).toBeVisible()
  const duplicate = dialog.getByRole("group", { name: "Possible duplicate for Brochette", exact: true })
  await expect(duplicate.getByRole("link", { name: "Open saved sale 65" })).toHaveAttribute(
    "href", "/sales?tab=shop-sales&backfillCompany=9001&backfillRecord=65",
  )
  expect(previews).toEqual([{
    companyId: 9001, module: "shop_sales", preview: true,
    rows: sales.map(row => ({ itemId: row.id, revision: row.revision })),
  }])
  await dialog.getByText("Compare product mapping", { exact: true }).click()
  await expect(dialog.getByText("Wholle chicken", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("link", { name: "View history", exact: true })).toHaveAttribute(
    "href", "/sales?tab=shop-sales&backfillCompany=9001&backfillRecord=51",
  )
  const productMatch = dialog.getByLabel("Choose a catalog product for Inkoko")
  await expect(productMatch).toHaveValue("")
  await expect(productMatch).toHaveAccessibleDescription("Source product · Inkoko")
  const wordingSuggestion = productMatch.getByRole("option", { name: "Similar wording · Whole chicken · 0004" })
  await expect(wordingSuggestion).toHaveCount(1)
  expect(enqueues).toHaveLength(0)
  await duplicate.getByLabel("Administrator’s reason for keeping these sales separate").fill(duplicateApproval.note)
  await productMatch.selectOption({ label: "Similar wording · Whole chicken · 0004" })
  await expect(dialog.getByRole("button", { name: /Save and verify/ })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Preview shop sales" }).click()
  await expect(dialog.getByText("SKU 0004", { exact: false }).first()).toBeVisible()
  await expect(dialog.getByText("Total 10000.45", { exact: false })).toBeVisible()
  expect(previews[1]).toEqual({
    companyId: 9001, module: "shop_sales", preview: true,
    rows: sales.map(({ id, revision }, index) => ({
      itemId: id, revision, ...(index === 0 ? productChoice : {}), ...(index === 1 ? { duplicateApproval } : {}),
    })),
  })
  const save = dialog.getByRole("button", { name: "Save and verify 2 records" })
  await expect(save).toBeDisabled()
  const sharedMapping = dialog.getByRole("group", { name: "Different source names match the same catalog item" })
  await expect(sharedMapping).toContainText("Inkoko, Brochette")
  await sharedMapping.getByRole("checkbox", { name: "I checked that these names refer to the same catalog item." }).check()
  await save.click()
  await expect(dialog.getByText("The server is processing this import.", { exact: false }).first()).toBeVisible()
  const approvedRows = sales.slice(0, 2).map((row) => ({ batchId: "71", itemId: row.id, revision: row.revision }))
  expect(enqueues).toEqual([{
    companyId: 9001, requestId: expect.stringMatching(/^[a-f0-9]{32}$/), adapter: "shop_sales",
    rows: approvedRows,
    config: { rows: approvedRows.map((row, index) => ({
      ...row, expectedDigest: previewDigests[index],
      ...(index === 0 ? productChoice : {}), ...(index === 1 ? { duplicateApproval } : {}),
    })) },
  }])
  expect(savedTaskId).toBe(requests.body?.requestId)
  await expect.poll(() => runReads.length, { timeout: 15_000 }).toBeGreaterThan(0)

  const readsBeforeReload = runReads.length
  await page.goto("/chat-import?thread=sales-follow-up")
  await page.reload()
  await page.getByRole("button", { name: "Continue saved import", exact: true }).click()
  await dialog.getByRole("button", { name: "Open saved task", exact: true }).click()
  await expect(dialog.locator('[data-import-queue="running"]')).toBeVisible()
  await expect.poll(() => runReads.length, { timeout: 15_000 }).toBeGreaterThan(readsBeforeReload)
  const readsWhileRunning = runReads.length
  reviewedRecords = {
    counts: { verified: 2, alreadyPresent: 1 },
    records: sales.slice(0, 2).map((row, index) => ({
      id: recordIds[index]!, module: "shop_sales", periodStart: row.values.sale_date,
      displayLabel: row.values.product_label,
    })),
    more: false,
  }
  finished = true
  // Advance the browser through the saved run polling interval.
  await page.clock.fastForward(8_000)
  await expect.poll(() => runReads.length, { timeout: 15_000 }).toBeGreaterThan(readsWhileRunning)
  await expect(dialog.getByText("2 source rows verified", { exact: true })).toBeVisible()
  expect(runReads.every(({ taskId, runId: observed }) => taskId === savedTaskId && observed === runId)).toBe(true)
  await dialog.getByRole("tab", { name: "ERP results", exact: true }).click()
  await expect(dialog.getByText("2 verified ERP records", { exact: false })).toBeVisible()
  await dialog.getByText("Exact ERP records", { exact: true }).click()
  await expect(dialog.getByRole("link", { name: /Inkoko/ })).toHaveAttribute(
    "href", `/sales?tab=shop-sales&backfillCompany=9001&backfillRecord=${recordIds[0]}`,
  )
  await dialog.getByRole("tab", { name: "Trace", exact: true }).click()
  await expect(dialog.getByRole("link", { name: "Open this task in Data import", exact: true })).toHaveAttribute(
    "href", /[?&]importView=trace(?:&|#)/,
  )
  const trace = dialog.getByTestId("saved-import-trace")
  const receiptRow = trace.getByRole("listitem").filter({ hasText: "Source row #711 · revision 3" })
  await expect(receiptRow.getByRole("link", { name: "Open source review" })).toHaveAttribute(
    "href", "/settings?section=imports&sourceReview=71&sourceReviewCompany=9001&sourceReviewItem=711&sourceReviewRevision=3#source-review-history",
  )
  await expect(receiptRow.getByRole("link", { name: `Open saved record #${recordIds[0]}` })).toHaveAttribute(
    "href", `/sales?tab=shop-sales&backfillCompany=9001&backfillRecord=${recordIds[0]}`,
  )
  expect(previews).toHaveLength(2)
  expect(enqueues).toHaveLength(1)
  expect(requests.posts).toBe(1)
  expect(requests.body?.initialMode).toBe("assess_import")
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.businessWrites).toBe(0)
  await expect(page.getByTestId("chat-text-requests")).toHaveText("0")
})

test("Settings exposes an unconfirmed upload receipt immediately and after reload", async ({ page }) => {
  const requests = await mockTasks(page, { losePostReply: true })
  requests.hideStoredTasks = true
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/chat-import?surface=settings")
  const intake = page.locator("#start-import")
  const choose = intake.getByRole("button", { name: "Choose source files", exact: true }).and(intake.locator("button"))
  const input = intake.locator('input[type="file"]')
  const check = intake.getByRole("button", { name: "Check saved imports", exact: true })
  await expect(choose).toBeEnabled()
  await input.setInputFiles({ name: "wrong-format.txt", mimeType: "text/plain", buffer: Buffer.from("name\nEggs") })
  await expect(intake.getByRole("alert")).toContainText("Choose up to 20 CSV or XLSX files")
  await expect(check).toHaveCount(0)
  expect(requests.posts).toBe(0)

  await input.setInputFiles({ name: "original.csv", mimeType: "text/csv", buffer: Buffer.from("name\nEggs") })
  const guidance = intake.getByText(/select the same original files in the same order/i)
  await expect(guidance).toBeVisible()
  await expect(intake.getByRole("button", { name: "Show original filename: original.csv", exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(intake.getByRole("alert")).toHaveCount(0)
  expect(requests.posts).toBe(1)

  await page.reload()
  await expect(guidance).toBeVisible()
  await expect(check).toBeEnabled()
  requests.hideStoredTasks = false
  await check.click()
  await expect(page.getByTestId("saved-import-workspace")).toBeVisible()
  expect(requests.posts).toBe(1)
})

test("saved import stages sit above their panels in the narrow Settings workspace", async ({ page }) => {
  const requests = await mockTasks(page)
  await mockSourceReview(page)
  await openChat(page)
  await dropCsvFiles(page)
  await expect(page.getByRole("button", { name: "Review Synthetic farm history", exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/chat-import?surface=settings")
  const savedTasks = page.getByRole("region", { name: "Saved import tasks" })
  await savedTasks.getByRole("button", { name: "Open saved task", exact: true }).click()

  const workspace = page.getByTestId("saved-import-workspace")
  const tabs = workspace.getByRole("tablist", { name: "Import task stages" })
  await expect(tabs.getByRole("tab", { name: "Decisions", exact: true })).toHaveAttribute("aria-selected", "true")
  await expectPanelBelowImportTabs(workspace, "Decisions")
  for (const stage of ["Sources", "ERP preview", "ERP results"]) {
    await tabs.getByRole("tab", { name: stage, exact: true }).click()
    await expectPanelBelowImportTabs(workspace, stage)
  }
  expect(requests.businessWrites).toBe(0)
})

test("review next reads the saved task and links to the exact pending source queue", async ({ page }) => {
  const taskId = "a".repeat(32)
  let taskReads = 0
  let comparisonReads = 0
  let writes = 0
  const task = {
    requestId: taskId, organizationId: "8001", companyId: "9001",
    conversationKey: "fixture-import-conversation", status: "needs_review",
    createdAt: "2026-11-01T10:00:00Z", warnings: [], error: null,
    handoff: { creator: "ab".repeat(32), recipient: null, revision: 1, canManage: true, canReview: true },
    decision: {
      id: `${taskId}:purpose`, revision: 2, status: "approved", question: "How will you use these files?",
      options: [{ id: "prepare_import", label: "Prepare" }], allowOther: true,
      selectedOptionId: "prepare_import", otherText: null, decisionId: "b".repeat(32),
    },
    decisionReceipt: null, decisionHistory: [],
    files: [{ fileName: "synthetic-sales.csv", sha256: "c".repeat(64), size: 14, ordinal: 0 }],
    reviews: [{ id: "71", title: "Synthetic historical sales", targetEntity: "source_observation", total: 4, pending: 2, confirmed: 1, excluded: 1 }],
  }
  await page.route("**/api/import-tasks**", async route => {
    if (route.request().method() !== "GET") {
      writes += 1
      return route.fulfill({ status: 500 })
    }
    const url = new URL(route.request().url())
    if (url.pathname.endsWith("/changeset")) {
      comparisonReads += 1
      expect(url.searchParams.get("company_id")).toBe("9001")
      return route.fulfill({ json: { version: 1, taskId, revision: "d".repeat(64), organizationId: "8001", companyId: "9001", groups: [] } })
    }
    if (url.pathname.endsWith(taskId)) {
      taskReads += 1
      expect(url.searchParams.get("companyId")).toBe("9001")
      return route.fulfill({ json: task })
    }
    if (url.pathname.endsWith("/import-tasks")) return route.fulfill({ json: { tasks: [task], nextCursor: null } })
    return route.fulfill({ status: 404 })
  })
  await page.goto(`/chat-import?surface=settings&importCompany=9001&importTask=${taskId}&importView=sources`)
  const workspace = page.getByTestId("saved-import-workspace")
  await expect(workspace).toBeVisible()
  await workspace.locator("summary").filter({ hasText: /^Review next$/ }).click()
  const brief = workspace.getByTestId("import-review-brief")
  await expect(brief.getByText("4 saved source rows · 2 still need source review")).toBeVisible()
  await expect(brief.getByText("Unresolved source rows: 2")).toBeVisible()
  const link = brief.getByRole("link", { name: "Review source rows", exact: true })
  const target = new URL((await link.getAttribute("href"))!, "https://fixture.invalid")
  expect(target.searchParams.get("importTask")).toBe(taskId)
  expect(target.searchParams.get("importCompany")).toBe("9001")
  expect(target.searchParams.get("importView")).toBe("decisions")
  expect(target.searchParams.get("sourceReview")).toBe("71")
  expect(target.searchParams.get("sourceReviewFilter")).toBe("needs_review")
  expect(taskReads).toBeGreaterThanOrEqual(2)
  expect(comparisonReads).toBe(1)
  expect(writes).toBe(0)
})

test("a clerk hands the same saved import to a named owner and can revoke it", async ({ page, context }) => {
  const clerk = "ab".repeat(32)
  const owner = "cd".repeat(32)
  const taskId = "a".repeat(32)
  const fileName = "shared-contacts.csv"
  const checksum = "a".repeat(64)
  const settings = "/chat-import?surface=settings"
  const taskPath = `${settings}&importCompany=9001&importTask=${taskId}&importView=sources`
  const review = {
    id: "71", title: "Shared contacts", targetEntity: "contact", sourceFile: fileName,
    total: 1, pending: 0, confirmed: 1, excluded: 0,
  }
  const decisionReceipt = {
    decisionId: "b".repeat(32), optionId: "prepare_import", otherText: null, revision: 2,
    createdAt: "2026-11-01T10:01:00Z", actor: clerk,
  }
  let recipient: string | null = null
  let revision = 0
  let writeAttempts = 0
  const handoffs: unknown[] = []

  const stub = async (viewer: Page, actor: string) => {
    const canRead = () => actor === clerk || recipient === actor
    const task = () => ({
      requestId: taskId, organizationId: "8001", companyId: "9001",
      conversationKey: "managed-document-v1:60:7", status: "needs_review",
      createdAt: "2026-11-01T10:00:00Z", warnings: [], error: null,
      managedDocument: { documentId: "60", versionId: "7" },
      handoff: { creator: clerk, recipient, revision, canManage: actor === clerk, canReview: actor === owner },
      files: [{ ordinal: 0, fileName, size: 13, sha256: checksum }],
      reviews: [review], decisionReceipt, decisionHistory: [decisionReceipt],
      decision: {
        id: `${taskId}:purpose`, revision: 2, status: "approved",
        question: "How would you like to use these files?", allowOther: true,
        options: [{ id: "prepare_import", label: "Prepare an import for review" }],
        selectedOptionId: "prepare_import", otherText: null, decisionId: decisionReceipt.decisionId,
      },
    })
    await viewer.route("**/api/query/**", route => route.fulfill({ json: {
      data: new URL(route.request().url()).pathname.endsWith("/companies")
        ? [{ id: 9001, organizationId: 8001, name: "Synthetic farm company", currencyId: 1 }]
        : [],
    } }))
    await viewer.route("**/api/bootstrap/currencies", route => route.fulfill({ json: { data: [{ id: "1", code: "RWF", decimalPlaces: 0 }] } }))
    await viewer.route("**/api/settings/users?**", route => route.fulfill({ json: { data: [] } }))
    await viewer.route("**/api/import-reviews**", route => {
      const path = new URL(route.request().url()).pathname
      if (actor !== owner || !canRead()) return route.fulfill({ status: 403, json: { error: "Review unavailable" } })
      if (path.endsWith("/71")) return route.fulfill({ json: {
        ...review, history: [], items: [{
          id: "711", state: "confirmed", revision: 2, reason: "Verified name",
          reviewedBy: clerk, reviewedAt: decisionReceipt.createdAt,
          values: { name: "Coffee supplier" }, confirmedFields: ["name"],
          source: {
            key: "contact-2", label: "Coffee supplier", issue: "Verified source contact",
            source: { file: fileName, row: 2, sha256: checksum },
            fields: [{ key: "name", label: "Name", kind: "text", sourceValue: "Coffee supplier", required: true }],
            proposed: { name: "Coffee supplier" },
          },
        }],
      } })
      return route.fulfill({ json: { data: [review] } })
    })
    await viewer.route("**/api/import-tasks**", route => {
      const url = new URL(route.request().url())
      const path = url.pathname
      if (path.endsWith("/handoff")) {
        if (actor !== clerk) return route.fulfill({ status: 403, json: { error: "Only the creator may manage access" } })
        if (route.request().method() === "GET") {
          return route.fulfill({ json: { recipients: [{ value: owner, label: "Morgan Owner" }] } })
        }
        const body = route.request().postDataJSON() as {
          companyId: number; recipient: string | null; expectedRevision: number
        }
        handoffs.push(body)
        if (body.companyId !== 9001 || body.expectedRevision !== revision || (body.recipient !== owner && body.recipient !== null)) {
          return route.fulfill({ status: 409, json: { error: "Invalid handoff" } })
        }
        recipient = body.recipient
        revision += 1
        return route.fulfill({ json: { recipient, revision } })
      }
      if (route.request().method() !== "GET") {
        writeAttempts += 1
        return route.fulfill({ status: 500, json: { error: "No import submission is expected in this fixture" } })
      }
      if (path === "/api/import-tasks") {
        return route.fulfill({ json: { tasks: canRead() ? [task()] : [], nextCursor: null } })
      }
      if (!canRead() || path.split("/")[3] !== taskId || url.searchParams.get("companyId") !== "9001") return route.fulfill({ status: 404, json: { error: "Import task not found" } })
      if (path === `/api/import-tasks/${taskId}/workflow`) return route.fulfill({ json: {
        version: 1, organizationId: "8001", companyId: "9001", requestId: taskId,
        capabilities: [], proposals: [], nativeResults: [], nativeResultsMore: false,
      } })
      return route.fulfill({ json: task() })
    })
    await viewer.route("**/api/import/contact", route => {
      if (route.request().method() === "POST") writeAttempts += 1
      return route.fulfill({ status: 500, json: { error: "No import submission is expected in this fixture" } })
    })
  }

  await stub(page, clerk)
  await page.goto(taskPath)
  const clerkWorkspace = page.getByTestId("saved-import-workspace")
  await expect(clerkWorkspace.getByRole("tab", { name: "Decisions" })).toBeDisabled()
  const picker = clerkWorkspace.getByTestId("import-handoff-recipient")
  await expect(picker).toBeEnabled()
  await picker.click()
  await page.getByRole("option", { name: "Morgan Owner", exact: true }).click()
  await expect(picker).toHaveText("Morgan Owner")
  await clerkWorkspace.getByRole("button", { name: "Send for review", exact: true }).click()
  await expect(clerkWorkspace.getByRole("button", { name: "Revoke access", exact: true })).toBeVisible()

  const ownerPage = await context.newPage()
  try {
    await stub(ownerPage, owner)
    await ownerPage.goto(`${settings}&fixtureActor=owner`)
    const inbox = ownerPage.getByRole("region", { name: "Saved import tasks" })
    await expect(inbox.getByText("This import was shared with you for review.")).toBeVisible()
    await inbox.getByRole("button", { name: "Open saved task", exact: true }).click()
    const ownerWorkspace = ownerPage.getByTestId("saved-import-workspace")
    await expect(ownerWorkspace.getByRole("link", { name: "Open this task in Data import" })).toHaveAttribute("href", new RegExp(`importTask=${taskId}`))
    await ownerWorkspace.getByRole("tab", { name: "Sources", exact: true }).click()
    await expect(ownerWorkspace.getByText(fileName, { exact: true })).toBeVisible()
    await expect(ownerWorkspace.getByText("Source saved from Documents", { exact: true })).toBeVisible()
    await ownerWorkspace.getByRole("tab", { name: "Decisions", exact: true }).click()
    const continueNative = ownerWorkspace.getByRole("button", { name: "Continue import (1 confirmed)", exact: true })
    await expect(continueNative).toBeEnabled()
    await continueNative.click()
    await expect(ownerWorkspace.getByRole("tab", { name: "ERP preview", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(ownerWorkspace.getByTestId("guided-import-wizard")).toBeVisible()

    await clerkWorkspace.getByRole("button", { name: "Revoke access", exact: true }).click()
    await expect(clerkWorkspace.getByRole("button", { name: "Revoke access", exact: true })).toHaveCount(0)
    await ownerPage.goto(`${taskPath}&fixtureActor=owner`)
    await expect(ownerPage.getByRole("alert").filter({ hasText: "This saved import is unavailable" })).toBeVisible()
    await expect(ownerWorkspace.getByRole("tab", { name: "ERP preview", exact: true })).toHaveCount(0)
    await ownerPage.getByRole("button", { name: "Back to saved imports", exact: true }).click()
    await expect(inbox.getByText(/No saved file tasks yet/)).toBeVisible()
    await expect(inbox.getByRole("button", { name: "Open saved task", exact: true })).toHaveCount(0)
  } finally {
    await ownerPage.close()
  }
  expect(handoffs).toEqual([
    { companyId: 9001, recipient: owner, expectedRevision: 0 },
    { companyId: 9001, recipient: null, expectedRevision: 1 },
  ])
  expect(writeAttempts).toBe(0)
})

test("Other requires instructions and preserves the paused question after receipt and refresh", async ({ page }) => {
  const requests = await mockTasks(page, { seedPendingTask: true })
  await openChat(page)
  const card = page.getByTestId("chat-decision-card")
  await card.getByRole("radio", { name: "Other", exact: true }).check()
  const answer = page.getByRole("textbox", { name: "Tell us what you want to do", exact: true })
  await answer.fill("   ")
  await expect(card.getByRole("button", { name: "Send instructions", exact: true })).toBeDisabled()
  const instructions = "Check the historical location labels with me before processing."
  await answer.fill(instructions)
  expect(requests.decisionPosts).toHaveLength(0)
  await card.getByRole("button", { name: "Send instructions", exact: true }).click()
  await expect(page.getByText(instructions, { exact: true })).toBeVisible()
  await expect(page.getByTestId("chat-decision-card")).toBeVisible()
  expect(requests.decisionPosts).toHaveLength(1)
  expect(requests.preparations).toBe(0)
  expect(requests.inspections).toBe(0)
  await page.reload()
  await expect(page.getByText(instructions, { exact: true })).toBeVisible()
  await expect(page.getByTestId("chat-decision-card")).toBeVisible()
  expect(requests.posts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(1)
  expect(requests.preparations).toBe(0)
  expect(requests.businessWrites).toBe(0)
})

test("explicit preparation approval recovers a lost reply using one decision identity", async ({ page }) => {
  const requests = await mockTasks(page, { loseDecisionReply: true, seedPendingTask: true })
  await openChat(page)
  await page.getByRole("radio", { name: "Prepare an import for review", exact: true }).check()
  await approvePreparation(page)
  expect(requests.decisionPosts).toHaveLength(1)
  expect(requests.decisionPosts[0].optionId).toBe("prepare_import")
  expect(requests.decisionPosts[0].expectedRevision).toBe(1)
  expect(requests.decisionPosts[0].decisionId).toMatch(/^[0-9a-f]{32}$/)
  expect(requests.decisionReads).toBeGreaterThanOrEqual(1)
  expect(requests.preparations).toBe(1)
  await page.reload()
  await expect(page.getByRole("button", { name: "Review Synthetic farm history", exact: true })).toBeVisible()
  await expect(page.getByTestId("chat-decision-card")).toHaveCount(0)
  expect(requests.posts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(1)
  expect(requests.preparations).toBe(1)
  expect(requests.businessWrites).toBe(0)
})

test("explicit inspection keeps even confirmed observations out of the import continuation", async ({ page }) => {
  const requests = await mockTasks(page)
  await mockSourceReview(page, true)
  await openChat(page)
  await page.getByTestId("erp-ai-chat-input").fill("Inspect these files")
  await dropCsvFiles(page)
  await page.getByRole("button", { name: "View inspection Synthetic file inspection", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Inspect saved source files", exact: true })).toBeVisible()
  await expect(dialog.getByRole("button", { name: /Continue import/ })).toHaveCount(0)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.body?.initialMode).toBe("inspect_only")
  expect(requests.inspections).toBe(1)
  expect(requests.preparations).toBe(0)
  expect(requests.businessWrites).toBe(0)
})


test("open chat shows a finished assessment without a reply or manual refresh", async ({ page }) => {
  let finishScan!: () => void
  const waitForScan = new Promise<void>(resolve => { finishScan = resolve })
  const requests = await mockTasks(page, { waitForScan })
  await openChat(page)
  await dropCsvFiles(page)
  try {
    await expect(page.getByText("Files saved · preparing assessment", { exact: true })).toBeVisible()
  } finally {
    finishScan()
  }
  await expect(page.getByRole("button", { name: "Review Synthetic farm history", exact: true })).toBeVisible()
  expect(requests.posts).toBe(1)
  expect(requests.preparations).toBe(1)
  expect(requests.resumePosts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.businessWrites).toBe(0)
})

test("plain drop finishes assessment after leaving and reopens the same task in a new chat", async ({ page }) => {
  let finishScan!: () => void
  const waitForScan = new Promise<void>(resolve => { finishScan = resolve })
  const requests = await mockTasks(page, { waitForScan })
  await mockSourceReview(page)
  await openChat(page)
  await page.getByTestId("erp-ai-chat-input").fill("Keep this unsent note")
  await dropCsvFiles(page, 15)
  const link = page.getByRole("link", { name: "Open this task in Data import", exact: true })
  try {
    await expect(link).toHaveAttribute("href", /importTask=[0-9a-f]{32}&importCompany=9001&importView=sources/)
    expect(requests.preparations).toBe(0)
    expect(requests.resumePosts).toBe(0)
    await expect(page.getByTestId("erp-ai-chat-input")).toHaveValue("Keep this unsent note")
    await expect(page.getByTestId("chat-text-requests")).toHaveText("0")
    await page.goto("/chat-import?thread=another-conversation")
  } finally {
    finishScan()
  }
  await page.getByRole("button", { name: "Continue saved import", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Open saved task", exact: true }).click()
  await expect(dialog.getByTestId("saved-import-workspace")).toBeVisible()
  await expect(dialog.getByRole("tab", { name: "ERP preview" })).toBeEnabled()

  expect(requests.posts).toBe(1)
  expect(requests.savedReads).toBe(1)
  expect(requests.resumePosts).toBe(0)
  expect(requests.decisionPosts).toHaveLength(0)
  expect(requests.inspections).toBe(0)
  expect(requests.preparations).toBe(1)
  expect(requests.businessWrites).toBe(0)
})

test("a direct chat instruction starts preparation, preserving the unsent text", async ({ page }) => {
  const requests = await mockTasks(page)
  await openChat(page)
  await page.getByTestId("erp-ai-chat-input").fill("Please backfill these shop sales")
  await dropCsvFiles(page)
  await expect(page.getByRole("button", { name: "Review Synthetic farm history" })).toBeVisible()
  await expect(page.getByTestId("erp-ai-chat-input")).toHaveValue("Please backfill these shop sales")
  await expect(page.getByTestId("chat-text-requests")).toHaveText("0")
  expect(requests.body?.initialMode).toBe("prepare_import")
  expect(requests.preparations).toBe(1)
  expect(requests.inspections).toBe(0)
  expect(requests.businessWrites).toBe(0)
})
