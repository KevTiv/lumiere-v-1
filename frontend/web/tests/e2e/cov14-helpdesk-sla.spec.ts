import { expect, test, type Page } from "@playwright/test"

import {
  chooseSelectOptionByValue,
  fetchSessionOrganizationId,
  fillField,
  gotoModule,
  openEntityCreate,
  scalarQueryId,
  scalarQueryString,
  selectEntityRowById,
  selectModuleTab,
  smokeName,
  submitForm,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"

type Row = Record<string, unknown>

async function oneRow(page: Page, resource: string, match: (row: Row) => boolean) {
  const response = await page.request.get(`/api/query/${resource}`)
  expect(response.ok(), resource).toBe(true)
  const rows = ((await response.json()) as { data: Row[] }).data.filter(match)
  expect(rows, resource).toHaveLength(1)
  return rows[0]!
}

test.describe("COV-14 Helpdesk SLA and resolution", { tag: ["@p0", "@cov14"] }, () => {
  test("selects an SLA, records the resolution stage, closes and reopens the same ticket", async ({
    page,
  }) => {
    test.setTimeout(180_000)
    const organizationId = await fetchSessionOrganizationId(page)
    const inOrg = (row: Row) =>
      scalarQueryId(row.organizationId ?? row.organization_id) === organizationId
    const sla = await oneRow(
      page,
      "helpdesk-slas",
      (row) => inOrg(row) && row.name === "Priority Technical Response",
    )
    const slaId = scalarQueryId(sla.id)
    const teamId = scalarQueryId(sla.teamId ?? sla.team_id)
    const stageId = scalarQueryId(sla.stageId ?? sla.stage_id)
    if (!slaId || !teamId || !stageId) throw new Error("Missing team or stage on seeded SLA")
    const resolution = await oneRow(
      page,
      "helpdesk-stages",
      (row) =>
        inOrg(row) && scalarQueryId(row.teamId ?? row.team_id) === teamId && row.name === "Closed",
    )
    const resolutionId = scalarQueryId(resolution.id)
    if (!resolutionId) throw new Error("Missing resolution stage id")

    const name = smokeName("cov14-sla")
    await openEntityCreate(page, "/helpdesk", "helpdesk", "tickets", "new-helpdesk-ticket")
    await fillField(page, "name", name)
    await chooseSelectOptionByValue(page, "teamId", teamId)
    await chooseSelectOptionByValue(page, "stageId", stageId)
    await chooseSelectOptionByValue(page, "priority", "high")
    await chooseSelectOptionByValue(page, "slaId", slaId)
    const [create] = await Promise.all([
      page.waitForResponse((response) => matchesOperationResponse(response, "erp.create_ticket")),
      submitForm(page, "new-helpdesk-ticket"),
    ])
    expect(create.ok()).toBe(true)
    const { params } = create.request().postDataJSON() as { params: Row }
    expect(scalarQueryId(params.sla_id)).toBe(slaId)
    expect(scalarQueryId(params.team_id)).toBe(teamId)

    const snapshot = async () => {
      const row = await oneRow(page, "helpdesk-tickets", (row) => inOrg(row) && row.name === name)
      return {
        id: scalarQueryId(row.id),
        stageId: scalarQueryId(row.stageId ?? row.stage_id),
        priority: scalarQueryString(row.priority).toLowerCase(),
        state: scalarQueryString(row.state),
        closedAt: row.closedAt ?? row.closed_at ?? null,
      }
    }
    await expect
      .poll(snapshot)
      .toMatchObject({ stageId, priority: "high", state: "New", closedAt: null })
    const initial = await snapshot()
    const ticketId = initial.id
    if (!ticketId) throw new Error("Missing created ticket id")
    const selectTicket = async () => {
      await gotoModule(page, "/helpdesk?tab=tickets", "helpdesk")
      await selectModuleTab(page, "helpdesk", "tickets")
      await selectEntityRowById(page, ticketId)
    }
    const changeStage = async (target: number) => {
      await selectTicket()
      await page.getByTestId("entity-action-edit-ticket").click()
      await chooseSelectOptionByValue(page, "stageId", target)
      const [changed] = await Promise.all([
        page.waitForResponse((response) => matchesOperationResponse(response, "erp.update_ticket")),
        submitForm(page, `helpdesk-ticket-detail-${ticketId}`),
      ])
      expect(changed.ok()).toBe(true)
    }

    // Stages and lifecycle state are independent in Helpdesk. Exercise both.
    await changeStage(resolutionId)
    await expect.poll(snapshot).toEqual({ ...initial, stageId: resolutionId })
    for (const action of ["close", "reopen"]) {
      await selectTicket()
      const [changed] = await Promise.all([
        page.waitForResponse((response) =>
          matchesOperationResponse(response, `erp.${action}_ticket`),
        ),
        page.getByTestId(`entity-action-${action}-ticket`).click(),
      ])
      expect(changed.ok()).toBe(true)
      await expect.poll(snapshot).toEqual({
        ...initial,
        stageId: resolutionId,
        state: action === "close" ? "Closed" : "InProgress",
        closedAt: action === "close" ? expect.anything() : null,
      })
    }
    await changeStage(stageId)
    await expect.poll(snapshot).toEqual({ ...initial, state: "InProgress" })
  })
})
