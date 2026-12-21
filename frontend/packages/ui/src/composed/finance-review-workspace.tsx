"use client"

import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/tabs"
import { cn } from "../lib/utils"

type ReviewMode = "review" | "edit" | "document"

/** One mounted editor and preview: changing the view never resets input or selected files. */
export function FinanceReviewWorkspace({ editor, preview, context, editorLabel, previewLabel, previewTabTestId, initialView = "review" }: {
  editor: ReactNode
  preview: ReactNode
  context?: ReactNode
  editorLabel?: string
  previewLabel?: string
  previewTabTestId?: string
  /** Saved records can start with details; authoring keeps the comparison view. */
  initialView?: ReviewMode
}) {
  const { t } = useTranslation()
  const [preferredMode, setMode] = useState<ReviewMode>(initialView)
  const workspace = useRef<HTMLElement>(null)
  const [canCompare, setCanCompare] = useState(true)
  useLayoutEffect(() => {
    const element = workspace.current
    if (!element || typeof ResizeObserver === "undefined") return
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      setCanCompare(element.clientWidth >= 64 * rem)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const mode = preferredMode === "review" && !canCompare ? "edit" : preferredMode
  return (
    <section ref={workspace} className="flex min-w-0 flex-col gap-4" data-testid="finance-review-workspace">
      {context}
      <Tabs className="flex-col" value={mode} onValueChange={(value) => setMode(value as ReviewMode)}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t("financeReview.layout", { defaultValue: "Layout" })}</span>
          <TabsList aria-label={t("financeReview.view", { defaultValue: "Review view" })} className="h-auto min-h-10 max-w-full flex-wrap">
            {canCompare && <TabsTrigger value="review">{t("financeReview.sideBySide", { defaultValue: "Side by side" })}</TabsTrigger>}
            <TabsTrigger value="edit">{editorLabel ?? t("accounting.authoring.editDocument", { defaultValue: "Edit document" })}</TabsTrigger>
            <TabsTrigger value="document" data-testid={previewTabTestId}>{previewLabel ?? t("accounting.authoring.documentPreview", { defaultValue: "Document preview" })}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value={mode} keepMounted>
          <div className={cn("grid min-w-0 items-start gap-5", mode === "review" && "grid-cols-2")}>
            <div hidden={mode === "document"} className="min-w-0" data-testid="finance-review-editor">{editor}</div>
            <aside hidden={mode === "edit"} className="min-w-0 xl:sticky xl:top-0" data-testid="finance-review-document">{preview}</aside>
          </div>
        </TabsContent>
      </Tabs>
    </section>
  )
}
