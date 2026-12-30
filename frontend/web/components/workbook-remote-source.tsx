"use client"

import { useEffect, useId, useRef, useState } from "react"
import { z } from "zod"
import { useTranslation } from "@lumiere/i18n"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { ProviderLogo } from "@lumiere/ui/components/provider-logo"
import { apiFetch } from "../lib/api-fetch"
import { WorkbookAutomation } from "./workbook-automation"
import { WorkbookRemoteWatch } from "./workbook-remote-watch"

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const linked = z.object({
  documentId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .nullable(),
})
const pulled = z.object({
  name: z.string(),
  sha256: digest,
  contentBase64: z.string().max(6_666_668),
})
const reviewed = z.object({
  reviewId: z.string(),
  outputSha256: digest,
  changes: z
    .array(
      z.object({
        coordinate: z.string(),
        key: z.string(),
        previous: z.string(),
        value: z.string(),
      }),
    )
    .max(1_000),
})
const published = z.object({ publishedSha256: digest, replayed: z.boolean() })

type Props = {
  companyId: string
  workbookId: string
  onPulled: (file: File) => void
}

export function WorkbookRemoteSource(props: Props) {
  return (
    <DriveControls key={`${props.companyId}/${props.workbookId}`} {...props} />
  )
}

function DriveControls({ companyId, workbookId, onPulled }: Props) {
  const { t } = useTranslation()
  const [documentId, setDocumentId] = useState("")
  const [bound, setBound] = useState<boolean | null>(null)
  const [target, setTarget] = useState("")
  const writeFieldId = useId()
  const [field, setField] = useState("orderId")
  const [review, setReview] = useState<z.infer<typeof reviewed> | null>(null)
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  const base = `/api/documents/workbook-remote/${encodeURIComponent(workbookId)}`
  const query = `?companyId=${encodeURIComponent(companyId)}`

  async function request<T>(
    action: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    body?: unknown,
  ) {
    const response = await apiFetch(`${base}/${action}${query}`, {
      method: action === "status" ? "GET" : "POST",
      cache: "no-store",
      signal,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    })
    const data: unknown = await response.json()
    if (!response.ok) {
      if (response.status === 409) setReview(null)
      throw new Error(
        z.object({ error: z.string() }).safeParse(data).data?.error ??
          t("workbookDrive.failed"),
      )
    }
    return schema.parse(data)
  }

  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setNotice("")
    try {
      await work(controller.signal)
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error ? error.message : t("workbookDrive.failed"),
        )
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }
  function readStatus() {
    void run(async (signal) => {
      const { documentId: current } = await request("status", linked, signal)
      setBound(current !== null)
      setDocumentId(current ?? "")
    })
  }
  useEffect(() => {
    readStatus()
    return () => {
      active.current?.abort()
      active.current = null
    }
    // The parent keys the component by workbook and company.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function pull(signal: AbortSignal) {
    setReview(null)
    const data = await request("pull", pulled, signal)
    const bytes = Uint8Array.from(atob(data.contentBase64), (char) =>
      char.charCodeAt(0),
    )
    const actual = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("")
    if (actual !== data.sha256) throw new Error(t("workbookDrive.pullMismatch"))
    signal.throwIfAborted()
    onPulled(
      new File([bytes], data.name, {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    )
  }
  return (
    <fieldset
      className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm"
      disabled={busy}
    >
      <legend className="inline-flex items-center gap-1.5 px-1 font-medium">
        <ProviderLogo provider="google-drive" />
        {t("workbookDrive.title")}
      </legend>
      {bound === null && (
        <button type="button" className="underline" onClick={readStatus}>
          {t("workbookDrive.check")}
        </button>
      )}
      {bound === false && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1">
            {t("workbookDrive.documentId")}
            <input
              className="rounded border p-1"
              value={documentId}
              onChange={(event) => setDocumentId(event.target.value)}
              inputMode="numeric"
            />
          </label>
          <button
            type="button"
            className="rounded border px-3 py-1"
            disabled={!/^[1-9]\d*$/.test(documentId)}
            onClick={() =>
              void run(async (signal) => {
                await request("bind", linked, signal, { documentId })
                setBound(true)
                setNotice(t("workbookDrive.connected"))
              })
            }
          >
            {t("workbookDrive.connect")}
          </button>
        </div>
      )}
      {bound && (
        <>
          <WorkbookAutomation companyId={companyId} workbookId={workbookId} />
          <WorkbookRemoteWatch companyId={companyId} workbookId={workbookId} />
          <div className="flex flex-wrap items-center gap-3">
            <span>{t("workbookDrive.document", { id: documentId })}</span>
            <button
              type="button"
              className="rounded border px-3 py-1"
              onClick={() => void run(pull)}
            >
              {t("workbookDrive.pull")}
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <label htmlFor={writeFieldId}>{t("workbookDrive.writeValue")}</label>
              <Select
                value={field}
                onValueChange={(value) => {
                  setReview(null)
                  setField(value)
                }}
              >
                <SelectTrigger id={writeFieldId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="orderId">{t("workbookDrive.orderId")}</SelectItem>
                  <SelectItem value="importStatus">{t("workbookDrive.importStatus")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="grid gap-1">
              {t("workbookDrive.column")}
              <input
                className="rounded border p-1"
                value={target}
                onChange={(event) => {
                  setReview(null)
                  setTarget(event.target.value)
                }}
              />
            </label>
            <button
              type="button"
              className="rounded border px-3 py-1"
              disabled={!target.trim()}
              onClick={() =>
                void run(async (signal) => {
                  setReview(null)
                  setReview(
                    await request("preview", reviewed, signal, {
                      field,
                      valueHeader: target,
                    }),
                  )
                })
              }
            >
              {t("workbookDrive.preview")}
            </button>
          </div>
          {review && (
            <>
              <div className="max-h-64 overflow-auto">
                <table className="w-full text-left">
                  <caption className="text-left">
                    {t("workbookDrive.caption")}
                  </caption>
                  <thead>
                    <tr>
                      {[
                        t("workbookDrive.cell"),
                        t("workbookDrive.key"),
                        t("workbookDrive.current"),
                        t("workbookDrive.proposed"),
                      ].map((label) => (
                        <th key={label} scope="col">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {review.changes.map((change) => (
                      <tr key={change.coordinate}>
                        <td>{change.coordinate}</td>
                        <td>{change.key}</td>
                        <td>{change.previous || t("workbookDrive.blank")}</td>
                        <td>{change.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                className="rounded border px-3 py-1 font-medium"
                onClick={() =>
                  void run(async (signal) => {
                    const result = await request("publish", published, signal, {
                      reviewId: review.reviewId,
                      expectedOutputSha256: review.outputSha256,
                    })
                    if (result.publishedSha256 !== review.outputSha256)
                      throw new Error(t("workbookDrive.publishMismatch"))
                    setReview(null)
                    setNotice(
                      result.replayed
                        ? t("workbookDrive.replayed")
                        : t("workbookDrive.saved"),
                    )
                  })
                }
              >
                {t("workbookDrive.confirm")}
              </button>
            </>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  )
}
