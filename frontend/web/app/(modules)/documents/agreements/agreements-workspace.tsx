"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useErpSession } from "@lumiere/erp-session"
import { useDocuments } from "@lumiere/query-hooks/hooks/documents"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Badge } from "@lumiere/ui/components/badge"
import { Button } from "@lumiere/ui/components/button"

import {
  AGREEMENT_STATE_LABELS,
  canActorApproveRevision,
  compareAgreementRevisions,
  extractAgreementRows,
  formatMinorCurrency,
  summarizeAgreementPortfolio,
} from "./agreement-lifecycle-model"
import type {
  AgreementState,
  CommercialAgreementListItem,
  DocumentAgreementSource,
  ErpRecordKind,
} from "./agreement-types"

type FilterTab = "all" | "active" | "negotiation" | "closed"
type DetailTab = "revisions" | "signing" | "versions" | "commitments"

const ERP_KIND_LABELS: Readonly<Record<ErpRecordKind, string>> = {
  sale_order: "Sales Order",
  purchase_order: "Purchase Order",
  subscription: "Subscription",
  proposal: "Proposal",
}

function stateBadgeVariant(
  state: AgreementState,
): "default" | "secondary" | "destructive" | "outline" {
  switch (state) {
    case "effective":
    case "renewed":
    case "executed":
      return "default"
    case "terminated":
    case "expired":
      return "destructive"
    case "approved_for_signature":
    case "awaiting_signatures":
    case "expiring":
      return "secondary"
    default:
      return "outline"
  }
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10)
}

export function AgreementsWorkspace() {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const orgBigInt = organizationId ? BigInt(organizationId) : 0n
  const documentsQuery = useDocuments(orgBigInt)

  const [filterTab, setFilterTab] = useState<FilterTab>("all")
  const [searchText, setSearchText] = useState("")
  const [selectedAgreementId, setSelectedAgreementId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>("revisions")

  const asOfDate = useMemo(() => todayIsoDate(), [])

  const allItems = useMemo(() => {
    const rawDocs: DocumentAgreementSource[] = (documentsQuery.data ?? []).map((doc) => ({
      id: doc.id,
      name: doc.name,
      companyId: doc.companyId ?? null,
      metadata: doc.metadata ?? null,
      isDeleted: doc.isDeleted,
    }))
    const extracted = extractAgreementRows(rawDocs)
    if (!companyId) return extracted
    return extracted.filter((item) => item.agreement.companyId === Number(companyId))
  }, [documentsQuery.data, companyId])

  const portfolio = useMemo(
    () => summarizeAgreementPortfolio(allItems, asOfDate),
    [allItems, asOfDate],
  )

  const filteredItems = useMemo(() => {
    const query = searchText.trim().toLowerCase()
    return allItems.filter((item) => {
      const state = item.agreement.state
      if (filterTab === "active" && !["effective", "expiring", "renewed"].includes(state)) {
        return false
      }
      if (
        filterTab === "negotiation" &&
        ![
          "draft",
          "in_negotiation",
          "under_review",
          "approved_for_signature",
          "awaiting_signatures",
        ].includes(state)
      ) {
        return false
      }
      if (filterTab === "closed" && !["terminated", "expired", "archived"].includes(state)) {
        return false
      }
      if (query === "") return true
      return (
        item.agreement.title.toLowerCase().includes(query) ||
        item.agreement.counterparty.displayName.toLowerCase().includes(query) ||
        item.agreement.agreementId.toLowerCase().includes(query)
      )
    })
  }, [allItems, filterTab, searchText])

  const selectedItem: CommercialAgreementListItem | null = useMemo(() => {
    if (filteredItems.length === 0) return null
    if (selectedAgreementId) {
      const match = filteredItems.find((i) => i.agreement.agreementId === selectedAgreementId)
      if (match) return match
    }
    return filteredItems[0]
  }, [filteredItems, selectedAgreementId])

  const latestComparison = useMemo(() => {
    if (!selectedItem) return null
    const revs = selectedItem.agreement.revisions
    if (revs.length < 2) return null
    return compareAgreementRevisions(revs[revs.length - 2], revs[revs.length - 1])
  }, [selectedItem])

  const approvalCheck = useMemo(() => {
    if (!selectedItem || !identity || !companyId) return null
    return canActorApproveRevision(selectedItem.agreement, identity, Number(companyId))
  }, [selectedItem, identity, companyId])

  if (!organizationId) {
    return (
      <section className="mx-auto w-full max-w-6xl space-y-4 p-6">
        <p role="alert" className="text-sm text-muted-foreground">
          Select an organization to manage commercial agreements.
        </p>
      </section>
    )
  }

  return (
    <section className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Link href="/documents" className="text-primary underline">
              Documents
            </Link>
            <span>/</span>
            <span>Commercial Agreements</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Commercial Agreements</h1>
          <p className="text-sm text-muted-foreground">
            Counterparties, numbered revisions, independent approval, verified signed-copy intake,
            amendments, commitments, and notice reminders.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/documents">
            <Button variant="outline" size="sm">
              Back to Files
            </Button>
          </Link>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">Total Agreements</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.total}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">Active Effective</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.effectiveCount}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">In Negotiation / Review</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.inReviewOrNegotiationCount}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">Upcoming Notice (60d)</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.upcomingNoticeCount}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">Missed Notice</p>
          <p className="mt-1 text-2xl font-semibold text-destructive">
            {portfolio.missedNoticeCount}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs text-muted-foreground">Open Commitments</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.openCommitmentsCount}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["all", "All"],
              ["active", "Effective"],
              ["negotiation", "Negotiation & Approval"],
              ["closed", "Terminated & Archived"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={filterTab === id ? "default" : "outline"}
              onClick={() => setFilterTab(id)}
            >
              {label}
            </Button>
          ))}
        </div>
        <input
          type="search"
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder="Search agreement title, ID, or counterparty..."
          aria-label="Search commercial agreements"
          className="w-full max-w-xs rounded-md border border-input bg-background px-3 py-1.5 text-sm"
        />
      </div>

      {documentsQuery.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading commercial agreements...
        </p>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center">
          <p className="font-medium">No commercial agreements match the current filter.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Upload or register a commercial agreement document with counterparty, clause revisions,
            and required signers to track its full lifecycle here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            {filteredItems.map((item) => {
              const isSelected =
                selectedItem?.agreement.agreementId === item.agreement.agreementId
              const activeVersion = item.agreement.activeEffectiveVersion
              const latestRev = item.agreement.revisions.find(
                (r) => r.revisionNumber === item.agreement.currentRevisionNumber,
              )
              return (
                <button
                  key={item.agreement.agreementId}
                  type="button"
                  onClick={() => setSelectedAgreementId(item.agreement.agreementId)}
                  className={`w-full rounded-lg border p-3 text-left transition-colors ${
                    isSelected
                      ? "border-primary bg-accent/40"
                      : "border-border bg-card hover:bg-accent/20"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-medium">{item.agreement.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.agreement.counterparty.displayName} ({item.agreement.counterparty.role})
                      </p>
                    </div>
                    <Badge variant={stateBadgeVariant(item.agreement.state)}>
                      {AGREEMENT_STATE_LABELS[item.agreement.state]}
                    </Badge>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>Rev {item.agreement.currentRevisionNumber}</span>
                    {activeVersion != null && <span>Effective v{activeVersion}</span>}
                    {latestRev && (
                      <span>
                        {formatMinorCurrency(
                          latestRev.terms.totalValueMinor,
                          latestRev.terms.currency,
                        )}
                      </span>
                    )}
                    {item.noticeDeadlineDate && <span>Notice by {item.noticeDeadlineDate}</span>}
                  </div>
                </button>
              )
            })}
          </div>

          {selectedItem && (
            <div className="space-y-4 rounded-lg border border-border bg-card p-5 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h2 className="text-lg font-semibold">{selectedItem.agreement.title}</h2>
                  <p className="text-xs text-muted-foreground">
                    ID: {selectedItem.agreement.agreementId} · Counterparty:{" "}
                    {selectedItem.agreement.counterparty.displayName} (
                    {selectedItem.agreement.counterparty.role}) · Tenant Role:{" "}
                    {selectedItem.agreement.tenantRole}
                  </p>
                  {selectedItem.agreement.erpLinks.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {selectedItem.agreement.erpLinks.map((link) => (
                        <Badge key={`${link.kind}-${link.recordId}`} variant="outline">
                          {ERP_KIND_LABELS[link.kind]}: {link.reference ?? `#${link.recordId}`}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={stateBadgeVariant(selectedItem.agreement.state)}>
                    {AGREEMENT_STATE_LABELS[selectedItem.agreement.state]}
                  </Badge>
                  <Link
                    href={`/documents/${selectedItem.documentId}`}
                    className="text-xs text-primary underline"
                  >
                    Open File
                  </Link>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["revisions", "Revisions & Diff"],
                    ["signing", "Approval & Signed Copy"],
                    ["versions", "Effective Versions"],
                    ["commitments", "Commitments & Reminders"],
                  ] as const
                ).map(([tabId, label]) => (
                  <Button
                    key={tabId}
                    type="button"
                    size="sm"
                    variant={detailTab === tabId ? "default" : "outline"}
                    onClick={() => setDetailTab(tabId)}
                  >
                    {label}
                  </Button>
                ))}
              </div>

              {detailTab === "revisions" && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">Numbered Revisions</h3>
                    <ul className="divide-y divide-border rounded-md border border-border">
                      {selectedItem.agreement.revisions.map((rev) => (
                        <li key={rev.revisionNumber} className="p-3 text-sm">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">
                              Revision {rev.revisionNumber}: {rev.summary}
                            </span>
                            <code className="text-xs text-muted-foreground">
                              {rev.contentHash.slice(0, 12)}
                            </code>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Author: {rev.authorActor} · {rev.clauses.length} clause(s) · Value:{" "}
                            {formatMinorCurrency(rev.terms.totalValueMinor, rev.terms.currency)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {latestComparison && (
                    <div className="space-y-2 rounded-md border border-border p-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-medium">
                          Structured Comparison (Rev {latestComparison.fromRevision} → Rev{" "}
                          {latestComparison.toRevision})
                        </h3>
                        {latestComparison.hasMaterialChanges && (
                          <Badge variant="destructive">Material Changes</Badge>
                        )}
                      </div>
                      {latestComparison.termDiffs.length > 0 && (
                        <ul className="space-y-1 text-xs">
                          {latestComparison.termDiffs.map((td) => (
                            <li key={td.field}>
                              <strong>{td.field}:</strong> {td.previousValue ?? "—"} →{" "}
                              {td.currentValue ?? "—"}
                            </li>
                          ))}
                        </ul>
                      )}
                      {latestComparison.clauseDiffs.length > 0 && (
                        <ul className="space-y-2 text-xs">
                          {latestComparison.clauseDiffs.map((cd) => (
                            <li key={cd.clauseId} className="rounded border border-border p-2">
                              <div className="flex items-center justify-between">
                                <span className="font-medium">
                                  Clause {cd.clauseId} — {cd.title}
                                </span>
                                <Badge variant="outline">{cd.kind}</Badge>
                              </div>
                              {cd.previousBody && (
                                <p className="mt-1 text-muted-foreground line-through">
                                  {cd.previousBody}
                                </p>
                              )}
                              {cd.currentBody && <p className="mt-1">{cd.currentBody}</p>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}

              {detailTab === "signing" && (
                <div className="space-y-4 text-sm">
                  <div className="rounded-md border border-border p-3">
                    <h3 className="font-medium">Independent Approval Gate</h3>
                    {approvalCheck && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {approvalCheck.allowed
                          ? "Your identity is eligible to grant independent approval for this revision."
                          : approvalCheck.reason}
                      </p>
                    )}
                    {selectedItem.agreement.approvals.length === 0 ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        No approvals recorded yet.
                      </p>
                    ) : (
                      <ul className="mt-2 space-y-1.5 text-xs">
                        {selectedItem.agreement.approvals.map((app, index) => (
                          <li
                            key={`${app.revisionNumber}-${index}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-2"
                          >
                            <span>
                              Rev {app.revisionNumber} · Approver: {app.approverActor}
                            </span>
                            <Badge variant={app.valid ? "default" : "destructive"}>
                              {app.valid ? "Valid" : `Invalidated (${app.invalidatedReason ?? "edited"})`}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="rounded-md border border-border p-3">
                    <h3 className="font-medium">Required Signers & Verified Signed-Copy Intake</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Manual signed-copy upload remains operational even when optional e-sign
                      connectors are disabled. Missing signatures or hash/revision mismatches block
                      activation.
                    </p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {selectedItem.agreement.requiredSigners.map((signer) => (
                        <li
                          key={signer.email}
                          className="flex items-center justify-between rounded border border-border p-2"
                        >
                          <span>
                            {signer.name} ({signer.email}) · {signer.side}
                          </span>
                          <Badge variant={signer.signed ? "default" : "outline"}>
                            {signer.signed ? "Signed" : "Pending"}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                    {selectedItem.agreement.signedCopy && (
                      <div className="mt-3 rounded bg-muted/50 p-2 text-xs">
                        <p className="font-medium">
                          Verified Signed Copy ({selectedItem.agreement.signedCopy.intakeMode})
                        </p>
                        <p className="mt-0.5 text-muted-foreground">
                          SHA-256: {selectedItem.agreement.signedCopy.signedFileChecksum}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {detailTab === "versions" && (
                <div className="space-y-3 text-sm">
                  <h3 className="font-medium">Effective Version Lineage</h3>
                  {selectedItem.agreement.effectiveVersions.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Not yet activated. Effective version 1 is created once signed-copy verification
                      succeeds.
                    </p>
                  ) : (
                    <ul className="space-y-2 text-xs">
                      {selectedItem.agreement.effectiveVersions.map((ver) => {
                        const isActive =
                          selectedItem.agreement.activeEffectiveVersion ===
                          ver.effectiveVersionNumber
                        return (
                          <li
                            key={ver.effectiveVersionNumber}
                            className="rounded-md border border-border p-3"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium">
                                Effective Version v{ver.effectiveVersionNumber}
                                {ver.amendmentId ? ` (Amendment ${ver.amendmentId})` : " (Base)"}
                              </span>
                              <Badge variant={isActive ? "default" : "outline"}>
                                {isActive
                                  ? "Active"
                                  : `Superseded by v${ver.supersededByVersion ?? "?"}`}
                              </Badge>
                            </div>
                            <p className="mt-1 text-muted-foreground">
                              Effective from {ver.effectiveFrom} · Term end:{" "}
                              {ver.termsSnapshot.termEndDate ?? "—"} · Notice window:{" "}
                              {ver.termsSnapshot.noticeWindowDays ?? 0} day(s)
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                              Signed SHA-256: {ver.signedCopyChecksum.slice(0, 24)}...
                            </p>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === "commitments" && (
                <div className="space-y-4 text-sm">
                  <div>
                    <h3 className="font-medium">Structured Commitments & Obligations</h3>
                    {selectedItem.agreement.commitments.length === 0 ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        No commitments extracted for this agreement yet.
                      </p>
                    ) : (
                      <ul className="mt-2 space-y-2 text-xs">
                        {selectedItem.agreement.commitments.map((cmt) => (
                          <li key={cmt.commitmentId} className="rounded border border-border p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium">
                                Clause {cmt.clauseRef}: {cmt.title}
                              </span>
                              <Badge variant="outline">{cmt.status}</Badge>
                            </div>
                            <p className="mt-1 text-muted-foreground">
                              Direction: {cmt.direction} · Owner: {cmt.ownerActor} · Due:{" "}
                              {cmt.dueDate ?? "—"} · Evidence: {cmt.evidence.length}
                              {cmt.survivesTermination ? " · Survives termination" : ""}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {selectedItem.activeRenewalDecision && (
                    <div className="rounded-md border border-border p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <h3 className="font-medium">Active Renewal Decision</h3>
                        <Badge
                          variant={
                            selectedItem.activeRenewalDecision.missedNoticeDeadline
                              ? "destructive"
                              : "secondary"
                          }
                        >
                          {selectedItem.activeRenewalDecision.missedNoticeDeadline
                            ? "Missed Notice Deadline"
                            : selectedItem.activeRenewalDecision.status}
                        </Badge>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        Effective v{selectedItem.activeRenewalDecision.effectiveVersion} · Notice
                        deadline: {selectedItem.activeRenewalDecision.noticeDeadlineDate} · Delivery
                        proof verified:{" "}
                        {selectedItem.activeRenewalDecision.noticeDeliveryVerified ? "Yes" : "No"}
                      </p>
                    </div>
                  )}

                  {selectedItem.schedule && (
                    <div>
                      <h3 className="font-medium">Scheduled Notice & Commitment Reminders</h3>
                      <ul className="mt-2 space-y-1.5 text-xs">
                        {selectedItem.schedule.reminders.map((rem) => (
                          <li
                            key={rem.reminderId}
                            className="flex items-center justify-between rounded border border-border p-2"
                          >
                            <span>
                              {rem.scheduledForDate} — {rem.activitySummary} (v
                              {rem.effectiveVersion})
                            </span>
                            <Badge variant={rem.status === "scheduled" ? "default" : "outline"}>
                              {rem.status}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
