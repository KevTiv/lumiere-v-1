"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { lazy, Suspense, useState, type ReactNode } from "react"
import type { RecordChangeHistoryProps } from "@lumiere/ui/entity-views/record-change-history"
import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"
import { History } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { Button } from "@lumiere/ui/components/button"
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@lumiere/ui/components/sheet"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { ModuleBusinessHistory, RecordBusinessHistory } from "@lumiere/ui/entity-views/record-business-history"
import { historyActivityHref, historyActivityModule, historyActivitySelection } from "../lib/history-activity-navigation"
import { historyRecordHref } from "../lib/history-record-href"

const FileComparison = lazy(async () => ({
  default: (await import("./document-version-comparison")).DocumentVersionComparison,
}))

/** The history response has already checked both version IDs. The dialog
 * independently resolves the exact pair and rechecks access before delivery. */
function CompareRecordedVersions({ documentId, before, after, organizationId }: {
  documentId: string; before: string; after: string; organizationId: bigint
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = t("documents.page.compare", { defaultValue: "Compare versions" })
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{label}</Button>
    {open && <Suspense fallback={<span role="status">{t("common.loading", { defaultValue: "Loading…" })}</span>}>
      <FileComparison documentId={documentId} organizationId={organizationId} beforeVersionId={before} afterVersionId={after} onOpenChange={setOpen} />
    </Suspense>}
  </>
}

/** A URL-backed activity drawer uses the existing route's admission and history's own read authority. */
export function ModuleActivity({ auditAction }: { auditAction?: ReactNode }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()
  const { t } = useTranslation()
  const session = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const moduleId = historyActivityModule(pathname)
  const scopeKey = `${session.organizationId}:${session.activeCompanyId}:${session.identity}:${moduleId}`
  const [selected, setSelected] = useState<{ scopeKey: string; resource: string; recordId: string } | null>(null)
  if (!moduleId || !permissionsReady || !session.activeCompanyReady || !session.identity
    || !checkPermission("business_history", "read").allowed) return null
  const open = search.get("history") === "activity"
  const selection = historyActivitySelection(search)
  const navigate = (next: boolean) => {
    if (!next) setSelected(null)
    const href = historyActivityHref(pathname, search.toString(), next)
    if (next) router.push(href, { scroll: false })
    else router.replace(href, { scroll: false })
  }
  const renderChangeAction: RecordChangeHistoryProps["renderChangeAction"] = (entry, change) => {
    if (entry.operation !== "add_document_version" || !["document", "documents"].includes(entry.changedResource) ||
        change.field !== "current_version_id" || !validHistoryId(entry.changedRecordId) ||
        !validHistoryId(change.before) || !validHistoryId(change.after) || change.before === change.after ||
        !session.organizationId || !checkPermission("document", "read").allowed ||
        !checkPermission("document_version", "read").allowed) return null
    return <CompareRecordedVersions documentId={entry.changedRecordId} before={change.before} after={change.after}
      organizationId={BigInt(session.organizationId)} />
  }
  const title = t("businessHistory.activity", { defaultValue: "Activity" })
  const description = () => {
    switch (moduleId) {
      case "distributor": return t("businessHistory.coverageDistributor")
      case "hr": return t("businessHistory.coverageHr")
      case "manufacturing": return t("businessHistory.coverageManufacturing")
      case "pos": return t("businessHistory.coveragePos")
      case "projects": return t("businessHistory.coverageProjects")
      case "proposals": return t("businessHistory.coverageProposals")
      case "workflows": return t("businessHistory.coverageWorkflows")
      default: return t("businessHistory.activityDescription")
    }
  }
  return <>
    <Button variant="ghost" size="icon" onClick={() => navigate(true)} aria-label={title} title={title} data-testid="module-history-open">
      <History aria-hidden="true" className="size-4" />
    </Button>
    <Sheet open={open} onOpenChange={navigate}>
      <SheetContent size="record" layout="bounded">
        <SheetHeader>
          <SheetTitle>{t("businessHistory.activity", { defaultValue: "Activity" })}</SheetTitle>
          <SheetDescription>{description()}</SheetDescription>
        </SheetHeader>
        {open ? <SheetBody className="space-y-4 pb-6">
          {auditAction}
          {selection ? <Link className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4" href={historyActivityHref(pathname, search.toString(), true)} scroll={false}>
            {t("businessHistory.allActivity")}
          </Link> : null}
          <ModuleBusinessHistory
          key={scopeKey}
          moduleId={moduleId}
          selection={selection}
          renderEventLink={selection ? undefined : (entry, companyId) => <Link
            className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
            href={historyActivityHref(pathname, search.toString(), true, { eventId: entry.id, companyId })}
            scroll={false}
          >{t("businessHistory.openChange")}</Link>}
          renderChangeAction={renderChangeAction}
          renderRecordLink={(entry) => {
            const href = historyRecordHref(entry.resource, entry.recordId)
            return <div className="flex flex-wrap items-center gap-3">
              {href ? <Link className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4" href={href}>
                {t("businessHistory.openRecord", { defaultValue: "Open record" })}
              </Link> : null}
              {entry.resource && entry.recordId ? <Button variant="outline" size="sm" onClick={() => setSelected({ scopeKey, resource: entry.resource!, recordId: entry.recordId! })}>
                {t("businessHistory.title", { defaultValue: "History & sources" })}
              </Button> : null}
            </div>
          }}
        /></SheetBody> : null}
      </SheetContent>
    </Sheet>
    <Sheet open={open && selected?.scopeKey === scopeKey} onOpenChange={(next) => { if (!next) setSelected(null) }}>
      <SheetContent size="record" layout="bounded">
        <SheetHeader>
          <SheetTitle>{t("businessHistory.title", { defaultValue: "History & sources" })}</SheetTitle>
          <SheetDescription>{t("businessHistory.activityDescription", { defaultValue: "Inspect recorded changes and follow their business records." })}</SheetDescription>
        </SheetHeader>
        {open && selected?.scopeKey === scopeKey ? <SheetBody className="pb-6">
          <RecordBusinessHistory key={`${scopeKey}:${selected.resource}:${selected.recordId}`} tableName={selected.resource} recordId={selected.recordId} renderChangeAction={renderChangeAction} />
        </SheetBody> : null}
      </SheetContent>
    </Sheet>
  </>
}
