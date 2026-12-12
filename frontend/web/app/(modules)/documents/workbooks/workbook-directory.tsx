"use client"

import { useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { z } from "zod"
import { apiFetch } from "@/lib/api-fetch"
import { workbookSourceHref } from "@/lib/guided-import-workbook"

const id = z.string().regex(/^[0-9a-f]{32}$/)
const scope = z.object({ organizationId: z.string(), companyId: z.string(), hasMore: z.boolean() })
const directoryPage = scope.extend({ workbooks: z.array(z.object({
  id, name: z.string(), revision: z.number().int().positive(),
})).max(50) })
const versionPage = scope.extend({ workbookId: id, versions: z.array(z.object({
  revision: z.number().int().positive(), jobId: z.string().regex(/^[1-9]\d{0,19}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), fileName: z.string(),
})).max(50) })

type DirectoryScope = { organizationId: number; companyId: number; identity: string }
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
  if (query.isError) return <p role="alert">{t("workbookActivity.error")}</p>
  if (!query.data) return <p role="status">{t("workbookActivity.loading")}</p>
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

export function WorkbookDirectory({ context }: { context: DirectoryScope }) {
  const { t } = useTranslation()
  const [input, setInput] = useState("")
  const [search, setSearch] = useState("")
  const [after, setAfter] = useState("")
  const [expanded, setExpanded] = useState("")
  const query = useQuery({
    queryKey: ["sales-workbook-directory", context, search, after],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ companyId: String(context.companyId), search, after })
      return readPage(`/api/sales-workbook-directory?${params}`, directoryPage, context, signal)
    },
    retry: false,
  })
  const books = query.data?.workbooks
  return <section className="space-y-3">
    <form className="flex items-center gap-2" onSubmit={(event) => {
      event.preventDefault()
      setSearch(input.trim()); setAfter(""); setExpanded("")
    }}>
      <input type="search" maxLength={128} value={input} onChange={(event) => setInput(event.target.value)}
        aria-label={t("workbookActivity.search")} placeholder={t("workbookActivity.search")} className="rounded border bg-background px-3 py-1" />
      <button type="submit" className="text-primary underline">{t("workbookActivity.find")}</button>
    </form>
    {query.isError ? <p role="alert">{t("workbookActivity.error")}</p>
      : !books ? <p role="status">{t("workbookActivity.loading")}</p>
      : books.length === 0 ? <p>{t("workbookActivity.noMatches")}</p>
      : <ul className="divide-y divide-border rounded-lg border">{books.map(book => <li key={book.id} className="space-y-2 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Link className="font-medium text-primary underline"
            href={`/settings?section=imports&workbookId=${book.id}&companyId=${context.companyId}#guided-import`}>{book.name}</Link>
          <button type="button" className="text-sm text-primary underline" aria-expanded={expanded === book.id}
            onClick={() => setExpanded(expanded === book.id ? "" : book.id)}>{t("workbookActivity.versions", { count: book.revision, revision: book.revision })}</button>
        </div>
        {expanded === book.id && <VersionHistory key={book.id} book={book.id} context={context} />}
      </li>)}</ul>}
    {after && <button className="mr-3 text-primary underline" onClick={() => setAfter("")}>{t("workbookActivity.firstPage")}</button>}
    {query.data?.hasMore && <button className="text-primary underline" onClick={() => setAfter(books?.at(-1)?.id ?? "")}>{t("workbookActivity.more")}</button>}
  </section>
}
