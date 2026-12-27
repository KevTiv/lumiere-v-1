/**
 * Shared navigation catalog for sidebar and command palette.
 *
 * Contains the single source of truth for navigation groups, labels,
 * paths, icons, and permission resources. Both presentations (sidebar
 * and command palette) consume this catalog; their state, actions,
 * badges, shortcuts, and rendering remain separate.
 */
import {
  Activity,
  BarChart2,
  Bot,
  Calendar,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  CreditCard,
  Factory,
  FilePenLine,
  FileSearch,
  FileText,
  FolderKanban,
  GitBranch,
  HelpCircle,
  KanbanSquare,
  Landmark,
  LayoutDashboard,
  Map as MapIcon,
  MessageSquare,
  Package,
  Receipt,
  RefreshCw,
  Sprout,
  Settings,
  ShoppingCart,
  Store,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Wand2,
} from "lucide-react"

import { isWorkspaceSurfaceVisible, type WorkspaceProfile } from "./workspace-profile"
import type { Resource } from "./rbac-types"
import { isFirstOrgNavigationAdmitted } from "./product-surface-catalog"

export interface NavLinkItem {
  surfaceId: string
  label: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  resource: Resource
}

export interface NavGroup {
  id: string
  label: string | null
  items: NavLinkItem[]
}

export interface NavigationCatalogOptions {
  workspaceProfile?: WorkspaceProfile
  firstOrgProfile?: boolean
  isAdmin?: boolean
  farmOperationsEnabled?: boolean
}

/**
 * Build the navigation groups using the provided translation function.
 * Both sidebar and command palette call this with their `t` from `useTranslation`.
 */
export function buildNavGroups(
  t: (key: string, options?: { defaultValue?: string }) => string,
  options: NavigationCatalogOptions = {},
): NavGroup[] {
  const groups: NavGroup[] = [
    {
      id: "home",
      label: null,
      items: [
        { surfaceId: "overview", label: t("nav.overview"), href: "/overview", icon: LayoutDashboard, resource: "dashboard:overview" },
        { surfaceId: "tasks", label: t("nav.tasks"), href: "/tasks", icon: KanbanSquare, resource: "dashboard:tasks" },
        { surfaceId: "approvals", label: "Approvals", href: "/approvals", icon: ClipboardCheck, resource: "module:workflows" },
      ],
    },
    {
      id: "commercial",
      label: t("nav.groups.commercial"),
      items: [
        { surfaceId: "crm", label: t("nav.crm"), href: "/crm", icon: Users, resource: "module:crm" },
        { surfaceId: "proposals", label: t("nav.proposals"), href: "/proposals", icon: ClipboardList, resource: "module:proposals" },
        { surfaceId: "sales", label: t("nav.sales"), href: "/sales", icon: TrendingUp, resource: "module:sales" },
        { surfaceId: "subscriptions", label: t("nav.subscriptions"), href: "/subscriptions", icon: RefreshCw, resource: "module:subscriptions" },
        { surfaceId: "pos", label: t("nav.pos"), href: "/pos", icon: CreditCard, resource: "module:pos" },
        { surfaceId: "distributor", label: t("nav.distributor"), href: "/distributor", icon: Store, resource: "module:inventory" },
      ],
    },
    {
      id: "finance",
      label: t("nav.groups.finance"),
      items: [
        { surfaceId: "accounting", label: t("nav.accounting"), href: "/accounting", icon: Landmark, resource: "module:accounting" },
        { surfaceId: "expenses", label: t("nav.expenses"), href: "/expenses", icon: Receipt, resource: "module:expenses" },
        { surfaceId: "reports", label: t("nav.reports"), href: "/reports", icon: BarChart2, resource: "module:reports" },
      ],
    },
    {
      id: "operations",
      label: t("nav.groups.operations"),
      items: [
        { surfaceId: "inventory", label: t("nav.inventory"), href: "/inventory", icon: Package, resource: "module:inventory" },
        ...(options.farmOperationsEnabled ? [{ surfaceId: "farm-batches", label: t("nav.farmBatches"), href: "/farm-batches", icon: Sprout, resource: "farm_batch" }] : []),
        { surfaceId: "purchasing", label: t("nav.purchasing"), href: "/purchasing", icon: ShoppingCart, resource: "module:purchasing" },
        { surfaceId: "manufacturing", label: t("nav.manufacturing"), href: "/manufacturing", icon: Factory, resource: "module:manufacturing" },
        { surfaceId: "fleet", label: t("nav.fleet"), href: "/fleet", icon: Truck, resource: "module:fleet" },
        { surfaceId: "helpdesk", label: t("nav.helpdesk"), href: "/helpdesk", icon: HelpCircle, resource: "module:helpdesk" },
        { surfaceId: "map", label: t("nav.map"), href: "/map", icon: MapIcon, resource: "module:map" },
      ],
    },
    {
      id: "people",
      label: t("nav.groups.people"),
      items: [
        { surfaceId: "hr", label: t("nav.hr"), href: "/hr", icon: UserCheck, resource: "module:hr" },
        { surfaceId: "projects", label: t("nav.projects"), href: "/projects", icon: FolderKanban, resource: "module:projects" },
        { surfaceId: "documents", label: t("nav.documents"), href: "/documents", icon: FileText, resource: "module:documents" },
        { surfaceId: "calendar", label: t("nav.calendar"), href: "/calendar", icon: Calendar, resource: "module:calendar" },
        { surfaceId: "messages", label: t("nav.messages"), href: "/messages", icon: MessageSquare, resource: "module:messages" },
      ],
    },
    {
      id: "admin",
      label: t("nav.groups.system"),
      items: [
        { surfaceId: "workflows", label: t("nav.workflows"), href: "/workflows", icon: GitBranch, resource: "module:workflows" },
        { surfaceId: "ai-harness", label: t("nav.aiHarness"), href: "/ai-harness", icon: Bot, resource: "dashboard:analytics" },
        { surfaceId: "ai-skills", label: t("nav.aiSkills"), href: "/ai-skills", icon: Wand2, resource: "ai_skill" },
        { surfaceId: "ai-action-drafts", label: t("nav.aiActionDrafts"), href: "/ai-action-drafts", icon: FilePenLine, resource: "ai_action_draft" },
        { surfaceId: "forensics", label: t("activityLog.title", { defaultValue: "Activity log" }), href: "/forensics", icon: FileSearch, resource: "admin:audit-log" },
        { surfaceId: "trackers", label: t("nav.trackers"), href: "/trackers", icon: Activity, resource: "dashboard:analytics" },
        { surfaceId: "iot", label: t("nav.iot"), href: "/iot", icon: Cpu, resource: "module:iot" },
        { surfaceId: "settings", label: t("nav.settings"), href: "/settings", icon: Settings, resource: "dashboard:settings" },
      ],
    },
  ]

  const adminRestrictedHidden = (surfaceId: string) =>
    surfaceId === "forensics" && options.isAdmin === false

  if (
    !options.firstOrgProfile &&
    (!options.workspaceProfile || options.workspaceProfile === "full") &&
    options.isAdmin !== false
  ) {
    return groups
  }

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        !adminRestrictedHidden(item.surfaceId) &&
        isWorkspaceSurfaceVisible(options.workspaceProfile ?? "full", item.surfaceId) &&
        (!options.firstOrgProfile || isFirstOrgNavigationAdmitted(item.surfaceId, options.isAdmin ?? false)),
      ),
    }))
    .filter((group) => group.items.length > 0)
}
