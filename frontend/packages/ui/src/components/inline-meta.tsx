import type { ReactNode } from "react"
import { cn } from "../lib/utils"

export interface InlineMetaProps {
  children: ReactNode
  className?: string
}

/**
 * Horizontal metadata row that separates items with spacing instead of middot/pipe characters.
 */
export function InlineMeta({ children, className }: InlineMetaProps) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1", className)}>
      {children}
    </div>
  )
}
