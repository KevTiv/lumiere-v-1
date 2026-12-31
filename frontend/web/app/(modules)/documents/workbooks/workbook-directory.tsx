"use client"

import { useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Empty, EmptyDescription, EmptyHeader } from "@lumiere/ui/components/empty"
import { Input } from "@lumiere/ui/components/input"
import { PageSkeleton, Skeleton } from "@lumiere/ui/components/skeleton"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { z } from "zod"
import { apiFetch } from "@/lib/api-fetch"
import { readWorkbookDirectory, workbookImportHref } from "@/lib/sales-workbook-activity"
import { workbookSourceHref } from "@/lib/guided-import-workbook"

const id = z.string().regex(/^[0-9a-f]{32}$/)
const scope = z.object({ organizationId: z.string(), companyId: z.string(), hasMore: z.boolean() })
const versionPage = scope.extend({ workbookId: id, versions: z.array(z.object({
  revision: z.number().int().positive(), jobId: z.string().regex(/^[1-9]\d{0,19}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), fileName: z.string(),
})).max(50) })

export type WorkbookSelection = { id: string; name: string; revision: number }
export type DirectoryScope = { organizationId: number; companyId: number; identity: string }
async function readPage<T extends { organizationId: string; companyId: string }>(
  url: string, reader: { parse(value: unknown): T }, context: DirectoryScope, signal: AbortSignal,
) {
  const response = await apiFetch(url, { signal, cache: "no-store" })
  if (!response.ok) throw new Error("Cannot read workbook directory")
  const data = reader.parse(await response.json())
  if (data.companyId !== String(context.companyId) || data.organizationId !== String(context.organizationId)) {
    throw new Error("Workbook directory scope changed")
  }
  return data
}

function VersionHistory({ book, context }: { book: string; context: DirectoryScope }) {
  const { t } = useTranslation()
  const [before, setBefore] = useState<number>()
  const query = useQuery({
    queryKey: ["sales-workbook-versions", context, book, before],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ companyId: String(context.companyId) })
      if (before) params.set("before", String(before))
      const data = await readPage(`/api/sales-workbook-directory/${book}/versions?${params}`, versionPage, context, signal)
      if (data.workbookId !== book) throw new Error("Workbook identity changed")
      return data
    },
    retry: false,
  })
  if (query.isError) return <ModuleDataNotice state={{ status: "error", message: t("workbookActivity.error") }} />
  if (!query.data) return <div role="status" aria-busy="true" aria-label={t("workbookActivity.loading")} className="space-y-2 border-t pt-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
  const versions = query.data.versions
  return <div className="space-y-2 border-t pt-2">
    <ul className="divide-y">{versions.map(v => <li key={v.revision} className="flex flex-wrap gap-3 py-1 text-sm">
      <span>{t("workbookActivity.revision", { revision: v.revision })}</span>
      <a className="text-primary underline" href={workbookSourceHref(context.companyId, book, v.revision, v.sha256)}>{v.fileName}</a>
      <Link className="text-primary underline" href={`/settings/import-jobs/${v.jobId}?companyId=${context.companyId}`}>{t("settings.import.workbook.openReceipt")}</Link>
    </li>)}</ul>
    {before && <button className="mr-3 text-primary underline" onClick={() => setBefore(undefined)}>{t("workbookActivity.firstPage")}</button>}
    {query.data.hasMore && <button className="text-primary underline" onClick={() => setBefore(versions.at(-1)?.revision)}>{t("workbookActivity.older")}</button>}
  </div>
}

export function WorkbookDirectory({ context, onPrepare }: { context: DirectoryScope; onPrepare?: (book: WorkbookSelection) => void }) {
  const { t } = useTranslation()
  const [input, setInput] = useState("")
  const [search, setSearch] = useState("")
  const [after, setAfter] = useState("")
  const [expanded, setExpanded] = useState("")
  const query = useQuery({
    queryKey: ["sales-workbook-directory", context, search, after],
    queryFn: ({ signal }) => readWorkbookDirectory(context, search, after, signal),
    retry: false,
  })
  const books = query.data?.workbooks
  return <section className="space-y-3">
    <form className="flex items-center gap-2" onSubmit={(event) => {
      event.preventDefault()
      setSearch(input.trim()); setAfter(""); setExpanded("")
    }}>
      <Input type="search" maxLength={128} value={input} onChange={(event) => setInput(event.target.value)}
        aria-label={t("workbookActivity.search")} placeholder={t("workbookActivity.search")} className="min-w-0 flex-1" />
      <Button type="submit" variant="outline" size="sm">{t("workbookActivity.find")}</Button>
    </form>
    {query.isError ? <ModuleDataNotice state={{ status: "error", message: t("workbookActivity.error") }} />
      : !books ? <PageSkeleton kind="workspace" aria-label={t("workbookActivity.loading")} />
      : books.length === 0 ? <Empty><EmptyHeader><EmptyDescription>{t("workbookActivity.noMatches")}</EmptyDescription></EmptyHeader></Empty>
      : <ul className="divide-y divide-border rounded-(--panel-radius) border">{books.map(book => <li key={book.id} className="space-y-2 px-(--panel-padding) py-(--item-padding)">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          {onPrepare ? <div className="min-w-0">
            <p className="break-all font-medium">{book.name}</p>
            <code className="break-all text-xs text-muted-foreground">{book.id}</code>
          </div> : <Link className="break-all font-medium text-primary underline"
            href={workbookImportHref(context.companyId, book.id)}>{book.name}</Link>}
          <button type="button" className="text-sm text-primary underline" aria-expanded={expanded === book.id}
            onClick={() => setExpanded(expanded === book.id ? "" : book.id)}>{t("workbookActivity.versions", { count: book.revision, revision: book.revision })}</button>
        </div>
        {onPrepare && <button type="button" disabled={query.isFetching} className="text-sm text-primary underline"
          onClick={() => onPrepare(book)}>{t("workbookActivity.prepareReview")}</button>}
        {expanded === book.id && <VersionHistory key={book.id} book={book.id} context={context} />}
      </li>)}</ul>}
    {after && <button className="mr-3 text-primary underline" onClick={() => setAfter("")}>{t("workbookActivity.firstPage")}</button>}
    {query.data?.hasMore && <button className="text-primary underline" onClick={() => setAfter(books?.at(-1)?.id ?? "")}>{t("workbookActivity.more")}</button>}
  </section>
}
