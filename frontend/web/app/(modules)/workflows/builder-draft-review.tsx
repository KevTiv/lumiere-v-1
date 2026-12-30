"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { BuilderDraft } from "@lumiere/query-hooks/hooks/workflow-builder"
import { Button } from "@lumiere/ui/components/button"
import { ChangeReview } from "@lumiere/ui/entity-views/change-review"
import { BuilderSelect } from "./builder-select"
import { previewDraft, changeRows, stepLabels } from "./builder-preview"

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
  const names = stepLabels(draft.nodes)
  const nodes = new Map(draft.nodes.map(node => ["node/" + node.key, node]))
  const fields = changes.map(({ key, before, after }) => {
    const node = nodes.get(key)
    const label = key === "name" ? t("common.name")
      : key === "model" ? t("workflows.builder.subject")
      : key.startsWith("edge/") ? t("workflows.builder.connection")
      : t("workflows.diagram.step")
    return {
      id: key,
      label,
      before,
      after,
      action: node && (
        <Button type="button" size="sm" variant="outline" className="h-auto max-w-full whitespace-normal wrap-anywhere"
          onClick={() => onSelect(node.key)}>
          {t("workflows.builder.selectStep", { name: names.get(node.key) || t(`workflows.builder.${node.kind}`) })}
        </Button>
      ),
    }
  })
  return (
    <div className="space-y-2 text-xs">
      {!!steps.length && (
        <details className="min-w-0 rounded-(--panel-radius) border p-(--panel-padding)">
          <summary className="cursor-pointer font-medium pointer-coarse:min-h-11">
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
                  <BuilderSelect
                    className="h-8 w-auto max-w-full"
                    label={
                      node.name +
                      " · " +
                      t(input === "signal" ? "workflows.diagram.signal" : "workflows.diagram.condition")
                    }
                    value={selected ?? ""}
                    onChange={(value) => {
                      const next = new Map(inputs)
                      for (const later of steps.slice(index + 1)) next.delete(later.node.key)
                      next.set(node.key, value)
                      setInputs(next)
                    }}
                    options={[
                      { value: "", label: t("workflows.builder.choose") },
                      ...choices.map((value) => ({ value })),
                    ]}
                  />
                )}
                {fallback && <span>{t("workflows.builder.fallback")}</span>}
                <span className="ml-auto tabular-nums">+{elapsed} s</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {!!changes.length && (
        <details className="min-w-0 rounded-(--panel-radius) border p-(--panel-padding)">
          <summary className="cursor-pointer font-medium pointer-coarse:min-h-11">
            {t("recordChanges.title")} ({changes.length})
          </summary>
          <div className="mt-2">
            <ChangeReview
              fields={fields}
              beforeLabel={t("recordChanges.before")}
              afterLabel={t("workflows.builder.unsaved")}
            />
          </div>
        </details>
      )}
    </div>
  )
}
