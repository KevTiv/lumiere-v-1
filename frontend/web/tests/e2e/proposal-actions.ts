import { expect, type Page } from "@playwright/test"

import { gotoModule, selectEntityRowById, selectModuleTab } from "./helpers"
import { matchesOperationResponse } from "./operation-response"

export async function selectProposal(page: Page, proposalId: number) {
  await gotoModule(page, "/proposals", "proposals")
  await selectModuleTab(page, "proposals", "proposals")
  await selectEntityRowById(page, proposalId)
}

export async function approveProposal(page: Page, proposalId: number) {
  await selectProposal(page, proposalId)
  await expect(page.getByTestId("entity-action-award-proposal")).toBeDisabled()
  const approve = page.getByTestId("entity-action-approve-proposal")
  await expect(approve).toBeEnabled()
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => matchesOperationResponse(candidate, "approve_proposal"), { timeout: 30_000 }),
    approve.click(),
  ])
  return response
}

export async function awardProposal(page: Page, proposalId: number) {
  await selectProposal(page, proposalId)
  const award = page.getByTestId("entity-action-award-proposal")
  await expect(award).toBeEnabled()
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => matchesOperationResponse(candidate, "update_proposal_status"), {
      timeout: 30_000,
    }),
    award.click(),
  ])
  return response
}
