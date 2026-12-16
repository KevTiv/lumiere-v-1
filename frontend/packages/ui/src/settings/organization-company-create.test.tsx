import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { toCreateCompanyParams } from "@lumiere/erp-shared/settings-create-params"
import type { TFunction } from "i18next"
import { afterEach, expect, it, vi } from "vitest"
import { ModularForm } from "../forms/modular-form"
import { mergeFieldDefaultValues } from "../lib/form-config-merge"
import { organizationCompanyCreateForm, withCompanyIdField } from "../lib/organization-company-form-configs"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({ useAiFormSuggest: () => ({}) }))
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn() } }))

afterEach(cleanup)

it("requires a branch code, then submits the corrected form under the selected parent", async () => {
  const t = ((key: string) => key) as TFunction
  const config = mergeFieldDefaultValues(withCompanyIdField(organizationCompanyCreateForm(t)), { companyId: "17" })
  const create = vi.fn()
  render(
    <ModularForm
      config={config}
      onSubmit={(data) => create(toCreateCompanyParams({ ...data, parentId: data.companyId }, { currencyId: 3n }))}
    />,
  )
  const code = screen.getByTestId("form-field-code")
  const submit = screen.getByTestId("form-submit-settings-company-create")
  fireEvent.change(screen.getByTestId("form-field-name"), { target: { value: "Port" } })
  fireEvent.click(submit)
  await waitFor(() => expect(code.getAttribute("aria-invalid")).toBe("true"))
  expect(create).not.toHaveBeenCalled()

  fireEvent.change(code, { target: { value: "PORT" } })
  fireEvent.click(submit)
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Port", code: "PORT", parentId: 17n, currencyId: 3n, isParent: false }),
  )
})
