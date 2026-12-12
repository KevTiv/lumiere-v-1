import { expect, type Page } from "@playwright/test"

import { gotoModule, selectEntityRowById, selectModuleTab } from "./helpers"
import { matchesOperationResponse } from "./operation-response"

export async function selectProposal(page: Page, proposalId: number) {
  await gotoModule(page, "/proposals", "proposals")
  await selectModuleTab(page, "proposals", "proposals")
  await selectEntityRowById(page, proposalId)
}

export async function awardViaUi(page: Page, proposalId: number) {
  await selectProposal(page, proposalId)
  const approval = page.getByTestId("entity-action-approve-proposal")
  await expect(approval).toBeEnabled()
  const [approve] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "approve_proposal"), { timeout: 30_000 }),
    approval.click(),
  ])
  if (!approve.ok()) return { approve, status: null }

  // Reload the exact proposal so Award depends on persisted approval.
  await selectProposal(page, proposalId)
  const award = page.getByTestId("entity-action-award-proposal")
  await expect(award).toBeEnabled()
  const [status] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "update_proposal_status"), { timeout: 30_000 }),
    award.click(),
  ])
  return { approve, status }
}
