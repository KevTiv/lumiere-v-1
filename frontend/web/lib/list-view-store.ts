import { apiFetch } from "@lumiere/query-hooks/http"
import { isPersonalPageModule } from "@lumiere/presentation-core/personal-page-layout"
import { ListViewError, type ListSnapshot, type ListViewStore } from "@lumiere/ui/lib/list-view-sync"

export function listViewStore(
  scope: string,
  identity: string,
  organizationId: string,
  companyId: string,
  send = apiFetch,
): ListViewStore {
  const actor = identity.replace(/^0x/i, "").toLowerCase()
  return {
    scope,
    organizationId,
    companyId,
    supports: isPersonalPageModule,
    async request(moduleId, listId, signal, change) {
      const query = new URLSearchParams({ organizationId, companyId })
      const response = await send(
        `/api/presentation/list-views/${encodeURIComponent(moduleId)}/${encodeURIComponent(listId)}?${query}`,
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          ...(change && {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(change),
          }),
        },
      )
      if (!response.ok) throw new ListViewError(response.status)
      const result: ListSnapshot = await response.json()
      if (result.actor !== actor) throw new ListViewError(403)
      if (
        !Array.isArray(result.views) ||
        !Array.isArray(result.targets) ||
        typeof result.revision !== "string" ||
        typeof result.canSave !== "boolean"
      )
        throw new ListViewError(502)
      return result
    },
  }
}
