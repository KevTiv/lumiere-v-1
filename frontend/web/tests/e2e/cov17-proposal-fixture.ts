import { expect, type Page } from "@playwright/test"
import {
  callReducerBff,
  callReducerOwner,
  fetchContactIdByName,
  fetchProductIdByName,
  scalarQueryId,
  smokeName,
} from "./helpers"

const none = { none: [] as [] }
const some = <T>(value: T) => ({ some: value })

/** Two authors, one customer, one product. Neither proposal has entered review. */
export async function createProposalDrafts(
  page: Page,
  organizationId: number,
  companyId: number,
  currencyId: number,
  proposalRows: () => Promise<Record<string, unknown>[]>,
) {
  const tag = smokeName("cov17")
  // A customer partner and one product line make the awarded proposal convertible.
  const partnerName = `${tag} customer`
  await callReducerBff(page, "create_contact", [
    organizationId,
    {
      name: partnerName,
      type: "contact",
      email: some(`${tag}@example.test`),
      phone: none,
      mobile: none,
      company_id: none,
      is_customer: true,
      is_vendor: false,
      is_employee: false,
      is_prospect: false,
      is_partner: false,
      customer_rank: 1,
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
      metadata: some(JSON.stringify({ fixture: "COV-17" })),
    },
  ])
  const partnerId = await fetchContactIdByName(page, partnerName)
  const productName = "Seeded Product"
  const productId = await fetchProductIdByName(page, productName)

  const createDraft = async (title: string, author: "owner" | "admin") => {
    const args = [
      organizationId,
      companyId,
      {
        title,
        client_name: partnerName,
        currency_id: currencyId,
        value: 2500,
        deadline: none,
        description: none,
        template_id: none,
        partner_id: some(partnerId),
        document_folder_id: none,
        metadata: none,
      },
    ]
    // The owner identity authors proposal A, so the admin is a second person.
    if (author === "owner") await callReducerOwner("create_proposal", args)
    else await callReducerBff(page, "create_proposal", args)
    const created = (await proposalRows()).filter((row) => row.title === title)
    expect(created).toHaveLength(1)
    const proposalId = scalarQueryId(created[0]?.id)
    if (proposalId == null) throw new Error(`${title} has no id`)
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
        quantity: 2,
        price_unit: 1250,
        discount: 0,
        notes: none,
      },
    ])
    return proposalId
  }
  const othersProposal = await createDraft(`${tag}-others`, "owner")
  const ownProposal = await createDraft(`${tag}-own`, "admin")
  return { othersProposal, ownProposal }
}
