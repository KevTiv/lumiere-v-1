import { expect, test } from "@playwright/test"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { mockCsvInspection, mockProductVocabulary } from "./import-inspection-fixture"

test("reviewed locations reach the correct tracked import without AI", async ({ page }) => {
  let aiRequests = 0
  let submissions = 0
  await page.route("**/api/ai/import/**", route => { aiRequests++; return route.fulfill({ status: 503, json: { error: "AI disabled" } }) })
  await page.route("**/api/query/**", route => route.fulfill({ json: { data: new URL(route.request().url()).pathname.endsWith("/companies") ? [{ id: 9001, organizationId: 8001, currencyId: 646 }] : [] } }))
  await page.route("**/api/import/stock_location**", route => {
    expect(route.request().method()).toBe("POST")
    const body = route.request().postDataJSON()
    expect(body.params).toEqual({ companyId: "9001" })
    const parsed = parseCsvText(body.csvData)
    expect(Object.fromEntries(parsed.headers.map((key, i) => [key, parsed.rows[0][i]]))).toEqual({ name: "Synthetic shop", usage: "internal", active: "false", is_scrap: "false", metadata: "{}", _source_file: "source.csv", _source_row: "3" })
    submissions++
    return route.fulfill({ json: { ok: true, entity: "stock_location", requestId: body.requestId, jobId: "502", status: "success", totalRows: 1, rowsImported: 1, errorRows: 0, errors: [], errorsRedacted: false } })
  })
  await page.goto("/prepared-product-import")
  await page.getByRole("button", { name: "Use location reference fixture", exact: true }).click()
  await expect(page.getByRole("combobox", { name: "Entity", exact: true })).toContainText("Stock locations")
  await page.getByRole("button", { name: "Preview prepared location CSV", exact: true }).click()
  await expect(page.getByTestId("guided-import-preview")).toBeVisible()
  await page.getByRole("button", { name: "Import", exact: true }).click()
  await expect(page.getByText("Imported 1 rows. 0 rows need correction.", { exact: true })).toBeVisible()
  expect(aiRequests).toBe(0)
  expect(submissions).toBe(1)
})

test("prepared products import with AI disabled and wait for the tracked receipt", async ({ page }) => {
  test.setTimeout(90_000)
  const vocabularyReads = await mockProductVocabulary(page, { unavailableOnce: true })
  let aiRequests = 0
  let requestId = ""
  let complete = false
  let submissions = 0
  await page.route("**/api/ai/import/**", route => { aiRequests++; return route.fulfill({ status: 503, json: { error: "AI disabled" } }) })
  await page.route("**/api/query/**", route => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith("/companies") ? [{ id: 9001, organizationId: 8001, currencyId: 646 }] : path.endsWith("/product-categories") ? [{ id: 12, organizationId: 8001, name: "Synthetic category" }] : path.endsWith("/uoms") ? [{ id: 13, organizationId: 8001, name: "Kilogram", symbol: "kg" }] : path.endsWith("/import-jobs") && complete ? [{ id: 501, tableName: "product", status: "success", totalRows: 1, rowsImported: 1, errorRows: 0 }] : []
    return route.fulfill({ json: { data } })
  })
  await page.route("**/api/operations/**", route => route.fulfill({ json: { ok: true } }))
  await page.route("**/api/import/product**", route => {
    if (route.request().method() === "POST") {
      submissions++
      const body = route.request().postDataJSON()
      requestId = body.requestId
      expect(body.params).toEqual({ companyId: "9001", currencyId: "646" })
      const parsed = parseCsvText(body.csvData)
      expect(Object.fromEntries(parsed.headers.map((key, index) => [key, parsed.rows[0][index]]))).toEqual({ name: "Synthetic product", category_id: "12", uom_id: "13", uom_po_id: "13", sale_price: "4800", cost_price: "3000", active: "false" })
    } else {
      expect(route.request().url()).toContain(requestId)
      complete = true
    }
    return route.fulfill({ json: { ok: true, entity: "product", requestId, jobId: "501", status: complete ? "success" : "pending", totalRows: 1, rowsImported: complete ? 1 : 0, errorRows: 0, errors: [], errorsRedacted: false } })
  })
  await page.goto("/prepared-product-import")
  const preview = page.getByRole("button", { name: "Preview prepared product CSV", exact: true })
  const analyze = page.getByRole("button", { name: "Analyze with AI", exact: true })
  const hint = page.getByText(/^Use exact CSV headers/)
  await expect(preview).toHaveAccessibleDescription(await hint.innerText())
  const [previewBox, analyzeBox, hintBox] = await Promise.all([preview.boundingBox(), analyze.boundingBox(), hint.boundingBox()])
  expect(previewBox && analyzeBox && hintBox).toBeTruthy()
  expect(hintBox!.y).toBeGreaterThanOrEqual(analyzeBox!.y + analyzeBox!.height)
  if (previewBox!.y === analyzeBox!.y) {
    expect(analyzeBox!.x - previewBox!.x - previewBox!.width).toBeLessThanOrEqual(10)
  }
  await preview.click()
  await expect(page.getByTestId("guided-import-preview")).toBeVisible()
  const submit = page.getByRole("button", { name: "Import", exact: true })
  await expect(page.getByText("The company vocabulary is unavailable. Check again before importing.")).toBeVisible()
  await expect(submit).toBeDisabled()
  expect(submissions).toBe(0)
  await page.getByRole("button", { name: "Check again", exact: true }).click()
  await expect(submit).toBeEnabled()
  const beforeSubmit = vocabularyReads()
  await submit.click()
  await expect(page.getByText("The import is running. Check its result before starting another submission.", { exact: true })).toBeVisible()
  await expect(page.getByText("Imported 1 rows. 0 rows need correction.", { exact: true })).not.toBeVisible()
  // A fresh submission revalidates the dictionary even when the preview had no matches.
  expect(vocabularyReads()).toBeGreaterThan(beforeSubmit)
  await page.reload()
  await expect(page.getByText("Your previous submission is retained. Check its saved result or retry the same submission.", { exact: true })).toBeVisible()
  await expect(page.getByLabel("CSV or Excel file", { exact: true })).toBeDisabled()
  await page.getByRole("button", { name: "Check import result", exact: true }).click()
  await expect(page.getByText("Imported 1 rows. 0 rows need correction.", { exact: true })).toBeVisible()
  expect(aiRequests).toBe(0)
  expect(submissions).toBe(1)
})

test("unknown product cost can be saved for review but cannot be imported", async ({ page }) => {
  await mockCsvInspection(page, "unknown-cost.csv", "name,category_id,uom_id,uom_po_id,sale_price,cost_price,active\nSynthetic sausage,12,13,13,4800,,false")
  let imported = false
  let saved = false
  await page.route("**/api/query/**", route => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ json: { data: path.endsWith("/companies") ? [{ id: 9001, organizationId: 8001, currencyId: 646 }] : path.endsWith("/product-categories") ? [{ id: 12, organizationId: 8001 }] : path.endsWith("/uoms") ? [{ id: 13, organizationId: 8001 }] : [] } })
  })
  await page.route("**/api/import/product**", route => { imported = true; return route.abort() })
  await page.route("**/api/import-reviews", route => {
    const body = route.request().postDataJSON()
    expect(body.dataset.items[0].proposed.cost_price).toBeNull()
    saved = true
    return route.fulfill({ json: { id: "1" } })
  })
  await page.goto("/prepared-product-import")
  await page.getByLabel("CSV or Excel file", { exact: true }).setInputFiles({ name: "unknown-cost.csv", mimeType: "text/csv", buffer: Buffer.from("name,category_id,uom_id,uom_po_id,sale_price,cost_price,active\nSynthetic sausage,12,13,13,4800,,false") })
  await page.getByRole("button", { name: "Preview prepared product CSV", exact: true }).click()
  await expect(page.getByRole("button", { name: "Import", exact: true })).toBeDisabled()
  await expect(page.getByText(/Import anyway despite/)).not.toBeVisible()
  await page.getByRole("button", { name: "Save for review", exact: true }).click()
  await expect(page.getByText("Saved as a source draft. Review the uncertain rows below.", { exact: true })).toBeVisible()
  expect(saved).toBe(true)
  expect(imported).toBe(false)
})

test("preview gives long descriptions space and discloses the full value while prices stay readable", async ({ page }) => {
  const description = "Replacement part for stainless steel pump assemblies. ".repeat(8).trim()
  const csv = [
    "description,sale_price,name,category_id,uom_id,uom_po_id,cost_price,active",
    [description, "1234567.89", "Pump housing", "12", "13", "13", "3000", "true"].join(","),
  ].join("\n")
  await mockCsvInspection(page, "pump.csv", csv)
  await page.route("**/api/query/**", route => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith("/companies") ? [{ id: 9001, organizationId: 8001, currencyId: 646 }]
      : path.endsWith("/product-categories") ? [{ id: 12, organizationId: 8001 }]
      : path.endsWith("/uoms") ? [{ id: 13, organizationId: 8001 }] : []
    return route.fulfill({ json: { data } })
  })
  await page.goto("/prepared-product-import", { waitUntil: "domcontentloaded" })
  const previewButton = page.getByRole("button", { name: "Preview prepared product CSV" })
  await expect(previewButton).toBeEnabled({ timeout: 60_000 })
  await page.getByLabel("CSV or Excel file", { exact: true }).setInputFiles({
    name: "pump.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  })
  await expect(page.getByTestId("guided-import-source-summary")).toContainText("pump.csv")
  await previewButton.click()
  const preview = page.getByTestId("guided-import-preview").getByRole("region", { name: "Preview import" })
  const cell = preview.getByRole("cell", { name: description, exact: true })
  const price = preview.getByRole("cell", { name: "1234567.89" })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(cell).toBeVisible()
    const descriptionWidth = await cell.evaluate(node => node.getBoundingClientRect().width)
    expect(descriptionWidth).toBeGreaterThanOrEqual(224)
    expect(descriptionWidth).toBeGreaterThan(await price.evaluate(node => node.getBoundingClientRect().width))
    const previewLines = await cell.locator("span").first().evaluate(node => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight))
    expect(previewLines).toBeLessThanOrEqual(2.1)
    expect(await price.evaluate(node => getComputedStyle(node).whiteSpace)).toBe("nowrap")
    if (width === 390) {
      expect(await preview.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0)
    }
  }
  const disclose = cell.getByRole("button", { name: description })
  await disclose.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog", { name: "description", exact: true })).toContainText(description)
})
