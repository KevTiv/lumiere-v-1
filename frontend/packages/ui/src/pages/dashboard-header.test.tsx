import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Button } from "../components/button"
import { DropdownMenuItem } from "../components/dropdown-menu"
import { DashboardHeader } from "./dashboard-header"

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}))

afterEach(cleanup)

describe("DashboardHeader action hierarchy", () => {
  it("allows an inline primary action and keeps descriptive headers in the full grid", () => {
    const action = <Button>New Product</Button>
    const view = render(<DashboardHeader title="Products" primaryAction={action} />)
    expect(screen.getByRole("banner").dataset.layout).toBe("primary")
    view.rerender(<DashboardHeader title="Products" description="Review pending changes" primaryAction={action} />)
    expect(screen.getByRole("banner").dataset.layout).toBeUndefined()
    expect(screen.getByText("Review pending changes")).toBeTruthy()
    expect(screen.getByRole("button", { name: "New Product" })).toBeTruthy()
  })

  it("keeps catalog descriptions visible beside an inline create action", () => {
    render(
      <DashboardHeader
        title="Products"
        description="Product catalog"
        inlineDescription
        primaryAction={<Button>New Product</Button>}
      />,
    )
    expect(screen.getByRole("banner").dataset.layout).toBe("primary")
    expect(screen.getByText("Product catalog")).toBeTruthy()
    expect(screen.getByRole("button", { name: "New Product" })).toBeTruthy()
  })

  it("keeps routine actions neutral while honoring explicit variants", () => {
    const create = vi.fn()
    render(<DashboardHeader title="Accounting" actions={[
      { label: "Delete", variant: "destructive", onClick: vi.fn() },
      { label: "Export", variant: "outline", onClick: vi.fn() },
      { label: "New invoice", onClick: create },
      { label: "Import", onClick: vi.fn() },
    ]} />)

    expect(screen.getByRole("button", { name: "New invoice" }).classList.contains("bg-primary")).toBe(false)
    expect(screen.getByRole("button", { name: "Import" }).classList.contains("bg-primary")).toBe(false)
    expect(screen.getByRole("button", { name: "Delete" }).classList.contains("text-destructive")).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "New invoice" }))
    expect(create).toHaveBeenCalledOnce()
  })

  it("demotes extra default actions to secondary when the caller supplies the primary action", () => {
    render(<DashboardHeader title="Accounting" primaryAction={<Button>New invoice</Button>} actions={[
      { label: "Import", onClick: vi.fn() },
      { label: "Export", onClick: vi.fn() },
      { label: "Explicit primary", variant: "default", onClick: vi.fn() },
    ]} />)

    expect(screen.getByRole("button", { name: "New invoice" }).classList.contains("bg-primary")).toBe(true)
    expect(screen.getByRole("button", { name: "Import" }).classList.contains("bg-primary")).toBe(false)
    expect(screen.getByRole("button", { name: "Export" }).classList.contains("bg-primary")).toBe(false)
    expect(screen.getByRole("button", { name: "Explicit primary" }).classList.contains("bg-primary")).toBe(false)
  })

  it("allows at most one filled primary button when multiple actions request variant default", () => {
    render(<DashboardHeader title="Accounting" actions={[
      { label: "Create invoice", variant: "default", onClick: vi.fn() },
      { label: "Post batch", variant: "default", onClick: vi.fn() },
    ]} />)

    expect(screen.getByRole("button", { name: "Create invoice" }).classList.contains("bg-primary")).toBe(true)
    expect(screen.getByRole("button", { name: "Post batch" }).classList.contains("bg-primary")).toBe(false)
  })

  it("keeps actions neutral when the primary slot is empty", () => {
    render(<DashboardHeader title="Accounting" primaryAction={null} actions={[
      { label: "New invoice", onClick: vi.fn() },
      { label: "Import", onClick: vi.fn() },
    ]} />)
    expect(screen.getByRole("button", { name: "New invoice" }).classList.contains("bg-primary")).toBe(false)
    expect(screen.getByRole("button", { name: "Import" }).classList.contains("bg-primary")).toBe(false)
  })

  it("places customizePageAction and extraOverflowItems inside the trailing overflow menu", async () => {
    const onCustomize = vi.fn()
    const onExtra = vi.fn()
    render(
      <DashboardHeader
        title="Sales"
        customizePageAction={{ label: "Customize page", onClick: onCustomize }}
        extraOverflowItems={
          <DropdownMenuItem onClick={onExtra} data-testid="header-extra-item">
            Duplicate layout
          </DropdownMenuItem>
        }
      />,
    )

    const overflow = screen.getByTestId("page-header-overflow")
    fireEvent.keyDown(overflow, { key: "ArrowDown" })
    const customizeItem = await screen.findByTestId("header-overflow-customize-page")
    expect(customizeItem.textContent).toContain("Customize page")
    fireEvent.click(customizeItem)
    expect(onCustomize).toHaveBeenCalledOnce()

    fireEvent.keyDown(overflow, { key: "ArrowDown" })
    const extraItem = await screen.findByTestId("header-extra-item")
    fireEvent.click(extraItem)
    expect(onExtra).toHaveBeenCalledOnce()
  })

  it("marks header container, collapsible secondary action labels, and protected primary CTA slot", () => {
    render(
      <DashboardHeader
        title="Orders"
        actions={[
          { label: "Sync", icon: <svg aria-hidden="true" />, variant: "outline", onClick: vi.fn(), testId: "hdr-sync" },
          { label: "New order", variant: "default", onClick: vi.fn(), testId: "hdr-new" },
        ]}
        onRefresh={vi.fn()}
      />,
    )

    const header = document.querySelector('[data-ui="page-header"]') as HTMLElement
    expect(header.className).toContain("@container/page-header")
    expect(header.className).toContain("ui-page-header")

    const syncButton = screen.getByTestId("hdr-sync")
    expect(syncButton.querySelector('[data-slot="header-action-label"]')?.textContent).toBe("Sync")

    const primaryButton = screen.getByTestId("hdr-new")
    expect(primaryButton.closest('[data-slot="header-primary-action"]')).toBeTruthy()

    const actionsRow = document.querySelector('[data-ui="page-header-actions"]') as HTMLElement
    const buttons = Array.from(actionsRow.querySelectorAll("button"))
    expect(buttons.at(-1)).toBe(screen.getByTestId("page-header-overflow"))
  })
})
