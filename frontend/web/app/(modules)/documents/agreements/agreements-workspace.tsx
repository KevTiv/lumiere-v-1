"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { calendarDayKey } from "@lumiere/ui/lib/calendar-dates"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useAgreementDocuments } from "@lumiere/query-hooks/hooks/documents"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Badge } from "@lumiere/ui/components/badge"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"

import {
  AGREEMENT_STATE_LABELS,
  canActorApproveRevision,
  extractAgreementRows,
  formatMinorCurrency,
  summarizeAgreementPortfolio,
} from "./agreement-lifecycle-model"
import { AgreementRevisionReview } from "./agreement-revision-review"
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
  return calendarDayKey(new Date())
}

const AGREEMENTS_BREADCRUMBS = [
  { label: "Documents", href: "/documents" },
  { label: "Commercial Agreements" },
]

export function AgreementsWorkspace() {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const { t } = useTranslation()
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  if (!permissionsReady) return <PageSkeleton kind="workspace" aria-label={t("common.loading")} />
  if (!identity || !organizationId || currentUser?.id !== identity || !checkPermission("document", "read").allowed) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title="Commercial Agreements" breadcrumbs={AGREEMENTS_BREADCRUMBS} />
        <ModuleDataNotice state={{ status: "denied", message: t("common.recordsDenied") }} />
      </div>
    )
  }
  if (!companyId) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title="Commercial Agreements" breadcrumbs={AGREEMENTS_BREADCRUMBS} />
        <ModuleDataNotice state={{ status: "denied", message: t("availableHistory.companyRequired") }} />
      </div>
    )
  }
  return (
    <ScopedAgreements
      key={JSON.stringify([identity, organizationId, companyId])}
      identity={identity} organizationId={organizationId} companyId={companyId}
    />
  )
}

function ScopedAgreements({ identity, organizationId, companyId }: {
  identity: string; organizationId: number; companyId: number
}) {
  const { t, i18n } = useTranslation()
  const documentsQuery = useAgreementDocuments(organizationId, companyId, identity)
  const ready = documentsQuery.isSuccess && documentsQuery.isFetchedAfterMount
  const [filterTab, setFilterTab] = useState<FilterTab>("all")
  const [searchText, setSearchText] = useState("")
  const [selectedAgreementId, setSelectedAgreementId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>("revisions")

  const asOfDate = useMemo(() => todayIsoDate(), [])

  const allItems = useMemo(() => {
    if (!ready) return []
    const rawDocs: DocumentAgreementSource[] = (documentsQuery.data ?? []).map((doc) => ({
      id: doc.id,
      name: doc.name,
      companyId: doc.companyId ?? null,
      metadata: doc.metadata ?? null,
      isDeleted: doc.isDeleted,
    }))
    return extractAgreementRows(rawDocs, { organizationId, companyId })
  }, [ready, documentsQuery.data, organizationId, companyId])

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

  const approvalCheck = useMemo(() => {
    if (!selectedItem || !identity || !companyId) return null
    return canActorApproveRevision(selectedItem.agreement, identity, Number(companyId))
  }, [selectedItem, identity, companyId])

  if (documentsQuery.isError) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title="Commercial Agreements" breadcrumbs={AGREEMENTS_BREADCRUMBS} />
        <ModuleDataNotice state={{ status: "error", message: t("recordChanges.error") }} />
      </div>
    )
  }
  if (!ready) return <PageSkeleton kind="workspace" aria-label={t("common.loading")} />

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title="Commercial Agreements"
        description="Counterparties, numbered revisions, independent approval, verified signed-copy intake, amendments, commitments, and notice reminders."
        breadcrumbs={AGREEMENTS_BREADCRUMBS}
        secondaryAction={
          <Button variant="outline" size="sm" render={<Link href="/documents" />} nativeButton={false}>
            Back to Files
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="text-xs text-muted-foreground">Total Agreements</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.total}</p>
        </div>
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="text-xs text-muted-foreground">Active Effective</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.effectiveCount}</p>
        </div>
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="text-xs text-muted-foreground">In Negotiation / Review</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.inReviewOrNegotiationCount}</p>
        </div>
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="text-xs text-muted-foreground">Upcoming Notice (60d)</p>
          <p className="mt-1 text-2xl font-semibold">{portfolio.upcomingNoticeCount}</p>
        </div>
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="text-xs text-muted-foreground">Missed Notice</p>
          <p className="mt-1 text-2xl font-semibold text-destructive">
            {portfolio.missedNoticeCount}
          </p>
        </div>
        <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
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
        <Input
          type="search"
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder="Search agreement title, ID, or counterparty..."
          aria-label="Search commercial agreements"
          className="w-full max-w-xs"
        />
      </div>

      {filteredItems.length === 0 ? (
        <div className="rounded-(--panel-radius) border border-dashed border-border p-8 text-center">
          <p className="font-medium">No commercial agreements match the current filter.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Upload or register a commercial agreement document with counterparty, clause revisions,
            and required signers to track its full lifecycle here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="min-w-0 space-y-2 lg:col-span-4">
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
                  aria-pressed={isSelected}
                  className={`w-full rounded-(--control-radius) border px-(--panel-padding) py-(--item-padding) text-left wrap-anywhere transition-colors ${
                    isSelected
                      ? "border-primary bg-accent/40"
                      : "border-border bg-card hover:bg-accent/20"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-[1_1_10rem]">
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
                          i18n.language,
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
            <div className="min-w-0 space-y-4 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) wrap-anywhere sm:p-5 lg:col-span-8">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h2 className="text-base font-semibold">{selectedItem.agreement.title}</h2>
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
                <AgreementRevisionReview
                  key={JSON.stringify([organizationId.toString(), String(companyId), selectedItem.documentId, selectedItem.agreement.agreementId])}
                  revisions={selectedItem.agreement.revisions}
                />
              )}

              {detailTab === "signing" && (
                <div className="space-y-4 text-sm">
                  <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                    <h3 className="font-semibold">Independent Approval Gate</h3>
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
                            className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) bg-muted/30 p-2"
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

                  <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                    <h3 className="font-semibold">Required Signers & Verified Signed-Copy Intake</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Manual signed-copy upload remains operational even when optional e-sign
                      connectors are disabled. Missing signatures or hash/revision mismatches block
                      activation.
                    </p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {selectedItem.agreement.requiredSigners.map((signer) => (
                        <li
                          key={signer.email}
                          className="flex items-center justify-between rounded-(--panel-radius) bg-muted/30 p-2"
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
                  <h3 className="font-semibold">Effective Version Lineage</h3>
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
                            className="rounded-(--panel-radius) bg-muted/30 px-(--panel-padding) py-(--item-padding)"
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
                            <p className="mt-0.5 font-mono text-xs text-muted-foreground">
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
                    <h3 className="font-semibold">Structured Commitments & Obligations</h3>
                    {selectedItem.agreement.commitments.length === 0 ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        No commitments extracted for this agreement yet.
                      </p>
                    ) : (
                      <ul className="mt-2 space-y-2 text-xs">
                        {selectedItem.agreement.commitments.map((cmt) => (
                          <li key={cmt.commitmentId} className="rounded-(--panel-radius) bg-muted/30 p-2.5">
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
                    <div className="rounded-(--panel-radius) bg-muted/30 p-(--panel-padding) text-xs">
                      <div className="flex items-center justify-between">
                        <h3 className="font-semibold">Active Renewal Decision</h3>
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
                      <h3 className="font-semibold">Scheduled Notice & Commitment Reminders</h3>
                      <ul className="mt-2 space-y-1.5 text-xs">
                        {selectedItem.schedule.reminders.map((rem) => (
                          <li
                            key={rem.reminderId}
                            className="flex items-center justify-between rounded-(--panel-radius) bg-muted/30 p-2"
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
    </div>
  )
}
