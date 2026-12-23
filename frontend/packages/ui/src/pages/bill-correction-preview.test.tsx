import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { installSelectDomShims } from "../components/select-test-utils"
import { BillLineCorrectionDialog } from "../../../../web/app/(modules)/accounting/bill-line-correction-dialog"

vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({
  useAiFormSuggest: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}))

afterEach(cleanup)

const review = {
  billId: "11", lineId: "9007199254740993", productId: "2", currencyId: "17", orderLineId: "9", order: "PO7",
  priceUnit: 11.125, quantity: 120, received: 114, orderPrice: 11, discount: 5,
}

function setup() {
  installSelectDomShims()
  const save = vi.fn(async () => {})
  render(<BillLineCorrectionDialog review={review} companyId={3n} currencyCode="RWF" isPending={false} onClose={vi.fn()} onSave={save} />)
  return save
}

it("previews only changed bill values including zero and saves the original quantity and price as expectations", async () => {
  const save = setup()
  const price = await screen.findByTestId("form-field-priceUnit")
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  fireEvent.change(price, { target: { value: "0" } })
  const diff = await screen.findByTestId("history-field-diff")
  expect(diff.querySelectorAll("dt")).toHaveLength(1)
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("11.125 RWF")
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain("0 RWF")
  fireEvent.change(screen.getByTestId("form-field-quantity"), { target: { value: "114" } })
  expect(diff.querySelectorAll("dt")).toHaveLength(2)
  expect(save).not.toHaveBeenCalled()
  fireEvent.submit(price.closest("form")!)
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    companyId: 3n, quantity: 114, expectedQuantity: 120, priceUnit: 0, expectedPriceUnit: 11.125,
  }))
})

it("removes the preview when a previously valid correction becomes invalid", async () => {
  const save = setup()
  const quantity = await screen.findByTestId("form-field-quantity")
  fireEvent.change(quantity, { target: { value: "20" } })
  await screen.findByTestId("history-field-diff")
  fireEvent.change(quantity, { target: { value: "0" } })
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  fireEvent.submit(quantity.closest("form")!)
  await screen.findByRole("alert")
  expect(save).not.toHaveBeenCalled()
})
