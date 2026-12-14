/**
 * PRO-007: proposal create → publish (submit) → approve → award → convert to sale order.
 *
 * Setup (customer partner + proposal + line item + bid decision + award approval)
 * goes through the reducer BFF. Submission and conversion use the proposals worklists and
 * the resulting order must match the proposal's persisted handoff.
 */
import { expect, test, type Page } from "@playwright/test"

import {
  selectModuleTab,
  callReducerBff,
  callReducerOwner,
  clickEntityActionAndWaitForReducer,
  chooseSelectOptionByValue,
  expectNoAppError,
  fetchContactIdByName,
  fetchCurrencyIdByCode,
  fetchDefaultCompanyId,
  fetchFirstPricelistId,
  fetchFirstWarehouseId,
  fetchProductIdByName,
  fetchProposalIdByTitle,
  fetchSessionOrganizationId,
  gotoModule,
  scalarQueryId,
  selectEntityRowById,
  selectEntityRowByText,
  smokeName,
  submitForm,
} from "./helpers"
import { actorIdentity, canonicalRow, sessionActor } from "./sod-evidence"

const some = <T,>(value: T) => ({ some: value })
const none = { none: [] as [] }

async function createCustomerPartner(
  page: Page,
  organizationId: number,
  name: string,
): Promise<number> {
  await callReducerBff(page, "create_contact", [
    organizationId,
    {
      name,
      type: "contact",
      email: some(`${name.toLowerCase().replace(/\s+/g, "-")}@example.test`),
      phone: none,
      mobile: none,
      company_id: none,
      is_customer: true,
      is_vendor: false,
      is_employee: false,
      is_prospect: false,
      is_partner: false,
      customer_rank: 17,
      supplier_rank: 0,
      display_name: none,
      first_name: none,
      last_name: none,
      title: none,
      email_secondary: none,
      fax: none,
      website: none,
      street: none,
      street2: none,
      city: none,
      state_code: none,
      zip: none,
      country_code: some("US"),
      tax_id: none,
      company_registry: none,
      industry: none,
      employees_count: none,
      annual_revenue: none,
      description: none,
      salesperson_id: none,
      assigned_user_id: none,
      parent_id: none,
      user_id: none,
      color: none,
      metadata: some(JSON.stringify({ test: "pro-007-lifecycle" })),
    },
  ])
  return fetchContactIdByName(page, name)
}

function proposalStateTag(state: unknown): string {
  if (state == null) return ""
  if (typeof state === "string") return state
  if (typeof state === "object" && !Array.isArray(state)) {
    const obj = state as Record<string, unknown>
    if (typeof obj.tag === "string") return obj.tag
  }
  return String(state)
}

test.describe("PRO-007 proposal → publish → convert lifecycle @proposals @p0", () => {
  test("create proposal → publish → approve → award → convert to sale order @p0", async ({ page }) => {
    test.setTimeout(180_000)
    await gotoModule(page, "/proposals", "proposals")
    const organizationId = await fetchSessionOrganizationId(page)
    const companyId = await fetchDefaultCompanyId(page)
    const currencyId = await fetchCurrencyIdByCode(page, "USD")

    const partnerName = smokeName("pro007-partner")
    const partnerId = await createCustomerPartner(page, organizationId, partnerName)

    const productName = "Seeded Product"
    const productId = await fetchProductIdByName(page, productName)
    const warehouseId = await fetchFirstWarehouseId(page)
    const pricelistId = await fetchFirstPricelistId(page)

    const proposalTitle = smokeName("pro007-proposal")
    const nowMicros = Date.now() * 1000
    // COV-17: the award approver must not be the proposal's author, so the
    // fixture proposal is authored by the owner identity and approved below by
    // the signed-in admin.
    await callReducerOwner("create_proposal", [
      organizationId,
      companyId,
      {
        title: proposalTitle,
        client_name: partnerName,
        currency_id: currencyId,
        value: 7500,
        deadline: some({ __timestamp_micros_since_unix_epoch__: nowMicros + 30 * 86400 * 1_000_000 }),
        description: some("PRO-007 e2e lifecycle proposal"),
        template_id: none,
        partner_id: some(partnerId),
        document_folder_id: none,
        metadata: none,
      },
    ])

    const proposalId = await fetchProposalIdByTitle(page, proposalTitle)
    expect(proposalId).toBeGreaterThan(0)
    const approverIdentity = await sessionActor(page)
    const authored = await canonicalRow(page, "proposals", proposalId)
    expect(actorIdentity(authored.createUid ?? authored.create_uid)).not.toBe(approverIdentity)

    await callReducerBff(page, "add_proposal_line_item", [
      organizationId,
      companyId,
      proposalId,
      {
        section_id: none,
        product_id: productId,
        product_name: productName,
        product_variant_id: none,
        description: none,
        quantity: 5,
        price_unit: 1500,
        discount: 0,
        notes: none,
      },
    ])

    await callReducerBff(page, "record_proposal_bid_decision", [
      organizationId,
      companyId,
      proposalId,
      { decision: "bid", rationale: "PRO-007 e2e — bid decision recorded before submit" },
    ])

    await callReducerBff(page, "update_proposal_status", [
      organizationId,
      companyId,
      proposalId,
      "review",
    ])

    await expect
      .poll(async () => {
        const res = await page.request.get("/api/query/proposals")
        if (!res.ok()) return ""
        const json = (await res.json()) as { data?: Array<{ id?: unknown; status?: unknown }> }
        const row = (json.data ?? []).find((p) => scalarQueryId(p.id) === proposalId)
        return proposalStateTag(row?.status)
      }, { timeout: 45_000 })
      .toMatch(/Review/i)

    await gotoModule(page, "/proposals", "proposals")
    const dashboard = page.getByTestId("module-panel-proposals-dashboard")
    await dashboard.getByTestId("quick-action-review_pending").click()
    await expect(page).toHaveURL(/[?&]tab=proposal-review(?:&|$)/)
    const review = page.getByTestId("module-panel-proposals-proposal-review")
    await expect(review).toBeVisible()
    await page.goto(`/proposals?tab=proposal-review&filter=id%3A${proposalId}`)
    await expect(review.getByTestId(`entity-row-${proposalId}`)).toContainText(proposalTitle)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(review.getByTestId(`entity-row-${proposalId}`)).toContainText(proposalTitle)

    await selectEntityRowById(page, proposalId)
    await clickEntityActionAndWaitForReducer(page, "entity-action-submit-proposal", "update_proposal_status")
    await expect(review.getByTestId(`entity-row-${proposalId}`)).toHaveCount(0)

    await expect
      .poll(async () => {
        const res = await page.request.get("/api/query/proposals")
        if (!res.ok()) return ""
        const json = (await res.json()) as { data?: Array<{ id?: unknown; status?: unknown }> }
        const row = (json.data ?? []).find((p) => scalarQueryId(p.id) === proposalId)
        return proposalStateTag(row?.status)
      }, { timeout: 45_000 })
      .toMatch(/Submitted/i)

    await callReducerBff(page, "approve_proposal", [
      organizationId,
      companyId,
      proposalId,
    ])
    const approved = await canonicalRow(page, "proposals", proposalId)
    expect(actorIdentity(approved.awardApprovedBy ?? approved.award_approved_by)).toBe(approverIdentity)

    await callReducerBff(page, "update_proposal_status", [
      organizationId,
      companyId,
      proposalId,
      "awarded",
    ])

    await expect
      .poll(async () => {
        const res = await page.request.get("/api/query/proposals")
        if (!res.ok()) return ""
        const json = (await res.json()) as { data?: Array<{ id?: unknown; status?: unknown }> }
        const row = (json.data ?? []).find((p) => scalarQueryId(p.id) === proposalId)
        return proposalStateTag(row?.status)
      }, { timeout: 45_000 })
      .toMatch(/Awarded/i)

    await gotoModule(page, "/proposals", "proposals")
    await selectModuleTab(page, "proposals", "proposals")
    await selectEntityRowByText(page, proposalTitle)
    await page.getByRole("button", { name: /convert to sale order/i }).click()
    await chooseSelectOptionByValue(page, "pricelistId", pricelistId)
    await chooseSelectOptionByValue(page, "warehouseId", warehouseId)
    await submitForm(page, "convert-proposal-order")

    let saleOrderId = 0
    await expect
      .poll(async () => {
        const res = await page.request.get("/api/query/proposals")
        if (!res.ok()) return 0
        const json = (await res.json()) as {
          data?: Array<{
            id?: unknown
            saleOrderId?: unknown
            sale_order_id?: unknown
          }>
        }
        const row = (json.data ?? []).find((p) => scalarQueryId(p.id) === proposalId)
        saleOrderId = scalarQueryId(row?.saleOrderId ?? row?.sale_order_id) ?? 0
        return saleOrderId
      }, { timeout: 45_000 })
      .toBeGreaterThan(0)

    await expect
      .poll(async () => {
        const res = await page.request.get("/api/query/sale-orders")
        if (!res.ok()) return false
        const json = (await res.json()) as { data?: Array<{ id?: unknown }> }
        return (json.data ?? []).some((o) => scalarQueryId(o.id) === saleOrderId)
      }, { timeout: 45_000 })
      .toBe(true)

    await page.getByRole("button", { name: "Open sales order", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/sales/orders/${saleOrderId}(?:[?#]|$)`))
    await page.reload()
    await expect(page).toHaveURL(new RegExp(`/sales/orders/${saleOrderId}(?:[?#]|$)`))
    await expectNoAppError(page)
  })
})
