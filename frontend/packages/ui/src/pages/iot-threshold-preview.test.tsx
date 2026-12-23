import { cleanup, render, screen } from "@testing-library/react"
import { i18n } from "@lumiere/i18n"
import { afterEach, expect, it } from "vitest"
import { thresholdLimits, thresholdPreview } from "../../../../web/app/(modules)/iot/threshold-preview"

afterEach(cleanup)

const device = { id: "9007199254740993", organization_id: 7n, company_id: 8n, token: "secret" }
const rule = {
  id: 21, deviceId: device.id, organizationId: 7n, companyId: 8n, sensorType: "temperature",
  minValue: -120, maxValue: 150, active: false, severity: "Warning",
}
const values = { sensor_type: "temperature", min_value: 0, max_value: 20, severity: "critical" }
const preview = (rows: Record<string, unknown>[], devices = [device], input = values) =>
  thresholdPreview(i18n.getFixedT("en"), { orgId: 7n, companyId: 8n }, device, devices, rows, input, "Critical")

it("previews reactivation and severity without comparing limits when the rule has no unit", () => {
  const view = render(preview([rule]))
  const diff = screen.getByTestId("history-field-diff")
  expect(diff.textContent).toContain("Warning")
  expect(diff.textContent).toContain("Critical")
  expect(diff.textContent).toContain("Inactive")
  expect(diff.textContent).toContain("Active")
  expect(view.container.textContent).toContain(device.id)
  expect(view.container.textContent).toContain("temperature")
  expect(view.container.textContent).toContain("This rule stores no unit")
  expect(view.container.textContent).not.toMatch(/secret|-120|150/)
})

it("requires a unique rule and current company, device and exact sensor type", () => {
  expect(preview([])).toBeNull()
  expect(preview([rule, rule])).toBeNull()
  expect(preview([rule], [])).toBeNull()
  expect(preview([{ ...rule, companyId: 9n }])).toBeNull()
  expect(preview([{ ...rule, organizationId: 9n }])).toBeNull()
  expect(preview([{ ...rule, deviceId: "9007199254740992" }])).toBeNull()
  expect(preview([{ ...rule, sensorType: "Temperature" }])).toBeNull()
  expect(preview([rule], [device], { ...values, min_value: 21 })).toBeNull()
})

it("uses the same threshold limits for preview and submit, including explicit zero", () => {
  expect(thresholdLimits({})).toBeNull()
  expect(thresholdLimits({ max_value: "NaN" })).toBeNull()
  expect(thresholdLimits({ min_value: -1, max_value: -2 })).toBeNull()
  expect(thresholdLimits({ min_value: "0" })).toEqual({ min_value: 0, max_value: null })
  expect(thresholdLimits({ max_value: 0 })).toEqual({ min_value: null, max_value: 0 })
})
