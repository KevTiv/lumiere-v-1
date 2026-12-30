"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable"
import { useTranslation } from "@lumiere/i18n"
import { PERSONAL_PAGE_MAX_WIDGETS } from "@lumiere/presentation-core/personal-page-layout"
import {
  Check,
  Eye,
  Smartphone,
  Monitor,
  Pencil,
  Plus,
  RotateCw,
  ListRestart,
  RotateCcw,
} from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import { Button } from "../components/button"
import { useUnsavedChangesGuard } from "../forms/use-unsaved-changes-guard"
import { cn } from "../lib/utils"
import {
  createPageCompositionHistory,
  createPageWidgetPlacement,
  findBuiltinPagePlacement,
  includeRequiredPageWidgets,
  placePageWidget,
  remainingRowWidth,
  type PageInsertion,
  pageRows,
  movePageWidget,
  pageCompositionHistoryReducer,
  pageLayoutsEqual,
  pageWidgetKey,
  pageWidgetWidthClasses,
  type PageCompositionRequest,
  type PageCompositionValue,
  type PageWidgetCatalogItem,
  type PageWidgetPlacement,
  type PageWidgetWidth,
} from "../lib/page-composition"
import { PageCompositionInspector } from "./page-composition-inspector"
import type { ModuleDataState } from "../lib/module-data-state"
import { InsightLayoutContext } from "./module-insight-actions"
import { PageCompositionGallery } from "./page-composition-gallery"
import {
  PageCompositionSortableWidget,
  PageCompositionWidgetBody,
} from "./page-composition-widget"

// A grip sits off-center. Prefer the actual card under a pointer, with
// center-based sorting for the keyboard and gaps between cards.
const pageCollision: CollisionDetection = (args) => {
  const hovered = pointerWithin(args)
  return hovered.length ? hovered : closestCenter(args)
}

export interface PageCompositionEditAction {
  label: string
  onClick: () => void
  disabled: boolean
}

const PageCompositionEditActionContext = createContext<
  ((action: PageCompositionEditAction | null) => void) | null
>(null)

/**
 * Allows a page shell (such as ModuleView) to receive a descendant PageComposition's
 * edit action and surface it inside DashboardHeader's trailing `⋯` overflow menu.
 */
export const PageCompositionEditActionProvider =
  PageCompositionEditActionContext.Provider

/** Stateful registration pair for wiring PageComposition into DashboardHeader's `⋯` menu. */
export function usePageCompositionOverflowAction() {
  const [action, setAction] = useState<PageCompositionEditAction | null>(null)
  const onRegisterEditAction = useCallback(
    (next: PageCompositionEditAction | null) => {
      setAction((prev) => {
        if (prev === next) return prev
        if (
          prev &&
          next &&
          prev.label === next.label &&
          prev.disabled === next.disabled &&
          prev.onClick === next.onClick
        ) {
          return prev
        }
        return next
      })
    },
    [],
  )
  return {
    customizePageAction: action ?? undefined,
    onRegisterEditAction,
  }
}

export interface PageCompositionProps {
  value: PageCompositionValue
  defaultValue: readonly PageWidgetPlacement[]
  catalog: readonly PageWidgetCatalogItem[]
  savedCatalogState?: ModuleDataState
  revision?: string | null
  onSave: (
    value: PageCompositionValue,
    expectedRevision: string | null,
  ) => Promise<void>
  onCreateWidget?: (
    kind?: PageWidgetCatalogItem["kind"],
  ) => Promise<PageWidgetCatalogItem | null>
  onConfigureWidget?: (
    placement: PageWidgetPlacement,
    item: PageWidgetCatalogItem,
  ) => void | Promise<PageWidgetCatalogItem | null | void>
  onPreviewWidget?: (id: string | null) => void
  onDraftChange?: (value: PageCompositionValue) => void
  request?: PageCompositionRequest | null
  focusSavedWidgetId?: string
  focusSavedPlacementId?: string
  onAssistantWidgetPlaced?: (requestId: string, placement: PageWidgetPlacement) => void
  onRequestHandled?: (requestId: string) => void
  canEdit?: boolean
  isLoading?: boolean
  /** The module's unchanged dashboard, rendered while following its default layout. */
  children?: ReactNode
  actionTarget?: HTMLElement | null
  /** Optional host callback to surface the edit trigger inside DashboardHeader's `⋯` overflow menu. */
  onRegisterEditAction?: (
    action: PageCompositionEditAction | null,
  ) => void
  insights?: boolean
  scopeNote?: string
  className?: string
  testId?: string
}

/** A draft editor over the shared widget renderer. Its host owns data access and persistence. */
export function PageComposition({
  value,
  defaultValue,
  catalog,
  savedCatalogState,
  revision = null,
  onSave,
  onCreateWidget,
  onConfigureWidget,
  onPreviewWidget,
  onDraftChange,
  request,
  focusSavedWidgetId,
  focusSavedPlacementId,
  onAssistantWidgetPlaced,
  onRequestHandled,
  canEdit = true,
  isLoading = false,
  children,
  actionTarget,
  onRegisterEditAction,
  insights = false,
  scopeNote,
  className,
  testId = "page-composition",
}: PageCompositionProps) {
  const { t } = useTranslation()
  const dndId = useId()
  const [editing, setEditing] = useState(false)
  const [preview, setPreview] = useState(false)
  const [phone, setPhone] = useState(false)
  const [compact, setCompact] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>()
  const [history, dispatch] = useReducer(
    pageCompositionHistoryReducer,
    null,
    createPageCompositionHistory,
  )
  const [baseline, setBaseline] = useState<{
    value: PageCompositionValue
    revision: string | null
  }>({ value: null, revision: null })
  const [localCatalog, setLocalCatalog] = useState<
    readonly PageWidgetCatalogItem[]
  >([])
  const [gallery, setGallery] = useState<
    | (PageInsertion & {
        prompt?: string
        assistantRequestId?: string
      })
    | null
  >(null)
  const [operation, setOperation] = useState<
    "save" | "create" | "configure" | null
  >(null)
  const [error, setError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState("")
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = rootRef.current
    if (!node || !editing || typeof ResizeObserver === "undefined") return
    let wasNarrow = false
    const resize = () => {
      const narrow = node.clientWidth > 0 && node.clientWidth < 960
      if (narrow && !wasNarrow) setSelectedId(null)
      wasNarrow = narrow
      setCompact(narrow)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    resize()
    return () => observer.disconnect()
  }, [editing])
  const launcherRef = useRef<HTMLButtonElement>(null)
  const focusEditor = useRef(false)
  const restoreLauncher = useRef(false)
  useEffect(() => {
    if (editing && focusEditor.current) {
      focusEditor.current = false
      const editor = rootRef.current
      // A page can put its insights in a collapsed native disclosure. The header
      // launcher and assistant requests must reveal it before moving focus.
      for (
        let ancestor = editor?.parentElement;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
      }
      editor?.focus()
    } else if (!editing && restoreLauncher.current) {
      restoreLauncher.current = false
      launcherRef.current?.focus()
    }
  }, [editing])
  const pending = useRef(false)
  const mounted = useRef(true)
  const handledRequest = useRef<string | null>(null)
  const lastNotified = useRef<{
    value: PageCompositionValue
    callback: typeof onDraftChange
  } | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // A newly created widget is available immediately; subscribed catalog data wins once received.
  const items = useMemo(
    () =>
      Array.from(
        new Map(
          [...localCatalog, ...catalog].map((item) => [
            pageWidgetKey(item),
            item,
          ]),
        ).values(),
      ),
    [catalog, localCatalog],
  )
  const itemsByKey = useMemo(
    () => new Map(items.map((item) => [pageWidgetKey(item), item])),
    [items],
  )
  const visibleValue = editing ? history.present : value
  const widgets = useMemo(
    () =>
      includeRequiredPageWidgets(
        visibleValue ?? defaultValue,
        defaultValue,
        items,
      ),
    [visibleValue, defaultValue, items],
  )
  const atCapacity = widgets.length >= PERSONAL_PAGE_MAX_WIDGETS
  const capacityMessage = t("pageComposition.capacity", {
    defaultValue:
      "This page supports up to {{count}} widgets. Remove a widget before adding another.",
    count: PERSONAL_PAGE_MAX_WIDGETS,
  })
  const dirty = editing && !pageLayoutsEqual(history.present, baseline.value)
  const conflict =
    editing &&
    (revision !== baseline.revision || !pageLayoutsEqual(value, baseline.value))
  const busy = operation !== null
  const controlsDisabled = busy || !canEdit || conflict
  const guard = useUnsavedChangesGuard(dirty, busy)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  const reveal = useCallback(
    (id: string) => {
      setFocusRequest({ id })
      setSelectedId(compact ? null : id)
    },
    [compact],
  )

  const focusExisting = useCallback(
    (placement: PageWidgetPlacement, item: PageWidgetCatalogItem) => {
      reveal(placement.id)
      setGallery(null)
      setAnnouncement(
        t("pageComposition.alreadyAdded", {
          defaultValue:
            "{{title}} is already on this page. You can move or resize it in the editor.",
          title: item.title,
        }),
      )
    },
    [t, reveal],
  )

  useEffect(() => {
    if (!editing || !focusRequest || busy || !canEdit) return
    const placement = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[data-placement-id]") ??
        [],
    ).find((element) => element.dataset.placementId === focusRequest.id)
    const handle = placement?.querySelector<HTMLButtonElement>(
      "[data-page-composition-drag-handle]",
    )
    if (handle) handle.focus()
    else rootRef.current?.focus({ preventScroll: true })
  }, [busy, canEdit, editing, focusRequest])

  useEffect(() => {
    if (!onDraftChange) return
    if (
      lastNotified.current?.callback === onDraftChange &&
      pageLayoutsEqual(lastNotified.current.value, visibleValue)
    )
      return
    lastNotified.current = { value: visibleValue, callback: onDraftChange }
    onDraftChange(visibleValue)
  }, [onDraftChange, visibleValue])

  const startEditing = useCallback(() => {
    if (!canEdit || pending.current || isLoading) return false
    if (!editing) {
      focusEditor.current = true
      dispatch({ type: "start", value })
      setBaseline({ value, revision })
      setSelectedId(undefined)
      setEditing(true)
      setError(null)
      setFocusRequest(null)
    }
    setPreview(false)
    setPhone(false)
    return true
  }, [canEdit, editing, isLoading, revision, value])

  useEffect(() => {
    if (
      !request ||
      handledRequest.current === request.id ||
      conflict ||
      !startEditing()
    )
      return
    handledRequest.current = request.id
    if (request.kind === "add_widget") {
      const item = request.widgetKey
        ? itemsByKey.get(request.widgetKey)
        : undefined
      const existing = item
        ? findBuiltinPagePlacement(widgets, item)
        : undefined
      if (existing && item) {
        focusExisting(existing, item)
      } else if (atCapacity) {
        setAnnouncement(capacityMessage)
      } else if (item) {
        const placement = createPageWidgetPlacement(item)
        reveal(placement.id)
        dispatch({
          type: "change",
          value: [...widgets, placement],
        })
        setGallery(null)
        setAnnouncement(
          t("pageComposition.added", {
            defaultValue: "Added {{title}} to the page.",
            title: item.title,
          }),
        )
      } else {
        setGallery({ prompt: request.prompt, assistantRequestId: request.id })
      }
    }
    onRequestHandled?.(request.id)
  }, [
    atCapacity,
    capacityMessage,
    conflict,
    focusExisting,
    reveal,
    itemsByKey,
    onRequestHandled,
    request,
    startEditing,
    t,
    widgets,
  ])

  const change = (next: PageCompositionValue) => {
    if (controlsDisabled || pending.current) return
    dispatch({ type: "change", value: next })
    setError(null)
  }

  const add = (item: PageWidgetCatalogItem, width: PageWidgetWidth) => {
    if (controlsDisabled || pending.current || atCapacity) return
    const existing = findBuiltinPagePlacement(widgets, item)
    if (existing) {
      focusExisting(existing, item)
      return
    }
    const placement = { ...createPageWidgetPlacement(item), width }
    change(placePageWidget(widgets, placement, gallery))
    reveal(placement.id)
    setGallery(null)
    setAnnouncement(
      t("pageComposition.added", {
        defaultValue: "Added {{title}} to the page.",
        title: item.title,
      }),
    )
  }

  const move = (id: string, targetId: string) => {
    if (controlsDisabled || pending.current) return
    if (!compact) setSelectedId(id)
    const next = movePageWidget(widgets, id, targetId)
    change(next)
    const placement = next.find((widget) => widget.id === id)
    if (placement && next !== widgets) {
      setAnnouncement(
        t("pageComposition.moved", {
          defaultValue:
            "Moved {{title}} to position {{position}} of {{count}}.",
          title:
            itemsByKey.get(pageWidgetKey(placement))?.title ??
            placement.widgetId,
          position: next.indexOf(placement) + 1,
          count: next.length,
        }),
      )
    }
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) move(String(active.id), String(over.id))
  }

  const remember = (item: PageWidgetCatalogItem) =>
    setLocalCatalog((current) => [
      ...current.filter(
        (existing) => pageWidgetKey(existing) !== pageWidgetKey(item),
      ),
      item,
    ])

  const create = async (kind?: PageWidgetCatalogItem["kind"]) => {
    if (!onCreateWidget || controlsDisabled || pending.current || atCapacity)
      return
    const target = gallery
    const assistantRequestId = gallery?.assistantRequestId
    setGallery(null)
    pending.current = true
    setOperation("create")
    setError(null)
    try {
      const item = await onCreateWidget(kind)
      if (item && mounted.current) {
        const existing = findBuiltinPagePlacement(widgets, item)
        if (existing) {
          focusExisting(existing, item)
          return
        }
        remember(item)
        const placement = createPageWidgetPlacement(item, assistantRequestId ? `assistant-${assistantRequestId}` : undefined)
        if (assistantRequestId && item.source === "saved") onAssistantWidgetPlaced?.(assistantRequestId, placement)
        reveal(placement.id)
        dispatch({
          type: "change",
          value: placePageWidget(widgets, placement, target),
        })
        setAnnouncement(
          t("pageComposition.added", {
            defaultValue: "Added {{title}} to the page.",
            title: item.title,
          }),
        )
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error
            ? failure.message
            : t("pageComposition.createFailed", {
                defaultValue: "Could not create the widget. Please try again.",
              }),
        )
    } finally {
      pending.current = false
      if (mounted.current) setOperation(null)
    }
  }

  const configure = async (
    placement: PageWidgetPlacement,
    item: PageWidgetCatalogItem,
  ) => {
    if (!onConfigureWidget || controlsDisabled || pending.current) return
    pending.current = true
    setOperation("configure")
    setError(null)
    try {
      const replacement = await onConfigureWidget(placement, item)
      if (replacement && mounted.current) {
        const existing = findBuiltinPagePlacement(widgets, replacement)
        if (existing && existing.id !== placement.id) {
          focusExisting(existing, replacement)
          return
        }
        remember(replacement)
        dispatch({
          type: "change",
          value: widgets.map((widget) =>
            widget.id === placement.id
              ? {
                  ...widget,
                  source: replacement.source,
                  widgetId: replacement.widgetId,
                }
              : widget,
          ),
        })
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error
            ? failure.message
            : t("pageComposition.configureFailed", {
                defaultValue:
                  "Could not configure the widget. Please try again.",
              }),
        )
    } finally {
      pending.current = false
      if (mounted.current) setOperation(null)
    }
  }

  const cancel = () => {
    if (pending.current) return
    setEditing(false)
    setGallery(null)
    setError(null)
    setFocusRequest(null)
  }

  const save = async () => {
    if (!editing || controlsDisabled || pending.current) return
    if (!dirty) {
      cancel()
      return
    }
    pending.current = true
    setOperation("save")
    setError(null)
    try {
      await onSave(history.present, baseline.revision)
      if (mounted.current) {
        setEditing(false)
        setGallery(null)
        setFocusRequest(null)
        setAnnouncement(
          t("pageComposition.saved", { defaultValue: "Page layout saved." }),
        )
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error
            ? failure.message
            : t("pageComposition.saveFailed", {
                defaultValue:
                  "Could not save this page. Your changes are still here; please try again.",
              }),
        )
    } finally {
      pending.current = false
      if (mounted.current) setOperation(null)
    }
  }

  const rows = pageRows(widgets)
  const anchor = gallery?.afterId
    ? widgets.find((widget) => widget.id === gallery.afterId)
    : undefined
  const anchorRow = anchor && rows.find((row) => row.includes(anchor))
  const selected =
    editing && !preview && (!compact || (!gallery && !operation))
      ? selectedId === undefined && !compact
        ? widgets[0]
        : widgets.find((widget) => widget.id === selectedId)
      : undefined
  const selectedItem = selected && itemsByKey.get(pageWidgetKey(selected))
  const inspector = selected && (
    <PageCompositionInspector
      key={selected.id}
      widgets={widgets}
      placement={selected}
      item={selectedItem}
      compact={compact}
      disabled={controlsDisabled}
      canAdd={!atCapacity}
      scopeNote={scopeNote}
      onClose={() => setSelectedId(null)}
      onChange={(next, focusId) => {
        change(next)
        if (focusId) reveal(focusId)
      }}
      onMove={(target) => move(selected.id, target)}
      onAddBelow={() => setGallery({ afterId: selected.id })}
      onConfigure={
        onConfigureWidget &&
        selectedItem &&
        (selectedItem.configurable ?? selectedItem.source === "saved")
          ? () => {
              void configure(selected, selectedItem)
            }
          : undefined
      }
    />
  )

  const renderRows = (editable: boolean) => (
    <div
      data-testid={`${testId}-grid`}
      inert={(editing && !editable) || undefined}
      className={cn(
        "min-w-0",
        editable
          ? "space-y-10 px-2 py-5 pointer-coarse:space-y-14"
          : "space-y-(--section-gap)",
      )}
    >
      {rows.map((row) => {
        const available = remainingRowWidth(row)
        return (
          <div key={row[0]!.id} className="min-w-0">
            {row[0]?.section && (
              <h2
                className={cn(
                  "text-sm font-semibold [overflow-wrap:anywhere]",
                  editable ? "mb-6" : "mb-4",
                )}
              >
                {row[0].section}
              </h2>
            )}
            <div
              className={cn(
                "grid grid-cols-12 items-start gap-x-(--section-gap)",
                editable ? "gap-y-10 pointer-coarse:gap-y-14" : "gap-y-(--section-gap)",
              )}
            >
              {row.map((placement) => {
                const item = itemsByKey.get(pageWidgetKey(placement))
                const widgetTestId = `${testId}-widget-${placement.id}`
                return editable ? (
                  <PageCompositionSortableWidget
                    key={placement.id}
                    placement={placement}
                    item={item}
                    disabled={controlsDisabled}
                    isLoading={isLoading}
                    testId={widgetTestId}
                    selected={selected?.id === placement.id}
                    onSelect={() => setSelectedId(placement.id)}
                    onResize={(width) => {
                      change(
                        widgets.map((widget) =>
                          widget.id === placement.id
                            ? { ...widget, width }
                            : widget,
                        ),
                      )
                      setSelectedId(placement.id)
                    }}
                    onAddBelow={() => setGallery({ afterId: placement.id })}
                    canAdd={!atCapacity}
                  />
                ) : (
                  <div
                    key={placement.id}
                    className={cn(
                      "grid min-w-0 grid-cols-1 [overflow-wrap:anywhere]",
                      pageWidgetWidthClasses[placement.width],
                    )}
                    style={{ minHeight: placement.minHeight }}
                    data-placement-id={placement.id}
                    data-builtin-widget-id={placement.source === "builtin" ? placement.widgetId : undefined}
                    data-saved-widget-id={placement.source === "saved" ? placement.widgetId : undefined}
                    tabIndex={placement.source === "builtin" || focusPlacement?.id === placement.id ? -1 : undefined}
                  >
                    <PageCompositionWidgetBody
                      item={item}
                      isLoading={isLoading}
                      testId={widgetTestId}
                    />
                  </div>
                )
              })}
              {editable && available && !atCapacity && (
                <div
                  className={cn(
                    "hidden min-w-0 items-center justify-center self-stretch @min-[52rem]/canvas:flex",
                    pageWidgetWidthClasses[available],
                  )}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-primary"
                    disabled={controlsDisabled}
                    onClick={() =>
                      setGallery({ afterId: row.at(-1)!.id, beside: true })
                    }
                  >
                    <Plus />
                    {t("pageComposition.beside", {
                      defaultValue: "Add beside",
                    })}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )

  const contextRegisterEditAction = useContext(PageCompositionEditActionContext)
  const registerEditAction =
    onRegisterEditAction ?? contextRegisterEditAction ?? undefined
  const editLabel = insights
    ? t("pageComposition.editInsights", { defaultValue: "Customize insights" })
    : t("pageComposition.edit", { defaultValue: "Edit page" })
  const openEditor = useCallback(() => {
    if (startEditing()) {
      restoreLauncher.current = true
    }
  }, [startEditing])
  useEffect(() => {
    if (!registerEditAction) return
    if (canEdit && !editing) {
      registerEditAction({
        label: editLabel,
        onClick: openEditor,
        disabled: isLoading,
      })
    } else {
      registerEditAction(null)
    }
    return () => registerEditAction(null)
  }, [canEdit, editLabel, editing, isLoading, registerEditAction, openEditor])
  // When mounted inside a DashboardHeader slot, render as a quiet icon-only button
  // placed at the far right after the primary CTA so "Edit page" never competes visually.
  const launcher =
    canEdit && !editing && !registerEditAction ? (
      <Button
        ref={launcherRef}
        type="button"
        variant={actionTarget ? "ghost" : "outline"}
        size={actionTarget ? "icon-sm" : "sm"}
        className={actionTarget ? "text-muted-foreground hover:text-foreground" : undefined}
        disabled={isLoading}
        title={editLabel}
        aria-label={editLabel}
        onClick={openEditor}
      >
        <Pencil aria-hidden="true" />
        {actionTarget ? null : editLabel}
      </Button>
    ) : null
  const focusPlacement = focusSavedWidgetId
    ? widgets.find(widget => widget.source === "saved" && widget.widgetId === focusSavedWidgetId
      && (!focusSavedPlacementId || widget.id === focusSavedPlacementId))
    : undefined
  const focusWidgetItem = focusPlacement ? itemsByKey.get(pageWidgetKey(focusPlacement)) : undefined
  const lastFocusedWidget = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!focusSavedWidgetId) {
      lastFocusedWidget.current = undefined
      return
    }
    if (editing || isLoading || !focusPlacement || !focusWidgetItem?.widget
      || focusWidgetItem.unavailableReason || lastFocusedWidget.current === focusPlacement.id) return
    const target = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-saved-widget-id]") ?? [])
      .find(element => element.dataset.placementId === focusPlacement.id)
    if (!target) return
    for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
    }
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: "nearest" })
    lastFocusedWidget.current = focusPlacement.id
  }, [editing, focusPlacement, focusSavedWidgetId, focusWidgetItem, isLoading])
  const focusedWidgetUnavailable = focusSavedWidgetId && !editing && !isLoading
    && (!focusPlacement || !focusWidgetItem?.widget || !!focusWidgetItem.unavailableReason)
  const headerAction =
    actionTarget && launcher ? createPortal(launcher, actionTarget) : null
  if (
    insights &&
    !editing &&
    widgets.length === 0 &&
    !focusSavedWidgetId &&
    (actionTarget !== undefined || registerEditAction !== undefined)
  ) {
    return (
      <>
        {headerAction}
        <span role="status" className="sr-only">
          {announcement}
        </span>
      </>
    )
  }
  const showScopeNote =
    scopeNote &&
    (editing || widgets.some((widget) => widget.source === "saved"))

  const page = (
    <div
      ref={rootRef}
      className={cn("min-w-0 space-y-(--section-gap)", className)}
      data-testid={testId}
      data-editing={editing || undefined}
      tabIndex={editing ? -1 : undefined}
      onKeyDown={
        editing
          ? (event) => {
              if (
                event.defaultPrevented ||
                controlsDisabled ||
                preview ||
                gallery ||
                operation ||
                !(event.ctrlKey || event.metaKey) ||
                event.altKey ||
                event.key.toLowerCase() !== "z" ||
                (event.target instanceof HTMLElement &&
                  event.target.closest(
                    "input,textarea,select,[contenteditable=true]",
                  ))
              )
                return
              event.preventDefault()
              // Undo can rebuild a row or remove the focused widget. Keep the
              // keyboard inside this editor so the next shortcut still works.
              const id =
                event.target instanceof HTMLElement &&
                event.target.closest<HTMLElement>("[data-placement-id]")
                  ?.dataset.placementId
              if (id) setFocusRequest({ id })
              dispatch({ type: event.shiftKey ? "redo" : "undo" })
            }
          : undefined
      }
      role={insights ? "region" : undefined}
      aria-label={
        insights
          ? t("pageComposition.insights", { defaultValue: "Page insights" })
          : undefined
      }
    >
      {headerAction}
      {focusedWidgetUnavailable && <p role="status" className="text-sm text-muted-foreground">
        {t("pageComposition.unavailable.description")}
      </p>}
      {insights ? (
        <h2 className="text-base font-semibold">
          {t("pageComposition.insights", { defaultValue: "Page insights" })}
        </h2>
      ) : null}
      {showScopeNote && (!editing || preview) ? (
        <p className="text-sm text-muted-foreground">{scopeNote}</p>
      ) : null}
      {editing || (launcher && actionTarget === undefined) ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-3",
            editing &&
              "sticky top-0 z-30 gap-2 rounded-(--panel-radius) border bg-background p-2 shadow-sm",
          )}
        >
          {editing ? (
            <>
              {preview ? (
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPreview(false)}
                  >
                    <Pencil />
                    {t("pageComposition.backToEdit", {
                      defaultValue: "Back to editing",
                    })}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={!phone ? "secondary" : "ghost"}
                    aria-pressed={!phone}
                    aria-label={t("pageComposition.actual", {
                      defaultValue: "Page width",
                    })}
                    onClick={() => setPhone(false)}
                  >
                    <Monitor />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={phone ? "secondary" : "ghost"}
                    aria-pressed={phone}
                    aria-label={t("pageComposition.phone", {
                      defaultValue: "Phone width",
                    })}
                    onClick={() => setPhone(true)}
                  >
                    <Smartphone />
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setGallery({})}
                    disabled={controlsDisabled || atCapacity}
                  >
                    <Plus aria-hidden="true" />
                    {t("pageComposition.add", { defaultValue: "Add widget" })}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("pageComposition.undo", {
                      defaultValue: "Undo",
                    })}
                    title={t("pageComposition.undo", { defaultValue: "Undo" })}
                    disabled={controlsDisabled || history.past.length === 0}
                    onClick={() => dispatch({ type: "undo" })}
                  >
                    <RotateCcw aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("pageComposition.redo", {
                      defaultValue: "Redo",
                    })}
                    title={t("pageComposition.redo", { defaultValue: "Redo" })}
                    disabled={controlsDisabled || history.future.length === 0}
                    onClick={() => dispatch({ type: "redo" })}
                  >
                    <RotateCw aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t("pageComposition.reset", {
                      defaultValue: "Reset to default",
                    })}
                    title={t("pageComposition.reset", {
                      defaultValue: "Reset to default",
                    })}
                    className="pointer-coarse:min-w-11"
                    disabled={controlsDisabled || history.present === null}
                    onClick={() => change(null)}
                  >
                    <ListRestart aria-hidden="true" />
                    <span className="hidden xl:inline">
                      {t("pageComposition.reset", {
                        defaultValue: "Reset to default",
                      })}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="pointer-coarse:min-w-11"
                    title={t("pageComposition.preview", {
                      defaultValue: "Preview",
                    })}
                    disabled={busy}
                    onClick={() => {
                      setPreview(true)
                      setPhone(false)
                    }}
                  >
                    <Eye />
                    <span className="sr-only sm:not-sr-only">
                      {t("pageComposition.preview", {
                        defaultValue: "Preview",
                      })}
                    </span>
                  </Button>
                </div>
              )}
              {dirty && (
                <span className="mx-1 text-xs text-muted-foreground">
                  {t("pageComposition.unsaved", {
                    defaultValue: "Unsaved changes",
                  })}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={cancel}
                >
                  {t("common.cancel", { defaultValue: "Cancel" })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={controlsDisabled}
                  onClick={() => void save()}
                >
                  {operation === "save" ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <Check aria-hidden="true" />
                  )}
                  {operation === "save"
                    ? t("pageComposition.saving", { defaultValue: "Saving…" })
                    : t("pageComposition.done", { defaultValue: "Done" })}
                </Button>
              </div>
            </>
          ) : (
            <div className="ml-auto">{launcher}</div>
          )}
        </div>
      ) : null}
      {editing && !preview && !selected && widgets.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("pageComposition.selectHint", {
            defaultValue:
              "Select a widget to change its size, position or section.",
          })}
        </p>
      )}
      {conflict ? (
        <p
          role="alert"
          className="rounded-(--panel-radius) border border-warning/35 bg-warning/8 px-(--panel-padding) py-(--item-padding) text-sm"
        >
          {t("pageComposition.conflict", {
            defaultValue:
              "This page changed while you were editing. Cancel and reopen the editor to start from the latest layout.",
          })}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-(--panel-padding) py-(--item-padding) text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
      {editing && atCapacity ? (
        <p
          role="status"
          className="rounded-(--panel-radius) border bg-muted/20 px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground"
        >
          {capacityMessage}
        </p>
      ) : null}
      {operation === "create" || operation === "configure" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("pageComposition.waitingForWidget", {
            defaultValue:
              "Finish configuring the widget to return to your page.",
          })}
        </p>
      ) : null}
      {!editing && visibleValue === null && children !== undefined ? (
        children
      ) : preview &&
        editing &&
        visibleValue === null &&
        children !== undefined &&
        !phone ? (
        <div inert>{children}</div>
      ) : widgets.length > 0 ? (
        <div
          className={cn(
            "grid min-w-0 grid-cols-1 items-start gap-6",
            inspector && !compact && "grid-cols-[minmax(0,1fr)_18rem]",
          )}
        >
          <div
            className={cn(
              "@container/canvas min-w-0",
              preview && phone && "mx-auto w-full max-w-[390px]",
            )}
          >
            {editing && !preview ? (
              <DndContext
                id={dndId}
                sensors={sensors}
                collisionDetection={pageCollision}
                onDragEnd={onDragEnd}
              >
                <SortableContext
                  items={widgets.map((widget) => widget.id)}
                  strategy={rectSortingStrategy}
                >
                  {renderRows(true)}
                </SortableContext>
              </DndContext>
            ) : (
              renderRows(false)
            )}
          </div>
          {inspector}
        </div>
      ) : editing && !preview ? (
        <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-(--panel-radius) border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">
            {t("pageComposition.empty", {
              defaultValue:
                "Add widgets to bring the metrics you need into this page.",
            })}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={controlsDisabled}
            onClick={() => setGallery({})}
          >
            <Plus aria-hidden="true" />
            {t("pageComposition.addFirst", {
              defaultValue: "Add your first widget",
            })}
          </Button>
        </div>
      ) : null}
      {gallery ? (
        <PageCompositionGallery
          catalog={items}
          onPreviewWidget={onPreviewWidget}
          maxWidth={
            gallery.beside && anchorRow
              ? remainingRowWidth(anchorRow)
              : undefined
          }
          atTop={gallery.top}
          onPositionChange={
            anchor || !widgets.length
              ? undefined
              : (top) => setGallery({ ...gallery, top })
          }
          anchorTitle={
            anchor ? itemsByKey.get(pageWidgetKey(anchor))?.title : undefined
          }
          savedCatalogState={savedCatalogState}
          placements={widgets}
          prompt={gallery.prompt}
          disabled={controlsDisabled || atCapacity}
          onClose={() => setGallery(null)}
          onAdd={add}
          onCreate={
            onCreateWidget
              ? (kind) => {
                  void create(kind)
                }
              : undefined
          }
        />
      ) : null}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {guard}
    </div>
  )
  return (
    <InsightLayoutContext.Provider value={editing || isLoading ? null : rootRef}>
      {page}
    </InsightLayoutContext.Provider>
  )
}
