import assert from "node:assert/strict"
import test from "node:test"
import * as registry from "../../erp-shared/src/state-registry"
import { i18n, resources, type SupportedLanguage } from "../src/config"
import * as catalogs from "@lumiere/i18n/state-labels"
import index from "../src/generated-state-labels.json"

const locales = Object.keys(resources) as SupportedLanguage[]
const names = Object.keys(index.domains) as (keyof typeof index.domains)[]
const fields = names.map((name) => {
  const domain = registry[name]
  const catalog = Object.values(catalogs).find((candidate) => candidate.field === domain.field)
  assert.ok(catalog, `Missing public label catalog for ${name}`)
  return { name, domain, catalog }
})

test("every registered domain has one complete snapshot and a public label catalog", () => {
  const registered = Object.keys(registry).filter((name) => name !== "STATE_REGISTRY_VERSION")
  assert.deepEqual(names.slice().sort(), registered.sort())
  assert.equal(Object.keys(catalogs).length, names.length)
  for (const { name, domain, catalog } of fields) {
    const snapshot = index.domains[name]
    assert.equal(snapshot.field, domain.field)
    assert.equal(snapshot.revision, catalog.revision)
    assert.deepEqual(new Set(Object.keys(snapshot.labels)), new Set(domain.ids))
  }
})

test("the approved vocabulary retains every candidate and only reviewed collisions", (context) => {
  const collisions = new Set<string>()
  for (const { name, catalog } of fields) {
    const labels: Record<string, catalogs.GeneratedStateLabel> = index.domains[name].labels
    for (const [id, label] of Object.entries(labels)) {
      for (const term of [label, label.choice, ...(label.searchTerms ?? [])]) {
        if (!term) continue
        for (const [locale, text] of Object.entries(term.translations)) {
          const result = catalog.resolve(text, [locale as SupportedLanguage])
          const match = result.candidates.find((candidate) => candidate.id === id)
          assert.ok(match?.sources.some((source) => source.key === term.key && source.locale === locale))
          if (result.kind === "ambiguous") {
            collisions.add(
              `${catalog.field} ${locale} ${text} → ${result.candidates.map((item) => item.id).join(", ")}`,
            )
          }
        }
      }
    }
  }
  for (const collision of collisions) context.diagnostic(collision)
  assert.deepEqual([...collisions].sort(), [
    "account_fiscal_year.state rw Byafunzwe → Closed, Locked",
    "account_fiscal_year.state sw Imefungwa → Closed, Locked",
  ])
})

test("every state renders and round-trips via its own field, including fallback languages", () => {
  for (const { domain, catalog } of fields) {
    assert.equal(catalog.field, domain.field)
    for (const locale of locales) {
      const t = i18n.getFixedT(locale)
      const options = catalog.options(t)
      const badges = catalog.badges(t)
      assert.deepEqual(new Set(options.map(({ value }) => value)), new Set(domain.ids))
      assert.equal(new Set(options.map(({ label }) => label)).size, domain.ids.length)
      for (const { value, label } of options) {
        assert.equal(Reflect.get(badges, value), label)
        const result = catalog.resolve(label, [locale])
        assert.equal(result.kind, "matched", `${locale}: ${label}`)
        assert.equal(result.id, value)
      }
    }
  }
})

test("a legacy key renders Cancelled, while links and filters keep canonical IDs across languages", () => {
  assert.equal(catalogs.saleOrderLabels.label("Cancelled", i18n.getFixedT("fr")), "Annulé")
  const values = (language: SupportedLanguage) =>
    catalogs.saleOrderLabels.options(i18n.getFixedT(language)).map((item) => item.value)
  assert.deepEqual(values("fr"), ["Draft", "Sent", "ToApprove", "Sale", "Done", "Cancelled"])
  assert.deepEqual(values("rw"), values("fr"))
  assert.deepEqual(registry.saleOrderState.decode("Annulé"), { kind: "unknown" })
})

test("raw fiscal-year homonyms remain ambiguous and give distinct choices", () => {
  for (const [locale, text] of [
    ["rw", "Byafunzwe"],
    ["rw-x-en", "Byafunzwe"],
    ["rw-x-fr", "Byafunzwe"],
    ["sw", "Imefungwa"],
  ] as const) {
    const result = catalogs.fiscalYearLabels.resolve(text, [locale])
    assert.equal(result.kind, "ambiguous")
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.id),
      ["Closed", "Locked"],
    )
    assert.equal(result.candidates[0].sources[0].locale, locale === "sw" ? "sw" : "rw")
    const t = i18n.getFixedT(locale)
    assert.notEqual(catalogs.fiscalYearLabels.label("Closed", t), catalogs.fiscalYearLabels.label("Locked", t))
    assert.equal(catalogs.saleOrderLabels.resolve(text, [locale]).kind, "unknown")
  }
})

test("matching keeps original spelling and source provenance, with no phrase or accent guessing", () => {
  const raw = "  A\u0300    APPROUVER "
  const result = catalogs.saleOrderLabels.resolve(raw, ["en", "rw", "fr"])
  assert.equal(result.kind, "matched")
  assert.equal(result.id, "ToApprove")
  assert.equal(result.input, raw)
  assert.deepEqual(result.candidates[0].sources, [
    { key: "sales.salesOrders.states.ToApprove", locale: "fr" },
  ])
  assert.equal(catalogs.saleOrderLabels.resolve("Annulé", ["en"]).kind, "unknown")
  assert.equal(catalogs.saleOrderLabels.resolve("annule", ["fr"]).kind, "unknown")
  assert.equal(catalogs.saleOrderLabels.resolve("not confirmed", ["en"]).kind, "unknown")
  assert.equal(catalogs.saleOrderLabels.resolve("Confirmé", []).kind, "unknown")
  assert.equal(catalogs.saleOrderLabels.resolve("constructor", ["en"]).kind, "unknown")
  assert.equal(catalogs.fiscalYearLabels.resolve("Umwaka w'ibaruramari warafunzwe", ["rw"]).kind, "matched")
})

test("partial packs preserve English provenance and repeated locales do not duplicate matches", () => {
  const result = catalogs.saleOrderLabels.resolve("Confirmed", ["pt-BR", "en", "pt-BR"])
  assert.equal(result.kind, "matched")
  assert.deepEqual(result.candidates, [
    { id: "Sale", sources: [{ key: "sales.salesOrders.states.Sale", locale: "en" }] },
  ])
})

test("identical purchasing and expense labels resolve only within their registered field", () => {
  const purchase = catalogs.purchaseOrderLabels.resolve("Commande fournisseur", ["fr"])
  assert.equal(purchase.kind, "matched")
  assert.equal(purchase.id, "Purchase")
  assert.equal(catalogs.purchaseOrderLabels.resolve("Approuvé", ["fr"]).kind, "unknown")
  for (const labels of [catalogs.purchaseRequisitionLabels, catalogs.expenseLabels, catalogs.expenseSheetLabels]) {
    const result = labels.resolve("Approuvé", ["fr"])
    assert.equal(result.kind, "matched")
    assert.equal(result.id, "Approved")
    assert.equal(result.field, labels.field)
  }
  assert.equal(registry.purchaseOrderState.id("Approved"), undefined)
  assert.equal(registry.expenseSheetState.id("Approuvé"), undefined)
})

test("purchase invoice status uses its own keys and preserves fallback provenance", () => {
  const result = catalogs.purchaseInvoiceLabels.resolve("Partially billed", ["pt-BR"])
  assert.deepEqual(result.candidates, [
    { id: "Partial", sources: [{ key: "purchasing.purchaseOrders.invoiceStatus.Partial", locale: "en" }] },
  ])
  assert.equal(catalogs.purchaseOrderLabels.resolve("Partially billed", ["en"]).kind, "unknown")
})

test("Fleet casing and legacy HR and task keys resolve within their field", () => {
  assert.deepEqual(catalogs.fleetVehicleLabels.resolve("À l’arrêt", ["fr"]).candidates, [
    { id: "Idle", sources: [{ key: "fleet.workspace.status.idle", locale: "fr" }] },
  ])
  assert.deepEqual(catalogs.fleetInspectionLabels.resolve("Bikeneye kwitabwaho", ["rw"]).candidates, [
    { id: "AttentionRequired", sources: [{ key: "fleet.lifecycle.outcomes.attentionRequired", locale: "rw" }] },
  ])
  assert.deepEqual(catalogs.fleetInspectionLabels.resolve("Attention required", ["pt-BR"]).candidates, [
    { id: "AttentionRequired", sources: [{ key: "fleet.lifecycle.outcomes.attentionRequired", locale: "en" }] },
  ])
  assert.deepEqual(catalogs.hrLeaveLabels.resolve("Cancelled", ["pt-BR"]).candidates, [
    { id: "Cancelled", sources: [{ key: "hr.leaveCancellation.cancelled", locale: "en" }] },
  ])
  assert.deepEqual(catalogs.projectTaskLabels.resolve("Changes Requested", ["en"]).candidates, [
    { id: "ChangesRequested", sources: [{ key: "projects.tasks.states.ChangesRequested", locale: "en" }] },
  ])
  assert.equal(registry.projectTaskState.id("Changes"), undefined)
  assert.deepEqual(catalogs.hrLeaveLabels.searchValues("Approved"), ["Validated"])
  assert.deepEqual(catalogs.projectTaskLabels.searchValues("Approved"), ["Approved"])
})

test("workflow aliases provide search evidence without becoming selectable or creating UI-only states", () => {
  const { workflowInstanceLabels } = catalogs
  assert.deepEqual(workflowInstanceLabels.options(i18n.getFixedT("en")).map(({ value }) => value), [
    "Active", "Completed", "Cancelled", "Failed",
  ])
  for (const [legacy, id] of [["Complete", "Completed"], ["Exception", "Failed"]] as const) {
    assert.deepEqual(workflowInstanceLabels.resolve(legacy, ["pt-BR"]).candidates, [
      { id, sources: [{ key: `workflows.instances.states.${legacy}`, locale: "en" }] },
    ])
    assert.equal(registry.workflowInstanceState.isId(legacy), false)
  }
  for (const legacy of ["Running", "Error"]) {
    assert.deepEqual(workflowInstanceLabels.searchValues(legacy), [])
    assert.equal(registry.workflowInstanceState.id(legacy), undefined)
  }
})

test("lowercase keys map to canonical IDs and new English labels preserve fallback provenance", () => {
  assert.deepEqual(catalogs.accountMoveLabels.searchValues("Comptabilisé"), ["Posted"])
  assert.deepEqual(catalogs.reportLabels.searchValues("Généré"), ["Generated"])
  assert.deepEqual(catalogs.manufacturingOrderLabels.resolve("Planned", ["pt-BR"]).candidates, [
    { id: "Planned", sources: [{ key: "manufacturing.manufacturingOrders.states.Planned", locale: "en" }] },
  ])
  assert.deepEqual(catalogs.posOrderLabels.resolve("Payé", ["fr"]).candidates, [
    { id: "Paid", sources: [{ key: "pos.orders.states.Paid", locale: "fr" }] },
  ])
  assert.deepEqual(catalogs.posOrderLabels.resolve("Paid", ["pt-BR"]).candidates, [
    { id: "Paid", sources: [{ key: "pos.orders.states.Paid", locale: "en" }] },
  ])
})
