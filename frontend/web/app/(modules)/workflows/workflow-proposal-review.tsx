"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { builderModels, isBuilderModel, type BuilderModel } from "@lumiere/query-hooks/hooks/workflow-builder"
import { modelStates, templateLabel, templates } from "./builder-graph"
import { proposalHref, suggestProposal } from "./workflow-proposal"

interface Props {
  text: string
  onReview: (href: string) => void
  onCancel: () => void
}

const select = "h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm"

export default function WorkflowProposalReview({ text, onReview, onCancel }: Props) {
  const { t } = useTranslation()
  const label = (model: BuilderModel) => t(`workflows.builder.${model}`)
  const [draft, setDraft] = useState(() => suggestProposal(text, label))
  const href = proposalHref(draft)
  const title = t("workflows.builder.fromChat")
  return (
    <section
      aria-label={title}
      className="max-h-[42dvh] space-y-2 overflow-y-auto rounded-lg border bg-background p-3 text-xs"
    >
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="grid gap-2 @min-[29rem]/chat-workspace:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          {t("workflows.builder.subject")}
          <select
            className={select}
            value={draft.model}
            onChange={(event) => {
              const model = event.target.value
              setDraft({ ...draft, model: isBuilderModel(model) ? model : "", state: "" })
            }}
          >
            <option value="">{t("workflows.builder.choose")}</option>
            {builderModels.map((model) => (
              <option key={model} value={model}>
                {label(model)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          {t("workflows.builder.path")}
          <select
            className={select}
            value={draft.template}
            onChange={(event) => {
              const template = templates.find((key) => key === event.target.value)
              if (template) setDraft({ ...draft, template })
            }}
          >
            {templates.map((key) => (
              <option key={key} value={key}>
                {templateLabel(key, (part) => t(`workflows.builder.${part}`))}
              </option>
            ))}
          </select>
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
          <select
            className={select}
            value={draft.state}
            disabled={!draft.model}
            onChange={(event) => setDraft({ ...draft, state: event.target.value })}
          >
            <option value="">{t("workflows.builder.choose")}</option>
            {draft.model && modelStates[draft.model].map((state) => <option key={state}>{state}</option>)}
          </select>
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
