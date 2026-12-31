import { request, type FullConfig } from "@playwright/test"

/** Compile the isolated Next routes before browser interaction timeouts begin. */
export default async function warmAccountingUiRoutes(config: FullConfig) {
  const context = await request.newContext({ baseURL: config.projects[0]?.use.baseURL })
  const routes = process.env.ACCOUNTING_UI_WARMUP_ROUTES?.split(",") ??
    // The dev server drops all but the last few pages, so the first page tested is warmed last.
    ["/", "/style-templates", "/personalization", "/workflows", "/workflow-builder", "/insights", "/module-insights", "/posted-activity", "/navigation", "/power-view", "/authoring-refinement", "/usability-forms", "/harness-inspector", "/chat-cash-review", "/list-toolbar", "/module-review", "/operations", "/guided-workflows"]
  try {
    for (const route of routes) {
      const response = await context.get(route, {
        timeout: route === "/operations" ? 600_000 : 120_000,
        maxRetries: 1,
      })
      if (!response.ok()) throw new Error(`Synthetic UI fixture warmup failed for ${route}: HTTP ${response.status()}`)
    }
  } finally { await context.dispose() }
}
