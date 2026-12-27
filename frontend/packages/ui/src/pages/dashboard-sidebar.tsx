"use client"

import { useContext, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useRBAC } from "@/lib/rbac-context"
import { useTranslation } from "@lumiere/i18n"
import { CompanySwitcher } from "../settings/company-switcher"
import {
  ChevronDown,
  X,
  Lock,
  BookOpen,
  Sparkles,
  BookMarked,
} from "lucide-react"
import { buildNavGroups, type NavGroup } from "../lib/navigation-catalog"
import { useWorkspaceProfile } from "../lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible } from "../lib/workspace-profile"
import { isFirstOrgSurfaceAdmitted } from "../lib/product-surface-catalog"
import { Sidebar, SidebarProvider, SidebarResizeHandle, useSidebar } from "../components/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip"
import { DashboardWorkspaceContext, WorkspaceAccountMenu, useWorkspaceAccount } from "./dashboard-workspace"
import { readPreference, writePreference } from "../lib/theme-storage"

interface DashboardSidebarProps {
  forceCollapsed?: boolean
  onOpenJournal?: () => void
  onOpenNotebook?: () => void
  onOpenAIChat?: () => void
  aiChatOpen?: boolean
  /** Apply the fail-closed first-test-organization product admission profile. */
  firstOrgProfile?: boolean
  farmOperationsEnabled?: boolean
  /** Optional nav badge counts keyed by href (e.g. pending AI approvals). */
  navBadges?: Record<string, number>
}

export function DashboardSidebar(props: DashboardSidebarProps) {
  const inWorkspace = useContext(DashboardWorkspaceContext)
  return inWorkspace ? <DashboardSidebarContent {...props} /> : (
    <SidebarProvider resizable forceCollapsed={props.forceCollapsed}>
      <DashboardSidebarContent {...props} />
    </SidebarProvider>
  )
}

function DashboardSidebarContent({
  onOpenJournal,
  onOpenNotebook,
  onOpenAIChat,
  aiChatOpen = false,
  firstOrgProfile = false,
  farmOperationsEnabled = false,
  navBadges,
}: DashboardSidebarProps) {
  const inWorkspace = useContext(DashboardWorkspaceContext)
  const { state, isMobile, toggleSidebar, setOpenMobile } = useSidebar()
  const { checkPermission, isAdmin } = useRBAC()
  const pathname = usePathname()
  const router = useRouter()
  const { t } = useTranslation()
  const isCollapsed = !isMobile && state === "collapsed"
  const sectionInset = isCollapsed ? "px-1 pointer-coarse:px-px" : "px-3"
  const itemLayout = cn(
    "relative flex w-full items-center gap-2 rounded-(--control-radius) text-sm pointer-coarse:min-h-11",
    isCollapsed ? "min-h-9 justify-center" : "min-h-(--control-height) px-2.5 py-1.5",
  )
  const itemInteraction = "transition-colors focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-sidebar-ring"
  const inactiveItem = "text-sidebar-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
  const activeItem = "ui-sidebar-current bg-sidebar-primary font-semibold text-sidebar-primary-foreground"
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([])
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(readPreference("lumiere-sidebar-categories") ?? "[]")
      if (Array.isArray(saved) && saved.every((value) => typeof value === "string")) setCollapsedGroups(saved)
    } catch { /* Ignore invalid stored preferences. */ }
  }, [])
  const toggleGroup = (key: string) => {
    setCollapsedGroups((current) => {
      const next = current.includes(key) ? current.filter((value) => value !== key) : [...current, key]
      writePreference("lumiere-sidebar-categories", JSON.stringify(next))
      return next
    })
  }

  const workspaceProfile = useWorkspaceProfile()
  const account = useWorkspaceAccount()
  useEffect(() => { setOpenMobile(false) }, [pathname, setOpenMobile])

  const runQuickAction = (action: () => void) => {
    setOpenMobile(false)
    action()
  }

  const userIsAdmin = isAdmin()
  const navGroups = useMemo(
    (): NavGroup[] => buildNavGroups(t, { workspaceProfile, firstOrgProfile, isAdmin: userIsAdmin, farmOperationsEnabled }),
    [workspaceProfile, firstOrgProfile, t, userIsAdmin, farmOperationsEnabled],
  )
  const quickActionIsVisible = (surfaceId: string) =>
    isWorkspaceSurfaceVisible(workspaceProfile, surfaceId) &&
      (!firstOrgProfile || isFirstOrgSurfaceAdmitted(surfaceId, userIsAdmin))

  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/")

  return (
    <Sidebar collapsible="icon" variant={inWorkspace ? "workspace" : "sidebar"}>
    <aside id="dashboard-navigation" data-testid="dashboard-sidebar" className="ui-workspace-sidebar flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className={cn("ui-sidebar-brand flex h-(--workspace-header-height) shrink-0 items-center justify-between gap-1 border-b border-sidebar-border px-3", isCollapsed && "justify-center px-0")}>
        <CompanySwitcher
          variant="sidebar-header"
          collapsed={isCollapsed}
          className={isCollapsed ? "mx-auto" : "min-w-0 flex-1"}
        />
        {isMobile ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleSidebar}
            aria-label={t("workspaceShell.closeNavigation", { defaultValue: "Close navigation" })}
            className="shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>

      <nav aria-label={t("workspaceShell.navigation", { defaultValue: "Navigation" })}
        className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-2.5", isCollapsed && "gap-1 px-2 [scrollbar-width:none]")}>
        {navGroups.map((group, groupIndex) => {
          const hasProductsAndWarehouse =
            group.items.some((item) => item.surfaceId === "products") &&
            group.items.some((item) => item.surfaceId === "warehouse")
          const visibleItems = hasProductsAndWarehouse
            ? group.items.filter((item) => item.surfaceId !== "inventory")
            : group.items
          const groupKey = group.id || group.items[0]?.surfaceId || ""
          const expanded = !group.label || isCollapsed || !collapsedGroups.includes(groupKey)
          const groupId = `sidebar-category-${groupIndex}`
          return (
          <div key={groupKey}>
            {!isCollapsed && group.label && (
              <button type="button" aria-expanded={expanded} aria-controls={groupId}
                onClick={() => toggleGroup(groupKey)}
                className={cn("mb-1 flex min-h-7 w-full items-center justify-between gap-2 rounded-(--control-radius) px-2.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground pointer-coarse:min-h-11", itemInteraction)}>
                <span className="truncate">{group.label}</span>
                <ChevronDown aria-hidden="true" className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")} />
              </button>
            )}
            <div id={groupId} hidden={!expanded} className="flex flex-col gap-0.5">
              {visibleItems.map((item) => {
                const Icon = item.icon
                const active = isActive(item.href)
                const hasAccess = checkPermission(item.resource, "read").allowed

                const badgeCount = navBadges?.[item.href] ?? 0

                if (hasAccess) {
                  const link = (
                    <Link
                      key={item.href}
                      href={item.href}
                      data-testid={`sidebar-link-${item.href.replace(/^\//, "")}`}
                      aria-label={isCollapsed ? item.label : undefined}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setOpenMobile(false)}
                      onMouseEnter={() => router.prefetch(item.href)}
                      className={cn("group/nav-link", itemLayout, itemInteraction, active ? activeItem : inactiveItem)}
                    >
                      <Icon className="size-4 shrink-0" />
                      {!isCollapsed && (
                        <span className="flex-1 truncate">{item.label}</span>
                      )}
                      {badgeCount > 0 ? (
                        <span
                          className={cn(
                            "inline-flex h-[18px] min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums transition-colors",
                            isCollapsed
                              ? "absolute -top-0.5 -right-0.5 h-4 min-w-4 bg-sidebar-primary px-1 text-sidebar-primary-foreground ring-1 ring-sidebar"
                              : active
                                ? "ml-auto bg-sidebar-primary-foreground/15 text-sidebar-primary-foreground"
                                : "ml-auto bg-sidebar-foreground/10 text-sidebar-foreground/80 group-hover/nav-link:bg-sidebar-foreground/15 group-hover/nav-link:text-sidebar-accent-foreground",
                          )}
                        >
                          {badgeCount > 99 ? "99+" : badgeCount}
                        </span>
                      ) : null}
                    </Link>
                  )
                  return isCollapsed ? (
                    <Tooltip key={item.href} disableHoverablePopup>
                      <TooltipTrigger render={link} delay={250} />
                      <TooltipContent
                        role="tooltip"
                        side="right"
                        sideOffset={8}
                        className="max-w-64 px-2.5 text-[13px] font-medium [overflow-wrap:anywhere]"
                      >
                        {item.label}
                      </TooltipContent>
                    </Tooltip>
                  ) : link
                }

                return (
                  <div
                    key={item.href}
                    data-testid={`sidebar-link-${item.href.replace(/^\//, "")}-locked`}
                    title={isCollapsed ? item.label : undefined}
                    className={cn(itemLayout, "cursor-not-allowed text-sidebar-foreground/50")}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {!isCollapsed && (
                      <>
                        <span className="flex-1 truncate font-medium">{item.label}</span>
                        <Lock className="h-3 w-3 text-muted-foreground" />
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )})}
      </nav>

      <div className={cn(sectionInset, "flex shrink-0 flex-col gap-1 border-t border-sidebar-border py-2 empty:hidden")}>
        {onOpenJournal && quickActionIsVisible("journal") && (
          <button
            type="button"
            onClick={() => runQuickAction(onOpenJournal)}
            title="Open Journal"
            aria-label="Open Journal"
            className={cn(itemLayout, itemInteraction, inactiveItem)}
          >
            <BookMarked className="h-4 w-4 shrink-0" />
            {!isCollapsed && (
              <span className="font-medium">{t("nav.journal")}</span>
            )}
          </button>
        )}

        {onOpenNotebook && quickActionIsVisible("notebook") && (
          <button
            type="button"
            onClick={() => runQuickAction(onOpenNotebook)}
            title="Open Notebook"
            aria-label="Open Notebook"
            className={cn(itemLayout, itemInteraction, inactiveItem)}
          >
            <BookOpen className="h-4 w-4 shrink-0" />
            {!isCollapsed && (
              <span className="font-medium">{t("nav.notebook")}</span>
            )}
          </button>
        )}

        {onOpenAIChat && quickActionIsVisible("ai-assistant") && (
          <button
            type="button"
            onClick={() => runQuickAction(onOpenAIChat)}
            title="Open AI Assistant"
            aria-label="Open AI Assistant"
            aria-pressed={aiChatOpen}
            data-testid="sidebar-open-ai-chat"
            className={cn(itemLayout, itemInteraction, aiChatOpen ? activeItem : inactiveItem)}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            {!isCollapsed && (
              <span className="font-medium">{t("nav.aiAssistant")}</span>
            )}
          </button>
        )}

        {account && !isMobile ? (
          <WorkspaceAccountMenu
            userProfile={account.userProfile}
            onSignOut={account.onSignOut}
            contentWidth={account.contentWidth}
            onContentWidthChange={account.onContentWidthChange}
            collapsed={isCollapsed}
          />
        ) : null}
      </div>
    </aside>
    <SidebarResizeHandle aria-controls="dashboard-navigation" aria-label={t("workspaceShell.resizeNavigation", { defaultValue: "Resize navigation" })} />
    </Sidebar>
  )
}
