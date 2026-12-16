"use client"

import { AtSign, FileUp, Paperclip, Plus, Sparkles, Workflow } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"

type ComposerAddMenuProps = {
  onSkills: () => void
  onWorkflow?: () => void
  onReference?: () => void
  onAttach?: () => void
  onImport?: () => void
}

export function ComposerAddMenu({
  onSkills,
  onReference,
  onAttach,
  onImport,
  onWorkflow,
}: ComposerAddMenuProps) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={t("aiChat.deck.add")}
          className="size-9 shrink-0 rounded-full pointer-coarse:size-11"
        >
          <Plus className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="max-w-[calc(100vw-2rem)]">
        <DropdownMenuItem onClick={onSkills}>
          <Sparkles aria-hidden="true" />
          {t("aiChat.deck.cards")}
        </DropdownMenuItem>
        {onWorkflow && (
          <DropdownMenuItem onClick={onWorkflow}>
            <Workflow aria-hidden="true" />
            {t("aiChat.deck.workflow")}
          </DropdownMenuItem>
        )}
        {onReference && (
          <DropdownMenuItem onClick={onReference}>
            <AtSign aria-hidden="true" />
            {t("aiChat.deck.reference")}
          </DropdownMenuItem>
        )}
        {onAttach && (
          <DropdownMenuItem onClick={onAttach}>
            <Paperclip aria-hidden="true" />
            {t("aiChat.attachments.title")}
          </DropdownMenuItem>
        )}
        {onImport && (
          <DropdownMenuItem onClick={onImport}>
            <FileUp aria-hidden="true" />
            {t("aiChat.import.filesTitle")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
