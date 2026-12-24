"use client"

import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { reviewSourceLabel } from "./import-review-decision-diff"
import type { ObservationGroup } from "./import-review-groups"

const labels = {
  title: [
    "Repeated issues",
    "Problèmes récurrents",
    "Ibibazo bigaruka",
    "Masuala yanayojirudia",
  ],
  hint: [
    "Choose one group. Check the source examples and confirm only the named field. Other fields and rows stay unchanged.",
    "Choisissez un groupe. Vérifiez les exemples sources et confirmez uniquement le champ indiqué. Les autres champs et lignes restent inchangés.",
    "Hitamo itsinda. Suzuma ingero z’inkomoko maze wemeze gusa igice cyerekanwe. Ibindi bice n’imirongo ntibihinduka.",
    "Chagua kundi. Kagua mifano ya chanzo na uthibitishe sehemu iliyotajwa pekee. Sehemu na safu nyingine hazitabadilika.",
  ],
  recorded: [
    "Matches the source field",
    "Conforme au champ source",
    "Bihuye n’inkomoko",
    "Inalingana na sehemu ya chanzo",
  ],
  proposed: [
    "Unverified proposal",
    "Proposition à vérifier",
    "Igitekerezo kitaragenzurwa",
    "Pendekezo lisilothibitishwa",
  ],
  missing: [
    "Enter a verified value",
    "Saisissez une valeur vérifiée",
    "Andika agaciro kagenzuwe",
    "Weka thamani iliyothibitishwa",
  ],
  outside: [
    "Outside the chosen group",
    "Hors du groupe choisi",
    "Hanze y’itsinda ryatoranyijwe",
    "Nje ya kundi lililochaguliwa",
  ],
} satisfies Record<string, [string, string, string, string]>

export function observationLabels(language?: string) {
  const locale = language?.toLowerCase().split(/[-_]/)[0]
  const index =
    locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  return (key: keyof typeof labels) => labels[key][index]
}

export function ReviewGroupPicker({
  groups,
  selected,
  onSelect,
}: {
  groups: ObservationGroup[]
  selected?: ObservationGroup
  onSelect: (group: ObservationGroup) => void
}) {
  const { t, i18n } = useTranslation()
  const label = observationLabels(i18n?.language)
  return (
    <FieldSet>
      <FieldLegend variant="label">{label("title")}</FieldLegend>
      <div className="flex max-h-60 flex-col gap-2 overflow-auto">
        {groups.map((group) => (
          <Button
            key={group.key}
            type="button"
            variant={selected === group ? "secondary" : "outline"}
            className="h-auto justify-start whitespace-normal py-2 text-start"
            aria-pressed={selected === group}
            onClick={() => onSelect(group)}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {group.field.label} ·{" "}
              {group.value ?? t("settings.importReview.unknown")} (
              {group.items.length})
              <span className="block text-xs font-normal">
                {[
                  label(group.confidence),
                  ...group.context,
                  reviewSourceLabel(group.items[0]!, t),
                ].join(" · ")}
              </span>
            </span>
          </Button>
        ))}
      </div>
      {selected && (
        <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
          <p>{selected.items[0]!.source.issue}</p>
          <p className="font-medium">
            {t("settings.importReview.grouped.issueExamples", {
              count: selected.items.length,
            })}
          </p>
          {selected.items.slice(0, 3).map((item) => (
            <p key={item.id}>
              {reviewSourceLabel(item, t)} · {item.source.label}
            </p>
          ))}
        </div>
      )}
    </FieldSet>
  )
}
