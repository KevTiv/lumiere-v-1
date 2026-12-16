"use client"

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactElement } from "react"
import { useRouter } from "next/navigation"
import { defaultFilter } from "cmdk"
import {
  BookOpen,
  Sparkles,
  BookMarked,
  Clock,
  FilePlus2,
  Moon,
  Receipt,
  Rows3,
  ShoppingCart,
  Sun,
} from "lucide-react"
import { useTranslation, i18n } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@/lib/rbac-context"
import { buildNavGroups, type NavGroup } from "../lib/navigation-catalog"
import { QUICK_CREATE_TARGETS, quickCreateHref } from "../lib/quick-create"
import {
  pushRecentCommand,
  readRecentCommands,
  readRecentWorkflowKeys,
  rememberWorkflow,
  recentCommandsStorageKey,
  type RecentCommandItem,
} from "../lib/recent-commands"
import { isRecordSearchQuery, normalizeSearchText, scoreSearchMatch, MATCH_EXACT } from "../lib/record-search"
import { useWorkspaceScope } from "../lib/use-workspace-queue-links"
import { useCommandWorkflows } from "../lib/command-workflows"
import { buildCommandWorkspaceLinks } from "../lib/command-workspace-links"
import { RecordSearchResults, type RecordSearchSummary } from "./erp-command-palette-records"
import { useWorkspaceProfile } from "../lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible } from "../lib/workspace-profile"
import { isFirstOrgSurfaceAdmitted } from "../lib/product-surface-catalog"
import { useOptionalTheme } from "../components/theme-provider"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "../components/command"

export { pushRecentCommand, readRecentCommands, recentCommandsStorageKey, type RecentCommandItem }

function filterCommand(value: string, query: string, keywords?: string[]) {
  // Already ranked by the record source. Register with cmdk for keyboard selection.
  if (value.startsWith("record:")) return 1
  if (!value.startsWith("workflow:")) return defaultFilter(value, query, keywords)
  // Match complete aliases independently. Concatenating them makes exact phrases rank as fuzzy hits.
  const scores = keywords?.map((term) => scoreSearchMatch(query, term)) ?? []
  return Math.max(0, ...scores) / MATCH_EXACT
}

export interface ErpCommandPaletteProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onOpenAIChat?: () => void
  onOpenNotebook?: () => void
  onOpenJournal?: () => void
  onWorkflowSelect?: (key: string, href: string) => void
  onEmptySearch?: () => void
  /** Apply the fail-closed first-test-organization product admission profile. */
  firstOrgProfile?: boolean
  farmOperationsEnabled?: boolean
  /** Record page of a model (e.g. `recordPageHref`); models with no page fall back to their module tab. */
  recordHref?: (model: string, id: string) => string | undefined
  /** Return null for ordinary searches. A recognized action owns the lookup, including on denial. */
  renderWorkflowResults?: (options: {
    query: string
    t: (key: string, options: { defaultValue: string }) => string
    allowedSurfaceIds: ReadonlySet<string>
    onNavigate: (href: string, workflowKey?: string) => void
    onSummary: (summary: RecordSearchSummary) => void
  }) => ReactElement | null
}

export function ErpCommandPalette({
  open: controlledOpen,
  onOpenChange,
  onOpenAIChat,
  onOpenNotebook,
  onOpenJournal,
  onWorkflowSelect,
  onEmptySearch,
  firstOrgProfile = false,
  farmOperationsEnabled = false,
  recordHref,
  renderWorkflowResults,
}: ErpCommandPaletteProps) {
  const [internalOpen, setOpenState] = useState(false)
  const open = controlledOpen ?? internalOpen
  const [search, setSearch] = useState("")
  const deferredSearch = useDeferredValue(search)
  const [recentItems, setRecentItems] = useState<RecentCommandItem[]>([])
  const [recordSummary, setRecordSummary] = useState<RecordSearchSummary | null>(null)
  const emptyMessage = useRef<HTMLDivElement>(null)
  const { organizationId } = useErpSession()
  const scope = useWorkspaceScope()
  const scopeKey = scope ? JSON.stringify([scope.identity, scope.organizationId, scope.companyId]) : ""
  const themeCtx = useOptionalTheme()
  const setOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next
    // Count once on dismissal, never on a transient prefix or a failed lookup.
    if (open && !value && search.trim() && emptyMessage.current) onEmptySearch?.()
    setOpenState(value)
    onOpenChange?.(value)
    // The next opening starts from an empty query.
    setSearch("")
    setRecordSummary(null)
  }, [onOpenChange, open, onEmptySearch, search])
  const router = useRouter()
  const { checkPermission, isAdmin, permissionsReady } = useRBAC()
  const { t } = useTranslation()

  // Load organization-scoped recent items when palette opens or organization changes.
  useEffect(() => {
    if (open) setRecentItems(readRecentCommands(organizationId))
  }, [open, organizationId])

  const workspaceProfile = useWorkspaceProfile()
  const userIsAdmin = isAdmin()
  const navGroups = useMemo(
    (): NavGroup[] => buildNavGroups(t, { workspaceProfile, firstOrgProfile, isAdmin: userIsAdmin, farmOperationsEnabled }),
    [workspaceProfile, firstOrgProfile, t, userIsAdmin, farmOperationsEnabled],
  )
  const quickActionIsVisible = useCallback(
    (surfaceId: string) =>
      isWorkspaceSurfaceVisible(workspaceProfile, surfaceId) &&
      (!firstOrgProfile || isFirstOrgSurfaceAdmitted(surfaceId, userIsAdmin)),
    [workspaceProfile, firstOrgProfile, userIsAdmin],
  )

  const accessibleNavGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => checkPermission(item.resource, "read").allowed),
        }))
        .filter((group) => group.items.length > 0),
    [checkPermission, navGroups],
  )

  const allowedResourceKey = accessibleNavGroups
    .flatMap((group) => group.items.map((item) => item.resource))
    .sort()
    .join("\n")
  const allowedResources = useMemo(() => new Set(allowedResourceKey.split("\n")), [allowedResourceKey])
  const allowedSurfaceKey = accessibleNavGroups
    .flatMap((group) => group.items.map((item) => item.surfaceId))
    .sort()
    .join("\n")
  const allowedSurfaceIds = useMemo(() => new Set(allowedSurfaceKey.split("\n")), [allowedSurfaceKey])
  const workspaceLinks = useMemo(
    () => buildCommandWorkspaceLinks(accessibleNavGroups, t),
    [accessibleNavGroups, t],
  )
  const workflows = useCommandWorkflows(accessibleNavGroups, open)
  const recentKeys = useMemo(() => open ? readRecentWorkflowKeys(scopeKey) : [], [open, scopeKey])
  const recentWorkflows = recentKeys.flatMap((key) => workflows.filter((item) => item.key === key))
  const query = normalizeSearchText(search)
  const workflowItems = query
    ? workflows.filter((item) => [item.label, ...item.aliases].some((term) => normalizeSearchText(term).includes(query)))
    : workflows.filter((item) => item.myWork && !recentKeys.includes(item.key)).slice(0, 4)
  // An exact workflow phrase has a destination even without any matching records.
  const exactWorkflow = query.length > 0 && workflowItems.some((item) =>
    [item.label, ...item.aliases].some((term) => normalizeSearchText(term) === query),
  )
  const recordSearchActive =
    open && scope != null && search === deferredSearch && isRecordSearchQuery(search) && !exactWorkflow
  const allowedHrefs = new Set([
    ...accessibleNavGroups.flatMap((group) => group.items.map(({ href }) => href)),
    ...workspaceLinks.map(({ href }) => href),
  ])
  const visibleRecents = recentItems.filter(({ href }) =>
    allowedHrefs.has(href) && !recentWorkflows.some((workflow) => workflow.href === href),
  )
  useEffect(() => {
    if (!recordSearchActive) setRecordSummary(null)
  }, [recordSearchActive])
  const resolveRecordHref = useCallback(
    (model: string, id: string) => recordHref?.(model, id),
    [recordHref],
  )
  const showEmpty = search === deferredSearch && (!recordSearchActive ||
    (recordSummary != null && !recordSummary.loading && !recordSummary.failed && recordSummary.count === 0))

  const runAction = useCallback((action: () => void) => {
    setOpen(false)
    action()
  }, [setOpen])

  const navigate = useCallback(
    (href: string, label?: string) => {
      if (label) {
        setRecentItems(pushRecentCommand({ label, href }, organizationId))
      }
      setOpen(false)
      router.push(href)
    },
    [organizationId, router, setOpen],
  )

  const openWorkflow = (key: string) => {
    const destination = workflows.find((item) => item.key === key)
    if (!destination || !scopeKey) return
    rememberWorkflow(scopeKey, key)
    onWorkflowSelect?.(key, destination.href)
    navigate(destination.href)
  }

  const navigateRecord = (href: string, key?: string) => {
    if (key) onWorkflowSelect?.(key, href)
    navigate(href)
  }
  const workflowResults = recordSearchActive
    ? renderWorkflowResults?.({ query: deferredSearch, t, allowedSurfaceIds, onNavigate: navigateRecord, onSummary: setRecordSummary })
    : null

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setOpen((prev) => !prev)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [setOpen])

  const visibleAiChat = quickActionIsVisible("ai-assistant") ? onOpenAIChat : undefined
  const visibleNotebook = quickActionIsVisible("notebook") ? onOpenNotebook : undefined
  const visibleJournal = quickActionIsVisible("journal") ? onOpenJournal : undefined
  const hasQuickActions = visibleAiChat || visibleNotebook || visibleJournal

  const quickCreates = useMemo(() => {
    if (permissionsReady === false || organizationId == null || organizationId <= 0) return []
    const actions = {
      invoice: { label: t("commandPalette.quickCreate.invoice", { defaultValue: "New customer invoice" }), keywords: "create invoice ar billing", icon: FilePlus2 },
      bill: { label: t("commandPalette.quickCreate.bill", { defaultValue: "New vendor bill" }), keywords: "create bill ap payable", icon: FilePlus2 },
      expense: { label: t("commandPalette.quickCreate.expense", { defaultValue: "New expense" }), keywords: "create expense receipt spend", icon: Receipt },
      salesOrder: { label: t("commandPalette.quickCreate.salesOrder", { defaultValue: "New sales order" }), keywords: "create quote order sales", icon: ShoppingCart },
    }
    const standard = (Object.keys(actions) as Array<keyof typeof actions>).flatMap((action) => {
      const { module, resource } = QUICK_CREATE_TARGETS[action]
      return allowedSurfaceIds.has(module) &&
        checkPermission(resource, "read").allowed && checkPermission(resource, "create").allowed
        ? [{ ...actions[action], href: quickCreateHref(action) }]
        : []
    })
    const extras: Array<{ label: string; keywords: string; icon: typeof FilePlus2; href: string }> = []
    if (
      allowedSurfaceIds.has("accounting") &&
      checkPermission("account_move", "read").allowed &&
      checkPermission("account_move", "create").allowed
    ) {
      extras.push({
        label: t("accounting.actions.newEntry", { defaultValue: "New journal entry" }),
        keywords: "create journal entry gl ledger accounting",
        icon: FilePlus2,
        href: "/accounting?tab=journal-entries",
      })
    }
    if (
      allowedSurfaceIds.has("purchasing") &&
      checkPermission("purchase_order", "read").allowed &&
      checkPermission("purchase_order", "create").allowed
    ) {
      extras.push({
        label: t("purchasing.blanket.newOrder", { defaultValue: "New blanket order" }),
        keywords: "create blanket order purchasing vendor commitment",
        icon: ShoppingCart,
        href: "/purchasing?tab=blanket",
      })
    }
    return [...standard, ...extras]
  }, [allowedSurfaceIds, checkPermission, organizationId, permissionsReady, t])

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={i18n.t("ui.pages.erpCommandPalette.commandPalette")}
      description={i18n.t("ui.pages.erpCommandPalette.searchModulesQuickActionsAndRecords")}
      data-testid="erp-command-palette"
    >
      <Command filter={filterCommand}>
        <CommandInput
          placeholder={t("commandPalette.workflows.placeholder", { defaultValue: "Search workflows, actions and records..." })}
          value={search}
          onValueChange={setSearch}
        />
        <CommandList>
          {showEmpty ? <CommandEmpty ref={emptyMessage}>{i18n.t("ui.pages.erpCommandPalette.noResultsFound")}</CommandEmpty> : null}

          {!query && (visibleRecents.length > 0 || recentWorkflows.length > 0) ? (
            <>
              <CommandGroup heading={t("commandPalette.recent.heading", { defaultValue: "Recent" })}>
                {recentWorkflows.map((item) => (
                  <CommandItem key={item.key} value={`recent-workflow:${item.key}`} onSelect={() => openWorkflow(item.key)}>
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    {item.label}
                  </CommandItem>
                ))}
                {visibleRecents.map((item) => (
                  <CommandItem
                    key={item.href}
                    value={`recent ${item.label} ${item.href}`}
                    onSelect={() => navigate(item.href, item.label)}
                  >
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    {item.label}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}

          {workflowItems.length > 0 ? (
            <CommandGroup
              heading={query
                ? t("commandPalette.workflows.heading", { defaultValue: "Workflows" })
                : t("commandPalette.workflows.myWork", { defaultValue: "My work" })}
            >
              {workflowItems.map((item) => (
                <CommandItem
                  key={item.key}
                  value={`workflow:${item.key}`}
                  keywords={[item.label, ...item.aliases]}
                  onSelect={() => openWorkflow(item.key)}
                >
                  <item.icon className="h-4 w-4" />
                  {item.label}
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}

          {workflowResults ?? (recordSearchActive && organizationId != null ? (
            <RecordSearchResults
              key={scopeKey}
              organizationId={BigInt(organizationId)}
              query={deferredSearch}
              allowedResources={allowedResources}
              allowedSurfaceIds={allowedSurfaceIds}
              recordHref={resolveRecordHref}
              onNavigate={navigateRecord}
              onSummary={setRecordSummary}
            />
          ) : null)}

          {isRecordSearchQuery(search) && workspaceLinks.length > 0 ? (
            <CommandGroup heading={t("commandPalette.workspaces.heading", { defaultValue: "Go to workspace" })}>
              {workspaceLinks.map((item) => {
                const Icon = item.icon
                return (
                  <CommandItem
                    key={item.href}
                    value={`${item.label} ${item.href} ${item.keywords}`}
                    onSelect={() => navigate(item.href, item.label)}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          ) : null}

          {quickCreates.length > 0 ? (
            <>
              <CommandGroup heading={t("commandPalette.quickCreate.heading", { defaultValue: "Quick Create" })}>
                {quickCreates.map((item) => {
                  const Icon = item.icon
                  return (
                    <CommandItem
                      key={item.href}
                      value={`${item.label} ${item.keywords}`}
                      onSelect={() => navigate(item.href)}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}

          {hasQuickActions ? (
            <>
              <CommandGroup heading="Quick Actions">
                {visibleAiChat ? (
                  <CommandItem
                    value={`${t("nav.aiAssistant")} ai assistant`}
                    onSelect={() => runAction(visibleAiChat)}
                  >
                    <Sparkles className="h-4 w-4" />
                    {t("nav.aiAssistant")}
                  </CommandItem>
                ) : null}
                {visibleNotebook ? (
                  <CommandItem
                    value={`${t("nav.notebook")} notebook`}
                    onSelect={() => runAction(visibleNotebook)}
                  >
                    <BookOpen className="h-4 w-4" />
                    {t("nav.notebook")}
                  </CommandItem>
                ) : null}
                {visibleJournal ? (
                  <CommandItem
                    value={`${t("nav.journal")} journal`}
                    onSelect={() => runAction(visibleJournal)}
                  >
                    <BookMarked className="h-4 w-4" />
                    {t("nav.journal")}
                  </CommandItem>
                ) : null}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}

          {accessibleNavGroups.map((group, groupIndex) => (
            <CommandGroup
              key={group.label ?? `nav-group-${groupIndex}`}
              heading={group.label ?? t("commandPalette.navigation")}
            >
              {group.items.map((item) => {
                if (query && workflowItems.some((workflow) => workflow.href === item.href)) return null
                const Icon = item.icon
                return (
                  <CommandItem
                    key={item.href}
                    value={`${item.label} ${item.href}`}
                    onSelect={() => navigate(item.href, item.label)}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          ))}

          {themeCtx ? (
            <>
              <CommandSeparator />
              <CommandGroup heading={t("commandPalette.preferences.heading", { defaultValue: "Preferences" })}>
                <CommandItem
                  value="toggle theme dark mode light mode appearance"
                  onSelect={() => runAction(() => themeCtx.setTheme(themeCtx.resolvedTheme === "dark" ? "light" : "dark"))}
                >
                  {themeCtx.resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  {themeCtx.resolvedTheme === "dark"
                    ? t("commandPalette.preferences.lightMode", { defaultValue: "Switch to light mode" })
                    : t("commandPalette.preferences.darkMode", { defaultValue: "Switch to dark mode" })}
                  <CommandShortcut>{themeCtx.resolvedTheme === "dark" ? "Light" : "Dark"}</CommandShortcut>
                </CommandItem>
                <CommandItem
                  value="toggle density compact comfortable table spacing"
                  onSelect={() => runAction(() => themeCtx.setDensity(themeCtx.density === "compact" ? "comfortable" : "compact"))}
                >
                  <Rows3 className="h-4 w-4" />
                  {themeCtx.density === "compact"
                    ? t("commandPalette.preferences.comfortableDensity", { defaultValue: "Switch to comfortable density" })
                    : t("commandPalette.preferences.compactDensity", { defaultValue: "Switch to compact density" })}
                  <CommandShortcut>{themeCtx.density === "compact" ? "Comfortable" : "Compact"}</CommandShortcut>
                </CommandItem>
              </CommandGroup>
            </>
          ) : null}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
