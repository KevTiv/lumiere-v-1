import { bomQuantityPreview, canPreviewBomQuantity } from "@/app/(modules)/manufacturing/bom-quantity-preview"
import { i18n } from "@lumiere/i18n"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"

const t = i18n.getFixedT("en")
const scope = { organizationId: 7n, companyId: 3n }
const row = { ...scope, id: "9007199254740993", productId: 34n, productUomId: 8n, productQty: 7.2501 }
const source = { ...scope, boms: [row], verifiedBoms: [row], locale: "en" }
const values = { bomAction: "update_qty", bomRecordId: row.id, bomProductQty: "12.5" }

afterEach(cleanup)

test("only BOM readers and writers can preview the quantity update", () => {
  expect(canPreviewBomQuantity(undefined, () => ({ allowed: true }))).toBe(false)
  for (const grant of ["read", "write"]) {
    expect(canPreviewBomQuantity(true, (_, action) => ({ allowed: action === grant }))).toBe(false)
  }
  expect(canPreviewBomQuantity(true, (resource) => ({ allowed: resource === "mrp_bom" }))).toBe(true)
})

test("shows one proposed quantity with exact BOM and UoM references and preserves precision", () => {
  render(bomQuantityPreview(t, source, row, values))
  const diff = screen.getByTestId("history-field-diff")
  expect(diff.querySelectorAll("dt")).toHaveLength(1)
  expect(diff.querySelector("dt")?.textContent).toBe(`Output quantity · BOM #${row.id} · UoM #8`)
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toBe("Before7.2501")
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toBe("Preview12.5")
})

test("other actions, invalid values and unchanged quantities cannot generate a preview", () => {
  for (const bomAction of ["compute_cost", "explode", "add_byproduct", "delete", undefined]) {
    expect(bomQuantityPreview(t, source, row, { ...values, bomAction })).toBeNull()
  }
  for (const bomProductQty of ["", " ", 0, -1, false, NaN, Infinity, null, row.productQty]) {
    expect(bomQuantityPreview(t, source, row, { ...values, bomProductQty })).toBeNull()
  }
  expect(bomQuantityPreview(t, source, row, { ...values, bomRecordId: Number(row.id) })).toBeNull()
})

test("fails closed when the current list or complete read differs from the selected baseline", () => {
  for (const patch of [
    { id: "9007199254740992" }, { companyId: 4n }, { organizationId: 9n },
    { productUomId: undefined }, { productUomId: 9n }, { productQty: undefined },
    { productQty: 7.25 }, { productId: 13n }, { productId: null },
  ]) {
    const changed = { ...row, ...patch }
    expect(bomQuantityPreview(t, source, changed, values)).toBeNull()
    for (const key of ["boms", "verifiedBoms"]) {
      for (const rows of [[], [row, row], [changed]]) {
        expect(bomQuantityPreview(t, { ...source, [key]: rows }, row, values)).toBeNull()
      }
    }
  }
})
