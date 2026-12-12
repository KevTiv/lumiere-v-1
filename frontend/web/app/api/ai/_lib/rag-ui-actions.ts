import {
  ALPHA_ASSISTANT_CAPABILITIES,
  ASSISTANT_PAGE_CAPABILITIES,
  ASSISTANT_PAGE_WIDGET_LIMIT,
  canPresentAssistantCapability,
  isAssistantPageModule,
  parseAssistantWidgetKey,
  type AssistantActionKind,
  type AssistantCapability,
  type AssistantPageCatalog,
  type AssistantPageWidget,
} from "@lumiere/query-hooks/assistant-actions"
import { isWorkspaceSurfaceVisible } from "@lumiere/ui/lib/workspace-profile"
import { sessionAllowsPermission, type SessionPermissionAuthority } from "../../../../lib/session-permissions"

const MAX_RAG_UI_ACTION_OFFERS = 128

// Keep native actions and the active workspace ahead of redundant generic list
// and review links when the authorized catalog exceeds the gateway budget.
function offerPriority(
  capability: AssistantCapability,
  page?: AssistantPageCatalog,
) {
  if (capability.module === page?.moduleId || capability.queue) return 0
  if (capability.key.endsWith(".list")) return 2
  if (capability.key.endsWith(".review")) return 1
  return 0
}

export interface RagUiActionOffer {
  capability_key: string
  kind: AssistantActionKind
  label: string
  entity_type?: string
  widgets?: AssistantPageWidget[]
}

/** Offers are always built from the shared native catalog and verified session.
 * There is intentionally no browser-supplied catalog, URL, scope or prefill input.
 */
export function serverRagUiActionOffers(
  authority: SessionPermissionAuthority,
  page?: AssistantPageCatalog,
  farmOperationsEnabled = false,
  distributorEnabled = false,
): RagUiActionOffer[] {
  const eligible = ALPHA_ASSISTANT_CAPABILITIES.filter((capability) => {
    if (
      capability.explicitRecordOnly ||
      !isWorkspaceSurfaceVisible("finance-alpha", capability.module)
    )
      return false
    // Farm records are read directly from the scoped farm API. The gateway
    // has no corresponding retrieval snapshot for model-selected identities.
    if (
      capability.module === "farm-batches" &&
      (!farmOperationsEnabled ||
        capability.kind === "open_record" ||
        capability.kind === "prepare_workflow" ||
        capability.key.endsWith(".list"))
    )
      return false
    return canPresentAssistantCapability(
      capability,
      (resource, action) =>
        sessionAllowsPermission(authority, resource, action),
      distributorEnabled,
    )
  })
  const pageOffers = currentPageOffers(authority, page)
  const budget = MAX_RAG_UI_ACTION_OFFERS - pageOffers.length
  if (eligible.length > budget)
    eligible.sort((a, b) => offerPriority(a, page) - offerPriority(b, page))
  const offers: RagUiActionOffer[] = eligible
    .slice(0, budget)
    .map((capability) => ({
      capability_key: capability.key,
      kind: capability.kind,
      label: capability.label,
      ...(capability.entityType ? { entity_type: capability.entityType } : {}),
    }))
  return [...offers, ...pageOffers]
}

function currentPageOffers(authority: SessionPermissionAuthority, page?: AssistantPageCatalog): RagUiActionOffer[] {
  if (!page || !isAssistantPageModule(page.moduleId)) return []
  const seen = new Set<string>()
  const widgets = page.widgets
    .flatMap((widget) => {
      const label = widget.label.trim()
      if (
        !parseAssistantWidgetKey(widget.key) ||
        !label ||
        label.length > 120 ||
        /[\u0000-\u001f\u007f-\u009f]/.test(label) ||
        seen.has(widget.key)
      )
        return []
      seen.add(widget.key)
      return [{ key: widget.key, label }]
    })
    .slice(0, ASSISTANT_PAGE_WIDGET_LIMIT)
  const pageOffers: RagUiActionOffer[] = []
  for (const capability of ASSISTANT_PAGE_CAPABILITIES) {
    if (
      capability.module !== page.moduleId ||
      !sessionAllowsPermission(authority, capability.permission.resource, "read")
    )
      continue
    pageOffers.push({
      capability_key: capability.key,
      kind: capability.kind,
      label: capability.label,
      ...(capability.kind === "add_widget" && widgets.length
        ? { widgets }
        : {}),
    })
  }
  return pageOffers
}
