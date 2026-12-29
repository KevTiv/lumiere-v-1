"use client"

import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { reviewLabels } from "./labels"
import type { Changeset } from "./model"
import { prepareProposal, proposalGroups, restoreProposal } from "./proposals"

const copy = {
  title: ["Propose changes", "Proposer des changements", "Tanga impinduka", "Pendekeza mabadiliko"],
  hint: [
    "Keep a review draft in this tab. Open a change to compare it before staging. Nothing is submitted automatically.",
    "Conservez un brouillon dans cet onglet. Ouvrez un changement pour le comparer avant sélection. Aucun envoi automatique.",
    "Bika ibyo usuzuma muri iyi tab. Fungura impinduka uyigereranye mbere yo kuyihitamo. Nta cyoherezwa cyikora.",
    "Hifadhi rasimu ya ukaguzi katika kichupo hiki. Fungua badiliko ili kulinganisha kabla ya kuchagua. Hakuna kinachotumwa kiotomatiki.",
  ],
  manual: [
    "Keep this change",
    "Garder ce changement",
    "Bika iyi mpinduka",
    "Hifadhi badiliko hili",
  ],
  workflow: [
    "Keep similar changes",
    "Garder les changements similaires",
    "Bika impinduka zisa",
    "Hifadhi mabadiliko yanayofanana",
  ],
  clear: [
    "Discard local draft",
    "Supprimer le brouillon local",
    "Siba umushinga wabitswe hano",
    "Futa rasimu ya hapa",
  ],
  offline: [
    "Reconnect and refresh before reopening this draft.",
    "Reconnectez-vous et actualisez avant de rouvrir ce brouillon.",
    "Ongera uhuze interineti maze uvugurure mbere yo gufungura umushinga.",
    "Unganisha tena na uonyeshe upya kabla ya kufungua rasimu.",
  ],
  expired: [
    "The draft expired or the review changed. Select again.",
    "Le brouillon a expiré ou la révision a changé. Refaites la sélection.",
    "Umushinga warangiye cyangwa isuzuma ryahindutse. Ongera uhitemo.",
    "Rasimu imekwisha muda au ukaguzi umebadilika. Chagua tena.",
  ],
  error: [
    "This tab cannot store a draft.",
    "Cet onglet ne peut pas conserver de brouillon.",
    "Iyi tab ntishobora kubika umushinga.",
    "Kichupo hiki hakiwezi kuhifadhi rasimu.",
  ],
} satisfies Record<string, [string, string, string, string]>

type Props = {
  data: Changeset
  storageKey: string
  current?: string
  busy: boolean
  onOpen: (groupId: string) => void
}
type Local = { raw: string; deviceId: string }
const touch = "h-auto min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"

export function ReviewProposals({ data, storageKey, current, busy, onOpen }: Props) {
  const { i18n } = useTranslation()
  const language = i18n?.language
  const label = reviewLabels(language)
  const locale = language?.toLowerCase().split(/[-_]/)[0]
  const index = locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  const text = (key: keyof typeof copy) => copy[key][index]
  const key = storageKey + ":review-proposal"
  const deviceKey = key + ":device"
  const [local, setLocal] = useState<Local>()
  const [error, setError] = useState(false)
  const [offline, setOffline] = useState(false)
  const [position, setPosition] = useState(0)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    // Reconnection alone does not reauthorize a cached comparison. The
    // normal saved-task GET remounts this view after the permissions check.
    const disconnected = () => setOffline(true)
    if (!navigator.onLine) disconnected()
    window.addEventListener("offline", disconnected)
    try {
      const raw = sessionStorage.getItem(key)
      const deviceId = sessionStorage.getItem(deviceKey)
      setLocal(raw && deviceId ? { raw, deviceId } : undefined)
      setPosition(0)
    } catch {
      setError(true)
    }
    return () => window.removeEventListener("offline", disconnected)
  }, [key, deviceKey])

  const draft = useMemo(
    () => local && restoreProposal(data, storageKey, local.deviceId, local.raw),
    [data, local, storageKey],
  )
  const proposed = useMemo(
    () => (open && !local ? proposalGroups(data, current)[0] : undefined),
    [data, current, local, open],
  )
  const related = useMemo(
    () => (proposed ? proposalGroups(data, current, "workflow_review").length : 0),
    [data, current, proposed],
  )
  const selected = draft?.[position]

  function save(producer: "manual_review" | "workflow_review") {
    if (!current || local || busy) return
    try {
      const deviceId = crypto.randomUUID()
      const raw = prepareProposal(data, storageKey, deviceId, current, producer)
      if (!raw) return setError(true)
      sessionStorage.setItem(deviceKey, deviceId)
      sessionStorage.setItem(key, raw)
      setPosition(0)
      setLocal({ raw, deviceId })
    } catch {
      setError(true)
    }
  }

  function discard() {
    try {
      sessionStorage.removeItem(key)
      sessionStorage.removeItem(deviceKey)
      setLocal(undefined)
      setError(false)
    } catch {
      setError(true)
    }
  }

  function inspect() {
    if (busy || offline || !navigator.onLine || !local || !selected) return
    if (
      restoreProposal(data, storageKey, local.deviceId, local.raw)?.[position]?.id === selected.id
    ) {
      onOpen(selected.id)
    } else {
      discard()
    }
  }

  if (!local && (data.review?.status !== "draft" || !data.organizationId || !current)) return null
  return (
    <details
      className="rounded-(--panel-radius) border px-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-3 font-medium">
        {text("title")}
        {draft && <> · {draft.length}</>}
      </summary>
      <div className="space-y-2 pb-3">
        <p className="text-muted-foreground">{text("hint")}</p>
        {offline && <p role="status">{text("offline")}</p>}
        {error && <p role="alert">{text("error")}</p>}
        {local ? (
          <>
            {draft && selected ? (
              <div className="flex flex-wrap items-center gap-2">
                {draft.length > 1 && (
                  <>
                    <Button
                      className={touch}
                      type="button"
                      variant="outline"
                      disabled={!position}
                      onClick={() => setPosition(position - 1)}
                    >
                      {label("previous")}
                    </Button>
                    <span className="tabular-nums" aria-live="polite">
                      {position + 1} / {draft.length}
                    </span>
                    <Button
                      className={touch}
                      type="button"
                      variant="outline"
                      disabled={position + 1 === draft.length}
                      onClick={() => setPosition(position + 1)}
                    >
                      {label("next")}
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  className={touch}
                  disabled={busy || offline}
                  onClick={inspect}
                >
                  {label(selected.adapter)} · {selected.record}
                </Button>
              </div>
            ) : (
              <p role="status">{text("expired")}</p>
            )}
            <Button type="button" className={touch} variant="outline" onClick={discard}>
              {text("clear")}
            </Button>
          </>
        ) : proposed ? (
          <>
            <p>
              {label(proposed.adapter)} · {proposed.record} · {label(proposed.reason)}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                className={touch}
                variant="outline"
                disabled={busy}
                onClick={() => save("manual_review")}
              >
                {text("manual")}
              </Button>
              {related > 1 && (
                <Button
                  type="button"
                  className={touch}
                  variant="outline"
                  disabled={busy}
                  onClick={() => save("workflow_review")}
                >
                  {text("workflow")} ({related})
                </Button>
              )}
            </div>
          </>
        ) : (
          <p>{label("record")}</p>
        )}
      </div>
    </details>
  )
}
