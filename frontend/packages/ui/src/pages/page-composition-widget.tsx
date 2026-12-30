"use client"

import { useRef, useState } from "react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { useTranslation } from "@lumiere/i18n"
import {
  ChevronsLeftRight,
  GripVertical,
  LayoutDashboard,
  Plus,
  SlidersHorizontal,
} from "lucide-react"
import { Button } from "../components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"
import { cn } from "../lib/utils"
import {
  PAGE_WIDGET_WIDTHS,
  pageWidgetWidthClasses,
  snapPageWidth,
  type PageWidgetCatalogItem,
  type PageWidgetPlacement,
  type PageWidgetWidth,
} from "../lib/page-composition"
import { DashboardWidgetRenderer } from "./dashboard-widget-renderer"

interface WidgetBodyProps {
  item?: PageWidgetCatalogItem
  isLoading?: boolean
  testId?: string
  preview?: boolean
}

export function PageCompositionWidgetBody({
  item,
  isLoading,
  testId,
  preview,
}: WidgetBodyProps) {
  const { t } = useTranslation()
  if (preview && item?.widget?.type === "custom") {
    return (
      <div className="flex min-h-36 flex-col items-center justify-center gap-3 rounded-(--panel-radius) border border-dashed p-(--panel-padding) text-center text-sm text-muted-foreground">
        <LayoutDashboard aria-hidden="true" className="size-8" />
        <p>
          {t("pageComposition.gallery.pageBlock", {
            defaultValue: "This page block becomes available in the layout.",
          })}
        </p>
      </div>
    )
  }
  if (!item?.widget || item.unavailableReason) {
    return (
      <div
        className="flex h-full min-h-28 flex-col justify-center gap-2 rounded-(--panel-radius) border border-dashed p-(--panel-padding)"
        data-testid={testId}
      >
        <h3 className="text-sm font-semibold">
          {item?.title ??
            t("pageComposition.unavailable.title", {
              defaultValue: "Widget unavailable",
            })}
        </h3>
        <p className="text-sm text-muted-foreground">
          {item?.unavailableReason ??
            (preview && item
              ? t("pageComposition.gallery.loadPreview", {
                  defaultValue:
                    "Live data loads when you add this widget to the page.",
                })
              : t("pageComposition.unavailable.description", {
                  defaultValue:
                    "Data for this widget is unavailable. You can keep its place or edit the page to choose another widget.",
                }))}
        </p>
      </div>
    )
  }
  return (
    <DashboardWidgetRenderer
      widget={item.widget}
      widthClass="h-full min-w-0"
      isLoading={isLoading}
      testId={testId}
      exportProvenance={item.exportProvenance}
    />
  )
}

export function PageWidgetWidthSelect({
  value,
  onChange,
  label,
  maxWidth = 12,
  disabled,
}: {
  value: PageWidgetWidth
  onChange: (value: PageWidgetWidth) => void
  label: string
  maxWidth?: PageWidgetWidth
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const labels: Record<PageWidgetWidth, string> = {
    3: t("pageComposition.width.quarter", { defaultValue: "Quarter width" }),
    4: t("pageComposition.width.third", { defaultValue: "Third width" }),
    6: t("pageComposition.width.half", { defaultValue: "Half width" }),
    8: t("pageComposition.width.wide", { defaultValue: "Wide" }),
    9: t("pageComposition.width.threeQuarters", {
      defaultValue: "Three quarters",
    }),
    12: t("pageComposition.width.full", { defaultValue: "Full width" }),
  }
  return (
    <Select
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => {
        const width = Number(next)
        const allowed = PAGE_WIDGET_WIDTHS.find(
          (candidate) => candidate === width,
        )
        if (allowed !== undefined) onChange(allowed)
      }}
    >
      <SelectTrigger
        aria-label={label}
        className="h-8 w-auto gap-2 px-2 text-xs"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PAGE_WIDGET_WIDTHS.filter((width) => width <= maxWidth).map(
          (width) => (
            <SelectItem key={width} value={String(width)}>
              {labels[width]}
            </SelectItem>
          ),
        )}
      </SelectContent>
    </Select>
  )
}

interface SortableWidgetProps extends WidgetBodyProps {
  placement: PageWidgetPlacement
  selected: boolean
  disabled: boolean
  onSelect: () => void
  onResize: (width: PageWidgetWidth) => void
  onAddBelow: () => void
  canAdd: boolean
}

export function PageCompositionSortableWidget({
  placement,
  item,
  selected,
  disabled,
  isLoading,
  testId,
  onSelect,
  onResize,
  onAddBelow,
  canAdd,
}: SortableWidgetProps) {
  const { t } = useTranslation()
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: placement.id, disabled })
  const title =
    item?.title ??
    t("pageComposition.unavailable.title", {
      defaultValue: "Widget unavailable",
    })
  const label = (action: string, fallback: string) =>
    t(`pageComposition.${action}`, { defaultValue: fallback, title })
  // Keep resize feedback transient. One gesture adds a single undo entry.
  const origin = useRef<{
    x: number
    step: number
    width: PageWidgetWidth
  } | null>(null)
  const [span, setSpan] = useState<PageWidgetWidth | null>(null)
  const reveal =
    !selected &&
    !isDragging &&
    !span &&
    "pointer-fine:opacity-0 pointer-fine:pointer-events-none group-hover/tile:opacity-100 group-hover/tile:pointer-events-auto group-focus-within/tile:opacity-100 group-focus-within/tile:pointer-events-auto"
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "group/tile relative min-w-0 scroll-mt-32 rounded-(--panel-radius) ring-offset-background hover:ring-1 hover:ring-primary/60 focus-within:z-10 hover:z-10",
        pageWidgetWidthClasses[span ?? placement.width],
        (selected || span || isOver) &&
          "ring-2 ring-primary ring-offset-2 hover:ring-2 hover:ring-primary",
        isDragging && "z-20 bg-background shadow-xl",
      )}
      data-testid={testId}
      data-placement-id={placement.id}
      data-drop-target={isOver || undefined}
      data-selected={selected || undefined}
      data-widget-key={`${placement.source}:${placement.widgetId}`}
    >
      <div
        inert
        className="grid min-w-0 grid-cols-1 overflow-x-auto rounded-(--panel-radius) [overflow-wrap:anywhere]"
        style={{ minHeight: placement.minHeight }}
      >
        <PageCompositionWidgetBody
          item={item}
          isLoading={isLoading}
          testId={testId ? `${testId}-content` : undefined}
        />
      </div>
      <button
        type="button"
        className="absolute inset-0 w-full cursor-pointer rounded-(--panel-radius) focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        aria-label={label("inspect", "Edit {{title}}")}
        aria-pressed={selected}
        onClick={onSelect}
        disabled={disabled}
      />
      <div
        className={cn(
          "absolute -top-4 right-2 pointer-coarse:-top-5 flex items-center rounded-lg border bg-background shadow-sm",
          reveal,
        )}
      >
        <Button
          type="button"
          ref={setActivatorNodeRef}
          variant="ghost"
          size="icon-sm"
          className="touch-none cursor-grab active:cursor-grabbing"
          data-page-composition-drag-handle
          {...attributes}
          {...listeners}
          aria-label={label("drag", "Drag {{title}}")}
          title={label("drag", "Drag {{title}}")}
          disabled={disabled}
        >
          <GripVertical />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onSelect}
          aria-label={label("properties", "Properties of {{title}}")}
          title={label("properties", "Properties of {{title}}")}
          disabled={disabled}
        >
          <SlidersHorizontal />
        </Button>
      </div>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        className={cn(
          "absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-background text-primary pointer-coarse:-bottom-5",
          reveal,
        )}
        disabled={disabled || !canAdd}
        onClick={onAddBelow}
        title={label("addBelowNamed", "Add widget below {{title}}")}
        aria-label={label("addBelowNamed", "Add widget below {{title}}")}
      >
        <Plus />
      </Button>
      <button
        type="button"
        disabled={disabled}
        className={cn(
          "absolute -right-3 top-1/2 hidden h-10 w-6 -translate-y-1/2 touch-none cursor-ew-resize items-center justify-center rounded-full border bg-background text-primary shadow-sm @min-[52rem]/canvas:flex",
          reveal,
        )}
        aria-label={label("dragResize", "Resize {{title}}")}
        title={label("dragResize", "Resize {{title}}")}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return
          event.preventDefault()
          const width =
            PAGE_WIDGET_WIDTHS[
              PAGE_WIDGET_WIDTHS.indexOf(placement.width) +
                (event.key === "ArrowLeft" ? -1 : 1)
            ]
          if (width) onResize(width)
        }}
        onClick={(event) => {
          if (event.detail === 0) onSelect()
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return
          const row = event.currentTarget.parentElement?.parentElement
          if (!row) return
          const step =
            (row.clientWidth + parseFloat(getComputedStyle(row).columnGap)) / 12
          origin.current = { x: event.clientX, step, width: placement.width }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const start = origin.current
          if (!start) return
          setSpan(
            snapPageWidth(start.width + (event.clientX - start.x) / start.step),
          )
        }}
        onPointerUp={(event) => {
          const start = origin.current
          if (!start) return
          const next = snapPageWidth(
            start.width + (event.clientX - start.x) / start.step,
          )
          origin.current = null
          setSpan(null)
          if (start.width !== next) onResize(next)
        }}
        onLostPointerCapture={() => {
          origin.current = null
          setSpan(null)
        }}
      >
        <ChevronsLeftRight className="size-4" />
        {span && (
          <span className="absolute right-7 rounded bg-primary px-2 py-1 text-xs text-primary-foreground">
            {span}/12
          </span>
        )}
      </button>
    </div>
  )
}
