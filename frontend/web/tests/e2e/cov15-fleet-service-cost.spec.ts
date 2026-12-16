import { expect, test, type Page, type Request } from "@playwright/test"

import {
  callReducerOwner,
  chooseSelectOptionByValue,
  fetchAccountIdByCode,
  fetchDefaultCompanyId,
  fetchSessionOrganizationId,
  fillField,
  gotoModule,
  openEntityCreate,
  scalarQueryId,
  signIn,
  smokeName,
  submitForm,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"

const PERSONA_PASSWORD =
  process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

type Row = Record<string, unknown>

async function rows(page: Page, resource: string): Promise<Row[]> {
  const response = await page.request.get(`/api/query/${resource}`)
  if (!response.ok()) {
    throw new Error(`${resource} query failed: ${response.status()}`)
  }
  return ((await response.json()) as { data?: Row[] }).data ?? []
}

async function replay(page: Page, request: Request) {
  const url = new URL(request.url())
  return page.request.post(`${url.pathname}${url.search}`, {
    headers: { "Content-Type": "application/json" },
    data: request.postDataJSON(),
  })
}

function optionString(value: unknown): string {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("some" in value) {
      return String((value as { some?: unknown }).some ?? "")
    }
    if ("none" in value) return ""
  }
  return ""
}

function findClientRequestId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const match = findClientRequestId(item)
      if (match) return match
    }
    return null
  }

  const record = value as Record<string, unknown>
  for (const key of ["clientRequestId", "client_request_id"]) {
    if (key in record) {
      const match = optionString(record[key]).trim()
      if (match) return match
    }
  }
  for (const nested of Object.values(record)) {
    const match = findClientRequestId(nested)
    if (match) return match
  }
  return null
}

function enumTag(value: unknown): string {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("tag" in value) return String((value as { tag?: unknown }).tag ?? "")
    const keys = Object.keys(value)
    if (keys.length === 1) {
      return keys[0]!.charAt(0).toUpperCase() + keys[0]!.slice(1)
    }
  }
  return ""
}

function outcomeTag(value: unknown): string {
  const normalize = (tag: unknown) =>
    String(tag ?? "")
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^a-z0-9]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase()
  if (typeof value === "string") return normalize(value)
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("tag" in value) {
      return normalize((value as { tag?: unknown }).tag)
    }
    const keys = Object.keys(value)
    if (keys.length === 1) return normalize(keys[0])
  }
  return ""
}

async function historySnapshot(
  page: Page,
  resource: "fleet-service-records" | "fleet-inspections",
  clientRequestId: string,
) {
  const matches = (await rows(page, resource)).filter(
    (row) =>
      optionString(row.clientRequestId ?? row.client_request_id) ===
      clientRequestId,
  )
  if (matches.length !== 1) {
    throw new Error(
      `expected one ${resource} row for ${clientRequestId}, found ${matches.length}`,
    )
  }
  const row = matches[0]!
  return {
    id: scalarQueryId(row.id),
    organizationId: scalarQueryId(
      row.organizationId ?? row.organization_id,
    ),
    companyId: scalarQueryId(row.companyId ?? row.company_id),
    vehicleId: scalarQueryId(row.vehicleId ?? row.vehicle_id),
    serviceTypeId:
      scalarQueryId(row.serviceTypeId ?? row.service_type_id) ?? null,
    outcome: outcomeTag(row.outcome),
    odometerKm: Number(row.odometerKm ?? row.odometer_km ?? 0),
    provider: String(row.provider ?? ""),
    notes: String(row.notes ?? ""),
    costAmount: Number(row.costAmount ?? row.cost_amount ?? 0),
    currencyId: scalarQueryId(row.currencyId ?? row.currency_id) ?? null,
    accountMoveId:
      scalarQueryId(row.accountMoveId ?? row.account_move_id) ?? null,
    clientRequestId,
  }
}

async function waitForServiceType(
  page: Page,
  name: string,
): Promise<number> {
  let id: number | null = null
  await expect
    .poll(async () => {
      const matches = (await rows(page, "fleet-service-types")).filter(
        (candidate) => candidate.name === name,
      )
      id = matches.length === 1 ? scalarQueryId(matches[0]?.id) : null
      return id
    })
    .not.toBeNull()
  if (id == null) throw new Error("fleet service type was not created")
  return id
}

async function submitOperation(page: Page, form: string, operation: string) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, `erp.${operation}`)),
    submitForm(page, form),
  ])
  expect(response.ok(), `${operation} returned ${response.status()}`).toBe(true)
  return response.request()
}

test.describe(
  "COV-15 Fleet service / inspection history",
  { tag: ["@p0", "@cov15"] },
  () => {
    test("registers a vehicle, assigns a driver and verifies fuel, service and inspection history across retry/denial", async ({
      browser,
      page,
    }) => {
      test.setTimeout(360_000)

      await gotoModule(page, "/fleet", "fleet")
      const organizationId = await fetchSessionOrganizationId(page)
      const companyId = await fetchDefaultCompanyId(page)

      const scoped = (row: Row) =>
        scalarQueryId(row.organizationId ?? row.organization_id) === organizationId &&
        scalarQueryId(row.companyId ?? row.company_id) === companyId
      const vehicleName = smokeName("cov15-truck")
      await openEntityCreate(page, "/fleet", "fleet", "fleet-vehicles", "new-fleet-vehicle")
      await fillField(page, "name", vehicleName)
      await submitOperation(page, "new-fleet-vehicle", "create_fleet_vehicle")
      const vehicleSnapshot = async () => {
        const matches = (await rows(page, "fleet-vehicles")).filter(
          (row) => scoped(row) && row.name === vehicleName,
        )
        expect(matches).toHaveLength(1)
        const row = matches[0]!
        return {
          id: scalarQueryId(row.id),
          fuel: scalarQueryId(row.fuelLevel ?? row.fuel_level),
          odometer: scalarQueryId(row.odometerKm ?? row.odometer_km),
        }
      }
      await expect.poll(vehicleSnapshot).toMatchObject({ id: expect.any(Number), fuel: null })
      const vehicleId = (await vehicleSnapshot()).id
      if (!vehicleId) throw new Error("Missing registered vehicle id")

      const employees = (await rows(page, "employees")).filter(
        (row) =>
          scoped(row) && row.name === "Alex Rivera" && (row.isActive ?? row.is_active) === true,
      )
      expect(employees).toHaveLength(1)
      const driverId = scalarQueryId(employees[0]?.id)
      if (!driverId) throw new Error("Missing active employee id")
      await openEntityCreate(
        page,
        "/fleet",
        "fleet",
        "fleet-driver-assignment",
        "assign-fleet-driver",
      )
      await chooseSelectOptionByValue(page, "vehicle_id", vehicleId)
      await chooseSelectOptionByValue(page, "driver_id", driverId)
      const assignment = await submitOperation(
        page,
        "assign-fleet-driver",
        "update_fleet_vehicle",
      )
      const { params } = assignment.postDataJSON() as { params: Row }
      expect(scalarQueryId(params.driver_id)).toBe(driverId)

      // The public vehicle projection contains the driver's display name only.
      // Correlate committed employee IDs and fuel changes via the scoped audit.
      const auditHistory = async () => {
        const updates = (await rows(page, "audit-log")).filter(
          (row) =>
            scoped(row) &&
            (row.tableName ?? row.table_name) === "fleet_vehicle" &&
            scalarQueryId(row.recordId ?? row.record_id) === vehicleId &&
            row.action === "UPDATE",
        )
        const fields = updates.map((row) => {
          const values = row.newValues ?? row.new_values
          const body = optionString(values)
          return (body ? JSON.parse(body) : values) as Row
        })
        return {
          drivers: fields
            .filter((row) => row?.driver_id != null)
            .map((row) => scalarQueryId(row.driver_id)),
          levels: fields
            .filter((row) => row?.fuel_level != null)
            .map((row) => Number(row.fuel_level))
            .sort(),
        }
      }
      await expect.poll(auditHistory).toEqual({ drivers: [driverId], levels: [] })
      const fuelRequests: Request[] = []
      for (const fuel of [0, 1]) {
        await page.goto(`/fleet/vehicles/${vehicleId}`)
        await page.getByTestId("vehicle-action-edit-header").click()
        await fillField(page, "fuelLevel", String(fuel))
        fuelRequests.push(
          await submitOperation(page, "edit-vehicle-header", "update_fleet_vehicle_details"),
        )
        await expect.poll(vehicleSnapshot).toMatchObject({ id: vehicleId, fuel })
      }
      const history = { drivers: [driverId], levels: [0, 1] }
      await expect.poll(auditHistory).toEqual(history)

      const serviceTypeName = smokeName("cov15-service-type")
      await callReducerOwner("create_fleet_vehicle_service_type", [
        organizationId,
        {
          name: serviceTypeName,
          company_id: { some: companyId },
        },
      ])
      const serviceTypeId = await waitForServiceType(page, serviceTypeName)

      await openEntityCreate(
        page,
        "/fleet",
        "fleet",
        "fleet-service-records",
        "record-fleet-service",
      )

      await chooseSelectOptionByValue(page, "vehicle_id", vehicleId)
      await chooseSelectOptionByValue(
        page,
        "service_type_id",
        serviceTypeId,
      )
      const journal = (await rows(page, "account-journals")).find(
        (row) =>
          scalarQueryId(row.companyId ?? row.company_id) === companyId &&
          String(row.code ?? "").toUpperCase() === "MISC",
      ) ?? (await rows(page, "account-journals")).find(
        (row) =>
          scalarQueryId(row.companyId ?? row.company_id) === companyId &&
          enumTag(row.type ?? row.type_) === "General",
      )
      const journalId = scalarQueryId(journal?.id)
      if (journalId == null) throw new Error("general fleet cost journal unavailable")
      const expenseAccountId = await fetchAccountIdByCode(page, "5000")
      const offsetAccountId = await fetchAccountIdByCode(page, "2000")

      await fillField(page, "odometer_km", "13000")
      await fillField(page, "provider", "COV-15 Garage")
      await fillField(page, "cost_amount", "275.50")
      await chooseSelectOptionByValue(page, "journal_id", journalId)
      await chooseSelectOptionByValue(
        page,
        "expense_account_id",
        expenseAccountId,
      )
      await chooseSelectOptionByValue(
        page,
        "offset_account_id",
        offsetAccountId,
      )
      await fillField(page, "notes", "COV-15 service proof")

      const [serviceAccepted] = await Promise.all([
        page.waitForResponse(
          (response) =>
            matchesOperationResponse(response, "record_fleet_service"),
          { timeout: 45_000 },
        ),
        submitForm(page, "record-fleet-service"),
      ])
      expect(serviceAccepted.ok()).toBe(true)

      const serviceRequestId = findClientRequestId(
        serviceAccepted.request().postDataJSON(),
      )
      if (!serviceRequestId) {
        throw new Error("service request omitted client_request_id")
      }

      await expect
        .poll(() =>
          historySnapshot(
            page,
            "fleet-service-records",
            serviceRequestId,
          ),
        )
        .toMatchObject({
          organizationId,
          companyId,
          vehicleId,
          serviceTypeId,
          odometerKm: 13000,
          provider: "COV-15 Garage",
          costAmount: 275.5,
          clientRequestId: serviceRequestId,
        })
      const serviceEffect = await historySnapshot(
        page,
        "fleet-service-records",
        serviceRequestId,
      )
      if (serviceEffect.accountMoveId == null || serviceEffect.currencyId == null) {
        throw new Error("fleet service cost is missing accounting linkage")
      }
      const move = (await rows(page, "account-moves")).find(
        (row) => scalarQueryId(row.id) === serviceEffect.accountMoveId,
      )
      expect(move).toBeDefined()
      expect(scalarQueryId(move?.companyId ?? move?.company_id)).toBe(companyId)
      expect(scalarQueryId(move?.currencyId ?? move?.currency_id)).toBe(
        serviceEffect.currencyId,
      )
      expect(enumTag(move?.state)).toBe("Posted")

      const moveLines = (await rows(page, "account-move-lines")).filter(
        (row) =>
          scalarQueryId(row.moveId ?? row.move_id) === serviceEffect.accountMoveId,
      )
      expect(moveLines).toHaveLength(2)
      expect(
        moveLines.some(
          (line) =>
            scalarQueryId(line.accountId ?? line.account_id) === expenseAccountId &&
            Math.abs(Number(line.debit ?? 0) - 275.5) < 0.001,
        ),
      ).toBe(true)
      expect(
        moveLines.some(
          (line) =>
            scalarQueryId(line.accountId ?? line.account_id) === offsetAccountId &&
            Math.abs(Number(line.credit ?? 0) - 275.5) < 0.001,
        ),
      ).toBe(true)


      const serviceRetry = await replay(page, serviceAccepted.request())
      expect(serviceRetry.ok()).toBe(true)
      expect(
        await historySnapshot(
          page,
          "fleet-service-records",
          serviceRequestId,
        ),
      ).toEqual(serviceEffect)

      await openEntityCreate(
        page,
        "/fleet",
        "fleet",
        "fleet-inspections",
        "record-fleet-inspection",
      )

      await chooseSelectOptionByValue(page, "vehicle_id", vehicleId)
      await chooseSelectOptionByValue(
        page,
        "outcome",
        "attention_required",
      )
      await fillField(page, "odometer_km", "13010")
      await fillField(page, "notes", "COV-15 inspection proof")

      const [inspectionAccepted] = await Promise.all([
        page.waitForResponse(
          (response) =>
            matchesOperationResponse(response, "record_fleet_inspection"),
          { timeout: 45_000 },
        ),
        submitForm(page, "record-fleet-inspection"),
      ])
      expect(inspectionAccepted.ok()).toBe(true)

      const inspectionRequestId = findClientRequestId(
        inspectionAccepted.request().postDataJSON(),
      )
      if (!inspectionRequestId) {
        throw new Error("inspection request omitted client_request_id")
      }

      await expect
        .poll(() =>
          historySnapshot(
            page,
            "fleet-inspections",
            inspectionRequestId,
          ),
        )
        .toMatchObject({
          organizationId,
          companyId,
          vehicleId,
          outcome: "attention_required",
          odometerKm: 13010,
          clientRequestId: inspectionRequestId,
        })
      const inspectionEffect = await historySnapshot(
        page,
        "fleet-inspections",
        inspectionRequestId,
      )

      const inspectionRetry = await replay(
        page,
        inspectionAccepted.request(),
      )
      expect(inspectionRetry.ok()).toBe(true)
      expect(
        await historySnapshot(
          page,
          "fleet-inspections",
          inspectionRequestId,
        ),
      ).toEqual(inspectionEffect)

      await expect.poll(vehicleSnapshot).toEqual({ id: vehicleId, fuel: 1, odometer: 13010 })
      const readerContext = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      })
      const readerPage = await readerContext.newPage()
      try {
        await signIn(
          readerPage,
          "fixture.reader@example.test",
          PERSONA_PASSWORD,
        )
        for (const request of [
          assignment,
          ...fuelRequests,
          serviceAccepted.request(),
          inspectionAccepted.request(),
        ]) {
          const denied = await replay(readerPage, request)
          expect(denied.status()).toBe(403)
        }
        expect(await auditHistory()).toEqual(history)
        expect(await vehicleSnapshot()).toEqual({ id: vehicleId, fuel: 1, odometer: 13010 })
        expect(
          await historySnapshot(
            page,
            "fleet-service-records",
            serviceRequestId,
          ),
        ).toEqual(serviceEffect)
        expect(
          await historySnapshot(
            page,
            "fleet-inspections",
            inspectionRequestId,
          ),
        ).toEqual(inspectionEffect)
      } finally {
        await readerContext.close()
      }
    })
  },
)
