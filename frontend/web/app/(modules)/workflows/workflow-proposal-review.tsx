"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { builderModels, isBuilderModel, type BuilderModel } from "@lumiere/query-hooks/hooks/workflow-builder"
import { modelStates, templateLabel, templates } from "./builder-graph"
import { BuilderSelect } from "./builder-select"
import { proposalHref, suggestProposal } from "./workflow-proposal"

interface Props {
  text: string
  onReview: (href: string) => void
  onCancel: () => void
}

export default function WorkflowProposalReview({ text, onReview, onCancel }: Props) {
  const { t } = useTranslation()
  const label = (model: BuilderModel) => t(`workflows.builder.${model}`)
  const [draft, setDraft] = useState(() => suggestProposal(text, label))
  const href = proposalHref(draft)
  const title = t("workflows.builder.fromChat")
  const empty = { value: "", label: t("workflows.builder.choose") }
  return (
    <section
      aria-label={title}
      className="max-h-[42dvh] space-y-2 overflow-y-auto rounded-(--panel-radius) border bg-background p-(--panel-padding) text-xs"
    >
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="grid gap-2 @min-[29rem]/chat-workspace:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          {t("workflows.builder.subject")}
          <BuilderSelect
            label={t("workflows.builder.subject")}
            value={draft.model}
            onChange={(model) => setDraft({ ...draft, model: isBuilderModel(model) ? model : "", state: "" })}
            options={[empty, ...builderModels.map((value) => ({ value, label: label(value) }))]}
          />
        </label>
        <label className="grid min-w-0 gap-1">
          {t("workflows.builder.path")}
          <BuilderSelect
            label={t("workflows.builder.path")}
            value={draft.template}
            onChange={(value) => {
              const template = templates.find((key) => key === value)
              if (template) setDraft({ ...draft, template })
            }}
            options={templates.map((value) => ({
              value,
              label: templateLabel(value, (part) => t(`workflows.builder.${part}`)),
            }))}
          />
        </label>
      </div>
      {(draft.template === "wait" || draft.template === "waitState") && (
        <label className="grid gap-1">
          {t("workflows.builder.delay")}
          <Input
            type="number"
            min={1}
            max={31536000}
            step={1}
            value={draft.seconds}
            onChange={(event) => setDraft({ ...draft, seconds: event.target.value })}
          />
        </label>
      )}
      {(draft.template === "state" || draft.template === "waitState") && (
        <label className="grid gap-1">
          {t("workflows.builder.guard")}
          <BuilderSelect
            label={t("workflows.builder.guard")}
            value={draft.state}
            disabled={!draft.model}
            onChange={(state) => setDraft({ ...draft, state })}
            options={[empty, ...(draft.model ? modelStates[draft.model].map((value) => ({ value })) : [])]}
          />
        </label>
      )}
      <p className="text-muted-foreground">
        {draft.template === "waitState"
          ? `${t("workflows.builder.Timer")} → ${t("workflows.builder.preview.state")}`
          : t(`workflows.builder.preview.${draft.template}`)}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" type="button" disabled={!href} onClick={() => href && onReview(href)}>
          {t("workflows.builder.openBuilder")}
        </Button>
      </div>
    </section>
  )
}
