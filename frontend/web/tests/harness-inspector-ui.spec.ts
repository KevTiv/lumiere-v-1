import { expect, test, type Page, type Route } from "@playwright/test"

const checkpointHash = "a".repeat(64)
const run = { runId: 42, status: "parked", skillId: 3, agentId: 4, stepCount: 2, tokensUsed: 120, startedAt: "2026-11-03T10:00:00Z" }
const reviewQueuePath = "/api/ai/evidence/review-queue"
const inspectPath = "/api/ai/evidence/inspect"
const inspectRunPath = "/api/ai/evidence/runs/inspect"
const outcomesPath = "/api/ai/evidence/rag-outcomes"
const reviewerBackgroundReads = [reviewQueuePath, outcomesPath]

function fulfillOutcomes(route: Route) {
  expect(route.request().method()).toBe("POST")
  expect(route.request().postDataJSON()).toEqual({ companyId: 7 })
  return route.fulfill({ json: {
    windowDays: 7,
    turns: 4,
    withheld: 1,
    withholdRate: 0.25,
    models: [{ provider: "fixture", model: "Synthetic model", turns: 4, withheld: 1, repaired: 0, withholdRate: 0.25 }],
    byReasonAndModel: [{ provider: "fixture", model: "Synthetic model", reason: "coverage_gap", withheld: 1, rate: 0.25 }],
    truncated: false,
  } })
}

async function noPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
}

async function waitForInspector(page: Page) {
  await expect(page.getByTestId("harness-inspector-fixture")).toHaveAttribute("data-ready", "true", { timeout: 30_000 })
}

test.describe("AI evidence run deep links", () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test.describe.configure({ timeout: 60_000 })
  const runId = 742
  const runTitle = `Run #${runId}`
  const linkedRun = { runId, status: "failed", stepCount: 0, tokensUsed: 300, claimIds: [], errorMessage: "Private coverage_gap diagnostic" }
  const cases = [
    {
      name: "shows the blocked answer, repair and usage without opening unpublished claims",
      status: 200,
      json: {
        ...linkedRun,
        claimIds: [8],
        answer: "Private rejected candidate",
        answerOutcome: { released: false, withholdReason: "coverage_gap", repairAttempts: 1 },
        economics: {
          attemptCount: 2, attemptStatuses: ["succeeded"], reservationStatuses: ["settled"],
          inputTokens: 250, outputTokens: 50, settledUnits: 42, currency: "USD",
        },
      },
      visible: [runTitle, "Failed", "Verification blocked", "Reason: Claims do not cover answer", "No answer released.", "Repair attempts: 1", "300 tokens", "Settled usage: 0.000042 USD"],
      hidden: ["Inspection unavailable", "No published claims are available for this run."],
    },
    {
      name: "does not infer a legacy run’s reason from the aggregate or raw error",
      status: 200,
      json: linkedRun,
      visible: [runTitle, "Failed", "No verification reason is available for this run.", "No published claims are available for this run.", "300 tokens"],
      hidden: ["Inspection unavailable", "Verification blocked", "Reason: Claims do not cover answer", "No answer released."],
    },
    {
      name: "preserves the run summary and released claim lineage",
      status: 200,
      json: { ...linkedRun, status: "completed", answerOutcome: { released: true, repairAttempts: 0 }, claimIds: [8] },
      claimId: 8,
      visible: [runTitle, "Completed", "Released claim statement"],
      hidden: ["Inspection unavailable", "No answer released.", "No published claims are available for this run."],
    },
    {
      name: "keeps the run outcome when the released claim read is unavailable",
      status: 200,
      json: { ...linkedRun, status: "completed", answerOutcome: { released: true, repairAttempts: 0 }, claimIds: [8] },
      claimId: 8,
      claimStatus: 503,
      visible: [runTitle, "Completed", "Inspection unavailable"],
      hidden: ["Released claim statement", "No answer released.", "No published claims are available for this run."],
    },
    {
      name: "rejects a successful response for a different run",
      status: 200,
      json: { ...linkedRun, runId: runId + 1, answerOutcome: { released: false, withholdReason: "coverage_gap", repairAttempts: 1 } },
      visible: ["Inspection unavailable"],
      hidden: [runTitle, `Run #${runId + 1}`, "No answer released.", "Reason: Claims do not cover answer"],
    },
    {
      name: "reports denied run access without inferring an answer outcome",
      status: 403,
      json: { error: "Private coverage_gap diagnostic" },
      visible: ["Access denied"],
      hidden: [runTitle, "Inspection unavailable", "No answer released.", "No published claims are available for this run."],
    },
    {
      name: "reports an unavailable run read without inferring an answer outcome",
      status: 503,
      json: { error: "Private coverage_gap diagnostic" },
      visible: ["Inspection unavailable"],
      hidden: [runTitle, "Access denied", "No answer released.", "No published claims are available for this run."],
    },
  ]

  for (const scenario of cases) {
    test(scenario.name, async ({ page }) => {
      const inspections: string[] = []
      await page.route("**/api/ai/**", async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === outcomesPath) return fulfillOutcomes(route)
        if (path === reviewQueuePath) return route.fulfill({ json: { claims: [], decisions: [], components: [] } })
        if (path.startsWith("/api/ai/evidence/")) inspections.push(path)
        if (path === inspectRunPath) {
          expect(route.request().method()).toBe("POST")
          expect(route.request().postDataJSON()).toEqual({ companyId: 7, runId, metadataOnly: true })
          return route.fulfill({ status: scenario.status, json: scenario.json })
        }
        if (path === inspectPath && scenario.claimId) {
          expect(route.request().postDataJSON()).toEqual({ companyId: 7, kind: "claim", id: scenario.claimId })
          if (scenario.claimStatus) return route.fulfill({ status: scenario.claimStatus })
          return route.fulfill({ json: { targetKind: "claim", targetId: scenario.claimId, lineagePasses: true, claims: [{ id: scenario.claimId, statement: "Released claim statement", status: "current" }] } })
        }
        return route.fulfill({ status: 403 })
      })

      await page.goto(`/harness-inspector?companyId=7&runId=${runId}`, { waitUntil: "domcontentloaded" })
      await waitForInspector(page)
      await page.getByRole("button", { name: "Review evidence", exact: true }).click()
      await expect(page.getByText("1 of 4 answers withheld (25.0%)", { exact: true })).toBeVisible()
      for (const text of scenario.visible) await expect(page.getByText(text, { exact: true })).toBeVisible()
      for (const text of [...scenario.hidden, "Private rejected candidate", "Private coverage_gap diagnostic"]) {
        await expect(page.getByText(text, { exact: true })).toHaveCount(0)
      }
      // Next dev's Strict Mode can replay and abort the mount-time run read.
      expect(inspections).toContain(inspectRunPath)
      expect(inspections.filter((path) => path !== inspectRunPath)).toEqual(scenario.claimId ? [inspectPath] : [])
      await noPageOverflow(page)
    })
  }
})

test("reopens the scoped lifecycle record from its URL and denies a company outside the list", async ({ page }) => {
  // Routing disables the HTTP cache for all three navigations, including the reload.
  test.setTimeout(90_000)
  const inspected: unknown[] = []
  await page.route("**/api/ai/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path !== "/api/ai/runs/lifecycle") return route.fulfill({ status: 404 })
    inspected.push(route.request().postDataJSON())
    return route.fulfill({ json: { runId: 42, state: "parked", questions: [], events: [] } })
  })

  await page.goto("/harness-inspector?tab=run-lifecycle&companyId=7&runId=42", { waitUntil: "domcontentloaded" })
  await waitForInspector(page)
  const expected = { companyId: 7, intent: { kind: "inspect", runId: 42 } }
  const link = page.getByRole("link", { name: "Run #42", exact: true })
  await expect(link).toHaveAttribute("href", "/ai-harness?tab=run-lifecycle&companyId=7&runId=42")
  expect(inspected.length).toBeGreaterThan(0)
  expect(inspected).toEqual(Array.from({ length: inspected.length }, () => expected))
  const initialRequests = inspected.length

  await page.reload({ waitUntil: "domcontentloaded" })
  await waitForInspector(page)
  await expect(link).toBeVisible()
  expect(inspected.length).toBeGreaterThan(initialRequests)
  expect(inspected).toEqual(Array.from({ length: inspected.length }, () => expected))
  const reopenedRequests = inspected.length

  await page.goto("/harness-inspector?tab=run-lifecycle&companyId=77&runId=42", { waitUntil: "domcontentloaded" })
  await waitForInspector(page)
  await expect(page.getByRole("alert").filter({
    hasText: "This run is unavailable to the current session.",
  })).toBeVisible()
  await expect(link).toHaveCount(0)
  expect(inspected).toHaveLength(reopenedRequests)
})

test("Run activity opens only recorded follow-ups from the inspected run", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const reads: number[] = []
  await page.route("**/api/ai/**", (route) => {
    if (!route.request().url().endsWith("/runs/lifecycle")) return route.fulfill({ status: 404 })
    const { companyId, intent } = route.request().postDataJSON()
    expect(companyId).toBe(7)
    expect(intent.kind).toBe("inspect")
    reads.push(intent.runId)
    return route.fulfill({ json: {
      runId: intent.runId, state: "parked",
      ...(intent.runId === 42 && {
        events: [{ id: 8, kind: "checkpoint", cursor: 9 }],
        queuedInputs: [{ id: 1, status: "promoted", promotedRunId: 46 }],
      }),
    } })
  })

  await page.goto("/harness-inspector?tab=run-lifecycle&companyId=7&runId=42")
  const toggle = page.getByRole("button", { name: "Run activity", exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByTestId("record-graph")).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await page.getByTestId("record-graph").getByRole("button", { name: /Run #46/ }).click()
  expect(reads.every((id) => id === 42)).toBe(true)
  await page.getByRole("button", { name: "Open follow-up run", exact: true }).click()
  await expect(page.getByRole("link", { name: "Run #46", exact: true })).toBeVisible()
  expect(reads.at(-1)).toBe(46)
  await expect(toggle).toHaveCount(0)
  await noPageOverflow(page)
})

for (const width of [320, 390]) {
  test.describe(`AI inspector at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } })
    test.describe.configure({ timeout: 60_000 })

    test("opens a loaded run and keeps technical lookup drafts through keyboard disclosure", { tag: "@aside-fit" }, async ({ page }, testInfo) => {
      const requests: Array<{ path: string; body: Record<string, unknown> }> = []
      await page.route("**/api/ai/**", async (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        const body = request.postDataJSON() as Record<string, unknown>
        requests.push({ path, body })
        if (path.endsWith("/history")) return route.fulfill({ json: { runs: [run], nextCursor: null } })
        if (path === "/api/ai/runs/lifecycle" && (body.intent as { kind?: string })?.kind === "inspect") return route.fulfill({ json: { runId: 42, state: "parked", continuation: { runId: 42, checkpointHash, cursor: 3, concurrencyVersion: 2 }, questions: [{ id: 5, key: "site", prompt: "Which site should receive stock?", status: "open", required: true, revision: 1 }], events: [] } })
        if (path.endsWith("/runs/inspect")) return route.fulfill({ status: 404, json: { error: "Synthetic transcript unavailable" } })
        return route.fulfill({ status: 403, json: { error: "No synthetic mutations are allowed" } })
      })
      await page.goto("/harness-inspector", { waitUntil: "domcontentloaded" })
      await waitForInspector(page)
      const manual = page.locator("summary").filter({ hasText: "Advanced: find a run by identifier" })
      await expect(page.locator("#lifecycle-run-id")).toBeHidden()
      await manual.focus()
      await page.keyboard.press("Enter")
      await page.locator("#lifecycle-run-id").fill("57")
      await manual.focus()
      await page.keyboard.press("Space")
      await expect(page.locator("#lifecycle-run-id")).toBeHidden()
      await page.keyboard.press("Enter")
      await expect(page.locator("#lifecycle-run-id")).toHaveValue("57")
      expect(requests).toEqual([])
      await page.getByRole("button", { name: "Load history", exact: true }).click()
      await expect(page.getByRole("link", { name: "View evidence", exact: true })).toHaveAttribute("href", "/ai-harness?tab=evidence-reviewer&companyId=7&runId=42")
      await page.getByRole("button", { name: "Run #42", exact: true }).click()
      await expect(page.getByText("Which site should receive stock?", { exact: true })).toBeVisible()
      expect(requests.find((request) => request.path === "/api/ai/runs/lifecycle")?.body).toEqual({ companyId: 7, intent: { kind: "inspect", runId: 42 } })
      const diagnostics = page.locator("summary").filter({ hasText: "Technical inspector: run checkpoint" })
      await expect(page.locator("code").filter({ hasText: checkpointHash })).toBeHidden()
      await diagnostics.focus()
      await page.keyboard.press("Enter")
      await expect(page.locator("code").filter({ hasText: checkpointHash })).toBeVisible()
      const checkpoint = page.getByTestId("harness-inspector").filter({ has: diagnostics })
      expect(await checkpoint.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
      await noPageOverflow(page)
      expect(requests.every((request) => request.path.endsWith("/history") || request.path.endsWith("/runs/inspect") || (request.body.intent as { kind?: string })?.kind === "inspect")).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`run-inspector-${width}.png`) })
    })

    test("keeps the latest selected evidence when an earlier read completes late", async ({ page }) => {
      let releaseFirst: (() => void) | undefined
      const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
      let firstFinished: (() => void) | undefined
      const firstDone = new Promise<void>((resolve) => { firstFinished = resolve })
      const inspected: number[] = []
      const requests: string[] = []
      await page.route("**/api/ai/**", async (route) => {
        const path = new URL(route.request().url()).pathname
        requests.push(path)
        if (path === outcomesPath) return fulfillOutcomes(route)
        if (path === reviewQueuePath) return route.fulfill({ json: { claims: [
          { id: 8, statement: "Synthetic claim A", reviewableByViewer: false },
          { id: 9, statement: "Synthetic claim B", reviewableByViewer: false },
        ], decisions: [], components: [] } })
        if (path === inspectPath) {
          const body = route.request().postDataJSON() as { id: number }
          inspected.push(body.id)
          if (body.id === 8) await firstGate
          await route.fulfill({ json: { targetKind: "claim", targetId: body.id, lineagePasses: true, claims: [{ id: body.id, statement: `Selected evidence ${body.id}`, status: "current" }] } }).catch(() => {})
          if (body.id === 8) firstFinished!()
          return
        }
        return route.fulfill({ status: 403, json: { error: "No synthetic mutations are allowed" } })
      })
      await page.goto("/harness-inspector", { waitUntil: "domcontentloaded" })
      await waitForInspector(page)
      await page.getByRole("button", { name: "Review evidence", exact: true }).click()
      await expect(page.getByText("1 of 4 answers withheld (25.0%)", { exact: true })).toBeVisible()
      await page.getByTestId("queue-claim-8").getByRole("button", { name: "Inspect", exact: true }).click()
      await expect.poll(() => inspected).toContain(8)
      await page.getByTestId("queue-claim-9").getByRole("button", { name: "Inspect", exact: true }).click()
      await expect(page.getByText("Selected evidence 9", { exact: true })).toBeVisible()
      releaseFirst!()
      await firstDone
      await expect(page.getByText("Selected evidence 9", { exact: true })).toBeVisible()
      await expect(page.getByText("Selected evidence 8", { exact: true })).toHaveCount(0)
      await page.getByRole("button", { name: "Use this claim in a proposed decision", exact: true }).click()
      await expect(page.locator("#adopted-claims")).toHaveValue("9")
      await expect(page.locator("#decision-title")).toBeFocused()
      expect(requests.filter((path) => !reviewerBackgroundReads.includes(path))).toEqual([inspectPath, inspectPath])
      expect(inspected).toEqual([8, 9])
      await noPageOverflow(page)
    })

    test("keeps manual evidence lookup advanced and reports access denial without a verdict", async ({ page }, testInfo) => {
      const paths: string[] = []
      await page.route("**/api/ai/**", async (route) => {
        const path = new URL(route.request().url()).pathname
        paths.push(path)
        if (path === outcomesPath) return fulfillOutcomes(route)
        if (path === reviewQueuePath) return route.fulfill({ json: { claims: [], decisions: [], components: [] } })
        if (path === inspectPath) return route.fulfill({ status: 403, json: { error: "Synthetic reviewer access denied" } })
        return route.fulfill({ status: 403, json: { error: "No synthetic mutations are allowed" } })
      })
      await page.goto("/harness-inspector", { waitUntil: "domcontentloaded" })
      await waitForInspector(page)
      await page.getByRole("button", { name: "Review evidence", exact: true }).click()
      const lookup = page.locator("summary").filter({ hasText: "Advanced: find evidence by identifier" })
      await expect(page.locator("#evidence-target-id")).toBeHidden()
      await lookup.focus()
      await page.keyboard.press("Enter")
      await page.locator("#evidence-target-id").fill("91")
      await lookup.focus()
      await page.keyboard.press("Space")
      await expect(page.locator("#evidence-target-id")).toBeHidden()
      await page.keyboard.press("Enter")
      await expect(page.locator("#evidence-target-id")).toHaveValue("91")
      expect(paths.filter((path) => !reviewerBackgroundReads.includes(path))).toEqual([])
      await page.getByRole("button", { name: "Inspect lineage", exact: true }).click()
      await expect(page.getByRole("alert").filter({ hasText: "Synthetic reviewer access denied" })).toBeVisible()
      expect(paths.filter((path) => !reviewerBackgroundReads.includes(path))).toEqual([inspectPath])
      await noPageOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`evidence-inspector-${width}.png`) })
    })
  })
}

test("compares saved runs by ID and shows the evidence visible to the reviewer", async ({ page }) => {
  test.setTimeout(60_000)
  const calls: string[] = []
  const metadataReads: number[] = []
  const left = { runId: 42, checkpointHash, cursor: 3, concurrencyVersion: 2 }
  const right = { runId: 71, checkpointHash: "b".repeat(64), cursor: 4, concurrencyVersion: 6 }

  await page.route("**/api/ai/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    expect(body.companyId).toBe(7)
    if (path.endsWith("/history")) return route.fulfill({ json: { runs: [run], nextCursor: null } })
    if (path.endsWith("/runs/inspect")) {
      const first = body.runId === left.runId
      expect([left.runId, right.runId]).toContain(body.runId)
      if (calls.includes("compare")) expect(body.metadataOnly).toBe(true)
      if (body.metadataOnly) metadataReads.push(body.runId)
      return route.fulfill({ json: {
        runId: body.runId, status: "completed", stepCount: 1, tokensUsed: first ? 22 : 36,
        claimIds: first ? [301] : [302], contributionIds: first ? [71] : [82],
        answer: "Sensitive report data", claims: [{ statement: "Sensitive claim text" }],
        transcript: [{ id: 1, stepNo: 0, toolName: "report.read", inputHash: first ? checkpointHash : right.checkpointHash,
          durationMs: 5, outputRowCount: first ? 2 : 5, error: false }],
      } })
    }
    expect(path).toBe("/api/ai/runs/lifecycle")
    calls.push(body.intent.kind)
    if (body.intent.kind === "inspect") {
      const token = body.intent.runId === left.runId ? left : right
      expect(body.intent).toEqual({ kind: "inspect", runId: token.runId })
      return route.fulfill({ json: { runId: token.runId, state: "completed", continuation: token } })
    }
    expect(body.intent).toEqual({ kind: "compare", continuation: left, rightRunId: right.runId, right, idempotencyKey: expect.any(String) })
    return route.fulfill({ json: {
      runId: left.runId, state: "completed", continuation: left,
      comparison: { leftRunId: left.runId, rightRunId: right.runId, leftContinuation: left, rightContinuation: right },
    } })
  })

  await page.goto("/harness-inspector", { waitUntil: "domcontentloaded" })
  await waitForInspector(page)
  await page.getByRole("button", { name: "Load history", exact: true }).click()
  await page.getByRole("button", { name: "Run #42", exact: true }).click()
  await page.locator("#lifecycle-command").click()
  await page.getByRole("option", { name: "Compare", exact: true }).click()
  const submit = page.getByRole("button", { name: "Execute Compare" })
  await page.getByLabel("Other run ID").fill("42")
  await expect(submit).toBeDisabled()
  await page.getByLabel("Other run ID").fill("71")
  await submit.click()
  const result = page.getByRole("table", { name: "Comparison" })
  await expect(result.getByRole("row").filter({ hasText: "Claim IDs" })).toHaveText(/301.*302/)
  await expect(result.getByRole("row").filter({ hasText: "Recorded usage" })).toHaveText(/22 tokens.*36 tokens/)
  await expect(result.getByRole("row").filter({ hasText: "Different input hashes" })).toHaveText(/2 row\(s\).*5 row\(s\)/)
  await expect(page.getByText(/Sensitive (report data|claim text)/)).toHaveCount(0)
  expect(calls).toEqual(["inspect", "inspect", "compare"])
  expect([...new Set(metadataReads)].sort((a, b) => a - b)).toEqual([left.runId, right.runId])
})

test("tenant admins can grant a protected report to one role and preview its current access", async ({ page }) => {
  const operation = "expense_posting_review_v1"
  const policy = { preset: "balanced", providerMode: "approvedZeroRetention", externalSearch: false,
    allowMarginComparison: false, fields: {}, roles: {}, users: {} }
  let saved = false
  let wrongOrg = false
  const actor = "a".repeat(64)
  await page.route("**/api/ai/harness/privacy-policy", async route => {
    const method = route.request().method()
    const original = { organizationId: wrongOrg ? "28" : "27", revision: 1, policy, fieldCatalog: ["hr_expense.total_amount"],
      operationCatalog: [{ id: operation, inputFields: ["hr_expense.total_amount"], result: "expense_posting_summary", release: "initiating_actor" }] }
    if (method === "GET") return route.fulfill({ json: original })
    const body = route.request().postDataJSON()
    expect(body.expectedOrganizationId).toBe("27")
    expect(body.policy.roles["9"].operationGrants).toEqual({ [operation]: true })
    expect(body.policy.operationGrants).toBeUndefined()
    if (method === "POST") {
      expect(body.actorIdentity).toBe(actor)
      expect(body.companyId).toBe("7")
      return route.fulfill({ json: { privacy: { providerMode: "approvedZeroRetention", externalSearch: false, sensitiveFields: [] },
        operations: { [operation]: { allowed: true, externalRelease: false } }, mayReadBuyingPrice: false, maySeeWinner: false,
        mayReleaseWinnerToModel: false } })
    }
    expect(method).toBe("PUT")
    expect(body.expectedRevision).toBe(1)
    saved = true
    return route.fulfill({ json: { ...original, revision: 2, policy: body.policy } })
  })
  await page.goto("/harness-inspector")
  await expect(page.getByTestId("harness-inspector-fixture")).toHaveAttribute("data-ready", "true")
  await page.getByRole("button", { name: "Privacy settings" }).click()
  await page.getByLabel("Role ID").fill("9")
  await page.getByRole("combobox", { name: "Review monthly expense posting evidence" }).click()
  await page.getByRole("option", { name: "Allow", exact: true }).click()
  await page.getByRole("combobox", { name: "Company", exact: true }).click()
  await page.getByRole("option", { name: "Synthetic review company", exact: true }).click()
  await page.getByLabel("User identity").fill(actor)
  await page.getByRole("button", { name: "Check access" }).click()
  await expect(page.getByRole("definition").filter({ hasText: /^Allowed$/ })).toHaveCount(1)
  await page.getByRole("button", { name: "Save policy" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Privacy policy saved" })).toBeVisible()
  expect(saved).toBe(true)
  wrongOrg = true
  await page.getByRole("button", { name: "Reload policy" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "could not be loaded" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Save policy" })).toHaveCount(0)
})

test("cash review needs an explicit confirmation, current pricing and an exact date", async ({ page }) => {
  // The disabled server-rendered button becomes interactive after hydration.
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 390, height: 844 })
  let units = "48"
  const runs: unknown[] = []
  await page.route("**/api/ai/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === "/api/ai/rag/plan")
      return route.fulfill({
        json: {
          plan: "handoff",
          skill: "finance_report_review",
          from: "2024-02-29",
          through: "2024-02-29",
          estimate: { agent_id: 8, currency: "USD", estimated_units: units, prices: ["1.2", "3.4"] },
        },
      })
    if (path !== "/api/ai/skills/finance/finance_report_review") return route.fulfill({ status: 404 })
    runs.push(route.request().postDataJSON())
    return route.fulfill({
      json: {
        decision: { decision: { outcome: "allow" } },
        run: {
          run_id: 42,
          agent_id: 8,
          skill_key: "finance_report_review",
          status: "completed",
          summary: "Reviewed synthetic evidence.",
        },
      },
    })
  })
  await page.goto("/chat-cash-review", { waitUntil: "domcontentloaded" })
  const ask = page.getByRole("button", { name: "Request review" })
  const confirm = page.getByRole("button", { name: "Confirm review" })
  await expect(ask).toBeEnabled({ timeout: 30_000 })
  await ask.click()
  await expect(page.getByText(/Estimated 48 USD/)).toBeVisible()
  await noPageOverflow(page)
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toHaveCount(0)
  await ask.click()
  await expect(confirm).toBeVisible()
  units = "52"
  await confirm.click()
  await expect(page.getByRole("status")).toContainText("estimate or access changed")
  expect(runs).toEqual([])
  await ask.click()
  await expect(page.getByText(/Estimated 52 USD/)).toBeVisible()
  const date = page.getByLabel("As of (UTC)", { exact: true })
  await date.fill("2024-03-15")
  await date.blur()
  await confirm.click()
  await expect(page.getByRole("status")).toContainText("review #42")
  expect(runs).toEqual([
    {
      companyId: 7,
      agentId: 8,
      inputs: { date: "2024-03-15", timezone: "UTC", reportKey: "cash_mobile_money_v1" },
    },
  ])
})
