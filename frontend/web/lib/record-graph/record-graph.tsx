"use client";

import { useGraphView } from "./use-graph-view";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState, type RefCallback } from "react";
import { useTranslation } from "@lumiere/i18n";
import { Button } from "@lumiere/ui/components/button";
import { cn } from "@lumiere/ui/lib/utils";
import {
  getVisibleRecordGraph,
  type RecordGraphProps,
} from "./record-graph-model";

export type {
  RecordGraphEdge,
  RecordGraphNode,
  RecordGraphProps,
} from "./record-graph-model";

const RecordGraphCanvas = dynamic(() => import("./record-graph-canvas"), {
  ssr: false,
  loading: () => <GraphLoading />,
});

export type GraphView = "diagram" | "list";

interface ViewProps extends RecordGraphProps {
  preferredView?: GraphView;
  onViewChange?: (view: GraphView) => void;
  nodeButtonRef?: RefCallback<HTMLButtonElement>;
}

function GraphLoading() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex h-96 items-center justify-center rounded-(--panel-radius) border text-sm text-muted-foreground"
    >
      {t("common.loading")}
    </div>
  );
}

const listItemClass =
  "block w-full rounded-md border bg-card px-3 py-2 text-start text-sm";
const listButtonClass =
  "hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-primary/10";

export function RecordGraph({
  nodes,
  edges,
  ariaLabel,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  preferredView,
  onViewChange,
  nodeButtonRef,
}: ViewProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLElement>(null);
  const [defaultView, setDefaultView] = useState<GraphView>();
  const [localView, setLocalView] = useGraphView(!onViewChange);
  const view = preferredView ?? localView ?? defaultView;
  const chooseView = onViewChange ?? setLocalView;
  const graph = useMemo(
    () => getVisibleRecordGraph(nodes, edges),
    [nodes, edges],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateWidth = () =>
      setDefaultView(container.clientWidth >= 560 ? "diagram" : "list");
    updateWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      ref={containerRef}
      aria-label={ariaLabel}
      className="min-w-0 space-y-3"
      data-testid="record-graph"
    >
      {nodes.length === 0 ? (
        <p className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
          {t("common.noData")}
        </p>
      ) : (
        <>
          <div
            role="group"
            aria-label={t("recordGraph.view")}
            className="flex flex-wrap gap-1"
          >
            <Button
              type="button"
              size="sm"
              variant={view === "diagram" ? "secondary" : "ghost"}
              aria-pressed={view === "diagram"}
              onClick={() => chooseView("diagram")}
            >
              {t("recordGraph.diagram")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={view === "list" ? "secondary" : "ghost"}
              aria-pressed={view === "list"}
              onClick={() => chooseView("list")}
            >
              {t("recordGraph.list")}
            </Button>
          </div>
          {!view ? (
            <GraphLoading />
          ) : view === "diagram" ? (
            <RecordGraphCanvas
              ariaLabel={ariaLabel}
              nodes={nodes}
              graph={graph}
              nodeButtonRef={nodeButtonRef}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              onSelectNode={onSelectNode}
              onSelectEdge={onSelectEdge}
            />
          ) : (
            <div className="max-h-96 space-y-4 overflow-auto rounded-(--panel-radius) border bg-muted/20 p-(--panel-padding)">
              <ul className="grid gap-2 sm:grid-cols-2">
                {nodes.map((node) => {
                  const content = (
                    <>
                      <span className="block font-medium">{node.title}</span>
                      {node.subtitle && (
                        <span className="block text-muted-foreground">
                          {node.subtitle}
                        </span>
                      )}
                    </>
                  );
                  return (
                    <li key={node.id} className="min-w-0 break-words">
                      {onSelectNode ? (
                        <button
                          type="button"
                          value={node.id}
                          ref={nodeButtonRef}
                          aria-pressed={node.id === selectedNodeId}
                          onClick={() => onSelectNode(node.id)}
                          className={cn(listItemClass, listButtonClass)}
                        >
                          {content}
                        </button>
                      ) : (
                        <div className={listItemClass}>{content}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {graph.edges.length > 0 && (
                <div>
                  <p className="mb-2 text-sm font-medium">
                    {t("recordGraph.relationships")}
                  </p>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {graph.edges.map((edge) => {
                      const route = t("recordGraph.relationship", {
                        source: graph.nodesById.get(edge.source)?.title,
                        target: graph.nodesById.get(edge.target)?.title,
                      });
                      const content = (
                        <>
                          {edge.label && (
                            <span className="block font-medium">
                              {edge.label}
                            </span>
                          )}
                          <span className="block text-muted-foreground">
                            {route}
                          </span>
                        </>
                      );
                      return (
                        <li key={edge.id} className="min-w-0 break-words">
                          {onSelectEdge ? (
                            <button
                              type="button"
                              aria-pressed={edge.id === selectedEdgeId}
                              onClick={() => onSelectEdge(edge.id)}
                              className={cn(listItemClass, listButtonClass)}
                            >
                              {content}
                            </button>
                          ) : (
                            <div className={listItemClass}>{content}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
