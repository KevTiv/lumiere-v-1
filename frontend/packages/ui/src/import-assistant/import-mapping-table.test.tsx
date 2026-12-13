import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, onTestFinished, vi } from "vitest"
import type { ImportAnalyzeResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { ImportMappingTable, mappingRecordFromAnalysis } from "./import-mapping-table"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(cleanup)

const analysis: ImportAnalyzeResponse = {
  target_entity: "sale_order",
  mappings: [{ source_column: "Code", target_field: "legacy", confidence: 1 }],
  unmapped_target_fields: ["sku", "barcode", "city"],
  unmapped_source_columns: ["Status"],
  metadata_suggestions: [{ source_column: "Status", metadata_key: "status", reason: "unused" }],
  warnings: [],
  structure: {
    column_count: 2,
    sample_row_count: 1,
    duplicate_headers: [],
    empty_columns: [],
    delimiter_hint: ",",
  },
  safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
  mapping_choices: [
    {
      column_index: 0,
      source_column: "Code",
      reason: "ambiguous_alias",
      candidate_fields: ["sku", "barcode"],
    },
    { column_index: 1, source_column: "Status", reason: "read_only_state", candidate_fields: [] },
  ],
}

function Editor() {
  const [mapping, setMapping] = useState(() => mappingRecordFromAnalysis(analysis))
  return (
    <ImportMappingTable
      headers={["Code", "Status"]}
      analysis={analysis}
      mapping={mapping}
      onMappingChange={setMapping}
    />
  )
}

it("shows choices in place of stale defaults and requires a deliberate skip for read-only states", async () => {
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  onTestFinished(() => {
    HTMLElement.prototype.scrollIntoView = original
  })
  render(<Editor />)
  expect(screen.getByRole("alert").textContent).toContain("mappingChoice.required")
  const code = screen.getByRole("combobox", { name: "Code" })
  expect(code.textContent).toContain("mappingChoice.choose")
  fireEvent.keyDown(code, { key: "Enter" })
  const codes = within(await screen.findByRole("listbox"))
  expect(codes.queryByRole("option", { name: "city" })).toBeNull()
  fireEvent.click(codes.getByRole("option", { name: "sku" }))
  expect(screen.getByRole("alert")).toBeTruthy()
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Status" }), { key: "Enter" })
  const states = within(await screen.findByRole("listbox"))
  expect(states.getAllByRole("option")).toHaveLength(1)
  fireEvent.click(states.getByRole("option", { name: "common.importAssistant.skipColumn" }))
  expect(screen.queryByRole("alert")).toBeNull()
})
