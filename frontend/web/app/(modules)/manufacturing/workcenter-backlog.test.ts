import assert from "node:assert/strict"
import test from "node:test"
import { workcenterBacklog } from "./workcenter-backlog"

const scope = { organizationId: 7n, companyId: 9n }
const center = { ...scope, id: "21", name: "Mixing" }
const order = { ...scope, id: "9007199254740997", state: { tag: "Confirmed" }, workorderIds: [1, 2, 3, 4] }
const step = {
  ...scope,
  id: 1,
  productionId: order.id,
  workcenterId: center.id,
  state: "Pending",
  durationExpected: 35,
}
const sources = {
  ...scope,
  workcenters: [center, { ...center, id: "22", name: "Packing" }],
  productions: [order],
  workorders: [
    step,
    { ...step, id: 2, state: { Ready: [] } },
    { ...step, id: 3, state: "Progress", durationExpected: 98 },
    { ...step, id: 4, workcenterId: "22", durationExpected: 80 },
  ],
}

test("ranks waiting minutes, counts running work separately and links each production once", () => {
  const backlog = workcenterBacklog({
    ...sources,
    productions: [order, { ...order, id: "10", state: "Cancelled" }],
    workorders: [
      ...sources.workorders,
      { ...step, id: 7, productionId: "10" },
      { ...step, id: 9, companyId: 10n },
    ],
  })
  assert.deepEqual(
    backlog?.map(({ center, minutes }) => [center, minutes]),
    [
      ["Packing", 80],
      ["Mixing", 70],
    ],
  )
  assert.deepEqual(backlog?.[1], {
    id: "21",
    center: "Mixing",
    pending: 1,
    ready: 1,
    progress: 1,
    minutes: 70,
    orders: new Set([order.id]),
  })
})

test("missing durations remain unknown and missing children or ambiguous parent identities block the ranking", () => {
  const workorders = [{ ...step, durationExpected: undefined }, ...sources.workorders.slice(1)]
  assert.equal(workcenterBacklog({ ...sources, workorders })?.[1]?.minutes, null)
  assert.equal(workcenterBacklog({ ...sources, workorders: workorders.slice(1) }), null)
  assert.equal(workcenterBacklog({ ...sources, workorders: [...workorders, step] }), null)
  assert.equal(workcenterBacklog({ ...sources, productions: [order, order] }), null)
  assert.equal(workcenterBacklog({ ...sources, productions: [{ ...order, companyId: 10n }] }), null)
  assert.equal(workcenterBacklog({ ...sources, workcenters: [center] }), null)
  assert.deepEqual(workcenterBacklog({ ...sources, productions: [{ ...order, state: "Draft" }] }), [])
})
