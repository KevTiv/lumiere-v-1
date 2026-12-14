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
  ChevronLeft,
  Menu,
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
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../components/hover-card"
import { NavigationPagePreview } from "./navigation-page-preview"
import { DashboardWorkspaceContext } from "./dashboard-workspace"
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
  const { state, isMobile, toggleSidebar, setOpenMobile, forceCollapsed } = useSidebar()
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
  const inactiveItem = "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
  const activeItem = "bg-sidebar-accent text-sidebar-accent-foreground"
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
    <aside id="dashboard-navigation" data-testid="dashboard-sidebar" className="flex h-full min-h-0 min-w-0 flex-col text-sidebar-foreground">
      <div className={cn("flex h-12 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border", isCollapsed ? "justify-center" : sectionInset)}>
        {!isCollapsed && (
          <span className="truncate text-sm font-semibold tracking-[-0.01em] text-sidebar-foreground">{t("nav.erpSystem")}</span>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleSidebar}
          disabled={!isMobile && forceCollapsed}
          aria-label={isMobile ? t("workspaceShell.closeNavigation", { defaultValue: "Close navigation" }) : isCollapsed ? t("workspaceShell.expandNavigation", { defaultValue: "Expand navigation" }) : t("workspaceShell.collapseNavigation", { defaultValue: "Collapse navigation" })}
          className={cn("size-9 rounded-lg focus-visible:ring-sidebar-ring focus-visible:ring-offset-sidebar pointer-coarse:size-11", inactiveItem)}
        >
          {isMobile ? <X className="size-4" /> : isCollapsed ? <Menu className="size-4" /> : <ChevronLeft className="size-4" />}
        </Button>
      </div>

      <div className={cn(sectionInset, "pt-2 empty:hidden")}>
        <CompanySwitcher collapsed={isCollapsed} className={isCollapsed ? "mx-auto size-9 justify-center p-0 pointer-coarse:size-11" : undefined} />
      </div>

      <nav aria-label={t("workspaceShell.navigation", { defaultValue: "Navigation" })}
        className={cn(sectionInset, "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain py-2",
          isCollapsed ? "gap-1 [scrollbar-width:none]" : "gap-3")}>
        {navGroups.map((group, groupIndex) => {
          const groupKey = group.items[0]!.surfaceId
          const expanded = !group.label || isCollapsed || !collapsedGroups.includes(groupKey)
          const groupId = `sidebar-category-${groupIndex}`
          return (
          <div key={groupKey}>
            {!isCollapsed && group.label && (
              <button type="button" aria-expanded={expanded} aria-controls={groupId}
                onClick={() => toggleGroup(groupKey)}
                className={cn("mb-1 flex min-h-(--control-height-sm) w-full items-center justify-between gap-2 rounded-(--control-radius) px-2.5 text-xs font-medium pointer-coarse:min-h-11", itemInteraction, inactiveItem)}>
                <span className="truncate">{group.label}</span>
                <ChevronDown aria-hidden="true" className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")} />
              </button>
            )}
            <div id={groupId} hidden={!expanded} className="flex flex-col gap-0.5">
              {group.items.map((item) => {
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
                      className={cn(itemLayout, itemInteraction, active ? activeItem : inactiveItem)}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!isCollapsed && (
                        <span className="truncate font-medium flex-1">{item.label}</span>
                      )}
                      {badgeCount > 0 ? (
                        <span
                          className={cn(
                            "inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground",
                            isCollapsed ? "absolute end-0 top-0 h-4 min-w-4 px-1" : "ms-auto",
                          )}
                        >
                          {badgeCount > 99 ? "99+" : badgeCount}
                        </span>
                      ) : null}
                    </Link>
                  )
                  return isCollapsed ? (
                    <HoverCard key={item.href}>
                      <HoverCardTrigger render={link} delay={250} closeDelay={100} />
                      <HoverCardContent side="right" align="start" alignOffset={0} sideOffset={8}
                        positionerClassName="pointer-events-none"
                        className="pointer-events-none w-80 overflow-hidden p-0" data-testid="sidebar-page-preview">
                        <div className="flex items-center gap-2 px-3 py-2.5">
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium">{item.label}</span>
                        </div>
                        <NavigationPagePreview item={item} />
                      </HoverCardContent>
                    </HoverCard>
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
                        <span className="text-sm font-medium truncate flex-1">{item.label}</span>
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
              <span className="text-sm font-medium">{t("nav.journal")}</span>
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
              <span className="text-sm font-medium">{t("nav.notebook")}</span>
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
              <span className="text-sm font-medium">{t("nav.aiAssistant")}</span>
            )}
          </button>
        )}
      </div>

      <SidebarResizeHandle aria-controls="dashboard-navigation" aria-label={t("workspaceShell.resizeNavigation", { defaultValue: "Resize navigation" })} />
    </aside>
    </Sidebar>
  )
}
