/**
 * Lumière's renderer-owned visual vocabulary. Static configs, runtime-merged
 * forms and persisted presentation hosts share these roles; definitions never
 * need to store colours, Tailwind classes or a second theme/schema authority.
 * See docs/plans/erp-ui-design-system-completion-plan.md, section 5.
 */
export const workspaceStyles = {
  /** Shared page header; grid layout & leading accent rule live on [data-ui="page-header"] in workspace.css. */
  pageHeader: "ui-page-header border-b border-divider",
  /** Modal/card form header using vertical flex layout without container-grid overrides. */
  formHeader: "ui-page-header flex flex-col justify-between gap-(--section-gap) border-b border-border pb-(--form-row-gap)",
  pageTitle: "ui-page-title text-foreground",
  pageDescription: "text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]",
  sectionTitle: "text-sm font-semibold leading-6 tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]",
  sectionDescription: "text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]",
  fieldSize: "h-(--control-height) w-full min-w-0 pointer-coarse:min-h-11",
  surface: "rounded-(--panel-radius) border border-border bg-card text-card-foreground",
  emptyNotice: "min-w-0 rounded-(--panel-radius) bg-muted/30 p-(--group-gap) text-sm text-muted-foreground [overflow-wrap:anywhere]",
  formSection: "min-w-0 space-y-(--section-gap)",
  formActions: "ui-form-actions mt-(--group-gap) flex flex-wrap items-center gap-2 border-t border-divider bg-muted/30 px-(--panel-padding) py-3",
  actions: "ui-actions flex min-w-0 flex-wrap items-center gap-2 [&>button]:max-w-full [&>button]:whitespace-normal [&>a]:max-w-full [&>a]:whitespace-normal",
  document: "ui-document min-w-0 rounded-lg border border-border bg-card text-card-foreground shadow-sm",
  metricValue: "font-semibold tracking-tight tabular-nums text-foreground",
  workspaceNav: "ui-tab-strip flex min-w-0 flex-wrap items-center gap-1",
  workspaceLink: "ui-workspace-link inline-flex min-h-8 pointer-coarse:min-h-11 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium whitespace-normal [overflow-wrap:anywhere] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  workspaceLinkActive: "bg-accent text-accent-foreground font-medium shadow-2xs hover:bg-accent hover:text-accent-foreground",
  tabTrigger: "-mb-px h-auto pointer-coarse:min-h-11 min-w-0 max-w-full flex-none rounded-none border-0 border-b-2 border-transparent px-3 py-(--control-padding-y) text-sm font-medium whitespace-normal [overflow-wrap:anywhere] text-muted-foreground transition-colors hover:text-foreground after:hidden data-active:border-primary data-active:text-foreground",
} as const
