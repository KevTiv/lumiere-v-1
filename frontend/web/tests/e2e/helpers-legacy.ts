import path from "node:path"
import { fileURLToPath } from "node:url"

import { expect, type Locator, type Page } from "@playwright/test"
import { stringifyReducerCallBody } from "@lumiere/api-client"
import { encodeReducerCallArgs } from "@lumiere/erp-shared/stdb-params-json"
import { matchesOperationResponse } from "./operation-response"
import type { StdbBffReducerKey } from "@lumiere/stdb/commands"
import type { CreateWorkflowParams } from "@lumiere/stdb/types"

export const TEST_EMAIL = process.env.E2E_TEST_EMAIL ?? "test@email.com"
export const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD ?? "Password123$"
export const AUTH_STORAGE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".auth/user.json",
)

export function smokeName(prefix: string) {
  return `smoke-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export async function expectNoAppError(page: Page) {
  await expect(page.getByText(/application error|internal server error|unhandled runtime error/i)).toHaveCount(0)
}

export async function signIn(
  page: Page,
  email: string = TEST_EMAIL,
  password: string = TEST_PASSWORD,
) {
  await page.goto("/sign-in")

  const emailField = page.getByLabel(/email/i)
  const emailVisible = await emailField
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(() => true)
    .catch(() => false)

  if (!emailVisible) {
    await expectAuthenticatedShell(page)
    return
  }

  await emailField.fill(email)
  await page.getByLabel(/password/i).fill(password)
  await page.getByRole("button", { name: /sign in/i }).click()

  await expect(page).not.toHaveURL(/\/sign-in(?:\?|$)/)
  await expectAuthenticatedShell(page)
}

export async function expectAuthenticatedShell(page: Page) {
  const mobile = await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches)
  const navigationToggle = page.getByTestId("workspace-navigation-toggle")
  let navigationWasOpen = false
  if (mobile) {
    // Mobile navigation is an unmounted drawer until opened. Prove that the
    // actual authenticated navigation is keyboard reachable before inspecting it.
    await expect(navigationToggle).toHaveCount(1, { timeout: 30_000 })
    await expect(navigationToggle).toBeVisible()
    navigationWasOpen = (await navigationToggle.getAttribute("aria-expanded")) === "true"
    if (!navigationWasOpen) {
      await navigationToggle.focus()
      await expect(navigationToggle).toBeFocused()
      await navigationToggle.press("Enter")
      await expect(navigationToggle).toHaveAttribute("aria-expanded", "true")
    }
  }
  // While a streamed page is still resolving, its server-rendered shell and the
  // client shell can briefly coexist; wait for exactly one before asserting on it
  // (a strict-mode violation is not retried).
  await expect(page.getByTestId("dashboard-sidebar")).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId("dashboard-sidebar").first()).toBeVisible()
  if (mobile) {
    // Account controls live in the header, outside the modal navigation drawer.
    await page.keyboard.press("Escape")
    await expect(navigationToggle).toHaveAttribute("aria-expanded", "false")
    await expect(page.getByTestId("dashboard-sidebar")).toBeHidden()
    await expect(navigationToggle).toBeFocused()
  }
  const accountMenu = page.getByTestId("workspace-account-menu")
  await expect(accountMenu).toHaveCount(1, { timeout: 30_000 })
  await expect(accountMenu).toBeVisible()
  const accountWasOpen = (await accountMenu.getAttribute("aria-expanded")) === "true"
  // On a fresh sign-in the streamed trigger may be visible before hydration.
  // Only retry opening a closed menu, and still require the account controls.
  await expect(async () => {
    if ((await accountMenu.getAttribute("aria-expanded")) !== "true") {
      // The Next.js development indicator can cover this bottom-left trigger.
      await accountMenu.press("Enter", { timeout: 3_000 })
    }
    await expect(page.getByTestId("workspace-user")).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
  await expect(page.getByTestId("workspace-sign-out")).toBeVisible()
  if (!accountWasOpen) {
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("workspace-user")).toBeHidden()
    await expect(accountMenu).toBeFocused()
  }
  if (navigationWasOpen) {
    await navigationToggle.click()
    await expect(navigationToggle).toHaveAttribute("aria-expanded", "true")
  }
  await expectNoAppError(page)
}

/**
 * Reload and wait for the streamed page to settle on a single shell: right after
 * DOMContentLoaded the Suspense fallback and the streamed content can coexist, so
 * strict test-id locators would see duplicates.
 */
export async function reloadSettled(page: Page) {
  await page.reload({ waitUntil: "domcontentloaded" })
  await expectAuthenticatedShell(page)
}

async function currentModuleView(page: Page, moduleId: string): Promise<Locator> {
  const moduleView = page.getByTestId(`module-view-${moduleId}`)
  // Next.js may briefly render streamed and client shells together.
  await expect(moduleView).toHaveCount(1, { timeout: 30_000 })
  await expect(moduleView).toBeVisible()
  await expect(moduleView).toHaveAttribute("data-hydrated", "true")
  return moduleView
}

export async function gotoModule(page: Page, route: string, moduleId?: string) {
  await page.goto(route)
  await expect(page).not.toHaveURL(/\/sign-in(?:\?|$)/)
  await expectAuthenticatedShell(page)
  if (moduleId) await currentModuleView(page, moduleId)
}

/** Select a module tab and wait until its panel is the active interaction surface. */
export async function selectModuleTab(page: Page, moduleId: string, tabId: string) {
  const moduleView = await currentModuleView(page, moduleId)
  const tab = moduleView.getByTestId(`module-tab-${moduleId}-${tabId}`)
  const panel = moduleView.getByTestId(`module-panel-${moduleId}-${tabId}`)
  // A workspace with one view has no redundant local tab. An already active
  // panel is also the right surface when it contains its own independent tabs.
  if (await panel.isVisible()) {
    await expectModuleTabSurface(page, moduleId, tabId)
    return
  }
  if (!(await tab.isVisible())) {
    const areaTrigger = moduleView.getByTestId(`module-area-${moduleId}`)
    if (await areaTrigger.count()) {
      // Other areas' triggers are unmounted. Read the complete map from the
      // actual task-area picker, choose its area, then use the mounted tab.
      const rawAreas = await areaTrigger.getAttribute("data-tab-areas")
      const areas: unknown = rawAreas ? JSON.parse(rawAreas) : null
      const area = areas != null && typeof areas === "object" && !Array.isArray(areas)
        && tabId in areas ? (areas as Record<string, unknown>)[tabId] : undefined
      if (typeof area !== "string") {
        throw new Error(`Module ${moduleId} has no task area for tab ${tabId}`)
      }
      await chooseSelectOptionByTriggerValue(page, areaTrigger, area)
    } else {
      // Modules with workspace navigation retain canonical links for views
      // outside the current workspace, preserving company and route scope.
      const target = new URL(`/${moduleId}`, page.url())
      const current = new URL(page.url())
      for (const [key, value] of current.searchParams) {
        if (!["tab", "filter", "highlight"].includes(key)) target.searchParams.append(key, value)
      }
      // A module may default to Orders or Inbox.
      target.searchParams.set("tab", tabId)
      await page.goto(target.toString())
      await currentModuleView(page, moduleId)
    }
  }
  if (await tab.isVisible()) {
    await tab.click()
    await expect(tab).toHaveAttribute("aria-selected", "true")
  }
  await expectModuleTabSurface(page, moduleId, tabId)
}

/** Assert the selected workspace's actual interaction surface. */
export async function expectModuleTabSurface(page: Page, moduleId: string, tabId: string) {
  const moduleView = await currentModuleView(page, moduleId)
  const panelId = `module-panel-${moduleId}-${tabId}`
  const panel = moduleView.getByTestId(panelId)
  await expect(panel).toHaveCount(1)
  if (moduleId === "accounting" && tabId === "payment-operations") {
    // The edit launcher lives in the header. The payment controller stays
    // outside ModuleView to retain in-flight operations when tabs change.
    await expect(
      moduleView.getByTestId("module-tab-accounting-payment-operations"),
    ).toHaveAttribute("aria-selected", "true")
    await expect(
      moduleView.locator(`[data-testid^="module-panel-accounting-"]:not([data-testid="${panelId}"]):visible`),
    ).toHaveCount(0)
    await expect(
      panel.getByTestId("module-page-composition-accounting-payment-operations"),
    ).toHaveCount(1)
    const header = moduleView.locator('[data-ui="page-header"]')
    await expect(header.getByRole("button", { name: "Edit page", exact: true })).toBeVisible()
    const operations = page.getByRole("region", { name: "Payment operations", exact: true })
    await expect(moduleView.getByRole("region", { name: "Payment operations", exact: true })).toHaveCount(0)
    await expect(operations).toHaveCount(1)
    await expect(operations).toBeVisible()
    await expect(operations.getByText("Payment accounts", { exact: true })).toBeVisible()
    await expect(operations.getByText("Transactions & reconciliation", { exact: true })).toBeVisible()
    return
  }
  const visiblePanels = moduleView.locator(`[data-testid^="module-panel-${moduleId}-"]:visible`)
  // Nested charts and unrelated workspaces can have their own active panels.
  await expect(visiblePanels).toHaveCount(1)
  await expect(panel).toBeVisible()
}

/** Open an entity tab’s create modal and wait for the form dialog. */
export async function openEntityCreate(
  page: Page,
  route: string,
  moduleId: string,
  tabId: string,
  formId: string,
) {
  // For a module root, land on the requested tab before the task-area picker mounts.
  // Keep explicit deep links and their existing record or company filters intact.
  const target = route === `/${moduleId}` ? `${route}?tab=${encodeURIComponent(tabId)}` : route
  await gotoModule(page, target, moduleId)
  await selectModuleTab(page, moduleId, tabId)
  const createBtn = (await currentModuleView(page, moduleId)).getByTestId(`module-create-${moduleId}-${tabId}`)
  // click scrolls and retries if a streamed render replaces the button.
  await createBtn.click()
  await expectFormModalVisible(page, formId)
}

export async function openAccountingTab(page: Page, tabId: string) {
  await selectModuleTab(page, "accounting", tabId)
  await expectNoAppError(page)
}

/** Click each module tab in order, assert no app error, optionally run per-tab checks. */
export async function assertModuleTabs(
  page: Page,
  moduleId: string,
  tabIds: readonly string[],
  assertTab?: (page: Page, tabId: string) => Promise<void>,
) {
  for (const tabId of tabIds) {
    await selectModuleTab(page, moduleId, tabId)
    await expectNoAppError(page)
    if (assertTab) {
      await assertTab(page, tabId)
    }
  }
}

/** Entity table scoped to the visible tab panel (avoids strict-mode collisions). */
export function activeTabEntityTable(page: Page) {
  return page.locator('[role="tabpanel"]:visible [data-testid="entity-table"]').first()
}

/**
 * Row actions only render once a row is selected. Empty tables offer none.
 */
export async function expectRowActionsOffered(page: Page, actionIds: readonly string[]) {
  const table = activeTabEntityTable(page)
  await expect(table).toBeVisible()
  const firstRow = table.locator('[data-testid^="entity-row-"]').first()
  const hasRow = await firstRow
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(() => true)
    .catch(() => false)
  for (const actionId of actionIds) {
    if (!hasRow) {
      await expect(page.getByTestId(`entity-action-${actionId}`)).toHaveCount(0)
    }
  }
  if (!hasRow) return
  await checkEntityRow(firstRow)
  for (const actionId of actionIds) {
    await expect(page.getByTestId(`entity-action-${actionId}`)).toBeVisible()
  }
}

/** Rows in a custom tab panel table (e.g. accounting InvoiceListView). */
export function activeTabCustomTableRows(page: Page) {
  return page.locator('[role="tabpanel"]:visible table tbody tr')
}

/** Click an exact record in a custom tab table that exposes the canonical row id. */
export async function selectCustomTableRowById(page: Page, id: number | string) {
  const row = page
    .locator('[role="tabpanel"]:visible')
    .getByTestId(`entity-row-${id}`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
}

/** Poll a BFF list query until at least `minRows` are returned. */
export async function waitForBffQueryMinRows(
  page: Page,
  queryPath: string,
  minRows = 1,
  timeoutMs = 30_000,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get(queryPath)
        if (!res.ok()) return 0
        const json = (await res.json()) as { data?: unknown[] }
        return Array.isArray(json.data) ? json.data.length : 0
      },
      { timeout: timeoutMs },
    )
    .toBeGreaterThanOrEqual(minRows)
}

function importJobTableName(row: Record<string, unknown>): string {
  return String(row.tableName ?? row.table_name ?? "").trim().toLowerCase()
}

function importJobStatus(row: Record<string, unknown>): string {
  return String(row.status ?? "").trim().toLowerCase()
}

/** Poll until a rollback-eligible import job exists for `tableName`. */
export async function waitForImportJobRollbackReady(
  page: Page,
  tableName: string,
  timeoutMs = 60_000,
) {
  const normalized = tableName.trim().toLowerCase()
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/import-jobs")
        if (!res.ok()) return false
        const json = (await res.json()) as { data?: Record<string, unknown>[] }
        return (json.data ?? []).some((row) => {
          const status = importJobStatus(row)
          return (
            importJobTableName(row) === normalized &&
            (status === "success" || status === "partial")
          )
        })
      },
      { timeout: timeoutMs },
    )
    .toBe(true)
}

function isSoftDeletedRow(row: Record<string, unknown>): boolean {
  const deleted = row.deletedAt ?? row.deleted_at
  if (deleted == null) return false
  if (typeof deleted === "object" && deleted !== null && "none" in deleted) return false
  return true
}

/** Assert a row no longer appears in a BFF list query (e.g. after soft-delete filtering). */
export async function expectRecordAbsentFromQuery(
  page: Page,
  queryPath: string,
  match: (row: Record<string, unknown>) => boolean,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get(queryPath)
        if (!res.ok()) return false
        const json = (await res.json()) as { data?: Record<string, unknown>[] }
        return (json.data ?? []).find(match) === undefined
      },
      { timeout: 30_000 },
    )
    .toBe(true)
}

/** Assert a row was soft-deleted (`deleted_at` / `deletedAt` set) via BFF query. */
export async function expectRecordSoftDeleted(
  page: Page,
  queryPath: string,
  match: (row: Record<string, unknown>) => boolean,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get(queryPath)
        if (!res.ok()) return false
        const json = (await res.json()) as { data?: Record<string, unknown>[] }
        const row = (json.data ?? []).find(match)
        if (!row) return true
        return isSoftDeletedRow(row)
      },
      { timeout: 30_000 },
    )
    .toBe(true)
}

/** Wait for a workflow/runtime form modal (handles loading overlay). */
export async function expectFormModalVisible(
  page: Page,
  formId: string,
  timeoutMs = 30_000,
) {
  const loading = page.getByTestId(`runtime-form-modal-loading-${formId}`)
  if (await loading.isVisible().catch(() => false)) {
    await expect(loading).toBeHidden({ timeout: timeoutMs })
  }
  await expect(page.getByTestId(`form-modal-${formId}`)).toBeVisible({ timeout: timeoutMs })
}

export async function openSettingsSection(page: Page, sectionId: string) {
  await page.goto("/settings")
  await expect(page).not.toHaveURL(/\/sign-in(?:\?|$)/)
  await expectAuthenticatedShell(page)
  const section = page.getByTestId(`settings-section-${sectionId}`)
  await expect(section).toBeVisible({ timeout: 30_000 })
  await section.click()
  await expectNoAppError(page)
}

/**
 * Close dialog/sheet overlays opened by row clicks (e.g. CRM record chatter or detail
 * inspector). A single row click can stack more than one overlay (e.g. a tab's
 * `recordSheet` plus a chatter dialog opened by the same click), and each only
 * dismisses on its own focused Escape press — so press repeatedly until none remain.
 */
export async function dismissBlockingDialogs(page: Page) {
  const overlay = page.locator(
    '[data-slot="dialog-overlay"][data-open], [data-slot="sheet-overlay"][data-open]',
  )
  if ((await overlay.count()) === 0) return
  await expect
    .poll(
      async () => {
        if ((await overlay.count()) === 0) return true
        await page.keyboard.press("Escape")
        // An edited form asks before closing; this helper's job is to clear the screen.
        const discard = page.getByTestId("discard-changes-confirm")
        if (await discard.isVisible().catch(() => false)) await discard.click()
        return (await overlay.count()) === 0
      },
      { timeout: 15_000 },
    )
    .toBe(true)
}

/** Wait for a BFF list query, then assert seeded fixture text is visible. */
export async function expectSeededText(
  page: Page,
  text: string | RegExp,
  queryPath?: string,
) {
  const textNeedle = typeof text === "string" ? text : text.source
  let sampleRow: unknown

  if (queryPath) {
    // Reducer success and the projection feeding the BFF are asynchronous. A
    // single request races that projection and made this helper report false
    // negatives for otherwise successful creates.
    await expect
      .poll(
        async () => {
          const res = await page.request.get(queryPath)
          if (!res.ok()) return false
          const json = (await res.json()) as { data?: unknown[] }
          if (!Array.isArray(json.data)) return false
          sampleRow = json.data.find((row) => JSON.stringify(row).includes(textNeedle))
          return sampleRow !== undefined
        },
        { timeout: 30_000 },
      )
      .toBe(true)
  }

  try {
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 30_000 })
  } catch (error) {
    // The list query may have been mounted before the reducer committed. Keep
    // the current route/tab, but reload once so its query cache is rebuilt from
    // the already-observed projected row.
    try {
      await reloadSettled(page)
      await expect(page.getByText(text).first()).toBeVisible({ timeout: 30_000 })
      return
    } catch (refreshError) {
      if (sampleRow !== undefined) {
        throw new Error(
          `${String(refreshError)}; API row snapshot: ${JSON.stringify(sampleRow)}`,
          { cause: error instanceof Error ? error : undefined },
        )
      }
      throw refreshError
    }
  }
}

/** Open a tab's create modal, cancel, and expect the form dialog to close. */
export async function openTabAndCancelCreate(
  page: Page,
  moduleId: string,
  tabId: string,
  formId: string,
) {
  await selectModuleTab(page, moduleId, tabId)
  // The tab switch also updates ?tab=, which can re-render the panel; click
  // (unlike scrollIntoViewIfNeeded) re-resolves a replaced element.
  const createBtn = page.getByTestId(`module-create-${moduleId}-${tabId}`)
  await expect(createBtn).toBeVisible()
  await createBtn.click()
  await expect(page.getByTestId(`form-modal-${formId}`)).toBeVisible()
  await page.getByTestId(`form-modal-${formId}`).getByRole("button", { name: /^cancel$/i }).click()
  await expect(page.getByTestId(`form-modal-${formId}`)).toBeHidden()
  await expectNoAppError(page)
}

/** Reveal optional form sections through their visible disclosure controls. */
export async function revealFormSection(field: Locator) {
  for (const section of await field.locator("xpath=ancestor::details").all()) {
    if (await section.getAttribute("open") === null) await section.locator(":scope > summary").click()
  }
}

export async function fillField(scope: Page | Locator, name: string, value: string) {
  const field = scope.getByTestId(`form-field-${name}`)
  await expect(field, `Missing form field "${name}" in the active form`).toHaveCount(1, { timeout: 15_000 })
  await revealFormSection(field)
  // Textarea retains its test id on the native form bridge. User input belongs
  // in the visible editor inside that same panel, including within a dialog.
  if (
    await field.getAttribute("data-slot") === "textarea" &&
    await field.getAttribute("aria-hidden") === "true"
  ) {
    const editor = field.locator("..").locator('[data-slot="rich-text-editor"]')
    await editor.click()
    await editor.fill(value)
    return
  }
  await field.click()
  await field.fill(value)
}

export async function chooseFirstOption(page: Page, name: string) {
  await chooseFirstEnabledOption(page, name)
}

/** Scope to this trigger's popup, including while another popup is animating closed. */
async function openSelectListbox(page: Page, trigger: Locator) {
  await revealFormSection(trigger)
  await expect(trigger).toBeVisible({ timeout: 15_000 })
  let listbox: Locator | undefined
  await expect(async () => {
    // Radix hides role-based triggers from the accessibility tree while open.
    // Read the popup ID before clicking, and reacquire it if the form remounts.
    let contentId = await trigger.getAttribute("aria-controls", { timeout: 1_500 })
    if (await trigger.getAttribute("aria-expanded", { timeout: 1_500 }) !== "true") {
      await trigger.click({ timeout: 3_000 })
    }
    if (!contentId) {
      contentId = await trigger.getAttribute("aria-controls", { timeout: 1_500 })
    }
    if (!contentId) throw new Error("select trigger has no controlled popup")
    const content = `[id=${JSON.stringify(contentId)}]`
    const candidate = page.locator(`${content}[role="listbox"], ${content} [role="listbox"]`)
    await expect(candidate).toBeVisible({ timeout: 1_000 })
    listbox = candidate
  }).toPass({ timeout: 15_000 })
  if (!listbox) throw new Error("select trigger has no visible listbox")
  return listbox
}

async function selectOption(trigger: Locator, listbox: Locator, option: Locator) {
  await option.click({ timeout: 15_000 })
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  await expect(listbox).toBeHidden()
}

/** Pick the first non-disabled select option (skips empty placeholders). */
export async function chooseFirstEnabledOption(page: Page, name: string) {
  const field = page.getByTestId(`form-field-${name}`)
  const listbox = await openSelectListbox(page, field)
  await expect
    .poll(async () => listbox.getByRole("option", { disabled: false }).count(), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0)

  // Runtime select configs may prepend an enabled empty placeholder (`—` or
  // `Select...`) rather than marking it disabled. Radix options do not expose
  // their value as a DOM attribute, so fall back to the accessible label when
  // deciding whether an option is a real value.
  const options = listbox.getByRole("option", { disabled: false })
  const optionCount = await options.count()
  for (let index = 0; index < optionCount; index += 1) {
    const option = options.nth(index)
    const value = (await option.getAttribute("data-value")) ?? (await option.getAttribute("value"))
    const label = (await option.textContent())?.trim() ?? ""
    const isPlaceholderLabel = /^(?:—|-|select(?:\.\.\.)?)$/i.test(label)
    const hasConcreteValue = Boolean(value?.trim() && !value.startsWith("__lumiere_empty__:"))
    if (hasConcreteValue || (label !== "" && !isPlaceholderLabel)) {
      await selectOption(field, listbox, option)
      return
    }
  }

  throw new Error(`no non-empty enabled option available for form field ${name}`)
}

function accountInternalTypeTag(row: Record<string, unknown>): string {
  const v = row.internalType ?? row.internal_type
  if (v != null && typeof v === "object" && "tag" in v) {
    return String((v as { tag: string }).tag).toLowerCase()
  }
  return String(v ?? "").toLowerCase()
}

function accountSelectLabel(row: Record<string, unknown>): string {
  const code = String(row.code ?? "")
  const name = String(row.name ?? "")
  if (code && name) return `${code} — ${name}`
  return name || code || String(row.id ?? "?")
}

/** First chart account matching internal type (e.g. receivable, income). */
export async function fetchAccountSelectLabelByInternalType(
  page: Page,
  internalType: string,
): Promise<string> {
  const res = await page.request.get("/api/query/account-accounts")
  if (!res.ok()) throw new Error(`account-accounts query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Record<string, unknown>[] }
  const want = internalType.toLowerCase()
  let row = (json.data ?? []).find((r) => accountInternalTypeTag(r) === want)
  // Seed fallback when internalType is not projected (legacy field policy)
  if (!row) {
    const codeByType: Record<string, string> = {
      receivable: "1100",
      income: "4000",
      payable: "2000",
      expense: "5000",
    }
    const code = codeByType[want]
    if (code) row = (json.data ?? []).find((r) => String(r.code ?? "") === code)
  }
  if (!row) throw new Error(`no account with internal type ${internalType}`)
  return accountSelectLabel(row)
}

/** Chart account id by code (e.g. seed `5000` COGS, `1400` inventory). */
export async function fetchAccountIdByCode(page: Page, code: string): Promise<number> {
  const res = await page.request.get("/api/query/account-accounts")
  if (!res.ok()) throw new Error(`account-accounts query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: unknown; code?: string }> }
  const row = (json.data ?? []).find((a) => String(a.code ?? "") === code)
  const id = scalarQueryId(row?.id)
  if (id == null) throw new Error(`account not found: ${code}`)
  return id
}

/** Active currency id from the canonical bootstrap catalog. */
export async function fetchCurrencyIdByCode(page: Page, code: string): Promise<number> {
  const res = await page.request.get("/api/bootstrap/currencies")
  if (!res.ok()) throw new Error(`currency catalog query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: unknown; code?: string }> }
  const row = (json.data ?? []).find(
    (currency) => String(currency.code ?? "").toUpperCase() === code.toUpperCase(),
  )
  const id = scalarQueryId(row?.id)
  if (id == null) throw new Error(`active currency not found: ${code}`)
  return id
}

/** Sales invoice journal from seed (INV — Customer Invoices). */
export async function fetchSalesInvoiceJournalLabel(page: Page): Promise<string> {
  const res = await page.request.get("/api/query/account-journals")
  if (!res.ok()) throw new Error(`account-journals query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Record<string, unknown>[] }
  const row =
    (json.data ?? []).find((r) => String(r.code ?? "").toUpperCase() === "INV") ??
    (json.data ?? [])[0]
  if (!row) throw new Error("no account journals in query")
  const code = String(row.code ?? "")
  const name = String(row.name ?? "")
  return code && name ? `${code} — ${name}` : name || code
}

/** Vendor bill journal from seed (BILL — Vendor Bills). */
export async function fetchVendorBillJournalLabel(page: Page): Promise<string> {
  const res = await page.request.get("/api/query/account-journals")
  if (!res.ok()) throw new Error(`account-journals query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Record<string, unknown>[] }
  const row =
    (json.data ?? []).find((r) => String(r.code ?? "").toUpperCase() === "BILL") ??
    (json.data ?? [])[0]
  if (!row) throw new Error("no account journals in query")
  const code = String(row.code ?? "")
  const name = String(row.name ?? "")
  return code && name ? `${code} — ${name}` : name || code
}

function poStateTag(row: Record<string, unknown>): string {
  return scalarQueryString(row.state)
}

function moveTypeTag(value: unknown): string {
  return scalarQueryString(value).toLowerCase()
}

function isVendorBillMoveType(value: unknown): boolean {
  const t = moveTypeTag(value)
  return t.includes("in") && !t.includes("out")
}

function isCustomerInvoiceMoveType(value: unknown): boolean {
  return moveTypeTag(value).includes("out")
}

/** Exact purchase-order id for a unique vendor + origin business key. */
export async function fetchPurchaseOrderIdByExactOrigin(
  page: Page,
  partnerId: number,
  origin: string,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/purchase-orders")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          partnerId?: unknown
          partner_id?: unknown
          origin?: unknown
        }>
      }
      const matches = (json.data ?? []).filter(
        (row) =>
          scalarQueryId(row.partnerId ?? row.partner_id) === partnerId &&
          scalarQueryString(row.origin) === origin,
      )
      if (matches.length > 1) {
        throw new Error(
          `expected one purchase order for partner ${partnerId} and origin ${origin}, found ${matches.length}`,
        )
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(
    `purchase order not found for partner id ${partnerId} and origin ${origin}`,
  )
}

export async function waitForPurchaseOrderState(
  page: Page,
  orderId: number,
  state: string,
): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/purchase-orders", { maxRetries: 2 })
    if (res.ok()) {
      const json = (await res.json()) as { data?: Record<string, unknown>[] }
      const row = (json.data ?? []).find((r) => scalarQueryId(r.id) === orderId)
      if (row && poStateTag(row) === state) return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`purchase order ${orderId} did not reach state ${state}`)
}

/** Draft vendor bill move id owned by one purchase order. */
export async function fetchDraftVendorBillMoveIdForPurchaseOrder(
  page: Page,
  orderId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const ordersRes = await page.request.get("/api/query/purchase-orders")
    if (ordersRes.ok()) {
      const ordersJson = (await ordersRes.json()) as {
        data?: Array<Record<string, unknown>>
      }
      const order = (ordersJson.data ?? []).find(
        (row) => scalarQueryId(row.id) === orderId,
      )
      const rawInvoiceIds = order?.invoiceIds ?? order?.invoice_ids
      const invoiceIds = Array.isArray(rawInvoiceIds)
        ? rawInvoiceIds.flatMap((value) => {
            const id = scalarQueryId(value)
            return id == null ? [] : [id]
          })
        : []
      if (invoiceIds.length > 1) {
        throw new Error(
          `expected one vendor bill owned by purchase order ${orderId}, found ${invoiceIds.length}`,
        )
      }
      const [billId] = invoiceIds
      if (billId != null) {
        const movesRes = await page.request.get("/api/query/account-moves")
        if (movesRes.ok()) {
          const movesJson = (await movesRes.json()) as {
            data?: Array<Record<string, unknown>>
          }
          const bill = (movesJson.data ?? []).find(
            (row) => scalarQueryId(row.id) === billId,
          )
          if (
            bill &&
            isVendorBillMoveType(bill.moveType ?? bill.move_type) &&
            scalarQueryString(bill.state).toLowerCase() === "draft"
          ) {
            return billId
          }
        }
      }
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`draft vendor bill not found for purchase order ${orderId}`)
}

export async function fetchVendorPartnerIdByName(page: Page, name: string): Promise<number> {
  const res = await page.request.get("/api/query/contacts")
  if (!res.ok()) throw new Error(`contacts query failed: ${res.status()}`)
  const json = (await res.json()) as {
    data?: Array<{
      id?: unknown
      name?: string
      displayName?: string
      display_name?: string
      isVendor?: boolean
      is_vendor?: boolean
    }>
  }
  const row = (json.data ?? []).find((c) => {
    const label = String(c.name ?? c.displayName ?? c.display_name ?? "")
    const isVendor = c.isVendor ?? c.is_vendor
    return label.includes(name) && isVendor !== false
  })
  const id = scalarQueryId(row?.id)
  if (id == null) throw new Error(`vendor contact not found: ${name}`)
  return id
}

/** Pick a shared Select or searchable RecordPicker by its exact stored value. */
export async function chooseSelectOptionByValue(
  page: Page,
  name: string,
  value: string | number | bigint,
) {
  await chooseSelectOptionByTriggerValue(page, page.getByTestId(`form-field-${name}`), value)
}

/** Pick a select option by visible label text (Radix Select shows labels, not raw ids). */
export async function chooseSelectOptionByLabel(
  page: Page,
  name: string,
  label: string | RegExp,
  options?: { optionTimeoutMs?: number },
) {
  const optionTimeoutMs = options?.optionTimeoutMs ?? 30_000
  const optionName =
    typeof label === "string"
      ? new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
      : label
  const field = page.getByTestId(`form-field-${name}`)
  const listbox = await openSelectListbox(page, field)
  const option = listbox.getByRole("option", { name: optionName }).first()
  await expect(option).toBeVisible({ timeout: optionTimeoutMs })
  const search = listbox.locator('xpath=ancestor::*[@data-slot="popover-content"][1]').locator('[cmdk-input]')
  if (await search.isVisible()) await search.fill((await option.innerText()).trim())
  await selectOption(field, listbox, option)
}

/** Pick a shared Select option by its value (`SelectItem` mirrors it as `data-value`). */
export async function chooseSelectOptionByTriggerValue(
  page: Page,
  trigger: Locator,
  value: string | number | bigint,
) {
  const listbox = await openSelectListbox(page, trigger)
  const storedValue = String(value)
  let option = listbox.locator(`[role="option"][data-value=${JSON.stringify(storedValue)}]`)
  const search = listbox.locator('xpath=ancestor::*[@data-slot="popover-content"][1]').locator('[cmdk-input]')
  if (await search.isVisible()) await search.fill(`#${storedValue}`)
  // Retain compatibility with the older native-select markup.
  if (await option.count() === 0) {
    const label = await trigger.locator('xpath=following-sibling::select[@aria-hidden="true"][1]/option')
      .evaluateAll((options, expected) => options.find((item) => (item as HTMLOptionElement).value === expected)?.textContent?.trim() ?? "", storedValue)
    if (label) option = listbox.getByRole("option", { name: label, exact: true })
  }
  await expect(option).toHaveCount(1, { timeout: 30_000 })
  await expect(option).toBeEnabled()
  await selectOption(trigger, listbox, option)
}

/** Pick the first real option of a shared Select located by its trigger. */
export async function chooseFirstSelectOptionByTrigger(page: Page, trigger: Locator) {
  const listbox = await openSelectListbox(page, trigger)
  const option = listbox.getByRole("option", { disabled: false }).first()
  await expect(option).toBeVisible({ timeout: 30_000 })
  await selectOption(trigger, listbox, option)
}

export async function submitForm(page: Page, formId: string) {
  const modal = page.getByTestId(`form-modal-${formId}`)
  await page.getByTestId(`form-submit-${formId}`).click()
  try {
    await expect(modal).toBeHidden({ timeout: 15_000 })
  } catch {
    const fieldErrors = await modal.locator(".text-destructive, [role='alert']").allTextContents()
    const toastErrors = await page.locator('[role="status"], [data-sonner-toast]').allTextContents().catch(() => [] as string[])
    const detail = [...fieldErrors, ...toastErrors].filter(Boolean).join("; ")
    throw new Error(
      `Form "${formId}" did not close after submit${detail ? `: ${detail}` : ""}`,
    )
  }
  await expectNoAppError(page)
}

/** `YYYY-MM-DD` for date fields (DatePicker accepts it typed or filled). */
export function isoDate(daysFromNow = 0) {
  const d = new Date()
  d.setDate(d.getDate() + daysFromNow)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

/** `YYYY-MM-DDTHH:mm` for datetime fields (filled into the DateTimePicker date input). */
export function isoDateTimeLocal(y: number, month: number, day: number, hour = 0, minute = 0) {
  const mm = String(month).padStart(2, "0")
  const dd = String(day).padStart(2, "0")
  const hh = String(hour).padStart(2, "0")
  const min = String(minute).padStart(2, "0")
  return `${y}-${mm}-${dd}T${hh}:${min}`
}

export async function installPostHogResetProbe(page: Page) {
  let resetSeen = false

  await page.exposeFunction("__lumiereNotifyPostHogReset", () => {
    resetSeen = true
  })
  await page.addInitScript(() => {
    window.addEventListener("lumiere:posthog-reset", () => {
      void (window as unknown as { __lumiereNotifyPostHogReset?: () => void }).__lumiereNotifyPostHogReset?.()
    })
  })

  return {
    wasReset: () => resetSeen,
  }
}

function entityRowCheckbox(row: Locator) {
  return row.getByTestId(/^entity-select-row-/)
}

async function checkEntityRow(row: Locator) {
  // A click on a cell can disclose its text, open a link, or open the record.
  const checkbox = entityRowCheckbox(row)
  await expect(checkbox).toBeVisible()
  await checkbox.setChecked(true)
  await expect(checkbox).toBeChecked()
}

/** Select the entity table row whose text includes `text` for toolbar actions. */
export async function selectEntityRowByText(page: Page, text: string | RegExp) {
  await dismissBlockingDialogs(page)
  const row = activeTabEntityTable(page).locator("tbody tr").filter({ hasText: text }).first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await checkEntityRow(row)
}

/** Select only the entity table row with the exact id for toolbar actions. */
export async function selectEntityRowById(page: Page, id: number | string) {
  await dismissBlockingDialogs(page)
  const table = activeTabEntityTable(page)
  const row = table.getByTestId(`entity-row-${id}`)
  await expect(row).toBeVisible({ timeout: 30_000 })

  const selection = table.getByTestId("entity-selection-actions")
  const soleSelection = selection.getByText("1 selected", { exact: true })
  const clearSelection = selection.getByTestId("entity-selection-clear")
  if (await clearSelection.isVisible() &&
      !(await soleSelection.isVisible() && await entityRowCheckbox(row).isChecked())) {
    // The notification stack can cover the button while a mutation settles.
    await clearSelection.press("Enter", { timeout: 10_000 })
  }
  await checkEntityRow(row)
  if (await selection.isVisible()) await expect(soleSelection).toBeVisible()
}

/** Select the exact row and wait for its action; refreshes may replace the selection. */
export async function selectEntityRowForAction(page: Page, id: number | string, actionTestId: string) {
  const table = activeTabEntityTable(page)
  const action = page.getByTestId(actionTestId)
  // Retry read-only selection, never the mutation triggered by the caller.
  await expect(async () => {
    await selectEntityRowById(page, id)
    await expect(table.getByTestId("entity-selection-actions")).toContainText("1 selected", { timeout: 2_000 })
    await expect(action).toBeEnabled({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

/** Order rows open the order page; its status actions live in a dialog on the list toolbar. */
export async function openManufacturingOrderActions(page: Page, moId: number | string) {
  await selectEntityRowForAction(page, moId, "entity-action-order-actions")
  await page.getByTestId("entity-action-order-actions").click()
  await expect(page.getByTestId(`form-modal-manufacturing-order-row-${moId}`)).toBeVisible()
}

/** Open CRM opportunities as a list; the tab shows the board by default. */
export async function selectOpportunitiesList(page: Page) {
  await selectModuleTab(page, "crm", "opportunities")
  const list = page.getByTestId("module-panel-crm-opportunities").getByRole("button", { name: "List", exact: true })
  await list.click()
  await expect(list).toHaveAttribute("aria-pressed", "true")
}

/** Wait until a selection-gated entity action is enabled (proves row context is applied). */
export async function waitForEntityActionEnabled(page: Page, actionTestId: string) {
  await expect(page.getByTestId(actionTestId)).toBeEnabled({ timeout: 30_000 })
}

/** Open a sale order's own page and wait for its header. */
export async function openSaleOrderPage(page: Page, orderId: number | string) {
  await page.goto(`/sales/orders/${orderId}`)
  await expect(page.getByTestId("sale-order-title").first()).toBeVisible({ timeout: 30_000 })
}

/** Start "Create invoice" from a sale order's page and wait for its form. */
export async function openCreateInvoiceFromOrder(page: Page, orderId: number | string) {
  await openSaleOrderPage(page, orderId)
  const action = page.getByTestId("sale-order-page").getByRole("button", { name: /^Create invoice/ }).first()
  await expect(action).toBeEnabled({ timeout: 30_000 })
  await action.click()
  await expect(page.getByTestId("form-modal-create-invoice-from-sale-order")).toBeVisible({ timeout: 15_000 })
}

/** Confirm the table's confirmation dialog, shown after clicking a confirm-gated row action. */
export async function acceptEntityActionConfirm(page: Page) {
  const dialog = page.getByTestId("entity-action-confirm")
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog).toBeHidden()
}

/** Click a toolbar action and wait for the matching reducer HTTP call. */
export async function clickEntityActionAndWaitForReducer(
  page: Page,
  actionTestId: string,
  reducerName: StdbBffReducerKey | `erp.${string}`,
  options?: { timeoutMs?: number },
) {
  await waitForEntityActionEnabled(page, actionTestId)
  const timeout = options?.timeoutMs ?? 30_000
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, reducerName) && r.ok(),
      { timeout },
    ),
    page.getByTestId(actionTestId).click(),
  ])
  expect(res.ok()).toBe(true)
}

/** First organization id for the authenticated session (dev seed org). */
export async function fetchSessionOrganizationId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/user-organization")
  if (!res.ok()) {
    throw new Error(`user-organization query failed: ${res.status()}`)
  }
  const json = (await res.json()) as {
    data?: Array<{
      organizationId?: number | string
      organization_id?: number | string
      isDefault?: boolean
      is_default?: boolean
    }>
  }
  const row = json.data?.find((membership) => membership.isDefault ?? membership.is_default) ?? json.data?.[0]
  const id = row?.organizationId ?? row?.organization_id
  if (id == null) throw new Error("no organization in session")
  return Number(id)
}

/** Authenticated fixture-only positional call through the explicit compatibility route. */
export async function callReducerBff(
  page: Page,
  reducer: string,
  args: unknown[],
) {
  const result = await callReducerBffResult(page, reducer, args)
  if (!result.ok) {
    throw new Error(result.error ?? `Reducer ${reducer} failed (${result.status})`)
  }
}

/** Same as {@link callReducerBff} but returns status/body without throwing. */
export async function callReducerBffResult(
  page: Page,
  reducer: string,
  args: unknown[],
): Promise<{ ok: boolean; status: number; error?: string }> {
  const encodedArgs = encodeReducerCallArgs(reducer, args)
  const res = await page.request.post(`/api/compat/reducer/${reducer}`, {
    data: JSON.parse(stringifyReducerCallBody(encodedArgs)),
    headers: { "Content-Type": "application/json" },
  })
  if (res.ok()) {
    return { ok: true, status: res.status() }
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string }
  const error = json.error ?? (await res.text().catch(() => ""))
  return { ok: false, status: res.status(), error: error || undefined }
}

/** Trusted fixture-only reducer call using the database-owner token. */
export async function callReducerOwner(reducer: string, args: unknown[]): Promise<void> {
  const host = (process.env.E2E_STDB_HOST ?? process.env.STDB_HOST ?? "http://127.0.0.1:3000")
    .replace(/\/$/, "")
  const moduleName = process.env.STDB_MODULE?.trim()
  const token = process.env.STDB_SERVER_TOKEN?.trim()
  if (!moduleName || !token) {
    throw new Error(`trusted fixture call ${reducer} requires STDB_MODULE and STDB_SERVER_TOKEN`)
  }
  const encodedArgs = encodeReducerCallArgs(reducer, args)
  const response = await fetch(`${host}/v1/database/${moduleName}/call/${reducer}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: stringifyReducerCallBody(encodedArgs),
  })
  if (!response.ok) {
    throw new Error(`trusted fixture reducer ${reducer} failed (${response.status}): ${await response.text()}`)
  }
}

async function expectReducerHttpResponseOk(
  reducer: string,
  res: import("@playwright/test").Response,
): Promise<void> {
  if (res.ok()) return
  const json = (await res.json().catch(() => ({}))) as { error?: string }
  const detail = json.error ?? (await res.text().catch(() => ""))
  throw new Error(`Reducer ${reducer} failed (${res.status()}): ${detail}`)
}

/** Assert Casbin/module permission denial (403 or error body with Permission denied). */
export async function expectReducerPermissionDenied(
  page: Page,
  reducer: string,
  args: unknown[],
) {
  const result = await callReducerBffResult(page, reducer, args)
  expect(result.ok).toBe(false)
  const detail = result.error ?? ""
  const denied =
    result.status === 403 ||
    /permission denied/i.test(detail)
  expect(denied, `expected permission denial for ${reducer}, got ${result.status}: ${detail}`).toBe(
    true,
  )
}

/** Resolve seeded product id by display name via BFF query. */
export async function fetchProductIdByName(page: Page, name: string): Promise<number> {
  const res = await page.request.get("/api/query/products")
  if (!res.ok()) throw new Error(`products query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: number | string; name?: string; displayName?: string }> }
  const row = json.data?.find(
    (p) => p.name === name || p.displayName === name,
  )
  if (row?.id == null) throw new Error(`product not found: ${name}`)
  return Number(row.id)
}

/** Lowest-sequence opportunity stage id from seed data. */
export async function fetchFirstOpportunityStageId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/opportunity-stages")
  if (!res.ok()) throw new Error(`opportunity-stages query failed: ${res.status()}`)
  const json = (await res.json()) as {
    data?: Array<{ id?: number | string; sequence?: number | string }>
  }
  const rows = json.data ?? []
  if (rows.length === 0) throw new Error("no opportunity stages in seed data")
  const sorted = [...rows].sort(
    (a, b) => Number(a.sequence ?? 0) - Number(b.sequence ?? 0),
  )
  const id = sorted[0]?.id
  if (id == null) throw new Error("opportunity stage row missing id")
  return Number(id)
}

/** Product category id by name (BFF `/api/query/product-categories`). */
export async function fetchProductCategoryIdByName(page: Page, name: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/product-categories")
    if (res.ok()) {
      const json = (await res.json()) as { data?: Array<{ id?: unknown; name?: string }> }
      const row = (json.data ?? []).find((r) => String(r.name ?? "") === name)
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`product category not found in query: ${name}`)
}

/** Canonical pair order for duplicate-contact test ids (`contactIdA` < `contactIdB`). */
export function canonicalContactPairIds(idA: number, idB: number): [number, number] {
  return idA < idB ? [idA, idB] : [idB, idA]
}

function contactQueryEmail(row: Record<string, unknown>): string {
  return String(row.email ?? row.emailFrom ?? row.email_from ?? "")
    .trim()
    .toLowerCase()
}

function isActiveContactRow(row: Record<string, unknown>): boolean {
  const deleted = row.deletedAt ?? row.deleted_at
  const mergeTarget = row.mergeTargetId ?? row.merge_target_id
  return deleted == null && mergeTarget == null
}

/** Active contact ids sharing an email (sorted ascending). Polls until `minCount` matches. */
export async function fetchContactIdsByEmail(
  page: Page,
  email: string,
  minCount = 1,
): Promise<number[]> {
  const normalized = email.trim().toLowerCase()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/contacts")
    if (res.ok()) {
      const json = (await res.json()) as { data?: Record<string, unknown>[] }
      const ids = (json.data ?? [])
        .filter(
          (row) => contactQueryEmail(row) === normalized && isActiveContactRow(row),
        )
        .map((row) => scalarQueryId(row.id))
        .filter((id): id is number => id != null)
        .sort((a, b) => a - b)
      if (ids.length >= minCount) return ids
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`expected at least ${minCount} active contact(s) with email ${email}`)
}

/** Active contact id by exact display name. */
export async function fetchContactIdByName(page: Page, name: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/contacts")
    if (res.ok()) {
      const json = (await res.json()) as { data?: Record<string, unknown>[] }
      const row = (json.data ?? []).find((contact) => {
        const rowName = String(contact.name ?? contact.displayName ?? contact.display_name ?? "")
        return rowName === name && isActiveContactRow(contact)
      })
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`active contact not found: ${name}`)
}

/** Poll until `sourceId` is soft-merged into `targetId`. */
export async function waitForContactMergedInto(
  page: Page,
  sourceId: number,
  targetId: number,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/contacts")
        if (!res.ok()) return false
        const json = (await res.json()) as { data?: Record<string, unknown>[] }
        const source = (json.data ?? []).find((row) => scalarQueryId(row.id) === sourceId)
        if (!source) return true
        const mergeTarget = scalarQueryId(source.mergeTargetId ?? source.merge_target_id)
        return mergeTarget === targetId
      },
      { timeout: 30_000 },
    )
    .toBe(true)
}

/** Lead id whose name or contactName matches (BFF `/api/query/leads`). */
export async function fetchLeadIdByName(page: Page, name: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/leads")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: number | string; name?: string; contactName?: string; state?: string }>
      }
      const row = json.data?.find(
        (l) => l.name === name || l.contactName === name,
      )
      if (row?.id != null) return Number(row.id)
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`lead not found in query: ${name}`)
}

/** Opportunity id whose name matches (BFF `/api/query/opportunities`). */
export async function fetchOpportunityIdByName(page: Page, name: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/opportunities")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: number | string; name?: string }>
      }
      const row = json.data?.find((o) => o.name === name)
      if (row?.id != null) return Number(row.id)
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`opportunity not found in query: ${name}`)
}

/** First pricelist id from seed data, or `0` when none exist (legacy DBs). */
export async function fetchFirstPricelistId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/pricelists")
  if (!res.ok()) throw new Error(`pricelists query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: number | string }> }
  const row = json.data?.[0]
  if (row?.id == null) return 0
  return Number(row.id)
}

/** First warehouse id from seed data. */
export async function fetchFirstWarehouseId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/warehouses")
  if (!res.ok()) throw new Error(`warehouses query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: number | string }> }
  const row = json.data?.[0]
  if (row?.id == null) throw new Error("no warehouses in seed data")
  return Number(row.id)
}

/** First UoM id from seed data (for BFF reducer line params). */
export async function fetchFirstUomId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/uoms")
  if (!res.ok()) throw new Error(`uoms query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: number | string }> }
  const row = json.data?.[0]
  if (row?.id == null) throw new Error("no uoms in seed data")
  return Number(row.id)
}

/** Normalize id/scalar fields from BFF query rows (handles SATS `some` wrappers). */
export function scalarQueryId(value: unknown): number | null {
  if (value == null) return null
  if (typeof value === "number") return value
  if (typeof value === "string" && value.trim() !== "") return Number(value)
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if ("some" in obj) return scalarQueryId(obj.some)
    if ("none" in obj) return null
  }
  return null
}

export function scalarQueryString(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "bigint") return String(value)
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if ("some" in obj) return scalarQueryString(obj.some)
    if ("tag" in obj && typeof obj.tag === "string") return obj.tag
    const keys = Object.keys(obj)
    if (keys.length === 1) {
      const key = keys[0]
      const payload = obj[key]
      if (Array.isArray(payload) && payload.length === 0) {
        return key.charAt(0).toUpperCase() + key.slice(1)
      }
      if (
        payload !== null &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        Object.keys(payload as object).length === 0
      ) {
        return key.charAt(0).toUpperCase() + key.slice(1)
      }
    }
  }
  return String(value)
}

/** Sale order id linked to one CRM opportunity by the canonical relation. */
export async function fetchSaleOrderIdByOpportunityId(
  page: Page,
  opportunityId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  let lastError = `sale order not found for opportunity: ${opportunityId}`
  while (Date.now() < deadline) {
    const soRes = await page.request.get("/api/query/sale-orders")
    if (soRes.ok()) {
      const soJson = (await soRes.json()) as {
        data?: Array<{
          id?: number | string
          partnerId?: unknown
          partner_id?: unknown
          opportunityId?: unknown
          opportunity_id?: unknown
          state?: unknown
        }>
      }

      const byOpportunity = (soJson.data ?? []).filter(
        (order) => scalarQueryId(order.opportunityId ?? order.opportunity_id) === opportunityId,
      )
      if (byOpportunity.length > 1) {
        throw new Error(
          `expected one sale order for opportunity ${opportunityId}, found ${byOpportunity.length}`,
        )
      }
      if (byOpportunity.length === 1) {
        const orderId = scalarQueryId(byOpportunity[0]?.id)
        if (orderId != null) return orderId
      }
      lastError = `sale order not found for opportunity: ${opportunityId}`
    } else {
      lastError = `sale-orders query failed: ${soRes.status()}`
    }
    await page.waitForTimeout(250)
  }
  throw new Error(lastError)
}

/** Label shown in sale order select options (reference, else `SO {id}`). */
export async function fetchOnlyPurchaseOrderLineId(
  page: Page,
  orderId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/purchase-order-lines")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; orderId?: unknown; order_id?: unknown }>
      }
      const matches = (json.data ?? []).filter(
        (row) => scalarQueryId(row.orderId ?? row.order_id) === orderId,
      )
      if (matches.length > 1) {
        throw new Error(
          `expected one purchase order line for order ${orderId}, found ${matches.length}`,
        )
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`no purchase order line found for order ${orderId}`)
}

export async function fetchPurchaseOrderSelectLabel(
  page: Page,
  orderId: number,
): Promise<string> {
  const res = await page.request.get("/api/query/purchase-orders")
  if (!res.ok()) throw new Error(`purchase-orders query failed: ${res.status()}`)
  const json = (await res.json()) as {
    data?: Array<{ id?: unknown; name?: string; origin?: string }>
  }
  const order = (json.data ?? []).find((row) => scalarQueryId(row.id) === orderId)
  if (!order) throw new Error(`purchase order ${orderId} not found in query`)
  const ref = String(order.name ?? order.origin ?? "").trim()
  return ref || `PO ${orderId}`
}

export async function fetchSaleOrderSelectLabel(
  page: Page,
  orderId: number,
): Promise<string> {
  const res = await page.request.get("/api/query/sale-orders")
  if (!res.ok()) throw new Error(`sale-orders query failed: ${res.status()}`)
  const json = (await res.json()) as {
    data?: Array<{
      id?: number | string
      reference?: string
      clientOrderRef?: string
      origin?: string
    }>
  }
  const order = (json.data ?? []).find((row) => scalarQueryId(row.id) === orderId)
  if (!order) throw new Error(`sale order ${orderId} not found in query`)
  const ref = String(order.reference ?? order.clientOrderRef ?? order.origin ?? "").trim()
  return ref || `SO ${orderId}`
}

/** Poll until a draft sale order is visible in the sale-orders query. */
export async function waitForSaleOrderDraftInQuery(page: Page, orderId: number) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/sale-orders")
        if (!res.ok()) return false
        const json = (await res.json()) as {
          data?: Array<{ id?: unknown; state?: unknown }>
        }
        const row = (json.data ?? []).find((o) => scalarQueryId(o.id) === orderId)
        if (!row) return false
        return scalarQueryString(row.state).toLowerCase() === "draft"
      },
      { timeout: 30_000 },
    )
    .toBe(true)
}

/** Poll until an opportunity line exists for the opportunity with a product quantity > 0. */
export async function waitForOpportunityLineExists(page: Page, opportunityId: number) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/opportunity-lines")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          opportunityId?: unknown
          opportunity_id?: unknown
          productId?: unknown
          product_id?: unknown
          quantity?: unknown
        }>
      }
      const hasLine = (json.data ?? []).some((line) => {
        const lineOppId = scalarQueryId(line.opportunityId ?? line.opportunity_id)
        if (lineOppId !== opportunityId) return false
        const productId = scalarQueryId(line.productId ?? line.product_id)
        const qty = Number(line.quantity ?? 0)
        return productId != null && qty > 0
      })
      if (hasLine) return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`opportunity ${opportunityId} has no product line in query`)
}

function isSaleOrderProductLine(line: {
  displayType?: unknown
  display_type?: unknown
}): boolean {
  const dt = line.displayType ?? line.display_type
  if (dt == null) return true
  if (typeof dt === "object" && !Array.isArray(dt) && "none" in (dt as object)) return true
  return false
}

/** Poll until a sale order line exists for the order with a product quantity > 0. */
export async function waitForSaleOrderLineExists(page: Page, orderId: number) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/sale-order-lines")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          orderId?: unknown
          order_id?: unknown
          productId?: unknown
          product_id?: unknown
          productUomQty?: unknown
          product_uom_qty?: unknown
          displayType?: unknown
          display_type?: unknown
        }>
      }
      const hasLine = (json.data ?? []).some((line) => {
        const lineOrderId = scalarQueryId(line.orderId ?? line.order_id)
        if (lineOrderId !== orderId) return false
        if (!isSaleOrderProductLine(line)) return false
        const productId = scalarQueryId(line.productId ?? line.product_id)
        const qty = Number(line.productUomQty ?? line.product_uom_qty ?? 0)
        return productId != null && qty > 0
      })
      if (hasLine) return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`sale order ${orderId} has no product line in query`)
}

/** Poll until sale order state reflects confirmation (Sale / sale). */
export async function waitForSaleOrderConfirmed(page: Page, orderId: number) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/sale-orders")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; state?: unknown }>
      }
      const order = (json.data ?? []).find((row) => scalarQueryId(row.id) === orderId)
      const state = scalarQueryString(order?.state).toLowerCase()
      if (state === "sale" || state.includes("sale")) return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`sale order ${orderId} was not confirmed`)
}

/** Poll until confirmed sale order lines expose qty_to_invoice > 0 (post-confirm reducer sync). */
export async function waitForSaleOrderBillableLines(page: Page, orderId: number) {
  const deadline = Date.now() + 30_000
  let sawLine = false
  let projectionMissingQty = false
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/sale-order-lines")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          orderId?: unknown
          order_id?: unknown
          qtyToInvoice?: unknown
          qty_to_invoice?: unknown
          displayType?: unknown
          display_type?: unknown
        }>
      }
      const orderLines = (json.data ?? []).filter(
        (line) => scalarQueryId(line.orderId ?? line.order_id) === orderId,
      )
      if (orderLines.length > 0) {
        sawLine = true
        const hasQtyField = orderLines.some(
          (line) => line.qtyToInvoice != null || line.qty_to_invoice != null,
        )
        if (!hasQtyField) projectionMissingQty = true
      }
      const billable = orderLines.some((line) => {
        if (!isSaleOrderProductLine(line)) return false
        const qty = Number(line.qtyToInvoice ?? line.qty_to_invoice ?? 0)
        return qty > 0
      })
      if (billable) return
    }
    await page.waitForTimeout(250)
  }
  if (projectionMissingQty) {
    throw new Error(
      `sale order ${orderId} lines are missing qtyToInvoice in /api/query/sale-order-lines projection`,
    )
  }
  if (!sawLine) {
    throw new Error(`sale order ${orderId} has no lines in query after confirm`)
  }
  throw new Error(`sale order ${orderId} has no billable lines after confirm`)
}

/** Poll until an outgoing picking exists for the sale order (post-confirm auto-create). */
export async function fetchFulfillmentPickingIdBySaleOrderId(
  page: Page,
  saleOrderId: number,
): Promise<number> {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const orderRes = await page.request.get("/api/query/sale-orders")
    if (orderRes.ok()) {
      const orderJson = (await orderRes.json()) as {
        data?: Array<{ id?: unknown; pickingIds?: unknown; picking_ids?: unknown }>
      }
      const order = (orderJson.data ?? []).find((row) => scalarQueryId(row.id) === saleOrderId)
      const pickingIdsRaw = order?.pickingIds ?? order?.picking_ids
      if (Array.isArray(pickingIdsRaw) && pickingIdsRaw.length > 0) {
        const id = scalarQueryId(pickingIdsRaw[0])
        if (id != null) return id
      }
    }

    const res = await page.request.get("/api/query/stock-pickings")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          saleId?: unknown
          sale_id?: unknown
          isReturn?: unknown
          is_return?: unknown
          pickingCode?: unknown
          picking_code?: unknown
        }>
      }
      const picking = (json.data ?? []).find((row) => {
        const saleId = scalarQueryId(row.saleId ?? row.sale_id)
        const isReturn = row.isReturn ?? row.is_return
        if (saleId === saleOrderId && !isReturn) return true
        const code = String(row.pickingCode ?? row.picking_code ?? "").toLowerCase()
        return code === "outgoing" && saleId === saleOrderId
      })
      const id = scalarQueryId(picking?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`no outgoing picking found for sale order ${saleOrderId}`)
}

/** Poll until sale order lines show qty_delivered > 0 after picking validate. */
export async function waitForSaleOrderLineQtyDelivered(
  page: Page,
  orderId: number,
  minQty = 0.01,
) {
  const deadline = Date.now() + 45_000
  let sawLine = false
  let projectionMissingQty = false
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/sale-order-lines")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          orderId?: unknown
          order_id?: unknown
          qtyDelivered?: unknown
          qty_delivered?: unknown
          displayType?: unknown
          display_type?: unknown
        }>
      }
      const orderLines = (json.data ?? []).filter(
        (line) => scalarQueryId(line.orderId ?? line.order_id) === orderId,
      )
      if (orderLines.length > 0) {
        sawLine = true
        const hasQtyField = orderLines.some(
          (line) => line.qtyDelivered != null || line.qty_delivered != null,
        )
        if (!hasQtyField) projectionMissingQty = true
      }
      const delivered = orderLines.some((line) => {
        if (!isSaleOrderProductLine(line)) return false
        const qty = Number(line.qtyDelivered ?? line.qty_delivered ?? 0)
        return qty >= minQty
      })
      if (delivered) return
    }
    await page.waitForTimeout(250)
  }
  if (projectionMissingQty) {
    throw new Error(
      `sale order ${orderId} lines are missing qtyDelivered in /api/query/sale-order-lines projection`,
    )
  }
  if (!sawLine) {
    throw new Error(`sale order ${orderId} has no lines in query after picking validate`)
  }
  throw new Error(`sale order ${orderId} has no qty_delivered after picking validate`)
}

/** Poll until a fiscal year row with the given name appears in the BFF query. */
export async function fetchFiscalYearIdByName(page: Page, name: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/fiscal-years")
    if (res.ok()) {
      const json = (await res.json()) as { data?: Array<{ id?: unknown; name?: string }> }
      const row = (json.data ?? []).find((fy) => String(fy.name ?? "") === name)
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`fiscal year not found in query: ${name}`)
}

/** Poll until a proposal row with the given title appears in the BFF query. */
export async function fetchProposalIdByTitle(page: Page, title: string): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/proposals")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; title?: string }>
      }
      const matches = (json.data ?? []).filter((row) => String(row.title ?? "") === title)
      if (matches.length > 1) {
        throw new Error(`expected one proposal titled ${title}, found ${matches.length}`)
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`proposal not found in query: ${title}`)
}

function paymentStateFromQuery(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return value
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if ("tag" in obj) return String(obj.tag)
  }
  return String(value)
}

/** Partner, amount, and currency for an account move (invoice/bill). */
export async function fetchInvoiceMoveDetails(
  page: Page,
  moveId: number,
): Promise<{ partnerId: number; amountTotal: number; currencyId: number }> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/account-moves")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          partnerId?: unknown
          partner_id?: unknown
          amountTotal?: unknown
          amount_total?: unknown
          amountResidual?: unknown
          amount_residual?: unknown
          currencyId?: unknown
          currency_id?: unknown
        }>
      }
      const row = (json.data ?? []).find((m) => scalarQueryId(m.id) === moveId)
      if (row) {
        const partnerId = scalarQueryId(row.partnerId ?? row.partner_id)
        const currencyId = scalarQueryId(row.currencyId ?? row.currency_id)
        const amountTotal = Number(
          row.amountTotal ??
            row.amount_total ??
            row.amountResidual ??
            row.amount_residual ??
            0,
        )
        if (partnerId != null && currencyId != null && amountTotal > 0) {
          return { partnerId, amountTotal, currencyId }
        }
      }
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`invoice move ${moveId} not found or incomplete in query`)
}

/** Exact account-payment id for a stable partner + reference business key. */
export async function fetchPaymentIdByExactReference(
  page: Page,
  partnerId: number,
  reference: string,
  options?: { state?: string },
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/account-payments")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          partnerId?: unknown
          partner_id?: unknown
          ref?: unknown
          ref_?: unknown
          state?: unknown
        }>
      }
      const matches = (json.data ?? []).filter((p) => {
        if (scalarQueryId(p.partnerId ?? p.partner_id) !== partnerId) return false
        if (scalarQueryString(p.ref ?? p.ref_) !== reference) return false
        if (options?.state) {
          return paymentStateFromQuery(p.state) === options.state
        }
        return true
      })
      if (matches.length > 1) {
        throw new Error(
          `expected one payment for partner ${partnerId} and reference ${reference}, found ${matches.length}`,
        )
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`payment not found for partner ${partnerId} and reference ${reference}`)
}

/** Poll until payment state is Paid (after post_payment). */
export async function waitForPaymentPosted(page: Page, paymentId: number) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/account-payments")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; state?: unknown }>
      }
      const payment = (json.data ?? []).find((p) => scalarQueryId(p.id) === paymentId)
      if (payment && paymentStateFromQuery(payment.state) === "Paid") return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`payment ${paymentId} was not posted`)
}

/** Draft customer invoice move id owned by one sale order. */
export async function fetchDraftInvoiceMoveIdForSaleOrder(
  page: Page,
  orderId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/account-moves")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: number | string
          state?: string
          moveType?: string
          saleOrderId?: unknown
          sale_order_id?: unknown
        }>
      }
      const matches = (json.data ?? []).filter((m) => {
        const isDraft = scalarQueryString(m.state).toLowerCase() === "draft"
        return (
          isCustomerInvoiceMoveType(m.moveType) &&
          isDraft &&
          scalarQueryId(m.saleOrderId ?? m.sale_order_id) === orderId
        )
      })
      if (matches.length > 1) {
        throw new Error(
          `expected one draft invoice owned by sale order ${orderId}, found ${matches.length}`,
        )
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`draft invoice not found for sale order ${orderId}`)
}

function unwrapQueryOptionValue(value: unknown): unknown {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return value
  const obj = value as Record<string, unknown>
  if ("none" in obj) return null
  if ("some" in obj) return obj.some
  return value
}

function metadataReversedEntryId(metadata: unknown): number | null {
  const unwrapped = unwrapQueryOptionValue(metadata)
  if (unwrapped == null) return null
  const raw =
    typeof unwrapped === "string"
      ? unwrapped
      : typeof unwrapped === "object"
        ? JSON.stringify(unwrapped)
        : String(unwrapped)
  try {
    const parsed = JSON.parse(raw) as { reversed_entry_id?: unknown; reversedEntryId?: unknown }
    const id = Number(parsed.reversed_entry_id ?? parsed.reversedEntryId)
    return Number.isFinite(id) ? id : null
  } catch {
    return null
  }
}

/** Draft OutRefund move id linked to a posted source invoice via metadata.reversed_entry_id. */
export async function fetchDraftCreditNoteMoveIdForInvoice(
  page: Page,
  sourceInvoiceId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/account-moves")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: number | string
          state?: unknown
          moveType?: unknown
          metadata?: unknown
        }>
      }
      const match = (json.data ?? []).find((m) => {
        const isDraft = scalarQueryString(m.state).toLowerCase() === "draft"
        const isRefund = moveTypeTag(m.moveType).includes("refund")
        return (
          isDraft &&
          isRefund &&
          metadataReversedEntryId(m.metadata) === sourceInvoiceId
        )
      })
      const id = scalarQueryId(match?.id)
      if (id != null) return id

    }
    await page.waitForTimeout(250)
  }
  throw new Error(
    `draft credit note with exact reversed-entry relation not found for invoice: ${sourceInvoiceId}`,
  )
}

/** Post a draft customer credit note (OutRefund) via BFF `post_invoice`. */
export async function postDraftCreditNoteMove(page: Page, creditNoteId: number): Promise<void> {
  const organizationId = await fetchSessionOrganizationId(page)
  const cogsAccountId = await fetchAccountIdByCode(page, "5000")
  const inventoryAccountId = await fetchAccountIdByCode(page, "1400")
  await callReducerBff(page, "post_invoice", [
    organizationId,
    creditNoteId,
    cogsAccountId,
    inventoryAccountId,
  ])
  await waitForMovePosted(page, creditNoteId)
}

/** @deprecated Use {@link postDraftCreditNoteMove} — credit notes are not listed on journal entries. */
export async function postDraftCreditNoteViaGl(page: Page, partnerName: string): Promise<void> {
  await gotoModule(page, "/accounting", "accounting")
  await openAccountingTab(page, "invoices")
  const rows = activeTabCustomTableRows(page).filter({ hasText: partnerName })
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const count = await rows.count()
    for (let i = 0; i < count; i++) {
      await rows.nth(i).click()
      const modal = page.getByTestId("invoice-detail-modal")
      const postBtn = page.getByTestId("invoice-detail-post-draft")
      if (await modal.isVisible({ timeout: 3_000 }).catch(() => false)) {
        if (await postBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
          const [postRes] = await Promise.all([
            page.waitForResponse(
              (res) => matchesOperationResponse(res, "post_invoice") && res.ok(),
              { timeout: 30_000 },
            ),
            postBtn.click(),
          ])
          expect(postRes.ok()).toBe(true)
          return
        }
        await page.keyboard.press("Escape")
      }
    }
    await page.waitForTimeout(250)
  }

  throw new Error(`draft credit note not found in invoices tab for partner: ${partnerName}`)
}

/** Label for the receive-goods line select (`PO {orderId} — {product} ({left} left)`). */
export async function fetchPurchaseOrderLineReceiveLabel(
  page: Page,
  orderId: number,
  lineId: number,
): Promise<string> {
  const [linesRes, productsRes] = await Promise.all([
    page.request.get("/api/query/purchase-order-lines"),
    page.request.get("/api/query/products"),
  ])
  if (!linesRes.ok()) throw new Error(`purchase-order-lines query failed: ${linesRes.status()}`)
  if (!productsRes.ok()) throw new Error(`products query failed: ${productsRes.status()}`)

  const linesJson = (await linesRes.json()) as { data?: Record<string, unknown>[] }
  const productsJson = (await productsRes.json()) as {
    data?: Array<{ id?: unknown; name?: string }>
  }
  const line = (linesJson.data ?? []).find((row) => scalarQueryId(row.id) === lineId)
  if (!line) throw new Error(`purchase order line ${lineId} not found`)

  const productId = scalarQueryId(line.productId ?? line.product_id)
  const product = (productsJson.data ?? []).find((p) => scalarQueryId(p.id) === productId)
  const productName = product?.name ?? `Product ${productId ?? "?"}`

  const pq = Number(line.productQty ?? line.product_qty ?? 0)
  const qr = Number(line.qtyReceived ?? line.qty_received ?? 0)
  const left = Math.max(0, pq - qr)
  const oid = scalarQueryId(line.orderId ?? line.order_id) ?? orderId
  return `PO ${oid} — ${productName} (${left} left)`
}

/** Sum debit/credit on move lines; throws when |debit − credit| ≥ 0.01. */
export async function assertMoveLinesBalanced(page: Page, moveId: number): Promise<void> {
  const res = await page.request.get("/api/query/account-move-lines")
  if (!res.ok()) throw new Error(`account-move-lines query failed: ${res.status()}`)

  const json = (await res.json()) as { data?: Record<string, unknown>[] }
  const lines = (json.data ?? []).filter(
    (row) => scalarQueryId(row.moveId ?? row.move_id) === moveId,
  )
  if (lines.length === 0) {
    throw new Error(`no move lines found for move ${moveId}`)
  }

  let debit = 0
  let credit = 0
  for (const row of lines) {
    debit += Number(row.debit ?? 0)
    credit += Number(row.credit ?? 0)
  }
  if (Math.abs(debit - credit) >= 0.01) {
    throw new Error(
      `move ${moveId} lines not balanced: debit=${debit} credit=${credit}`,
    )
  }
}

/** Poll until an account move reaches a posted state. */
export async function waitForMovePosted(page: Page, moveId: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/account-moves")
        if (!res.ok()) return ""
        const json = (await res.json()) as { data?: Array<{ id?: unknown; state?: unknown }> }
        const row = (json.data ?? []).find((m) => scalarQueryId(m.id) === moveId)
        return scalarQueryString(row?.state).toLowerCase()
      },
      { timeout: 30_000 },
    )
    .toMatch(/post/)
}

/**
 * Row clicks on the Invoices/Bills tabs open a generic record sheet, not the
 * (legacy) InvoiceDetailModal directly. Open its "Actions" tab and click
 * "Open document actions" to reach the modal.
 */
export async function openInvoiceDetailModalFromRecordSheet(page: Page): Promise<void> {
  const sheet = page.locator('[data-slot="sheet-content"]')
  await expect(sheet).toBeVisible({ timeout: 15_000 })
  await sheet.getByRole("tab", { name: "Actions" }).click()
  await sheet.getByRole("button", { name: "Open document actions" }).click()
  await expect(page.getByTestId("invoice-detail-modal")).toBeVisible({ timeout: 15_000 })
}

/** Open invoice detail and post draft via accounting invoices tab. */
export async function postDraftInvoiceViaUi(page: Page, moveId: number): Promise<number> {
  await gotoModule(page, "/accounting", "accounting")
  await openAccountingTab(page, "invoices")
  await selectCustomTableRowById(page, moveId)
  await openInvoiceDetailModalFromRecordSheet(page)
  await expect(page.getByTestId("invoice-detail-post-draft")).toBeEnabled({ timeout: 15_000 })

  const [postRes] = await Promise.all([
    page.waitForResponse(
      (res) => matchesOperationResponse(res, "post_invoice"),
      { timeout: 30_000 },
    ),
    page.getByTestId("invoice-detail-post-draft").click(),
  ])
  await expectReducerHttpResponseOk("post_invoice", postRes)
  await waitForMovePosted(page, moveId)
  return moveId
}

/** Open one exact draft vendor bill in the accounting Bills tab. */
async function openDraftVendorBillModal(page: Page, billId: number): Promise<void> {
  await gotoModule(page, "/accounting", "accounting")
  await openAccountingTab(page, "bills")
  // The bill projection is available through the API before the accounting
  // list's query cache necessarily sees it. Rebuild the page once after the
  // tab is active so all procure-to-pay row-visibility flows use fresh data.
  await reloadSettled(page)
  await openAccountingTab(page, "bills")
  await selectCustomTableRowById(page, billId)
  await openInvoiceDetailModalFromRecordSheet(page)
  await expect(page.getByTestId("invoice-detail-post-draft")).toBeEnabled({ timeout: 15_000 })
}

/** Open vendor bill detail and post draft via accounting bills tab. */
export async function postDraftBillViaUi(page: Page, moveId: number): Promise<number> {
  await openDraftVendorBillModal(page, moveId)

  const [postRes] = await Promise.all([
    page.waitForResponse(
      (res) => matchesOperationResponse(res, "post_invoice"),
      { timeout: 30_000 },
    ),
    page.getByTestId("invoice-detail-post-draft").click(),
  ])
  await expectReducerHttpResponseOk("post_invoice", postRes)
  await waitForMovePosted(page, moveId)
  return moveId
}

/** Open vendor bill detail and expect post to fail (e.g. three-way match guard). */
export async function expectPostDraftBillRejected(
  page: Page,
  billId: number,
  errorPattern?: RegExp,
): Promise<void> {
  await openDraftVendorBillModal(page, billId)

  const [postRes] = await Promise.all([
    page.waitForResponse(
      (res) => matchesOperationResponse(res, "post_invoice"),
      { timeout: 30_000 },
    ),
    page.getByTestId("invoice-detail-post-draft").click(),
  ])
  expect(postRes.ok()).toBe(false)
  if (errorPattern) {
    const json = (await postRes.json().catch(() => ({}))) as { error?: string }
    const detail = json.error ?? (await postRes.text().catch(() => ""))
    expect(detail).toMatch(errorPattern)
  }
}

/** Poll `/api/query/audit-log` until a row matches table (and optional action). */
export async function waitForAuditLogEntry(
  page: Page,
  tableName: string,
  action?: string,
): Promise<Record<string, unknown>> {
  let lastCount = 0
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/audit-log")
        if (!res.ok()) {
          throw new Error(`audit-log query failed: ${res.status()}`)
        }
        const json = (await res.json()) as { data?: Array<Record<string, unknown>> }
        const rows = json.data ?? []
        lastCount = rows.length
        return rows.find((row) => {
          const table = String(row.tableName ?? row.table_name ?? "")
          const rowAction = String(row.action ?? "")
          return table === tableName && (action == null || rowAction === action)
        })
      },
      { timeout: 45_000 },
    )
    .toBeTruthy()

  const res = await page.request.get("/api/query/audit-log")
  const json = (await res.json()) as { data?: Array<Record<string, unknown>> }
  const row = (json.data ?? []).find((entry) => {
    const table = String(entry.tableName ?? entry.table_name ?? "")
    const rowAction = String(entry.action ?? "")
    return table === tableName && (action == null || rowAction === action)
  })
  if (!row) {
    throw new Error(
      `audit log row missing for ${tableName}${action ? `/${action}` : ""} (rows=${lastCount})`,
    )
  }
  return row
}

/** Create a pending AI action draft (create_task) via BFF. */
export async function createAiActionDraftTask(
  page: Page,
  taskName: string,
): Promise<number> {
  const organizationId = await fetchSessionOrganizationId(page)
  const companyId = await fetchDefaultCompanyId(page)
  await callReducerBff(
    page,
    "create_ai_action_draft",
    [
      organizationId,
      companyId,
      {
        reducer_name: "create_task",
        params_json: JSON.stringify({ name: taskName }),
        summary: `Create task ${taskName}`,
        confidence: 0.95,
        elevated: false,
        warnings_json: null,
        source_query: "e2e",
        ui_context_json: null,
        expires_at: null,
        metadata: null,
      },
    ],
  )

  let draftId = 0
  await expect
    .poll(async () => {
      const res = await page.request.get("/api/query/ai-action-drafts-inbox")
      if (!res.ok()) {
        const body = await res.text()
        throw new Error(`ai-action-drafts-inbox query failed: ${res.status()} ${body}`)
      }
      const json = (await res.json()) as {
        data?: Array<{ id?: number | string; summary?: string; status?: string }>
      }
      const row = (json.data ?? []).find(
        (draft) => draft.summary?.includes(taskName) && (draft.status ?? "pending") === "pending",
      )
      if (row?.id == null) return 0
      draftId = Number(row.id)
      return draftId
    }, { timeout: 30_000 })
    .toBeGreaterThan(0)

  return draftId
}

/** Returns true when ai-gateway health endpoint responds OK. */
export async function isAiGatewayAvailable(page: Page): Promise<boolean> {
  const res = await page.request.get("/api/ai/health")
  if (!res.ok()) return false
  // The authenticated BFF wraps /health/ready. A disabled gateway also returns HTTP 200.
  const json = await res.json().catch(() => null)
  return json?.configured === true && json.upstreamOk === true && json.gateway?.status === "ready"
}

/** Open ERP assistant from sidebar and wait for panel. */
export async function openErpAiChat(page: Page) {
  if (await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches)) {
    const toggle = page.getByTestId("workspace-navigation-toggle")
    await expect(toggle).toHaveCount(1, { timeout: 30_000 })
    await expect(toggle).toBeVisible()
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click()
      await expect(toggle).toHaveAttribute("aria-expanded", "true")
    }
  }
  const opener = page.getByTestId("sidebar-open-ai-chat")
  await expect(opener).toHaveCount(1, { timeout: 30_000 })
  await opener.click()
  await expect(page.getByTestId("erp-ai-chat-panel")).toBeVisible({ timeout: 10_000 })
}

/** Assert overview KPI stat cards show live values (not placeholder em dash). */
export async function expectOverviewDashboardLive(page: Page) {
  await page.goto("/overview")
  await expect(page).not.toHaveURL(/\/sign-in(?:\?|$)/)
  await expect(page.getByTestId("overview-dashboard")).toBeVisible()
  await expect(page.getByTestId("overview-widget-overview-stat-cards")).toBeVisible()
  await expect(page.getByTestId("overview-stat-open-sales-orders")).not.toHaveText("—")
  await expect(page.getByTestId("overview-stat-revenue")).toBeVisible()
  await expectNoAppError(page)
}

// ── Parity phase helpers (Phases 1–5) ────────────────────────────────────────

export async function gotoApprovals(page: Page) {
  await gotoModule(page, "/approvals")
  await expect(page.getByTestId("module-view-approvals")).toBeVisible()
}

export async function waitForPendingApprovalRequest(
  page: Page,
  model: string,
  resId: number,
): Promise<number> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/workflow-human-tasks-inbox")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          subjectModel?: string
          subject_model?: string
          model?: string
          subjectId?: unknown
          subject_id?: unknown
          resId?: unknown
          res_id?: unknown
          status?: string | { tag?: string }
          summary?: { subjectModel?: unknown; subjectId?: unknown }
        }>
      }
      const row = (json.data ?? []).find((r) => {
        const subjectModel =
          r.subjectModel ??
          r.subject_model ??
          (typeof r.summary?.subjectModel === "string" ? r.summary.subjectModel : undefined) ??
          r.model ??
          ""
        if (String(subjectModel) !== model) return false
        const rid = scalarQueryId(
          r.subjectId ??
            r.subject_id ??
            r.summary?.subjectId ??
            r.resId ??
            r.res_id,
        )
        if (rid !== resId) return false
        const status =
          typeof r.status === "string"
            ? r.status
            : r.status && typeof r.status === "object" && "tag" in r.status
              ? String(r.status.tag ?? "")
              : r.status && typeof r.status === "object"
                ? Object.keys(r.status)[0] ?? ""
                : ""
        return status === "Open" || status === "Claimed"
      })
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`pending human task not found for ${model}#${resId}`)
}

export async function rejectApprovalRequestViaUi(
  page: Page,
  requestId: number,
  reason: string,
) {
  await gotoApprovals(page)
  const card = page.getByTestId(`approval-card-${requestId}`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByTestId(`approval-review-${requestId}`).click()
  await page.getByTestId(`approval-reject-${requestId}`).click()
  await page.getByTestId(`approval-reject-reason-${requestId}`).fill(reason)
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "decide_workflow_human_task") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId(`approval-reject-confirm-${requestId}`).click(),
  ])
  expect(res.ok()).toBe(true)
}

export async function fetchAdminRoleId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/roles")
  if (!res.ok()) throw new Error(`roles query failed: ${res.status()}`)
  const json = (await res.json()) as {
    data?: Array<{ id?: unknown; name?: string; code?: string }>
  }
  const row =
    (json.data ?? []).find((r) => String(r.code ?? r.name ?? "").toLowerCase().includes("admin")) ??
    (json.data ?? [])[0]
  const id = scalarQueryId(row?.id)
  if (id == null) throw new Error("no role id found")
  return id
}

async function openPermissionGrants(page: Page) {
  await gotoModule(page, "/settings?section=org-permissions")
  const panel = page.getByTestId("settings-org-permissions-panel")
  await expect(panel).toBeVisible()
  return panel
}

export async function grantPermissionViaSettings(
  page: Page,
  options: { roleId: number; resource: string; action?: string },
) {
  const panel = await openPermissionGrants(page)
  await panel.getByTestId("settings-permissions-grant").click()
  const form = page.getByRole("dialog", { name: "Grant permission", exact: true })
  await expect(form).toBeVisible()
  // The subject type defaults to Role.
  await chooseSelectOptionByTriggerValue(page, form.locator("#perm-subject-picker"), options.roleId)
  await form.locator("#perm-resource").fill(options.resource)
  if (options.action) {
    const action = options.action.charAt(0).toUpperCase() + options.action.slice(1).toLowerCase()
    await chooseSelectOptionByTriggerValue(page, form.locator("#perm-action"), action)
  }
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "grant_permission") && r.ok(),
      { timeout: 30_000 },
    ),
    form.getByTestId("settings-permissions-grant-submit").click(),
  ])
  expect(res.ok()).toBe(true)
  await expect(form).toBeHidden()
}

export async function fetchOrgPermissionId(
  page: Page,
  resource: string,
  options?: { roleId?: number },
): Promise<number> {
  const orgId = await fetchSessionOrganizationId(page)
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get(`/api/query/org-permissions?organizationId=${orgId}`)
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; resource?: string; roleId?: unknown; role_id?: unknown }>
      }
      const matches = (json.data ?? []).filter((r) => String(r.resource ?? "") === resource)
      const scoped =
        options?.roleId != null
          ? matches.filter(
              (r) => scalarQueryId(r.roleId ?? r.role_id) === options.roleId,
            )
          : matches
      if (scoped.length > 1) {
        throw new Error(
          `expected one org permission for resource ${resource}, found ${scoped.length}`,
        )
      }
      const id = scalarQueryId(scoped[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`org permission not found for resource: ${resource}`)
}

export async function waitForOrgPermissionAbsent(
  page: Page,
  resource: string,
  options?: { roleId?: number; timeoutMs?: number },
): Promise<void> {
  const orgId = await fetchSessionOrganizationId(page)
  const deadline = Date.now() + (options?.timeoutMs ?? 15_000)
  while (Date.now() < deadline) {
    const res = await page.request.get(`/api/query/org-permissions?organizationId=${orgId}`)
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; resource?: string; roleId?: unknown; role_id?: unknown }>
      }
      const matches = (json.data ?? []).filter((r) => String(r.resource ?? "") === resource)
      const scoped =
        options?.roleId != null
          ? matches.filter(
              (r) => scalarQueryId(r.roleId ?? r.role_id) === options.roleId,
            )
          : matches
      if (scoped.length === 0) return
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`org permission still present for resource: ${resource}`)
}

export async function revokePermissionViaSettings(page: Page, permissionId: number) {
  const panel = await openPermissionGrants(page)
  await panel.getByTestId(`permission-revoke-${permissionId}`).click()
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "revoke_permission") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId("confirm-dialog-confirm").click(),
  ])
  expect(res.ok()).toBe(true)
  await expect(panel.getByTestId(`permission-row-${permissionId}`)).toHaveCount(0)
  await expectNoAppError(page)
}

export async function openFormConfigLeadForm(page: Page) {
  await gotoModule(page, "/settings")
  await page.getByTestId("settings-section-form-config").click()
  await page.getByTestId("form-config-module-crm").click()
  await page.getByTestId("form-config-form-new-lead").click()
}

export async function fetchCrmNewLeadFormConfigId(page: Page): Promise<number | null> {
  const orgId = await fetchSessionOrganizationId(page)
  const res = await page.request.get(`/api/query/form-configs?organizationId=${orgId}`)
  if (!res.ok()) throw new Error(`form configs query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Record<string, unknown>[] }
  const row = (json.data ?? []).find(
    (r) =>
      Number(r.organization_id ?? r.organizationId) === orgId &&
      String(r.module_id ?? r.moduleId) === "crm" &&
      String(r.form_id ?? r.formId) === "new-lead",
  )
  return scalarQueryId(row?.id)
}

export async function ensureFormConfigDbFromRegistry(page: Page) {
  await openFormConfigLeadForm(page)
  const addField = page.getByTestId("form-config-add-field")
  const existingId = await fetchCrmNewLeadFormConfigId(page)
  if (existingId == null) {
    const pushBtn = page.getByTestId("form-config-push-registry")
    await expect(pushBtn).toBeEnabled({ timeout: 10_000 })
    const [published] = await Promise.all([
      page.waitForResponse(
        (response) => matchesOperationResponse(response, "publish_form_configuration"),
        { timeout: 30_000 },
      ),
      pushBtn.click(),
    ])
    expect(published.ok(), `form publication failed: ${published.status()}`).toBe(true)
    await expect
      .poll(() => fetchCrmNewLeadFormConfigId(page), { timeout: 30_000 })
      .not.toBeNull()
  }

  await expect(addField).toBeEnabled({ timeout: 30_000 })
}

export async function addCustomFormFieldViaSettings(
  page: Page,
  options: { fieldKey: string; fieldLabel: string },
) {
  const orgId = await fetchSessionOrganizationId(page)
  const fieldId = `custom:${options.fieldKey}`
  let configId = await fetchCrmNewLeadFormConfigId(page)

  if (configId == null) {
    await ensureFormConfigDbFromRegistry(page)
    configId = await fetchCrmNewLeadFormConfigId(page)
  }

  if (configId != null) {
    await callReducerBff(page, "add_form_field", [
      orgId,
      configId,
      {
        field_id: fieldId,
        name: options.fieldKey,
        label: options.fieldLabel,
        field_type: { text: [] },
        validation: { required: false },
        options: [],
        ai_suggestions: [],
        order: 999,
        is_system: false,
        is_enabled: true,
        show_in_list: false,
        width: { full: [] },
        visibility_json: null,
      },
    ])

    // The runtime form intentionally hides non-system fields without an exact role overlay.
    // Registry fixtures use semantic role ids (for example, `role-admin`), while authenticated
    // sessions use the persisted numeric role id. Mirror the admin registry overlay for the
    // actual session role so this direct reducer fixture establishes the same visibility state
    // that the form configuration UI would establish.
    const adminRoleId = await fetchAdminRoleId(page)
    const roleConfigsRes = await page.request.get(
      `/api/query/form-role-configs?organizationId=${orgId}`,
    )
    if (!roleConfigsRes.ok()) {
      throw new Error(`form role configs query failed: ${roleConfigsRes.status()}`)
    }
    const roleConfigsJson = (await roleConfigsRes.json()) as {
      data?: Array<Record<string, unknown>>
    }
    const adminRegistryConfig = (roleConfigsJson.data ?? []).find(
      (row) =>
        scalarQueryId(row.configurationId ?? row.configuration_id) === configId &&
        String(row.roleId ?? row.role_id) === "role-admin",
    )
    if (!adminRegistryConfig) {
      throw new Error(`admin registry role config not found for form config ${configId}`)
    }
    const stringArray = (value: unknown): string[] => {
      const parsed = JSON.parse(String(value ?? "[]")) as unknown
      return Array.isArray(parsed) ? parsed.map(String) : []
    }
    // The runtime may use the registry role or its persisted numeric identity.
    // Preserve each role's current visibility policy when adding a fixture field.
    for (const roleId of new Set(["role-admin", String(adminRoleId)])) {
      const current = (roleConfigsJson.data ?? []).find(
        (row) =>
          scalarQueryId(row.configurationId ?? row.configuration_id) === configId &&
          String(row.roleId ?? row.role_id) === roleId,
      ) ?? adminRegistryConfig
      await callReducerBff(page, "set_form_role_config", [
        orgId,
        configId,
        {
          role_id: roleId,
          enabled_fields: [...new Set([
            ...stringArray(current.enabledFieldsJson ?? current.enabled_fields_json),
            fieldId,
          ])],
          required_fields: stringArray(current.requiredFieldsJson ?? current.required_fields_json),
          default_prompts: stringArray(current.defaultPromptsJson ?? current.default_prompts_json),
        },
      ])
    }
    await openFormConfigLeadForm(page)
    await expect(page.getByTestId(`form-config-field-row-${fieldId}`)).toBeVisible({
      timeout: 30_000,
    })
    return
  }

  await ensureFormConfigDbFromRegistry(page)
  const addField = page.getByTestId("form-config-add-field")
  await expect(addField).toBeEnabled({ timeout: 30_000 })
  await addField.click()
  await page.getByTestId("form-config-field-key").fill(options.fieldKey)
  await page.getByRole("dialog").getByLabel(/label/i).fill(options.fieldLabel)
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "add_form_field") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId("form-config-save-field").click(),
  ])
  expect(res.ok()).toBe(true)
}

export async function deleteCustomFormFieldViaSettings(page: Page, fieldId: string) {
  const orgId = await fetchSessionOrganizationId(page)
  const configId = await fetchCrmNewLeadFormConfigId(page)
  if (configId != null) {
    await callReducerBff(page, "delete_form_field", [orgId, configId, fieldId])
    await openFormConfigLeadForm(page)
    await expect(page.getByTestId(`form-config-field-row-${fieldId}`)).toHaveCount(0, {
      timeout: 15_000,
    })
    return
  }

  const row = page.getByTestId(`form-config-field-row-${fieldId}`)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.locator("button").nth(1).click()
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "delete_form_field") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId(`form-config-delete-field-${fieldId}`).click(),
  ])
  expect(res.ok()).toBe(true)
}

export async function openRecordChatterByRowText(page: Page, text: string | RegExp) {
  const row = activeTabEntityTable(page).locator("tbody tr").filter({ hasText: text }).first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  const dialog = page.getByTestId("record-chatter-dialog")
  const sheet = page.locator('[data-slot="sheet-content"]:visible')
  // A row has one presentation owner. Use its discussion rather than relying
  // on the former duplicate legacy dialog behind the configured record sheet.
  await expect(dialog.or(sheet)).toHaveCount(1, { timeout: 15_000 })
  await expect(dialog.or(sheet)).toBeVisible({ timeout: 15_000 })
  if (await sheet.count() === 1) {
    await sheet.getByTestId("entity-record-sheet-tab-discussion").click()
    await expect(sheet.getByTestId("record-chatter-note")).toBeVisible()
    return sheet
  }
  return dialog
}

export async function postChatterNote(page: Page, body: string) {
  await page.getByTestId("record-chatter-note").fill(body)
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "post_message") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId("record-chatter-post").click(),
  ])
  expect(res.ok()).toBe(true)
}

export async function expectMailMessageForRecord(
  page: Page,
  options: { model: string; resId: number; bodyContains: string },
) {
  await expect
    .poll(async () => {
      const res = await page.request.get("/api/query/mail-messages")
      if (!res.ok()) return false
      const json = (await res.json()) as {
        data?: Array<{
          model?: string
          resId?: unknown
          res_id?: unknown
          body?: string
        }>
      }
      return (json.data ?? []).some((m) => {
        const rid = scalarQueryId(m.resId ?? m.res_id)
        return (
          String(m.model ?? "") === options.model &&
          rid === options.resId &&
          String(m.body ?? "").includes(options.bodyContains)
        )
      })
    }, { timeout: 30_000 })
    .toBe(true)
}

export async function openFiscalSetupWizard(page: Page) {
  await gotoModule(page, "/accounting", "accounting")
  await openAccountingTab(page, "fiscal-years")
  await page.getByTestId("entity-action-fy-setup-wizard").click()
  await expect(page.getByTestId("form-modal-fiscal-setup-wizard")).toBeVisible()
}

export async function savePivotReportViaUi(page: Page, name: string) {
  await gotoModule(page, "/reports", "reports")
  await selectModuleTab(page, "reports", "pivot-explorer")
  await page.getByTestId("pivot-report-name").fill(name)
  const saveBtn = page.getByTestId("pivot-save-report")
  await expect(saveBtn).toBeEnabled({ timeout: 15_000 })
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "create_saved_report"),
      { timeout: 60_000 },
    ),
    saveBtn.click(),
  ])
  await expectReducerHttpResponseOk("create_saved_report", res)
}

/** Poll purchase order line match quantities via BFF before UI badge assertions. */
export async function waitForPoLineMatchStatus(
  page: Page,
  lineId: number,
  status: "matched" | "over_billed",
  timeoutMs = 60_000,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/purchase-order-lines")
        if (!res.ok()) return ""
        const json = (await res.json()) as { data?: Record<string, unknown>[] }
        const row = (json.data ?? []).find((r) => scalarQueryId(r.id) === lineId)
        if (!row) return ""
        const ordered = Number(row.productQty ?? row.product_qty ?? 0)
        const received = Number(row.qtyReceived ?? row.qty_received ?? 0)
        const billed = Number(row.qtyInvoiced ?? row.qty_invoiced ?? 0)
        const tolerance = 0.0001
        if (status === "matched") {
          return Math.abs(received - billed) <= tolerance && received <= ordered + tolerance
            ? "matched"
            : ""
        }
        if (billed > received + tolerance || billed > ordered + tolerance) {
          return "over_billed"
        }
        return ""
      },
      { timeout: timeoutMs },
    )
    .toBe(status)
}

export async function savedReportExistsByName(page: Page, name: string): Promise<boolean> {
  const orgId = await fetchSessionOrganizationId(page)
  const res = await page.request.get(`/api/query/saved-reports?organizationId=${orgId}`)
  if (!res.ok()) return false
  const json = (await res.json()) as { data?: Array<Record<string, unknown>> }
  const target = name.trim()
  return (json.data ?? []).some((r) => String(r.name ?? "").trim() === target)
}

export async function fetchSavedReportIdByName(page: Page, name: string): Promise<number> {
  const orgId = await fetchSessionOrganizationId(page)
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const res = await page.request.get(`/api/query/saved-reports?organizationId=${orgId}`)
    if (res.ok()) {
      const json = (await res.json()) as { data?: Array<Record<string, unknown>> }
      const rows = json.data ?? []
      const matches = rows.filter((r) => String(r.name ?? "").trim() === name.trim())
      if (matches.length > 1) {
        throw new Error(`expected one saved report named ${name}, found ${matches.length}`)
      }
      const id = scalarQueryId(matches[0]?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`saved report not found: ${name}`)
}

export async function deletePivotReportViaUi(page: Page, reportName: string) {
  const reportId = await fetchSavedReportIdByName(page, reportName)
  await page.getByTestId("pivot-saved-select").click()
  await page.getByRole("option", { name: reportName }).click()
  await expect(page.getByTestId("pivot-delete-definition")).toBeVisible({ timeout: 10_000 })
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "delete_saved_report") && r.ok(),
      { timeout: 30_000 },
    ),
    page.getByTestId("pivot-delete-definition").click(),
  ])
  expect(res.ok()).toBe(true)
  await expect
    .poll(async () => !(await savedReportExistsByName(page, reportName)), { timeout: 15_000 })
    .toBe(true)
  void reportId
}

export async function generateVatReportViaUi(
  page: Page,
  options: { name: string; dateFrom: string; dateTo: string },
) {
  await gotoModule(page, "/reports", "reports")
  await selectModuleTab(page, "reports", "vat-report")
  await page.getByLabel(/name/i).first().fill(options.name)
  await page.locator('input[data-slot="date-picker-input"]').first().fill(options.dateFrom)
  await page.locator('input[data-slot="date-picker-input"]').nth(1).fill(options.dateTo)
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => matchesOperationResponse(r, "generate_eu_vat_report") && r.ok(),
      { timeout: 60_000 },
    ),
    page.getByTestId("vat-report-generate").click(),
  ])
  expect(res.ok()).toBe(true)
}

export async function waitForReturnOrderState(
  page: Page,
  returnOrderId: number,
  state: string,
): Promise<void> {
  const want = state.toLowerCase()
  await expect
    .poll(async () => {
      const res = await page.request.get("/api/query/return-orders")
      if (!res.ok()) return ""
      const json = (await res.json()) as { data?: Array<{ id?: unknown; state?: unknown }> }
      const row = (json.data ?? []).find((r) => scalarQueryId(r.id) === returnOrderId)
      return scalarQueryString(row?.state).toLowerCase()
    }, { timeout: 45_000 })
    .toBe(want)
}

export async function fetchReturnOrderIdBySaleOrderId(
  page: Page,
  saleOrderId: number,
): Promise<number> {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/return-orders")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; saleOrderId?: unknown; sale_order_id?: unknown }>
      }
      const row = (json.data ?? []).find(
        (r) => scalarQueryId(r.saleOrderId ?? r.sale_order_id) === saleOrderId,
      )
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`return order not found for sale order ${saleOrderId}`)
}

export async function fetchDraftCreditNoteMoveIdForReturnOrder(
  page: Page,
  returnOrderId: number,
): Promise<number> {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/return-orders")
    let creditMoveId: number | null = null
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; creditMoveId?: unknown; credit_move_id?: unknown }>
      }
      const row = (json.data ?? []).find((r) => scalarQueryId(r.id) === returnOrderId)
      creditMoveId = scalarQueryId(row?.creditMoveId ?? row?.credit_move_id)
    }
    const movesRes = await page.request.get("/api/query/account-moves")
    if (movesRes.ok()) {
      const movesJson = (await movesRes.json()) as {
        data?: Array<{ id?: unknown; state?: unknown; moveType?: unknown; invoiceOrigin?: unknown; invoice_origin?: unknown }>
      }
      const match = (movesJson.data ?? []).find((m) => {
        const id = scalarQueryId(m.id)
        if (creditMoveId != null && id === creditMoveId) return true
        const origin = String(m.invoiceOrigin ?? m.invoice_origin ?? "")
        return origin === `RMA${returnOrderId}` && moveTypeTag(m.moveType).includes("refund")
      })
      const id = scalarQueryId(match?.id)
      if (id != null && scalarQueryString(match?.state).toLowerCase() === "draft") return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`draft credit note not found for return order ${returnOrderId}`)
}

// ── Workflow Gate UI helpers ─────────────────────────────────────────────────

const WORKFLOW_SOME = <T,>(value: T) => ({ some: value })
const WORKFLOW_NONE = { none: [] as [] }

export async function fetchDefaultCompanyId(page: Page): Promise<number> {
  const res = await page.request.get("/api/query/companies")
  if (!res.ok()) throw new Error(`companies query failed: ${res.status()}`)
  const json = (await res.json()) as { data?: Array<{ id?: unknown }> }
  const id = scalarQueryId(json.data?.[0]?.id)
  if (id == null) throw new Error("no company in seed data")
  return id
}

export async function fetchWorkflowIdByKey(page: Page, workflowKey: string): Promise<number> {
  const key = workflowKey.trim().toLowerCase()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/workflows")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown; workflowKey?: string; workflow_key?: string }>
      }
      const row = (json.data ?? []).find(
        (r) => String(r.workflowKey ?? r.workflow_key ?? "").toLowerCase() === key,
      )
      const id = scalarQueryId(row?.id)
      if (id != null) return id
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`workflow not found for key ${workflowKey}`)
}

export async function fetchDraftWorkflowVersionId(
  page: Page,
  workflowId: number,
): Promise<{ versionId: number; draftRevision: number }> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const res = await page.request.get("/api/query/workflow-versions")
    if (res.ok()) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: unknown
          workflowId?: unknown
          workflow_id?: unknown
          status?: unknown
          draftRevision?: unknown
          draft_revision?: unknown
        }>
      }
      const row = (json.data ?? []).find((r) => {
        if (scalarQueryId(r.workflowId ?? r.workflow_id) !== workflowId) return false
        const status =
          typeof r.status === "string"
            ? r.status
            : r.status && typeof r.status === "object" && "tag" in r.status
              ? String((r.status as { tag?: string }).tag ?? "")
              : ""
        return status === "Draft"
      })
      const versionId = scalarQueryId(row?.id)
      if (versionId != null) {
        return {
          versionId,
          draftRevision: Number(row?.draftRevision ?? row?.draft_revision ?? 1),
        }
      }
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`draft workflow version not found for workflow ${workflowId}`)
}

function versionStatusTag(status: unknown): string {
  if (typeof status === "string") return status
  if (status && typeof status === "object" && "tag" in status) {
    return String((status as { tag?: string }).tag ?? "")
  }
  return ""
}

export async function waitForWorkflowVersionStatus(
  page: Page,
  versionId: number,
  status: string,
  timeoutMs = 30_000,
) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get("/api/query/workflow-versions")
        if (!res.ok()) return ""
        const json = (await res.json()) as {
          data?: Array<{ id?: unknown; status?: unknown }>
        }
        const row = (json.data ?? []).find((r) => scalarQueryId(r.id) === versionId)
        return versionStatusTag(row?.status)
      },
      { timeout: timeoutMs },
    )
    .toBe(status)
}

/** Seed a minimal publishable linear draft (start → end) via BFF reducers. */
export async function seedPublishableWorkflowDraft(
  page: Page,
  options?: {
    workflowKey?: string
    model?: string
    name?: string
    signalKey?: string
    companyId?: number
    snapshotFields?: CreateWorkflowParams["snapshotFields"]
  },
): Promise<{
  organizationId: number
  companyId: number
  workflowKey: string
  workflowId: number
  versionId: number
  draftRevision: number
}> {
  const organizationId = await fetchSessionOrganizationId(page)
  const companyId = options?.companyId ?? await fetchDefaultCompanyId(page)
  const workflowKey = (options?.workflowKey ?? smokeName("wf")).toLowerCase().replace(/-/g, "_")
  const model = options?.model ?? "e2e.subject"
  const name = options?.name ?? `E2E ${workflowKey}`

  await callReducerBff(page, "create_workflow", [
    organizationId,
    WORKFLOW_SOME(companyId),
    {
      workflowKey,
      model,
      name,
      description: WORKFLOW_NONE,
      trigger: { tag: "Manual" },
      schemaVersion: 1,
      snapshotFields: options?.snapshotFields ?? [],
      metadata: WORKFLOW_NONE,
    },
  ])

  const workflowId = await fetchWorkflowIdByKey(page, workflowKey)
  const { versionId, draftRevision } = await fetchDraftWorkflowVersionId(page, workflowId)
  let rev = draftRevision

  for (const node of [
    { nodeKey: "start", name: "Start", kind: { tag: "Start" }, sequence: 1 },
    { nodeKey: "end", name: "End", kind: { tag: "End" }, sequence: 2 },
  ]) {
    await callReducerOwner("upsert_workflow_node", [
      organizationId,
      versionId,
      rev,
      {
        ...node,
        splitKind: { tag: "None" },
        joinKind: { tag: "None" },
        action: WORKFLOW_NONE,
        taskPolicy: WORKFLOW_NONE,
        timerPolicy: WORKFLOW_NONE,
        retryPolicy: WORKFLOW_NONE,
        subflow: WORKFLOW_NONE,
        metadata: WORKFLOW_NONE,
      },
    ])
    rev += 1
  }

  await callReducerOwner("upsert_workflow_edge", [
    organizationId,
    versionId,
    rev,
    {
      edgeKey: "e_start_end",
      fromNodeKey: "start",
      toNodeKey: "end",
      sequence: 1,
      signalKey: options?.signalKey
        ? WORKFLOW_SOME(options.signalKey)
        : WORKFLOW_NONE,
      condition: WORKFLOW_NONE,
      metadata: WORKFLOW_NONE,
    },
  ])
  rev += 1

  // BFF seed bypasses React Query mutations — hard reload clears the 30s stale cache.
  await gotoModule(page, "/workflows", "workflows")
  await reloadSettled(page)
  await expectAuthenticatedShell(page)

  return {
    organizationId,
    companyId,
    workflowKey,
    workflowId,
    versionId,
    draftRevision: rev,
  }
}

/** Publish a company-scoped approval workflow for the guarded PO confirm action. */
export async function seedPurchaseOrderApprovalWorkflow(
  page: Page,
  options: { workflowKey: string; name: string },
): Promise<{ organizationId: number; versionId: number; revision: number }> {
  const seeded = await seedPublishableWorkflowDraft(page, {
    ...options,
    model: "purchase_order",
  })
  const candidateRoleId = await fetchAdminRoleId(page)
  let revision = seeded.draftRevision

  for (const node of [
    {
      nodeKey: "approval",
      name: "Approve purchase order",
      kind: { tag: "HumanTask" },
      sequence: 2,
      action: WORKFLOW_NONE,
      taskPolicy: {
        some: {
          kind: { tag: "ApproveReject" },
          assignment: { tag: "AnyCandidate" },
          candidateRoleIds: [candidateRoleId],
          candidateGroupIds: [],
          candidateUnitIds: [],
          requireCommentOnReject: true,
        },
      },
    },
    {
      nodeKey: "confirm",
      name: "Confirm purchase order",
      kind: { tag: "Action" },
      sequence: 3,
      action: { some: {
        actionKey: "confirm_purchase_order",
        inputSchemaVersion: 1,
        input: [],
      } },
      taskPolicy: WORKFLOW_NONE,
    },
  ]) {
    await callReducerOwner("upsert_workflow_node", [
      seeded.organizationId,
      seeded.versionId,
      revision,
      {
        ...node,
        splitKind: { tag: "None" },
        joinKind: { tag: "None" },
        timerPolicy: WORKFLOW_NONE,
        retryPolicy: WORKFLOW_NONE,
        subflow: WORKFLOW_NONE,
        metadata: WORKFLOW_NONE,
      },
    ])
    revision += 1
  }

  for (const edge of [
    {
      edgeKey: "e_start_end",
      fromNodeKey: "start",
      toNodeKey: "approval",
      sequence: 1,
      signalKey: WORKFLOW_NONE,
    },
    {
      edgeKey: "e_approval_confirm",
      fromNodeKey: "approval",
      toNodeKey: "confirm",
      sequence: 2,
      signalKey: { some: "approved" },
    },
    {
      edgeKey: "e_approval_reject",
      fromNodeKey: "approval",
      toNodeKey: "end",
      sequence: 3,
      signalKey: { some: "rejected" },
    },
    {
      edgeKey: "e_confirm_end",
      fromNodeKey: "confirm",
      toNodeKey: "end",
      sequence: 4,
      signalKey: WORKFLOW_NONE,
    },
  ]) {
    await callReducerOwner("upsert_workflow_edge", [
      seeded.organizationId,
      seeded.versionId,
      revision,
      { ...edge, condition: WORKFLOW_NONE, metadata: WORKFLOW_NONE },
    ])
    revision += 1
  }

  await callReducerBff(page, "publish_workflow_version", [
    seeded.organizationId,
    seeded.versionId,
    revision,
  ])
  await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")
  return {
    organizationId: seeded.organizationId,
    versionId: seeded.versionId,
    revision,
  }
}

/** Publish a company-scoped approval workflow for the guarded Sales confirm action. */
export async function seedSaleOrderApprovalWorkflow(
  page: Page,
  options: { workflowKey: string; name: string; companyId?: number },
): Promise<{ organizationId: number; versionId: number; revision: number }> {
  const seeded = await seedPublishableWorkflowDraft(page, {
    ...options,
    model: "sale_order",
  })
  const candidateRoleId = await fetchAdminRoleId(page)
  let revision = seeded.draftRevision

  for (const node of [
    {
      nodeKey: "approval",
      name: "Approve sale order",
      kind: { tag: "HumanTask" },
      sequence: 2,
      action: WORKFLOW_NONE,
      taskPolicy: { some: {
        kind: { tag: "ApproveReject" },
        assignment: { tag: "AnyCandidate" },
        candidateRoleIds: [candidateRoleId],
        candidateGroupIds: [],
        candidateUnitIds: [],
        requireCommentOnReject: true,
      } },
    },
    {
      nodeKey: "confirm",
      name: "Confirm sale order",
      kind: { tag: "Action" },
      sequence: 3,
      action: {
        some: {
          actionKey: "confirm_sales_order",
          inputSchemaVersion: 1,
          input: [],
        },
      },
      taskPolicy: WORKFLOW_NONE,
    },
  ]) {
    await callReducerOwner("upsert_workflow_node", [
      seeded.organizationId,
      seeded.versionId,
      revision,
      {
        ...node,
        splitKind: { tag: "None" },
        joinKind: { tag: "None" },
        timerPolicy: WORKFLOW_NONE,
        retryPolicy: WORKFLOW_NONE,
        subflow: WORKFLOW_NONE,
        metadata: WORKFLOW_NONE,
      },
    ])
    revision += 1
  }

  for (const edge of [
    {
      edgeKey: "e_start_end",
      fromNodeKey: "start",
      toNodeKey: "approval",
      sequence: 1,
      signalKey: WORKFLOW_NONE,
    },
    {
      edgeKey: "e_approval_confirm",
      fromNodeKey: "approval",
      toNodeKey: "confirm",
      sequence: 2,
      signalKey: { some: "approved" },
    },
    {
      edgeKey: "e_approval_reject",
      fromNodeKey: "approval",
      toNodeKey: "end",
      sequence: 3,
      signalKey: { some: "rejected" },
    },
    {
      edgeKey: "e_confirm_end",
      fromNodeKey: "confirm",
      toNodeKey: "end",
      sequence: 4,
      signalKey: WORKFLOW_NONE,
    },
  ]) {
    await callReducerOwner("upsert_workflow_edge", [
      seeded.organizationId,
      seeded.versionId,
      revision,
      { ...edge, condition: WORKFLOW_NONE, metadata: WORKFLOW_NONE },
    ])
    revision += 1
  }

  await callReducerBff(page, "publish_workflow_version", [
    seeded.organizationId,
    seeded.versionId,
    revision,
  ])
  await waitForWorkflowVersionStatus(page, seeded.versionId, "Published")
  return {
    organizationId: seeded.organizationId,
    versionId: seeded.versionId,
    revision,
  }
}

export async function openWorkflowVersionRow(page: Page, versionId: number) {
  await gotoModule(page, "/workflows", "workflows")
  await selectModuleTab(page, "workflows", "versions")
  const row = activeTabEntityTable(page).getByTestId(`entity-row-${versionId}`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await expect(page.getByTestId("workflow-row-dialog-versions")).toBeVisible({ timeout: 15_000 })
}
