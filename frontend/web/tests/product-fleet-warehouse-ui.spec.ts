import { expect as baseExpect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

const expect = baseExpect.configure({ timeout: 15_000 });

async function mockCatalog(page: Page, extraRows = 0) {
  const product = { organizationId: "7", type: "product", categId: "12", uomId: "13", active: true };
  const resources: Record<string, unknown[]> = {
    companies: [{ id: "11", organizationId: "7" }],
    products: [
      ...Array.from({ length: extraRows }, (_, i) => ({ ...product, id: String(100 + i), name: `Product ${i + 1}`, defaultCode: `SKU-${i}` })),
      { ...product, id: "41", name: "Steak fillet", defaultCode: "STEAK-F" },
      { ...product, id: "42", name: "Steak fllet", defaultCode: "HIST-42", active: false },
      { ...product, id: "43", name: "Whole chicken", defaultCode: "CHICKEN" },
    ],
    "product-categories": [{ id: "12", organizationId: "7", name: "Meat" }],
    uoms: [{ id: "13", organizationId: "7", name: "kg" }],
  };
  await page.route("**/api/query/**", async (route) => {
    const resource = new URL(route.request().url()).pathname.split("/").at(-1)!;
    await route.fulfill({ json: { data: resources[resource] ?? [] } });
  });
}

for (const [width, height, hasTouch] of [[1280, 720, false], [390, 844, true], [768, 1024, true]] as const) {
  test.describe(`Products density at ${width}px`, () => {
    test.use({ hasTouch, viewport: { width, height } });

    test("keeps records, filters and catalog actions reachable", async ({ page }) => {
      test.setTimeout(120_000);
      await mockCatalog(page, 22);
      await page.goto("/products");
      const products = page.getByTestId("module-view-products");
      await expect(products.getByTestId("entity-row-42")).toBeVisible({ timeout: 60_000 });
      await expect(products.getByRole("heading", { name: "Products", exact: true })).toHaveCount(1);
      await expect(page.locator("html")).toHaveAttribute("data-density", hasTouch ? "comfortable" : "compact");
      await page.evaluate(() => document.fonts.ready);
      const positions = await products.evaluate((root) => {
        const rows = [...root.querySelectorAll("tbody tr")].map((r) => r.getBoundingClientRect());
        const bottom = Math.min(innerHeight, root.querySelector('[data-slot="table-container"]')!.getBoundingClientRect().bottom);
        return {
          first: rows[0]!.top - root.getBoundingClientRect().top,
          visible: rows.filter((row) => row.bottom <= bottom).length,
          overflow: document.documentElement.scrollWidth - innerWidth,
          toolbar: root.querySelector('[data-testid="entity-table-toolbar"]')!.getBoundingClientRect().height,
        };
      });
      await page.screenshot({ path: test.info().outputPath(`products-${width}.png`) });
      await writeFile(test.info().outputPath(`products-${width}.json`), JSON.stringify(positions));
      expect(positions.first).toBeLessThanOrEqual(hasTouch ? 250 : 190);
      expect(positions.visible).toBeGreaterThanOrEqual(width === 390 ? 8 : width === 768 ? 12 : 11);
      expect(positions.overflow).toBeLessThanOrEqual(1);
      expect(positions.toolbar).toBe(hasTouch ? 44 : 32);

      const unit = products.getByRole("button", { name: "Unit of measure (sales / stock)", exact: true });
      await expect(unit).toHaveText("Unit");
      if (!hasTouch) {
        await unit.focus();
        const tooltip = page.getByRole("tooltip");
        await expect(tooltip).toHaveText("Unit of measure (sales / stock)");
        await page.keyboard.press("Escape");
        await expect(tooltip).toBeHidden();
      }
      const filters = products.getByTestId("list-filters-toggle");
      const more = products.getByTestId("list-actions-toggle");
      if (hasTouch) {
        await expect(filters).toBeVisible();
        await expect(more).toBeVisible();
        await filters.tap();
      }
      const facet = products.getByTestId("entity-facet-active");
      await facet.click();
      const options = page.getByRole("listbox");
      await options.getByRole("checkbox").first().check();
      await page.keyboard.press("Escape");
      await expect(options).toBeHidden();
      if (hasTouch) {
        await expect(filters).toContainText("1");
        await filters.tap();
        await expect(facet).toBeHidden();
        await more.tap();
        await expect(more).toHaveAttribute("aria-expanded", "true");
      }
      const clearFilters = products.getByTestId("entity-clear-filters");
      await expect(clearFilters).toBeVisible();
      await clearFilters.click();
      await expect(clearFilters).toHaveCount(0);
      await products.getByTestId("entity-action-group-imports").click();
      await expect(page.getByTestId("entity-action-csv-product")).toBeVisible();
      await page.keyboard.press("Escape");
      await products.getByTestId("entity-select-row-42").check();
      const selection = products.getByTestId("entity-selection-actions");
      await expect(selection.getByTestId("entity-action-edit-product")).toBeVisible();
      await expect(selection).toHaveAccessibleName("Bulk actions");
      await expect(selection.getByTestId("entity-action-delete-product")).toBeVisible();
      await selection.getByTestId("entity-selection-clear").click();
      await expect(selection).toHaveCount(0);
    });
  });
}

test("Products opens scoped data quality findings from its toolbar and shared link", async ({ page }) => {
  test.setTimeout(120_000);
  await mockCatalog(page);
  await page.goto("/products");
  await page.getByTestId("entity-row-42").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Review data quality" }).click();
  await expect(page).toHaveURL(/reviewDataQuality=1/);
  const review = page.getByRole("dialog", { name: "Review data quality" });
  await expect(review).toContainText("1 selected");
  await expect(review.getByRole("heading", { name: "Possible duplicate" })).toBeVisible();
  await expect(review.getByRole("heading", { name: "Historical SKU" })).toBeVisible();
  await expect(review.getByRole("link", { name: "Steak fillet", exact: true })).toHaveAttribute("href", /filter=id%3A41/);
  await expect(review.getByText("Whole chicken")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  await expect(page).toHaveURL(/\/products$/);

  await page.goto("/products?reviewDataQuality=1");
  await expect(review).toContainText("3 products checked");
  await expect(review).toContainText("HIST-42");
});

test("Warehouse switches stock and its related sources together", async ({ page }) => {
  // The dev server prewarms /product-fleet, so the first visit here compiles Inventory.
  test.setTimeout(120_000);
  const scopedResources = ["stock-quants", "stock-pickings", "stock-moves", "warehouses", "stock-locations", "stock-production-lots", "replenishment-rules"];
  const paths = new Map<string, Set<string>>();
  await page.route("**/api/query/**", async (route) => {
    const url = new URL(route.request().url());
    const resource = url.pathname.split("/").at(-1)!;
    const company = url.searchParams.get("companyId") ?? "unscoped";
    if (scopedResources.includes(resource)) {
      if (!paths.has(company)) paths.set(company, new Set());
      paths.get(company)!.add(resource);
    }
    const companyId = company === "22" ? "22" : "11";
    const locationId = companyId === "22" ? "219" : "119";
    const fixtures = {
      companies: [{ id: "11", organizationId: "7" }, { id: "22", organizationId: "7" }],
      products: [{ id: "41", name: "Coffee beans", defaultCode: "COF-001", uomId: "13" }],
      uoms: [{ id: "13", name: "Unit" }],
      "stock-quants": [{
        id: `${companyId}1`, organizationId: "7", companyId, productId: "41",
        locationId, quantity: companyId === "22" ? 45 : 15, availableQuantity: companyId === "22" ? 45 : 15,
      }],
      "stock-locations": [{
        id: locationId, organizationId: "7", companyId, active: true, usage: "internal",
        name: companyId === "22" ? "Musanze Bin" : "Kigali Bin",
      }],
      warehouses: [{
        id: `${companyId}2`, organizationId: "7", companyId, active: true, lotStockId: locationId,
        inTypeId: 1, outTypeId: 2, intTypeId: 3, packTypeId: 4, pickTypeId: 5,
      }],
    };
    const data = fixtures[resource as keyof typeof fixtures] ?? [];
    await route.fulfill({ json: { data } });
  });

  await page.goto("/warehouse-company-scope");
  const warehouse = page.getByTestId("module-view-warehouse");
  await expect(warehouse.getByRole("cell", { name: "Kigali Bin", exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Switch company" }).click();
  await expect(warehouse.getByRole("cell", { name: "Musanze Bin", exact: true }).first()).toBeVisible();
  await expect(warehouse.getByRole("cell", { name: "Kigali Bin", exact: true })).toHaveCount(0);
  await expect.poll(() => ["11", "22"].map((companyId) =>
    scopedResources.every((resource) => paths.get(companyId)?.has(resource)),
  )).toEqual([true, true]);
  expect(paths.has("unscoped")).toBe(false);
});

test("canvas controls fit their container and retain stock state", { tag: "@aside-fit" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.goto("/canvas-controls");

  const panel = page.getByRole("complementary", { name: "Stock Overview" });
  const trigger = page.getByRole("button", { name: "Stock controls" });
  const canvas = page.getByTestId("canvas-placeholder");
  const fixture = page.getByTestId("canvas-fixture");
  const search = page.getByPlaceholder("Search items by name or SKU...");
  await expect(panel).toBeVisible();
  await expect(trigger).toBeHidden();
  const canvasNode = await canvas.elementHandle();

  await search.fill("Coffee");
  await page.getByRole("button", { name: /Coffee beans.*COF-001/ }).click();
  await expect(page.getByRole("heading", { name: "Coffee beans" })).toBeVisible();

  await page.getByRole("button", { name: "Narrow workspace" }).click();
  await expect(trigger).toBeVisible();
  await expect(panel).toBeHidden();
  expect((await canvas.boundingBox())!.width).toBeGreaterThan((await fixture.boundingBox())!.width - 4);

  await trigger.press("Enter");
  await expect(panel.getByRole("heading", { name: "Stock Overview" })).toBeFocused();
  await expect(canvas).toBeHidden();
  await panel.getByRole("button", { name: "Low Stock Only" }).click();
  const body = panel.locator('[data-slot="canvas-controls-body"]');
  expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect(panel.getByRole("button", { name: "Close" })).toBeInViewport();

  await page.getByRole("button", { name: "Widen workspace" }).click();
  await expect(canvas).toBeVisible();
  await expect(panel.getByRole("button", { name: "Low Stock Only" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Narrow workspace" }).click();
  await panel.getByRole("button", { name: "Low Stock Only" }).press("Escape");
  await expect(trigger).toBeFocused();
  await expect(canvas).toBeVisible();
  await expect(search).toHaveValue("Coffee");
  await expect(page.getByRole("heading", { name: "Coffee beans" })).toBeVisible();
  expect(await canvasNode?.evaluate((element) => element.isConnected)).toBe(true);
});

async function openWorkspace(page: Page, module: string, query = "") {
  await page.goto(`/product-fleet?module=${module}${query}`);
  await expect(page.getByTestId(`module-view-${module}`)).toHaveAttribute(
    "data-hydrated",
    "true",
  );
}

async function captureWorkspace(page: Page, module: string, width: number) {
  await page.evaluate(() => document.fonts.ready);
  const measurements = await page.evaluate(() => {
    const rectangle = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const bounds = element.getBoundingClientRect();
      return {
        x: bounds.x + scrollX,
        y: bounds.y + scrollY,
        w: bounds.width,
        h: bounds.height,
      };
    };
    return {
      width: document.documentElement.scrollWidth,
      height: Math.max(innerHeight, document.documentElement.scrollHeight),
      title: rectangle("h1"),
      navigation: rectangle('[data-ui="workspace-nav"]'),
      toolbar: rectangle('[data-testid="entity-table-toolbar"]'),
      table: rectangle("table"),
    };
  });
  await page.screenshot({
    path: test.info().outputPath(`${module}-after-${width}.png`),
    fullPage: true,
  });
  await writeFile(
    test.info().outputPath(`${module}-after-${width}.json`),
    JSON.stringify(measurements, null, 2),
  );
}

async function openFilters(page: Page) {
  const toggle = page.getByTestId("list-filters-toggle").filter({ visible: true });
  if (await toggle.count() && await toggle.getAttribute("aria-expanded") !== "true") {
    await toggle.click();
  }
}

async function chooseFacet(page: Page, label: string, option: string) {
  await openFilters(page);
  await page
    .getByTestId("entity-table-toolbar")
    .getByRole("button", { name: label, exact: true })
    .click();
  const choice = page
    .getByRole("listbox", { name: label, exact: true })
    .getByRole("option")
    .filter({ has: page.getByText(option, { exact: true }) })
    .getByRole("checkbox");
  await choice.check();
  await expect(choice).toBeChecked();
  await page.keyboard.press("Escape");
}

test("dense tables keep aligned headings, full amounts, and keyboard disclosure", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 660 });
  await openWorkspace(page, "products", "&dense=1");
  const table = page.getByRole("table");
  const longRow = table.getByTestId("entity-row-128");
  const heading = table.getByRole("columnheader", { name: "Anschaffungskosten einschließlich Nebenkosten" });
  await expect(heading).toBeVisible();
  await expect(longRow).toContainText("1,234,567");
  const measurements = await table.evaluate((element) => {
    const table = element as HTMLTableElement;
    const viewport = table.parentElement!;
    const header = table.tHead!.rows[0]!;
    const firstRow = table.tBodies[0]!.rows[0]!;
    const cells = Array.from(header.cells).map((head, index) => {
      const body = firstRow.cells[index]!;
      return {
        offset: Math.abs(head.getBoundingClientRect().left - body.getBoundingClientRect().left),
        overflows: head.scrollWidth > head.clientWidth + 1,
      };
    });
    const before = header.getBoundingClientRect().top;
    viewport.scrollTop = 120;
    const after = header.getBoundingClientRect().top;
    const verticalScroll = viewport.scrollTop;
    viewport.scrollTop = 0;
    return { cells, before, after, verticalScroll, horizontalScroll: viewport.scrollWidth - viewport.clientWidth };
  });
  expect(measurements.cells.every(({ offset, overflows }) => offset < 1 && !overflows)).toBe(true);
  expect(measurements.verticalScroll).toBeGreaterThan(0);
  expect(Math.abs(measurements.after - measurements.before)).toBeLessThan(2);
  expect(measurements.horizontalScroll).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  const discloseName = longRow.getByRole("button", { name: /Société internationale/ });
  await discloseName.focus();
  await page.keyboard.press("Enter");
  const popup = page.getByRole("dialog");
  await expect(popup).toContainText("systèmes hydrauliques professionnels et accessoires");
  await page.keyboard.press("Escape");
  await expect(discloseName).toBeFocused();
  await page.getByRole("button", { name: "Go to next page" }).click();
  await expect(table.getByText("Component 1", { exact: true })).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`Inventory stock and transfer workspaces share the responsive table layout at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    await openWorkspace(page, "inventory");

    const workspace = page.getByTestId("module-view-inventory");
    const overview = workspace.getByTestId(
      "module-workspace-inventory-overview",
    );
    const stock = workspace.getByTestId("module-workspace-inventory-stock");
    const movements = workspace.getByTestId(
      "module-workspace-inventory-movements",
    );
    await expect(overview).toHaveAttribute("aria-current", "page");
    await expect(
      workspace.getByTestId("module-panel-inventory-dashboard"),
    ).toBeVisible();
    await stock.press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("tab") === "stock");
    await expect(stock).toHaveAttribute("aria-current", "page");
    const stockPanel = workspace.getByTestId("module-panel-inventory-stock");
    const stockTable = stockPanel.getByRole("table");
    await expect(stockTable).toContainText("Arabica coffee beans");
    for (const heading of ["On Hand", "Reserved", "Available", "Counted"]) {
      await expect(
        stockTable.getByRole("columnheader", { name: heading, exact: true }),
      ).toBeVisible();
    }
    const stockLayout = await stockPanel.evaluate((panel) => {
      const nav = panel
        .closest('[data-testid="module-view-inventory"]')!
        .querySelector('[data-ui="workspace-nav"]')!;
      const toolbar = panel.querySelector('[data-testid="entity-table-toolbar"]')!;
      const viewport = panel.querySelector('[data-slot="table-container"]')!;
      return {
        navBottom: nav.getBoundingClientRect().bottom,
        toolbarTop: toolbar.getBoundingClientRect().top,
        panelWidth: panel.getBoundingClientRect().width,
        viewportWidth: viewport.getBoundingClientRect().width,
        tableOverflow: viewport.scrollWidth - viewport.clientWidth,
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(stockLayout.toolbarTop).toBeGreaterThanOrEqual(stockLayout.navBottom);
    expect(
      Math.abs(stockLayout.panelWidth - stockLayout.viewportWidth),
    ).toBeLessThanOrEqual(2);
    expect(stockLayout.documentOverflow).toBeLessThanOrEqual(1);
    if (width === 390) expect(stockLayout.tableOverflow).toBeGreaterThan(0);

    await chooseFacet(page, "Location", "Musanze / Stock");
    await expect(stockTable.getByRole("row")).toHaveCount(2);
    await expect(stockTable).toContainText("Reusable delivery crate");
    await movements.press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("tab") === "transfers");
    await expect(movements).toHaveAttribute("aria-current", "page");
    const transfers = workspace.getByTestId("module-panel-inventory-transfers");
    await expect(
      transfers.getByRole("columnheader", { name: "Task", exact: true }),
    ).toBeVisible();
    await expect(transfers).toContainText("IN-00052");
    await page.goBack();
    await expect(page).toHaveURL((url) => url.searchParams.get("tab") === "stock");
    await expect(stockPanel).toBeVisible();

    await openWorkspace(
      page,
      "inventory",
      "&tab=stock&filter=warehouseLocationId:22",
    );
    await openFilters(page);
    const location = stockPanel
      .getByTestId("entity-table-toolbar")
      .getByRole("button", { name: "Location", exact: true });
    await expect(location).toContainText("Musanze / Stock");
    await expect(stockTable.getByRole("row")).toHaveCount(2);
    await location.click();
    await page.getByRole("button", { name: "Clear filter", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(stockTable.getByRole("row")).toHaveCount(4);
    await expect(page).toHaveURL((url) => !url.searchParams.has("filter"));

    await openWorkspace(page, "inventory", "&tab=transfers&filter=id:52");
    await expect(movements).toHaveAttribute("aria-current", "page");
    const focusedTransfer = transfers.getByTestId("entity-row-52");
    await expect(focusedTransfer).toContainText("IN-00052");
    await expect(transfers.getByTestId("entity-active-filter-id")).toContainText(
      "id: 52",
    );
    await expect(transfers.locator('[data-testid^="entity-row-"]')).toHaveCount(1);
    await page.reload();
    await expect(focusedTransfer).toBeVisible();
    await expect(transfers.locator('[data-testid^="entity-row-"]')).toHaveCount(1);
  });

  test(`product catalog filters and scope at ${width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/"))
        apiRequests.push(request.url());
    });
    await openWorkspace(page, "products", "&tab=warehouse-map");
    await expect(
      page.getByRole("heading", { name: "Products", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByTestId("module-tab-products-products"),
    ).toHaveCount(0);
    await expect(page.getByTestId("module-panel-products-products")).toBeVisible();
    await expect(
      page.getByTestId("module-tab-products-warehouse-map"),
    ).toHaveCount(0);
    const table = page.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(5);
    await expect(
      table.getByRole("row").filter({ hasText: "Arabica coffee beans" }),
    ).toContainText("Beverages");
    await expect(
      table.getByRole("row").filter({ hasText: "Arabica coffee beans" }),
    ).toContainText("kg");
    await captureWorkspace(page, "products", width);
    await chooseFacet(page, "Product category", "Packaging");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("Reusable delivery crate");
    await page
      .getByTestId("entity-table-toolbar")
      .getByRole("button", { name: "Product category", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Clear filter", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(table.getByRole("row")).toHaveCount(5);
    await page
      .getByRole("textbox", { name: "Search records" })
      .fill("unmatched-product");
    await expect(
      page.getByText("No matching records", { exact: false }),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "Search records" }).fill("");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);

    expect(apiRequests).toEqual([]);
  });
  test(`tenant vehicle filters and cost history at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/"))
        apiRequests.push(request.url());
    });
    const table = page.getByRole("table");
    await openWorkspace(page, "fleet");
    await expect(table.getByRole("columnheader").first()).toHaveText(
      "Vehicle name",
    );
    await captureWorkspace(page, "fleet", width);
    await chooseFacet(page, "Status", "Maintenance");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("Musanze supply truck");
    await page.getByRole("button", { name: "Status", exact: true }).click();
    await page
      .getByRole("button", { name: "Clear filter", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await chooseFacet(page, "Type", "van");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("RAG 281 C");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await page
      .getByTestId("module-workspace-fleet-fleet-service-records")
      .click();
    await expect(table).toContainText("Scheduled maintenance");
    await expect(table).toContainText("45,000");
    await expect(table).toContainText("RWF");
    await expect(
      table.locator(
        'a[href="/accounting?tab=journal-entries&filter=id%3A9007199254740993"]',
      ),
    ).toHaveCount(1);

    expect(apiRequests).toEqual([]);
  });
  test(`warehouse quantities, filters and navigation at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/"))
        apiRequests.push(request.url());
    });
    const table = page.getByRole("table");
    await openWorkspace(page, "warehouse", "&tab=products");
    await expect(
      page.getByTestId("module-tab-warehouse-stock"),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("module-tab-warehouse-products")).toHaveCount(
      0,
    );
    const coffee = table
      .getByRole("row")
      .filter({ hasText: "Arabica coffee beans" });
    const headings = await table.getByRole("columnheader").allTextContents();
    for (const [heading, value] of [
      ["On Hand", "120"],
      ["Reserved", "20"],
      ["Available", "100"],
      ["Counted", "118"],
      ["Unit of measure", "kg"],
    ]) {
      const index = headings.findIndex((text) => text.trim() === heading);
      expect(index, `Missing ${heading} column`).toBeGreaterThanOrEqual(0);
      await expect(coffee.getByRole("cell").nth(index)).toHaveText(value);
    }
    await captureWorkspace(page, "warehouse", width);
    await chooseFacet(page, "Location", "Musanze / Stock");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("Reusable delivery crate");
    await page.getByTestId("module-workspace-warehouse-movements").click();
    await expect(page).toHaveURL(/tab=transfers/);
    await page.reload();
    await expect(
      page.getByTestId("module-tab-warehouse-transfers"),
    ).toHaveAttribute("aria-selected", "true");
    await expect(table).toContainText("INT-00051");
    await expect(table).toContainText("IN-00052");
    await expect(table).toContainText("OUT-00053");
    await expect(table.getByRole("columnheader", { name: "Task", exact: true })).toBeVisible();
    await chooseFacet(page, "Task", "Internal transfer");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("INT-00051");
    await expect(table).not.toContainText("IN-00052");
    await expect(table).not.toContainText("OUT-00053");
    await page.getByTestId("entity-table-toolbar").getByRole("button", { name: /Task/ }).click();
    await page.getByRole("button", { name: "Clear filter", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(table.getByRole("row")).toHaveCount(4);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    expect(apiRequests).toEqual([]);
  });
}

test("Warehouse receipt focus survives denied optional locations without exposing cached task labels", async ({ page }) => {
  test.setTimeout(90_000);
  for (const locationState of ["denied", "error", "partial"]) {
    await openWorkspace(page, "warehouse", `&tab=transfers&filter=id:52&locationsState=${locationState}`);
    const table = page.locator('[role="tabpanel"]:visible').getByTestId("entity-table");
    await expect(table.getByTestId("entity-row-52")).toBeVisible();
    await expect(table.locator('[data-testid^="entity-row-"]')).toHaveCount(1);
    await expect(table.getByTestId("entity-active-filter-id")).toContainText("id: 52");
    await expect(table.getByTestId("entity-row-52")).toContainText("Unavailable");
    await page.reload();
    await expect(table.getByTestId("entity-row-52")).toBeVisible();
    await expect(table.getByTestId("entity-row-52")).toContainText("Unavailable");
  }
  await openWorkspace(page, "warehouse", "&tab=transfers&filter=id:52&state=denied&locationsState=ready");
  await expect(page.getByTestId("entity-row-52")).toHaveCount(0);
  await expect(page.getByText("You do not have access to these records.", { exact: true })).toBeVisible();
});

for (const module of ["products", "fleet", "warehouse"]) {
  test(`${module} distinguishes failed and denied reads from a real empty collection`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const workspace = page.getByTestId(`module-view-${module}`);
    await openWorkspace(page, module, "&state=error");
    await expect(workspace.getByRole("alert")).toContainText(
      "Records could not be loaded",
    );
    await expect(page.getByRole("table")).toHaveCount(0);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("table")).toBeVisible();
    await openWorkspace(page, module, "&state=denied");
    await expect(workspace.getByRole("status")).toContainText(
      "You do not have access to these records",
    );
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Retry", exact: true }),
    ).toHaveCount(0);
    await openWorkspace(page, module, "&empty=1");
    await expect(workspace.getByRole("alert")).toHaveCount(0);
    await expect(workspace.getByRole("status")).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "Search records" }),
    ).toBeVisible();
  });
}

test("failed vehicle submission retains the form and entered identity", async ({
  page,
}) => {
  await openWorkspace(page, "fleet");
  await page.getByRole("button", { name: "Add vehicle", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Vehicle name", exact: false })
    .fill("Tenant delivery van");
  await dialog
    .getByRole("textbox", { name: "License plate", exact: false })
    .fill("RAH 918 A");
  await dialog.getByRole("button", { name: "Add vehicle", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Synthetic preview: no record was saved.");
  await expect(
    dialog.getByRole("textbox", { name: "Vehicle name", exact: false }),
  ).toHaveValue("Tenant delivery van");
  await expect(
    dialog.getByRole("textbox", { name: "License plate", exact: false }),
  ).toHaveValue("RAH 918 A");
});

async function fleetRecoveryFixture(page: Page, missing: "serviceType" | "journal" | "both") {
  const company = { organizationId: "7", companyId: "11" };
  const name = "Brake inspection";
  let servicePendingReadback = false;
  let canonicalTypeVisible = missing === "journal";
  let journalVisible = missing === "serviceType";
  const dispatches: { path: string; body: Record<string, unknown> }[] = [];
  let readbacks = 0;
  let releaseCanonicalRead: () => void = () => {};
  const allowCanonicalRead = new Promise<void>((resolve) => { releaseCanonicalRead = resolve; });
  await page.route("**/api/query/**", async (route) => {
    const url = new URL(route.request().url());
    const resource = url.pathname.split("/").at(-1)!;
    if (resource === "fleet-service-types" && servicePendingReadback) {
      readbacks++;
      if (readbacks > 1) await allowCanonicalRead;
    }
    const data: Record<string, Record<string, unknown>[]> = {
      "fleet-vehicles": [
        { ...company, id: "71", name: "Kigali delivery van", vehicleType: "van", status: "Active" },
        {
          ...company,
          id: "72",
          name: "Musanze supply truck",
          vehicleType: "truck",
          status: "Active",
        },
      ],
      "fleet-service-types": [
        { ...company, companyId: "22", id: "190", name, isActive: true },
        ...(canonicalTypeVisible ? [{ ...company, id: "91", name, isActive: true }] : []),
      ],
      "account-journals": journalVisible
        ? [
            {
              ...company,
              id: "92",
              name: "Maintenance journal",
              code: "SERV",
              active: true,
              type: "General",
            },
          ]
        : [
            {
              ...company,
              id: "92",
              name: "Inactive journal",
              code: "OLD",
              active: false,
              type: "General",
            },
          ],
      "account-accounts": [
        {
          ...company,
          id: "93",
          name: "Maintenance expense",
          code: "5000",
          deprecated: false,
          internalGroup: "Expense",
        },
        {
          ...company,
          id: "94",
          name: "Accounts payable",
          code: "2000",
          deprecated: false,
          internalGroup: "Liability",
        },
      ],
    };
    await route.fulfill({ json: { data: data[resource] ?? [] } });
  });
  await page.route("**/api/operations/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    dispatches.push({ path, body });
    if (path.endsWith("/erp.create_company_fleet_service_type")) {
      servicePendingReadback = true;
      await route.fulfill({ json: { ok: true } });
      return;
    }
    await route.fulfill({ status: 400, json: { error: "Unexpected fixture operation" } });
  });
  return {
    dispatches,
    name,
    readbackCount: () => readbacks,
    showType: () => {
      canonicalTypeVisible = true;
      releaseCanonicalRead();
    },
    showJournal: () => {
      journalVisible = true;
    },
  };
}

async function openFleetServiceRecovery(page: Page, role?: "operator") {
  await page.goto(`/fleet-service-recovery/71?tab=service${role ? `&role=${role}` : ""}`);
  await expect(page.getByTestId("vehicle-page")).toContainText("Kigali delivery van");
  await page.getByTestId("vehicle-action-service").click();
  const form = page.getByRole("dialog", { name: "Record service" });
  await expect(form).toBeVisible();
  return form;
}

test("Fleet service recovery waits for a company service type and retains the vehicle draft", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const fixture = await fleetRecoveryFixture(page, "serviceType");
  const form = await openFleetServiceRecovery(page);
  const setup = form.getByTestId("fleet-service-setup");
  await expect(setup).toContainText("No active service type");
  await expect(setup).not.toContainText("No active journal");
  await expect(setup).not.toContainText("No active expense account");
  await expect(setup).not.toContainText("No active asset or liability account");
  const provider = form.getByTestId("form-field-provider");
  await provider.fill("Kigali garage");
  await setup.getByRole("textbox", { name: "Service type name" }).fill(`  ${fixture.name}  `);
  await setup.getByRole("button", { name: "Create service type" }).click();
  await expect.poll(() => fixture.readbackCount()).toBeGreaterThan(0);
  await expect(setup).toBeVisible();
  fixture.showType();
  await expect(setup).toHaveCount(0);
  await expect(provider).toHaveValue("Kigali garage");
  await expect(form.getByTestId("form-field-vehicle_id")).toContainText("Kigali delivery van");
  await form.getByTestId("form-field-service_type_id").click();
  await expect(page.getByRole("option", { name: fixture.name, exact: true })).toHaveCount(1);
  await expect(page).toHaveURL(/\/fleet-service-recovery\/71\?tab=service$/);
  expect(fixture.dispatches).toHaveLength(1);
  expect(fixture.dispatches[0]?.path).toBe("/api/operations/erp.create_company_fleet_service_type");
  expect(String(fixture.dispatches[0]?.body.companyId)).toBe("11");
  expect(fixture.dispatches[0]?.body.name).toBe(fixture.name);
});

test("Fleet journal recovery opens Accounting separately and refreshes the same vehicle on return", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await fleetRecoveryFixture(page, "journal");
  await context.route("**/accounting?tab=account-journals", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Accounting journal fixture</title>" }),
  );
  const form = await openFleetServiceRecovery(page);
  const setup = form.getByTestId("fleet-service-setup");
  await expect(setup).toContainText("No active journal");
  await expect(setup).not.toContainText("No active service type");
  const provider = form.getByTestId("form-field-provider");
  await provider.fill("Kigali garage");
  const open = setup.getByRole("link", { name: "Open journals in a new tab" });
  await expect(open).toHaveAttribute("href", "/accounting?tab=account-journals");
  const [accounting] = await Promise.all([context.waitForEvent("page"), open.click()]);
  await expect(accounting).toHaveURL(/\/accounting\?tab=account-journals$/);
  fixture.showJournal();
  await accounting.close();
  await page.bringToFront();
  // Headless Chromium may omit a focus event when the fixture popup closes.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(setup).toHaveCount(0);
  await expect(provider).toHaveValue("Kigali garage");
  await expect(form.getByTestId("form-field-vehicle_id")).toContainText("Kigali delivery van");
  await expect(page).toHaveURL(/\/fleet-service-recovery\/71\?tab=service$/);
  expect(fixture.dispatches).toHaveLength(0);
});

test("Fleet operators without setup rights can see the blocker without a setup action", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const fixture = await fleetRecoveryFixture(page, "both");
  const form = await openFleetServiceRecovery(page, "operator");
  const setup = form.getByTestId("fleet-service-setup");
  await expect(setup).toContainText("No active service type");
  await expect(setup).toContainText("No active journal");
  await expect(setup.getByText(/Ask an administrator/)).toHaveCount(2);
  await expect(setup.getByRole("button", { name: "Create service type" })).toHaveCount(0);
  await expect(setup.getByRole("link")).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Record service" })).toBeDisabled();
  expect(fixture.dispatches).toHaveLength(0);
});

async function operationalWarehouseFixture(page: Page, mainMinimum?: number, donor = { available: 6 }) {
  await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
  const scope = { organizationId: "7", companyId: "11" };
  const location = { ...scope, active: true, usage: "internal", scrapLocation: false };
  const warehouse = {
    ...scope,
    active: true,
    whQcStockLocId: null,
    inTypeId: 1,
    outTypeId: 2,
    intTypeId: 3,
    packTypeId: 4,
    pickTypeId: 5,
  };
  const item = {
    ...scope,
    productId: "41",
    productVariantId: null,
    lotId: null,
    ownerId: null,
    isOutdated: false,
  };
  const offer = {
    ...scope,
    productTmplId: "41",
    productId: null,
    isActive: true,
    currencyId: "2",
    dateStart: null,
    dateEnd: null,
  };
  const resources: Record<string, unknown[]> = {
    companies: [{ id: "11", organizationId: "7" }],
    products: [
      {
        id: "41",
        organizationId: "7",
        name: "Broiler feed",
        defaultCode: "FD-50",
        uomId: "13",
        uomPoId: "13",
        active: true,
        purchaseOk: true,
        type: "product",
        tracking: "none",
      },
    ],
    uoms: [{ id: "13", organizationId: "7", name: "bag", isActive: true }],
    "stock-quants": [
      { ...item, id: "111", locationId: "119", quantity: 12, reservedQuantity: 4, availableQuantity: 8 },
      {
        ...item,
        id: "112",
        locationId: "120",
        get quantity() { return donor.available; },
        reservedQuantity: 0,
        get availableQuantity() { return donor.available; },
      },
    ],
    "stock-locations": [
      { ...location, id: "119", name: "Main store" },
      { ...location, id: "120", name: "Remera" },
    ],
    warehouses: [
      { ...warehouse, id: "1", lotStockId: "119", resupplyWhIds: ["2"] },
      { ...warehouse, id: "2", lotStockId: "120", resupplyWhIds: [] },
    ],
    "stock-moves": [
      {
        ...item,
        id: "5",
        locationId: "99",
        locationDestId: "119",
        pickingId: null,
        state: "confirmed",
        isBlocked: false,
        isDone: false,
        scrapped: false,
        productUom: "13",
        productUomQty: 5,
        quantityDone: 0,
        purchaseLineId: "71",
        dateExpected: "2026-12-17",
      },
    ],
    "replenishment-rules": [
      { ...scope, id: "7", productId: "41", locationId: "120", productMinQty: 2, active: true },
      ...(mainMinimum === undefined
        ? []
        : [{ ...scope, id: "8", productId: "41", locationId: "119", productMinQty: mainMinimum, active: true }]),
    ],
    contacts: [
      { ...scope, id: "81", name: "Valley Feeds", isVendor: true },
      { ...scope, id: "82", name: "Hillside Mill", isVendor: true },
    ],
    "product-supplier-infos": [
      { ...offer, id: "1", partnerId: "81", price: 28500, delay: 1, minQty: 2 },
      { ...offer, id: "2", partnerId: "82", price: 26000, delay: 4, minQty: 10 },
    ],
  };

  const order = {
    ...scope,
    id: "123",
    name: "SO-123",
    state: { tag: "Sale" },
    currencyId: "2",
    dateOrder: "2026-12-10",
  };
  const line = {
    ...scope,
    id: "1234",
    orderId: "123",
    productId: "41",
    productVariantId: null,
    productUom: "13",
    productUomQty: 4,
    currencyId: "2",
    priceSubtotal: 320,
    displayType: null,
    isExpense: false,
    isDownpayment: false,
  };
  resources["sale-orders"] = [order, { ...order, id: "124", name: "SO-124", dateOrder: "2026-10-25" }];
  resources["sale-order-lines"] = [line, { ...line, id: "1235", orderId: "124", priceSubtotal: 360 }];

  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    if (req.method() !== "GET") writes.push(req.url());
    const resource = new URL(req.url()).pathname.split("/").at(-1) ?? "";
    const data =
      resource === "currencies" ? [{ id: "2", code: "RWF", decimalPlaces: 0 }] : (resources[resource] ?? []);
    await route.fulfill({ json: { data } });
  });
  return writes;
}

test("Check stock opens from Products with or without a selection and preserves the catalog", async ({ page }) => {
  test.setTimeout(150_000);
  const writes = await operationalWarehouseFixture(page);
  await page.goto("/products");
  const shortcut = page.getByRole("button", { name: "Check stock", exact: true });
  const panel = page.getByTestId("stock-availability");
  await expect(shortcut).toBeInViewport();
  await expect(panel).toHaveCount(0);
  await shortcut.click();
  await expect(panel).toHaveCount(1);
  const product = panel.getByRole("combobox", { name: /Product/ });
  await expect(product).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();

  const row = page.getByTestId("entity-row-41");
  await row.getByRole("checkbox").check();
  await shortcut.click();
  await expect(product).toBeDisabled();
  await expect(product).toContainText("Broiler feed");
  await panel.getByRole("combobox", { name: /Location/ }).click();
  await page.getByText("Main store").last().click();
  await panel.getByLabel(/Additional demand/).fill("12");
  await expect(panel).toContainText("4 bag short");
  await expect(panel).not.toContainText("Below minimum");
  await page.keyboard.press("Escape");
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: "More insights" }).click();
  await page.getByTestId("insight-open-product-sales-history").click();
  await expect(page.getByRole("region", { name: "Sales history" })).toContainText("SO-123");
  await page.keyboard.press("Escape");
  await row.getByRole("checkbox").uncheck();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(shortcut).toBeInViewport();
  await shortcut.click();
  await expect(product).toBeEnabled();
  await expect(product).not.toContainText("Broiler feed");
  expect(writes).toEqual([]);
});

test("Warehouse Check stock preselects the checked position and its location", async ({ page }) => {
  test.setTimeout(150_000);
  const writes = await operationalWarehouseFixture(page, 10);
  await page.goto("/warehouse-company-scope");
  await page.getByTestId("entity-row-111").getByRole("checkbox").check();
  await page.getByTestId("insight-open-stock-availability").click();
  const panel = page.getByTestId("stock-availability");
  await expect(panel.getByRole("combobox", { name: /Location/ })).toContainText("Main store");
  await expect(panel.getByRole("combobox", { name: /Location/ })).toBeDisabled();
  await expect(panel).toContainText("Below minimum now · 8 bag available, 10 bag required");
  await panel.getByLabel(/Additional demand/).fill("12");
  await panel.getByRole("button", { name: "Compare sources" }).click();
  await expect(panel.getByTestId("supply-options")).toContainText("114,000");
  expect(writes).toEqual([]);
});

test("Warehouse shortage comparison protects donor stock and compares order totals without writes", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const writes = await operationalWarehouseFixture(page);
  await page.goto("/warehouse-company-scope");
  await page.getByTestId("entity-row-111").getByText("Main store").first().click();
  await page.getByTestId("entity-record-sheet-tab-stock-availability").click();
  const panel = page.getByTestId("stock-availability");
  const demand = panel.getByLabel(/Additional demand/);
  const needed = panel.getByLabel(/Needed by/);
  await needed.fill("2026-12-15");
  await needed.blur();
  await demand.fill("12");
  await expect(panel).toContainText("4 bag short on 2026-12-15");
  await expect(panel).toContainText("After deadline");
  await panel.getByRole("button", { name: "Compare sources" }).click();
  const sources = panel.getByTestId("supply-options");
  await expect(sources).toContainText("Remera · 4");
  await expect(sources).toContainText("114,000");
  await expect(sources).toContainText("260,000");
  await expect(sources).toContainText("Estimated 2026-12-14");
  await expect(sources).toContainText("After deadline · 2026-12-17");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await demand.fill("13");
  await sources.getByText("Remera · 4").click();
  await expect(sources).toContainText("Still needed after transfer · 1");
  await demand.fill("8");
  await expect(sources).toHaveCount(0);
  await needed.fill("2026-12-18");
  await needed.blur();
  await demand.fill("12");
  await expect(panel).toContainText("Expected after request on 2026-12-18 · 1 bag");
  await expect(sources).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("Products links dated sales to the source and checks availability without writing", async ({ page }) => {
  test.setTimeout(150_000);
  const writes = await operationalWarehouseFixture(page);
  await page.goto("/products");
  await page.getByTestId("entity-row-41").getByText("Broiler feed").first().click();
  const tab = page.getByTestId("entity-record-sheet-tab-product-sales-history");
  await tab.click();
  const pane = page.getByRole("region", { name: "Sales history" });
  await expect(pane).toContainText("8 bag");
  await expect(pane).toContainText("85 RWF/bag");
  await expect(pane).toContainText("2026-12-10");
  await expect(pane).toContainText("2026-10-25");
  await expect(pane.getByRole("link", { name: /SO-123/ })).toHaveAttribute("href", "/sales/orders/123");
  await pane.getByRole("button", { name: "30 days" }).click();
  await expect(pane).not.toContainText("SO-124");
  await expect(pane).toContainText("4 bag");
  await expect(pane).toContainText("80 RWF/bag");
  await page.getByTestId("entity-record-sheet-tab-stock-availability").click();
  const stock = page.getByTestId("stock-availability");
  await stock.getByRole("combobox", { name: /Location/ }).click();
  await page.getByText("Main store").last().click();
  await stock.getByLabel("Additional demand", { exact: false }).fill("12");
  await expect(stock).toContainText("4 bag short");
  expect(writes).toEqual([]);
});

async function openDraftSources(page: Page) {
  await page.goto("/warehouse-company-scope");
  await page.getByTestId("entity-row-111").getByRole("checkbox").check();
  await page.getByTestId("insight-open-stock-availability").click();
  const panel = page.getByTestId("stock-availability");
  const needed = panel.getByLabel(/Needed by/);
  await needed.fill("2026-12-15");
  await needed.blur();
  await panel.getByLabel(/Additional demand/).fill("12");
  await panel.getByRole("button", { name: "Compare sources" }).click();
  return panel;
}

test("A reviewed purchase survives a lost response and opens the exact saved order", async ({ page }) => {
  test.setTimeout(150_000);
  const writes = await operationalWarehouseFixture(page);
  const requests: string[] = [];
  let key = "";
  await page.route("**/api/inventory/reviewed-stock-drafts/11/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    requests.push(req.method());
    if (req.method() === "POST") {
      key = url.pathname.split("/").at(-1)!;
      expect(req.postDataJSON()).toEqual({
        organizationId: "7",
        review: {
          productId: "41",
          variantId: null,
          uomId: "13",
          locationId: "119",
          today: "2026-12-12",
          dueDate: "2026-12-15",
          quantity: 12,
          shortfall: 4,
          draftQuantity: 4,
          arrival: "2026-12-14",
          source: {
            kind: "purchase",
            offerId: "1",
            vendorId: "81",
            currencyId: "2",
            unitPrice: 28500,
            minimum: 2,
          },
        },
      });
      return route.fulfill({ status: 504, json: { error: "timeout" } });
    }
    expect(url.searchParams.get("organizationId")).toBe("7");
    expect(url.pathname.split("/").at(-1)).toBe(key);
    return route.fulfill({
      json: {
        organizationId: "7",
        companyId: "11",
        idempotencyKey: key,
        kind: "purchase",
        id: "9007199254740993",
      },
    });
  });
  const panel = await openDraftSources(page);
  await panel.getByText(/Hillside Mill ·/).click();
  await expect(panel.getByRole("button", { name: "Review purchase draft" })).toHaveCount(0);
  await panel.getByText(/Valley Feeds ·/).click();
  const review = panel.getByRole("button", { name: "Review purchase draft" });
  await review.click();
  const preview = panel.getByTestId("stock-draft-review");
  await expect(preview).toContainText("Freight has not been quoted");
  await expect(preview).toContainText("114,000");
  await preview.getByRole("button", { name: "Cancel" }).click();
  await expect(review).toBeFocused();
  expect([...writes, ...requests]).toEqual([]);
  await review.click();
  await preview.getByRole("button", { name: "Save draft" }).click();
  await panel.getByRole("button", { name: "Check draft" }).click();
  await expect(panel.getByRole("link", { name: /Open purchase order/ })).toHaveAttribute(
    "href",
    "/purchasing/orders/9007199254740993?companyId=11",
  );
  expect(requests).toEqual(["POST", "GET"]);
  expect(writes).toEqual([]);
});

test("A changed donor balance requires a new transfer review and shows the remaining shortage", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const donor = { available: 6 };
  const writes = await operationalWarehouseFixture(page, undefined, donor);
  const keys: string[] = [];
  await page.route("**/api/inventory/reviewed-stock-drafts/11/**", async (route) => {
    const req = route.request();
    expect(req.method()).toBe("POST");
    const idempotencyKey = new URL(req.url()).pathname.split("/").at(-1)!;
    keys.push(idempotencyKey);
    const review = req.postDataJSON().review;
    expect(review.source).toEqual({
      kind: "transfer",
      locationId: "120",
      minimum: 2,
      available: donor.available,
      committed: 0,
    });
    expect(review.draftQuantity).toBe(donor.available - 2);
    if (keys.length === 1) {
      donor.available = 5;
      return route.fulfill({ status: 409, json: { error: "stock_review_stale" } });
    }
    return route.fulfill({
      json: { organizationId: "7", companyId: "11", idempotencyKey, kind: "transfer", id: "903" },
    });
  });
  const panel = await openDraftSources(page);
  const review = panel.getByRole("button", { name: "Review transfer draft" });
  const save = panel.getByRole("button", { name: "Save draft" });
  await panel.getByText("Remera · 4").click();
  await review.click();
  await save.click();
  await expect(panel).toContainText("Review the refreshed stock");
  await panel.getByRole("button", { name: "Compare sources" }).click();
  await panel.getByText("Remera · 3").click();
  await review.click();
  await expect(panel.getByTestId("stock-draft-review")).toContainText("Still needed after transfer · 1 bag");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await save.click();
  await expect(panel.getByRole("link", { name: /Open transfer/ })).toHaveAttribute(
    "href",
    "/inventory/transfers/903?companyId=11",
  );
  expect(new Set(keys).size).toBe(2);
  expect(writes).toEqual([]);
});
