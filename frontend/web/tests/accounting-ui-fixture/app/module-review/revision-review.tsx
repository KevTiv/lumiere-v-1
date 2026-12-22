import { AgreementRevisionReview } from "../../../../app/(modules)/documents/agreements/agreement-revision-review"
import type { AgreementRevision } from "../../../../app/(modules)/documents/agreements/agreement-types"

const initial: AgreementRevision = {
  revisionNumber: 1,
  authorActor: "Casey",
  authorCompanyId: 1,
  createdAtMicros: 1,
  summary: "First draft",
  clauses: [
    { clauseId: "01", title: "Payment", category: "payment", material: true, body: "Payment is due within 30 days of delivery." },
    { clauseId: "02", title: "Storage", category: "deliverables", material: false, body: "Keep one pallet in reserve." },
    { clauseId: "03", title: "Shipment", category: "custom", material: false, body: "Ship on Mondays." },
  ],
  terms: {
    currency: "USD", totalValueMinor: 1250000, effectiveDate: null, termEndDate: null,
    autoRenews: false, noticeWindowDays: 30, renewalTermMonths: null, governingLaw: null,
  },
  contentHash: "a7a4da53d905",
  documentVersionId: null,
  fileChecksum: null,
}
const second: AgreementRevision = {
  ...initial,
  revisionNumber: 2,
  authorActor: "Kai",
  summary: "Confirm the start date",
  terms: { ...initial.terms, effectiveDate: "2026-03-01" },
  contentHash: "bfe734097df4",
}
const latest: AgreementRevision = {
  ...second,
  revisionNumber: 5,
  summary: "Update payment and delivery terms",
  clauses: [
    { ...initial.clauses[0]!, body: "Payment is due within 45 days of delivery." },
    { ...initial.clauses[2]!, title: "Dispatch" },
    { clauseId: "04", title: "Inspection", category: "deliverables", material: false, body: "Inspect each shipment on arrival." },
  ],
  terms: { ...second.terms, totalValueMinor: 1350000 },
  contentHash: "cb09de166505",
}

export function RevisionReview() {
  return (
    <section className="mx-auto max-w-[44rem] space-y-4 rounded-lg border bg-card p-3 sm:p-5">
      <h2 className="text-lg font-semibold">Supply agreement</h2>
      <AgreementRevisionReview revisions={[latest, initial, second]} />
    </section>
  )
}
