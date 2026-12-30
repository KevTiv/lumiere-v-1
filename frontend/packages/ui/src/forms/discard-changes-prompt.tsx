"use client"

import { useId } from "react"
import { useTranslation } from "@lumiere/i18n"

import { Button } from "../components/button"

/** Inline "Discard changes?" question shown inside a dialog, so dialogs never nest. */
export function DiscardChangesPrompt({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const { t } = useTranslation()
  const id = useId()
  return (
    <div
      role="alert"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      data-testid="discard-changes-dialog"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-destructive/25 bg-destructive/5 px-4 py-3 sm:px-(--modal-padding-inline)"
    >
      <div className="min-w-0 space-y-0.5">
        <p id={`${id}-title`} className="text-sm font-medium text-foreground">
          {t("common.discardChanges.title", { defaultValue: "Discard changes?" })}
        </p>
        <p id={`${id}-description`} className="text-xs text-muted-foreground">
          {t("common.discardChanges.description", {
            defaultValue: "You have edits that were not saved. They will be lost if you close this form.",
          })}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="discard-changes-keep"
          autoFocus
          onClick={onKeep}
        >
          {t("common.discardChanges.keep", { defaultValue: "Keep editing" })}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="discard-changes-confirm"
          onClick={onDiscard}
        >
          {t("common.discardChanges.discard", { defaultValue: "Discard" })}
        </Button>
      </div>
    </div>
  )
}
