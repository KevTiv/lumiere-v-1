"use client"

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronsUpDown, LogOut, Search, Settings, ShieldCheck, X } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { WorkspacePreferences, type ContentWidth } from "./workspace-preferences"
import { Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "../components/popover"
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "../components/sidebar"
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
type WorkspaceTool = "assistant" | "notebook"
interface WorkspaceDock {
  container: HTMLElement | null
  docked: WorkspaceTool | null
  canDock: (tool: WorkspaceTool) => boolean
}

const DOCK_MIN_REM: Record<WorkspaceTool, number> = { assistant: 22.5, notebook: 25 }
// Leave 32rem for work, 4rem for its gutters, and 3rem for icon navigation.
const WORKSPACE_MIN_REM = 32 + 4 + 3

const BREADCRUMB_ROOT_SLUGS = new Set(["dashboard", "overview"])

const BREADCRUMB_WORD_OVERRIDES: Record<string, string> = {
  ai: "AI",
  ap: "AP",
  ar: "AR",
  bom: "BOM",
  boms: "BOMs",
  crm: "CRM",
  csv: "CSV",
  fx: "FX",
  gl: "GL",
  hr: "HR",
  id: "ID",
  iot: "IoT",
  kpi: "KPI",
  kpis: "KPIs",
  mrp: "MRP",
  po: "PO",
  pos: "POS",
  rfq: "RFQ",
  sla: "SLA",
  slas: "SLAs",
  so: "SO",
  sso: "SSO",
  vat: "VAT",
  "3d": "3D",
}

function humanizeBreadcrumbSlug(slug: string): string {
  const trimmed = slug.trim()
  if (!trimmed) return ""
  if (/^\d+$/.test(trimmed)) return `#${trimmed}`
  const words = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[-_\s]+/)
    .filter(Boolean)
  if (words.length === 0) return ""
  return words
    .map((word, index) => {
      const lower = word.toLowerCase()
      const override = BREADCRUMB_WORD_OVERRIDES[lower]
      if (override) return override
      if (index === 0) return lower[0]!.toUpperCase() + lower.slice(1)
      return lower
    })
    .join(" ")
}

function WorkspaceBreadcrumbs({ search }: { search?: string }) {
  const pathname = usePathname()
  const { t } = useTranslation()
  const segments = pathname?.split("/").filter(Boolean) ?? []
  const modulePath = segments.length > 0 ? `/${segments[0]}` : ""
  const navGroups = buildNavGroups(t)
  const matchedGroup = navGroups.find((group) => group.items.some((item) => item.href === modulePath))
  const module = matchedGroup?.items.find((item) => item.href === modulePath)
  if (!module) return null
  const isPrivacySettings = pathname === TENANT_PRIVACY_SETTINGS_PATH

  let subLabel: string | null = null
  if (isPrivacySettings) {
    subLabel = t("settings.tenantPrivacy.title", { defaultValue: "Tenant AI privacy" })
  } else if (segments.length > 1) {
    subLabel = humanizeBreadcrumbSlug(decodeURIComponent(segments[segments.length - 1] ?? "")) || null
  } else if (search) {
    const params = new URLSearchParams(search)
    const rawSlug = params.get("tab") ?? params.get("section")
    const normalized = rawSlug?.trim().toLowerCase()
    if (rawSlug && normalized && !BREADCRUMB_ROOT_SLUGS.has(normalized)) {
      subLabel = humanizeBreadcrumbSlug(rawSlug) || null
    }
  }

  // On top-level root views (no sub-tab/subpage), show the parent domain group instead of
  // repeating the module title already rendered as the page's <h1> directly below.
  if (!subLabel && !matchedGroup?.label) return null

  return (
    <div className="flex min-w-0 items-center gap-2 group-has-[[data-slot=record-breadcrumbs]]/workspace:hidden!">
      <span className="h-4 w-px shrink-0 bg-header-foreground/20" aria-hidden="true" />
      <Breadcrumb
        aria-label={t("workspaceShell.breadcrumb", { defaultValue: "Breadcrumb" })}
        data-testid="workspace-breadcrumbs"
        className="flex min-w-0 items-center gap-1.5 truncate text-sm text-muted-foreground"
      >
        {subLabel ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <Link
              href={module.href}
              className="max-w-36 shrink-0 truncate rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 sm:max-w-48"
            >
              {module.label}
            </Link>
            <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">/</span>
            <span aria-current="page" className="min-w-0 truncate font-medium text-foreground">
              {subLabel}
            </span>
          </span>
        ) : (
          <span className="block max-w-48 truncate text-xs font-medium text-muted-foreground sm:max-w-56">
            {matchedGroup?.label}
          </span>
        )}
      </Breadcrumb>
    </div>
  )
}

function WorkspaceNavigationTrigger() {
  const { isMobile, openMobile, open, forceCollapsed } = useSidebar()
  const { t } = useTranslation()
  return <SidebarTrigger className="size-8" aria-label={t("workspaceShell.toggleNavigation", { defaultValue: "Toggle navigation" })}
    aria-expanded={isMobile ? openMobile : open} aria-controls="dashboard-navigation" data-testid="workspace-navigation-toggle"
    disabled={!isMobile && forceCollapsed} />
}

function MobileCompanySwitcher() {
  const { isMobile, openMobile } = useSidebar()
  return isMobile && !openMobile ? (
    <div className="max-w-36 min-w-0">
      <CompanySwitcher variant="header" className="h-8 max-w-full" />
    </div>
  ) : null
}

function MobileAccountMenu() {
  const { isMobile } = useSidebar()
  const account = useWorkspaceAccount()
  return isMobile && account ? (
    <div className="shrink-0">
      <WorkspaceAccountMenu {...account} collapsed surface="header" />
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
  surface = "sidebar",
}: DashboardAccountProps & {
  contentWidth: ContentWidth
  onContentWidthChange: (next: ContentWidth) => void
  collapsed?: boolean
  surface?: "sidebar" | "header"
}) {
  const { t } = useTranslation()
  const { isMobile, setOpenMobile } = useSidebar()
  const { currentUser, roles, checkPermission, permissionsReady } = useRBAC()
  const [signingOut, setSigningOut] = useState(false)
  const userLabel = accountUserLabel(userProfile) || currentUser?.name?.trim() || t("nav.signedIn")
  const userEmail = userProfile?.email?.trim()
  const roleId = currentUser?.roles[0]
  const roleLabel = roleId ? roles.find((role) => role.id === roleId)?.name || roleId : t("nav.noRole")
  const secondaryLine = userEmail || roleLabel
  const canOpenSettings = checkPermission("dashboard:settings", "read").allowed
  const isHeaderSurface = surface === "header"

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
              "flex items-center gap-2.5 rounded-md text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isHeaderSurface
                ? "size-8 justify-center px-0 text-header-foreground hover:bg-foreground/10 aria-expanded:bg-foreground/10 pointer-coarse:size-11"
                : cn(
                    "w-full px-1 hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent",
                    collapsed ? "h-10 justify-center px-0 pointer-coarse:h-11" : "h-11",
                  ),
            )}
          />
        }
      >
        <span
          className={cn(
            "flex shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            isHeaderSurface
              ? "size-7 bg-primary text-primary-foreground"
              : "size-8 bg-sidebar-primary text-sidebar-primary-foreground",
          )}
        >
          {accountUserInitials(userLabel)}
        </span>
        {!collapsed ? (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium leading-tight text-sidebar-foreground">
                {userLabel}
              </span>
              <span className="mt-0.5 block truncate text-xs leading-tight text-sidebar-foreground/75">
                {secondaryLine}
              </span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-sidebar-foreground/70" />
          </>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        side={isMobile ? "bottom" : "right"}
        align="end"
        sideOffset={isMobile ? 6 : 14}
        className="max-h-[min(var(--available-height),calc(100dvh-1rem))] w-96 max-w-[calc(100vw-1rem)] gap-2 overflow-y-auto overscroll-contain rounded-(--panel-radius) p-4 shadow-xl [&>*]:shrink-0"
      >
        <div className="-mx-4 -mt-4 flex min-w-0 items-center gap-3 border-b bg-primary/5 p-4" data-testid="workspace-user">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground" aria-hidden="true">
            {accountUserInitials(userLabel)}
          </div>
          <div className="min-w-0 flex-1">
            <PopoverTitle className="truncate font-semibold">{userLabel}</PopoverTitle>
            <PopoverDescription className="truncate text-xs">{secondaryLine}</PopoverDescription>
          </div>
          <PopoverClose
            aria-label={t("common.close")}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11"
          >
            <X className="size-4" />
          </PopoverClose>
        </div>
        <WorkspacePreferences contentWidth={contentWidth} onContentWidthChange={onContentWidthChange} />
        <div className="-mx-1 -mb-1 border-t pt-2">
          {permissionsReady && canOpenSettings ? (
            <Link
              href="/settings"
              onClick={() => setOpenMobile(false)}
              data-testid="workspace-account-settings"
              className="flex min-h-9 items-center gap-2.5 rounded-md px-2 text-sm font-medium hover:bg-muted focus-visible:ring-2 pointer-coarse:min-h-11"
            >
              <Settings className="size-4 text-muted-foreground" aria-hidden="true" />
              {t("nav.settings", { defaultValue: "Settings" })}
            </Link>
          ) : null}
          {permissionsReady && checkPermission("organization", "write").allowed && (
            <a className="flex min-h-9 items-center gap-2.5 rounded-md px-2 text-sm font-medium hover:bg-muted focus-visible:ring-2 pointer-coarse:min-h-11"
              href={TENANT_PRIVACY_SETTINGS_PATH}>
              <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
              {t("settings.tenantPrivacy.title", { defaultValue: "Tenant AI privacy" })}
            </a>
          )}
          {onSignOut && (
            <Button variant="ghost" size="sm" className="min-h-9 w-full justify-start gap-2.5 px-2 text-sm text-destructive hover:bg-destructive/10 hover:text-destructive" data-testid="workspace-sign-out"
              disabled={signingOut} onClick={async () => {
                setSigningOut(true)
                try { await onSignOut() } finally { setSigningOut(false) }
              }}>
              <LogOut className="size-4" />{t("nav.signOut")}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** The workspace and dock resize handles occupy the desktop panel gaps. */
export function DashboardWorkspace({ sidebar, children, overlays, dockRequest, notifications, headerTools, onOpenSearch, forceCollapsed = false, search, userProfile, onSignOut }: {
  sidebar: ReactNode | ((collapsed: boolean) => ReactNode)
  children: ReactNode
  overlays?: ReactNode | ((dock: WorkspaceDock) => ReactNode)
  dockRequest?: WorkspaceTool | null
  notifications?: ReactNode
  headerTools?: ReactNode
  onOpenSearch: () => void
  forceCollapsed?: boolean
  search?: string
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
          <SidebarInset className="group/workspace min-h-0 min-w-0 overflow-auto scroll-smooth bg-background md:rounded-2xl md:border md:border-border/70 md:shadow-sm">
            <header data-testid="workspace-header" className="@container sticky top-0 z-20 flex h-(--workspace-header-height) shrink-0 items-center justify-between gap-2 border-b border-border ui-workspace-header bg-header px-3 text-header-foreground sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <WorkspaceNavigationTrigger />
                <WorkspaceBreadcrumbs search={search} />
                <MobileCompanySwitcher />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="ghost" size="sm" onClick={onOpenSearch} aria-label={t("workspaceShell.search", { defaultValue: "Search modules and records" })}
                  data-testid="workspace-search" className="h-8 min-w-0 gap-2 rounded-md border border-border/70 bg-transparent px-2.5 text-header-foreground/75 hover:border-border hover:bg-foreground/10 hover:text-header-foreground pointer-coarse:min-w-11 @lg:w-52 @lg:justify-start">
                  <Search className="size-3.5 shrink-0" />
                  <span className="hidden truncate text-xs @lg:inline">{t("workspaceShell.searchShort", { defaultValue: "Search..." })}</span>
                  <kbd aria-hidden="true" className="ml-auto hidden rounded border border-border/80 bg-foreground/5 px-1.5 py-0.5 font-mono text-[10px] leading-none text-header-foreground/75 @lg:inline-block">{shortcutLabel}</kbd>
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
