import { describe, expect, it } from "vitest"
import type { ForensicReport } from "./forensic-report-types"
import { entryRowsToCsv, forensicReportsToCsv } from "./ui-exports"

const sampleForensicReports: ForensicReport[] = [
  {
    id: "FR-001",
    reportNumber: "INC-2024-0001",
    title: "Inventory Count Discrepancy",
    summary: "Variance between physical count and system records.",
    category: "data-discrepancy",
    severity: "high",
    status: "investigating",
    incidentDate: "2024-01-15T09:30:00Z",
    reportedDate: "2024-01-15T14:00:00Z",
    reportedBy: "Sarah Johnson",
    assignedTo: "Mike Chen",
    teamMembers: ["Sarah Johnson", "Mike Chen"],
    description: "Variance discovered during quarterly audit.",
    timeline: [],
    rootCauses: [],
    impact: {},
    immediateActions: [],
    correctiveActions: [],
    preventiveActions: [],
    lessonsLearned: [],
    attachments: [],
    tags: ["inventory", "audit"],
    department: "Operations",
    createdAt: "2024-01-15T14:00:00Z",
    updatedAt: "2024-01-16T09:00:00Z",
  },
  {
    id: "FR-002",
    reportNumber: "INC-2024-0002",
    title: "Payment Gateway Timeout",
    summary: "Intermittent gateway timeouts delayed orders.",
    category: "system-error",
    severity: "critical",
    status: "resolved",
    incidentDate: "2024-01-14T16:00:00Z",
    reportedDate: "2024-01-14T16:30:00Z",
    reportedBy: "Tom Wilson",
    assignedTo: "David Park",
    teamMembers: ["Tom Wilson", "David Park"],
    description: "Primary gateway experienced timeout errors.",
    timeline: [],
    rootCauses: [],
    impact: {},
    immediateActions: [],
    correctiveActions: [],
    preventiveActions: [],
    lessonsLearned: [],
    attachments: [],
    tags: ["payment", "outage"],
    department: "IT",
    createdAt: "2024-01-14T16:30:00Z",
    updatedAt: "2024-01-16T10:00:00Z",
  },
]

describe("ui exports", () => {
  it("serializes forensic reports with one row per report", () => {
    const csv = forensicReportsToCsv(sampleForensicReports)
    expect(csv.split("\r\n")).toHaveLength(sampleForensicReports.length + 1)
    expect(csv.startsWith("Report #,Title")).toBe(true)
  })

  it("escapes entry cells and skips hidden/action columns", () => {
    const csv = entryRowsToCsv(
      [
        { key: "name", label: "Name", type: "text" },
        { key: "meta", label: "Meta", type: "text", hidden: true },
        { key: "a", label: "Act", type: "actions" },
      ] as never,
      [{ name: 'Say "hi", ok', meta: 1 }],
    )
    expect(csv).toBe('Name\r\n"Say ""hi"", ok"')
  })
})
