import { expect, test, type Locator, type Page } from "@playwright/test"

const height = async (locator: Locator) => (await locator.boundingBox())!.height

async function openAccounting(page: Page, dark: boolean) {
  await page.goto("/")
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
  if (dark) await page.evaluate(() => document.documentElement.classList.replace("light", "dark"))
  // Rings are drawn as shadows; measure them settled rather than mid-transition.
  await page.addStyleTag({ content: "* { transition: none !important; animation: none !important }" })
}

for (const width of [1440, 390]) {
  test.describe(`shared controls at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390 })

    test("the overflow menu is as tall as the workspace tabs", async ({ page }) => {
      await openAccounting(page, false)
      const links = page.locator('[data-ui="workspace-nav"]').first()
      const tab = await height(links.locator("a").first())
      expect(await height(links.locator("button"))).toBeCloseTo(tab, 0)
    })

    for (const dark of [false, true]) {
      test(`links and hand-made buttons show a solid focus ring, dark = ${dark}`, async ({ page }) => {
        await openAccounting(page, dark)
        const faint = new Set<string>()
        for (let index = 0; index < 45; index += 1) {
          await page.keyboard.press("Tab")
          const result = await page.evaluate(() => {
            const element = document.activeElement as HTMLElement
            if (!element || element === document.body) return null
            // The sidebar resizer shows focus as a solid bar instead of a ring.
            if (element.getAttribute("role") === "separator") return null
            const probe = document.createElement("i")
            probe.style.color = "hsl(var(--ring))"
            element.parentElement!.append(probe)
            const ring = getComputedStyle(probe).color
            probe.remove()
            const style = getComputedStyle(element)
            const outlined = style.outlineStyle !== "none" && style.outlineColor === ring && parseFloat(style.outlineWidth) >= 2
            return outlined || style.boxShadow.includes(ring) ? null
              : `${element.tagName} ${element.textContent?.trim().slice(0, 30)} ${style.outline} ${style.boxShadow}`
          })
          if (result) faint.add(result)
        }
        expect(await page.locator("html").getAttribute("class")).toContain(dark ? "dark" : "light")
        expect([...faint]).toEqual([])
      })
    }
  })
}
