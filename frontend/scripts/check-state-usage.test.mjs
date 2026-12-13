import assert from "node:assert/strict"
import test from "node:test"
import { collectLabels, namespaces } from "./generate-state-labels.mjs"
import { auditCatalog, checkSource } from "./check-state-usage.mjs"

const audit = (text) => checkSource(text, "fixture.tsx")

test("matching keys count per entity and state, independent of fallback and homonyms", () => {
  const transfers = {
    states: { Draft: "Draft", Closed: "Closed", Locked: "Closed", Absent: "Absent" },
    filters: {
      state: { options: { Draft: "Draft", Closed: "Closed", Locked: "Other", Missing: "Missing" } },
    },
  }
  assert.deepEqual(auditCatalog({ inventory: { transfers }, purchasing: { transfers } }), {
    paired: 6,
    identical: 4,
    groups: 2,
    obsolete: [],
  })
})

test("retired filter keys stay retired in every pack, even for an orphan or a new spelling", () => {
  const options = { filters: { state: { options: { Draft: "Brouillon" } } } }
  assert.deepEqual(
    auditCatalog({
      sales: { salesOrders: options },
      accounting: { entities: { fiscalYears: options } },
    }).obsolete,
    [
      "sales.salesOrders.filters.state.options.Draft",
      "accounting.entities.fiscalYears.filters.state.options.Draft",
    ],
  )
  assert.equal(audit('t("sales.salesOrders.filters.state.options.Draft")').length, 1)
  assert.equal(audit("i18n.t(`accounting.entities.fiscalYears.filters.state.options.${id}`)").length, 1)
  assert.equal(audit('t("purchasing.purchaseOrders.filters.invoiceStatus.options.No")').length, 1)
  assert.equal(audit('t("purchasing.purchaseOrders.invoiceStatus.No")').length, 0)
  assert.equal(audit('t("sales.salesOrders.filters.state.label")').length, 0)
  assert.equal(audit('t("sales.deliveries.filters.state.options.Draft")').length, 0)
})

test("the translated chart lookup and normalized step comparisons are flagged at the call site", () => {
  const report = audit(
    [
      "const match = Object.keys(byState).find((state) =>",
      "  t(`sales.salesOrders.states.${state}`, { defaultValue: state }) === name || state === name)",
      "if (stage !== (i18n.t('wizard.stepUpload') as string).trim().toLowerCase()) return",
      "const ok = saleOrderLabels.label(id, t) === segment.name",
    ].join("\n"),
  )
  assert.equal(report.length, 3)
  assert.match(report[0], /fixture\.tsx:2:/)
  assert.match(report[1], /fixture\.tsx:3:/)
  assert.match(report[2], /fixture\.tsx:4:/)
})

test("localized switch cases and membership tests are also decisions", () => {
  for (const text of [
    'switch (t("sales.states.Sent")) { default: break }',
    'switch (id) { case t("workflow.steps.next"): break }',
    'const ready = [t("workflow.statuses.ready")].includes(id)',
    'const ready = ["done"].includes(t("ai.runStatuses.completed"))',
  ])
    assert.equal(audit(text).length, 1, text)
})

test("do not flag presentation, stable IDs, missing-key tests, text search, comments or unrelated keys", () => {
  const text = [
    '// if (label === t("sales.states.Sale")) return',
    'const note = "sales.salesOrders.filters.state.options.Draft"',
    "const onClick = () => navigate(segment.id)",
    'const name = t("sales.states.Sale")',
    'const content = state === "Sale" ? <span>{saleOrderLabels.label(state, t)}</span> : null',
    'const missing = t("module.status") === "module.status"',
    'const noLabel = t("wizard.steps.end") == null',
    'const empty = t("wizard.steps.end") === ""',
    'const found = t("sales.states.Sale").toLowerCase().includes(query)',
    'const match = haystack.includes(t("sales.states.Sale"))',
    'const titleMatches = t("settings.companyName") === title',
    'const same = colorLabels.label(id, t) === "Blue"',
  ].join("\n")
  assert.deepEqual(audit(text), [])
})

test("the compiler rejects missing IDs, competing aliases and interpolated labels", () => {
  const domain = { field: "order.state", ids: ["Cancelled"], aliases: { Cancel: "Cancelled" } }
  const compile = (states) =>
    collectLabels("order", domain, { en: { order: { states } } })
  assert.throws(() => compile({}), /Missing state label/)
  assert.throws(() => compile({ Cancel: "Cancelled", Cancelled: "Cancelled" }), /duplicate state label/)
  assert.throws(() => compile({ Cancel: "Cancelled by {{name}}" }), /Invalid state label/)
  assert.throws(
    () => collectLabels("order", domain, { en: { order: { states: { Cancelled: "Cancelled" } } } }, { searchAliases: ["Closed"] }),
    /Unregistered search alias/,
  )
  assert.notEqual(compile({ Cancel: "Cancelled" }).revision, compile({ Cancel: "Canceled" }).revision)
})

test("all registered label helpers remain presentation only and duplicate filter menus cannot return", () => {
  for (const [domain, { namespace, property = "state" }] of Object.entries(namespaces)) {
    const helper = domain.replace(/(State|Status|Outcome)$/, "Labels")
    assert.equal(audit(`t("${namespace}.filters.${property}.options.Draft")`).length, 1)
    assert.equal(audit(`if (${helper}.label(id, t) === selected) approve()`).length, 1)
    assert.equal(audit(`const label = ${helper}.label(id, t)`).length, 0)
  }
})
