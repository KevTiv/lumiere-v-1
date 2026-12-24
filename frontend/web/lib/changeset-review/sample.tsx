import { ChangesetReview } from "./changeset-review"
import type { Changeset, Group, Simulation } from "./model"

// Synthetic, development-only references. Never attach these rows to a saved task or ERP route.
const posted = "1".repeat(64)
const duplicate = "2".repeat(64)
const draft = "3".repeat(64)
const wings = "4".repeat(64)
function change(field: Group["changes"][number]["field"], before: string | null, after: string) {
  return { field, before, after, base: before }
}
function source(row: number) {
  return { batchId: "1", itemId: String(row), row }
}

const demo: Changeset = {
  version: 1,
  companyId: "0",
  taskId: "0".repeat(32),
  revision: "0".repeat(64),
  groups: [
    {
      id: posted,
      adapter: "journal",
      kind: "link",
      reason: "journal_match",
      holds: [],
      record: "A · 2024-04-24 · RWF 44,891",
      targetId: "DEMO-24",
      sources: [source(11), source(12)],
      changes: [
        change("amount", "RWF 44,891", "RWF 44,891"),
        change("product", null, "WHOLE CHICKENS · 11.856 kg × 3,500 = 41,496"),
        change("product", null, "WINGS · 0.97 kg × 3,500 = 3,395"),
      ],
    },
    {
      id: duplicate,
      adapter: "journal",
      kind: "conflict",
      reason: "possible_duplicate",
      holds: [],
      record: "A · 2024-04-21 · RWF 84,280",
      targetId: "DEMO-21",
      sources: [source(21), source(22)],
      changes: [
        change("amount", "RWF 84,280", "A · #21 · RWF 84,280"),
        change("amount", "RWF 84,280", "B · #22 · RWF 84,280"),
      ],
    },
    {
      id: draft,
      adapter: "journal",
      kind: "conflict",
      reason: "journal_mismatch",
      holds: [],
      record: "A · 2024-05-12 · +RWF 156,877",
      targetId: "DEMO-12",
      sources: [source(31), source(32), source(33)],
      changes: [
        change("amount", "RWF 5,580", "RWF 162,457"),
        change("product", "FILLET · 5,580", "FILLET · 5,580"),
        change("product", null, "WHOLE CHICKENS · +155,553"),
        change("product", null, "THOMSON · +1,324"),
      ],
    },
    {
      id: wings,
      adapter: "shop_sale",
      kind: "conflict",
      reason: "needs_evidence",
      holds: ["unverified_product"],
      record: "WINGS · kg · CHK-WING-KG",
      targetId: "DEMO-WINGS",
      sources: [source(12)],
      changes: [change("product", "WINGS", "WINGS · kg"), change("sku", null, "CHK-WING-KG")],
    },
  ],
}

const example: Simulation = {
  [posted]: { choices: ["linkExisting", "keepErp"], historicalLines: 2 },
  [duplicate]: { choices: ["reportA", "reportB", "keepErp"] },
  [draft]: { choices: ["useFile", "keepErp"], draftDelta: 156877 },
  [wings]: { choices: ["matchSku", "keepErp"] },
}

export default function Sample() {
  return <ChangesetReview data={demo} example={example} />
}
