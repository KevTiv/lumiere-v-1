import { useTranslation } from "@lumiere/i18n"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import type { ChatOutput, ChatOutputFormat } from "../lib/chat-outputs"
import type { OpenGuideRequest } from "../lib/assistant-guide-types"
import { AssistantGuideCard } from "./assistant-guide-viewer"

export function OutputSelector({
  format,
  onChange,
  disabled,
}: {
  format: ChatOutputFormat
  onChange: (format: ChatOutputFormat) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  return (
    <Select
      disabled={disabled}
      value={format}
      onValueChange={(next) => {
        if (next === "answer" || next === "document" || next === "html") onChange(next)
      }}
    >
      <SelectTrigger
        aria-label={t("aiChat.output.format")}
        className="min-w-0 w-auto max-w-44 gap-1 border-0 bg-transparent text-xs shadow-none"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="answer">{t("aiChat.output.answer")}</SelectItem>
        <SelectItem value="document">{t("aiChat.output.document")}</SelectItem>
        <SelectItem value="html">{t("aiChat.output.html")}</SelectItem>
      </SelectContent>
    </Select>
  )
}

export function OutputCards({
  messageId,
  outputs,
  missing,
  onOpen,
}: {
  messageId: string
  outputs: ChatOutput[]
  missing?: boolean
  onOpen: (request: OpenGuideRequest) => void
}) {
  const { t } = useTranslation()
  return (
    <>
      {missing && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("aiChat.output.missing")}
        </p>
      )}
      {outputs.map((output) => {
        if (output.status === "saved") {
          const { reference } = output
          return (
            <AssistantGuideCard
              key={`${reference.guideId}:${reference.revision}`}
              title={reference.title ?? t("aiChat.guide.savedGuide", { defaultValue: "Saved ERP guide" })}
              module={reference.module}
              revision={reference.revision}
              onOpen={() => onOpen({ messageId, reference })}
            />
          )
        }
        const kind = output.kind === "html" ? t("aiChat.output.html") : t("aiChat.output.document")
        const draft = output.draft.title ? output.draft : { ...output.draft, title: kind }
        return (
          <AssistantGuideCard
            key={draft.draftKey}
            title={draft.title}
            kind={kind}
            module={draft.module}
            onOpen={() => onOpen({ messageId, draft })}
          />
        )
      })}
    </>
  )
}
