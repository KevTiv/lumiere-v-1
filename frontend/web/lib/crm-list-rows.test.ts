import assert from "node:assert/strict"
import test from "node:test"
import { crmContactListRow, crmLeadListRow, crmOpportunityListRow } from "./crm-list-rows"

test("lead columns retain the real subject, company, email and timestamp", () => {
  const row = crmLeadListRow({ name: "Display rollout", email: "buyer@example.test", partnerId: 7, createdAt: "2026-10-25" }, new Map([["7", "Willow Design"]]))
  assert.equal(row.contactName, "Display rollout")
  assert.equal(row.partnerName, "Willow Design")
  assert.equal(row.emailFrom, "buyer@example.test")
  assert.equal(row.createDate, "2026-10-25")
})

test("company and person rows derive their company label from the correct relation", () => {
  const names = new Map([["7", "Willow Design"]])
  assert.deepEqual(crmContactListRow({ name: "Willow Design", type: "company" }, names), {
    name: "Willow Design", type: "company", isCompany: true, companyName: "Willow Design",
  })
  const person = crmContactListRow({ name: "Demo buyer", type: "person", parentId: 7 }, names)
  assert.equal(person.isCompany, false)
  assert.equal(person.companyName, "Willow Design")
  assert.equal(crmContactListRow({ name: "Unreadable type" }, names).isCompany, undefined)
})

test("opportunity rows resolve stage and customer names without falling back to raw IDs", () => {
  const stages = new Map([["1", "Qualified"], ["4", "Won"]])
  const contacts = new Map([["7", "Willow Design"], ["9", "Jane Buyer"]])
  const resolved = crmOpportunityListRow(
    { name: "Annual rollout", stageId: 1, partnerId: { some: 7 }, contactId: 9 },
    stages,
    contacts,
  )
  assert.equal(resolved.stageName, "Qualified")
  assert.equal(resolved.partnerName, "Willow Design")
  assert.equal(resolved.contactName, "Jane Buyer")

  const unresolved = crmOpportunityListRow(
    { name: "Unlinked deal", stageId: 4, partnerId: 999 },
    stages,
    contacts,
  )
  assert.equal(unresolved.stageName, "Won")
  assert.equal(unresolved.partnerName, undefined)
})
