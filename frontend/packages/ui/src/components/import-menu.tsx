"use client"

import { ChevronDown } from "lucide-react"
import { useRef } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "./button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu"

type ImportOption = {
  id: string
  label: string
  onSelect?: () => void
}

export function ImportMenu({ options }: { options: readonly ImportOption[] }) {
  const { t } = useTranslation()
  const selectedAction = useRef<(() => void) | undefined>(undefined)
  const available = options.filter((option) => option.onSelect)
  if (available.length === 0) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-auto min-h-9 max-w-full whitespace-normal text-start">
          <span className="min-w-0 [overflow-wrap:anywhere]">{t("common.importMenu")}</span>
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={(event) => {
          // Let the menu release focus before the selected action opens its dialog.
          const action = selectedAction.current
          selectedAction.current = undefined
          if (!action) return
          const activeBefore = document.activeElement
          action()
          if (document.activeElement && document.activeElement !== activeBefore && document.activeElement !== document.body) {
            event.preventDefault()
          }
        }}
      >
        {available.map((option) => (
          <DropdownMenuItem
            key={option.id}
            className="pointer-coarse:min-h-11 [overflow-wrap:anywhere]"
            onSelect={() => { selectedAction.current = option.onSelect }}
          >
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
