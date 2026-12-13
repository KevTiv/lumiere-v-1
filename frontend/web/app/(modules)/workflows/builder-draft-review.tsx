"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { BuilderDraft } from "@lumiere/query-hooks/hooks/workflow-builder"
import { previewDraft, changeRows } from "./builder-preview"

interface Props {
  original: BuilderDraft
  draft: BuilderDraft
  onSelect: (key: string) => void
}

export function BuilderDraftReview({ original, draft, onSelect }: Props) {
  const { t } = useTranslation()
  const [inputs, setInputs] = useState(new Map<string, string>())
  const steps = previewDraft(draft, inputs)
  const changes = changeRows(original, draft)
  if (!steps.length && !changes.length) return null
  return (
    <div className="space-y-2 text-xs">
      {!!steps.length && (
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer font-medium">
            {t("common.formPreview.label")} · {t("workflows.builder.path")}
          </summary>
          <ol className="mt-2 divide-y" aria-live="polite">
            {steps.map(({ node, input, choices, selected, fallback, elapsed }, index) => (
              <li key={node.key} className="flex flex-wrap items-center gap-2 py-2">
                <button
                  type="button"
                  className="min-w-0 max-w-full truncate text-left hover:underline"
                  onClick={() => onSelect(node.key)}
                >
                  {index + 1}. {node.name}
                </button>
                <span className="text-muted-foreground">{t(`workflows.builder.${node.kind}`)}</span>
                {input && (
                  <select
                    className="h-8 max-w-full rounded-md border bg-background px-2"
                    aria-label={
                      node.name +
                      " · " +
                      t(input === "signal" ? "workflows.diagram.signal" : "workflows.diagram.condition")
                    }
                    value={selected ?? ""}
                    onChange={(event) => {
                      const next = new Map(inputs)
                      for (const later of steps.slice(index + 1)) next.delete(later.node.key)
                      next.set(node.key, event.target.value)
                      setInputs(next)
                    }}
                  >
                    <option value="">{t("workflows.builder.choose")}</option>
                    {choices.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                )}
                {fallback && <span>{t("workflows.builder.fallback")}</span>}
                <span className="ml-auto tabular-nums">+{elapsed} s</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {!!changes.length && (
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer font-medium">
            {t("recordChanges.title")} ({changes.length})
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <strong>{t("recordChanges.before")}</strong>
            <strong>{t("recordChanges.after")}</strong>
            {changes.map(({ key, before, after }) => (
              <div className="col-span-2 grid grid-cols-2 gap-2 border-t pt-2 wrap-anywhere" key={key}>
                <span>{before ? <del>{before}</del> : "—"}</span>
                <span>{after ? <ins>{after}</ins> : "—"}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
