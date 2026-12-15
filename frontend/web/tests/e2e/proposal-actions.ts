import { expect, type Page } from "@playwright/test"

import { chooseSelectOptionByValue, fillField, gotoModule, selectEntityRowById, selectModuleTab, submitForm } from "./helpers"
import { matchesOperationResponse } from "./operation-response"

async function proposalAction(
  page: Page,
  proposalId: number,
  actionId: "submit-review" | "submit-proposal" | "approve-proposal" | "award-proposal" | "convert-proposal-order",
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

/** Use the same visible review and bid gates that an operator must pass. */
export async function reviewAndSubmitProposal(page: Page, proposalId: number) {
  const review = await proposalAction(page, proposalId, "submit-review")
  const [reviewed] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "update_proposal_status")),
    review.click(),
  ])
  expect(reviewed.ok(), await reviewed.text()).toBe(true)

  await page.goto(`/proposals/${proposalId}`)
  await page.getByTestId("proposal-bid-decision").click()
  const modal = page.getByTestId("form-modal-form-dialog")
  await expect(modal).toBeVisible()
  await chooseSelectOptionByValue(page, "decision", "bid")
  await fillField(modal, "rationale", `Verified product bid for proposal ${proposalId}`)
  const [bid] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "record_proposal_bid_decision")),
    submitForm(page, "form-dialog"),
  ])
  expect(bid.ok(), await bid.text()).toBe(true)

  const submit = await proposalAction(page, proposalId, "submit-proposal")
  const [submitted] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "update_proposal_status")),
    submit.click(),
  ])
  expect(submitted.ok(), await submitted.text()).toBe(true)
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
