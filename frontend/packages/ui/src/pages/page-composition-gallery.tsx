"use client"

import { useEffect, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  BarChart3,
  Bookmark,
  Check,
  Hash,
  LayoutDashboard,
  Plus,
  Search,
  Table2,
} from "lucide-react"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import {
  Dialog,
  DialogDescription,
  DialogTitle,
} from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { cn } from "../lib/utils"
import type { ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "./module-data-notice"
import {
  defaultPageWidgetWidth,
  findBuiltinPagePlacement,
  pageWidgetKey,
  widgetFamily,
  type PageWidgetCatalogItem,
  type PageWidgetPlacement,
  type PageWidgetWidth,
} from "../lib/page-composition"
import {
  PageCompositionWidgetBody,
  PageWidgetWidthSelect,
} from "./page-composition-widget"

interface PageCompositionGalleryProps {
  catalog: readonly PageWidgetCatalogItem[]
  placements: readonly PageWidgetPlacement[]
  savedCatalogState?: ModuleDataState
  initialSearch?: string
  prompt?: string
  anchorTitle?: string
  maxWidth?: PageWidgetWidth
  atTop?: boolean
  onPositionChange?: (top: boolean) => void
  disabled?: boolean
  onClose: () => void
  onAdd: (item: PageWidgetCatalogItem, width: PageWidgetWidth) => void
  onCreate?: (kind?: PageWidgetCatalogItem["kind"]) => void
  onPreviewWidget?: (id: string | null) => void
}

export function PageCompositionGallery({
  catalog,
  placements,
  savedCatalogState,
  initialSearch = "",
  prompt,
  anchorTitle,
  maxWidth,
  atTop,
  onPositionChange,
  disabled,
  onClose,
  onAdd,
  onCreate,
  onPreviewWidget,
}: PageCompositionGalleryProps) {
  const { t } = useTranslation()
  const [search, setSearch] = useState(initialSearch)
  const [source, setSource] = useState<"all" | PageWidgetPlacement["source"]>(
    "all",
  )
  const [family, setFamily] = useState("all")
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [width, setWidth] = useState<PageWidgetWidth | null>(null)
  const families = {
    kpi: {
      icon: Hash,
      title: t("pageComposition.metrics", { defaultValue: "Metrics" }),
    },
    chart: {
      icon: BarChart3,
      title: t("pageComposition.charts", { defaultValue: "Charts" }),
    },
    table: {
      icon: Table2,
      title: t("pageComposition.tables", { defaultValue: "Tables" }),
    },
    block: {
      icon: LayoutDashboard,
      title: t("pageComposition.blocks", { defaultValue: "Page blocks" }),
    },
  }
  const catalogNotice = source !== "builtin" && savedCatalogState?.status !== "ready"
    ? savedCatalogState
    : undefined
  const query = search.trim().toLocaleLowerCase()
  const onPage = new Set(placements.map(pageWidgetKey))
  const blocked = (item: PageWidgetCatalogItem) =>
    item.source === "builtin" && onPage.has(pageWidgetKey(item))
  const filtered = catalog
    .filter(
      (item) =>
        (source === "all" || item.source === source) &&
        (family === "all" || family === widgetFamily(item)) &&
        [
          item.title,
          item.description,
          item.category,
          item.widget?.type,
          families[widgetFamily(item)].title,
        ].some((value) => value?.toLocaleLowerCase().includes(query)),
    )
    .sort(
      (a, b) =>
        Number(blocked(a)) - Number(blocked(b)) ||
        Number(!!b.recommended) - Number(!!a.recommended) ||
        Number(onPage.has(pageWidgetKey(a))) -
          Number(onPage.has(pageWidgetKey(b))),
    )
  const selected =
    filtered.find((item) => pageWidgetKey(item) === selectedKey) ?? filtered[0]
  const starters =
    onCreate && (!selected || (blocked(selected) && !selectedKey))
  const preferred = selected ? defaultPageWidgetWidth(selected) : 6
  const selectedWidth =
    width ?? (maxWidth && preferred > maxWidth ? maxWidth : preferred)
  const alreadyPlaced =
    selected && findBuiltinPagePlacement(placements, selected)
  const previewId = selected?.source === "saved" ? selected.widgetId : null
  useEffect(() => {
    if (!previewId || !onPreviewWidget) return
    const handle = window.setTimeout(() => onPreviewWidget(previewId), 180)
    return () => {
      window.clearTimeout(handle)
      onPreviewWidget(null)
    }
  }, [onPreviewWidget, previewId])
  const tabs = {
    all: t("pageComposition.gallery.all", { defaultValue: "All widgets" }),
    builtin: t("pageComposition.gallery.builtin", {
      defaultValue: "Page widgets",
    }),
    saved: t("pageComposition.gallery.saved", {
      defaultValue: "Saved widgets",
    }),
  }
  const reset = () => {
    setSelectedKey(null)
    setWidth(null)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ErpModalContent
        size="review"
        data-testid="page-composition-gallery"
        className="gap-0 p-0"
      >
        <ErpModalHeader>
          <DialogTitle>
            {t("pageComposition.add", { defaultValue: "Add widget" })}
          </DialogTitle>
          <DialogDescription>
            {maxWidth
              ? t("pageComposition.inRow", {
                  defaultValue: "Fill the space beside {{title}}.",
                  title: anchorTitle,
                })
              : atTop
                ? t("pageComposition.atTop", {
                    defaultValue: "Start a new row at the top of your page.",
                  })
                : anchorTitle
                  ? t("pageComposition.belowRow", {
                      defaultValue: "Start a new row below {{title}}.",
                      title: anchorTitle,
                    })
                  : t("pageComposition.choose", {
                      defaultValue:
                        "Choose a widget to add at the end of your page.",
                    })}
          </DialogDescription>
          {prompt && (
            <p className="text-sm">
              {t("pageComposition.gallery.request", {
                defaultValue: "Requested widget: {{prompt}}",
                prompt,
              })}
            </p>
          )}
        </ErpModalHeader>
        <ErpModalBody className="grid gap-5 border-y md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-0">
          <div className="min-w-0 space-y-3 px-5 pt-4 md:border-r md:pb-4">
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
              <Input
                aria-label={t("pageComposition.gallery.search", {
                  defaultValue: "Search widgets",
                })}
                placeholder={t("pageComposition.gallery.search", {
                  defaultValue: "Search widgets",
                })}
                className="pl-9"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  reset()
                }}
              />
            </div>
            <div
              role="group"
              aria-label={t("pageComposition.gallery.sources", {
                defaultValue: "Widget sources",
              })}
              className="flex flex-wrap gap-1"
            >
              {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) => (
                <Button
                  key={key}
                  type="button"
                  className="px-2 text-xs"
                  size="sm"
                  variant={source === key ? "secondary" : "ghost"}
                  aria-pressed={source === key}
                  onClick={() => {
                    setSource(key)
                    reset()
                  }}
                >
                  {tabs[key]}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Select
                value={family}
                onValueChange={(next) => {
                  setFamily(next)
                  reset()
                }}
              >
                <SelectTrigger
                  className="h-8 w-auto max-w-full gap-2 px-2 text-xs"
                  aria-label={t("pageComposition.kind", { defaultValue: "Widget type" })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("pageComposition.allTypes", { defaultValue: "All types" })}
                  </SelectItem>
                  {Object.entries(families).map(([key, { title }]) => (
                    <SelectItem key={key} value={key}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="text-xs tabular-nums text-muted-foreground">
                {t("pageComposition.results", {
                  defaultValue: "Results · {{count}}",
                  count: filtered.length,
                })}
              </span>
            </div>
            <div className="space-y-1 md:h-[min(42dvh,23rem)] md:overflow-y-auto md:pr-1">
              {catalogNotice?.status === "loading" ? (
                <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">{t("common.loading")}</p>
              ) : (
                <ModuleDataNotice state={catalogNotice} />
              )}
              {filtered.length === 0 && !catalogNotice ? (
                <div className="space-y-2 py-6 text-center text-sm text-muted-foreground">
                  <p>
                    {t("pageComposition.noResults", {
                      defaultValue: "No widgets match these filters.",
                    })}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="link"
                    onClick={() => {
                      setSource("all")
                      setFamily("all")
                      setSearch("")
                      reset()
                    }}
                  >
                    {t("pageComposition.clear", {
                      defaultValue: "Clear filters",
                    })}
                  </Button>
                </div>
              ) : (
                filtered.map((item) => {
                  const key = pageWidgetKey(item)
                  const { icon: Icon, title } = families[widgetFamily(item)]
                  const current = !starters && item === selected
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={current}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-(--control-radius) border border-transparent px-(--panel-padding) py-(--item-padding) text-left outline-offset-[-2px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                        current &&
                          "border-primary/50 bg-primary/5 hover:bg-primary/5",
                      )}
                      onClick={() => {
                        setSelectedKey(key)
                        setWidth(null)
                      }}
                    >
                      <Icon className="size-5 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{item.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {title}
                          {item.category &&
                            item.category !== item.title &&
                            ` · ${item.category}`}
                          {item.recommended &&
                            !onPage.has(key) &&
                            ` · ${t("pageComposition.suggested", { defaultValue: "Suggested for this page" })}`}
                          {onPage.has(key) &&
                            ` · ${t("pageComposition.gallery.onPage", { defaultValue: "On this page" })}`}
                        </span>
                      </span>
                      {current ? (
                        <Check className="size-4 shrink-0 text-primary" />
                      ) : (
                        item.source === "saved" && (
                          <Bookmark className="size-4 shrink-0 text-muted-foreground" />
                        )
                      )}
                    </button>
                  )
                })
              )}
            </div>
          </div>
          {starters ? (
            <section className="space-y-3 bg-muted/30 p-5">
              <h3 className="font-semibold">
                {t("pageComposition.buildFromData", {
                  defaultValue: "Build from your data",
                })}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t("pageComposition.pickDisplay", {
                  defaultValue:
                    "Choose how to display your data, then select the fields and filters.",
                })}
              </p>
              {(["kpi", "chart", "table"] as const).map((kind) => {
                const Icon = families[kind].icon
                const description = {
                  kpi: t("pageComposition.makeMetric", {
                    defaultValue: "Show a count or total",
                  }),
                  chart: t("pageComposition.makeChart", {
                    defaultValue: "Compare groups in a chart",
                  }),
                  table: t("pageComposition.makeTable", {
                    defaultValue: "List records in a table",
                  }),
                }[kind]
                return (
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 rounded-(--control-radius) border bg-background px-(--panel-padding) py-(--item-padding) text-left font-medium hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
                    key={kind}
                    disabled={disabled}
                    onClick={() => onCreate(kind)}
                  >
                    <Icon className="size-5 shrink-0 text-primary" />
                    {description}
                  </button>
                )
              })}
            </section>
          ) : (
            selected && (
              <section
                aria-label={t("pageComposition.gallery.preview", {
                  defaultValue: "Widget preview",
                })}
                className="min-w-0 space-y-4 bg-muted/30 p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">
                    {t("pageComposition.gallery.preview", {
                      defaultValue: "Widget preview",
                    })}
                  </h3>
                  <PageWidgetWidthSelect
                    maxWidth={maxWidth}
                    value={selectedWidth}
                    onChange={setWidth}
                    disabled={!!alreadyPlaced}
                    label={t("pageComposition.gallery.width", {
                      defaultValue: "New widget width",
                    })}
                  />
                </div>
                <div className="grid grid-cols-12 gap-1" aria-hidden>
                  {Array.from({ length: 12 }, (_, i) => (
                    <span
                      key={i}
                      className={cn(
                        "h-1 rounded-full",
                        i < selectedWidth ? "bg-primary" : "bg-border",
                      )}
                    />
                  ))}
                </div>
                <div
                  inert
                  aria-hidden="true"
                  data-testid="library-preview"
                  className="max-w-full overflow-hidden [overflow-wrap:anywhere]"
                  style={{
                    width: `max(13rem, ${(selectedWidth / 12) * 100}%)`,
                  }}
                >
                  <PageCompositionWidgetBody item={selected} preview />
                </div>
                {selected.description && (
                  <p className="text-sm text-muted-foreground">
                    {selected.description}
                  </p>
                )}
                {alreadyPlaced && (
                  <p className="text-sm text-muted-foreground">
                    {t("pageComposition.gallery.alreadyAdded", {
                      defaultValue:
                        "This page widget is already on your page. Close the gallery to move or resize it.",
                    })}
                  </p>
                )}
              </section>
            )
          )}
        </ErpModalBody>
        <ErpModalFooter className="mx-0 mb-0 flex-wrap items-center justify-end gap-2 px-4 py-3 group-data-[layout=bounded]/dialog:flex-row">
          {onCreate && !starters && (
            <Button
              type="button"
              size="sm"
              className="mr-auto"
              variant="outline"
              onClick={() =>
                onCreate(
                  family === "chart" || family === "table" || family === "kpi"
                    ? family
                    : undefined,
                )
              }
              disabled={disabled}
            >
              <Plus />
              {t("pageComposition.gallery.create", {
                defaultValue: "Create new widget",
              })}
            </Button>
          )}
          {onPositionChange && (
            <Select
              value={atTop ? "top" : "end"}
              onValueChange={(next) => onPositionChange(next === "top")}
            >
              <SelectTrigger
                className="w-auto max-w-full gap-2 px-2 text-sm"
                aria-label={t("pageComposition.placement", { defaultValue: "Placement" })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="end">
                  {t("pageComposition.end", { defaultValue: "End of page" })}
                </SelectItem>
                <SelectItem value="top">
                  {t("pageComposition.top", { defaultValue: "Top of page" })}
                </SelectItem>
              </SelectContent>
            </Select>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t("common.cancel", { defaultValue: "Cancel" })}
          </Button>
          {!starters && (
            <Button
              type="button"
              size="sm"
              disabled={
                disabled ||
                !selected ||
                !!alreadyPlaced ||
                !!selected.unavailableReason
              }
              onClick={() => {
                if (selected) onAdd(selected, selectedWidth)
              }}
            >
              <Plus />
              {t("pageComposition.gallery.addToPage", {
                defaultValue: "Add to page",
              })}
            </Button>
          )}
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}
