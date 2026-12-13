import { readFileSync } from "node:fs"
import { numericFormId, optionalFormId, requiredFormId } from "@lumiere/erp-shared/u64"
import {
  toCreateInventoryAdjustmentParamsFromForm,
  toCreateStockMoveParams,
  toCreateStockPickingParamsFromForm,
  toCreateStockQuantParamsFromForm,
} from "./inventory-ext-params"

import assert from "node:assert/strict"
import test from "node:test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { toCreatePartnerBankParams, toUpdatePartnerBankParams } from "./purchasing-partner-bank-params"
import { toCreateDeliveryCarrierParams, toCreateLoyaltyProgramParams, toCreatePaymentMethodParams, toCreateShippingMethodParams } from "./sales-logistics-params"
import { toConvertLeadParams, toCreateActivityParams, toCreateLeadParams, toCreateOpportunityParams } from "./crm-create-params"
import { toUpdateContactCategoryParamsFromForm, toUpdateOpportunityParams, toUpdateOpportunityStageParams } from "./crm-update-params"
import { chatterTargetFromRow, requireRecordId, withRecordId } from "./record-chatter"
import { parseU64IdList } from "./id-list"

const large = "9007199254740993"
const max = "18446744073709551615"
const invalid = ["18446744073709551616", 2 ** 53, -1, 0, "0", "1.5", 1.5, "1 2", "1_2", "1,2", "1e2", "0x10", false, {}, []]
const activity = { summary: "Check in", activityTypeId: "4", dateDeadline: "2026-10-29" }

test("typed payloads preserve large, bounded decimal IDs, and numeric-only transport rejects unsafe ones", () => {
  for (const raw of [large, max]) {
    const id = BigInt(raw)
    const bank = toCreatePartnerBankParams({ partnerId: raw, currencyId: raw, accNumber: "123" })
    assert.equal(bank?.partnerId, id)
    assert.equal(bank?.currencyId, id)
    assert.equal(toUpdatePartnerBankParams({ bankId: raw })?.bankId, id)
    assert.equal(toCreateDeliveryCarrierParams({ name: "D", productId: raw, currencyId: raw })?.currencyId, id)
    assert.equal(toCreateShippingMethodParams({ name: "D", productId: raw })?.productId, id)
    assert.equal(toCreatePaymentMethodParams({ name: "D", journalId: raw })?.journalId, id)
    assert.equal(toCreateLoyaltyProgramParams({ name: "D", currencyId: raw })?.currencyId, id)
    assert.equal(toCreateLeadParams({ contactName: "D", teamId: raw })?.teamId, id)
    assert.equal(toCreateOpportunityParams({ name: "D", stageId: raw })?.stageId, id)
    assert.equal(toUpdateOpportunityStageParams({ stageId: raw })?.stageId, id)
    assert.deepEqual(toUpdateOpportunityParams({ partnerId: raw }), { partnerId: id })
    assert.equal(toCreateActivityParams({ ...activity, resModel: "lead", resId: raw })?.target?.value, id)
    assert.ok(bank)
    assert.throws(() => stdbParamsToJson(bank, "CreatePartnerBankParams"), /MAX_SAFE_INTEGER/)
  }
  assert.deepEqual(parseU64IdList(large + ";" + max), [BigInt(large), BigInt(max)])
})

test("malformed fields block the whole mutation, including optional references on a valid patch", () => {
  for (const id of invalid) {
    assert.equal(toCreatePartnerBankParams({ partnerId: 7, currencyId: id, accNumber: "123" }), null)
    assert.equal(toUpdatePartnerBankParams({ bankId: id }), null)
    assert.equal(toCreateDeliveryCarrierParams({ name: "D", productId: id, currencyId: 1 }), null)
    assert.equal(toCreatePaymentMethodParams({ name: "D", journalId: id }), null)
    assert.equal(toCreateLeadParams({ contactName: "D", stageId: id }), null)
    assert.equal(toCreateOpportunityParams({ name: "D", stageId: id }), null)
    assert.equal(toUpdateOpportunityStageParams({ stageId: id }), null)
    assert.equal(toUpdateOpportunityParams({ partnerId: id, description: "D" }), null)
    assert.equal(toUpdateContactCategoryParamsFromForm({ parentId: id, name: "D" }), null)
    assert.equal(toConvertLeadParams({ createContact: true, companyId: id }), null)
    assert.equal(toCreateActivityParams({ ...activity, resModel: "lead", resId: id }), null)
    assert.throws(() => parseU64IdList([id]))
  }
})

test("blank optional references stay omitted and partial activity targets are rejected", () => {
  for (const id of ["", "  ", null, undefined]) {
    assert.equal(toCreatePaymentMethodParams({ name: "D", journalId: id })?.journalId, undefined)
    assert.deepEqual(toUpdateOpportunityParams({ description: "D", stageId: id, partnerId: id }), { description: "D" })
    assert.equal(toCreateActivityParams({ ...activity, resModel: "lead", resId: id }), null)
  }
  assert.equal(toCreateActivityParams({ ...activity, resId: large }), null)
  assert.equal(toCreateActivityParams(activity)?.target, undefined)
})

test("chatter content and mutation dispatch require the same unambiguous record target", () => {
  const calls: bigint[] = []
  const open = withRecordId(id => calls.push(id))
  for (const id of [...invalid, undefined, { some: 0n }, { some: "1_2" }]) {
    for (const row of [{ id }, { Id: id }]) {
      assert.equal(chatterTargetFromRow("crm", "leads", row), null)
      assert.equal(open(row), null)
      assert.throws(() => calls.push(requireRecordId(row)))
    }
  }
  assert.deepEqual(calls, [])
  const row = { Id: { some: large }, name: "D" }
  open(row)
  assert.equal(chatterTargetFromRow("crm", "leads", row)?.resId, BigInt(large))
  assert.deepEqual(calls, [BigInt(large)])
})

test("stock moves, pickings, adjustments and quants retain exact references until SATS conversion", () => {
  const values = { companyId: BigInt(large), productId: large, productUom: max, locationId: max, locationDestId: 7, name: "test", quantity: 3 }
  const move = toCreateStockMoveParams(values)
  assert.equal(move.productId, BigInt(large))
  assert.equal(move.productTmplId, BigInt(large))
  assert.equal(move.locationId, BigInt(max))
  assert.equal(move.companyId, BigInt(large))
  assert.throws(() => stdbParamsToJson(move, "CreateStockMoveParams"), /MAX_SAFE_INTEGER/)
  const picking = toCreateStockPickingParamsFromForm({ ...values, pickingTypeId: large })
  assert.equal(picking?.pickingTypeId, BigInt(large))
  assert.equal(picking?.locationId, BigInt(max))
  const adjustment = toCreateInventoryAdjustmentParamsFromForm({ productId: large, locationId: max, bookQuantity: 3 }, 3n)
  assert.equal(adjustment?.locationId, BigInt(max))
  assert.equal(toCreateStockQuantParamsFromForm(values)?.productId, BigInt(large))
  assert.equal(numericFormId("7"), 7)
  assert.equal(optionalFormId(""), undefined)
  assert.throws(() => numericFormId(large))
  for (const id of invalid) {
    assert.throws(() => optionalFormId(id))
    assert.throws(() => requiredFormId(id))
  }
})

test("migration guard keeps exact record IDs out of lossy numeric conversions", () => {
  const paths = [
    "./crm-create-params.ts", "./crm-update-params.ts", "./sales-logistics-params.ts",
    "./purchasing-partner-bank-params.ts", "./record-chatter.ts", "./inventory-ext-params.ts",
    "../app/(modules)/crm/crm-client.tsx", "../app/(modules)/inventory/inventory-client.tsx",
    "../app/(modules)/inventory/production-lot-tab-actions.ts",
    "../app/(modules)/inventory/production-serial-tab-actions.ts",
    "../app/(modules)/inventory/stock-move-tab-actions.ts",
    "../app/(modules)/inventory/inventory-count-tab-actions.ts",
    "../../packages/query-hooks/src/hooks/inventory/stock-operations.ts",
    "../../packages/query-hooks/src/hooks/inventory/products.ts",
  ]
  const lossyId = /\b(?:Number|formNumber|parseInt|parseFloat)\s*\(\s*(?:\w+\.)*(?:\w*Id|id|productRaw|uomRaw|locRaw|categRaw)\b/
  for (const path of paths) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8")
    assert.doesNotMatch(source, lossyId, path)
  }
})
