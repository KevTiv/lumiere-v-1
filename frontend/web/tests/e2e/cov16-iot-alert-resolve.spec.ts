import { expect, test, type Page, type Request } from "@playwright/test"

import {
  selectEntityRowById,
  selectModuleTab,
  chooseSelectOptionByValue,
  fillField,
  openEntityCreate,
  submitForm,
  fetchSessionOrganizationId,
  gotoModule,
  scalarQueryId,
  signIn,
  smokeName,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"

// COV-16 — see docs/plan/erp-cov16-iot-alert-resolve-status.md.
const PERSONA_PASSWORD = process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

type Row = Record<string, unknown>

async function rows(page: Page, resource: string): Promise<Row[]> {
  const response = await page.request.get(`/api/query/${resource}`)
  if (!response.ok()) throw new Error(`${resource} query failed: ${response.status()}`)
  return ((await response.json()) as { data?: Row[] }).data ?? []
}

async function exactId(
  page: Page,
  resource: string,
  match: (row: Row) => boolean,
  label: string,
): Promise<number> {
  let id: number | null = null
  await expect
    .poll(
      async () => {
        const matches = (await rows(page, resource)).filter(match)
        id = matches.length === 1 ? scalarQueryId(matches[0]?.id) : null
        return matches.length
      },
      { timeout: 30_000, message: `${label} must resolve to exactly one row` },
    )
    .toBe(1)
  if (id == null) throw new Error(`${label} has no id`)
  return id
}

async function replay(page: Page, request: Request) {
  const url = new URL(request.url())
  return page.request.post(`${url.pathname}${url.search}`, {
    headers: { "Content-Type": "application/json" },
    data: request.postDataJSON(),
  })
}

async function alertSnapshot(page: Page, alertId: number) {
  const matches = (await rows(page, "iot-alerts")).filter(
    (row) => scalarQueryId(row.id) === alertId,
  )
  if (matches.length !== 1)
    throw new Error(`expected one IoT alert ${alertId}, found ${matches.length}`)
  const row = matches[0]!
  const resolvedAt = row.resolvedAt ?? row.resolved_at ?? null
  return {
    id: alertId,
    organizationId: scalarQueryId(row.organizationId ?? row.organization_id),
    deviceId: scalarQueryId(row.deviceId ?? row.device_id),
    resolved: resolvedAt != null,
    resolvedAt: JSON.stringify(resolvedAt),
  }
}

async function command(page: Page, operation: string, trigger: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, `erp.${operation}`)),
    trigger(),
  ])
  expect(response.ok(), `${operation} returned ${response.status()}`).toBe(true)
  return response.request()
}

async function selectRow(page: Page, tab: string, id: number) {
  await gotoModule(page, `/iot?tab=${tab}`, "iot")
  await selectModuleTab(page, "iot", tab)
  if (tab === "iot-devices") {
    // Device row clicks open the operations dialog. Toolbar actions use checkboxes.
    await page.getByTestId(`entity-row-${id}`).click()
  } else {
    await selectEntityRowById(page, id)
  }
}

async function deviceOperation(page: Page, deviceId: number, operation: string) {
  await selectRow(page, "iot-devices", deviceId)
  await chooseSelectOptionByValue(page, "operation", operation)
}

test.describe("COV-16 exact IoT lifecycle", { tag: ["@p0", "@cov16"] }, () => {
  test("provisions a sensor, gates alerts by quality, resolves a breach and acknowledges a test action", async ({
    browser,
    page,
  }) => {
    test.setTimeout(300_000)
    const organizationId = await fetchSessionOrganizationId(page)
    const inOrg = (row: Row) =>
      scalarQueryId(row.organizationId ?? row.organization_id) === organizationId
    const hubSerial = smokeName("cov16-hub")
    await openEntityCreate(page, "/iot", "iot", "iot-hubs", "new-iot-hub")
    await fillField(page, "name", hubSerial)
    await fillField(page, "serial", hubSerial)
    await command(page, "register_iot_hub", () => submitForm(page, "new-iot-hub"))
    const hubId = await exactId(
      page,
      "iot-hubs",
      (row) => inOrg(row) && row.serial === hubSerial,
      "hub",
    )

    const deviceName = smokeName("cov16-sensor")
    await openEntityCreate(page, "/iot", "iot", "iot-devices", "new-iot-device")
    await chooseSelectOptionByValue(page, "hub_id", hubId)
    await fillField(page, "name", deviceName)
    await fillField(page, "device_type", "TemperatureSensor")
    await fillField(page, "identifier", deviceName)
    await command(page, "register_iot_device", () => submitForm(page, "new-iot-device"))
    const deviceId = await exactId(
      page,
      "iot-devices",
      (row) =>
        inOrg(row) &&
        row.identifier === deviceName &&
        scalarQueryId(row.hubId ?? row.hub_id) === hubId,
      "device on selected hub",
    )
    const forDevice = (row: Row) =>
      inOrg(row) && scalarQueryId(row.deviceId ?? row.device_id) === deviceId

    await deviceOperation(page, deviceId, "set_threshold")
    await submitForm(page, "iot-device-row")
    await fillField(page, "sensor_type", "temperature")
    await fillField(page, "max_value", "50")
    await command(page, "set_iot_threshold", () => submitForm(page, "iot-set-threshold"))
    await exactId(
      page,
      "iot-thresholds",
      (row) =>
        forDevice(row) &&
        (row.sensorType ?? row.sensor_type) === "temperature" &&
        Number(row.maxValue ?? row.max_value) === 50 &&
        row.severity === "Warning",
      "temperature threshold",
    )

    for (const quality of ["uncertain", "good"]) {
      await deviceOperation(page, deviceId, "record_telemetry")
      await fillField(page, "telemetry_value", "75")
      if (quality !== "good") await chooseSelectOptionByValue(page, "quality", quality)
      await command(page, "record_telemetry", () => submitForm(page, "iot-device-row"))
      await exactId(
        page,
        "iot-telemetry",
        (row) =>
          forDevice(row) &&
          (row.sensorType ?? row.sensor_type) === "temperature" &&
          Number(row.value) === 75 &&
          row.quality === quality,
        `${quality} measurement`,
      )
      if (quality === "uncertain") {
        expect((await rows(page, "iot-alerts")).filter(forDevice)).toHaveLength(0)
      }
    }
    const alertId = await exactId(page, "iot-alerts", forDevice, "threshold breach")
    expect((await rows(page, "iot-alerts")).filter(forDevice)).toMatchObject([
      {
        severity: "Warning",
        message: "Sensor 'temperature' value 75.00 exceeds maximum 50.00",
      },
    ])
    expect(await alertSnapshot(page, alertId)).toMatchObject({
      id: alertId,
      organizationId,
      deviceId,
      resolved: false,
    })

    await selectRow(page, "iot-alerts", alertId)
    const accepted = await command(page, "resolve_iot_alert", () =>
      page.getByTestId("entity-action-resolve-alert").click(),
    )
    await expect
      .poll(async () => (await alertSnapshot(page, alertId)).resolved, { timeout: 30_000 })
      .toBe(true)
    const effect = await alertSnapshot(page, alertId)
    expect(effect).toMatchObject({ id: alertId, organizationId, deviceId, resolved: true })

    // The reducer rejects an already-resolved alert; the resolution timestamp
    // must not be re-stamped by a stale replay.
    const stale = await replay(page, accepted)
    expect(stale.status()).toBe(422)
    expect(await alertSnapshot(page, alertId)).toEqual(effect)

    await deviceOperation(page, deviceId, "test")
    await command(page, "test_iot_device", () => submitForm(page, "iot-device-row"))
    const actionId = await exactId(page, "iot-actions", forDevice, "test action")
    const actionSnapshot = async () => {
      const matches = (await rows(page, "iot-actions")).filter(forDevice)
      expect(matches).toHaveLength(1)
      const row = matches[0]!
      expect(scalarQueryId(row.id)).toBe(actionId)
      expect(row.triggeredBy ?? row.triggered_by).toBe("test_iot_device")
      return {
        status: row.status,
        sent: row.sentAt ?? row.sent_at ?? null,
        acknowledged: row.acknowledgedAt ?? row.acknowledged_at ?? null,
      }
    }
    expect(await actionSnapshot()).toEqual({ status: "Pending", sent: null, acknowledged: null })
    await selectRow(page, "iot-actions", actionId)
    const sent = await command(page, "mark_action_sent", () =>
      page.getByTestId("entity-action-mark-sent").click(),
    )
    await expect
      .poll(actionSnapshot)
      .toEqual({ status: "Sent", sent: expect.anything(), acknowledged: null })
    const dispatched = await actionSnapshot()
    await selectRow(page, "iot-actions", actionId)
    const acknowledged = await command(page, "acknowledge_iot_action", () =>
      page.getByTestId("entity-action-ack-action").click(),
    )
    await expect.poll(actionSnapshot).toEqual({
      status: "Acknowledged",
      sent: dispatched.sent,
      acknowledged: expect.anything(),
    })
    const completed = await actionSnapshot()
    for (const request of [sent, acknowledged]) {
      expect((await replay(page, request)).status()).toBe(422)
      expect(await actionSnapshot()).toEqual(completed)
    }

    const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const readerPage = await readerContext.newPage()
    try {
      await signIn(readerPage, "fixture.reader@example.test", PERSONA_PASSWORD)
      for (const request of [accepted, sent, acknowledged]) {
        expect((await replay(readerPage, request)).status()).toBe(403)
      }
      expect(await actionSnapshot()).toEqual(completed)
      expect(await alertSnapshot(page, alertId)).toEqual(effect)
    } finally {
      await readerContext.close()
    }
  })
})
