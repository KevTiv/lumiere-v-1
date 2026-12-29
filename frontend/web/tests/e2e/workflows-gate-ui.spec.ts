import { matchesOperationResponse } from "./operation-response"
/**
 * Gate UI — workflows + approvals product surface.
 *
 * Covers publish/simulate, approval inbox, company switcher, migrations/ops tabs,
 * and dead-letter recovery controls.
 */
import { expect, test } from "@playwright/test"

import {
  selectModuleTab,
  activeTabEntityTable,
  assertModuleTabs,
  callReducerBff,
  chooseSelectOptionByTriggerValue,
  chooseSelectOptionByValue,
  expectNoAppError,
  fillField,
  gotoModule,
  openEntityCreate,
  openWorkflowVersionRow,
  scalarQueryId,
  seedPublishableWorkflowDraft,
  smokeName,
  submitForm,
  waitForWorkflowVersionStatus,
} from "./helpers"
import { createDraftSaleOrder } from "./sales-order-fixtures"

const WORKFLOW_TAB_IDS = [
  "dashboard",
  "workflows",
  "versions",
  "instances",
  "operations",
  "deadLetters",
  "migrations",
  "migrationResults",
] as const

test.describe("Gate UI — workflows and approvals", { tag: ["@gate-ui", "@p0"] }, () => {
  test("workflows module tabs render including ops, dead letters, and migrations", async ({
    page,
  }) => {
    await gotoModule(page, "/workflows", "workflows")
    await assertModuleTabs(page, "workflows", WORKFLOW_TAB_IDS, async (p, tabId) => {
      if (tabId === "dashboard") {
        await expect(p.getByTestId("quick-action-new_workflow")).toBeVisible()
        return
      }
      await expect(activeTabEntityTable(p)).toBeVisible()
      if (tabId === "workflows") {
        await expect(p.getByTestId("module-create-workflows-workflows")).toBeVisible()
      }
      if (tabId === "migrations") {
        await expect(p.getByTestId("module-create-workflows-migrations")).toBeVisible()
      }
    })
    await expectNoAppError(page)
  })

  test("creates a workflow, publishes, simulates, and retires from the version dialog", async ({
    page,
  }) => {
    test.setTimeout(180_000)

    const workflowName = smokeName("gate-wf")
    const workflowKey = workflowName.toLowerCase().replace(/-/g, "_")

    await openEntityCreate(page, "/workflows", "workflows", "workflows", "new-workflow")
    await fillField(page, "workflowKey", workflowKey)
    await fillField(page, "name", workflowName)
    await fillField(page, "model", "e2e.subject")
    await fillField(page, "schemaVersion", "1")
    const createWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "create_workflow"),
      { timeout: 30_000 },
    )
    await submitForm(page, "new-workflow")
    const createRes = await createWait
    expect(createRes.ok(), await createRes.text()).toBe(true)
    await expect(page.getByText(workflowKey).first()).toBeVisible({ timeout: 30_000 })

    // Graph upsert via BFF (designer WIP); then publish + simulate through the UI dialog.
    const seeded = await seedPublishableWorkflowDraft(page, {
      workflowKey: `${workflowKey}_graph`,
      name: `${workflowName} graph`,
    })

    await openWorkflowVersionRow(page, seeded.versionId)
    await expect(page).toHaveURL(new RegExp(`tab=versions&highlight=${seeded.versionId}$`))
    await page.goBack()
    await expect(page.getByTestId("workflow-row-dialog-versions")).toBeHidden()
    await page.goForward()
    await expect(page.getByTestId("workflow-row-dialog-versions")).toBeVisible()
    await page.reload()
    await expect(page.getByTestId("workflow-row-dialog-versions")).toBeVisible()
    await expect(page.getByTestId("workflow-version-publish")).toBeVisible()
    await page.getByText("Draft test inputs").click()
    await page.getByLabel("Sample fields (optional)").fill("invalid JSON")
    await page.getByTestId("workflow-version-simulate").click()
    await expect(page.getByTestId("workflow-row-dialog-error")).toHaveText("Sample fields must be valid JSON.")

    const publishWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "publish_workflow_version"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-version-publish").click()
    const publishRes = await publishWait
    expect(publishRes.ok(), await publishRes.text()).toBe(true)
    await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")
    const publishUrl = new URL(publishRes.request().url())
    const stalePublish = await page.request.post(`${publishUrl.pathname}${publishUrl.search}`, {
      headers: { "Content-Type": "application/json" },
      data: publishRes.request().postDataJSON(),
    })
    expect(stalePublish.status()).toBe(422)
    await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")

    await openWorkflowVersionRow(page, seeded.versionId)
    await expect(page.getByTestId("workflow-version-simulate")).toBeVisible()
    const diagramToggle = page.getByTestId("workflow-version-diagram-toggle")
    await expect(diagramToggle).toHaveAccessibleName("View diagram")
    await diagramToggle.click()
    const diagram = page.getByTestId("workflow-version-diagram")
    await expect(diagram).toContainText("Start")
    await expect(diagram).toContainText("End")
    const simulateWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "simulate_workflow"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-version-simulate").click()
    const simulateRes = await simulateWait
    expect(simulateRes.ok(), await simulateRes.text()).toBe(true)
    await expect(diagram.getByTestId("workflow-simulation-path")).toBeVisible()
    await expect(page.getByTestId("workflow-row-dialog-versions").getByRole("status").filter({ hasText: "Simulation completed." }))
      .toHaveText("Simulation completed.")

    await expect(diagram).toContainText("Last simulated step")
    await diagramToggle.click()
    await expect(diagramToggle).toHaveAttribute("aria-expanded", "false")
    await expect(diagram.getByTestId("record-graph")).toHaveCount(0)
    await expect(diagram.getByTestId("workflow-simulation-path")).toBeVisible()
    await expect(diagram).toContainText("Last simulated step")

    const replayed: string[] = []
    const watchReplay = (response: import("@playwright/test").Response) => {
      if (matchesOperationResponse(response, "simulate_workflow")) replayed.push(response.url())
    }
    page.on("response", watchReplay)
    await page.reload()
    await expect(diagram.getByTestId("workflow-simulation-path")).toBeVisible()
    page.off("response", watchReplay)
    expect(replayed).toEqual([])

    await expect(page.getByTestId("workflow-version-retire")).toBeVisible()
    const retireWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "retire_workflow_version"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-version-retire").click()
    const retireRes = await retireWait
    expect(retireRes.ok(), await retireRes.text()).toBe(true)
    await waitForWorkflowVersionStatus(page, seeded.versionId, "Retired")
    const retireUrl = new URL(retireRes.request().url())
    const staleRetire = await page.request.post(`${retireUrl.pathname}${retireUrl.search}`, {
      headers: { "Content-Type": "application/json" },
      data: retireRes.request().postDataJSON(),
    })
    expect(staleRetire.status()).toBe(422)
    await waitForWorkflowVersionStatus(page, seeded.versionId, "Retired")
    await expectNoAppError(page)
  })

  test("starts and signals a published workflow with canonical subject snapshots", async ({
    page,
  }) => {
    test.setTimeout(240_000)

    const orderId = await createDraftSaleOrder(page, smokeName("workflow-subject"))
    const seeded = await seedPublishableWorkflowDraft(page, {
      workflowKey: smokeName("workflow-runtime").toLowerCase().replace(/-/g, "_"),
      name: "Workflow runtime snapshot gate",
      model: "sale_order",
      signalKey: "complete",
    })

    await openWorkflowVersionRow(page, seeded.versionId)
    const publishWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "publish_workflow_version"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-version-publish").click()
    const publishRes = await publishWait
    expect(publishRes.ok(), await publishRes.text()).toBe(true)
    await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")

    await openWorkflowVersionRow(page, seeded.versionId)
    await page.getByTestId("workflow-version-start-subject-id").fill(String(orderId))
    const snapshotWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "request_workflow_subject_snapshot"),
      { timeout: 30_000 },
    )
    const startWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "start_workflow"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-version-start").click()
    const [snapshotRes, startRes] = await Promise.all([snapshotWait, startWait])
    expect(snapshotRes.ok(), await snapshotRes.text()).toBe(true)
    expect(startRes.ok(), await startRes.text()).toBe(true)

    let instanceId = 0
    await expect
      .poll(
        async () => {
          const res = await page.request.get("/api/query/workflow-instances")
          if (!res.ok()) return 0
          const json = (await res.json()) as { data?: Record<string, unknown>[] }
          const row = (json.data ?? []).find(
            (candidate) =>
              scalarQueryId(candidate.workflowVersionId ?? candidate.workflow_version_id) ===
                seeded.versionId &&
              scalarQueryId(candidate.subjectId ?? candidate.subject_id) === orderId,
          )
          instanceId = scalarQueryId(row?.id) ?? 0
          return instanceId
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0)

    await gotoModule(page, "/workflows", "workflows")
    await selectModuleTab(page, "workflows", "instances")
    const instanceRow = activeTabEntityTable(page).getByTestId(`entity-row-${instanceId}`)
    await expect(instanceRow).toBeVisible({ timeout: 30_000 })
    await instanceRow.click()
    await expect(page.getByTestId("workflow-row-dialog-instances")).toBeVisible()
    const decisions = page.getByTestId("workflow-instance-decision-history")
    await expect(decisions.getByRole("listitem").first()).toContainText("Start")
    await page.getByTestId("workflow-instance-cancel").click()
    await expect(page.getByTestId("workflow-instance-cancel-confirm")).toBeDisabled()
    await page.getByRole("button", { name: "Go back", exact: true }).click()
    await expect(page.getByTestId("workflow-instance-cancel-confirm")).toHaveCount(0)
    await chooseSelectOptionByTriggerValue(page, page.getByTestId("workflow-instance-signal-key"), "complete")

    const signalSnapshotWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "request_workflow_subject_snapshot"),
      { timeout: 30_000 },
    )
    const signalWait = page.waitForResponse(
      (res) => matchesOperationResponse(res, "signal_workflow"),
      { timeout: 30_000 },
    )
    await page.getByTestId("workflow-instance-signal").click()
    const [signalSnapshotRes, signalRes] = await Promise.all([
      signalSnapshotWait,
      signalWait,
    ])
    expect(signalSnapshotRes.ok(), await signalSnapshotRes.text()).toBe(true)
    expect(signalRes.ok(), await signalRes.text()).toBe(true)
    await expectNoAppError(page)
  })

  test("approvals inbox loads with company scope and company switcher", async ({ page }) => {
    await gotoModule(page, "/approvals")
    const inbox = page.getByTestId("module-view-approvals")
    await expect(inbox).toBeVisible()
    await expect(inbox.getByRole("heading", { name: "Approval inbox", exact: true })).toBeVisible()

    await expect(page.getByTestId("company-switcher-loading")).toHaveCount(0, {
      timeout: 30_000,
    })
    const switcher = page.getByTestId("company-switcher-trigger")
    const staticCompany = page.getByTestId("company-switcher-static")
    await expect(switcher.or(staticCompany)).toBeVisible({ timeout: 30_000 })

    if (await switcher.isVisible()) {
      await switcher.click()
      const option = page.locator("[data-testid^='company-switcher-option-']").first()
      await expect(option).toBeVisible()
      await option.click()
    }

    await expect(inbox.getByTestId("approvals-inbox-count")).toBeVisible({ timeout: 30_000 })
    const emptyInbox = inbox.getByTestId("approvals-inbox-empty")
    const firstAssignment = inbox.locator("[data-testid^='approval-card-']").first()
    await expect(emptyInbox.or(firstAssignment)).toBeVisible({ timeout: 30_000 })
    if (await firstAssignment.isVisible()) {
      const assignmentTestId = await firstAssignment.getAttribute("data-testid")
      expect(assignmentTestId).toMatch(/^approval-card-[1-9]\d*$/)
      const assignment = inbox.getByTestId(assignmentTestId!)
      await expect(assignment.getByText(/^(Open|Claimed)$/, { exact: true })).toBeVisible()
      const sourceLink = assignment.getByRole("link", { name: "Open record", exact: true })
      if (await sourceLink.count()) {
        await expect(sourceLink).toBeVisible()
        await expect(sourceLink).toHaveAttribute("href", /^\/(?!\/)/)
      }
      await assignment.locator("summary").filter({ hasText: "Review assignment" }).click()
      await expect(assignment.locator("details")).toHaveAttribute("open", "")
      await expect(assignment.getByRole("button", { name: "Approve", exact: true })).toBeVisible()
      await expect(assignment.getByRole("button", { name: "Reject", exact: true })).toBeVisible()
      await expect(assignment.getByRole("button", { name: "Comment", exact: true })).toBeVisible()
    }
    const manageRules = inbox.getByRole("link", {
      name: "Manage approval rules",
      exact: true,
    })
    await expect(manageRules).toHaveAttribute("href", "/workflows")
    await expectNoAppError(page)
    await manageRules.click()
    await expect(page).toHaveURL((url) => url.pathname === "/workflows")
    await expect(page.getByTestId("module-view-workflows")).toBeVisible()
    await expectNoAppError(page)
  })

  test("migration create form and dead-letter recovery surface are reachable", async ({
    page,
  }) => {
    const seeded = await seedPublishableWorkflowDraft(page, {
      workflowKey: smokeName("mig-ui").toLowerCase().replace(/-/g, "_"),
    })

    await gotoModule(page, "/workflows", "workflows")
    await selectModuleTab(page, "workflows", "migrations")
    await page.getByTestId("module-create-workflows-migrations").click()
    await expect(page.getByTestId("form-modal-create-migration-plan")).toBeVisible()
    await chooseSelectOptionByValue(page, "workflowId", seeded.workflowId)
    await chooseSelectOptionByValue(page, "sourceWorkflowVersionId", seeded.versionId)
    await chooseSelectOptionByValue(page, "targetWorkflowVersionId", seeded.versionId)
    await page
      .getByTestId("form-modal-create-migration-plan")
      .getByRole("button", { name: /^cancel$/i })
      .click()
    // The form was edited, so closing it asks before discarding.
    await page.getByTestId("discard-changes-confirm").click()
    await expect(page.getByTestId("form-modal-create-migration-plan")).toBeHidden()

    await selectModuleTab(page, "workflows", "deadLetters")
    await expect(activeTabEntityTable(page)).toBeVisible()
    await expectNoAppError(page)
  })
})

test.describe(
  "WRK-009 workflow definition approve and complete lifecycle",
  { tag: ["@gate-ui", "@p0"] },
  () => {
    test("creates a workflow, publishes the draft, and retires the version via BFF reducers", async ({
      page,
    }) => {
      test.setTimeout(180_000)

      const seeded = await seedPublishableWorkflowDraft(page, {
        workflowKey: smokeName("wrk009").toLowerCase().replace(/-/g, "_"),
        name: `WRK-009 ${smokeName("wf")}`,
      })

      await callReducerBff(page, "publish_workflow_version", [
        seeded.organizationId,
        seeded.versionId,
        seeded.draftRevision,
      ])
      await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")

      await callReducerBff(page, "retire_workflow_version", [
        seeded.organizationId,
        seeded.versionId,
        seeded.draftRevision,
      ])
      await waitForWorkflowVersionStatus(page, seeded.versionId, "Retired")

      await openWorkflowVersionRow(page, seeded.versionId)
      await expectNoAppError(page)
    })
  },
)
