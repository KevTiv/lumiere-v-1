import { expect, type Page } from "@playwright/test"

import { gotoModule, selectEntityRowById, selectModuleTab } from "./helpers"
import { matchesOperationResponse } from "./operation-response"

async function proposalAction(
  page: Page,
  proposalId: number,
  actionId: "approve-proposal" | "award-proposal" | "convert-proposal-order",
) {
  await gotoModule(page, `/proposals?tab=proposals&filter=id%3A${proposalId}`, "proposals")
  await selectModuleTab(page, "proposals", "proposals")
  const action = page.getByTestId(`entity-action-${actionId}`)
  // A refresh can replace the selected row. Retry selection only, never the mutation.
  await expect(async () => {
    await selectEntityRowById(page, proposalId)
    await expect(page.getByTestId("entity-selection-actions")).toContainText("1 selected", { timeout: 2_000 })
    await expect(action).toBeEnabled({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  return action
}

export async function approveProposal(page: Page, proposalId: number) {
  const approve = await proposalAction(page, proposalId, "approve-proposal")
  await expect(page.getByTestId("entity-action-award-proposal")).toBeDisabled()
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => matchesOperationResponse(candidate, "approve_proposal"), { timeout: 30_000 }),
    approve.click(),
  ])
  return response
}

export async function awardProposal(page: Page, proposalId: number) {
  const award = await proposalAction(page, proposalId, "award-proposal")
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => matchesOperationResponse(candidate, "update_proposal_status"), {
      timeout: 30_000,
    }),
    award.click(),
  ])
  return response
}

export async function openProposalConversion(page: Page, proposalId: number) {
  const convert = await proposalAction(page, proposalId, "convert-proposal-order")
  await convert.click()
  await expect(page.getByTestId("form-modal-convert-proposal-order")).toBeVisible()
}
