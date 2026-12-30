"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  LockKeyhole,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import { Sheet, SheetContent, SheetTitle } from "../components/sheet"
import {
  duplicatePageWidget,
  movePageSection,
  pageSections,
  removePageWidget,
  type PageWidgetPlacement,
  type PageWidgetCatalogItem,
} from "../lib/page-composition"
import { PageWidgetWidthSelect } from "./page-composition-widget"

interface InspectorProps {
  widgets: readonly PageWidgetPlacement[]
  placement: PageWidgetPlacement
  item?: PageWidgetCatalogItem
  compact: boolean
  disabled: boolean
  canAdd: boolean
  scopeNote?: string
  onClose: () => void
  onMove: (target: string) => void
  onChange: (widgets: readonly PageWidgetPlacement[], focusId?: string) => void
  onConfigure?: () => void
  onAddBelow: () => void
}

function SectionName({
  value,
  onSave,
}: {
  value?: string
  onSave: (name: string) => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(value ?? "")
  const label = t("pageComposition.sectionName", {
    defaultValue: "Section name",
  })
  const apply = t("pageComposition.applySection", {
    defaultValue: "Apply section name",
  })
  return (
    <div className="flex items-center gap-1">
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={80}
        aria-label={label}
        placeholder={label}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            if (name.trim()) onSave(name.trim())
          }
        }}
      />
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={apply}
        title={apply}
        disabled={!name.trim() || name.trim() === value}
        onClick={() => onSave(name.trim())}
      >
        <Check />
      </Button>
    </div>
  )
}

export function PageCompositionInspector({
  widgets,
  placement,
  item,
  compact,
  disabled,
  canAdd,
  scopeNote,
  onClose,
  onMove,
  onChange,
  onConfigure,
  onAddBelow,
}: InspectorProps) {
  const { t } = useTranslation()
  const title =
    item?.title ??
    t("pageComposition.unavailable.title", {
      defaultValue: "Widget unavailable",
    })
  const label = (action: string, fallback: string) =>
    t(`pageComposition.${action}`, { defaultValue: fallback, title })
  const heading = t("pageComposition.inspector", {
    defaultValue: "Widget settings",
  })
  const index = widgets.indexOf(placement)
  const sections = pageSections(widgets)
  const group = sections.findIndex((section) => section[0]?.id === placement.id)
  const update = (patch: Partial<PageWidgetPlacement>) => {
    const next = { ...placement, ...patch }
    if (!next.section) delete next.section
    if (!next.startRow) delete next.startRow
    if (!next.minHeight) delete next.minHeight
    onChange(widgets.map((widget) => (widget === placement ? next : widget)))
  }
  const positionButtons = (section: boolean) => (
    <div className="flex gap-1">
      {([-1, 1] as const).map((direction) => {
        const earlier = direction === -1
        const Icon = earlier ? ArrowUp : ArrowDown
        const target = widgets[index + direction]
        const text = section
          ? earlier
            ? t("pageComposition.sectionUp", {
                defaultValue: "Move section up",
              })
            : t("pageComposition.sectionDown", {
                defaultValue: "Move section down",
              })
          : earlier
            ? label("moveEarlier", "Move {{title}} earlier")
            : label("moveLater", "Move {{title}} later")
        return (
          <Button
            key={direction}
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={text}
            title={text}
            disabled={
              disabled ||
              (section ? !sections[group + direction]?.[0]?.section : !target)
            }
            onClick={() =>
              section
                ? onChange(
                    movePageSection(widgets, placement.id, direction),
                    placement.id,
                  )
                : target && onMove(target.id)
            }
          >
            <Icon />
          </Button>
        )
      })}
    </div>
  )
  const body = (
    <fieldset disabled={disabled} className="min-w-0 divide-y text-sm">
      <div className="space-y-1 px-4 py-4">
        <h3 className="font-semibold [overflow-wrap:anywhere]">{title}</h3>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {placement.source === "saved"
            ? t("pageComposition.savedSource", { defaultValue: "Saved widget" })
            : t("pageComposition.builtinSource", {
                defaultValue: "Page widget",
              })}
          {item?.description && ` · ${item.description}`}
        </p>
        {item?.required && (
          <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
            <LockKeyhole className="size-3.5" />
            {t("pageComposition.required", {
              defaultValue: "Required on this page",
            })}
          </p>
        )}
      </div>
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {t("pageComposition.desktopWidth", {
              defaultValue: "Desktop width",
            })}
          </span>
          <PageWidgetWidthSelect
            value={placement.width}
            label={label("resize", "Width of {{title}}")}
            onChange={(width) => update({ width })}
            disabled={disabled}
          />
        </div>
        <div aria-hidden className="grid h-2 grid-cols-12 gap-1">
          {Array.from({ length: 12 }, (_, i) => (
            <span
              key={i}
              className={
                i < placement.width
                  ? "rounded-sm bg-primary"
                  : "rounded-sm bg-muted"
              }
            />
          ))}
        </div>
        {compact && (
          <p className="text-xs text-muted-foreground">
            {t("pageComposition.stacked", {
              defaultValue: "Widgets stack on small screens.",
            })}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <span>{t("pageComposition.height", { defaultValue: "Minimum height" })}</span>
          <Select
            value={String(placement.minHeight ?? 0)}
            onValueChange={(value) => update({ minHeight: Number(value) || undefined })}
          >
            <SelectTrigger
              className="h-8 w-auto gap-2 px-2 text-xs"
              aria-label={t("pageComposition.height", { defaultValue: "Minimum height" })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">
                {t("pageComposition.auto", { defaultValue: "Auto" })}
              </SelectItem>
              {[
                ...new Set([
                  180,
                  240,
                  320,
                  400,
                  480,
                  640,
                  ...(placement.minHeight ? [placement.minHeight] : []),
                ]),
              ].map((height) => (
                <SelectItem key={height} value={String(height)}>
                  {height} px
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="tabular-nums">
            {t("pageComposition.position", {
              defaultValue: "Position {{index}} of {{count}}",
              index: index + 1,
              count: widgets.length,
            })}
          </span>
          {positionButtons(false)}
        </div>
        {index > 0 && !placement.section && (
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={!!placement.startRow}
              onChange={(event) => update({ startRow: event.target.checked })}
            />
            {t("pageComposition.newRow", { defaultValue: "Start a new row" })}
          </label>
        )}
      </div>
      <div className="space-y-2 px-4 py-4">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">
            {placement.section
              ? t("pageComposition.section", { defaultValue: "Section" })
              : t("pageComposition.newSection", {
                  defaultValue: "Start a section here",
                })}
          </span>
          {placement.section && positionButtons(true)}
        </div>
        <SectionName
          key={placement.section}
          value={placement.section}
          onSave={(section) => update({ section })}
        />
        {placement.section && (
          <Button
            variant="link"
            className="px-0"
            size="sm"
            type="button"
            onClick={() => update({ section: undefined })}
          >
            {t("pageComposition.removeHeading", {
              defaultValue: "Remove heading",
            })}
          </Button>
        )}
      </div>
      {placement.source === "saved" && (
        <div className="space-y-2 px-4 py-4 text-xs leading-relaxed text-muted-foreground">
          {item?.timeField && (
            <p>
              {t("pageComposition.dateField", {
                defaultValue: "Date field · {{field}}",
                field: item.timeField,
              })}
            </p>
          )}
          {item?.filterCount !== undefined && (
            <p>
              {t("pageComposition.filters", {
                defaultValue: "Widget filters · {{count}}",
                count: item.filterCount,
              })}
            </p>
          )}
          {scopeNote && <p>{scopeNote}</p>}
          {onConfigure && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-foreground"
              aria-label={label("configure", "Configure {{title}}")}
              disabled={disabled || !!item?.unavailableReason}
              onClick={onConfigure}
            >
              <Settings2 />
              {t("pageComposition.configureCopy", {
                defaultValue: "Configure a copy",
              })}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-col items-start gap-1 p-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!canAdd || disabled}
          onClick={onAddBelow}
        >
          <Plus />
          {t("pageComposition.addBelow", { defaultValue: "Add widget below" })}
        </Button>
        {placement.source === "saved" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!canAdd || disabled}
            onClick={() => {
              const next = duplicatePageWidget(widgets, placement)
              onChange(next, next[index + 1]?.id)
            }}
          >
            <Copy />
            {t("pageComposition.duplicate", {
              defaultValue: "Duplicate widget",
            })}
          </Button>
        )}
        {!item?.required && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            aria-label={label("remove", "Remove {{title}}")}
            onClick={() => {
              onChange(removePageWidget(widgets, placement.id))
              onClose()
            }}
          >
            <Trash2 />
            {t("pageComposition.removeWidget", {
              defaultValue: "Remove from page",
            })}
          </Button>
        )}
      </div>
    </fieldset>
  )
  return compact ? (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent
        side="bottom"
        initialFocus={false}
        className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-2xl pb-4"
      >
        <SheetTitle className="sticky top-0 z-10 border-b bg-background p-(--panel-padding)">
          {heading}
        </SheetTitle>
        {body}
      </SheetContent>
    </Sheet>
  ) : (
    <aside
      aria-label={heading}
      className="sticky top-20 max-h-[calc(100dvh-6rem)] min-w-0 overflow-y-auto rounded-(--panel-radius) border bg-background"
    >
      <div className="flex items-center gap-2 border-b px-4 py-2 text-sm font-medium">
        <SlidersHorizontal className="size-4 text-primary" />
        {heading}
        <Button
          type="button"
          className="ml-auto"
          size="icon-sm"
          variant="ghost"
          onClick={onClose}
          aria-label={t("pageComposition.closeInspector", {
            defaultValue: "Close widget settings",
          })}
        >
          <X />
        </Button>
      </div>
      {body}
    </aside>
  )
}
