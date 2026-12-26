import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ShowMoreList } from "./show-more-list"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
  }),
}))

afterEach(cleanup)

describe("ShowMoreList", () => {
  it("returns null when empty", () => {
    const { container } = render(
      <ShowMoreList items={[]} renderItem={(item: string) => item} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it("caps long lists with a Show more button and reveals additional items in steps", () => {
    const items = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`)
    render(
      <ShowMoreList
        items={items}
        initialCount={3}
        step={5}
        allowCollapse
        renderItem={(item) => <span>{item}</span>}
      />,
    )

    expect(screen.getAllByRole("listitem")).toHaveLength(3)
    const more = screen.getByTestId("show-more-button")
    expect(more.textContent).toContain("Show more (9 remaining)")

    fireEvent.click(more)
    expect(screen.getAllByRole("listitem")).toHaveLength(8)
    expect(screen.getByTestId("show-more-button").textContent).toContain("Show more (4 remaining)")

    fireEvent.click(screen.getByTestId("show-more-button"))
    expect(screen.getAllByRole("listitem")).toHaveLength(12)
    expect(screen.queryByTestId("show-more-button")).toBeNull()

    fireEvent.click(screen.getByTestId("show-less-button"))
    expect(screen.getAllByRole("listitem")).toHaveLength(3)
  })
})
