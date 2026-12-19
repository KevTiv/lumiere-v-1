export const historyModules = [
  "pos",
  "inventory",
  "purchasing",
  "attendance",
  "expense",
  "payment",
  "calendar",
  "task",
  "other",
] as const
export type HistoryModule = (typeof historyModules)[number]
export type ArchiveMessage = {
  timestamp: string
  sender: string
  text: string
  occurrence: number
  attachment?: { name: string; mime: string; data: string }
}
export type Mapping = { sender: string; contactId: string; store: string }
export type Proposal = {
  module: HistoryModule
  title: string
  date: string
  time: string
  amount: string
  currency: string
  quantity: string
  item: string
  store: string
  contactId: string
  reference: string
  notes: string
}
export type HistoryScope = { organizationId: string; companyId: string; actorId: string }
export type HistoryStatus = "pending" | "approved" | "rejected" | "applied"
export type HistoryAttachment = {
  name: string
  mime: string
  size: number
  scan: "pending" | "clean" | "infected" | "invalid" | "unavailable"
  ocr: "off" | "pending" | "ready" | "empty" | "unavailable" | "invalid"
}
export type HistoryItem = HistoryScope &
  Omit<ArchiveMessage, "attachment"> & {
    id: string
    source: string
    attachment: HistoryAttachment | null
    proposal: Proposal
    revision: number
    status: HistoryStatus
    importedBy: string
    importedAt: string
    reviewedBy: string | null
    appliedId: string | null
    reason: string
  }
export type HistoryFilter = {
  ids?: string[]
  source?: string
  q?: string
  status?: HistoryStatus
  module?: HistoryModule
  before?: string
}
export type HistoryList = {
  items: HistoryItem[]
  before: string | null
  canImport: boolean
  canApprove: boolean
  sources: string[]
  mappings: Mapping[]
}
export type HistoryImport = {
  source: string
  authorized: true
  order: "DMY" | "MDY"
  messages: (ArchiveMessage & { proposal: Proposal })[]
}
export type HistoryReview = {
  id: string
  revision: number
  action: "edit" | "approve" | "reject" | "reopen"
  reason: string
  proposal?: Proposal
}
export type HistoryEvent = {
  actorId: string
  at: string
  revision: number
  action: "import" | "edit" | "approve" | "reject" | "reopen" | "apply"
  reason: string
  proposal: Proposal
}
