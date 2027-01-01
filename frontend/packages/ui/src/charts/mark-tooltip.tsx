"use client"

import type { ReactNode } from "react"
import { createPortal } from "react-dom"

export interface MarkAnchor { x: number; top: number; bottom: number }

export function markAnchor(element: Element): MarkAnchor {
  const { left, width, top, bottom } = element.getBoundingClientRect()
  return { x: left + width / 2, top, bottom }
}

/** One floating label for a whole plot, so dense grids do not mount a tooltip per mark. */
export function MarkTooltip({ anchor, children }: { anchor: MarkAnchor; children: ReactNode }) {
  const below = anchor.top < 96
  const x = Math.min(Math.max(anchor.x, 104), window.innerWidth - 104)
  return createPortal(
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-70 w-max max-w-52 rounded-(--panel-radius) border border-border bg-popover px-2.5 py-1.5 text-xs leading-snug text-popover-foreground shadow-md"
      style={{ left: x, top: below ? anchor.bottom + 6 : anchor.top - 6, transform: `translate(-50%, ${below ? "0" : "-100%"})` }}
    >
      {children}
    </div>,
    document.body,
  )
}
