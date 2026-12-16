"use client"

import { useRef } from "react"
import { useTranslation } from "@lumiere/i18n"

interface AssistantDockResizerProps {
  width: number
  min: number
  max: number
  onResize: (width: number, commit: boolean) => void
}

export function AssistantDockResizer({ width, min, max, onResize }: AssistantDockResizerProps) {
  const { t } = useTranslation()
  const drag = useRef<{ id: number; right: number; width: number } | null>(null)
  const label = t("aiChat.workspace.resize")
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} px`}
      title={label}
      tabIndex={0}
      className="group absolute inset-y-3 -right-3 z-30 flex w-3 touch-none cursor-col-resize items-center justify-center rounded-full select-none focus-visible:outline-ring"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, right: event.clientX + width, width }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start?.id === event.pointerId) onResize(start.right - event.clientX, false)
      }}
      onPointerUp={(event) => {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        drag.current = null
        onResize(start.right - event.clientX, true)
      }}
      onLostPointerCapture={() => {
        if (drag.current) onResize(drag.current.width, false)
        drag.current = null
      }}
      onDoubleClick={() => onResize(min, true)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16
        const sizes: Record<string, number> = { ArrowLeft: width + step, ArrowRight: width - step, Home: min, End: max }
        const next = sizes[event.key]
        if (next === undefined) return
        event.preventDefault()
        onResize(next, true)
      }}
    >
      <span className="h-10 w-1 rounded-full bg-border transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary group-active:bg-primary" />
    </div>
  )
}
