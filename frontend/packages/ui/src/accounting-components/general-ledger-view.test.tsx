// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { accountMoveDetailHref, accountMoveHref } from "@lumiere/erp-shared/record-links"
import { decodeAccountMovesQueryResponse } from "@lumiere/stdb/resource-reads"

import { GeneralLedgerView } from "./general-ledger-view"
import { ledgerProductSkus } from "../lib/accounting-ledger-references"

const search = vi.hoisted(() => ({ params: null as URLSearchParams | null, replace: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/accounting",
  useRouter: () => ({ replace: search.replace }),
  useSearchParams: () => search.params,
}))

vi.mock("@lumiere/i18n", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lumiere/i18n")>(),
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; id?: string }) =>
      options?.defaultValue?.replace("{{id}}", options.id ?? "") ?? key,
  }),
}))

vi.mock("../lib/currency-context", () => ({
  useCurrencyFormat: () => ({
    money: (amount: number, currencyId?: number) => `${currencyId}: ${amount}`,
    date: (value: number) => String(value),
  }),
}))

afterEach(() => {
  search.params = null
  search.replace.mockClear()
  cleanup()
})

it("shows the saved reference and an exact current SKU without assigning it to other lines", () => {
  const renderMoveSources = vi.fn(() => (
    <button type="button">Ledger sources</button>
  ))
  const move = {
    id: 7n,
    companyId: 3n,
    name: "Journal entry number",
    ref_: "SUPPLIER-42",
    state: "Posted",
    moveType: "Entry",
  }
  const productSkus = ledgerProductSkus(
    [
      { id: 1, organizationId: 7, defaultCode: "SKU-001" },
      { id: 2, organizationId: 8, defaultCode: "SKU-OTHER" },
      { id: 3, organizationId: 7, defaultCode: "HIST-001" },
      { id: 4, organizationId: 7, defaultCode: "SKU-AMBIGUOUS" },
      { id: 4, organizationId: 7, defaultCode: "SKU-OTHER-AMBIGUOUS" },
    ],
    7n,
  )
  const line = { moveId: 7n, companyId: 3n }
  render(
    <GeneralLedgerView
      moves={[move]}
      moveLines={[
        { ...line, id: 1n, name: "Product", productId: 1n, ref: "LINE-REF" },
        { ...line, id: 2n, name: "Electricity" },
        { ...line, id: 3n, name: "Other organization", productId: 2n },
        { ...line, id: 4n, name: "Historic code", productId: 3n },
        { ...line, id: 5n, name: "Ambiguous ID", productId: 4n },
      ]}
      productSkus={productSkus}
      renderMoveSources={renderMoveSources}
    />,
  )

  fireEvent.change(
    screen.getByRole("textbox", {
      name: "accounting.journalEntries.searchPlaceholder",
    }),
    {
      target: { value: "supplier-42" },
    },
  )
  expect(screen.getByText("SUPPLIER-42")).toBeTruthy()
  expect(renderMoveSources).toHaveBeenCalledWith(move)
  fireEvent.click(screen.getByRole("button", { name: "Journal entry number" }))
  const detail = within(screen.getByRole("dialog"))
  expect(detail.getByText("SUPPLIER-42")).toBeTruthy()
  expect(detail.getByText("LINE-REF")).toBeTruthy()
  expect(
    detail.getByRole("link", { name: "SKU-001" }).getAttribute("href"),
  ).toBe("/products?tab=products&filter=id%3A1")
  expect(detail.getAllByRole("link")).toHaveLength(1)
  expect(detail.getByRole("button", { name: "Ledger sources" })).toBeTruthy()
})

describe("GeneralLedgerView accounting migration actions", () => {
  it("opens the exact cited entry and passes it to Assistant once", async () => {
    const move = { id: 7n, companyId: 3n, name: "Posted purchase", state: "Posted", moveType: "Entry" }
    const onAskAboutMove = vi.fn()
    search.params = new URL(accountMoveDetailHref(move.id), "https://lumiere.test").searchParams

    render(
      <GeneralLedgerView
        moves={[move, { ...move, id: 8n, name: "Another entry" }]}
        onAskAboutMove={onAskAboutMove}
      />,
    )

    const entry = await screen.findByRole("dialog", { name: move.name })
    expect(onAskAboutMove).not.toHaveBeenCalled()
    fireEvent.click(within(entry).getByRole("button", { name: "Ask Lumière" }))
    expect(onAskAboutMove).toHaveBeenCalledExactlyOnceWith(move)
    expect(search.replace).toHaveBeenCalledWith(accountMoveHref(move.id), { scroll: false })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.queryByText("Another entry")).toBeNull()
  })

  it("does not open another loaded entry when the citation is unavailable", () => {
    search.params = new URL(accountMoveDetailHref(42), "https://lumiere.test").searchParams
    render(
      <GeneralLedgerView
        moves={[{ id: 7, companyId: 3, name: "Another entry", state: "Posted", moveType: "Entry" }]}
      />,
    )

    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByText("Another entry")).toBeNull()
  })

  it("leaves an ordinary filter link on the journal list", () => {
    search.params = new URL(accountMoveHref(7), "https://lumiere.test").searchParams
    render(<GeneralLedgerView moves={[{ id: 7, companyId: 3, name: "Posted entry", state: "Posted", moveType: "Entry" }]} />)

    expect(screen.getByRole("button", { name: "Posted entry" })).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("shows only the authorized-company journal rows in an import batch link", () => {
    search.params = new URLSearchParams(
      "importEntryCompany=3&importEntryIds=7,8",
    )
    const move = { state: "Draft", moveType: "Entry" }
    render(
      <GeneralLedgerView
        moves={[
          { ...move, id: 7, companyId: 3, name: "Imported journal" },
          { ...move, id: 8, companyId: 4, name: "Different company" },
          { ...move, id: 9, companyId: 3, name: "Different imported batch" },
        ]}
      />,
    )
    expect(
      screen.getByRole("button", { name: "Imported journal" }),
    ).toBeTruthy()
    expect(screen.queryByText("Different company")).toBeNull()
    expect(screen.queryByText("Different imported batch")).toBeNull()
    expect(
      screen
        .getByRole("link", { name: "Show all journal entries" })
        .getAttribute("href"),
    ).toBe("/accounting?tab=journal-entries")
  })
  it("exposes residual-only import while payment replay is not callable", async () => {
    const onImportOutstandingDocumentsCsv = vi.fn()

    render(
      <GeneralLedgerView
        moves={[]}
        onImportOutstandingDocumentsCsv={onImportOutstandingDocumentsCsv}
      />,
    )

    fireEvent.keyDown(screen.getByRole("button", { name: "common.importMenu" }), { key: "Enter" })
    const outstanding = await screen.findByRole("menuitem", {
      name: "accounting.csvImport.toolbarOutstandingDocuments",
    })
    expect(screen.queryByRole("menuitem", {
      name: "accounting.csvImport.toolbarHistoricalDocumentsForPaymentReplay",
    })).toBeNull()
    fireEvent.click(outstanding)
    await waitFor(() => expect(onImportOutstandingDocumentsCsv).toHaveBeenCalledOnce())
  })
  it("posts a selected draft vendor bill using the ledger action", () => {
    const onPostMove = vi.fn()
    const move = { id: 7, name: "BILL7", state: "Draft", moveType: "InInvoice" }

    render(<GeneralLedgerView moves={[move]} onPostMove={onPostMove} />)

    fireEvent.click(screen.getByTestId("entity-row-7"))
    fireEvent.click(screen.getByTestId("general-ledger-post-move"))

    expect(onPostMove).toHaveBeenCalledExactlyOnceWith(move)
  })
})

describe("GeneralLedgerView enum display", () => {
  it.each([
    ["string", (tag: string) => tag],
    ["generated", (tag: string) => ({ tag })],
    ["SATS", (tag: string) => ({ [tag.toLowerCase()]: [] })],
  ] as const)(
    "counts and displays %s states and types",
    (_shape, enumValue) => {
      render(
        <GeneralLedgerView
          moves={[
            {
              id: 1,
              name: "Draft journal",
              state: enumValue("Draft"),
              moveType: enumValue("Entry"),
            },
            {
              id: 2,
              name: "Posted journal",
              state: enumValue("Posted"),
              moveType: enumValue("Entry"),
            },
            {
              id: 3,
              name: "Another draft",
              state: enumValue("Draft"),
              moveType: enumValue("Entry"),
            },
          ]}
        />,
      )
      expect(
        screen.getAllByText("accounting.states.draft")[0].nextElementSibling
          ?.textContent,
      ).toBe("2")
      expect(
        screen.getAllByText("accounting.states.posted")[0].nextElementSibling
          ?.textContent,
      ).toBe("1")
      const draftRow = screen.getByTestId("entity-row-1")
      const postedRow = screen.getByTestId("entity-row-2")
      expect(
        within(draftRow).getByText("accounting.journalEntries.types.entry"),
      ).toBeTruthy()
      expect(
        within(postedRow).getByText("accounting.states.posted"),
      ).toBeTruthy()
      fireEvent.click(postedRow)
      const detail = within(screen.getByRole("dialog"))
      expect(
        detail.getByText("accounting.journalEntries.types.entry"),
      ).toBeTruthy()
      expect(detail.getByText("accounting.states.posted")).toBeTruthy()
      expect(screen.queryByText("[object Object]")).toBeNull()
    },
  )

  it("shows the actual generated payment state and keeps missing amounts and partner distinct from zero", () => {
    const moves = decodeAccountMovesQueryResponse({
      data: [
        {
          id: "21",
          organizationId: 11,
          companyId: 42,
          currencyId: 1,
          name: "INV/2026/0021",
          moveType: "OutInvoice",
          state: "Posted",
          partnerId: null,
          amountTotal: 0,
          paymentState: "Partial",
        },
      ],
    })
    render(<GeneralLedgerView moves={moves} />)

    fireEvent.click(screen.getByRole("button", { name: "INV/2026/0021" }))
    const detail = within(screen.getByRole("dialog", { name: "INV/2026/0021" }))
    expect(detail.getByText("Partial")).toBeTruthy()
    expect(
      detail.getByText("accounting.journalEntries.partner").nextElementSibling
        ?.textContent,
    ).toBe("—")
    expect(
      detail.getByText("accounting.journalEntries.total").nextElementSibling
        ?.textContent,
    ).toBe("1: 0")
    expect(
      detail.getByText("accounting.journalEntries.residual").nextElementSibling
        ?.textContent,
    ).toBe("—")
  })

  it.each([
    [{ tag: "Partial" }, "Partial"],
    [{ some: { notPaid: [] } }, "Not paid"],
    ["InPayment", "In payment"],
    [{ tag: "FuturePaymentState" }, "Status unavailable"],
    [null, "—"],
  ] as const)(
    "renders transport payment value %j with a readable label",
    (paymentState, label) => {
      const partnerId = 18_446_744_073_709_551_615n
      const moves = [
        {
          id: 1n,
          name: "INV-1",
          moveType: { tag: "OutInvoice" },
          state: { tag: "Cancelled" },
          paymentState,
          partnerId,
        },
      ]
      const { rerender } = render(
        <GeneralLedgerView
          moves={moves}
          partnerLabels={new Map([[String(partnerId), "Acme Supply"]])}
        />,
      )

      fireEvent.click(screen.getByRole("button", { name: "INV-1" }))
      const detail = within(screen.getByRole("dialog"))
      expect(
        detail.getByText("accounting.journalEntries.payment").nextElementSibling
          ?.textContent,
      ).toBe(label)
      expect(detail.getByText("accounting.states.cancelled")).toBeTruthy()
      expect(detail.getByText("Acme Supply")).toBeTruthy()
      rerender(<GeneralLedgerView moves={moves} />)
      expect(detail.getByText(`Partner #${partnerId}`)).toBeTruthy()
    },
  )

  it.each(["Posted", { tag: "Draft", Posted: [] }, { Draft: [1] }])(
    "does not allow cancellation for %j",
    (state) => {
      const move = { id: 7, name: "Restricted entry", state, moveType: "Entry" }
      render(<GeneralLedgerView moves={[move]} onCancelMove={vi.fn()} />)
      fireEvent.click(screen.getByRole("button", { name: "Restricted entry" }))
      expect(screen.queryByRole("button", { name: "Cancel entry" })).toBeNull()
    },
  )

  it("distinguishes dismissing the dialog from cancelling the selected entry", () => {
    const move = {
      id: 7,
      name: "Draft journal",
      state: { tag: "Draft" },
      moveType: { tag: "Entry" },
    }
    const onCancelMove = vi.fn()
    const { rerender } = render(
      <GeneralLedgerView moves={[move]} onCancelMove={onCancelMove} />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Draft journal" }))
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(onCancelMove).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Draft journal" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancel entry" }))
    expect(onCancelMove).toHaveBeenCalledExactlyOnceWith(move)
    rerender(
      <GeneralLedgerView
        moves={[{ ...move, state: { tag: "Cancelled" } }]}
        onCancelMove={onCancelMove}
      />,
    )
    expect(screen.queryByRole("button", { name: "Cancel entry" })).toBeNull()
    expect(
      within(screen.getByRole("dialog")).getByText(
        "accounting.states.cancelled",
      ),
    ).toBeTruthy()
  })
})

it("shows a balanced journal amount from its company lines and leaves missing lines unknown", () => {
  const move = {
    id: 7,
    companyId: 2,
    companyCurrencyId: 4,
    name: "Electricity",
    date: { microsSinceUnixEpoch: 1_716_000_000_000_000n },
    state: "Draft",
    moveType: "Entry",
    amountTotal: 0,
  }
  const { rerender } = render(<GeneralLedgerView moves={[move]} />)
  const row = () => within(screen.getByTestId("entity-row-7"))
  expect(row().getAllByRole("cell")[4]?.textContent).toBe("—")
  rerender(<GeneralLedgerView moves={[move]} moveLines={[]} />)
  expect(row().getAllByRole("cell")[4]?.textContent).toBe("—")

  const moveLines = [
    {
      id: 8,
      companyId: 2,
      companyCurrencyId: 4,
      moveId: 7,
      debit: 6100,
      credit: 0,
    },
    {
      id: 9,
      companyId: 2,
      companyCurrencyId: 4,
      moveId: 7,
      debit: 0,
      credit: 6100,
    },
    {
      id: 10,
      companyId: 3,
      companyCurrencyId: 4,
      moveId: 7,
      debit: 99,
      credit: 0,
    },
  ]
  rerender(<GeneralLedgerView moves={[move]} moveLines={moveLines} />)
  expect(row().getByText("4: 6100")).toBeTruthy()
  fireEvent.click(screen.getByTestId("entity-row-7"))
  const dialog = within(screen.getByRole("dialog"))
  expect(
    dialog.getByText("accounting.journalEntries.total").nextElementSibling
      ?.textContent,
  ).toBe("4: 6100")
  expect(
    within(
      dialog.getByRole("table", { name: "accounting.tabs.moveLines" }),
    ).getAllByRole("row"),
  ).toHaveLength(3)
  rerender(
    <GeneralLedgerView
      moves={[move]}
      moveLines={[{ ...moveLines[0]!, debit: 0 }]}
    />,
  )
  expect(row().getByText("4: 0")).toBeTruthy()
})
