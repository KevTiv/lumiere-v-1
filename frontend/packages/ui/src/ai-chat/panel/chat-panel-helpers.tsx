"use client"

import type { ReactNode } from "react"
import {
  BookOpen,
  CheckSquare,
  Download,
  Pencil,
  FileText,
  HelpCircle,
  Layout,
  Package,
  PlusCircle,
  Search,
  Trash,
  TrendingUp,
  User,
  Users,
  X,
} from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { useTranslation } from "@lumiere/i18n"
import { FileIdentity } from "../../components/file-identity"
import type { ComposerSkill } from "../use-chat-skills"
import type { AIChatHistory, AIChatPanelProps, ChatTurnProjection } from "./types"

export const iconMap: Record<string, ReactNode> = {
  "trending-up": <TrendingUp className="h-4 w-4" />,
  "package": <Package className="h-4 w-4" />,
  "users": <Users className="h-4 w-4" />,
  "file-text": <FileText className="h-4 w-4" />,
  "plus-circle": <PlusCircle className="h-4 w-4" />,
  "edit": <Pencil className="h-4 w-4" />,
  "trash": <Trash className="h-4 w-4" />,
  "download": <Download className="h-4 w-4" />,
  "layout": <Layout className="h-4 w-4" />,
  "check-square": <CheckSquare className="h-4 w-4" />,
  "user": <User className="h-4 w-4" />,
  "help-circle": <HelpCircle className="h-4 w-4" />,
  "book-open": <BookOpen className="h-4 w-4" />,
  "search": <Search className="h-4 w-4" />,
}

export function ChatFileNames({ names, showEmpty = true }: { names?: readonly string[]; showEmpty?: boolean }) {
  const { t } = useTranslation()
  if (!names?.length) {
    return showEmpty ? <p className="text-xs text-muted-foreground">{t("aiChat.import.noFiles", { defaultValue: "No import files added." })}</p> : null
  }
  return (
    <ul className="max-h-32 space-y-1 overflow-y-auto text-xs">
      {names.map((name, index) => <li className="min-w-0" key={index}><FileIdentity fileName={name} /></li>)}
    </ul>
  )
}

export function ChatReplyProgress({ progress, stopping }: { progress: AIChatPanelProps["turnProgress"]; stopping: boolean }) {
  const { t } = useTranslation()
  const labels = {
    sending: t("aiChat.progress.sending", { defaultValue: "Sending message…" }),
    answering: t("aiChat.progress.answering", { defaultValue: "Writing reply…" }),
    preparing_draft: t("aiChat.progress.preparingDraft", { defaultValue: "Preparing a draft for review…" }),
    saving_reply: t("aiChat.progress.savingReply", { defaultValue: "Saving reply to history…" }),
    stopping: t("aiChat.progress.stopping", { defaultValue: "Stopping reply…" }),
  }
  return (
    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground" role="status">
      <Spinner aria-hidden="true" className="size-3.5" />
      {labels[stopping ? "stopping" : progress ?? "sending"]}
    </div>
  )
}

export function ChatScopeChip({ label, title = label, icon, clearLabel, onClear }: {
  label: string
  title?: string
  icon: ReactNode
  clearLabel: string
  onClear?: () => void
}) {
  return (
    <Badge variant="outline" className="h-auto min-w-0 max-w-full gap-1 truncate px-1.5 py-0 text-xs" title={title}>
      {icon}
      <span className="truncate">{label}</span>
      {onClear ? (
        <button type="button"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11"
          aria-label={clearLabel} onClick={onClear}>
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </Badge>
  )
}

export function ChatContextDetails({
  moduleLabel,
  importCompanyLabel,
  selectionSummary,
  enableFileUpload,
  importFileNames,
  selectedSkills,
}: {
  moduleLabel?: string
  importCompanyLabel?: string
  selectionSummary: string | null
  enableFileUpload: boolean
  importFileNames?: readonly string[]
  selectedSkills: readonly ComposerSkill[]
}) {
  const { t } = useTranslation()
  return (
    <>
      <section className="space-y-2 border-b px-4 py-3">
        <h4 className="text-xs font-semibold text-muted-foreground">{t("aiChat.workspace.modules")}</h4>
        <p className="text-sm font-medium capitalize [overflow-wrap:anywhere]">{moduleLabel ?? t("aiChat.workspace.noModule", { defaultValue: "No active module" })}</p>
        {importCompanyLabel ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{importCompanyLabel}</p> : null}
        {selectionSummary ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{selectionSummary}</p> : null}
      </section>
      {enableFileUpload ? (
        <section className="space-y-2 border-b px-4 py-3">
          <h4 className="text-xs font-semibold text-muted-foreground">{t("aiChat.import.filesTitle", { defaultValue: "Import files" })}</h4>
          <ChatFileNames names={importFileNames} />
        </section>
      ) : null}
      <section className="space-y-2 px-4 py-3">
        <h4 className="text-xs font-semibold text-muted-foreground">{t("aiChat.deck.selected")}</h4>
        {selectedSkills.length ? (
          <ul className="space-y-1 text-sm">
            {selectedSkills.map(skill => <li key={skill.id} className="[overflow-wrap:anywhere]">{skill.label}</li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{t("aiChat.workspace.noSkills")}</p>}
      </section>
    </>
  )
}

export function ChatThreadAlerts({
  sendError,
  turnProjection,
  guideError,
  historySaveFailed,
  earlierContextUnavailable,
  history,
  onLoadOlder,
  onResetToLatest,
}: {
  sendError: string | null
  turnProjection?: ChatTurnProjection
  guideError: string | null
  historySaveFailed?: boolean
  earlierContextUnavailable: boolean
  history?: AIChatHistory
  onLoadOlder: () => void
  onResetToLatest: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      {sendError || (turnProjection?.settled && "error" in turnProjection) ? <p role="alert" className="break-words text-sm text-destructive">{t("aiChat.requestFailed", { defaultValue: "The assistant request failed. Review the error and your message before sending again." })}</p> : null}
      {guideError ? <p role="alert" className="mb-4 break-words text-sm text-destructive">{guideError}</p> : null}
      {historySaveFailed ? <p role="alert" className="mb-(--section-gap) break-words rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm">{t("aiChat.historySaveFailed", { defaultValue: "Conversation history may not be available after leaving this page. Your answer is still here. Copy anything you need to keep. This warning does not describe whether a business action completed." })}</p> : null}
      {earlierContextUnavailable || (turnProjection?.settled && "reply" in turnProjection && turnProjection.reply.earlierContextUnavailable) ? <p role="status" className="mb-4 text-sm text-muted-foreground">{t("aiChat.history.earlierUnavailable", { defaultValue: "Earlier context is temporarily unavailable." })}</p> : null}
      {history?.loading ? <p role="status" className="mb-4 text-sm text-muted-foreground">{t("aiChat.history.loadingThread", { defaultValue: "Loading conversation…" })}</p> : null}
      {history?.error || history?.unavailable ? (
        <div role="alert" className="mb-4 space-y-2">
          <p className="text-sm text-destructive">{t("aiChat.history.threadUnavailable", { defaultValue: "This conversation could not be opened." })}</p>
          {history.onRetry ? <Button size="sm" variant="outline" onClick={history.onRetry}>{t("common.retry", { defaultValue: "Retry" })}</Button> : null}
        </div>
      ) : null}
      {history?.onLoadOlder || history?.onLatest ? (
        <div className="mb-4 flex flex-wrap gap-2">
          {history.onLoadOlder ? (
            <Button variant="ghost" size="sm" disabled={history.loadingOlder} onClick={onLoadOlder}>
              {t("aiChat.history.olderMessages", { defaultValue: "Load older messages" })}
            </Button>
          ) : null}
          {history.onLatest ? (
            <Button variant="ghost" size="sm" disabled={history.loadingOlder} onClick={onResetToLatest}>
              {t("aiChat.history.latestMessages", { defaultValue: "Back to latest messages" })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
