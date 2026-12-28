import assert from "node:assert/strict"
import test from "node:test"
import { alphaImportCoverage } from "./alpha-import-discovery"
import {
  destinationActions,
  destinationLabel,
  matchingDestinations,
  taskPreviewCapability,
  type DestinationAccess,
} from "./import-destinations"
import type { ImportCapability } from "./import-workflow"

const access: DestinationAccess = {
  profile: "finance-alpha",
  companyId: 7,
  isAdmin: true,
  allowed: () => true,
}
const find = (id: string) => {
  const entry = alphaImportCoverage.find((item) => item.id === id)
  assert.ok(entry)
  return entry
}

test("all disconnected paths use registered owners or guided targets, leaving ten explicit holds", () => {
  assert.equal(alphaImportCoverage.length, 84)
  const disconnected = alphaImportCoverage.filter(
    (entry) => entry.savedTask.state === "not_connected",
  )
  assert.equal(disconnected.length, 47)
  const held: string[] = []
  const guided: string[] = []
  for (const entry of disconnected) {
    const { owner, wizard } = destinationActions(entry, access)
    if (!owner && !wizard) held.push(entry.id)
    if (owner) {
      const url = new URL(owner.href, "https://erp.test")
      assert.equal(url.origin, "https://erp.test")
      assert.equal(url.searchParams.get("companyId"), "7")
      assert.ok(
        entry.entryPoints.some(
          (point) =>
            (["products", "warehouse"].includes(point.surface)
              ? "/inventory"
              : "/" + point.surface) === url.pathname,
        ),
      )
    }
    if (wizard) guided.push(wizard.wizardKey)
    assert.equal(taskPreviewCapability(entry, entry.id, []), undefined)
  }
  assert.deepEqual(guided.sort(), [
    "account",
    "account_move",
    "budget",
    "hr_department",
    "hr_employee",
    "supplier_info",
    "tax_rate",
  ])
  assert.deepEqual(held.sort(), [
    "ai-harness",
    "ai-skills",
    "distributor",
    "forensics",
    "lot",
    "pos",
    "proposals",
    "purchasing_bill_links",
    "purchasing_receipts",
    "purchasing_returns",
  ])
})

test("recovery uses module tabs and enforces company, permission, and historical replay gates", () => {
  assert.equal(destinationLabel(find("uom")), "Units of measure")
  for (const [id, path] of Object.entries({
    uom: "/inventory?tab=products",
    warehouse: "/inventory?tab=warehouses",
    stock_quant: "/inventory?tab=stock",
    helpdesk_ticket: "/helpdesk?tab=tickets",
    helpdesk_sla: "/helpdesk?tab=slas",
    bank_statement_staging: "/accounting?tab=payment-operations",
    historical_documents_for_payment_replay: "/accounting?tab=journal-entries",
  })) {
    const entry = find(id)
    assert.equal(destinationActions(entry, access).owner?.href, path + "&companyId=7")
    assert.equal(destinationActions(entry, { ...access, allowed: () => false }).owner, undefined)
    assert.deepEqual(destinationActions(entry, { ...access, companyId: NaN }), {})
  }
  assert.equal(
    destinationActions(find("historical_documents_for_payment_replay"), {
      ...access,
      allowed: (resource) => resource !== "payment_reconciliation",
    }).owner,
    undefined,
  )
  assert.equal(
    destinationActions(find("account"), {
      ...access,
      allowed: (resource) => resource !== "account_account",
    }).wizard,
    undefined,
  )
  assert.equal(destinationActions(find("stock_quant"), access).wizard, undefined)
})

test("only matching runtime capabilities can return a source group to task preview", () => {
  const inventory: ImportCapability = {
    key: "inventory_count_backfill",
    label: "Counts",
    module: "warehouse",
    targetEntities: ["source_observation"],
    requiredFacts: ["location"],
    readiness: "reviewed_records",
    blockingReason: null,
    destination: "/untrusted",
  }
  const entry = find(inventory.key)
  assert.deepEqual(matchingDestinations("source_observation", [inventory]), [entry])
  assert.deepEqual(matchingDestinations("mrp_bom"), [find("bom")])
  assert.deepEqual(matchingDestinations("unknown"), [])
  assert.equal(taskPreviewCapability(entry, "source_observation", [inventory]), inventory)
  assert.equal(taskPreviewCapability(entry, "source_observation"), undefined)
  assert.equal(taskPreviewCapability(entry, "product", [inventory]), undefined)
  for (const patch of [
    { blockingReason: "On hold" },
    { module: "sales" },
    { readiness: "evidence_only" as const },
    { key: "shop_sales_backfill" },
  ]) {
    assert.equal(
      taskPreviewCapability(entry, "source_observation", [{ ...inventory, ...patch }]),
      undefined,
    )
  }
  assert.equal(
    destinationActions(entry, access).owner?.href,
    "/inventory?tab=recorded-counts&companyId=7",
  )
})
