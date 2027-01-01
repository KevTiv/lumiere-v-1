"use client"

import { useTranslation } from "@lumiere/i18n"
import type { AuditEvent } from "../lib/audit-log-model"
import { humanizeEnumValue } from "../lib/entity-row-values"
import { ChangeReview } from "./change-review"

export function auditFieldLabel(field: string): string {
  return humanizeEnumValue(field).replace(/\bid\b/gi, "ID")
}

/** What the audit row captured: a field diff, or the recorded text when it is not structured. */
export function AuditEventChanges({ event }: { event: AuditEvent }) {
  const { t } = useTranslation()
  // An update whose writer captured one side only cannot prove what the other side held.
  const compared = new Set(event.changes.map(({ field }) => field))
  const nameOnly = event.changedFields.filter((field) => !compared.has(field))
  const raw = [
    { label: t("recordChanges.before"), value: event.rawBefore },
    { label: t("recordChanges.after"), value: event.rawAfter },
  ].filter(({ value }) => value !== null)
  if (compared.size === 0 && nameOnly.length === 0 && raw.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("settings.auditLog.noValues")}</p>
  }
  return (
    <div className="min-w-0 space-y-3">
      {event.changes.length > 0 && (
        <ChangeReview fields={event.changes.map((change) => ({ ...change, id: change.field, label: auditFieldLabel(change.field) }))} />
      )}
      {raw.map(({ label, value }) => (
        <div key={label} className="min-w-0 space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
          <pre className="max-h-64 overflow-auto rounded-(--panel-radius) bg-muted/50 p-(--panel-padding) text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</pre>
        </div>
      ))}
      {nameOnly.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("settings.auditLog.namedOnly", { fields: nameOnly.map(auditFieldLabel).join(", ") })}
        </p>
      )}
    </div>
  )
}
