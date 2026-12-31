import { chooseSelectValue } from "@lumiere/ui/components/select-test-utils"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import ImportDestinationPicker from "../../../../web/lib/import-destination-picker"
import type { DestinationGuideProps } from "../../../../web/lib/import-destination-guide"

const scope = vi.hoisted(() => ({ identity: "owner", organizationId: 2, companyId: 7 }))
const downloadCsv = vi.hoisted(() => vi.fn())
vi.mock("@lumiere/ui/lib/export-csv", () => ({ downloadCsv }))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    ...scope,
    companyIds: [scope.companyId],
    activeCompanyReady: true,
    activeCompanyId: scope.companyId,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    currentUser: { id: scope.identity },
    permissionsReady: true,
    isAdmin: () => true,
    checkPermission: () => ({ allowed: true }),
  }),
}))

afterEach(cleanup)

it("switches an empty guided wizard using the native target and keeps unsupported actions on hold", () => {
  const onChoose = vi.fn()
  render(<ImportDestinationPicker kind="guided" target="contact" onChoose={onChoose} />)
  const destination = screen.getByRole("combobox")
  chooseSelectValue(destination, "tax_rate")
  expect(screen.getByRole("link").getAttribute("href")).toBe("/accounting?tab=taxes&companyId=7")
  fireEvent.click(screen.getByRole("button", { name: "Download CSV template" }))
  expect(downloadCsv).toHaveBeenCalledWith(
    "tax_rate",
    expect.stringMatching(/^name,type_tax_use,.*price_include,.*\n$/),
  )
  fireEvent.click(screen.getByRole("button", { name: /Select Tax rates/ }))
  expect(onChoose).toHaveBeenCalledWith("tax_rate")
  chooseSelectValue(destination, "lot")
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
  expect(screen.getByText(/no Finance Alpha action/)).toBeTruthy()
  expect(onChoose).toHaveBeenCalledTimes(1)
})

it("requires the selected approved source context and matching runtime support for task preview", () => {
  const props: DestinationGuideProps = {
    kind: "saved",
    scope,
    onPreview: vi.fn(),
    review: {
      id: "1",
      title: "Inventory",
      targetEntity: "source_observation",
      total: 1,
      pending: 0,
      confirmed: 1,
      excluded: 0,
    },
    capabilities: [
      {
        key: "inventory_count_backfill",
        label: "Inventory counts",
        module: "warehouse",
        readiness: "reviewed_records",
        targetEntities: ["source_observation"],
        requiredFacts: ["product", "date"],
        destination: "/untrusted",
        blockingReason: null,
      },
    ],
  }
  const view = render(<ImportDestinationPicker {...props} />)
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/inventory?tab=recorded-counts&companyId=7",
  )
  fireEvent.click(screen.getByRole("button", { name: /task preview/ }))
  expect(props.onPreview).toHaveBeenCalledOnce()
  view.rerender(
    <ImportDestinationPicker {...props} review={{ ...props.review, confirmed: 0, pending: 1 }} />,
  )
  expect(screen.queryByRole("button")).toBeNull()
  view.rerender(<ImportDestinationPicker {...props} capabilities={undefined} />)
  expect(screen.queryByRole("button")).toBeNull()
  chooseSelectValue(screen.getByRole("combobox"), "account_move")
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/settings?section=imports&companyId=7#guided-import",
  )
  view.rerender(<ImportDestinationPicker {...props} scope={{ ...scope, companyId: 9 }} />)
  expect(screen.queryByRole("button")).toBeNull()
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByRole("combobox")).toBeNull()
})
