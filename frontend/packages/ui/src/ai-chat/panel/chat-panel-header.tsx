"use client"

import type { ReactNode, RefObject } from "react"
import { History, MessageSquare, PanelRight, PanelRightClose, SlidersHorizontal, SquarePen, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useTranslation } from "@lumiere/i18n"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../../components/popover"
import type { AIChatHistory } from "./types"

export interface ChatPanelHeaderProps {
  title: string
  docked: boolean
  modal: boolean
  history?: AIChatHistory
  historyOpen: boolean
  historyId: string
  historyToggleRef: RefObject<HTMLButtonElement | null>
  contextTitle: string
  contextId: string
  showContext: boolean
  onToggleContext: () => void
  contextDetails: ReactNode
  dockLabel: string
  onDockToggle?: () => void
  onFocusInput: () => void
  onClose: () => void
}

export function ChatPanelHeader({
  title,
  docked,
  modal,
  history,
  historyOpen,
  historyId,
  historyToggleRef,
  contextTitle,
  contextId,
  showContext,
  onToggleContext,
  contextDetails,
  dockLabel,
  onDockToggle,
  onFocusInput,
  onClose,
}: ChatPanelHeaderProps) {
  const { t } = useTranslation()
  return (
    <header className={cn("flex min-h-[calc(2rem+var(--group-gap))] shrink-0 items-center justify-between gap-3 px-(--panel-padding)", !docked && "border-b border-border")}>
      <div className="flex min-w-0 items-center gap-3">
        <div className="hidden size-8 shrink-0 items-center justify-center rounded-lg @min-[28rem]/chat-workspace:flex">
          <MessageSquare className="size-4 text-foreground" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold tracking-tight">{title}</h2>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 @min-[28rem]/chat-workspace:gap-1.5">
        {history?.onNewChat && !modal && !historyOpen ? (
          <Button variant="ghost" size="sm" className="px-2 pointer-coarse:min-w-11"
            aria-label={t("aiChat.history.newChat")} title={t("aiChat.history.newChat")} onClick={history.onNewChat}>
            <SquarePen aria-hidden="true" />
            <span className="hidden @min-[28rem]/chat-workspace:inline">{t("aiChat.history.newChat")}</span>
          </Button>
        ) : null}
        {history && !modal ? (
          <Button ref={historyToggleRef} variant="ghost" size="icon" className="shrink-0"
            aria-expanded={historyOpen} aria-controls={historyId}
            aria-label={t("aiChat.history.title", { defaultValue: "History" })}
            title={t("aiChat.history.title", { defaultValue: "History" })}
            onClick={history.onToggle}>
            <History className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
        {!docked && !modal && !historyOpen ? (
          <Button variant="ghost" size="icon" className="hidden @min-[58rem]/chat-workspace:inline-flex"
            aria-label={contextTitle} aria-expanded={showContext} aria-controls={contextId}
            onClick={onToggleContext}>
            <SlidersHorizontal className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
        {!modal ? (
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="icon" className={cn(!docked && !historyOpen && "@min-[58rem]/chat-workspace:hidden")} />} aria-label={contextTitle}>
              <SlidersHorizontal className="size-4" aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-[70dvh] w-72 max-w-[calc(100vw-2rem)] overflow-auto p-0">
              <PopoverTitle className="border-b px-4 py-3">{contextTitle}</PopoverTitle>
              {contextDetails}
            </PopoverContent>
          </Popover>
        ) : null}
        {!modal && onDockToggle ? (
          <Button variant="ghost" size="icon" onClick={() => {
            onDockToggle()
            onFocusInput()
          }} className="shrink-0" title={dockLabel} aria-label={dockLabel}>
            {docked ? <PanelRightClose className="size-4" /> : <PanelRight className="size-4" />}
          </Button>
        ) : null}
        <Button variant="ghost" size="icon" onClick={onClose} className="shrink-0" aria-label={t("common.close")}>
          <X className="size-4" />
        </Button>
      </div>
    </header>
  )
}
