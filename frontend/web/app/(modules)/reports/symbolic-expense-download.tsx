"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { exactReportId } from "@lumiere/query-hooks/hooks/owner-reports"
import { apiFetch } from "@lumiere/query-hooks/http"
import { Button } from "@lumiere/ui/components/button"

// Keep fresh and reopened PDFs out of mutation caches, previews and URL state.
export async function downloadPrivatePdf(response: Response, signal: AbortSignal, savedId?: string) {
  const id = savedId ?? exactReportId(response.headers.get("x-lumiere-owner-report-id") ?? undefined)
  if (!id || !response.ok || response.headers.get("content-type")?.split(";")[0]?.trim() !== "application/pdf") {
    throw new Error("Missing private report receipt")
  }
  const bytes = await response.blob()
  if (await bytes.slice(0, 5).text() !== "%PDF-") throw new Error("Invalid PDF")
  signal.throwIfAborted()
  const url = URL.createObjectURL(bytes)
  try {
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "monthly_expense_review_v1.pdf"
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
  return id
}

export function PrivateExpenseHistoryRow({ id, generatedAt, onSaved, requiresConfirmation }: {
  id: string
  generatedAt: string
  onSaved: (id: string) => void
  requiresConfirmation: boolean
}) {
  const active = useRef<AbortController | null>(null)
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle")
  useLayoutEffect(() => {
    const clear = () => {
      active.current?.abort()
      active.current = null
      setStatus("idle")
    }
    const hide = () => { if (document.hidden) clear() }
    document.addEventListener("visibilitychange", hide)
    window.addEventListener("pagehide", clear)
    return () => {
      active.current?.abort()
      document.removeEventListener("visibilitychange", hide)
      window.removeEventListener("pagehide", clear)
    }
  }, [])

  async function download(action: "pdf" | "rerun") {
    if (active.current || (action === "rerun" && requiresConfirmation)) return
    const controller = new AbortController()
    active.current = controller
    setStatus("loading")
    try {
      const response = await apiFetch("/api/reports/history/" + id + "/" + action, {
        method: action === "pdf" ? "GET" : "POST", cache: "no-store",
        referrerPolicy: "origin", redirect: "error", signal: controller.signal,
      })
      const receipt = await downloadPrivatePdf(response, controller.signal, action === "pdf" ? id : undefined)
      if (controller.signal.aborted) return
      setStatus("idle")
      if (action === "rerun") onSaved(receipt)
    } catch {
      if (!controller.signal.aborted) setStatus("failed")
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return (
    <div className="ph-no-capture ph-mask flex flex-wrap items-center justify-between gap-3 rounded-(--panel-radius) border p-(--panel-padding)">
      <div>
        <p className="font-medium">Private monthly expense summary</p>
        <time className="text-muted-foreground" dateTime={generatedAt}>{generatedAt}</time>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={status === "loading"} onClick={() => void download("pdf")}>Download saved PDF</Button>
        {requiresConfirmation
          ? <span className="self-center text-muted-foreground">Review the accepted layout to run it again.</span>
          : <Button size="sm" variant="outline" disabled={status === "loading"} onClick={() => void download("rerun")}>Rerun and save new PDF</Button>}
      </div>
      {status === "loading" && <p role="status">Checking access…</p>}
      {status === "failed" && <p role="alert">Could not verify the download. Check your access and report history before trying again.</p>}
    </div>
  )
}
