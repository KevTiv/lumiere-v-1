import { expect, it } from "vitest"
import { newWarehouseForm } from "./warehouse"

it("creates warehouses as active unless the user clears the box", () => {
  const form = newWarehouseForm(((key: string) => key) as Parameters<typeof newWarehouseForm>[0])
  const active = form.sections.flatMap((section) => section.fields).find((field) => field.name === "active")
  expect(active).toMatchObject({ type: "checkbox", defaultValue: true })
})
