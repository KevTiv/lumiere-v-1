"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Button } from "@lumiere/ui/components/button"
import { apiFetch } from "../lib/api-fetch"

interface Props {
  documentId: string
  companyId: bigint
  kind: "archive" | "discard"
}

export function DocumentArchiveDownload({ documentId, companyId, kind }: Props) {
  const { t } = useTranslation()
  const session = useErpSession()
  const { permissionsReady, currentUser, checkPermission } = useRBAC()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const allowed = permissionsReady && session.activeCompanyReady && !!session.identity &&
    currentUser?.id === session.identity && !!session.organizationId &&
    companyId > 0n && String(session.activeCompanyId) === String(companyId) &&
    checkPermission("document", "read").allowed && checkPermission("document_version", "read").allowed &&
    (kind !== "discard" || checkPermission("document", "admin").allowed)
  useEffect(() => {
    setFailed(false)
    setBusy(false)
    return () => { request.current?.abort(); request.current = null }
  }, [session.identity, session.organizationId, allowed, companyId, documentId, kind])

  if (!allowed) return null
  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setFailed(false)
    try {
      const query = new URLSearchParams({ organizationId: String(session.organizationId), companyId: String(companyId), documentId, kind })
      const response = await apiFetch('/api/documents/archive?' + query, { cache: "no-store", signal: controller.signal })
      if (!response.ok || response.headers.get("content-type") !== "application/zip") throw new Error()
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const href = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = href
      link.download = `document-${documentId}-${kind}.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }

  return <div>
    <Button size="sm" variant="outline" disabled={busy} onClick={(event) => {
      event.stopPropagation()
      void download()
    }}>
      {busy ? t("documents.archive.preparing") : kind === "archive" ? t("documents.archive.previous") : t("documents.archive.all")}
    </Button>
    {failed && <p role="alert" className="text-sm text-destructive">{t("documents.archive.error")}</p>}
  </div>
}
