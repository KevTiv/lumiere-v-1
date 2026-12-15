import type { AiEntitySelection } from "@lumiere/query-hooks/ai-ui-context"
import { isWorkspaceSurfaceVisible, type WorkspaceProfile } from "@lumiere/ui/lib/workspace-profile"

/** Scope changes are presentation/retrieval hints, never permission grants. */
export interface AiWorkspaceScopeOption {
  value: string
  label: string
  group: "Context" | "Module groups" | "Modules"
  pathname?: string
  commands?: readonly string[]
}

export const AI_WORKSPACE_SCOPES: readonly AiWorkspaceScopeOption[] = [
  { value: "current", label: "Current page", group: "Context" },
  { value: "all", label: "All modules", group: "Context", pathname: "/" },
  { value: "group:commercial", label: "Sales & CRM", group: "Module groups", pathname: "/", commands: ["sales", "customers"] },
  { value: "group:operations", label: "Operations", group: "Module groups", pathname: "/", commands: ["inventory"] },
  { value: "group:finance", label: "Finance & reports", group: "Module groups", pathname: "/", commands: ["reports"] },
  { value: "module:sales", label: "Sales", group: "Modules", pathname: "/sales", commands: ["sales"] },
  { value: "module:crm", label: "CRM", group: "Modules", pathname: "/crm", commands: ["customers"] },
  { value: "module:purchasing", label: "Purchasing", group: "Modules", pathname: "/purchasing" },
  { value: "module:inventory", label: "Inventory", group: "Modules", pathname: "/inventory", commands: ["inventory"] },
  { value: "module:manufacturing", label: "Manufacturing", group: "Modules", pathname: "/manufacturing" },
  { value: "module:accounting", label: "Accounting", group: "Modules", pathname: "/accounting" },
  { value: "module:expenses", label: "Expenses", group: "Modules", pathname: "/expenses" },
  { value: "module:subscriptions", label: "Subscriptions", group: "Modules", pathname: "/subscriptions" },
  { value: "module:reports", label: "Reports", group: "Modules", pathname: "/reports", commands: ["reports"] },
  { value: "module:products", label: "Products", group: "Modules", pathname: "/products", commands: ["inventory"] },
  { value: "module:warehouse", label: "Warehouse", group: "Modules", pathname: "/warehouse", commands: ["inventory"] },
  { value: "module:farm-batches", label: "Production & Jobs", group: "Modules", pathname: "/farm-batches" },
  { value: "module:fleet", label: "Fleet", group: "Modules", pathname: "/fleet" },
  { value: "module:workflows", label: "Workflows", group: "Modules", pathname: "/workflows" },
  { value: "module:distributor", label: "Distributor", group: "Modules", pathname: "/distributor" },
  { value: "module:pos", label: "Point of Sale", group: "Modules", pathname: "/pos" },
  { value: "module:proposals", label: "Proposals", group: "Modules", pathname: "/proposals" },
  { value: "module:projects", label: "Projects", group: "Modules", pathname: "/projects" },
  { value: "module:hr", label: "Human Resources", group: "Modules", pathname: "/hr" },
  { value: "module:overview", label: "Overview", group: "Modules", pathname: "/overview" },
  { value: "module:tasks", label: "My work", group: "Modules", pathname: "/tasks" },
  { value: "module:approvals", label: "Approvals", group: "Modules", pathname: "/approvals" },
  { value: "module:documents", label: "Documents", group: "Modules", pathname: "/documents", commands: ["docs"] },
  { value: "module:calendar", label: "Calendar", group: "Modules", pathname: "/calendar" },
  { value: "module:settings", label: "Settings", group: "Modules", pathname: "/settings" },
]

export function aiWorkspaceScopesForProfile(
  profile: WorkspaceProfile,
  farmOperationsEnabled = false,
  canDiscoverModule: (moduleId: string) => boolean = () => true,
): readonly AiWorkspaceScopeOption[] {
  return AI_WORKSPACE_SCOPES.filter((option) => {
    if (option.group !== "Modules") return true
    const moduleId = option.value.slice("module:".length)
    return isWorkspaceSurfaceVisible(profile, moduleId) &&
      (moduleId !== "farm-batches" || farmOperationsEnabled) &&
      canDiscoverModule(moduleId)
  })
}

export function resolveAiWorkspaceScope(
  selected: string,
  currentPathname: string,
  selection: AiEntitySelection | null,
  options: readonly AiWorkspaceScopeOption[] = AI_WORKSPACE_SCOPES,
): {
  label: string
  pathname: string
  commands: readonly string[]
  selection: AiEntitySelection | null
  usesCurrentPage: boolean
} {
  const option = options.find((scope) => scope.value === selected) ?? AI_WORKSPACE_SCOPES[0]!
  const usesCurrentPage = option.value === "current"
  return {
    label: option.label,
    pathname: usesCurrentPage ? currentPathname : option.pathname ?? "/",
    commands: option.commands ?? [],
    // A selected row must not follow a user to a different module or company scope.
    selection: usesCurrentPage ? selection : null,
    usesCurrentPage,
  }
}

/** The resolved, permission-filtered context determines a new thread's topic. */
export function assistantThreadTopic(
  scope: ReturnType<typeof resolveAiWorkspaceScope>,
  currentModule: string | null | undefined,
  currentTab: string | null | undefined,
) {
  return {
    route: scope.pathname,
    module: scope.usesCurrentPage ? currentModule ?? undefined : scope.pathname.split("/")[1] || undefined,
    activeTab: scope.usesCurrentPage ? currentTab ?? undefined : undefined,
  }
}
