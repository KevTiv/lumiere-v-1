"use client";

import { useCallback, useRef, type ReactNode } from "react";
import { useGraphView } from "./use-graph-view";
import Link from "next/link";
import { useTranslation } from "@lumiere/i18n";
import { buttonVariants } from "@lumiere/ui/components/button";
import {
  RecordInspectorHeader,
  WorkspaceSplitView,
} from "@lumiere/ui/pages/workspace-split-view";
import {
  RecordGraph,
  type RecordGraphNode,
  type RecordGraphProps,
} from "./record-graph";

interface Props extends Pick<
  RecordGraphProps,
  "ariaLabel" | "edges" | "selectedNodeId"
> {
  nodes: readonly (RecordGraphNode & { href: string })[];
  onSelectNode: (id: string | null) => void;
  details?: ReactNode;
  inspectorTestId?: string;
}

export function RecordGraphInspector({
  nodes,
  edges,
  ariaLabel,
  selectedNodeId,
  onSelectNode,
  details,
  inspectorTestId,
}: Props) {
  const { t } = useTranslation();
  const selected = nodes.find(({ id }) => id === selectedNodeId);
  // Split view remounts the graph when the inspector opens or closes.
  const [view, setView] = useGraphView();
  const restoreId = useRef<string | null>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    restoreId.current = selected?.id ?? null;
    onSelectNode(null);
  };
  const restoreFocus = useCallback((button: HTMLButtonElement | null) => {
    if (button && button.value === restoreId.current) {
      restoreId.current = null;
      origin.current = button;
      button.focus({ preventScroll: true });
      button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, []);
  return (
    <WorkspaceSplitView
      listDefaultSize={68}
      inspectorOpen={Boolean(selected)}
      inspectorReturnFocus={origin}
      inspectorTitle={selected?.title ?? ariaLabel}
      onInspectorClose={close}
      list={
        <RecordGraph
          ariaLabel={ariaLabel}
          nodes={nodes}
          edges={edges}
          preferredView={view}
          onViewChange={setView}
          nodeButtonRef={selected ? undefined : restoreFocus}
          selectedNodeId={selected?.id}
          onSelectNode={onSelectNode}
        />
      }
      inspector={
        selected ? (
          <div
            className="space-y-4 rounded-(--panel-radius) border p-(--panel-padding)"
            data-testid={inspectorTestId}
          >
            <RecordInspectorHeader
              title={selected.title}
              subtitle={selected.subtitle}
              onClose={close}
            />
            {details}
            <Link
              href={selected.href}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {t("erpWorkflow.openRecord")}
            </Link>
          </div>
        ) : null
      }
    />
  );
}
