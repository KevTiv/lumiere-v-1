"use client"

import { useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { lookupCsvImportReceipt, type CsvImportReceipt } from "@lumiere/query-hooks/hooks/csv-import-request"
import type { ImportJobRow } from "@lumiere/query-hooks/hooks/import-jobs"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch } from "./api-fetch"
import { submittedImportLookup, submittedImportRecords, submittedImportTarget } from "./submitted-import-records"

const PAGE_SIZE = 50

type SubmittedImportProps = {
  job: ImportJobRow
  companyId: number
  organizationId: bigint
  receipt?: CsvImportReceipt | null
}

export function SubmittedImportLinks(props: SubmittedImportProps) {
  const target = submittedImportTarget(props.job)
  if (!target) return null
  const scope = `${props.organizationId}:${props.companyId}:${props.job.id}`
  return <ReceiptLinks key={scope} {...props} target={target} />
}

function ReceiptLinks({ job, companyId, organizationId, receipt, target }: SubmittedImportProps & {
  target: NonNullable<ReturnType<typeof submittedImportTarget>>
}) {
  const { identity, organizationId: activeOrg, activeCompanyId, activeCompanyReady } = useErpSession()
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC()
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const allowed = !!identity && activeCompanyReady && Number(activeCompanyId) === companyId &&
    String(activeOrg) === String(organizationId) && permissionsReady === true && currentUser?.id === identity &&
    checkPermission(`module:${target.module}`, "read").allowed
  const lookup = allowed && !receipt ? submittedImportLookup(job, companyId) : null
  const saved = useQuery({
    queryKey: ["submitted-import-links", identity, activeOrg, companyId, job.id, lookup, roles, policies],
    queryFn: () => lookup ? lookupCsvImportReceipt(lookup.request, apiFetch, lookup.hash) : null,
    enabled: !!lookup,
    gcTime: 0,
    retry: false,
  })
  if (!allowed) return null
  if (lookup && saved.isFetching) return <p role="status">{t("common.loading")}</p>
  const records = submittedImportRecords(job, companyId, receipt ?? (lookup && saved.isSuccess ? saved.data : null))
  if (!records.length) return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <p>{t("settings.import.savedRecordsUnavailable")}</p>
      {lookup && saved.isError ? (
        <Button type="button" variant="outline" size="sm" onClick={() => void saved.refetch()}>{t("common.refresh")}</Button>
      ) : null}
    </div>
  )
  return (
    <section className="space-y-2" data-testid="guided-import-saved-records">
      <h4 className="text-sm font-semibold">{t("settings.import.savedRecords")}</h4>
      <ul className="max-h-52 space-y-1 overflow-y-auto rounded-(--panel-radius) border p-2 text-sm" key={offset}>
        {records.slice(offset, offset + PAGE_SIZE).map(({ recordId, rowNumber }) => (
          <li key={recordId}>
            <Link href={target.href(recordId)} prefetch={false} className="text-primary underline-offset-4 hover:underline">
              {t("settings.import.savedRecordLink", { row: rowNumber, id: recordId })}
            </Link>
          </li>
        ))}
      </ul>
      {records.length > PAGE_SIZE ? (
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={!offset} onClick={() => setOffset(offset - PAGE_SIZE)}>{t("common.previous")}</Button>
          <span className="text-sm" aria-live="polite">{offset + 1}–{Math.min(records.length, offset + PAGE_SIZE)} / {records.length}</span>
          <Button type="button" variant="outline" size="sm" disabled={offset + PAGE_SIZE >= records.length} onClick={() => setOffset(offset + PAGE_SIZE)}>{t("common.next")}</Button>
        </div>
      ) : null}
    </section>
  )
}
