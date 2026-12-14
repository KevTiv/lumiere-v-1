"use client"

import { useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { PERSONAL_PAGE_MAX_WIDGETS } from "@lumiere/presentation-core/personal-page-layout"
import {
  fetchModulePageLayout,
  modulePageQueryKey,
  saveModulePageLayout,
  type ModulePageScope,
} from "../lib/module-page-layout"
import {
  viewerDashboard,
  type DashboardPlacement,
  type PublishedDashboard,
} from "../lib/dashboard-publication"

/** A dashboard is another Reports page. Its private revision is independent
 * of the version the team has published. */
export function usePersonalDashboard(
  enabled: boolean,
  scope: Omit<ModulePageScope, "moduleId" | "pageId">,
  dashboardId: string | null,
  team: PublishedDashboard | null,
) {
  const page: ModulePageScope = {
    ...scope,
    moduleId: "reports",
    pageId: `dashboard-${dashboardId}`,
  }
  const client = useQueryClient()
  const key = modulePageQueryKey(page)
  const active = enabled && !!team && !!dashboardId
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchModulePageLayout(page, signal),
    enabled: active,
    retry: false,
    staleTime: 30_000,
  })
  const saved = active && !query.error ? query.data : undefined
  const display = useMemo(
    () => team && viewerDashboard(team, saved?.layout?.widgets ?? []),
    [team, saved],
  )
  return {
    display,
    revision: saved?.revision ?? null,
    personal: !!saved?.layout,
    ready: !!saved && !!team?.complete && team.placements.length <= PERSONAL_PAGE_MAX_WIDGETS,
    async save(placements: DashboardPlacement[] | null) {
      if (!saved) throw new Error("Personal dashboard unavailable")
      const result = await saveModulePageLayout(page, {
        expectedRevision: saved.revision,
        layout: placements
          ? {
              schemaVersion: 1,
              pageId: page.pageId,
              moduleId: "reports",
              widgets: placements.map(({ widgetId, width }) => ({
                source: "saved",
                id: `saved-${widgetId}`,
                widgetId,
                width,
              })),
            }
          : null,
      })
      client.setQueryData(key, result)
    },
    reload: query.refetch,
  }
}
