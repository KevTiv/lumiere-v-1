"use client"

import { useState, type ReactNode } from "react"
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
  const [mode, setMode] = useState<ReviewMode>(initialView)
  return (
    <section className="@container/finance-review flex min-w-0 flex-col gap-4" data-testid="finance-review-workspace">
      {context}
      <Tabs className="flex-col" value={mode} onValueChange={(value) => setMode(value as ReviewMode)}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t("financeReview.layout", { defaultValue: "Layout" })}</span>
        <TabsList aria-label={t("financeReview.view", { defaultValue: "Review view" })} className="h-auto min-h-10 max-w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto">
          <TabsTrigger value="review" className="flex-none whitespace-nowrap px-3">{t("financeReview.compare", { defaultValue: "Compare" })}</TabsTrigger>
          <TabsTrigger value="edit" className="flex-none whitespace-nowrap px-3">{editorLabel ?? t("accounting.authoring.editDocument", { defaultValue: "Edit document" })}</TabsTrigger>
          <TabsTrigger value="document" className="flex-none whitespace-nowrap px-3" data-testid={previewTabTestId}>{previewLabel ?? t("accounting.authoring.documentPreview", { defaultValue: "Document preview" })}</TabsTrigger>
        </TabsList>
        </div>
        <TabsContent value={mode} keepMounted>
          <div className={cn("grid min-w-0 items-start gap-5", mode === "review" && "@min-[58rem]/finance-review:grid-cols-2")}>
            <div hidden={mode === "document"} className="min-w-0" data-testid="finance-review-editor">{editor}</div>
            <aside hidden={mode === "edit"} className={cn("min-w-0", mode === "review" && "@min-[58rem]/finance-review:sticky @min-[58rem]/finance-review:top-0")} data-testid="finance-review-document">{preview}</aside>
          </div>
        </TabsContent>
      </Tabs>
    </section>
  )
}
