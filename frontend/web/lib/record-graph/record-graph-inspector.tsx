"use client";

import type { ReactNode } from "react";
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
  const close = () => onSelectNode(null);
  return (
    <WorkspaceSplitView
      listDefaultSize={68}
      inspectorOpen={Boolean(selected)}
      inspectorTitle={selected?.title ?? ariaLabel}
      onInspectorClose={close}
      list={
        <RecordGraph
          ariaLabel={ariaLabel}
          nodes={nodes}
          edges={edges}
          selectedNodeId={selected?.id}
          onSelectNode={onSelectNode}
        />
      }
      inspector={
        selected ? (
          <div
            className="space-y-4 rounded-md border p-4"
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
