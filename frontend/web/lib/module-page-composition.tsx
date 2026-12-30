"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListViewStoreContext } from "@lumiere/ui/lib/list-view-sync";
import { listViewStore } from "./list-view-store";
import { useErpSession } from "@lumiere/erp-session";
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company";
import { stdbQueryKey } from "@lumiere/query-hooks/hooks/stdb";
import { fetchQueryList } from "@lumiere/query-hooks/http";
import {
  parseAssistantActionId,
  type AssistantPageCatalog,
} from "@lumiere/query-hooks/assistant-actions";
import {
  isPersonalPageModule,
  type PersonalPageLayoutResponse,
} from "@lumiere/presentation-core/personal-page-layout";
import { dashboardRecordIdInCompany } from "./dashboard-record-scope";
import {
  parseHistoryPeriod,
  resolveHistoryPeriod,
} from "@lumiere/erp-shared/history-period";
import { useSearchParams } from "next/navigation";
import { useTranslation } from "@lumiere/i18n";
import { toast } from "sonner";
import { moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state";
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice";
import { assistantAllows, assistantPagePermissions } from "./assistant-permissions";
import { useRBAC } from "@lumiere/ui/lib/rbac-context";
import { Button } from "@lumiere/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@lumiere/ui/components/sheet";
import { PageComposition } from "@lumiere/ui/pages/page-composition";
import {
  PageCompositionHostProvider,
  type PageCompositionMountProps,
} from "@lumiere/ui/pages/page-composition-host";
import {
  createBuiltinWidgetCatalog,
  createDefaultPageLayout,
  pageWidgetKey,
  type PageCompositionValue,
  type PageWidgetCatalogItem,
  type PageWidgetPlacement,
} from "@lumiere/ui/lib/page-composition";
import { resolveStoredDashboard } from "@lumiere/ui/lib/stored-dashboard-resolver";
import type { CustomWidget } from "@lumiere/ui/lib/dashboard-types";
import {
  QueryBuilder,
  type QueryBuilderStatus,
} from "@/app/(modules)/reports/query-builder";
import {
  queryBuilderDraftFromWidget,
  type QueryBuilderDraft,
} from "@/app/(modules)/reports/query-builder-definition";
import { useShopSalesFilters } from "../hooks/use-shop-sales-filters";
import { useDashboardDrill } from "../hooks/use-dashboard-drill";
import { useStoredDashboardDataSources } from "@/hooks/use-stored-dashboard-data-sources";
import { usesSalesCustomDimension } from "./sale-order-custom-fields";
import { assistantHistoryScope } from "./assistant-history";
import {
  assistantWidgetReceiptQueryKey,
  saveAssistantWidgetReceipt,
  type AssistantWidgetReceipt,
} from "./assistant-widget-receipts";
import {
  fetchModulePageLayout,
  modulePageQueryKey,
  saveModulePageLayout,
  ModulePageLayoutError,
  type ModulePageScope,
} from "./module-page-layout";

export interface AssistantPageRequest {
  requestId: string;
  scopeKey: string;
  moduleId: string;
  pageId?: string;
  kind: "edit_page" | "add_widget";
  widgetKey?: string;
  prompt?: string;
  origin?: { sessionKey: string; messageId: string };
  onPresentationOutcome?: (status: AssistantPagePresentationOutcome) => void;
}

type AssistantPagePresentationOutcome = "editor_opened" | "unavailable" | "scope_changed";

interface RegisteredPage extends AssistantPageCatalog {
  owner: string;
  scopeKey: string;
}

interface CompositionEnvironment {
  scopeKey: string | null;
  pending: (AssistantPageRequest & { expiresAt: number }) | null;
  page: AssistantPageCatalog | null;
  requestPage: (
    request: AssistantPageRequest,
  ) => "pending" | "busy" | "scope_changed";
  settle: (requestId: string, status: AssistantPagePresentationOutcome) => void;
  register: (page: RegisteredPage) => () => void;
  isCurrent: (scope: string) => boolean;
}

const CompositionContext = createContext<CompositionEnvironment | null>(null);

export function useModulePageComposition() {
  return useContext(CompositionContext);
}

export function ModulePageCompositionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { identity, organizationId } = useErpSession();
  const companyId = useOperatingCompanyId(organizationId);
  const scopeKey = assistantHistoryScope(identity, organizationId, companyId);
  const listStore = useMemo(
    () => scopeKey && identity && organizationId && companyId
      ? listViewStore(scopeKey, identity, String(organizationId), String(companyId))
      : null,
    [scopeKey, identity, organizationId, companyId],
  );
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const [pending, setPending] =
    useState<CompositionEnvironment["pending"]>(null);
  const pendingRef = useRef<CompositionEnvironment["pending"]>(null);
  const [page, setPage] = useState<RegisteredPage | null>(null);
  const isCurrent = useCallback(
    (scope: string) => currentScope.current === scope,
    [],
  );
  const register = useCallback((next: RegisteredPage) => {
    if (next.scopeKey !== currentScope.current) return () => {};
    setPage((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
    );
    return () => {
      setPage((previous) => (previous?.owner === next.owner ? null : previous));
    };
  }, []);
  const settle = useCallback((requestId: string, status: AssistantPagePresentationOutcome) => {
    const request = pendingRef.current;
    if (request?.requestId !== requestId || request.scopeKey !== currentScope.current) return;
    pendingRef.current = null;
    setPending(null);
    request.onPresentationOutcome?.(status);
  }, []);
  const requestPage = useCallback((request: AssistantPageRequest) => {
    if (
      !currentScope.current ||
      request.scopeKey !== currentScope.current ||
      !isPersonalPageModule(request.moduleId)
    )
      return "scope_changed" as const;
    if (
      pendingRef.current?.scopeKey === currentScope.current &&
      pendingRef.current.expiresAt > Date.now()
    )
      return "busy" as const;
    const previous = pendingRef.current;
    previous?.onPresentationOutcome?.(previous.scopeKey === currentScope.current ? "unavailable" : "scope_changed");
    const next = { ...request, expiresAt: Date.now() + 15_000 };
    pendingRef.current = next;
    setPending(next);
    return "pending" as const;
  }, []);
  useEffect(() => {
    const request = pendingRef.current;
    if (request && request.scopeKey !== scopeKey) {
      pendingRef.current = null;
      request.onPresentationOutcome?.("scope_changed");
    }
    setPending((previous) =>
      previous?.scopeKey === scopeKey ? previous : null,
    );
    setPage((previous) => (previous?.scopeKey === scopeKey ? previous : null));
  }, [scopeKey]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(
      () => {
        if (
          pendingRef.current?.requestId !== pending.requestId ||
          pending.scopeKey !== currentScope.current
        )
          return;
        settle(pending.requestId, "unavailable");
        if (!pending.onPresentationOutcome) toast.warning(t("aiChat.native.pageUnavailable"));
      },
      Math.max(0, pending.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pending, settle, t]);
  const value = useMemo<CompositionEnvironment>(
    () => ({
      scopeKey,
      pending: pending?.scopeKey === scopeKey ? pending : null,
      page: page?.scopeKey === scopeKey ? page : null,
      requestPage,
      settle,
      register,
      isCurrent,
    }),
    [isCurrent, page, pending, register, requestPage, scopeKey, settle],
  );
  return (
    <CompositionContext.Provider value={value}>
      <PageCompositionHostProvider component={ModulePageHost}>
        <ListViewStoreContext.Provider value={listStore}>{children}</ListViewStoreContext.Provider>
      </PageCompositionHostProvider>
    </CompositionContext.Provider>
  );
}

function ModulePageHost(props: PageCompositionMountProps) {
  const { identity, organizationId } = useErpSession();
  const companyId = useOperatingCompanyId(organizationId);
  const environment = useModulePageComposition();
  if (
    !identity ||
    !organizationId ||
    !companyId ||
    !environment?.scopeKey ||
    !isPersonalPageModule(props.moduleId)
  )
    return <>{props.children}</>;
  const scope: ModulePageScope = {
    identity,
    organizationId: String(organizationId),
    companyId: String(companyId),
    moduleId: props.moduleId,
    pageId: props.pageId,
  };
  return (
    <ScopedModulePageHost
      key={modulePageQueryKey(scope).join(":")}
      {...props}
      scope={scope}
      environment={environment}
      scopeKey={environment.scopeKey}
    />
  );
}

function ExistingModuleContent({ data }: { data: unknown }) {
  return <>{data as ReactNode}</>;
}

interface WidgetScopeRow {
  id: unknown;
  organizationId?: unknown;
  organization_id?: unknown;
  companyId?: unknown;
  company_id?: unknown;
  isActive?: unknown;
  is_active?: unknown;
}

function scopedWidgetRows<Row extends WidgetScopeRow>(
  rows: Row[],
  scope: ModulePageScope,
): Row[] {
  return rows.filter((row) =>
    dashboardRecordIdInCompany(row, scope) !== null &&
    (row.isActive ?? row.is_active) === true
  );
}

type WidgetEditor = {
  id: string;
  initialDraft?: QueryBuilderDraft;
  kind?: PageWidgetCatalogItem["kind"];
  resolve: (item: PageWidgetCatalogItem | null) => void;
};

function ScopedModulePageHost({
  moduleId,
  pageId,
  title,
  sections,
  sourceModel,
  placement = "dashboard",
  historyBounds,
  savedWidgetScopeNote,
  actionTarget,
  children,
  isLoading,
  scope,
  scopeKey,
  environment,
}: PageCompositionMountProps & {
  scope: ModulePageScope;
  scopeKey: string;
  environment: CompositionEnvironment;
}) {
  const { t } = useTranslation();
  const { permitted, editable, canReadWidgets, canCreateWidgets } = assistantPagePermissions(
    assistantAllows(useRBAC(), scope.identity),
    moduleId,
  );
  const queryClient = useQueryClient();
  const queryKey = modulePageQueryKey(scope);
  const layout = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchModulePageLayout(scope, signal),
    enabled: permitted,
    staleTime: 30_000,
    retry: false,
  });
  const widgetsQuery = useQuery({
    queryKey: [
      ...stdbQueryKey("dashboard-widgets", BigInt(scope.organizationId)),
      "page-catalog",
      scope.identity,
      scope.companyId,
    ],
    queryFn: async () =>
      scopedWidgetRows(
        await fetchQueryList(
          `/api/query/dashboard-widgets?companyId=${scope.companyId}`,
          "Saved widgets could not be loaded.",
        ),
        scope,
      ),
    enabled: canReadWidgets,
    staleTime: 30_000,
    retry: false,
  });
  const [previewId, setPreviewId] = useState<string | null>(null);
  const savedCatalogState: ModuleDataState = canReadWidgets
    ? moduleQueryState(widgetsQuery)
    : { status: "denied" };
  const canEditSavedWidgets = canCreateWidgets && savedCatalogState.status === "ready";
  const [draft, setDraft] = useState<PageCompositionValue>(null);
  const [editor, setEditor] = useState<WidgetEditor | null>(null);
  const editorRef = useRef<WidgetEditor | null>(null);
  editorRef.current = editor;
  const [editorStatus, setEditorStatus] = useState<QueryBuilderStatus | null>(
    null,
  );
  useEffect(
    () => () => {
      editorRef.current?.resolve(null);
    },
    [],
  );
  const savedRows = useMemo(
    () =>
      savedCatalogState.status === "ready" ? (widgetsQuery.data ?? []) : [],
    [savedCatalogState.status, widgetsQuery.data],
  );
  const savedById = useMemo(
    () => new Map(savedRows.map((row) => [String(row.id), row])),
    [savedRows],
  );
  const displayedSavedIds = useMemo(
    () => [
      ...new Set(
        [...(layout.data?.layout?.widgets ?? []), ...(draft ?? [])]
          .filter((widget) => widget.source === "saved")
          .map((widget) => widget.widgetId)
          .concat(previewId && savedById.has(previewId) ? [previewId] : []),
      ),
    ],
    [draft, layout.data, previewId, savedById],
  );
  const models = useMemo(
    () => [
      ...new Set(
        displayedSavedIds.flatMap((id) => {
          const model = savedById.get(id)?.model;
          return typeof model === "string" ? [model] : [];
        }),
      ),
    ],
    [displayedSavedIds, savedById],
  );
  const { dataSources, sourceStates, customDimensions, canReadShopSales } = useStoredDashboardDataSources(
    BigInt(scope.organizationId),
    models,
    {
      companyId: scope.companyId,
      identity: scope.identity,
      enabled: canReadWidgets && !layout.error,
      includeSaleOrderCustomFields: displayedSavedIds.some((id) => usesSalesCustomDimension(savedById.get(id))),
    },
  );
  const searchParams = useSearchParams();
  const tab = searchParams?.get("tab") ?? "dashboard";
  const savedWidgetFocus = searchParams?.get("savedWidgetCompany") === scope.companyId && pageId === tab
    ? parseAssistantActionId(searchParams.get("savedWidget")) : undefined;
  const savedPlacement = searchParams?.get("savedWidgetPlacement");
  const savedPlacementFocus = savedPlacement && /^assistant-[a-f0-9-]{36}$/.test(savedPlacement)
    ? savedPlacement : undefined;
  const rawPeriod = searchParams?.get("period");
  const periodTimeZone = searchParams?.get("periodTimeZone") ?? "UTC";
  const bounds = useMemo(() => {
    if (historyBounds !== undefined) return historyBounds;
    const period = parseHistoryPeriod(rawPeriod);
    if (rawPeriod && !period) return null;
    try {
      return resolveHistoryPeriod(period ?? "all", {
        timeZone: periodTimeZone,
      });
    } catch {
      return null;
    }
  }, [historyBounds, rawPeriod, periodTimeZone]);
  const shopSales = useShopSalesFilters(`${scopeKey}:${moduleId}:${pageId}`, dataSources, sourceStates, canReadShopSales && !!bounds);
  const drill = useDashboardDrill(scope.identity, scope.organizationId, scope.companyId);
  const resolution = useMemo(
    () =>
      resolveStoredDashboard(
        savedRows,
        displayedSavedIds.map(BigInt),
        dataSources,
        {
          ...drill,
          shopSalesFilters: shopSales.filters,
          timeZone: periodTimeZone,
          sourceStates,
          customDimensions,
          startMs: bounds?.startMs ?? undefined,
          endMs: bounds?.endMs ?? undefined,
        },
      ),
    [savedRows, displayedSavedIds, dataSources, sourceStates, customDimensions, bounds, drill, periodTimeZone, shopSales.filters],
  );
  const renderedById = useMemo(
    () => new Map(resolution.widgets.map((widget) => [widget.id, widget])),
    [resolution.widgets],
  );
  const builtinCatalog = useMemo(() => {
    const sectionCatalog = sections ? createBuiltinWidgetCatalog(sections) : [];
    if (placement !== "content" && sections) return sectionCatalog;
    if (placement === "insights" || !children) return [];
    const widget: CustomWidget = {
      id: "module-content",
      type: "custom",
      title: "",
      width: "full",
      useCard: false,
      component: ExistingModuleContent,
      data: children,
    };
    return [
      {
        source: "builtin" as const,
        widgetId: widget.id,
        title,
        defaultWidth: 12 as const,
        required: placement === "content",
        widget,
      },
      ...sectionCatalog,
    ];
  }, [sections, children, title, placement]);
  const defaultValue = useMemo(
    () =>
      placement === "insights"
        ? []
        : sections && placement !== "content"
          ? createDefaultPageLayout(sections)
          : builtinCatalog
              .filter((item) => placement !== "content" || item.required)
              .map((item) => ({
                id: `builtin:${item.widgetId}`,
                source: item.source,
                widgetId: item.widgetId,
                width: item.defaultWidth ?? 12,
              })),
    [sections, builtinCatalog, placement],
  );
  const savedCatalog = useMemo<PageWidgetCatalogItem[]>(
    () =>
      savedRows.map((row) => {
        const id = String(row.id);
        const definition = queryBuilderDraftFromWidget(row);
        const issue = resolution.issues.find((entry) => entry.widgetId === id);
        return {
          source: "saved",
          widgetId: id,
          title: String(row.name ?? id),
          category: t("pageComposition.savedWidgets", {
            defaultValue: "Saved widgets",
          }),
          description: String(row.model ?? "").replaceAll("_", " "),
          kind: definition?.kind,
          recommended: !!sourceModel && sourceModel === row.model,
          timeField: definition?.timeField,
          filterCount: definition?.filters.length,
          configurable: canCreateWidgets && definition !== null,
          widget: bounds ? renderedById.get(id) : undefined,
          unavailableReason: !bounds
            ? t("pageComposition.invalidPeriod", {
                defaultValue:
                  "Choose a valid page date range to display this widget.",
              })
            : issue?.message,
        };
      }),
    [
      savedRows,
      resolution.issues,
      canCreateWidgets,
      bounds,
      renderedById,
      sourceModel,
      t,
    ],
  );
  const catalog = useMemo(
    () => [...builtinCatalog, ...savedCatalog],
    [builtinCatalog, savedCatalog],
  );
  const owner = useId();
  const catalogSignature = JSON.stringify(
    catalog.map((item) => ({ key: pageWidgetKey(item), label: item.title })),
  );
  const { register, settle, isCurrent } = environment;
  useEffect(() => {
    if (!editable || layout.error) return;
    const widgets = JSON.parse(
      catalogSignature,
    ) as AssistantPageCatalog["widgets"];
    return register({ owner, scopeKey, moduleId, pageId, widgets });
  }, [
    catalogSignature,
    layout.error,
    moduleId,
    owner,
    pageId,
    editable,
    register,
    scopeKey,
  ]);

  const closeEditor = () => {
    editorRef.current?.resolve(null);
    editorRef.current = null;
    setEditor(null);
    setEditorStatus(null);
  };
  useEffect(() => {
    if (canCreateWidgets) return;
    editorRef.current?.resolve(null);
    editorRef.current = null;
    setEditor(null);
    setEditorStatus(null);
  }, [canCreateWidgets]);
  const openEditor = (
    initialDraft?: QueryBuilderDraft,
    kind?: PageWidgetCatalogItem["kind"],
  ) =>
    new Promise<PageWidgetCatalogItem | null>((resolve) => {
      if (!canEditSavedWidgets || !isCurrent(scopeKey) || editorRef.current) {
        resolve(null);
        return;
      }
      const next = { id: crypto.randomUUID(), initialDraft, kind, resolve };
      editorRef.current = next;
      setEditor(next);
      setEditorStatus(null);
    });
  const onCreated = async (widgetId: string) => {
    const open = editorRef.current;
    if (!open || !isCurrent(scopeKey) || !canCreateWidgets) return;
    const result = await widgetsQuery.refetch();
    if (
      !isCurrent(scopeKey) ||
      editorRef.current?.id !== open.id ||
      !canCreateWidgets
    )
      return;
    if (result.error) throw result.error;
    const row = result.data?.find(
      (candidate) => String(candidate.id) === widgetId,
    );
    if (!row)
      throw new Error(
        t("pageComposition.widgetReadbackFailed", {
          defaultValue:
            "The widget was saved, but it could not be read back. Retry to finish adding it.",
        }),
      );
    open.resolve({
      source: "saved",
      widgetId,
      title: String(row.name ?? widgetId),
      description: String(row.model ?? ""),
      configurable: true,
    });
    editorRef.current = null;
    setEditor(null);
  };
  const pendingWidgetOrigins = useRef(new Map<string, NonNullable<AssistantPageRequest["origin"]>>());
  const widgetOrigins = useRef(new Map<string, Omit<AssistantWidgetReceipt, "moduleId" | "pageId" | "layoutRevision">>());
  const markAssistantWidget = (requestId: string, placement: PageWidgetPlacement) => {
    const origin = pendingWidgetOrigins.current.get(requestId);
    if (!origin || !isCurrent(scopeKey)) return;
    pendingWidgetOrigins.current.delete(requestId);
    if (widgetOrigins.current.size >= 64) widgetOrigins.current.clear();
    widgetOrigins.current.set(placement.id, { ...origin, requestId, widgetId: placement.widgetId });
  };
  const recordWidgetReceipt = async (receipt: AssistantWidgetReceipt): Promise<void> => {
    if (!isCurrent(scopeKey)) return;
    try {
      await saveAssistantWidgetReceipt(scope.companyId, receipt);
      if (isCurrent(scopeKey)) {
        await queryClient.invalidateQueries({
          queryKey: assistantWidgetReceiptQueryKey(scopeKey, receipt.sessionKey),
        });
      }
    } catch {
      if (isCurrent(scopeKey)) toast.warning(t("aiChat.history.widgetReceiptFailed", {
        defaultValue: "The widget was saved. Its conversation link needs another attempt.",
      }), { action: { label: t("common.retry"), onClick: () => void recordWidgetReceipt(receipt) } });
    }
  };
  const onSave = async (
    placements: PageCompositionValue,
    expectedRevision: string | null,
  ) => {
    if (!isCurrent(scopeKey) || !editable)
      throw new Error(
        t("pageComposition.scopeChanged", {
          defaultValue:
            "The active company or user changed. Reopen the page before saving.",
        }),
      );
    try {
      const next: PersonalPageLayoutResponse = await saveModulePageLayout(
        scope,
        {
          expectedRevision,
          layout:
            placements === null
              ? null
              : {
                  schemaVersion: 1,
                  moduleId: scope.moduleId,
                  pageId,
                  widgets: [...placements],
                },
        },
      );
      if (!isCurrent(scopeKey)) return;
      queryClient.setQueryData(queryKey, next);
      await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
      const origins = widgetOrigins.current;
      widgetOrigins.current = new Map();
      if (next.revision && next.layout) {
        for (const placement of next.layout.widgets) {
          const origin = origins.get(placement.id);
          if (!origin || placement.source !== "saved" || placement.widgetId !== origin.widgetId) continue;
          void recordWidgetReceipt({ ...origin, moduleId: scope.moduleId, pageId, layoutRevision: next.revision });
        }
      }
    } catch (error) {
      if (error instanceof ModulePageLayoutError && error.status === 409) {
        void layout.refetch();
        throw new Error(
          t("pageComposition.saveConflict", {
            defaultValue:
              "This page was changed in another session. Your draft is still open; cancel and reopen the editor to use the latest saved layout.",
          }),
        );
      }
      throw error;
    }
  };
  const pending = environment.pending;
  useEffect(() => {
    if (!editable && pending?.moduleId === moduleId) settle(pending.requestId, "unavailable");
  }, [editable, pending, moduleId, settle]);
  const request =
    editable && pending &&
    pending.moduleId === moduleId &&
    (!pending.pageId || pending.pageId === pageId) &&
    pending.expiresAt > Date.now()
      ? {
          id: pending.requestId,
          kind: pending.kind,
          widgetKey: pending.widgetKey,
          prompt: pending.prompt,
        }
      : null;
  const handleAssistantRequest = (requestId: string) => {
    if (pending?.requestId === requestId && pending.origin) {
      if (pendingWidgetOrigins.current.size >= 64) pendingWidgetOrigins.current.clear();
      pendingWidgetOrigins.current.set(requestId, pending.origin);
    }
    settle(requestId, "editor_opened");
  };
  if (!permitted) return <>{children}</>;
  const insights = placement === "insights";
  return (
    <>
      {insights ? children : null}
      <div
        className={insights ? "contents" : "min-w-0 space-y-4"}
        data-testid={`module-page-composition-${moduleId}-${pageId}`}
      >
        {layout.error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm"
          >
            <p>
              {t("pageComposition.serviceUnavailable", {
                defaultValue:
                  "Page customization is temporarily unavailable. Your module remains available.",
              })}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void layout.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        )}
        {!layout.error && displayedSavedIds.length > 0 && savedCatalogState.status === "error" && (
          <ModuleDataNotice state={savedCatalogState} />
        )}
        {shopSales.controls}
        <PageComposition
          key={editable ? "editor" : "viewer"}
          value={layout.error ? null : (layout.data?.layout?.widgets ?? null)}
          defaultValue={defaultValue}
          catalog={catalog}
          savedCatalogState={savedCatalogState}
          revision={layout.data?.revision ?? null}
          canEdit={editable && !layout.error && layout.isSuccess}
          isLoading={isLoading || layout.isPending}
          onSave={onSave}
          onDraftChange={setDraft}
          focusSavedWidgetId={savedWidgetFocus}
          focusSavedPlacementId={savedPlacementFocus}
          onAssistantWidgetPlaced={markAssistantWidget}
          onPreviewWidget={setPreviewId}
          onCreateWidget={
            canEditSavedWidgets && bounds
              ? (kind) => openEditor(undefined, kind)
              : undefined
          }
          onConfigureWidget={
            canEditSavedWidgets
              ? (placement: PageWidgetPlacement) => {
                  const row = savedById.get(placement.widgetId);
                  const initial = row ? queryBuilderDraftFromWidget(row) : null;
                  return initial ? openEditor(initial) : Promise.resolve(null);
                }
              : undefined
          }
          request={request}
          onRequestHandled={handleAssistantRequest}
          actionTarget={actionTarget}
          insights={insights}
          scopeNote={
            savedWidgetScopeNote ??
            t("pageComposition.insightScope", {
              defaultValue:
                "Widgets use the operating company and their own filters. A date range applies to each widget’s configured date field.",
            })
          }
        >
          {insights ? undefined : children}
        </PageComposition>
        <Sheet
          open={editor !== null}
          onOpenChange={(open) => {
            if (!open) closeEditor();
          }}
        >
          <SheetContent size="review" layout="bounded">
            <SheetHeader>
              <SheetTitle>
                {t("pageComposition.buildWidget", {
                  defaultValue: "Build a widget",
                })}
              </SheetTitle>
              <SheetDescription>
                {t("pageComposition.buildWidgetDescription", {
                  defaultValue:
                    "Choose a metric, its filters and a display. Preview the result before adding it to this page.",
                })}
              </SheetDescription>
              <p className="text-xs text-muted-foreground">
                {t("pageComposition.reusable", {
                  defaultValue:
                    "Saving creates a reusable widget. Cancelling the page layout keeps it in Saved widgets.",
                })}
              </p>
            </SheetHeader>
            {editor && (
              <SheetBody className="pb-6">
                <QueryBuilder
                  key={editor.id}
                  organizationId={BigInt(scope.organizationId)}
                  companyId={BigInt(scope.companyId)}
                  dashboards={[]}
                  initialDraft={editor.initialDraft}
                  initialModel={sourceModel}
                  initialKind={editor.kind}
                  pageTitle={title}
                  historyBounds={bounds}
                  timeZone={periodTimeZone}
                  status={editorStatus}
                  onStatusChange={setEditorStatus}
                  onCreated={onCreated}
                />
              </SheetBody>
            )}
          </SheetContent>
        </Sheet>
      </div>
    </>
  );
}
