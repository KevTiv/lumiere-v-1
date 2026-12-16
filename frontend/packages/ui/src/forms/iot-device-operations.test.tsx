import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { TFunction } from "i18next"
import { afterEach, expect, it, vi } from "vitest"

import { chooseSelectValue } from "../components/select-test-utils"
import { iotDeviceRowForm } from "../lib/iot-form-configs"
import { ModularForm } from "./modular-form"

vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({
  useAiFormSuggest: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}))

afterEach(cleanup)

const config = iotDeviceRowForm(((key: string) => key) as TFunction, "451")
it("keeps the selected device when opening threshold settings without a reading", async () => {
  const submit = vi.fn()
  render(<ModularForm config={config} onSubmit={submit} />)
  chooseSelectValue(screen.getByTestId("form-field-operation"), "set_threshold")
  expect(screen.queryByTestId("form-field-telemetry_value")).toBeNull()
  fireEvent.click(screen.getByTestId("form-submit-iot-device-row"))
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ device_id: "451", operation: "set_threshold" }),
    ),
  )
})

it("requires a reading, preserving explicit zero and the operator's degraded quality", async () => {
  const submit = vi.fn()
  render(<ModularForm config={config} onSubmit={submit} />)
  chooseSelectValue(screen.getByTestId("form-field-operation"), "record_telemetry")
  chooseSelectValue(screen.getByTestId("form-field-quality"), "uncertain")
  fireEvent.click(screen.getByTestId("form-submit-iot-device-row"))
  expect(submit).not.toHaveBeenCalled()
  fireEvent.change(screen.getByTestId("form-field-telemetry_value"), { target: { value: "0" } })
  fireEvent.click(screen.getByTestId("form-submit-iot-device-row"))
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        device_id: "451",
        operation: "record_telemetry",
        telemetry_value: 0,
        quality: "uncertain",
        sensor_type: "temperature",
      }),
    ),
  )
})
