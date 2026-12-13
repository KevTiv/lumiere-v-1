import assert from "node:assert/strict"
import test from "node:test"
import {
  expenseState,
  expenseSheetState,
  fiscalYearState,
  fleetInspectionOutcome,
  fleetVehicleStatus,
  hrContractState,
  hrLeaveState,
  hrPayslipState,
  projectTaskState,
  purchaseInvoiceStatus,
  purchaseOrderState,
  purchaseOrderLineState,
  purchaseRequisitionState,
  saleOrderState,
} from "../../erp-shared/src/state-registry"
import { i18n, resources, type SupportedLanguage } from "../src/config"
import {
  expenseLabels,
  expenseSheetLabels,
  fiscalYearLabels,
  fleetInspectionLabels,
  fleetVehicleLabels,
  hrContractLabels,
  hrLeaveLabels,
  hrPayslipLabels,
  projectTaskLabels,
  purchaseInvoiceLabels,
  purchaseOrderLabels,
  purchaseOrderLineLabels,
  purchaseRequisitionLabels,
  saleOrderLabels,
} from "@lumiere/i18n/state-labels"
import { collectLabels } from "../../../scripts/generate-state-labels.mjs"
import index from "../src/generated-state-labels.json"

const locales = Object.keys(resources) as SupportedLanguage[]

test("the approved vocabulary retains every candidate and only reviewed collisions", (context) => {
  const collisions = new Set<string>()
  for (const [name, catalog] of [
    ["saleOrderState", saleOrderLabels],
    ["fiscalYearState", fiscalYearLabels],
    ["purchaseOrderState", purchaseOrderLabels],
    ["purchaseInvoiceStatus", purchaseInvoiceLabels],
    ["purchaseOrderLineState", purchaseOrderLineLabels],
    ["purchaseRequisitionState", purchaseRequisitionLabels],
    ["expenseState", expenseLabels],
    ["expenseSheetState", expenseSheetLabels],
    ["fleetVehicleStatus", fleetVehicleLabels],
    ["fleetInspectionOutcome", fleetInspectionLabels],
    ["hrLeaveState", hrLeaveLabels],
    ["hrContractState", hrContractLabels],
    ["hrPayslipState", hrPayslipLabels],
    ["projectTaskState", projectTaskLabels],
  ] as const) {
    for (const [id, label] of Object.entries(index.domains[name].labels)) {
      for (const [locale, text] of Object.entries(label.translations)) {
        const result = catalog.resolve(text, [locale as SupportedLanguage])
        assert.ok(result.candidates.some((candidate) => candidate.id === id))
        if (result.kind === "ambiguous") {
          collisions.add(
            `${catalog.field} ${locale} ${text} → ${result.candidates.map((item) => item.id).join(", ")}`,
          )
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
  for (const [domain, catalog] of [
    [saleOrderState, saleOrderLabels],
    [fiscalYearState, fiscalYearLabels],
    [purchaseOrderState, purchaseOrderLabels],
    [purchaseInvoiceStatus, purchaseInvoiceLabels],
    [purchaseOrderLineState, purchaseOrderLineLabels],
    [purchaseRequisitionState, purchaseRequisitionLabels],
    [expenseState, expenseLabels],
    [expenseSheetState, expenseSheetLabels],
    [fleetVehicleStatus, fleetVehicleLabels],
    [fleetInspectionOutcome, fleetInspectionLabels],
    [hrLeaveState, hrLeaveLabels],
    [hrContractState, hrContractLabels],
    [hrPayslipState, hrPayslipLabels],
    [projectTaskState, projectTaskLabels],
  ] as const) {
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
  assert.equal(saleOrderLabels.label("Cancelled", i18n.getFixedT("fr")), "Annulé")
  const values = (language: SupportedLanguage) =>
    saleOrderLabels.options(i18n.getFixedT(language)).map((item) => item.value)
  assert.deepEqual(values("fr"), ["Draft", "Sent", "ToApprove", "Sale", "Done", "Cancelled"])
  assert.deepEqual(values("rw"), values("fr"))
  assert.deepEqual(saleOrderState.decode("Annulé"), { kind: "unknown" })
})

test("raw fiscal-year homonyms remain ambiguous and give distinct choices", () => {
  for (const [locale, text] of [
    ["rw", "Byafunzwe"],
    ["rw-x-en", "Byafunzwe"],
    ["rw-x-fr", "Byafunzwe"],
    ["sw", "Imefungwa"],
  ] as const) {
    const result = fiscalYearLabels.resolve(text, [locale])
    assert.equal(result.kind, "ambiguous")
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.id),
      ["Closed", "Locked"],
    )
    assert.equal(result.candidates[0].sources[0].locale, locale === "sw" ? "sw" : "rw")
    const t = i18n.getFixedT(locale)
    assert.notEqual(fiscalYearLabels.label("Closed", t), fiscalYearLabels.label("Locked", t))
    assert.equal(saleOrderLabels.resolve(text, [locale]).kind, "unknown")
  }
})

test("matching keeps original spelling and source provenance, with no phrase or accent guessing", () => {
  const raw = "  A\u0300    APPROUVER "
  const result = saleOrderLabels.resolve(raw, ["en", "rw", "fr"])
  assert.equal(result.kind, "matched")
  assert.equal(result.id, "ToApprove")
  assert.equal(result.input, raw)
  assert.deepEqual(result.candidates[0].sources, [
    { key: "sales.salesOrders.states.ToApprove", locale: "fr" },
  ])
  assert.equal(saleOrderLabels.resolve("Annulé", ["en"]).kind, "unknown")
  assert.equal(saleOrderLabels.resolve("annule", ["fr"]).kind, "unknown")
  assert.equal(saleOrderLabels.resolve("not confirmed", ["en"]).kind, "unknown")
  assert.equal(saleOrderLabels.resolve("Confirmé", []).kind, "unknown")
  assert.equal(saleOrderLabels.resolve("constructor", ["en"]).kind, "unknown")
  assert.equal(fiscalYearLabels.resolve("Umwaka w'ibaruramari warafunzwe", ["rw"]).kind, "matched")
})

test("partial packs preserve English provenance and repeated locales do not duplicate matches", () => {
  const result = saleOrderLabels.resolve("Confirmed", ["pt-BR", "en", "pt-BR"])
  assert.equal(result.kind, "matched")
  assert.deepEqual(result.candidates, [
    { id: "Sale", sources: [{ key: "sales.salesOrders.states.Sale", locale: "en" }] },
  ])
})

test("the compiler rejects missing IDs, competing aliases and interpolated labels", () => {
  const domain = { field: "order.state", ids: ["Cancelled"], aliases: { Cancel: "Cancelled" } }
  const compile = (states: Record<string, string>) =>
    collectLabels("order", domain, { en: { order: { states } } })
  assert.throws(() => compile({}), /Missing state label/)
  assert.throws(() => compile({ Cancel: "Cancelled", Cancelled: "Cancelled" }), /duplicate state label/)
  assert.throws(() => compile({ Cancel: "Cancelled by {{name}}" }), /Invalid state label/)
  assert.notEqual(compile({ Cancel: "Cancelled" }).revision, compile({ Cancel: "Canceled" }).revision)
})

test("identical purchasing and expense labels resolve only within their registered field", () => {
  const purchase = purchaseOrderLabels.resolve("Commande fournisseur", ["fr"])
  assert.equal(purchase.kind, "matched")
  assert.equal(purchase.id, "Purchase")
  assert.equal(purchaseOrderLabels.resolve("Approuvé", ["fr"]).kind, "unknown")
  for (const labels of [purchaseRequisitionLabels, expenseLabels, expenseSheetLabels]) {
    const result = labels.resolve("Approuvé", ["fr"])
    assert.equal(result.kind, "matched")
    assert.equal(result.id, "Approved")
    assert.equal(result.field, labels.field)
  }
  assert.equal(purchaseOrderState.id("Approved"), undefined)
  assert.equal(expenseSheetState.id("Approuvé"), undefined)
})

test("purchase invoice status uses its own keys and preserves fallback provenance", () => {
  const result = purchaseInvoiceLabels.resolve("Partially billed", ["pt-BR"])
  assert.deepEqual(result.candidates, [
    { id: "Partial", sources: [{ key: "purchasing.purchaseOrders.invoiceStatus.Partial", locale: "en" }] },
  ])
  assert.equal(purchaseOrderLabels.resolve("Partially billed", ["en"]).kind, "unknown")
})

test("Fleet casing and legacy HR and task keys resolve within their field", () => {
  assert.deepEqual(fleetVehicleLabels.resolve("À l’arrêt", ["fr"]).candidates, [
    { id: "Idle", sources: [{ key: "fleet.workspace.status.idle", locale: "fr" }] },
  ])
  assert.deepEqual(fleetInspectionLabels.resolve("Attention required", ["rw"]).candidates, [
    { id: "AttentionRequired", sources: [{ key: "fleet.lifecycle.outcomes.attentionRequired", locale: "en" }] },
  ])
  assert.deepEqual(hrLeaveLabels.resolve("Cancelled", ["pt-BR"]).candidates, [
    { id: "Cancelled", sources: [{ key: "hr.leaveCancellation.cancelled", locale: "en" }] },
  ])
  assert.deepEqual(projectTaskLabels.resolve("Changes Requested", ["en"]).candidates, [
    { id: "ChangesRequested", sources: [{ key: "projects.tasks.states.ChangesRequested", locale: "en" }] },
  ])
  assert.equal(projectTaskState.id("Changes"), undefined)
  assert.deepEqual(hrLeaveLabels.searchValues("Approved"), ["Validated"])
  assert.deepEqual(projectTaskLabels.searchValues("Approved"), ["Approved"])
})
