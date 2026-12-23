import { expect, type Locator, type Page } from "@playwright/test"
import axe from "axe-core"

export const phone = { viewport: { width: 390, height: 844 }, hasTouch: true }

export async function loadFixture(page: Page, path: string, readyId: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId(readyId)).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready)
}

export async function open(page: Page, path: string, readyId: string) {
  await loadFixture(page, path, readyId)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, `Page overflow on ${path}`).toBeLessThanOrEqual(1)
}

export async function accessibilityViolations(root: Locator, rules: string[]) {
  await root.page().addScriptTag({ content: axe.source })
  return root.evaluate(async (element, runOnly) => {
    const engine = (window as typeof window & { axe: typeof axe }).axe
    const { violations } = await engine.run(element, { runOnly })
    return violations.map((rule) => [rule.id, ...rule.nodes.map((node) => node.failureSummary)])
  }, rules)
}

export async function checkAccessibility(root: Locator) {
  const rules = ["button-name", "color-contrast", "dlitem", "definition-list", "aria-input-field-name"]
  expect(await accessibilityViolations(root, rules)).toEqual([])
}

export async function rowBounds(...controls: Locator[]) {
  return Promise.all(
    controls.map((c) =>
      c.evaluate((el) => {
        const { top, height } = el.getBoundingClientRect()
        return { top, height }
      })
    )
  )
}

export async function sameRow(...controls: Locator[]) {
  const boxes = await rowBounds(...controls)
  for (const key of ["top", "height"] as const) {
    const values = boxes.map((box) => box[key])
    expect(Math.max(...values) - Math.min(...values), key).toBeLessThanOrEqual(1)
  }
}

export async function openModule(page: Page, view: string) {
  await open(page, `/module-review?view=${view}`, "module-preview")
  return page.getByTestId("module-preview")
}
