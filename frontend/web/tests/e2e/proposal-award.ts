import { expect, type Locator, type Page } from "@playwright/test"

import { gotoModule, selectEntityRowById, selectModuleTab } from "./helpers"
import { matchesOperationResponse } from "./operation-response"

export async function selectProposal(page: Page, proposalId: number, action?: Locator) {
  await gotoModule(page, `/proposals?tab=proposals&filter=id%3A${proposalId}`, "proposals")
  await selectModuleTab(page, "proposals", "proposals")
  // A refresh can replace the selected row while the approval is loading.
  // Reacquire only the selection. Each mutation below is submitted once.
  await expect(async () => {
    await selectEntityRowById(page, proposalId)
    await expect(page.getByTestId("entity-selection-actions")).toContainText("1 selected", { timeout: 2_000 })
    if (action) await expect(action).toBeEnabled({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

export async function awardViaUi(page: Page, proposalId: number) {
  const approval = page.getByTestId("entity-action-approve-proposal")
  await selectProposal(page, proposalId, approval)
  const [approve] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "approve_proposal"), { timeout: 30_000 }),
    approval.click(),
  ])
  if (!approve.ok()) return { approve, status: null }

  // Reload the exact proposal so Award depends on persisted approval.
  const award = page.getByTestId("entity-action-award-proposal")
  await selectProposal(page, proposalId, award)
  const [status] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "update_proposal_status"), { timeout: 30_000 }),
    award.click(),
  ])
  return { approve, status }
}
