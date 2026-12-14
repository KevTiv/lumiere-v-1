/**
 * Lumière's renderer-owned visual vocabulary. Static configs, runtime-merged
 * forms and persisted presentation hosts share these roles; definitions never
 * need to store colours, Tailwind classes or a second theme/schema authority.
 * See docs/plans/erp-ui-design-system-completion-plan.md, section 5.
 */
export const workspaceStyles = {
  pageHeader: "ui-page-header @container/page-header flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pb-4 border-b border-divider",
  pageTitle: "ui-page-title text-foreground",
  pageDescription: "max-w-3xl text-[13px] leading-5 text-muted-foreground [overflow-wrap:anywhere]",
  sectionTitle: "text-sm font-semibold leading-5 tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]",
  sectionDescription: "text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]",
  surface: "ui-surface rounded-lg border border-border bg-card text-card-foreground",
  formSection: "min-w-0 space-y-4",
  formActions: "ui-form-actions mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-divider bg-muted/30 px-4 py-3",
  actions: "ui-actions flex min-w-0 flex-wrap items-center gap-2",
  document: "ui-document ui-surface min-w-0 rounded-lg border border-border bg-card text-card-foreground shadow-sm",
  metricValue: "font-semibold tracking-tight tabular-nums text-foreground",
  workspaceNav: "flex min-w-0 items-end gap-5 overflow-x-auto border-b border-divider ui-no-scrollbar",
  workspaceLink: "ui-workspace-link relative -mb-px inline-flex h-9 shrink-0 pointer-coarse:min-h-11 items-center gap-1.5 border-b-2 border-transparent px-0.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  workspaceLinkActive: "border-primary text-foreground",
  tabTrigger: "-mb-px h-9 pointer-coarse:min-h-11 min-w-0 max-w-full flex-none rounded-none border-0 border-b-2 border-transparent px-2.5 text-[13px] font-medium whitespace-nowrap after:hidden data-active:border-primary data-active:text-foreground",
} as const
