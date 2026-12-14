import assert from "node:assert/strict"
import test from "node:test"
import {
  defaultDuplicateActions,
  detectImportDuplicates,
  type ImportDuplicateMatch,
} from "./import-duplicate-detection"
import { detectContactDuplicatePairs } from "./contact-duplicate-detection"
import { wizardEntityByKey } from "./import-entities"

type Row = Record<string, unknown>

function detect(kind: string, previewRows: Row[], existing: Row[], mapping: Record<string, string> = {}) {
  const entity = wizardEntityByKey(kind)
  assert.ok(entity)
  const companyId = BigInt(String(existing[0]?.companyId ?? "3"))
  const organizationId = BigInt(String(existing[0]?.organizationId ?? "7"))
  const contacts = existing.map(row => ({ organizationId, companyId, ...row }))
  const products = existing.map(row => ({ organizationId, ...row }))
  return detectImportDuplicates({ entity, previewRows, mapping, contacts, products, scope: { organizationId, companyId } })
}

function checkReview(match: ImportDuplicateMatch) {
  assert.notEqual(match.confidence, "exact")
  assert.equal(match.existingId, "")
  assert.equal(defaultDuplicateActions([match])[0].action, "review")
}

test("name alone or name with company suggests a candidate without choosing an ID", () => {
  for (const kind of ["product", "contact", "vendor"]) {
    const row = { name: "  POULET entier ", company_id: "9" }
    const [match] = detect(kind, [row], [{ id: 17n, name: "Poulet entier", companyId: 9, isVendor: true }])
    checkReview(match)
    assert.equal(match.matchReason, "name")
    assert.equal(match.confidence, "weak")
    assert.deepEqual(match.candidateIds, ["17"])
    assert.equal(match.previewValues, row)
    assert.equal(row.name, "  POULET entier ")
  }
})

test("literal barcode and normalized SKU matches still require a decision without variant coverage", () => {
  const rows = [{ article: "0008" }, { article: "8" }, { barcode: "000123" }, { internal_reference: "Ab-12" }]
  const matches = detect(
    "product",
    rows,
    [
      { id: 1n, internalReference: "0008" },
      { id: "18446744073709551615", barcode: "000123" },
      { id: 3, sku: "Ab-12" },
    ],
    { article: "default_code" },
  )
  assert.deepEqual(
    matches.map((match) => [match.rowIndex, match.matchReason, match.existingId]),
    [
      [0, "sku", "1"],
      [1, "unverified", ""],
      [2, "barcode", "18446744073709551615"],
      [3, "sku", "3"],
    ],
  )
  assert.ok(defaultDuplicateActions(matches).every((item) => item.action === "review"))
  const [same, malformed] = detect("product", [{ sku: "ab-12" }, { barcode: 123 }, { sku: 8 }], [{ id: 1, sku: "Ab-12", barcode: "123" }])
  assert.equal(same.existingId, "1")
  checkReview(malformed)
})

test("a header redirected to another field cannot supply duplicate evidence", () => {
  const [match] = detect("product", [{ name: "Tea", sku: "A" }], [{ id: 1, name: "Tea", sku: "A" }], {
    sku: "description",
  })
  checkReview(match)
  assert.equal(match.matchReason, "name")
})

test("a shared code cannot override a conflicting product, scope, pack, cut, or variant", () => {
  const target = {
    id: 7,
    name: "Whole chicken 1 kg",
    companyId: 3n,
    organizationId: 2,
    variantId: 4,
    uomId: 9,
    sku: "0008",
    barcode: "0123",
    packSize: "1 kg",
    cut: "whole",
  }
  for (const [extra, expected] of [
    [{ product_id: 8 }, "record"],
    [{ company_id: 8 }, "company"],
    [{ organization_id: 8 }, "organization"],
    [{ variant_id: "5" }, "variantId"],
    [{ uom_id: 8 }, "unit"],
    [{ barcode: "123" }, "barcode"],
    [{ internal_reference: "8", barcode: "0123" }, "sku"],
    [{ name: "Whole chicken 2 kg" }, "name"],
    [{ name: "Half chicken 1 kg" }, "name"],
    [{ pack_size: "2 kg" }, "pack"],
    [{ cut: "breast" }, "cut"],
  ] as const) {
    const [match] = detect("product", [{ default_code: "0008", ...extra }], [target])
    checkReview(match)
    assert.equal(match.matchField, expected)
    assert.equal(match.confidence, "conflict")
  }
  const [unverified] = detect("product", [{ sku: "0008", company_id: 3 }], [{ id: 7, sku: "0008" }])
  checkReview(unverified)
  assert.equal(unverified.matchReason, "unverified")
})

test("all possible IDs are returned independently of order, even when one matches a stronger field", () => {
  const rows = [
    { id: "91", name: "Coffee" },
    { id: 77, sku: "K", name: "Coffee" },
    { id: 32, barcode: "BC" },
  ]
  const preview = [{ name: "Coffee", sku: "K", barcode: "BC" }]
  const [match] = detect("product", preview, rows)
  checkReview(match)
  assert.equal(match.matchReason, "multiple")
  assert.deepEqual(match.candidateIds, ["77", "32", "91"])
  assert.deepEqual(detect("product", preview, rows.reverse()), [match])

  const [split] = detect(
    "contact",
    [{ email: "one@a.test", ref: "REF" }],
    [
      { id: 2, email: "one@a.test" },
      { id: 1, ref: "REF" },
    ],
  )
  checkReview(split)
  assert.deepEqual(split.candidateIds, ["1", "2"])
})

test("invalid record IDs and unresolved candidates prevent automatic skip", () => {
  const preview = [{ sku: "A" }]
  for (const id of [
    null,
    undefined,
    "",
    " ",
    0,
    "0",
    -1,
    0.1,
    "1_2",
    "12,3",
    "x",
    {},
    { some: 1 },
    [],
    2 ** 53,
    "18446744073709551616",
  ]) {
    const [match] = detect("product", preview, [{ id, sku: "A" }])
    checkReview(match)
    assert.equal(match.matchReason, "missing_id")
    assert.deepEqual(match.candidateIds, [])
  }
  const [mixed] = detect("product", preview, [{ id: 1, sku: "A" }, { sku: "A" }])
  checkReview(mixed)
  assert.deepEqual(mixed.candidateIds, ["1"])
})

test("contact and vendor checks preserve exact email, external ref, and name with phone fallback", () => {
  const existing = {
    id: 88,
    is_vendor: true,
    name: "Ana",
    email: "a@b.test",
    phone: "",
    mobile: "+123",
    externalRef: "A-001",
    companyId: 3,
  }
  const matches = detect(
    "vendor",
    [{ email: " A@b.TEST " }, { ref: "A-001" }, { name: "ana", phone: "+123" }],
    [{ ...existing, id: 1, is_vendor: "false" }, existing],
  )
  assert.deepEqual(
    matches.map((match) => match.matchReason),
    ["email", "external_ref", "name_phone"],
  )
  assert.ok(defaultDuplicateActions(matches).every((item) => item.action === "review" && item.match.existingId === "88"))
  for (const extra of [{ company_id: "4" }, { ref: "a-001" }, { phone: "+124" }, { phone: 123 }, { ref: {} }]) {
    const [match] = detect("contact", [{ email: "a@b.test", ...extra }], [existing])
    checkReview(match)
    assert.equal(match.confidence, "conflict")
  }
  assert.deepEqual(detect("sale_order", [{ name: "Ana" }], [existing]), [])
})

const vocabulary = {
  organizationId: "7",
  companyId: "4097",
  revision: 3,
  entries: [{ term: "Poulet entier", label: "Whole chicken", productId: "9007199254740993" }],
}
const catalogProduct = {
  id: 9007199254740993n,
  name: "Whole chicken",
  organizationId: 7n,
  active: true,
  sku: "SKU-01",
  barcode: "0010",
  packSize: "2 kg",
  cut: "whole",
}

function withVocabulary(
  previewRows: Row[],
  products: Row[] = [catalogProduct],
  mapping: Record<string, string> = {},
  kind = "product",
) {
  const entity = wizardEntityByKey(kind)
  assert.ok(entity)
  return detectImportDuplicates({ entity, previewRows, mapping, contacts: products, products, vocabulary, scope: { organizationId: 7n, companyId: 4097n } })
}

test("company wording is scoped to the mapped product name and cannot silently skip even with an exact code", () => {
  const raw = { Article: "  POULET    ENTIER " }
  const matches = withVocabulary([raw, { name: "Poulet entier", sku: "SKU-01" }], [catalogProduct], {
    Article: "name",
  })
  assert.equal(matches.length, 2)
  assert.equal(matches[0].previewValues, raw)
  assert.equal(raw.Article, "  POULET    ENTIER ")
  for (const match of matches) {
    checkReview(match)
    assert.equal(match.matchReason, "vocabulary")
    assert.equal(match.confidence, "weak")
    assert.deepEqual(match.candidateIds, ["9007199254740993"])
    assert.deepEqual(match.vocabulary, { ...vocabulary.entries[0], revision: 3 })
  }
  assert.deepEqual(
    withVocabulary([
      { description: "Poulet entier" },
      { name: "Poulet entier 1kg" },
      { name: "Poulet-entier" },
      { name: "Poulet entier", company_id: "4098" },
      { name: "Poulet entier", organization_id: "8" },
    ]),
    [],
  )
  assert.deepEqual(withVocabulary([{ name: "Poulet entier" }], [catalogProduct], { name: "description" }), [])
  assert.deepEqual(withVocabulary([{ name: "Poulet entier" }], [catalogProduct], {}, "contact"), [])
})

test("a company term cannot reveal missing, inactive, renamed or out-of-scope catalog targets", () => {
  for (const products of [
    [],
    [catalogProduct, catalogProduct],
    [{ ...catalogProduct, active: false }],
    [{ ...catalogProduct, active: undefined }],
    [{ ...catalogProduct, organizationId: 8n }],
    [{ ...catalogProduct, organizationId: undefined }],
    [{ ...catalogProduct, companyId: 4098 }],
    [{ ...catalogProduct, name: "Half chicken" }],
    [{ ...catalogProduct, product_id: 93 }],
  ]) {
    assert.deepEqual(withVocabulary([{ name: "Poulet entier" }], products), [])
  }
})

test("company wording retains conflicting identifiers, variants and competing matches", () => {
  for (const [extra, expected] of [
    [{ sku: "SKU-02" }, "sku"],
    [{ barcode: "10" }, "barcode"],
    [{ product_id: 2 }, "record"],
    [{ pack_size: "1 kg" }, "pack"],
    [{ cut: "half" }, "cut"],
    [{ variant_id: "8" }, "variantId"],
  ] as const) {
    const [match] = withVocabulary([{ name: "Poulet entier", ...extra }])
    checkReview(match)
    assert.equal(match.matchField, expected)
    assert.equal(match.matchReason, expected === "variantId" ? "unverified" : "conflict")
    assert.equal(match.vocabulary?.revision, 3)
  }
  const [ambiguous] = withVocabulary(
    [{ name: "Poulet entier", sku: "OTHER" }],
    [catalogProduct, { id: 21, organizationId: 7n, sku: "OTHER" }],
  )
  checkReview(ambiguous)
  assert.equal(ambiguous.matchReason, "multiple")
  assert.equal(ambiguous.vocabulary?.productId, "9007199254740993")
  assert.deepEqual(ambiguous.candidateIds, ["21", "9007199254740993"])
})

test("every SKU alias is indexed, name conflicts and unverified variant coverage require review", () => {
  const product = { id: 44, name: "Old", code: " 0a ", defaultCode: "02", productVariantIds: [], productVariantCount: 0 }
  const rows = [{ internal_reference: "0A" }, { default_code: "02" }, { sku: "2" }]
  const [first, second, unknown] = detect("product", rows, [product])
  assert.deepEqual([first.existingId, second.existingId], ["44", "44"])
  assert.equal(unknown.matchField, "variantId")
  checkReview(unknown)
  const [renamed] = detect("product", [{ sku: "02", name: "New" }], [product])
  checkReview(renamed)
  assert.equal(renamed.matchField, "name")
  const [blank] = detect("product", [{ name: "Old", default_code: null }], [product], {
    name: "default_code", product_name: "name",
  })
  assert.equal(blank.matchReason, "name")
})

test("repeated, reserved, conflicting and malformed incoming SKUs require review even for an empty catalog", () => {
  const matches = detect("product", [
    { code: " a " }, { default_code: "A" }, { sku: "hist-42" },
    { sku: "X\tY" }, { internal_reference: "A1", sku: "A2" }, { sku: "new" },
  ], [])
  assert.deepEqual(matches.map(match => match.matchReason), ["repeated_sku", "repeated_sku", "conflict", "conflict", "conflict"])
  matches.forEach(checkReview)
})

test("CRM and imports agree on eligible identities and ignore stale or cross-company contacts", () => {
  const scope = { organizationId: 7n, companyId: 3n }
  const row = { ...scope, id: "9007199254740993", name: "Ana", email: "a@b.test", phone: "", mobile: "+123" }
  const contacts = [
    row, { ...row, id: "2", phone: "+123" }, { ...row, id: 3, deleted_at: 1 },
    { ...row, id: 4, mergeTargetId: 2 }, { ...row, id: 5, companyId: 4 }, { ...row, id: 6, organizationId: 2 },
  ]
  const many = Array.from({ length: 10_000 }, (_, i) => ({ ...scope, id: i + 10, email: i + "@unique.test" }))
  const pairs = detectContactDuplicatePairs([...contacts, ...many], scope)
  assert.deepEqual(pairs.map(p => [p.contactIdA, p.contactIdB, p.matchReason]), [["2", row.id, "email"]])
  const [match] = detect("contact", [{ email: row.email }], contacts)
  assert.deepEqual(match.candidateIds, ["2", row.id])
  assert.equal(detectContactDuplicatePairs([row, { ...row, id: 2, email: "" }], scope)[0].matchReason, "name + phone")
})
