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

/** Lists visible controls that sit unevenly beside a neighbour, clip their own label, or stack a disclosure arrow above its text, and cards in one row that differ in height. */
export async function controlDefects(page: Page) {
  return page.evaluate(() => {
    const defects = new Set<string>()
    const controls = 'button, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), [role="combobox"], a[data-slot="button"]'
    const visible = (element: Element) => {
      const { width, height } = element.getBoundingClientRect()
      return width > 1 && height > 1 && getComputedStyle(element).visibility !== "hidden"
    }
    const name = (element: Element) =>
      (element.getAttribute("aria-label") || element.textContent || element.getAttribute("placeholder") || element.id).trim().slice(0, 50)

    for (const summary of document.querySelectorAll("summary")) {
      const style = getComputedStyle(summary)
      if (!visible(summary) || style.display !== "list-item" || style.listStyleType === "none") continue
      const walker = document.createTreeWalker(summary, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(walker.currentNode)
        const text = range.getClientRects()[0]
        if (!text) continue
        const offset = text.top - summary.getBoundingClientRect().top - parseFloat(style.paddingTop)
        if (offset > 12) defects.add(`stacked arrow: ${name(summary)}`)
        break
      }
    }

    // Small help icons, switches and tabs are deliberately a different size from the control they sit beside.
    const comparable = (element: Element) =>
      visible(element) && element.getBoundingClientRect().height >= 24 &&
      !element.matches('[role="switch"], [role="tab"], [role="checkbox"], [role="radio"]') &&
      getComputedStyle(element).position !== "absolute"
    for (const parent of new Set([...document.querySelectorAll(controls)].map((element) => element.parentElement!))) {
      const row = [...parent.children]
        .map((child) => (child.matches(controls) ? child : child.children.length === 1 ? child.firstElementChild! : null))
        .filter((child): child is Element => child !== null && child.matches(controls) && comparable(child))
      for (let index = 1; index < row.length; index++) {
        const left = row[index - 1]!.getBoundingClientRect()
        const right = row[index]!.getBoundingClientRect()
        const beside = left.right <= right.left + 2 && right.left - left.right < 40 &&
          Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 8
        if (beside && (Math.abs(left.top - right.top) > 1 || Math.abs(left.height - right.height) > 1)) {
          defects.add(`uneven: ${name(row[index - 1]!)} (${left.height}px) / ${name(row[index]!)} (${right.height}px)`)
        }
      }
    }

    // Cards in one grid row end on the same line, however much text each holds.
    for (const grid of document.querySelectorAll("body *")) {
      if (getComputedStyle(grid).display !== "grid") continue
      const cards = [...grid.children].filter((child) => {
        const style = getComputedStyle(child)
        return visible(child) && !child.matches(`${controls}, details, label`) &&
          parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderBottomWidth) > 0
      })
      for (let index = 1; index < cards.length; index++) {
        const left = cards[index - 1]!.getBoundingClientRect()
        const right = cards[index]!.getBoundingClientRect()
        if (left.right <= right.left + 1 && Math.abs(left.top - right.top) <= 1 && Math.abs(left.height - right.height) > 1) {
          defects.add(`uneven cards: ${name(cards[index - 1]!)} (${left.height}px) / ${name(cards[index]!)} (${right.height}px)`)
        }
      }
    }

    for (const element of document.querySelectorAll('[role="combobox"] span, button, button span')) {
      if (!visible(element) || element.children.length || !element.textContent?.trim()) continue
      const style = getComputedStyle(element)
      const cutAcross = style.overflowX !== "visible" && element.scrollWidth > element.clientWidth + 1
      const cutBelow = style.webkitLineClamp !== "none" && element.scrollHeight > element.clientHeight + 3
      if (element.clientWidth > 1 && (cutAcross || cutBelow)) defects.add(`cut off: ${name(element)} (${element.clientWidth}px)`)
    }
    return [...defects]
  })
}
