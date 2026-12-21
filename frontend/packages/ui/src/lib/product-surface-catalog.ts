import type { Resource } from "./rbac-types"

export type ProductSurfaceClassification =
  | "admitted-t0"
  | "admin"
  | "ai"
  | "internal"
  | "showcase"
  | "hidden"

export type ProductSurfaceTarget =
  | "t0-business"
  | "t0-horizontal"
  | "administrative"
  | "ai"
  | "internal"
  | "showcase"

export type FirstOrgExposure = "enabled" | "admin-only" | "hidden" | "review"

export interface BoundedAlphaAdmission {
  scope: "product-catalog" | "warehouse-operations" | "inventory-workspace" | "fleet-register-and-history" | "farm-operations"
  decisionRecord: `docs/plans/${string}`
}

export interface ProductSurfaceDefinition {
  id: string
  kind: "route" | "panel"
  href: `/${string}` | null
  classification: ProductSurfaceClassification
  target: ProductSurfaceTarget
  firstOrgExposure: FirstOrgExposure
  owner: string
  requiredRole: "organization-admin" | null
  requiredCapability: Resource | null
  minimumEvidence: string
  hiddenReason: string | null
  canonicalFor?: string
  /** Explicit alpha scope; does not promote the owning lifecycle's U5 evidence. */
  boundedAlpha?: BoundedAlphaAdmission
}

const pendingU5 = (
  id: string,
  href: `/${string}`,
  target: "t0-business" | "t0-horizontal",
  owner: string,
  requiredCapability: Resource,
  canonicalFor?: string,
  boundedAlpha?: BoundedAlphaAdmission,
): ProductSurfaceDefinition => ({
  id,
  kind: "route",
  href,
  classification: "hidden",
  target,
  firstOrgExposure: "review",
  owner,
  requiredRole: null,
  requiredCapability,
  minimumEvidence: `${owner} U5 acceptance revision`,
  hiddenReason: `${owner} has not supplied accepted U5 first-organization evidence`,
  canonicalFor,
  boundedAlpha,
})

const alphaFinanceSurface = (
  id: string,
  href: `/${string}`,
  target: "t0-business" | "t0-horizontal",
  owner: string,
  requiredCapability: Resource,
): ProductSurfaceDefinition => ({
  id,
  kind: "route",
  href,
  classification: "admitted-t0",
  target,
  firstOrgExposure: "enabled",
  owner,
  requiredRole: null,
  requiredCapability,
  minimumEvidence: "finance alpha operator workflow",
  hiddenReason: null,
})

/**
 * Canonical first-test-organization product-surface denominator.
 *
 * This is product admission metadata, not authorization. Server/Casbin policy
 * remains authoritative for reads and writes after a surface is admitted.
 * REVIEW entries remain fail-closed unless they carry an explicit bounded-alpha
 * decision or are part of the alpha workspace and support scope. Neither exception promotes
 * the owning lifecycle's firstOrgExposure or its U5 evidence.
 */
export const PRODUCT_SURFACES: readonly ProductSurfaceDefinition[] = [
  pendingU5(
    "overview",
    "/overview",
    "t0-horizontal",
    "COV-25/26",
    "dashboard:overview",
  ),
  pendingU5("tasks", "/tasks", "t0-horizontal", "COV-10", "dashboard:tasks"),
  alphaFinanceSurface(
    "accounting",
    "/accounting",
    "t0-business",
    "COV-08",
    "module:accounting",
  ),
  alphaFinanceSurface("sales", "/sales", "t0-business", "COV-04", "module:sales"),
  alphaFinanceSurface("crm", "/crm", "t0-business", "COV-03", "module:crm"),
  alphaFinanceSurface(
    "purchasing",
    "/purchasing",
    "t0-business",
    "COV-05",
    "module:purchasing",
  ),
  alphaFinanceSurface("reports", "/reports", "t0-horizontal", "COV-20", "module:reports"),
  alphaFinanceSurface(
    "subscriptions",
    "/subscriptions",
    "t0-business",
    "COV-12",
    "module:subscriptions",
  ),
  alphaFinanceSurface(
    "expenses",
    "/expenses",
    "t0-business",
    "COV-11",
    "module:expenses",
  ),
  pendingU5(
    "products",
    "/products",
    "t0-business",
    "COV-06",
    "module:inventory",
    "product-catalog",
    {
      scope: "product-catalog",
      decisionRecord: "docs/plans/product-fleet-alpha-2026-10-31.md",
    },
  ),
  pendingU5(
    "warehouse",
    "/warehouse",
    "t0-business",
    "COV-06",
    "module:inventory",
    "warehouse-operations",
    {
      scope: "warehouse-operations",
      decisionRecord: "docs/plans/product-fleet-alpha-2026-10-31.md",
    },
  ),
  pendingU5(
    "inventory",
    "/inventory",
    "t0-business",
    "COV-06",
    "module:inventory",
    undefined,
    {
      scope: "inventory-workspace",
      decisionRecord: "docs/plans/product-fleet-alpha-2026-10-31.md",
    },
  ),
  pendingU5(
    "distributor",
    "/distributor",
    "t0-business",
    "COV-24",
    "module:inventory",
  ),
  pendingU5("pos", "/pos", "t0-business", "COV-13", "module:pos"),
  pendingU5(
    "manufacturing",
    "/manufacturing",
    "t0-business",
    "COV-07",
    "module:manufacturing",
  ),
  pendingU5("farm-batches", "/farm-batches", "t0-business", "Farm Operations", "farm_batch", "farm-operations", {
    scope: "farm-operations",
    decisionRecord: "docs/plans/farm-batches-alpha.md",
  }),
  pendingU5(
    "fleet",
    "/fleet",
    "t0-business",
    "COV-15",
    "module:fleet",
    "fleet",
    {
      scope: "fleet-register-and-history",
      decisionRecord: "docs/plans/product-fleet-alpha-2026-10-31.md",
    },
  ),
  pendingU5(
    "helpdesk",
    "/helpdesk",
    "t0-business",
    "COV-14",
    "module:helpdesk",
  ),
  pendingU5(
    "workflows",
    "/workflows",
    "t0-horizontal",
    "COV-21",
    "module:workflows",
  ),
  pendingU5(
    "approvals",
    "/approvals",
    "t0-horizontal",
    "COV-21",
    "module:workflows",
  ),
  pendingU5(
    "formalities",
    "/formalities",
    "t0-horizontal",
    "COV-08",
    "formal_occurrence",
  ),
  pendingU5(
    "documents",
    "/documents",
    "t0-horizontal",
    "COV-18",
    "module:documents",
  ),
  pendingU5(
    "proposals",
    "/proposals",
    "t0-business",
    "COV-17",
    "module:proposals",
  ),
  pendingU5(
    "calendar",
    "/calendar",
    "t0-horizontal",
    "COV-19",
    "module:calendar",
  ),
  pendingU5(
    "messages",
    "/messages",
    "t0-horizontal",
    "COV-19",
    "module:messages",
  ),
  pendingU5("hr", "/hr", "t0-business", "COV-09", "module:hr"),
  pendingU5(
    "projects",
    "/projects",
    "t0-business",
    "COV-10",
    "module:projects",
  ),
  pendingU5("iot", "/iot", "t0-business", "COV-16", "module:iot"),
  {
    id: "settings",
    kind: "route",
    href: "/settings",
    classification: "admin",
    target: "administrative",
    firstOrgExposure: "review",
    owner: "COV-23",
    requiredRole: "organization-admin",
    requiredCapability: "dashboard:settings",
    minimumEvidence: "COV-23 U5-equivalent administrator acceptance revision",
    hiddenReason:
      "administrator surface remains REVIEW pending COV-23 acceptance",
  },
  {
    id: "ai-action-drafts",
    kind: "route",
    href: "/ai-action-drafts",
    classification: "ai",
    target: "ai",
    firstOrgExposure: "hidden",
    owner: "GOV/CAP",
    requiredRole: null,
    requiredCapability: "ai_action_draft",
    minimumEvidence: "P0/P1 governed AI surface admission",
    hiddenReason: "AI governance is independent of the T0 ERP denominator",
  },
  {
    id: "ai-harness",
    kind: "route",
    href: "/ai-harness",
    classification: "ai",
    target: "ai",
    firstOrgExposure: "hidden",
    owner: "GOV/CAP",
    requiredRole: null,
    requiredCapability: "dashboard:analytics",
    minimumEvidence: "P0/P1 governed AI surface admission",
    hiddenReason: "harness inspection is not an ordinary first-org ERP surface",
  },
  {
    id: "ai-skills",
    kind: "route",
    href: "/ai-skills",
    classification: "ai",
    target: "ai",
    firstOrgExposure: "hidden",
    owner: "GOV/CAP",
    requiredRole: null,
    requiredCapability: "ai_skill",
    minimumEvidence: "P0/P1 governed AI surface admission",
    hiddenReason: "AI governance is independent of the T0 ERP denominator",
  },
  {
    id: "forensics",
    kind: "route",
    href: "/forensics",
    classification: "internal",
    target: "internal",
    firstOrgExposure: "hidden",
    owner: "INTRO/admin",
    requiredRole: "organization-admin",
    requiredCapability: "dashboard:analytics",
    minimumEvidence: "explicit INTRO/admin product admission",
    hiddenReason: "internal forensics is not an ordinary T0 business module",
  },
  {
    id: "presentation-preview",
    kind: "route",
    href: "/presentation-preview",
    classification: "internal",
    target: "internal",
    firstOrgExposure: "hidden",
    owner: "frontend-IR/UX",
    requiredRole: "organization-admin",
    requiredCapability: "dashboard:settings",
    minimumEvidence: "explicit frontend-IR administrator admission",
    hiddenReason: "presentation preview is an internal authoring surface",
  },
  {
    id: "trackers",
    kind: "route",
    href: "/trackers",
    classification: "showcase",
    target: "showcase",
    firstOrgExposure: "hidden",
    owner: "BLOCKED: product owner required",
    requiredRole: null,
    requiredCapability: "dashboard:analytics",
    minimumEvidence:
      "product owner, COV assignment, and U5-equivalent acceptance",
    hiddenReason:
      "showcase route has no accepted product owner or first-org use case",
  },
  {
    id: "map",
    kind: "route",
    href: "/map",
    classification: "showcase",
    target: "showcase",
    firstOrgExposure: "hidden",
    owner: "COV-15 geospatial showcase",
    requiredRole: null,
    requiredCapability: "module:map",
    minimumEvidence:
      "separate geospatial product owner and U5-equivalent acceptance",
    hiddenReason:
      "/fleet is the canonical Fleet workspace; /map remains a mixed geospatial showcase",
  },
  {
    id: "journal",
    kind: "panel",
    href: null,
    classification: "internal",
    target: "internal",
    firstOrgExposure: "hidden",
    owner: "frontend-IR/UX",
    requiredRole: null,
    requiredCapability: null,
    minimumEvidence: "explicit product owner and operator acceptance",
    hiddenReason:
      "journal panel has no accepted first-org product classification",
  },
  {
    id: "notebook",
    kind: "panel",
    href: null,
    classification: "showcase",
    target: "showcase",
    firstOrgExposure: "hidden",
    owner: "BLOCKED: product owner required",
    requiredRole: null,
    requiredCapability: "tools:notebook",
    minimumEvidence: "product owner and operator acceptance",
    hiddenReason: "notebook is not part of the accepted T0 product denominator",
  },
  {
    id: "ai-assistant",
    kind: "panel",
    href: null,
    classification: "ai",
    target: "ai",
    firstOrgExposure: "hidden",
    owner: "GOV/CAP",
    requiredRole: null,
    requiredCapability: "tools:ai-chat",
    minimumEvidence: "P0/P1 governed AI surface admission",
    hiddenReason: "AI governance is independent of the T0 ERP denominator",
  },
] as const

export const ALPHA_EXPANDED_WORKSPACES = new Set([
  "workflows",
  "manufacturing",
  "distributor",
  "pos",
  "proposals",
  "projects",
  "hr",
])

export const ALPHA_AI_WORKSPACES = new Set(["ai-harness", "ai-skills"])

const FIRST_ORG_SUPPORT_WORKSPACES = new Set([
  "overview",
  "tasks",
  "approvals",
  "documents",
  "calendar",
])

const surfacesById = new Map(
  PRODUCT_SURFACES.map((surface) => [surface.id, surface]),
)
const routeSurfaces = PRODUCT_SURFACES.filter(
  (surface): surface is ProductSurfaceDefinition & { href: `/${string}` } =>
    surface.kind === "route" && surface.href !== null,
)

export function getProductSurface(surfaceId: string): ProductSurfaceDefinition {
  const surface = surfacesById.get(surfaceId)
  if (!surface) throw new Error(`Unknown product surface: ${surfaceId}`)
  return surface
}

export function getProductSurfaceForPathname(
  pathname: string,
): ProductSurfaceDefinition | null {
  return (
    routeSurfaces.find(
      (surface) =>
        pathname === surface.href || pathname.startsWith(`${surface.href}/`),
    ) ?? null
  )
}

export function isFirstOrgSurfaceAdmitted(
  surfaceId: string,
  isAdmin: boolean,
): boolean {
  const surface = getProductSurface(surfaceId)
  if (surface.firstOrgExposure === "enabled") return true
  return surface.firstOrgExposure === "admin-only" && isAdmin
}

/**
 * Navigation admission includes the explicitly selected alpha workspaces while
 * retaining the stricter lifecycle admission above for evidence consumers.
 * This never grants a role, field permission, or server operation.
 */
export function isFirstOrgNavigationAdmitted(
  surfaceId: string,
  isAdmin: boolean,
): boolean {
  const surface = surfacesById.get(surfaceId)
  if (!surface) return false
  if (
    isFirstOrgSurfaceAdmitted(surfaceId, isAdmin) ||
    ALPHA_EXPANDED_WORKSPACES.has(surfaceId) ||
    ALPHA_AI_WORKSPACES.has(surfaceId) ||
    FIRST_ORG_SUPPORT_WORKSPACES.has(surfaceId)
  ) return true
  if (surfaceId === "settings") return isAdmin
  return (
    surface.kind === "route" &&
    surface.target === "t0-business" &&
    surface.boundedAlpha !== undefined
  )
}

/** Messages and Formalities are reachable through links from admitted workspaces. */
export function isFirstOrgRouteAdmitted(
  surfaceId: string,
  isAdmin: boolean,
): boolean {
  return surfaceId === "messages" || surfaceId === "formalities" || isFirstOrgNavigationAdmitted(surfaceId, isAdmin)
}

export const TENANT_PRIVACY_SETTINGS_PATH = "/settings/tenant-privacy"

export function isFirstOrgPathAdmitted(
  pathname: string,
  isAdmin: boolean,
  canManageTenantPrivacy: boolean,
): boolean {
  if (pathname === TENANT_PRIVACY_SETTINGS_PATH) return canManageTenantPrivacy
  if (pathname.startsWith(`${TENANT_PRIVACY_SETTINGS_PATH}/`)) return false
  const surface = getProductSurfaceForPathname(pathname)
  return surface !== null && isFirstOrgRouteAdmitted(surface.id, isAdmin)
}

export const FIRST_ORG_QUICK_ACTION_SURFACE_IDS = [
  "journal",
  "notebook",
  "ai-assistant",
] as const
