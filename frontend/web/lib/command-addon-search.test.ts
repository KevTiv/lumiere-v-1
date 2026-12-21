import assert from "node:assert/strict"
import test from "node:test"
import { canOpenAddonCommand, parseAddonCommand, readAddonTarget } from "./command-addon-search"

const scope = { actorId: "actor", organizationId: 9, companyId: 7 }
const signal = new AbortController().signal
const fallback = (_key: string, { defaultValue }: { defaultValue: string }) => defaultValue

test("add-on searches need an action and preserve the original localized reference", () => {
  for (const query of ["B12", "SO-1042", "weigh flock", "credit hold", "delivery exceptions"]) {
    assert.equal(parseAddonCommand(query, fallback), undefined)
  }
  assert.equal(parseAddonCommand("flock costs B12", fallback)?.command.key, "flockCosts")
  assert.equal(parseAddonCommand("credit hold SO-1042", fallback)?.command.key, "creditHold")
  assert.equal(parseAddonCommand("delivery issue SO-1042", fallback)?.command.key, "delivery")
  const found = parseAddonCommand("  pesee   BêtA-12  ", (key, options) =>
    key.endsWith("weighIn.aliases") ? "mesure|pesée" : options.defaultValue)
  assert.equal(found?.command.key, "weighIn")
  assert.equal(found?.reference, "BêtA-12")
})

test("each action requires access to the owning page and the native operation", () => {
  const deny = (permission: string) => (resource: string, action: string) => ({
    allowed: `${resource}:${action}` !== permission,
  })
  assert.equal(canOpenAddonCommand("weighIn", deny("farm_batch:write")), false)
  assert.equal(canOpenAddonCommand("flockCosts", deny("farm_batch:write")), true)
  assert.equal(canOpenAddonCommand("flockCosts", deny("account_move_line:read")), false)
  assert.equal(canOpenAddonCommand("creditHold", deny("partner_credit_control:read")), false)
  assert.equal(canOpenAddonCommand("delivery", deny("stock_picking:read")), false)
  assert.equal(canOpenAddonCommand("creditHold", deny("account_payment:read")), true)
})

function lookup(query: string, ...requests: [string, Response][]) {
  const match = parseAddonCommand(query, fallback)
  assert.ok(match)
  return readAddonTarget(match.command.key, match.reference, scope, signal, async (input, init) => {
    const request = requests.shift()
    assert.ok(request)
    assert.equal(input, request[0])
    assert.equal(init?.method ?? "GET", "GET")
    assert.equal(init?.cache, "no-store")
    assert.equal(init?.signal, signal)
    return request[1]
  })
}

test("Farm Batches uses the authorized resolver for both native destinations", async () => {
  const path = "/api/farm-batches/resolve?reference=B12&companyId=7"
  const resolved = () => Response.json({ data: { id: "91" } })
  assert.deepEqual(await lookup("weigh flock B12", [path, resolved()]), {
    href: "/farm-batches/91?form=new-event&eventKind=weighIn",
  })
  assert.deepEqual(await lookup("flock costs B12", [path, resolved()]), { href: "/farm-batches/91?view=costs" })
  assert.equal(await lookup("flock costs B12", [path, new Response(null, { status: 404 })]), null)
  await assert.rejects(lookup("weigh flock B12", [path, new Response(null, { status: 403 })]), /unavailable/)
  await assert.rejects(lookup("weigh flock B12", [path, Response.json({ data: { id: "../settings" } })]), /Invalid/)
})

test("invalid or cancelled lookups never reach the server", async () => {
  assert.equal(await lookup(`weigh flock ${"B".repeat(129)}`), null)
  await assert.rejects(readAddonTarget("creditHold", "SO-1042", scope, AbortSignal.abort(), () => assert.fail()), {
    name: "AbortError",
  })
})

const orderSearch = "/api/authoritative-search/sale-orders?companyId=7&label=SO-1042"
const orderRead = "/api/authoritative/sale-orders/42?companyId=7"
const owner = { companyId: 7, organizationId: 9 }
const order = { ...owner, id: 42, reference: "SO-1042", partnerId: 11, state: "Sale" }
const hold = { ...owner, id: 18, partnerId: 11, paymentHold: true }
const exception = { href: "/distributor?exception=7%3A42" }
const searchOnly = { href: "/distributor?q=SO-1042", searchOnly: true }

function exceptionLookup(credit: boolean, data: unknown[], record = order) {
  const resource = credit ? "partner-credit-holds" : "stock-pickings"
  return lookup(credit ? "credit hold SO-1042" : "delivery issue SO-1042",
    [orderSearch, Response.json({ status: "match", id: 42 })],
    [orderRead, Response.json({ data: record })],
    [`/api/query/${resource}?companyId=7&limit=201`, Response.json({ data })])
}

test("a credit hold must still apply to this order, partner and company", async () => {
  assert.deepEqual(await exceptionLookup(true, [hold]), exception)
  for (const change of [{ partnerId: 12 }, { companyId: 8 }, { organizationId: 8 }, { paymentHold: false }]) {
    assert.equal(await exceptionLookup(true, [{ ...hold, ...change }]), null)
  }
  for (const change of [{ id: 43 }, { reference: "SO-104" }, { companyId: 8 }, { state: "Draft" }]) {
    assert.equal(await exceptionLookup(true, [hold], { ...order, ...change }), null)
  }
})

test("native numeric order and partner IDs survive beyond Number.MAX_SAFE_INTEGER", async () => {
  const id = "9007199254740993"
  const rawOrder = `{"data":{"organizationId":9,"companyId":7,"id":${id},"reference":"SO-1042","partnerId":${id},"state":"Sale"}}`
  const result = await lookup("credit hold SO-1042",
    [orderSearch, new Response(`{"status":"match","id":${id}}`)],
    [`/api/authoritative/sale-orders/${id}?companyId=7`, new Response(rawOrder)],
    ["/api/query/partner-credit-holds?companyId=7&limit=201", Response.json({ data: [{ ...hold, partnerId: id }] })])
  assert.deepEqual(result, { href: `/distributor?exception=7%3A${id}` })
})

test("a delivery exception is never offered for a completed handoff", async () => {
  const picking = { ...owner, id: 32, saleId: 42, state: "Done", isReturn: false }
  assert.deepEqual(await exceptionLookup(false, []), exception)
  assert.deepEqual(await exceptionLookup(false, [{ ...picking, state: "Assigned" }]), exception)
  assert.equal(await exceptionLookup(false, [picking]), null)
  for (const change of [{ saleId: undefined }, { companyId: 8 }, { state: undefined }, { isReturn: undefined }]) {
    assert.deepEqual(await exceptionLookup(false, [{ ...picking, ...change }]), searchOnly)
  }
})

test("truncated or ambiguous results offer a scoped search without claiming an exception", async () => {
  for (const status of ["ambiguous", "empty"]) {
    assert.deepEqual(await lookup("credit hold SO-1042", [orderSearch, Response.json({ status })]), searchOnly)
  }
  assert.deepEqual(await exceptionLookup(true, Array(201).fill(hold)), searchOnly)
  await assert.rejects(exceptionLookup(false, [null]), /Invalid/)
})
