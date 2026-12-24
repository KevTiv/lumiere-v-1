import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  companySetupLinks,
  companySetupMetadata,
  companySetupStorageKey,
  companySetupValidation,
  decodeCompanySetupDraft,
  newCompanySetupDraft,
} from "../../../../web/lib/company-setup-model"
import { useCompanyImportPlan } from "../../../../web/lib/use-company-import-plan"

const company = {
  id: "7",
  name: "Farm",
  code: "FARM",
  countryCode: "RW",
  currencyId: "4",
  taxId: "",
  fiscalYearEndMonth: 12,
  fiscalYearEndDay: 31,
}
const draft = newCompanySetupDraft("test-submission-0001", company)
const saved = {
  ...draft,
  savedCompanyId: "7",
  stage: "saved" as const,
  cutoverDate: "2028-02-29",
  historicalMode: "opening-balances" as const,
  unitIds: ["1"],
}

afterEach(() => {
  localStorage.clear()
  cleanup()
})

it("accepts legacy drafts, rejects malformed cutovers and restores valid setup metadata", () => {
  expect(
    decodeCompanySetupDraft(JSON.stringify({ ...saved, cutoverDate: undefined }), "7")?.cutoverDate,
  ).toBe("")
  const invalid = { ...draft, cutoverDate: "2027-02-29" }
  expect(decodeCompanySetupDraft(JSON.stringify(invalid), "7")).toBeNull()
  expect(companySetupValidation(invalid, [{ value: "4", label: "RWF" }], [])).toContain("cutover")
  expect(
    newCompanySetupDraft("test-submission-0002", {
      ...company,
      metadata: companySetupMetadata(saved),
    }).cutoverDate,
  ).toBe(saved.cutoverDate)
})

it("gives setup choices actionable company-scoped recovery paths", () => {
  const links = companySetupLinks("7", saved)
  expect(links.every((link) => link.href.includes("companyId=7"))).toBe(true)
  expect(links.find((item) => item.title === "Product identity")?.href).toBe(
    "/products?reviewDataQuality=1&companyId=7",
  )
  expect(links.find((item) => item.title === "Stock locations")?.href).toBe(
    "/warehouse?tab=locations&companyId=7",
  )
  expect(links.find((item) => item.title === "Stock on hand")?.detail).toContain("2028-02-29")
  expect(links.find((item) => item.title === "Import source files")?.detail).toContain(
    "Reconcile opening balances",
  )
  expect(links.find((item) => item.title === "Taxes")?.detail).toContain("Confirm VAT registration")
})

it("only shows a saved device plan for its actor, organization and current company details", () => {
  const key = companySetupStorageKey("owner", 2, "7")
  localStorage.setItem(key, JSON.stringify(saved))
  const initialProps = { actor: "owner", org: 2, company: draft }
  const { result, rerender } = renderHook(
    ({ actor, org, company }) => useCompanyImportPlan(actor, org, company),
    { initialProps },
  )
  expect(result.current?.cutoverDate).toBe(saved.cutoverDate)
  rerender({ ...initialProps, actor: "other" })
  expect(result.current).toBeNull()
  rerender({ ...initialProps, org: 3 })
  expect(result.current).toBeNull()
  rerender({ ...initialProps, company: { ...draft, companyId: "9" } })
  expect(result.current).toBeNull()
  rerender({ ...initialProps, company: { ...draft, currencyId: "6" } })
  expect(result.current).toBeNull()
  rerender(initialProps)
  expect(result.current?.stage).toBe("saved")
  act(() => {
    localStorage.setItem(key, JSON.stringify({ ...saved, stage: "review" }))
    window.dispatchEvent(new Event("storage"))
  })
  expect(result.current).toBeNull()
})
