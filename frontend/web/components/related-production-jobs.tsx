"use client"

import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useFarmOperationsEnabled } from "@/lib/use-farm-operations-enabled"
import {
  farmApiPath, farmBatchPath, farmRecordId, farmRequest, type JobSource,
} from "../app/(modules)/farm-batches/farm-batch-model"

type RelatedJob = { id: string; reference: string }

export function RelatedProductionJobs({ source, recordId, companyId }: {
  source: JobSource
  recordId: string
  companyId: bigint | null | undefined
}) {
  const { t } = useTranslation()
  const { identity, organizationId, activeCompanyId } = useErpSession()
  const enabled = useFarmOperationsEnabled(activeCompanyId)
  const company = String(companyId)
  const ready = enabled && company === String(activeCompanyId) && farmRecordId(recordId)
  const result = useQuery({
    queryKey: ["job-links", identity, organizationId, company, source, recordId],
    queryFn: ({ signal }) => farmRequest<RelatedJob[]>(
      farmApiPath(company, "/related", { source, id: recordId }), { signal },
    ),
    enabled: ready,
    retry: false,
    gcTime: 0,
  })
  if (!ready || !result.isSuccess || !result.data.length) return null
  return (
    <nav aria-label={t("nav.farmBatches")} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
      <span className="text-muted-foreground">{t("nav.farmBatches")}</span>
      {result.data.map(({ id, reference }) => (
        <Link key={id} prefetch={false} href={farmBatchPath + "/" + id}
          className="wrap-anywhere text-primary underline underline-offset-4">{reference}</Link>
      ))}
    </nav>
  )
}
