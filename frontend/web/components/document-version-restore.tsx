"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Textarea } from "@lumiere/ui/components/textarea"
import { apiFetch } from "../lib/api-fetch"
import {
  reviewDocumentRestore, restoreDocumentVersion, type RestoreReview,
} from "../lib/document-version-restore"
import { DocumentViewerError } from "../lib/document-viewer"
import type { useManagedDocumentUpload } from "../lib/use-managed-document-upload"
import { useDocumentViewerAccess } from "./document-viewer-dialog"

type RestoreProps = {
  organizationId: bigint
  companyId: bigint
  documentId: string
  versionId: string
  uploads: Pick<ReturnType<typeof useManagedDocumentUpload>, "canVersion" | "pending" | "assertCurrent" | "submit">
}

/** A file restore is an ordinary, receipt-backed check-in with an additional base guard. */
export function DocumentVersionRestore(props: RestoreProps) {
  const { organizationId, companyId, documentId, versionId, uploads } = props
  const access = useDocumentViewerAccess(organizationId, null, JSON.stringify([documentId, versionId]))
  if (!access.canRead || !access.includeVersions || access.scope.companyId !== companyId ||
    !uploads.canVersion) return null
  return <RestoreAction key={access.viewerKey} {...props} />
}

function RestoreAction({ organizationId, companyId, documentId, versionId, uploads }: RestoreProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState<RestoreReview>()
  const [error, setError] = useState<string>()
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const request = { scope: { organizationId, companyId }, documentId, versionId, fetcher: apiFetch }
  const close = () => {
    if (saving) return
    controller.current?.abort()
    setOpen(false)
  }

  const start = async () => {
    controller.current?.abort()
    const active = new AbortController()
    controller.current = active
    setOpen(true)
    setReview(undefined)
    setError(undefined)
    setReason("")
    setSaved(false)
    try {
      uploads.assertCurrent("version")
      const result = await reviewDocumentRestore({ ...request, signal: active.signal })
      uploads.assertCurrent("version")
      if (!active.signal.aborted) setReview(result)
    } catch {
      if (!active.signal.aborted) setError(t("documents.versionRestore.unavailable", {
        defaultValue: "The earlier file or current version is unavailable. Reopen the document to check access.",
      }))
    }
  }

  const savingNow = useRef(false)
  const save = async () => {
    const signal = controller.current?.signal
    if (!review || !signal || signal.aborted || savingNow.current || !reason.trim()) return
    savingNow.current = true
    setSaving(true)
    try {
      await restoreDocumentVersion({
        ...request, signal, review,
        reason: t("documents.versionRestore.note", {
          defaultValue: "Restored version {{version}} — {{reason}}",
          version: review.original.versionNumber, reason: reason.trim(),
        }),
        assertCurrent: () => uploads.assertCurrent("version"),
        submit: uploads.submit,
      })
      if (!signal.aborted) setSaved(true)
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof DocumentViewerError
        ? t("documents.versionRestore.changed", {
            defaultValue: "The file, current version or access could not be verified. Check your receipts and review the latest version.",
          })
        : t("documents.versionRestore.failed", {
            defaultValue: "The new version could not be confirmed. Check the save receipt, document lock and latest version before trying again.",
          }))
    } finally {
      savingNow.current = false
      if (!signal.aborted) setSaving(false)
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={uploads.pending}
        data-testid="document-version-restore" data-version-id={versionId} onClick={(event) => {
          event.stopPropagation()
          void start()
        }}>
        {t("documents.versionRestore.action", { defaultValue: "Restore as new version" })}
      </Button>
      <Dialog open={open} onOpenChange={(value) => { if (!value) close() }}>
        <ErpModalContent size="form" showCloseButton={!saving}>
          <ErpModalHeader>
            <DialogTitle>
              {t("documents.versionRestore.title", { defaultValue: "Restore an earlier file" })}
            </DialogTitle>
            <DialogDescription>
              {t("documents.versionRestore.description", {
                defaultValue: "Save a copy as the current file. Earlier versions and linked business records stay unchanged.",
              })}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            {saved ? (
              <p role="status">{t("documents.versionRestore.saved", {
                defaultValue: "The earlier file was saved as a new version.",
              })}</p>
            ) : error ? (
              <p role="alert" className="text-sm text-destructive">{error}</p>
            ) : !review ? (
              <p role="status">{t("documents.versionRestore.loading", { defaultValue: "Checking versions…" })}</p>
            ) : (
              <div className="space-y-4">
                <p className="break-words text-sm">
                  {t("documents.versionRestore.review", {
                    defaultValue: "Copy {{file}} from version {{source}}. Version {{base}} will remain in history.",
                    file: review.original.fileName, source: review.original.versionNumber,
                    base: review.base.versionNumber,
                  })}
                </p>
                <label className="block space-y-2 text-sm font-medium">
                  <span>{t("documents.versionRestore.reason", { defaultValue: "Reason for restoring" })}</span>
                  <Textarea variant="plain" value={reason} onChange={(event) => setReason(event.target.value)}
                    required maxLength={1000} disabled={saving} />
                </label>
              </div>
            )}
          </ErpModalBody>
          <ErpModalFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {saved || error ? t("common.close", { defaultValue: "Close" }) : t("common.cancel", { defaultValue: "Cancel" })}
            </Button>
            {!saved && !error && (
              <Button type="button" onClick={() => void save()}
                disabled={!review || !reason.trim() || saving || uploads.pending}>
                {saving ? t("common.saving", { defaultValue: "Saving…" })
                  : t("documents.versionRestore.save", { defaultValue: "Save new version" })}
              </Button>
            )}
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </>
  )
}
