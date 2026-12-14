"use client"

import { createContext, useContext, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"
import { ChevronDown } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from "../components/sheet"
import type { DashboardSection } from "../lib/dashboard-types"
import { cn } from "../lib/utils"

// Standalone worklists have no layout host. A null value suspends actions during editing or loading.
export const InsightLayoutContext = createContext<RefObject<HTMLDivElement | null> | null | undefined>(
  undefined,
)

interface Props {
  sections: readonly DashboardSection[]
  target: HTMLElement | null
}

export function ModuleInsightActions({ sections, target }: Props) {
  const { t } = useTranslation()
  const layout = useContext(InsightLayoutContext)
  const [activeId, setActiveId] = useState<string | null>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const choices = sections.flatMap(({ shortcut, onShortcut, widgets }) => {
    const widget = widgets[0]
    return shortcut && widgets.length === 1 && widget?.type === "custom"
      ? [{ label: shortcut, onShortcut, widget }]
      : []
  })
  const [first, ...others] = choices
  const active = choices.find(({ widget }) => widget.id === activeId)
  if (activeId && (!active || layout === null)) setActiveId(null)
  if (!target || !first || layout === null) return null

  function open(choice: (typeof choices)[number]) {
    const placed = Array.from(
      layout?.current?.querySelectorAll<HTMLElement>("[data-builtin-widget-id]") ?? [],
    ).find((element) => element.dataset.builtinWidgetId === choice.widget.id)
    choice.onShortcut?.()
    if (placed) {
      placed.focus({ preventScroll: true })
      placed.scrollIntoView({ block: "nearest" })
    } else {
      setActiveId(choice.widget.id)
    }
  }

  return createPortal(
    <>
      <div className="inline-flex min-w-0 max-w-full items-stretch">
        <Button
          ref={primary}
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            "h-auto min-h-8 min-w-0 shrink whitespace-normal [overflow-wrap:anywhere]",
            others.length > 0 && "rounded-e-none",
          )}
          onClick={() => open(first)}
          data-testid={`insight-open-${first.widget.id}`}
        >
          {first.label}
        </Button>
        {others.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  ref={more}
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="h-auto rounded-s-none border-s-0"
                />
              }
              aria-label={t("pageComposition.moreInsights", { defaultValue: "More insights" })}
            >
              <ChevronDown aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              finalFocus={() =>
                !active && document.activeElement?.hasAttribute("data-builtin-widget-id") !== true
              }
            >
              {others.map((choice) => (
                <DropdownMenuItem
                  key={choice.widget.id}
                  className="pointer-coarse:min-h-11"
                  data-testid={`insight-open-${choice.widget.id}`}
                  onClick={() => open(choice)}
                >
                  {choice.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <Sheet
        open={!!active}
        onOpenChange={(value) => {
          if (!value) setActiveId(null)
        }}
      >
        {active && (
          <SheetContent size="review" layout="bounded" finalFocus={active === first ? primary : more}>
            <SheetHeader>
              <SheetTitle>{active.label}</SheetTitle>
            </SheetHeader>
            <SheetBody>
              <active.widget.component data={active.widget.data} />
            </SheetBody>
          </SheetContent>
        )}
      </Sheet>
    </>,
    target,
  )
}
