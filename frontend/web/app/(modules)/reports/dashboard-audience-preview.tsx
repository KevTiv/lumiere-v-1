"use client"

import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff, type HistoryDiffValue, type HistoryFieldDiffRow } from "@lumiere/ui/entity-views/history-field-diff"
import type { dashboardAudience } from "../../../lib/dashboard-publication"

type Audience = NonNullable<ReturnType<typeof dashboardAudience>>

/** Show membership changes even when the total number of recipients stays the same. */
export function DashboardAudiencePreview({ current, next }: { current: Audience; next: Audience }) {
  const { t } = useTranslation()
  const fields: HistoryFieldDiffRow[] = []
  const membership = (ids: string[]): HistoryDiffValue => ids.length
    ? { kind: "value", value: ids.join("\n") }
    : { kind: "absent", label: t("common.none") }
  const compare = (id: keyof Audience, label: string) => {
    const before = new Set(current[id])
    const after = new Set(next[id])
    const removed = [...before].filter(value => !after.has(value))
    const added = [...after].filter(value => !before.has(value))
    if (removed.length || added.length) {
      fields.push({
        id, label,
        before: membership(removed),
        after: membership(added),
      })
    }
    return { previous: before.size, proposed: after.size }
  }
  const users = compare("expectedUsers", t("reports.placement.userChanges"))
  const roles = compare("expectedGroups", t("reports.placement.roleChanges"))
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <p role="status">{t("reports.placement.replaceImpact", {
        oldUsers: users.previous, oldGroups: roles.previous,
        users: users.proposed, groups: roles.proposed,
      })}</p>
      <HistoryFieldDiff fields={fields} beforeLabel={t("recordChanges.valueRemoved")} afterLabel={t("recordChanges.valueAdded")} />
    </div>
  )
}
