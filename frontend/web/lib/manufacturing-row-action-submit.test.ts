import assert from "node:assert/strict"
import test from "node:test"
import type { ManufacturingMutations } from "@lumiere/query-hooks/hooks/manufacturing"
import { manufacturingWorkcenterRowActionForm } from "@lumiere/ui/lib/manufacturing-row-action-forms"
import { submitManufacturingRowAction } from "./manufacturing-row-action-submit"

test("row submit returns exact canonical results for output, close, scrap and byproduct", async () => {
  for (const [tab, field, action, mutation, values, resource] of [
    ["orders", "moAction", "produce", "produceMo", { moRecordId: "3", produceQty: 1 }, "mrp-productions"],
    ["orders", "moAction", "finish", "finishMo", { moRecordId: "3" }, "mrp-productions"],
    ["orders", "moAction", "scrap_output", "scrapFinishedOutput", { moRecordId: "3", scrapLocationId: "4", scrapQuantity: 1 }, "stock-moves"],
    ["boms", "bomAction", "add_byproduct", "createBomByproduct", { bomRecordId: "3", byproductProductId: "4", byproductUomId: "5", byproductQuantity: 1, byproductCostShare: 20 }, "mrp-bom-byproducts"],
  ] as const) {
    const outcome = { kind: "already-applied", ref: { resource, id: "19" } } as const
    let calls = 0
    const mutations = { [mutation]: { mutateAsync: async () => { calls++; return outcome } } } as unknown as ManufacturingMutations
    assert.equal(await submitManufacturingRowAction(tab, { ...values, [field]: action }, mutations), outcome)
    assert.equal(calls, 1)
  }
})

test("denied or unresolved mutation errors propagate without success results", async () => {
  const denied = new Error("Access denied")
  const mutations = { finishMo: { mutateAsync: async () => { throw denied } } } as unknown as ManufacturingMutations
  await assert.rejects(submitManufacturingRowAction("orders", { moAction: "finish", moRecordId: "3" }, mutations), error => error === denied)
})

test("workcenter rates accept an explicitly configured zero but reject missing, negative or invalid rates", async () => {
  let calls = 0
  const mutations = { configureWorkcenterCostRate: { mutateAsync: async (input: { workcenterId: bigint; hourlyRate: number }) => { calls++; assert.equal(input.workcenterId, 18446744073709551615n); assert.equal(input.hourlyRate, 0) } } } as unknown as ManufacturingMutations
  const values = { wcRecordId: "18446744073709551615", wcAction: "configure_cost_rate", wcHourlyRate: 0 }
  await submitManufacturingRowAction("workcenters", values, mutations)
  for (const rate of [undefined, "", -1, Infinity, "NaN"]) await assert.rejects(submitManufacturingRowAction("workcenters", { ...values, wcHourlyRate: rate }, mutations))
  assert.equal(calls, 1)
})

test("a new routing step offers existing steps by name and sends the chosen ones as ids", async () => {
  const options = [{ value: "4", label: "Cut (#4)" }, { value: "9", label: "Sew (#9)" }]
  const form = manufacturingWorkcenterRowActionForm(((key: string) => key) as never, { recordId: "3", defaultName: "", iotDeviceOptions: [], routingOperationOptions: options })
  const field = form.sections.flatMap((section) => section.fields).find((entry) => entry.name === "routingBlockedByIds")
  assert.deepEqual(field?.type === "multiselect" && field.options, options)
  const sent: unknown[] = []
  const mutations = { createRoutingWorkcenter: { mutateAsync: async (input: { blockedByOperationIds: number[] }) => { sent.push(input.blockedByOperationIds) } } } as unknown as ManufacturingMutations
  for (const chosen of [["4", "9"], [], undefined])
    await submitManufacturingRowAction("workcenters", { wcRecordId: "3", wcAction: "create_routing", routingOpName: "Pack", routingBlockedByIds: chosen }, mutations)
  assert.deepEqual(sent, [[4, 9], [], []])
})
