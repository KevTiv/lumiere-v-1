"use client"

import type { SemanticOperationOutcomeDetail } from "@lumiere/query-hooks/semantic-operation-outcome"
import { SEMANTIC_OPERATION_OUTCOME_EVENT } from "@lumiere/query-hooks/semantic-operation-outcome"
import { useTranslation } from "@lumiere/i18n"
import * as Icons from "lucide-react"
import React from "react"
import { toast } from "sonner"

import { Button } from "../components/button"
import {
  Dialog,
  DialogDescription,
  DialogSkeleton,
  DialogTitle,
} from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "../components/erp-modal"
import type { AiFormAssistConfig, FormConfig, FormPreviewRenderer } from "../lib/form-types"
import { showSemanticOperationOutcome } from "../lib/semantic-operation-outcome"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"
import { clearFormDraft, useFormDraftStorageKey } from "./form-draft"
import { ModularForm } from "./modular-form"
import { useUnsavedChangesGuard } from "./use-unsaved-changes-guard"

export interface FormModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  config: FormConfig
  /** State before the initial values are available. Leave unset during saves and background refreshes. */
  initialState?:
    | { status: "loading"; label?: string; testId?: string; dismissible?: boolean }
    | { status: "error"; message: string; onRetry?: () => void }
  onSubmit?: (data: Record<string, unknown>) => void | Promise<void>
  className?: string
  /**
   * When false, the modal does not close after submit; call `onOpenChange(false)` from `onSubmit` on success.
   * Use when you handle errors inside `onSubmit` and need to keep the dialog open.
   */
  closeOnSubmit?: boolean
  /**
   * After `onSubmit` resolves without throwing, show Sonner success unless the
   * submit emitted a semantic operation outcome with its own canonical feedback.
   * Defaults: `true` when `closeOnSubmit` is true; `false` when `closeOnSubmit` is false.
   */
  showSubmitSuccessToast?: boolean
  /** Message for Sonner success; defaults to translated `common.formSubmit.saved`. */
  submitSuccessMessage?: string
  /** Shown above the form body (e.g. API / validation errors while the dialog stays open). */
  submitError?: string | null
  /** Opens contextual help for the displayed error without submitting or replacing the form. */
  onExplainError?: (message: string) => void
  /** Passed to {@link ModularForm} — e.g. a destructive action beside Cancel / Submit. */
  formLeadingActions?: React.ReactNode
  /** Forwarded to {@link ModularForm} — e.g. parent mutation `isPending`. */
  isPending?: boolean
  /** Blocks submission while leaving cancel and inspection available. */
  submissionDisabled?: boolean
  /** A durable domain checkpoint protects these values after the dialog closes. */
  hasDurableRecovery?: boolean
  /** Forwarded to {@link ModularForm} to enable advisory AI form fill. */
  aiAssist?: AiFormAssistConfig
  /** Forwarded to {@link ModularForm} — e.g. swap dependent select options when a field changes. */
  onValuesChange?: (values: Record<string, unknown>) => void
  /** Local authoring preview. Receives the same values that validation and submit use. */
  renderPreview?: FormPreviewRenderer
  /** Forwarded to {@link ModularForm}; `false` keeps values out of browser storage. */
  draft?: boolean
  /** Forwarded to {@link ModularForm}; pass the edited record's id. */
  draftKey?: string | number | null
}

export function FormModal({
  open,
  onOpenChange,
  config,
  initialState,
  onSubmit,
  className,
  closeOnSubmit = true,
  showSubmitSuccessToast,
  submitSuccessMessage,
  submitError,
  onExplainError,
  formLeadingActions,
  isPending,
  submissionDisabled,
  hasDurableRecovery = false,
  aiAssist,
  onValuesChange,
  renderPreview,
  draft,
  draftKey,
}: FormModalProps) {
  const { t } = useTranslation()
  const [dirty, setDirty] = React.useState(false)
  const [formRevision, setFormRevision] = React.useState(0)
  const [confirmingDiscard, setConfirmingDiscard] = React.useState(false)
  const submittingRef = React.useRef(false)
  const focusBeforeConfirmRef = React.useRef<HTMLElement | null>(null)
  const draftStorageKey = useFormDraftStorageKey(config.id, draftKey)
  const [submitting, setSubmitting] = React.useState(false)
  const loadingState = initialState?.status === "loading" ? initialState : undefined
  const loadingBlocksDismissal = loadingState?.dismissible === false

  // Clear local dirty and discard state when the dialog closes.
  React.useEffect(() => {
    if (!open) {
      setDirty(false)
      setConfirmingDiscard(false)
    }
  }, [open])

  React.useEffect(() => {
    if (hasDurableRecovery) setConfirmingDiscard(false)
  }, [hasDurableRecovery])

  const navigationDialog = useUnsavedChangesGuard(open && dirty && !hasDurableRecovery, open && (submitting || !!isPending))

  /** Ask before dismissal when edits have no durable recovery checkpoint. */
  const requestOpenChange = (next: boolean) => {
    // Closing during a save loses the form and its eventual failure feedback.
    if (!next && (loadingBlocksDismissal || submittingRef.current || isPending)) return
    if (!next && dirty && !hasDurableRecovery) {
      // The prompt takes focus; remember where to put it back on "Keep editing".
      if (!confirmingDiscard) focusBeforeConfirmRef.current = document.activeElement as HTMLElement | null
      setConfirmingDiscard(true)
      return
    }
    onOpenChange(next)
  }

  const handleSubmit = async (data: Record<string, unknown>) => {
    // A form without an admitted submit binding must never report a successful
    // save. Leave it open so the missing binding is visible during integration.
    if (!onSubmit) throw new Error(t("common.formSubmit.noHandler"))

    let semanticOutcome: SemanticOperationOutcomeDetail | undefined
    const captureSemanticOutcome = (event: Event) => {
      const detail = (event as CustomEvent<SemanticOperationOutcomeDetail>).detail
      if (detail.formId === config.id) semanticOutcome = detail
    }

    if (typeof window !== "undefined") {
      window.addEventListener(SEMANTIC_OPERATION_OUTCOME_EVENT, captureSemanticOutcome)
    }

    submittingRef.current = true
    setSubmitting(true)
    try {
      await onSubmit(data)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      if (typeof window !== "undefined") {
        window.removeEventListener(SEMANTIC_OPERATION_OUTCOME_EVENT, captureSemanticOutcome)
      }
    }

    if (closeOnSubmit) {
      onOpenChange(false)
    }

    if (semanticOutcome) {
      showSemanticOperationOutcome(semanticOutcome)
      return
    }

    const shouldToastSuccess =
      showSubmitSuccessToast !== undefined ? showSubmitSuccessToast : closeOnSubmit
    if (shouldToastSuccess) {
      toast.success(submitSuccessMessage ?? t("common.formSubmit.saved"))
    }
  }

  const handleCancel = () => {
    requestOpenChange(false)
  }

  const size = renderPreview ? "review"
    : config.size === "lg" || config.size === "xl" ? "record"
    : config.size === "sm" ? "confirmation"
    : "form"

  // Resolve optional header icon
  const HeaderIcon = config.icon
    ? (Icons as Record<string, unknown>)[config.icon] as React.ComponentType<{ className?: string }> | undefined
    : undefined
  const description = config.description
    ? <DialogDescription className={workspaceStyles.sectionDescription}>{config.description}</DialogDescription>
    : null

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <ErpModalContent
        data-testid={loadingState?.testId ?? `form-modal-${config.id}`}
        size={size}
        showCloseButton={!loadingBlocksDismissal}
        className={className}
      >
        <ErpModalHeader className="bg-card py-3 sm:py-(--panel-padding)">
          <div className="flex items-center gap-3">
            {HeaderIcon && (
              <div className={cn(
                "flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40",
                config.iconColor
              )}>
                <HeaderIcon className={cn("h-4 w-4", config.iconColor ?? "text-muted-foreground")} />
              </div>
            )}
            <div className="min-w-0">
              <DialogTitle className={cn(workspaceStyles.sectionTitle, "[overflow-wrap:anywhere] [@media(max-height:40rem)]:leading-tight")} data-testid="form-modal-title">
                {config.title}
              </DialogTitle>
            </div>
          </div>
        </ErpModalHeader>

        {confirmingDiscard ? (
          <div
            role="alertdialog"
            aria-labelledby={`discard-title-${config.id}`}
            aria-describedby={`discard-desc-${config.id}`}
            data-testid="discard-changes-dialog"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-destructive/25 bg-destructive/5 px-4 py-3 sm:px-(--modal-padding-inline)"
          >
            <div className="min-w-0 space-y-0.5">
              <p id={`discard-title-${config.id}`} className="text-sm font-medium text-foreground">
                {t("common.discardChanges.title", { defaultValue: "Discard changes?" })}
              </p>
              <p id={`discard-desc-${config.id}`} className="text-xs text-muted-foreground">
                {t("common.discardChanges.description", {
                  defaultValue: "You have edits that were not saved. They will be lost if you close this form.",
                })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="discard-changes-keep"
                autoFocus
                onClick={() => {
                  setConfirmingDiscard(false)
                  focusBeforeConfirmRef.current?.focus()
                }}
              >
                {t("common.discardChanges.keep", { defaultValue: "Keep editing" })}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                data-testid="discard-changes-confirm"
                onClick={() => {
                  setConfirmingDiscard(false)
                  setDirty(false)
                  // An explicit discard must not come back as a restored draft.
                  if (draft !== false) clearFormDraft(draftStorageKey)
                  // Closing animations can keep the form mounted. Drop its values
                  // and pending draft timer before the dialog can reopen.
                  setFormRevision((revision) => revision + 1)
                  onOpenChange(false)
                }}
              >
                {t("common.discardChanges.discard", { defaultValue: "Discard" })}
              </Button>
            </div>
          </div>
        ) : null}

        {initialState ? (
          <>
            <ErpModalBody className="bg-card">
              {description}
              {initialState.status === "loading"
                ? <DialogSkeleton label={initialState.label} />
                : <p role="alert" className="text-destructive">{initialState.message}</p>}
            </ErpModalBody>
            {initialState.status === "error" ? (
              <ErpModalFooter className="border-divider bg-muted/35">
                <Button type="button" variant="outline" size="sm" onClick={handleCancel}>{t("common.close")}</Button>
                {initialState.onRetry ? <Button type="button" variant="outline" size="sm" onClick={initialState.onRetry}>{t("common.retry")}</Button> : null}
              </ErpModalFooter>
            ) : null}
          </>
        ) : <ErpModalBody padding="none" scroll="contained" className="bg-card">
          <ModularForm
            key={formRevision}
            config={{ ...config, title: "", description: "", layout: "default" }}
            scrollable
            bodyIntro={description}
            onSubmit={handleSubmit}
            submitError={submitError}
            onExplainError={onExplainError}
            onCancel={handleCancel}
            leadingActions={formLeadingActions}
            isPending={isPending}
            submissionDisabled={submissionDisabled}
            aiAssist={aiAssist}
            onValuesChange={onValuesChange}
            renderPreview={renderPreview}
            onDirtyChange={setDirty}
            draft={draft}
            draftKey={draftKey}
          />
        </ErpModalBody>}
        {navigationDialog}
      </ErpModalContent>
    </Dialog>
  )
}
