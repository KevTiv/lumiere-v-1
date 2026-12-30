"use client"

import { useEffect, useRef, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import type { HumanTaskRow } from "@lumiere/query-hooks/hooks/approvals"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import { apiFetch } from "../lib/api-fetch"
import { checkedPaymentReview, type PaymentReview, type ReviewFile } from "../lib/payment-review"

type Props = {
  task: HumanTaskRow
  organizationId: number
  companyId: number
  actor: string | null
  disabled: boolean
  approve: () => void
}

export function PaymentReviewButton(props: Props) {
  const { task, organizationId, companyId, actor } = props
  const { permissionsReady, currentUser, roles, policies } = useRBAC()
  const session = useErpSession()
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const enabled = permissionsReady && session.activeCompanyReady && session.activeCompanyId === companyId
    && session.organizationId === organizationId && !!session.identity && currentUser?.id === session.identity
    && actor != null && Number(task.organizationId ?? task.organization_id) === organizationId
    && Number(task.companyId ?? task.company_id) === companyId
  const key = JSON.stringify([organizationId, companyId, session.identity, roles, policies, actor, task.id, task.revision, task.instanceRevision ?? task.instance_revision])
  return <>
    <Button size="sm" type="button" disabled={!enabled || props.disabled} onClick={() => setOpen(true)} data-testid={`approval-review-payment-${task.id}`}>
      {t("approvals.review.paymentFiles.open")}
    </Button>
    {open && enabled && <ReviewDialog {...props} key={key} close={() => setOpen(false)} />}
  </>
}

function ReviewDialog({ task, organizationId, companyId, actor, disabled, approve, close }: Props & { close: () => void }) {
  const { t, i18n } = useTranslation()
  const currencies = useCurrencies()
  const [review, setReview] = useState<PaymentReview | null>(null)
  const [error, setError] = useState(false)
  const [verified, setVerified] = useState<string[]>([])
  const [loadingFile, setLoadingFile] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  const id = String(task.subjectId ?? task.subject_id)
  const revision = task.subjectRevisionHash ?? task.subject_revision_hash ?? ""
  const query = new URLSearchParams({
    organizationId: String(organizationId), companyId: String(companyId), taskId: String(task.id),
    revision: String(task.revision), ...(actor ? { actingFor: actor } : {}),
  })
  const url = `/api/documents/payment-review?${query}`
  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    void apiFetch(url, { signal: controller.signal, cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("Review unavailable")
      const data = checkedPaymentReview(await response.json(), id, revision)
      if (!controller.signal.aborted) setReview(data)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [url, id, revision])

  async function download(file: ReviewFile) {
    const signal = request.current?.signal
    if (!signal || signal.aborted || loadingFile) return
    setLoadingFile(file.versionId)
    try {
      const response = await apiFetch(`${url}&versionId=${file.versionId}`, { signal, cache: "no-store" })
      if (!response.ok) throw new Error("Download unavailable")
      const bytes = await response.arrayBuffer()
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
      if (Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") !== file.checksum) throw new Error("File changed")
      if (signal.aborted) return
      const link = document.createElement("a")
      link.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }))
      link.download = file.fileName
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      setVerified((prior) => [...prior, file.versionId])
    } catch {
      if (!signal.aborted) setError(true)
    } finally {
      if (!signal.aborted) setLoadingFile(null)
    }
  }

  const payment = review?.payment
  const code = currencies.data?.find((row) => String(row.id) === payment?.currencyId)?.code
  const settlement = payment?.settlement != null && typeof code === "string" && /^[A-Z]{3}$/.test(code)
    ? new Intl.NumberFormat(i18n.language, { style: "currency", currency: code, currencyDisplay: "code" }).format(payment.settlement)
    : null
  return <Dialog open onOpenChange={(next) => !next && close()}>
    <ErpModalContent size="review">
      <ErpModalHeader>
        <DialogTitle>{t("approvals.review.paymentFiles.title")}</DialogTitle>
        <DialogDescription>{t("approvals.review.paymentFiles.explain")}</DialogDescription>
      </ErpModalHeader>
      <ErpModalBody className="space-y-4">
        {error ? <p role="alert">{t("approvals.review.paymentFiles.unavailable")}</p> : !review ? <p role="status">{t("common.loading")}</p> : <>
          <div className="flex flex-wrap justify-between gap-2 rounded-(--panel-radius) border p-(--panel-padding) font-medium">
            <span className="break-all">{payment?.reference || t("approvals.review.paymentFiles.payment", { id })}</span>
            <span className="tabular-nums">{settlement ?? t("approvals.review.paymentFiles.noAmount")}</span>
          </div>
          {review.files.length === 0 && <p>{t("approvals.review.paymentFiles.empty")}</p>}
          {review.files.map((file) => <div key={file.versionId} className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="break-all font-medium">{file.fileName}</p>
              <p className="text-sm text-muted-foreground">{t("approvals.review.paymentFiles.version", { version: file.versionNumber })}</p>
            </div>
            <Button type="button" disabled={!!loadingFile} size="sm" variant="outline" onClick={() => void download(file)}>
              {loadingFile === file.versionId ? t("common.loading") : verified.includes(file.versionId)
                ? t("approvals.review.paymentFiles.downloadAgain") : t("approvals.review.paymentFiles.download")}
            </Button>
          </div>)}
        </>}
      </ErpModalBody>
      <ErpModalFooter>
        <Button type="button" variant="outline" onClick={close}>{t("common.cancel")}</Button>
        <Button type="button" data-testid={`approval-approve-${task.id}`}
          disabled={disabled || !!loadingFile || error || !settlement || !review?.files.every((file) => verified.includes(file.versionId))}
          onClick={() => { close(); approve() }}>{t("approvals.review.paymentFiles.approve")}</Button>
      </ErpModalFooter>
    </ErpModalContent>
  </Dialog>
}
