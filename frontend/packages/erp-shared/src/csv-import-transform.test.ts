import assert from "node:assert/strict"
import test from "node:test"

import {
  buildCanonicalCsv,
  escapeCsvField,
  hasUnresolvedImportChoices,
  reviewImportMapping,
  type ImportMappingChoice,
} from "./csv-import-transform"

test("escapeCsvField quotes commas", () => {
  assert.equal(escapeCsvField("hello, world"), '"hello, world"')
})

test("buildCanonicalCsv maps headers and metadata extras", () => {
  const csv = buildCanonicalCsv(
    ["Product Name", "Legacy Code", "Region"],
    [
      ["Widget", "W-1", "EU"],
      ["Gadget", "G-2", "US"],
    ],
    {
      "Product Name": "name",
      "Legacy Code": "default_code",
      Region: "metadata.extra.region",
    },
  )

  const lines = csv.split("\n")
  assert.equal(lines[0], "default_code,metadata,name")
  assert.match(lines[1], /Widget/)
  assert.match(lines[1], /W-1/)
  assert.match(lines[1], /EU/)
})

test("holds override stale mappings and require an offered target or explicit skip", () => {
  const choices: ImportMappingChoice[] = [
    {
      column_index: 0,
      source_column: "Code",
      reason: "ambiguous_alias",
      candidate_fields: ["sku", "barcode"],
    },
    { column_index: 1, source_column: "Status", reason: "read_only_state", candidate_fields: [] },
  ]
  const mapping = reviewImportMapping({ Code: "sku", Status: "status", Name: "name" }, choices, {
    Ignore: "__skip__",
  })
  assert.deepEqual(mapping, { Name: "name", Ignore: "__skip__" })
  assert.equal(hasUnresolvedImportChoices(mapping, choices), true)
  assert.equal(hasUnresolvedImportChoices({ Code: "other", Status: "__skip__" }, choices), true)
  assert.equal(hasUnresolvedImportChoices({ Code: "sku", Status: "state" }, choices), true)
  assert.equal(hasUnresolvedImportChoices({ Code: "sku", Status: "__skip__" }, choices), false)
  assert.equal(hasUnresolvedImportChoices(mapping), false)
})

test("duplicate destinations cannot silently discard a column, including metadata", () => {
  const choices: ImportMappingChoice[] = ["A", "B"].map((source_column, column_index) => ({
    column_index,
    source_column,
    reason: "duplicate_target",
    candidate_fields: [],
  }))
  const A = "metadata.extra.region"
  assert.equal(hasUnresolvedImportChoices({ A, B: A }, choices), true)
  assert.equal(hasUnresolvedImportChoices({ A, B: "__skip__" }, choices), false)
  assert.equal(hasUnresolvedImportChoices({ A, B: "city" }, choices), false)
  const repeated: ImportMappingChoice[] = choices.map((choice) => ({
    ...choice,
    source_column: "A",
    reason: "duplicate_header",
  }))
  assert.equal(hasUnresolvedImportChoices({ A: "name" }, repeated), true)
  assert.equal(hasUnresolvedImportChoices({ A: "__skip__" }, repeated), false)
})

test("an inherited name never clears a hold", () => {
  const choice: ImportMappingChoice = {
    column_index: 0,
    source_column: "constructor",
    reason: "stale_target",
    candidate_fields: [],
  }
  assert.equal(hasUnresolvedImportChoices({}, [choice]), true)
})
