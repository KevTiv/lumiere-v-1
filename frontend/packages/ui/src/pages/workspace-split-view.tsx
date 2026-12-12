"use client"

import * as React from "react"
import { X } from "lucide-react"
import { cn } from "../lib/utils"
import { Button } from "../components/button"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "../components/resizable"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../components/sheet"

export interface WorkspaceSplitViewProps {
  list: React.ReactNode
  inspector: React.ReactNode
  /** Whether an item is currently open in the inspector (used for sheet mode on narrow screens). */
  inspectorOpen?: boolean
  onInspectorClose?: () => void
  inspectorTitle?: string
  inspectorReturnFocus?: React.RefObject<HTMLElement | null>
  /** Container width threshold in px for side-by-side split view (default 896px / 56rem). */
  splitMinWidth?: number
  /** Narrow-container layout: slide-over `sheet` for triage queues, or `stack` for inline detail. */
  narrowMode?: "sheet" | "stack"
  /** Default left-pane percentage in split mode (default 38). */
  listDefaultSize?: number
  listMinSize?: number
  className?: string
  "data-testid"?: string
}

export function WorkspaceSplitView({
  list,
  inspector,
  inspectorOpen = true,
  onInspectorClose,
  inspectorTitle = "Details",
  inspectorReturnFocus,
  splitMinWidth = 896,
  narrowMode = "sheet",
  listDefaultSize = 38,
  listMinSize = 24,
  className,
  "data-testid": testId,
}: WorkspaceSplitViewProps) {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const [wide, setWide] = React.useState(false)

  React.useEffect(() => {
    const node = containerRef.current
    if (!node) return
    const check = () => setWide(node.clientWidth >= splitMinWidth)
    check()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(check)
    observer.observe(node)
    return () => observer.disconnect()
  }, [splitMinWidth])

  React.useEffect(() => {
    if (!wide || !inspectorOpen || !onInspectorClose) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onInspectorClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [wide, inspectorOpen, onInspectorClose])

  return (
    <div
      ref={containerRef}
      data-slot="workspace-split-view"
      data-layout={wide ? "split" : narrowMode}
      data-testid={testId}
      className={cn("min-w-0", className)}
    >
      {wide && inspectorOpen ? (
        <ResizablePanelGroup orientation="horizontal" className="min-w-0 items-start gap-2">
          <ResizablePanel defaultSize={listDefaultSize} minSize={listMinSize} className="min-w-0">
            {list}
          </ResizablePanel>
          <ResizableHandle withHandle aria-label="Resize detail pane" />
          <ResizablePanel defaultSize={100 - listDefaultSize} minSize={30} className="min-w-0">
            {inspector}
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : narrowMode === "stack" ? (
        <div className="grid min-w-0 grid-cols-1 items-start gap-4">
          <div className="min-w-0">{list}</div>
          {inspectorOpen ? <div className="min-w-0">{inspector}</div> : null}
        </div>
      ) : (
        <>
          <div className="min-w-0">{list}</div>
          <Sheet
            open={inspectorOpen}
            onOpenChange={(open) => {
              if (!open) onInspectorClose?.()
            }}
          >
            <SheetContent side="right" finalFocus={inspectorReturnFocus} className="w-full max-w-xl overflow-y-auto sm:max-w-xl">
              <SheetHeader>
                <SheetTitle>{inspectorTitle}</SheetTitle>
              </SheetHeader>
              <div className="mt-4 min-w-0">{inspector}</div>
            </SheetContent>
          </Sheet>
        </>
      )}
    </div>
  )
}

export function RecordInspectorHeader({
  title,
  subtitle,
  actions,
  onClose,
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  onClose?: () => void
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
      <div className="min-w-0 space-y-0.5">
        <h3 className="font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h3>
        {subtitle ? <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{subtitle}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {actions}
        {onClose ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close inspector" onClick={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}
