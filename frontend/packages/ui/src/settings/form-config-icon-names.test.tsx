import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { UnifiedFormConfigSettings } from "./unified-form-config-settings"

const field = {
  id: 1, fieldId: "due", key: "due", label: "Due date", type: "date", width: "half", order: 1, isEnabled: true, isSystem: false,
}
const config = {
  fields: [field, { ...field, id: 2, fieldId: "memo", key: "memo", label: "Memo", isEnabled: false }],
  sections: [],
}

vi.mock("@lumiere/i18n", () => {
  const t = (key: string, options?: { field?: string }) => (options?.field ? `${key}:${options.field}` : key)
  return { useTranslation: () => ({ t }) }
})
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ organizationId: 9, connected: true }) }))
vi.mock("@/lib/rbac-context", () => ({ useRBAC: () => ({ checkPermission: () => ({ allowed: true }) }) }))
vi.mock("../forms/hooks/use-form-config", () => ({
  useFormConfiguration: () => ({
    config, isLoading: false, error: null, refetch: vi.fn(), sourceRoleConfigs: [], dbConfigurationId: 4,
  }),
}))
vi.mock("../forms/components/configurable-form", () => ({ ConfigurableForm: () => null }))

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(cleanup)

it("names every icon-only button in the form builder after its action and field", () => {
  render(<UnifiedFormConfigSettings />)
  fireEvent.click(screen.getAllByTestId(/^form-config-module-/)[0]!)
  fireEvent.click(screen.getAllByTestId(/^form-config-form-/)[0]!)

  const card = "settings.formConfig.fieldCard"
  for (const name of [
    `${card}.disable:Due date`, `${card}.actionsFor:Due date`, `${card}.enable:Memo`, `${card}.actionsFor:Memo`,
  ]) expect(screen.getByRole("button", { name })).toBeTruthy()

  const grid = screen.getByRole("button", { name: "common.entityView.gridView" })
  const list = screen.getByRole("button", { name: "common.entityView.listView" })
  expect(grid.getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(list)
  expect([grid, list].map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true"])

  for (const button of screen.getAllByRole("button")) {
    expect(button.textContent || button.getAttribute("aria-label"), button.outerHTML).toBeTruthy()
  }
})
