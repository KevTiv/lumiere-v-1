"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import type { usePersonalDashboard } from "@/hooks/use-personal-dashboard"
import { usePublishDashboard } from "@lumiere/query-hooks/hooks/reports"
import {
  DASHBOARD_WIDTHS,
  reconcilePlacements,
  type DashboardPlacement,
  type PublishedDashboard,
} from "@/lib/dashboard-publication"

type Draft = {
  team: boolean
  fingerprint: string
  placements: DashboardPlacement[]
  reviewing: boolean
}

export function DashboardLayoutEditor({
  organizationId,
  companyId,
  dashboardId,
  layout,
  reload,
  canPublish,
  personal,
}: {
  organizationId: bigint
  companyId: bigint
  dashboardId: string
  canPublish: boolean
  personal: ReturnType<typeof usePersonalDashboard>
  layout: PublishedDashboard
  reload: () => Promise<PublishedDashboard | null>
}) {
  const { t } = useTranslation()
  const publish = usePublishDashboard(organizationId, companyId)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [status, setStatus] = useState<"saved" | "saving" | "failed" | null>(null)
  const { audience, revision, placements } = layout
  const teamAllowed = canPublish && layout.canPublish && !!audience
  if (!teamAllowed && !personal.ready) return null
  const fingerprint = JSON.stringify([layout.fingerprint, personal.revision])
  const stale =
    draft && (draft.fingerprint !== fingerprint || (draft.team ? !teamAllowed : !personal.ready))
  const pending = status === "saving"
  const unchanged =
    JSON.stringify(draft?.placements) ===
    JSON.stringify(draft?.team ? placements : personal.display?.placements)
  const start = (team: boolean) => {
    setStatus(null)
    setDraft({
      team,
      fingerprint,
      placements: team ? placements : (personal.display?.placements ?? placements),
      reviewing: false,
    })
  }
  const savePersonal = async (rows: DashboardPlacement[] | null) => {
    setStatus("saving")
    try {
      await personal.save(rows)
      setDraft(null)
      setStatus(null)
    } catch {
      setStatus("failed")
    }
  }
  const save = async () => {
    if (!draft?.reviewing || !draft.team || !audience || stale || pending || unchanged) return
    setStatus("saving")
    try {
      await publish.mutateAsync({
        dashboardId,
        expectedRevision: revision,
        publication: { ...audience, placements: draft.placements },
      })
      const current = await reload()
      if (
        current?.revision !== revision + 1 ||
        JSON.stringify(current.placements) !== JSON.stringify(draft.placements)
      ) {
        setStatus("failed")
        return
      }
      setDraft(null)
      setStatus("saved")
    } catch {
      setStatus("failed")
    }
  }

  return (
    <section
      className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm"
      data-testid="dashboard-layout-editor"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t("reports.placement.version", { revision })}</h3>
        {personal.personal && <span>{t("reports.placement.personal")}</span>}
        {!draft && personal.ready && (
          <Button size="sm" variant="outline" type="button" onClick={() => start(false)}>
            {t("reports.placement.arrangeMine")}
          </Button>
        )}
        {!draft && teamAllowed && (
          <Button size="sm" variant="outline" type="button" onClick={() => start(true)}>
            {t("reports.placement.arrange")}
          </Button>
        )}
        {status === "saved" && <span role="status">{t("reports.placement.saved")}</span>}
      </div>
      {draft && (
        <>
          <p className="text-muted-foreground">
            {draft.team && audience
              ? t("reports.placement.impact", {
                  users: audience.expectedUsers.length,
                  groups: audience.expectedGroups.length,
                })
              : t("reports.placement.privateHint")}
          </p>
          {draft.team && layout.history.length > 0 && !draft.reviewing && (
            <details>
              <summary className="cursor-pointer font-medium">
                {t("reports.placement.history")}
              </summary>
              <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                {layout.history.map((item) => (
                  <li key={item.revision}>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          placements: reconcilePlacements(placements, item.placements),
                          reviewing: true,
                        })
                      }
                    >
                      {t("reports.placement.restore", { revision: item.revision })}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <ol className="divide-y" aria-busy={pending}>
            {draft.placements.map(({ widgetId, width }, index) => {
              const previous = placements.findIndex((entry) => entry.widgetId === widgetId)
              const name = String(layout.widgets[previous]?.name ?? widgetId)
              return (
                <li key={widgetId} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-32 flex-1 break-words">
                    {index + 1}. {name}
                  </span>
                  {draft.reviewing ? (
                    <span>
                      {t("reports.placement.change", {
                        before: previous + 1,
                        from: placements[previous]?.width,
                        after: index + 1,
                        to: width,
                      })}
                    </span>
                  ) : (
                    <>
                      <Select
                        disabled={pending || !!stale}
                        value={String(width)}
                        onValueChange={(value) => {
                          const next = DASHBOARD_WIDTHS.find((size) => String(size) === value)
                          if (next)
                            setDraft({
                              ...draft,
                              placements: draft.placements.map((row) =>
                                row.widgetId === widgetId ? { ...row, width: next } : row,
                              ),
                            })
                        }}
                      >
                        <SelectTrigger
                          className="h-8 w-24"
                          aria-label={t("reports.placement.width", { name })}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {DASHBOARD_WIDTHS.map((size) => (
                            <SelectItem key={size} value={String(size)}>
                              {size}/12
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!index || pending || !!stale}
                        aria-label={t("reports.placement.moveUp", { name })}
                        onClick={() => {
                          const next = [...draft.placements]
                          next.splice(index - 1, 0, ...next.splice(index, 1))
                          setDraft({ ...draft, placements: next })
                        }}
                      >
                        {t("reports.placement.up")}
                      </Button>
                    </>
                  )}
                </li>
              )
            })}
          </ol>
          {(stale || status === "failed") && !pending && (
            <p role="alert">{t("reports.placement.reviewLatest")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {stale || status === "failed" ? (
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={async () => {
                  if (personal.ready) await personal.reload()
                  if (await reload()) {
                    setDraft(null)
                    setStatus(null)
                  }
                }}
              >
                {t("reports.placement.reload")}
              </Button>
            ) : !draft.team ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={pending || unchanged}
                  onClick={() => void savePersonal(draft.placements)}
                >
                  {t("reports.placement.saveMine")}
                </Button>
                {personal.personal && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void savePersonal(null)}
                  >
                    {t("reports.placement.useTeam")}
                  </Button>
                )}
              </>
            ) : draft.reviewing ? (
              <Button
                type="button"
                size="sm"
                disabled={pending || unchanged}
                onClick={() => void save()}
              >
                {t("reports.placement.publish")}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={unchanged}
                onClick={() => setDraft({ ...draft, reviewing: true })}
              >
                {t("reports.placement.review")}
              </Button>
            )}
            {draft.reviewing && !stale && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => setDraft({ ...draft, reviewing: false })}
              >
                {t("reports.placement.edit")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => {
                setDraft(null)
                setStatus(null)
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
