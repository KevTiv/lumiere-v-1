"use client"

import { useCallback, useState } from "react"
import { toast } from "sonner"

export interface RowMutationFeedback {
  successMessage: string
  errorMessage?: string
  actionLabel?: string
  onAction?: () => void
}

/**
 * Tracks per-row pending state for `ErpDataGrid` and emits truthful `sonner`
 * feedback only after the server mutation settles (never claiming success early).
 */
export function useOptimisticRowMutations() {
  const [pendingRowIds, setPendingRowIds] = useState<ReadonlySet<string>>(() => new Set())

  const runRowMutation = useCallback(
    async <T,>(
      rowId: string,
      mutation: () => Promise<T>,
      feedback: RowMutationFeedback,
    ): Promise<T | undefined> => {
      setPendingRowIds((prev) => {
        const next = new Set(prev)
        next.add(rowId)
        return next
      })

      try {
        const result = await mutation()
        toast.success(feedback.successMessage, {
          action:
            feedback.actionLabel && feedback.onAction
              ? { label: feedback.actionLabel, onClick: feedback.onAction }
              : undefined,
        })
        return result
      } catch (error) {
        const message =
          feedback.errorMessage ??
          (error instanceof Error && error.message ? error.message : "Action could not be completed")
        toast.error(message)
        return undefined
      } finally {
        setPendingRowIds((prev) => {
          if (!prev.has(rowId)) return prev
          const next = new Set(prev)
          next.delete(rowId)
          return next
        })
      }
    },
    [],
  )

  return { pendingRowIds, runRowMutation }
}
