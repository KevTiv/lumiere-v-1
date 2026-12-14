"use client";

import { useLayoutEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useErpSession } from "@lumiere/erp-session";
import { workspaceOwner } from "@lumiere/ui/lib/workspace-position";
import type { GraphView } from "./record-graph";

const key = "lumiere:graph-views:v1";

function savedViews(owner: string): Record<string, GraphView> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved?.owner !== owner) {
      sessionStorage.removeItem(key);
      return {};
    }
    return Object.fromEntries(
      Object.entries(saved.views).filter(
        ([, view]) => view === "list" || view === "diagram",
      ),
    ) as Record<string, GraphView>;
  } catch {
    return {};
  }
}

/** Remember only explicit choices. Untouched diagrams still adapt to the container. */
export function useGraphView(enabled = true) {
  const owner = workspaceOwner(useErpSession());
  const route = JSON.stringify([usePathname(), useSearchParams().get("tab")]);
  const [choice, setChoice] = useState<{
    owner?: string;
    route: string;
    view?: GraphView;
  }>();
  useLayoutEffect(() => {
    if (!enabled) return;
    setChoice({ owner, route, view: owner ? savedViews(owner)[route] : undefined });
  }, [enabled, owner, route]);

  const choose = (view: GraphView) => {
    setChoice({ owner, route, view });
    if (!owner) return;
    try {
      const views = savedViews(owner);
      delete views[route];
      views[route] = view;
      sessionStorage.setItem(
        key,
        JSON.stringify({ owner, views: Object.fromEntries(Object.entries(views).slice(-25)) }),
      );
    } catch {
      // The local choice still applies if browser storage is disabled.
    }
  };
  return [choice?.owner === owner && choice?.route === route ? choice.view : undefined, choose] as const;
}
