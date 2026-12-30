"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"

import { DiscardChangesPrompt } from "./discard-changes-prompt"
import { formValuesDiffer, useUnsavedChangesGuard } from "./use-unsaved-changes-guard"

/**
 * Unsaved-changes protection for a hand-built dialog, matching {@link FormModal}: every way of
 * closing goes through `requestClose`, which asks first when `dirty` and does nothing while `pending`.
 * Leaving the page is guarded too. Render `discardPrompt` directly under the dialog header.
 */
export function useDiscardGuard({ open = true, dirty, pending = false, onClose }: {
  open?: boolean
  dirty: boolean
  pending?: boolean
  onClose: () => void
}): { requestClose: () => void; discardPrompt: ReactNode } {
  const [confirming, setConfirming] = useState(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  const navigationDialog = useUnsavedChangesGuard(open && dirty, open && pending)

  useEffect(() => {
    if (!open || !dirty) setConfirming(false)
  }, [open, dirty])

  const requestClose = () => {
    // Closing during a save loses the form and its eventual failure feedback.
    if (pending) return
    if (!dirty) {
      onClose()
      return
    }
    // The prompt takes focus; remember where to put it back on "Keep editing".
    if (!confirming) returnFocus.current = document.activeElement as HTMLElement | null
    setConfirming(true)
  }

  const discardPrompt = (
    <>
      {confirming ? (
        <DiscardChangesPrompt
          onKeep={() => {
            setConfirming(false)
            returnFocus.current?.focus()
          }}
          onDiscard={() => {
            setConfirming(false)
            onClose()
          }}
        />
      ) : null}
      {navigationDialog}
    </>
  )
  return { requestClose, discardPrompt }
}

/** True when a value differs from what it was when the dialog mounted. */
export function useChangedSinceOpen(values: Record<string, string | boolean>): boolean {
  const [initial] = useState(values)
  return formValuesDiffer(values, initial)
}
