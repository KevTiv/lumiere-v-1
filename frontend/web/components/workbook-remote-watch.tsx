"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui"
import { z } from "zod"
import { apiFetch } from "../lib/api-fetch"

const watchStatus = z.object({
  available: z.boolean(),
  state: z.enum(["off", "starting", "active", "expired"]),
  expiresAt: z.string().datetime().nullable(),
  lastChangeAt: z.string().datetime().nullable(),
  providerStopped: z.boolean().optional(),
})

export function WorkbookRemoteWatch({ companyId, workbookId }: { companyId: string; workbookId: string }) {
  const { t } = useTranslation()
  const [watch, setWatch] = useState<z.infer<typeof watchStatus>>()
  const [notice, setNotice] = useState<string>()
  const [busy, setBusy] = useState(false)
  const current = useRef<AbortController | null>(null)

  const request = useCallback(async (action: "status" | "start" | "stop") => {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    setBusy(true)
    setNotice(undefined)
    try {
      const base = `/api/documents/workbook-remote/${encodeURIComponent(workbookId)}`
      const query = new URLSearchParams({ companyId })
      const response = await apiFetch(`${base}/watch-${action}?${query}`, {
        method: action === "status" ? "GET" : "POST",
        cache: "no-store",
        signal: controller.signal,
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const detail = z.object({ error: z.string() }).safeParse(payload)
        throw new Error(detail.data?.error ?? t("workbookDrive.watch.failed"))
      }
      const result = watchStatus.parse(payload)
      if (controller.signal.aborted) return
      setWatch(result)
      if (result.providerStopped === false) setNotice(t("workbookDrive.watch.localStop"))
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : t("workbookDrive.watch.failed"))
    } finally {
      if (current.current === controller) {
        current.current = null
        setBusy(false)
      }
    }
  }, [companyId, workbookId, t])

  useEffect(() => {
    void request("status")
    return () => {
      current.current?.abort()
      current.current = null
    }
  }, [request])

  return (
    <div className="space-y-2 border-t pt-3">
      <h4 className="text-sm font-semibold">{t("workbookDrive.watch.title")}</h4>
      {watch && (
        <p className="text-sm text-muted-foreground" role="status">
          {!watch.available ? t("workbookDrive.watch.unavailable")
            : watch.state === "active" && watch.expiresAt
              ? t("workbookDrive.watch.active", { date: new Date(watch.expiresAt).toLocaleString() })
              : t(`workbookDrive.watch.${watch.state}`)}
        </p>
      )}
      {watch?.lastChangeAt && (
        <p className="text-sm text-muted-foreground">
          {t("workbookDrive.watch.lastChange", { date: new Date(watch.lastChangeAt).toLocaleString() })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void request("status")}>
          {t("workbookDrive.watch.check")}
        </Button>
        {watch?.available && watch.state !== "starting" && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void request("start")}>
            {watch.state === "active" ? t("workbookDrive.watch.renew") : t("workbookDrive.watch.start")}
          </Button>
        )}
        {watch && watch.state !== "off" && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void request("stop")}>
            {t("workbookDrive.watch.stop")}
          </Button>
        )}
      </div>
      {notice && <p role="status" className="text-sm">{notice}</p>}
    </div>
  )
}
