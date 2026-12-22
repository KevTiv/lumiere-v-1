import type { Locator } from "@playwright/test"

/** Measure the text itself so a wrapped name cannot shift an amount to a different line. */
export function financeRowGeometry(row: Locator) {
  return row.evaluate(tr => {
    const cells = tr.querySelectorAll("td")
    const headers = [...tr.closest("table")!.querySelectorAll("th")]
    const amountIndex = headers.findIndex(th => th.innerText.trim() === "Amount")
    const firstLine = (index: number) => {
      const text = document.createTreeWalker(cells[index]!, NodeFilter.SHOW_TEXT).nextNode()!
      const range = document.createRange()
      range.selectNodeContents(text)
      return range.getClientRects()[0]!
    }
    const amount = firstLine(amountIndex)
    const viewport = tr.closest('[data-slot="table-container"]')!.getBoundingClientRect()
    // The selection checkbox precedes the document number, partner and two dates.
    const tops = [1, 2, 3, 4].map(index => firstLine(index).top)
    tops.push(amount.top)
    return {
      firstLineSpread: Math.max(...tops) - Math.min(...tops),
      amountOverflow: amount.right - viewport.right,
    }
  })
}
