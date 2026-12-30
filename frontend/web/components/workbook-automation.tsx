"use client"

import Link from "next/link"
import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui"
import { z } from "zod"
import { prepareWorkbookReview } from "../lib/assistant-workbook-review"
import { apiFetch } from "../lib/api-fetch"
import { workbookImportHref } from "../lib/sales-workbook-activity"

const statusSchema = z.object({
  enabled: z.boolean(),
  lastCheckedAt: z.string().datetime({ offset: true }).nullable(),
  lastOutcome: z.enum(["unchanged", "prepared", "retry", "needsReview", "accessDenied"]).nullable(),
  proposalId: z.string().regex(/^[0-9a-f]{32}$/).nullable(),
  nextCheckAt: z.string().datetime({ offset: true }).nullable(),
})

export function WorkbookAutomation({ companyId, workbookId }: { companyId: string; workbookId: string }) {
  const { t, i18n } = useTranslation()
  const { identity, organizationId } = useErpSession()
  const client = useQueryClient()
  const [notice, setNotice] = useState("")
  const queryKey = ["workbook-automation", organizationId, identity, companyId, workbookId]
  async function request(action: "status" | "enable" | "disable", signal?: AbortSignal) {
    const query = new URLSearchParams({ companyId })
    const response = await apiFetch(`/api/documents/workbook-remote/${encodeURIComponent(workbookId)}/automation-${action}?${query}`, {
      method: action === "status" ? "GET" : "POST", cache: "no-store", signal,
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) throw new Error(z.object({ error: z.string() }).safeParse(data).data?.error ?? t("workbookDrive.automation.failed"))
    return statusSchema.parse(data)
  }
  const query = useQuery({
    queryKey, queryFn: ({ signal }) => request("status", signal),
    refetchInterval: q => q.state.data?.enabled ? 15_000 : false,
    staleTime: 0, gcTime: 0, retry: false,
  })
  const prepare = useMutation({ mutationFn: () => prepareWorkbookReview(Number(companyId), workbookId) })
  const toggle = useMutation({
    mutationFn: (enable: boolean) => request(enable ? "enable" : "disable"),
    onMutate: async () => { setNotice(""); prepare.reset(); await client.cancelQueries({ queryKey }) },
    onSuccess: async (status) => {
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, status)
    },
    onError: (error) => { setNotice(error.message); void query.refetch() },
  })
  const status = query.data
  const date = (timestamp: string) => new Date(timestamp).toLocaleString(i18n.resolvedLanguage)
  return <section className="space-y-2 border-t pt-3" aria-label={t("workbookDrive.automation.title")}>
    <h4 className="font-semibold">{t("workbookDrive.automation.title")}</h4>
    <p className="text-muted-foreground">{t("workbookDrive.automation.hint")}</p>
    {status && <>
      {status.lastOutcome && <p role="status">{t(`workbookDrive.automation.${status.lastOutcome}`)}</p>}
      {status.lastCheckedAt && <p>{t("workbookDrive.automation.last", { date: date(status.lastCheckedAt) })}</p>}
      {status.enabled && status.nextCheckAt && <p>{t("workbookDrive.automation.next", { date: date(status.nextCheckAt) })}</p>}
      {status.proposalId && (prepare.data?.status !== "prepared" || status.proposalId !== prepare.data.proposal.proposalId) && <Link className="text-primary underline" href={workbookImportHref(companyId, workbookId, status.proposalId)}>
        {t("workbookDrive.automation.open")}
      </Link>}
    </>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={prepare.isPending || toggle.isPending} onClick={() => prepare.mutate()}>
        {t("workbookDrive.automation.now")}
      </Button>
      {status && <Button type="button" size="sm" variant="outline" disabled={toggle.isPending || (query.isError && !status.enabled)}
        onClick={() => toggle.mutate(!status.enabled)}>
        {t(status.enabled ? "workbookDrive.automation.disable" : "workbookDrive.automation.enable")}
      </Button>}
      <Button type="button" size="sm" variant="ghost" disabled={query.isFetching || toggle.isPending}
        onClick={() => { setNotice(""); prepare.reset(); void query.refetch() }}>{t("workbookDrive.automation.refresh")}</Button>
    </div>
    {prepare.data && <p role="status">{prepare.data.status === "unchanged" ? t("workbookDrive.automation.unchanged")
      : <Link className="text-primary underline" href={workbookImportHref(companyId, workbookId, prepare.data.proposal.proposalId)}>
        {t("workbookDrive.automation.open")}</Link>}</p>}
    {prepare.isError && <p role="alert">{prepare.error.message}</p>}
    {(notice || query.isError) && <p role="alert">{notice || t("workbookDrive.automation.failed")}</p>}
  </section>
}
