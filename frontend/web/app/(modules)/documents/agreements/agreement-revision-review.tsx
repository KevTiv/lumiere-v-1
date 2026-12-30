"use client"

import { useState } from "react"
import { GitCommitHorizontal, GitCompareArrows } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Badge } from "@lumiere/ui/components/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@lumiere/ui/components/tabs"
import { ChangeReview, type ChangeReviewField } from "@lumiere/ui/entity-views/change-review"
import { compareAgreementRevisions, formatMinorCurrency } from "./agreement-lifecycle-model"
import type { AgreementRevision } from "./agreement-types"

function RevisionPicker({ label, selected, options, onChange }: {
  label: string
  selected: AgreementRevision
  options: AgreementRevision[]
  onChange: (revision: number) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="min-w-0 space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Select value={String(selected.revisionNumber)} onValueChange={value => onChange(Number(value))}>
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(({ revisionNumber }) => (
            <SelectItem key={revisionNumber} value={String(revisionNumber)}>
              {t("documents.revisions.revision", { number: revisionNumber })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs wrap-anywhere">{selected.summary}</p>
    </div>
  )
}

function RevisionDiff({ from, to }: { from: AgreementRevision; to: AgreementRevision }) {
  const { t, i18n } = useTranslation()
  const comparison = compareAgreementRevisions(from, to)
  const terms: Record<string, string> = {
    currency: t("recordChanges.fields.currency"),
    totalValueMinor: t("recordChanges.fields.total"),
    effectiveDate: t("documents.revisions.effectiveDate"),
    termEndDate: t("documents.revisions.endDate"),
    autoRenews: t("documents.revisions.autoRenews"),
    noticeWindowDays: t("documents.revisions.noticeDays"),
    renewalTermMonths: t("documents.revisions.renewalMonths"),
    governingLaw: t("documents.revisions.law"),
  }
  const yesNo = (value: boolean) => value ? t("common.yes") : t("common.no")
  function termValue(revision: AgreementRevision, field: string, value: string | null) {
    if (field === "autoRenews") return yesNo(revision.terms.autoRenews)
    if (field === "totalValueMinor" && value !== null) {
      return formatMinorCurrency(revision.terms.totalValueMinor, revision.terms.currency, i18n.language)
    }
    return value
  }
  const fields: ChangeReviewField[] = comparison.termDiffs.map(({ field, previousValue, currentValue }) => ({
    id: field,
    label: terms[field] ?? field,
    before: termValue(from, field, previousValue),
    after: termValue(to, field, currentValue),
  }))
  const previous = new Map(from.clauses.map(clause => [clause.clauseId, clause]))
  const current = new Map(to.clauses.map(clause => [clause.clauseId, clause]))
  for (const { clauseId, title, material } of comparison.clauseDiffs) {
    const left = previous.get(clauseId)
    const right = current.get(clauseId)
    const label = [clauseId, title, material && t("documents.revisions.material")].filter(Boolean).join(" · ")
    function add(part: string, before?: string, after?: string, suffix?: string) {
      if (before === after) return
      fields.push({ id: `clause/${clauseId}/${part}`, label: suffix ? label + " · " + suffix : label, before, after })
    }
    add("body", left?.body, right?.body)
    // A revision can change only a clause's metadata, leaving its wording untouched.
    if (left && right) {
      add("title", left.title, right.title, t("documents.revisions.title"))
      add("category", left.category.replaceAll("_", " "), right.category.replaceAll("_", " "), t("documents.revisions.category"))
      add("material", yesNo(left.material), yesNo(right.material), t("documents.revisions.materiality"))
    }
  }
  if (!fields.length) return <p role="status" className="text-sm">{t("documents.revisions.unchanged")}</p>
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("recordChanges.title")} ({fields.length})</h3>
        {comparison.hasMaterialChanges && <Badge variant="warning">{t("documents.revisions.materialChanges")}</Badge>}
      </div>
      <ChangeReview
        fields={fields}
        beforeLabel={t("documents.revisions.revision", { number: from.revisionNumber })}
        afterLabel={t("documents.revisions.revision", { number: to.revisionNumber })}
      />
    </div>
  )
}

export function AgreementRevisionReview({ revisions }: { revisions: AgreementRevision[] }) {
  const { t, i18n } = useTranslation()
  const [base, setBase] = useState<number>()
  const [target, setTarget] = useState<number>()
  const ordered = [...revisions].sort((a, b) => a.revisionNumber - b.revisionNumber)
  const targets = ordered.slice(1)
  const to = targets.find(rev => rev.revisionNumber === target) ?? targets.at(-1)
  const earlier = to ? ordered.filter(rev => rev.revisionNumber < to.revisionNumber) : []
  const from = earlier.find(rev => rev.revisionNumber === base) ?? earlier.at(-1)
  const activity = (
    <ol className="divide-y rounded-(--panel-radius) border text-sm wrap-anywhere">
      {ordered.map(rev => (
        <li key={rev.revisionNumber} className="space-y-1 px-(--panel-padding) py-(--item-padding)">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="font-medium">{t("documents.revisions.revision", { number: rev.revisionNumber })}</strong>
            <code className="text-xs text-muted-foreground">{rev.contentHash.slice(0, 12)}</code>
          </div>
          <p>{rev.summary}</p>
          <p className="text-xs text-muted-foreground">
            {t("recordChanges.by", { actor: rev.authorActor })} · {t("documents.revisions.clauses", { total: rev.clauses.length })} ·{" "}
            {formatMinorCurrency(rev.terms.totalValueMinor, rev.terms.currency, i18n.language)}
          </p>
        </li>
      ))}
    </ol>
  )
  if (!ordered.length) return <p className="text-sm">{t("documents.revisions.empty")}</p>
  if (!from || !to) return activity
  return (
    <Tabs defaultValue="changes" className="min-w-0 gap-3">
      <TabsList scrollable aria-label={t("documents.revisions.history")}>
        <TabsTrigger value="changes" className="min-h-11"><GitCompareArrows />{t("documents.revisions.compare")}</TabsTrigger>
        <TabsTrigger value="activity" className="min-h-11"><GitCommitHorizontal />{t("documents.revisions.history")} ({ordered.length})</TabsTrigger>
      </TabsList>
      <TabsContent value="changes" className="@container min-w-0 space-y-4">
        <div className="grid gap-3 @xs:grid-cols-2">
          <RevisionPicker label={t("recordChanges.before")} selected={from} options={earlier} onChange={setBase} />
          <RevisionPicker label={t("recordChanges.after")} selected={to} options={targets} onChange={setTarget} />
        </div>
        <RevisionDiff key={from.revisionNumber + "/" + to.revisionNumber} from={from} to={to} />
      </TabsContent>
      <TabsContent value="activity">{activity}</TabsContent>
    </Tabs>
  )
}
