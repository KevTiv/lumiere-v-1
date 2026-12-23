"use client"

import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff, type HistoryFieldDiffRow } from "@lumiere/ui/entity-views/history-field-diff"
import type { Revision } from "./proposal"

type Plan = Revision["plans"][number]
interface Props {
  rows: Revision[]
  head: Revision
  plan: Plan
  people: readonly { label: string; value: string }[]
}

/** The rules endpoint omits unauthorized revisions and superseded source versions.
 * A hole in that list cannot establish the previous values. */
export function RuleRevisionChanges({ rows, head, plan, people }: Props) {
  const { t } = useTranslation()
  if (!Number.isSafeInteger(head.revision) || head.revision <= 1) return null
  const revisions = rows.filter((row) => row.pack === head.pack)
  const prior = revisions.filter((row) => row.revision === head.revision - 1)
  if (prior.length !== 1 || revisions.filter((row) => row.revision === head.revision).length !== 1) return null
  const before = prior[0]
  const sameRule = (row: Plan) => row.effective.key === plan.effective.key
  const matches = before.plans.filter(sameRule)
  if (matches.length !== 1 || head.plans.filter(sameRule).length !== 1) return null
  const previous = matches[0]
  const fields: HistoryFieldDiffRow[] = []
  function add(id: string, label: string, from?: string, to?: string) {
    if (from === undefined || to === undefined || from === to) return
    fields.push({ id, label, before: { kind: "value", value: from }, after: { kind: "value", value: to } })
  }
  function person(revision: Revision, role: string) {
    const identity = revision.bindings.roles?.[role]
    return identity ? people.find((p) => p.value === identity)?.label : undefined
  }

  const a = previous.effective
  const b = plan.effective
  add("owner", t("formalities.owner"), person(before, a.owner), person(head, b.owner))
  add("reviewer", t("formalities.reviewer"), person(before, a.reviewer), person(head, b.reviewer))
  add("proof", t("formalities.proof"), [...a.proof].sort().join("\n"), [...b.proof].sort().join("\n"))
  add("zone", t("formalities.zone"), a.due.zone, b.due.zone)

  // A new period is not a rescheduled deadline. Keep the full trace below.
  const dates = new Map(previous.dates.map((item) => [item.key, item]))
  function stamp(micros: number) {
    return Number.isSafeInteger(micros) ? new Date(micros / 1000).toISOString() : undefined
  }
  for (const date of plan.dates) {
    const old = dates.get(date.key)
    if (!old || old.start !== date.start || old.end !== date.end) continue
    add("due-" + date.key, t("formalities.due", { end: date.end }), stamp(old.dueMicros), stamp(date.dueMicros))
  }
  if (!fields.length) return null
  return (
    <details className="min-w-0 space-y-2" data-testid="rule-revision-changes">
      <summary className="cursor-pointer font-medium">{t("formalities.compare", { count: fields.length })}</summary>
      <HistoryFieldDiff
        fields={fields}
        beforeLabel={t("formalities.revision", { revision: before.revision })}
        afterLabel={t("formalities.revision", { revision: head.revision })}
      />
    </details>
  )
}
