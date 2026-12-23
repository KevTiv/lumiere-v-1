import type { PersonalPageWidgetPlacement } from "@lumiere/presentation-core/personal-page-layout"
import type { ReactNode } from "react"
import type {
  DashboardSection,
  DashboardWidget,
  GridWidth,
} from "./dashboard-types"
import type { ReportExportSourceProvenance } from "./report-export-provenance"

/** A page owns placement; the referenced widget continues to own its data binding. */
export type PageWidgetPlacement = PersonalPageWidgetPlacement
export type PageWidgetWidth = PageWidgetPlacement["width"]
export const PAGE_WIDGET_WIDTHS = [
  3, 4, 6, 8, 9, 12,
] as const satisfies readonly PageWidgetWidth[]

export interface PageWidgetCatalogItem {
  source: PageWidgetPlacement["source"]
  widgetId: string
  title: string
  description?: string
  category?: string
  recommended?: boolean
  kind?: "chart" | "kpi" | "table"
  timeField?: string
  filterCount?: number
  defaultWidth?: PageWidgetWidth
  widget?: DashboardWidget
  unavailableReason?: string
  configurable?: boolean
  /** Native work remains available when older layouts contain only added widgets. */
  required?: boolean
  exportProvenance?: ReportExportSourceProvenance
}

/** Null follows the module template; an empty array is an intentionally empty page. */
export type PageCompositionValue = readonly PageWidgetPlacement[] | null

export interface PageCompositionRequest {
  id: string
  kind: "edit_page" | "add_widget"
  widgetKey?: string
  prompt?: string
}

export function pageWidgetKey(
  widget: Pick<PageWidgetPlacement, "source" | "widgetId">,
): string {
  return `${widget.source}:${widget.widgetId}`
}

export function findBuiltinPagePlacement(
  placements: readonly PageWidgetPlacement[],
  item: Pick<PageWidgetPlacement, "source" | "widgetId">,
): PageWidgetPlacement | undefined {
  return item.source === "builtin"
    ? placements.find(
        (placement) =>
          placement.source === "builtin" &&
          placement.widgetId === item.widgetId,
      )
    : undefined
}

export const pageWidgetWidthClasses: Record<PageWidgetWidth, string> = {
  3: "col-span-12 @min-[34rem]/canvas:col-span-6 @min-[52rem]/canvas:col-span-3",
  4: "col-span-12 @min-[34rem]/canvas:col-span-6 @min-[43rem]/canvas:col-span-4",
  6: "col-span-12 @min-[34rem]/canvas:col-span-6",
  8: "col-span-12 @min-[43rem]/canvas:col-span-8",
  9: "col-span-12 @min-[52rem]/canvas:col-span-9",
  12: "col-span-12",
}

const widths: Record<GridWidth, PageWidgetWidth> = {
  "1/4": 3,
  "1/3": 4,
  "1/2": 6,
  "2/3": 8,
  full: 12,
}

function PageContent({ data }: { data: unknown }): ReactNode {
  return data as ReactNode
}

/** Register trusted existing page content without duplicating its own heading or controls. */
export function createPageContentSection({
  id,
  title,
  hideTitle,
  content,
  kind,
  shortcut,
  onShortcut,
  width = "full",
}: {
  id: string
  title: string
  hideTitle?: boolean
  content: ReactNode
  kind?: PageWidgetCatalogItem["kind"]
  shortcut?: string
  onShortcut?: () => void
  width?: GridWidth
}): DashboardSection {
  return {
    id: `${id}-section`,
    title,
    hideTitle,
    ...(shortcut ? { shortcut, onShortcut } : {}),
    widgets: [
      {
        id,
        type: "custom",
        title: "",
        useCard: false,
        width,
        libraryKind: kind,
        component: PageContent,
        data: content,
      },
    ],
  }
}

export function createBuiltinWidgetCatalog(
  sections: readonly DashboardSection[],
): PageWidgetCatalogItem[] {
  const catalog = new Map<string, PageWidgetCatalogItem>()
  for (const section of sections) {
    for (const widget of section.widgets) {
      catalog.set(widget.id, {
        source: "builtin",
        widgetId: widget.id,
        title: widget.title || section.title || widget.id,
        category: section.title,
        kind: widget.type === "custom" ? widget.libraryKind : undefined,
        defaultWidth: widths[widget.width],
        widget,
      })
    }
  }
  return Array.from(catalog.values())
}

export function createDefaultPageLayout(
  sections: readonly DashboardSection[],
): PageWidgetPlacement[] {
  return sections.flatMap((section) =>
    section.widgets.map((widget, index) => ({
      // Many native hosts register each individual control as its own section.
      // Keep dashboard group labels without duplicating those controls' titles.
      ...(index === 0 &&
      sections.length > 1 &&
      section.title?.trim() &&
      (section.widgets.length > 1 || widget.type !== "custom") &&
      section.title !== widget.title
        ? {
            section: Array.from(section.title.replace(/\p{Cc}/gu, " ").trim())
              .slice(0, 80)
              .join(""),
          }
        : {}),
      id: `builtin:${section.id}:${widget.id}`,
      source: "builtin" as const,
      widgetId: widget.id,
      width: widths[widget.width],
    })),
  )
}

export function createPageWidgetPlacement(
  item: PageWidgetCatalogItem,
  id: string = crypto.randomUUID(),
): PageWidgetPlacement {
  return {
    id,
    source: item.source,
    widgetId: item.widgetId,
    width: defaultPageWidgetWidth(item),
  }
}

export function defaultPageWidgetWidth(
  item: PageWidgetCatalogItem,
): PageWidgetWidth {
  return item.defaultWidth ?? (item.widget ? widths[item.widget.width] : 6)
}

export function pageLayoutsEqual(
  a: PageCompositionValue,
  b: PageCompositionValue,
): boolean {
  if (a === b) return true
  if (a === null || b === null || a.length !== b.length) return false
  return a.every((item, index) => {
    const other = b[index]
    return (
      other !== undefined &&
      item.id === other.id &&
      item.source === other.source &&
      item.widgetId === other.widgetId &&
      item.width === other.width &&
      item.section === other.section &&
      item.startRow === other.startRow &&
      item.minHeight === other.minHeight
    )
  })
}

export function movePageWidget(
  widgets: readonly PageWidgetPlacement[],
  id: string,
  targetId: string,
): readonly PageWidgetPlacement[] {
  const from = widgets.findIndex((widget) => widget.id === id)
  const to = widgets.findIndex((widget) => widget.id === targetId)
  if (from < 0 || to < 0 || from === to) return widgets
  const result = [...widgets]
  const [moved] = result.splice(from, 1)
  if (!moved) return widgets
  result.splice(to, 0, moved)
  // Reorder content within the existing row and section boundaries. Moving the
  // leading widget must not drag its heading across unrelated widgets.
  return result.map((widget, index) => {
    const slot = widgets[index]!
    if (slot === widget) return widget
    return withBoundary(widget, slot)
  })
}

/** Preserve saved order and IDs while restoring newly registered native work. */
export function includeRequiredPageWidgets(
  widgets: readonly PageWidgetPlacement[],
  defaults: readonly PageWidgetPlacement[],
  catalog: readonly PageWidgetCatalogItem[],
): readonly PageWidgetPlacement[] {
  const present = new Set(widgets.map(pageWidgetKey))
  const required = new Set(
    catalog.filter((item) => item.required).map(pageWidgetKey),
  )
  const missing = defaults.filter(
    (widget) =>
      required.has(pageWidgetKey(widget)) &&
      !present.has(pageWidgetKey(widget)),
  )
  return missing.length ? [...missing, ...widgets] : widgets
}

export function insertPageWidget(
  widgets: readonly PageWidgetPlacement[],
  placement: PageWidgetPlacement,
  afterId?: string,
): readonly PageWidgetPlacement[] {
  const index = afterId
    ? widgets.findIndex((widget) => widget.id === afterId)
    : -1
  const next = [...widgets]
  next.splice(index < 0 ? next.length : index + 1, 0, placement)
  return next
}

export interface PageCompositionHistory {
  past: readonly PageCompositionValue[]
  present: PageCompositionValue
  future: readonly PageCompositionValue[]
}

export type PageCompositionHistoryAction =
  | { type: "start"; value: PageCompositionValue }
  | { type: "change"; value: PageCompositionValue }
  | { type: "undo" }
  | { type: "redo" }

export function createPageCompositionHistory(
  value: PageCompositionValue,
): PageCompositionHistory {
  return { past: [], present: value, future: [] }
}

/** Keep a bounded draft history; saving remains the adapter's responsibility. */
export function pageCompositionHistoryReducer(
  state: PageCompositionHistory,
  action: PageCompositionHistoryAction,
): PageCompositionHistory {
  switch (action.type) {
    case "start":
      return createPageCompositionHistory(action.value)
    case "change":
      return pageLayoutsEqual(state.present, action.value)
        ? state
        : {
            past: [...state.past, state.present].slice(-50),
            present: action.value,
            future: [],
          }
    case "undo": {
      if (state.past.length === 0) return state
      const present = state.past[state.past.length - 1] ?? null
      return {
        past: state.past.slice(0, -1),
        present,
        future: [state.present, ...state.future],
      }
    }
    case "redo": {
      if (state.future.length === 0) return state
      const present = state.future[0] ?? null
      return {
        past: [...state.past, state.present],
        present,
        future: state.future.slice(1),
      }
    }
  }
}

function withBoundary(
  widget: PageWidgetPlacement,
  slot?: PageWidgetPlacement,
): PageWidgetPlacement {
  const next = { ...widget }
  delete next.section
  delete next.startRow
  if (slot?.section) next.section = slot.section
  if (slot?.startRow) next.startRow = true
  return next
}

export function removePageWidget(
  widgets: readonly PageWidgetPlacement[],
  id: string,
) {
  const index = widgets.findIndex((widget) => widget.id === id)
  if (index < 0) return widgets
  const next = [...widgets]
  const [removed] = next.splice(index, 1)
  const sibling = next[index]
  if (
    sibling &&
    !sibling.section &&
    removed &&
    (removed.section || removed.startRow)
  ) {
    next[index] = withBoundary(sibling, removed)
  }
  return next
}

export function pageRows(widgets: readonly PageWidgetPlacement[]) {
  const rows: PageWidgetPlacement[][] = []
  let used = 0
  for (const widget of widgets) {
    if (
      !rows.length ||
      widget.section ||
      widget.startRow ||
      used + widget.width > 12
    ) {
      rows.push([])
      used = 0
    }
    rows[rows.length - 1]!.push(widget)
    used += widget.width
  }
  return rows
}

/** Insert after the whole logical row, even when the new widget could fit beside it. */
export function insertBelowRow(
  widgets: readonly PageWidgetPlacement[],
  placement: PageWidgetPlacement,
  anchor?: string,
) {
  const row =
    anchor &&
    pageRows(widgets).find((row) => row.some((widget) => widget.id === anchor))
  if (!row) return insertPageWidget(widgets, placement)
  const last = row[row.length - 1]!
  const next = [
    ...insertPageWidget(widgets, { ...placement, startRow: true }, last.id),
  ]
  const after = widgets.indexOf(last) + 2
  const following = next[after]
  if (following && !following.section)
    next[after] = { ...following, startRow: true }
  return next
}

export function duplicatePageWidget(
  widgets: readonly PageWidgetPlacement[],
  widget: PageWidgetPlacement,
) {
  if (widget.source !== "saved") return widgets
  return insertPageWidget(
    widgets,
    { ...withBoundary(widget), id: crypto.randomUUID() },
    widget.id,
  )
}

export function pageSections(widgets: readonly PageWidgetPlacement[]) {
  const sections: PageWidgetPlacement[][] = []
  for (const widget of widgets) {
    if (!sections.length || widget.section) sections.push([])
    sections[sections.length - 1]!.push(widget)
  }
  return sections
}

export function movePageSection(
  widgets: readonly PageWidgetPlacement[],
  id: string,
  direction: -1 | 1,
) {
  const sections = pageSections(widgets)
  const index = sections.findIndex((group) => group[0]?.id === id)
  const group = sections[index]
  const other = sections[index + direction]
  // An untitled preamble belongs at the top, outside the named sections.
  if (!group?.[0]?.section || !other?.[0]?.section) return widgets
  sections[index] = other
  sections[index + direction] = group
  return sections.flat()
}

export function snapPageWidth(span: number): PageWidgetWidth {
  return PAGE_WIDGET_WIDTHS.reduce((best, width) =>
    Math.abs(width - span) < Math.abs(best - span) ? width : best,
  )
}

export function widgetFamily(item: PageWidgetCatalogItem) {
  if (item.kind) return item.kind
  switch (item.widget?.type) {
    case "kpi":
    case "stat-cards":
    case "metrics":
    case "account-balance":
    case "countdown":
      return "kpi"
    case "table":
    case "tabbed-table":
    case "overdue-invoices":
      return "table"
    case "custom":
    case "quick-actions":
    case "diagnostic":
    case undefined:
      return "block"
    default:
      return "chart"
  }
}

export function remainingRowWidth(row: readonly PageWidgetPlacement[]) {
  const available = 12 - row.reduce((sum, item) => sum + item.width, 0)
  return PAGE_WIDGET_WIDTHS.filter((width) => width <= available).at(-1)
}

export interface PageInsertion {
  afterId?: string
  beside?: boolean
  top?: boolean
}

export function placePageWidget(
  widgets: readonly PageWidgetPlacement[],
  placement: PageWidgetPlacement,
  target?: PageInsertion | null,
) {
  if (target?.top && widgets.length) {
    const [first, ...others] = widgets
    return [placement, { ...first!, startRow: true }, ...others]
  }
  if (target?.beside) {
    const row = pageRows(widgets).find((group) =>
      group.some((item) => item.id === target.afterId),
    )
    const available = row && remainingRowWidth(row)
    if (row && available) {
      const width = placement.width <= available ? placement.width : available
      return insertPageWidget(widgets, { ...placement, width }, row.at(-1)!.id)
    }
  }
  return insertBelowRow(widgets, placement, target?.afterId)
}
