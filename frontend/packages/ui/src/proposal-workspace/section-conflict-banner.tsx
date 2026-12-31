"use client"

import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "../entity-views/history-field-diff"
import { Button } from "@/components/ui/button"
import type { SectionConflictField, SectionConflictView } from "./section-conflict"

export interface SectionConflictBannerProps {
  view: SectionConflictView
  /** Keep mine force-writes the draft, so it needs `proposal:write`. */
  canKeepMine: boolean
  isResolving?: boolean
  onKeepMine: () => void
  onKeepTheirs: () => void
}

function fieldLabel(t: ReturnType<typeof useTranslation>["t"], field: SectionConflictField): string {
  switch (field) {
    case "title":
      return t("proposalWorkspace.sectionConflict.fieldTitle", { defaultValue: "Title" })
    case "content":
      return t("proposalWorkspace.sectionConflict.fieldContent", { defaultValue: "Content" })
    case "status":
      return t("proposalWorkspace.sectionConflict.fieldStatus", { defaultValue: "Status" })
    case "sequence":
      return t("proposalWorkspace.sectionConflict.fieldSequence", { defaultValue: "Order" })
    case "aiSuggestion":
      return t("proposalWorkspace.sectionConflict.fieldAiSuggestion", { defaultValue: "AI suggestion" })
  }
}

/** Shown in the section editor when a save was rejected because someone else changed the section. */
export function SectionConflictBanner({
  view,
  canKeepMine,
  isResolving = false,
  onKeepMine,
  onKeepTheirs,
}: SectionConflictBannerProps) {
  const { t } = useTranslation()
  const revisionLabel = t("proposalWorkspace.sectionConflict.revision", { defaultValue: "Revision" })

  const mine = t("proposalWorkspace.sectionConflict.mine", { defaultValue: "Your version" })
  const theirs = t("proposalWorkspace.sectionConflict.theirs", { defaultValue: "Server version" })
  return (
    <div
      role="alert"
      data-testid="proposal-section-conflict"
      className="mb-(--section-gap) min-w-0 rounded-(--panel-radius) border border-destructive/35 bg-background px-4 py-3 text-sm [overflow-wrap:anywhere]"
    >
      <p className="font-medium text-foreground">
        {t("proposalWorkspace.sectionConflict.title", { defaultValue: "This section was changed by someone else" })}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("proposalWorkspace.sectionConflict.description", {
          defaultValue: "Your save was not applied. Keep your version to overwrite theirs, or keep theirs to discard your edits.",
        })}
      </p>

      <div className="my-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
        <p data-testid="proposal-section-conflict-theirs-revision">
          {theirs} · {revisionLabel} {view.theirsRevision}
        </p>
        <p data-testid="proposal-section-conflict-mine-revision">
          {mine} · {revisionLabel} {view.mineRevision}
        </p>
      </div>
      <HistoryFieldDiff
        beforeLabel={theirs}
        afterLabel={mine}
        fields={view.fields.map(({ field, mine, theirs }) => ({
          id: field,
          label: fieldLabel(t, field),
          before: { kind: "value", value: theirs },
          after: { kind: "value", value: mine },
        }))}
      />

      {view.identical ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("proposalWorkspace.sectionConflict.identical", { defaultValue: "The server version already matches your edits." })}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2 [&>button]:h-auto [&>button]:min-h-(--control-height-sm) [&>button]:max-w-full [&>button]:whitespace-normal">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="proposal-section-keep-theirs"
          disabled={isResolving}
          onClick={onKeepTheirs}
        >
          {t("proposalWorkspace.sectionConflict.keepTheirs", { defaultValue: "Keep theirs" })}
        </Button>
        {canKeepMine ? (
          <Button
            type="button"
            size="sm"
            data-testid="proposal-section-keep-mine"
            disabled={isResolving}
            onClick={onKeepMine}
          >
            {t("proposalWorkspace.sectionConflict.keepMine", { defaultValue: "Keep mine" })}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
