"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { Textarea } from "../components/textarea"
import { INSTRUCTION_NAME_LIMIT, INSTRUCTION_TEXT_LIMIT, type PersonalInstruction } from "./use-chat-skills"

type EditorProps = {
  instruction?: PersonalInstruction
  onSave: (id: string, value?: Pick<PersonalInstruction, "label" | "prompt">) => void
  onCancel: () => void
}

export function PersonalInstructionEditor({ instruction, onSave, onCancel }: EditorProps) {
  const { t } = useTranslation()
  const [label, setLabel] = useState(instruction?.label ?? "")
  const [prompt, setPrompt] = useState(instruction?.prompt ?? "")
  const [deleting, setDeleting] = useState(false)
  return (
    <div role="group" aria-label={t("aiChat.deck.personal")} className="space-y-2">
      <p className="text-xs text-muted-foreground">{t("aiChat.deck.storage")}</p>
      <Input
        autoFocus
        aria-label={t("aiChat.deck.name")}
        placeholder={t("aiChat.deck.name")}
        maxLength={INSTRUCTION_NAME_LIMIT}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
      />
      <Textarea
        aria-label={t("aiChat.deck.instructions")}
        placeholder={t("aiChat.deck.instructions")}
        maxLength={INSTRUCTION_TEXT_LIMIT}
        value={prompt}
        className="min-h-16 max-h-32"
        onChange={(event) => setPrompt(event.target.value)}
      />
      <div className="flex flex-wrap justify-end gap-1">
        {instruction && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="me-auto text-destructive"
            onClick={() => (deleting ? onSave(instruction.id) : setDeleting(true))}
          >
            {deleting ? t("aiChat.deck.confirmDelete") : t("common.delete")}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!label.trim() || !prompt.trim()}
          onClick={() => onSave(instruction?.id ?? `personal:${crypto.randomUUID()}`, { label, prompt })}
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  )
}
