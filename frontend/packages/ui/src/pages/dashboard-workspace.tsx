"use client"

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronsUpDown, LogOut, Monitor, Moon, Search, Settings, Sun } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "../components/popover"
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "../components/sidebar"
import { useTheme, type Density, type Theme } from "../components/theme-provider"
import { readPreference, writePreference } from "../lib/theme-storage"
import { cn } from "../lib/utils"
import { AssistantDockResizer } from "./assistant-dock-resizer"
import { HeaderTrailingProvider } from "./dashboard-header"
import { CompanySwitcher } from "../settings/company-switcher"
import { useRBAC } from "../lib/rbac-context"
import { buildNavGroups } from "../lib/navigation-catalog"
import { TENANT_PRIVACY_SETTINGS_PATH } from "../lib/product-surface-catalog"
import { Breadcrumb } from "../components/breadcrumb"

/** Allows the sidebar to remain usable outside the application shell (e.g. previews). */
export const DashboardWorkspaceContext = createContext(false)

const ASSISTANT_WIDTH_KEY = "lumiere-assistant-width"

export interface WorkspaceAccountContextValue extends DashboardAccountProps {
  contentWidth: ContentWidth
  onContentWidthChange: (next: ContentWidth) => void
}

const WorkspaceAccountContext = createContext<WorkspaceAccountContextValue | null>(null)

export function useWorkspaceAccount() {
  return useContext(WorkspaceAccountContext)
}

const CONTENT_WIDTH_KEY = "lumiere-content-width"
type ContentWidth = "centered" | "full"
type WorkspaceTool = "assistant" | "notebook"
interface WorkspaceDock {
  container: HTMLElement | null
  docked: WorkspaceTool | null
  canDock: (tool: WorkspaceTool) => boolean
}

const DOCK_MIN_REM: Record<WorkspaceTool, number> = { assistant: 22.5, notebook: 25 }
// Leave 32rem for work, 4rem for its gutters, and 3rem for icon navigation.
const WORKSPACE_MIN_REM = 32 + 4 + 3

function WorkspaceBreadcrumbs() {
  const pathname = usePathname()
  const { t } = useTranslation()
  const modulePath = pathname?.split("/").slice(0, 2).join("/")
  const module = buildNavGroups(t).flatMap((group) => group.items).find((item) => item.href === modulePath)
  if (!module) return null
  const isPrivacySettings = pathname === TENANT_PRIVACY_SETTINGS_PATH

  return (
    <Breadcrumb
      aria-label={t("workspaceShell.breadcrumb", { defaultValue: "Breadcrumb" })}
      data-testid="workspace-breadcrumbs"
      className="hidden min-w-0 text-xs text-muted-foreground md:block group-has-[[data-slot=record-breadcrumbs]]/workspace:hidden!"
    >
      {pathname === module.href || isPrivacySettings ? (
        <span aria-current="page" className="block max-w-56 truncate font-medium text-foreground">
          {isPrivacySettings ? t("settings.tenantPrivacy.title", { defaultValue: "Tenant AI privacy" }) : module.label}
        </span>
      ) : (
        <Link href={module.href} className="block max-w-56 truncate rounded px-1 py-0.5 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
          {module.label}
        </Link>
      )}
    </Breadcrumb>
  )
}

function WorkspaceNavigationTrigger() {
  const { isMobile, openMobile, open, forceCollapsed } = useSidebar()
  const { t } = useTranslation()
  return <SidebarTrigger aria-label={t("workspaceShell.toggleNavigation", { defaultValue: "Toggle navigation" })}
    aria-expanded={isMobile ? openMobile : open} aria-controls="dashboard-navigation" data-testid="workspace-navigation-toggle"
    disabled={!isMobile && forceCollapsed} />
}

function MobileCompanySwitcher() {
  const { isMobile, openMobile } = useSidebar()
  return isMobile && !openMobile ? <div className="max-w-32 min-w-0"><CompanySwitcher className="h-8 max-w-full py-1" /></div> : null
}

function MobileAccountMenu() {
  const { isMobile } = useSidebar()
  const account = useWorkspaceAccount()
  return isMobile && account ? (
    <div className="w-11 shrink-0">
      <WorkspaceAccountMenu {...account} collapsed />
    </div>
  ) : null
}

export interface DashboardAccountProps {
  userProfile?: { name?: string | null; firstName?: string | null; lastName?: string | null; email?: string | null }
  onSignOut?: () => void | Promise<void>
}

/** Best available human label: full name, then first/last, then email. */
function accountUserLabel(profile: DashboardAccountProps["userProfile"]): string {
  const name = profile?.name?.trim()
  if (name) return name
  const parts = [profile?.firstName, profile?.lastName].map((part) => part?.trim()).filter(Boolean)
  return parts.length ? parts.join(" ") : profile?.email?.trim() ?? ""
}

function accountUserInitials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase()
  return label.slice(0, 2).toUpperCase() || "U"
}

export function WorkspaceAccountMenu({
  userProfile,
  onSignOut,
  contentWidth,
  onContentWidthChange,
  collapsed = false,
}: DashboardAccountProps & {
  contentWidth: ContentWidth
  onContentWidthChange: (next: ContentWidth) => void
  collapsed?: boolean
}) {
  const { theme, setTheme, density, setDensity } = useTheme()
  const { t } = useTranslation()
  const { isMobile, preferredOpen, setOpen, setOpenMobile } = useSidebar()
  const { currentUser, roles, checkPermission, permissionsReady } = useRBAC()
  const [signingOut, setSigningOut] = useState(false)
  const userLabel = accountUserLabel(userProfile) || currentUser?.name?.trim() || t("nav.signedIn")
  const userEmail = userProfile?.email?.trim()
  const roleId = currentUser?.roles[0]
  const roleLabel = roleId ? roles.find((role) => role.id === roleId)?.name || roleId : t("nav.noRole")
  const secondaryLine = userEmail || roleLabel
  const canOpenSettings = checkPermission("dashboard:settings", "read").allowed
  const modes: { value: Theme; label: string; icon: typeof Sun }[] = [
    { value: "system", label: t("workspaceShell.system", { defaultValue: "System" }), icon: Monitor },
    { value: "light", label: t("workspaceShell.light", { defaultValue: "Light" }), icon: Sun },
    { value: "dark", label: t("workspaceShell.dark", { defaultValue: "Dark" }), icon: Moon },
  ]
  const densities: { value: Density; label: string }[] = [
    { value: "comfortable", label: t("workspaceShell.comfortable", { defaultValue: "Comfortable" }) },
    { value: "compact", label: t("workspaceShell.compact", { defaultValue: "Compact" }) },
  ]

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid="workspace-account-menu"
            aria-label={t("workspaceShell.accountAndPreferences", { defaultValue: "Account and preferences" })}
            title={collapsed ? userLabel : undefined}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-md px-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted",
              collapsed ? "h-10 justify-center px-0 pointer-coarse:h-11" : "h-11",
            )}
          />
        }
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">
          {accountUserInitials(userLabel)}
        </span>
        {!collapsed ? (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium leading-tight text-sidebar-foreground">
                {userLabel}
              </span>
              <span className="block truncate text-[11.5px] leading-tight text-muted-foreground">
                {secondaryLine}
              </span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side={isMobile ? "bottom" : "top"} align={isMobile ? "end" : "start"} sideOffset={6} className="w-[268px] gap-0 p-1">
        <div className="flex min-w-0 items-center gap-2.5 px-2 py-2" data-testid="workspace-user">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {accountUserInitials(userLabel)}
          </div>
          <div className="min-w-0">
            <PopoverTitle className="truncate text-[13px] font-medium">{userLabel}</PopoverTitle>
            <PopoverDescription className="truncate text-xs">{secondaryLine}</PopoverDescription>
          </div>
        </div>
        {permissionsReady && canOpenSettings ? (
          <Link
            href="/settings"
            onClick={() => setOpenMobile(false)}
            data-testid="workspace-account-settings"
            className="flex min-h-8 items-center gap-2 rounded-sm px-2 text-sm hover:bg-muted focus-visible:ring-2"
          >
            <Settings className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {t("nav.settings", { defaultValue: "Settings" })}
          </Link>
        ) : null}
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">{t("workspaceShell.appearance", { defaultValue: "Appearance" })}</legend>
          <div className="grid grid-cols-3 gap-1">
            {modes.map(({ value, label, icon: Icon }) => (
              <Button key={value} size="sm" variant={theme === value ? "secondary" : "outline"}
                aria-pressed={theme === value} onClick={() => setTheme(value)}>
                <Icon className="size-3.5" />{label}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">{t("workspaceShell.density", { defaultValue: "Density" })}</legend>
          <div className="grid grid-cols-2 gap-1">
            {densities.map(({ value, label }) => (
              <Button key={value} size="sm" variant={density === value ? "secondary" : "outline"}
                aria-pressed={density === value} onClick={() => setDensity(value)}
                data-testid={`workspace-density-${value}`}>
                {label}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset className="hidden space-y-2 md:block">
          <legend className="text-xs font-medium">{t("workspaceShell.contentWidth")}</legend>
          <div className="grid grid-cols-2 gap-1">
            <Button size="sm" variant={contentWidth === "centered" ? "secondary" : "outline"}
              aria-pressed={contentWidth === "centered"} onClick={() => onContentWidthChange("centered")}>
              {t("workspaceShell.centered", { defaultValue: "Centered" })}
            </Button>
            <Button size="sm" variant={contentWidth === "full" ? "secondary" : "outline"}
              aria-pressed={contentWidth === "full"} onClick={() => onContentWidthChange("full")}>
              {t("workspaceShell.fullWidth", { defaultValue: "Full width" })}
            </Button>
          </div>
        </fieldset>
        <fieldset className="hidden space-y-2 md:block">
          <legend className="text-xs font-medium">{t("workspaceShell.navigation", { defaultValue: "Navigation" })}</legend>
          <div className="grid grid-cols-2 gap-1">
            <Button size="sm" variant={preferredOpen ? "secondary" : "outline"} aria-pressed={preferredOpen}
              onClick={() => setOpen(true)}>{t("workspaceShell.expanded", { defaultValue: "Expanded" })}</Button>
            <Button size="sm" variant={!preferredOpen ? "secondary" : "outline"} aria-pressed={!preferredOpen}
              onClick={() => setOpen(false)}>{t("workspaceShell.compact", { defaultValue: "Compact" })}</Button>
          </div>
        </fieldset>
        {permissionsReady && checkPermission("organization", "write").allowed && (
          <a className="rounded text-sm font-medium underline underline-offset-2 focus-visible:ring-2"
            href={TENANT_PRIVACY_SETTINGS_PATH}>
            {t("settings.tenantPrivacy.title", { defaultValue: "Tenant AI privacy" })}
          </a>
        )}
        {onSignOut && <div className="border-t pt-3">
          <Button variant="outline" size="sm" className="w-full justify-start" data-testid="workspace-sign-out"
            disabled={signingOut} onClick={async () => {
              setSigningOut(true)
              try { await onSignOut() } finally { setSigningOut(false) }
            }}>
            <LogOut className="size-4" />{t("nav.signOut")}
          </Button>
        </div>}
      </PopoverContent>
    </Popover>
  )
}

/** Shared shell composition, inspired by Linear's flush split-pane sidebar and crisp inset canvas. */
export function DashboardWorkspace({ sidebar, children, overlays, dockRequest, notifications, headerTools, onOpenSearch, forceCollapsed = false, userProfile, onSignOut }: {
  sidebar: ReactNode | ((collapsed: boolean) => ReactNode)
  children: ReactNode
  overlays?: ReactNode | ((dock: WorkspaceDock) => ReactNode)
  dockRequest?: WorkspaceTool | null
  notifications?: ReactNode
  headerTools?: ReactNode
  onOpenSearch: () => void
  forceCollapsed?: boolean
} & DashboardAccountProps) {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const { t } = useTranslation()
  const [width, setWidth] = useState<ContentWidth>("centered")
  const [shortcutLabel, setShortcutLabel] = useState("⌘K")
  const shell = useRef<HTMLDivElement>(null)
  const [dockContainer, setDockContainer] = useState<HTMLDivElement | null>(null)
  const [space, setSpace] = useState({ available: 0, root: 16, viewport: 0 })
  const [preferredWidth, setPreferredWidth] = useState(0)
  const managesTools = typeof overlays === "function"

  const handleWidthChange = (next: ContentWidth) => {
    setWidth(next)
    writePreference(CONTENT_WIDTH_KEY, next)
  }

  useEffect(() => {
    if (typeof navigator !== "undefined" && !/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
      setShortcutLabel("Ctrl K")
    }
  }, [])

  useEffect(() => {
    const element = shell.current
    if (!managesTools || !element) return
    const measure = () => {
      const styles = getComputedStyle(element)
      const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize)
      const contentWidth = element.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight)
      // Reserve the gutters between the sidebar, workspace, and prospective dock.
      const panelGap = parseFloat(styles.columnGap) || 0
      setSpace({ available: contentWidth - 2 * panelGap - 4, root: rootSize, viewport: window.innerWidth })
    }
    measure()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    observer?.observe(element)
    window.addEventListener("resize", measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [managesTools])

  const room = Math.floor(space.available - WORKSPACE_MIN_REM * space.root)
  const minWidth = Math.ceil(DOCK_MIN_REM.assistant * space.root)
  const maxWidth = Math.min(room, Math.floor(space.viewport / 2))
  const canDock = (tool: WorkspaceTool) => tool === "assistant" ? maxWidth >= minWidth : room >= DOCK_MIN_REM[tool] * space.root
  const clampWidth = (value: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(value)))
  const assistantWidth = clampWidth(preferredWidth)
  const resizeAssistant = (value: number, commit: boolean) => {
    const next = clampWidth(value)
    setPreferredWidth(next)
    if (commit) writePreference(ASSISTANT_WIDTH_KEY, String(next))
  }
  const docked = dockRequest && canDock(dockRequest) ? dockRequest : null
  const collapseNavigation = forceCollapsed || docked !== null

  useEffect(() => {
    // SidebarProvider already owns the sidebar cookie; read the same preference.
    const persistedSidebar = document.cookie.split("; ").find((entry) => entry.startsWith("sidebar_state="))
    if (persistedSidebar) setSidebarOpen(persistedSidebar.split("=")[1] !== "false")
    const assistant = Number(readPreference(ASSISTANT_WIDTH_KEY))
    if (Number.isSafeInteger(assistant) && assistant > 0) setPreferredWidth(assistant)
    const persistedWidth = readPreference(CONTENT_WIDTH_KEY)
    if (persistedWidth === "centered" || persistedWidth === "full") setWidth(persistedWidth)
  }, [])

  return (
    <DashboardWorkspaceContext value={true}>
      <WorkspaceAccountContext value={{ userProfile, onSignOut, contentWidth: width, onContentWidthChange: handleWidthChange }}>
      <SidebarProvider ref={shell} resizable open={sidebarOpen} onOpenChange={setSidebarOpen} forceCollapsed={collapseNavigation}
        className="h-svh min-h-0 overflow-hidden bg-muted/20 text-foreground md:gap-3 md:p-3">
        <div data-testid="erp-workspace-stack" className="relative isolate flex min-h-0 min-w-0 flex-1 md:gap-3">
          {typeof sidebar === "function" ? sidebar(collapseNavigation) : sidebar}
          <SidebarInset className="group/workspace min-h-0 min-w-0 overflow-auto scroll-smooth bg-background [--workspace-header-height:3rem] md:rounded-2xl md:border md:border-border/70 md:shadow-sm">
            <header data-testid="workspace-header" className="@container sticky top-0 z-20 flex h-(--workspace-header-height) shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-3 backdrop-blur-sm sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <WorkspaceNavigationTrigger />
                <span className="h-4 w-px bg-divider" aria-hidden="true" />
                <WorkspaceBreadcrumbs />
                <MobileCompanySwitcher />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="sm" onClick={onOpenSearch} aria-label={t("workspaceShell.search", { defaultValue: "Search modules and records" })}
                  data-testid="workspace-search" className="h-8 min-w-0 gap-2 border border-transparent text-muted-foreground hover:border-border/60 hover:bg-muted/60 pointer-coarse:min-w-11 @lg:w-52 @lg:justify-start">
                  <Search className="size-3.5 shrink-0" />
                  <span className="hidden truncate text-xs @lg:inline">{t("workspaceShell.searchShort", { defaultValue: "Search..." })}</span>
                  <kbd aria-hidden="true" className="ml-auto hidden rounded border border-border/80 bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground @lg:inline-block">{shortcutLabel}</kbd>
                </Button>
                {headerTools}
                {notifications}
                <MobileAccountMenu />
              </div>
            </header>
            <HeaderTrailingProvider value={null}>
              <div data-testid="workspace-content" data-content-width={width}
                className={cn("ui-workspace-content mx-auto w-full min-w-0 flex-1 px-4 py-4 sm:px-6 lg:px-7 lg:py-6", width === "centered" && "max-w-[1600px]")}>
                {children}
              </div>
            </HeaderTrailingProvider>
          </SidebarInset>
          {docked === "assistant" && maxWidth > minWidth ? (
            <AssistantDockResizer min={minWidth} max={maxWidth} width={assistantWidth} onResize={resizeAssistant} />
          ) : null}
        </div>
        {managesTools && <div
          ref={setDockContainer}
          data-testid="workspace-tool-host"
          data-docked={docked ?? undefined}
          className={cn(
            "min-h-0 min-w-0",
            docked ? "relative flex-none overflow-hidden bg-background md:rounded-2xl md:border md:border-border/70 md:shadow-sm" : "contents",
          )}
          style={docked ? { width: docked === "assistant" ? assistantWidth : `${DOCK_MIN_REM[docked]}rem` } : undefined}
        />}
        {typeof overlays === "function" ? overlays({ container: dockContainer, docked, canDock }) : overlays}
      </SidebarProvider>
      </WorkspaceAccountContext>
    </DashboardWorkspaceContext>
  )
}
