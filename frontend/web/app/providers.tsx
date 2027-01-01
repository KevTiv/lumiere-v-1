"use client"

import { NavigationGuardProvider } from "@lumiere/ui"

import { QueryClient, QueryClientProvider, useQueryClient, useQuery } from "@tanstack/react-query"
import { Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { I18nProvider, useTranslation, normalizeLanguage, formattingLocale, defaultLanguage } from "@lumiere/i18n"
import { useCurrentUserProfile } from "@lumiere/query-hooks/hooks/auth"
import {
  CurrencyFormatProvider,
  RBACProvider,
  SonnerToaster,
  ThemeProvider,
  type User,
  type Role,
  mapBackendRolesToRoles,
} from "@lumiere/ui"
import { ErpSessionProvider, useErpSession } from "@lumiere/erp-session"
import { LumiereApiProvider } from "@lumiere/api-client"
import { useStdbReducer, realtimeQueryKeysForResource } from "@lumiere/query-hooks/hooks/stdb"
import { withAuthorizedWorkRealtimeResources, useLumiereRealtime } from "@lumiere/query-hooks/hooks/realtime"
import type { FieldAccessContext } from "@lumiere/stdb/field-policy"
import {
  StdbSubscriptionProvider,
  useSubscriptionCache,
} from "@lumiere/stdb/live"
import { FULL_CLIENT_SUBSCRIPTION_RESOURCES } from "@lumiere/stdb/erp-subscriptions"
import { useStdbConnection } from "@lumiere/stdb"
import { useWorkOsAuthMode } from '@/lib/auth-mode-context'
import { webApi } from "@/lib/lumiere-web-http"
import { PostHogPageView } from "@/lib/posthog-pageview"
import { apiFetch } from "@/lib/api-fetch"
import { sessionFieldAccess, sessionOverrides } from "@/lib/session-permissions"
import { EFFECTIVE_ACCESS_ROLE_ID } from "@lumiere/ui/lib/runtime-form-role"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { canReadWorkflowWork } from "../components/work-board/work-board-permissions"
import { DocumentTemplateProvider } from "./document-template-provider"

/** Amounts and numbers follow the language the user picked. */
function CurrencyLocaleBridge({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation()
  return <CurrencyFormatProvider locale={formattingLocale(i18n.language)}>{children}</CurrencyFormatProvider>
}

/** Restore canonical account preferences on sign-in and after a successful profile save. */
function ProfileLanguageBridge() {
  const { identity, organizationId } = useErpSession()
  const signedIn = Boolean(identity && identity !== "unknown" && organizationId)
  const { data: profile } = useCurrentUserProfile(signedIn)
  const { i18n } = useTranslation()
  useEffect(() => {
    void i18n.changeLanguage(signedIn ? normalizeLanguage(profile?.language) : defaultLanguage)
  }, [i18n, signedIn, profile?.language])
  return null
}

function errorHttpStatus(error: unknown): number | undefined {
  if (error != null && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status
    if (typeof status === "number") return status
  }
  return undefined
}

const REALTIME_SESSION_TTL_MS = 45_000

let realtimeSessionInFlight: Promise<void> | null = null
let realtimeSessionMintedAt = 0
let realtimeSessionScope: string | null = null

function resetRealtimeSessionCache() {
  realtimeSessionMintedAt = 0
  realtimeSessionScope = null
}

function ensureRealtimeSession(scope: string): Promise<void> {
  if (realtimeSessionScope !== scope) {
    resetRealtimeSessionCache()
    realtimeSessionScope = scope
  }
  if (realtimeSessionMintedAt > 0 && Date.now() - realtimeSessionMintedAt < REALTIME_SESSION_TTL_MS) {
    return Promise.resolve()
  }
  if (realtimeSessionInFlight) {
    return realtimeSessionInFlight
  }
  const request = fetch('/api/auth/realtime-session', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
  })
    .then((response) => {
      if (!response.ok) {
        resetRealtimeSessionCache()
        throw Object.assign(new Error('Realtime session unavailable'), { status: response.status })
      }
      realtimeSessionMintedAt = Date.now()
      realtimeSessionScope = scope
    })
    .catch((error) => {
      resetRealtimeSessionCache()
      throw error
    })
    .finally(() => {
      if (realtimeSessionInFlight === request) {
        realtimeSessionInFlight = null
      }
    })
  realtimeSessionInFlight = request
  return request
}

// ─── REST-based RBAC Bridge ───────────────────────────────────────────────────
function RBACBridge({
  children,
  serverIdentity,
  organizationId,
  initialFieldAccess,
}: {
  children: React.ReactNode
  serverIdentity?: string
  organizationId?: number
  initialFieldAccess?: FieldAccessContext
}) {
  const hasIdentity = Boolean(serverIdentity && serverIdentity !== "unknown")
  const seededAccess = useMemo(
    () =>
      hasIdentity && organizationId
        ? sessionFieldAccess({
            identityHex: serverIdentity ?? "",
            organizationId,
            fieldAccess: initialFieldAccess,
          })
        : undefined,
    [hasIdentity, organizationId, serverIdentity, initialFieldAccess],
  )
  const accessQuery = useQuery({
    queryKey: ['auth-access', organizationId, serverIdentity],
    enabled: hasIdentity && Boolean(organizationId),
    queryFn: async () => {
      const response = await apiFetch('/api/session/field-access')
      if (!response.ok) {
        throw Object.assign(new Error('Unable to resolve current permissions'), { status: response.status })
      }
      const result = await response.json() as { identityHex: string; organizationId: number | undefined; fieldAccess?: FieldAccessContext }
      const access = sessionFieldAccess(result)
      if (result.identityHex !== serverIdentity || result.organizationId !== organizationId || !access) {
        throw Object.assign(new Error('Session identity or organization changed'), { status: 401 })
      }
      return access
    },
    initialData: seededAccess,
    staleTime: 0,
    refetchInterval: 15_000,
    refetchOnWindowFocus: 'always',
    retry: false,
  })
  const errorStatus = errorHttpStatus(accessQuery.error)
  const isAuthRevoked = accessQuery.isError && (errorStatus === 401 || errorStatus === 403)
  const access = isAuthRevoked ? undefined : accessQuery.data
  const rbacRoles = useMemo<Role[]>(() => access ? mapBackendRolesToRoles([{
    id: EFFECTIVE_ACCESS_ROLE_ID, name: 'Effective permissions', isActive: true,
    permissions: [...access.rolePermissions],
  }]) : [], [access])
  const rbacUser = useMemo<User | null>(() => access && serverIdentity ? {
    id: serverIdentity, email: '', name: '', roles: [EFFECTIVE_ACCESS_ROLE_ID, ...(access.roleIds ?? [access.roleId]).map(String)],
    status: 'active', department: '', isSuperuser: access.isSuperuser,
    lastLogin: '', createdAt: '', updatedAt: '',
  } : null, [access, serverIdentity])
  const policies = useMemo(() => access && serverIdentity ? sessionOverrides(access, serverIdentity) : [],
    [access, serverIdentity])
  return (
    <RBACProvider initialUser={rbacUser} initialRoles={rbacRoles} initialPolicies={policies}
      permissionsReady={!hasIdentity || Boolean(access)}>
      {children}
    </RBACProvider>
  )
}

function AuthorityExpiryRefresh({
  expiresAtMicros,
  onUnavailable,
}: {
  expiresAtMicros?: number | null
  onUnavailable: () => void
}) {
  const { mutate: refreshPolicySnapshot } = useStdbReducer("refresh_policy_snapshot")
  useEffect(() => {
    if (expiresAtMicros == null) return
    let timeout: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      const remainingMs = Math.ceil(expiresAtMicros / 1_000 - Date.now())
      if (remainingMs <= 0) {
        refreshPolicySnapshot({}, {
          onSuccess: () => window.location.reload(),
          onError: onUnavailable,
        })
        return
      }
      timeout = setTimeout(arm, Math.min(remainingMs, 2_147_000_000))
    }
    arm()
    return () => {
      if (timeout !== undefined) clearTimeout(timeout)
    }
  }, [expiresAtMicros, onUnavailable, refreshPolicySnapshot])
  return null
}

/** api-server `/v1/realtime/ws` (browser connects directly) → invalidate `useStdbQuery` rows. */
function LumiereRealtimeBridge({
  organizationId,
}: {
  organizationId?: number
}) {
  const queryClient = useQueryClient()
  const workOsEnabled = useWorkOsAuthMode()
  const { activeCompanyId, activeCompanyReady, identity } = useErpSession()
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const workflowRead = permissionsReady !== false && currentUser != null && canReadWorkflowWork(checkPermission)
  const resources = useMemo(() => withAuthorizedWorkRealtimeResources(FULL_CLIENT_SUBSCRIPTION_RESOURCES, workflowRead), [workflowRead])
  const realtimeScope = `${organizationId ?? ''}:${identity ?? ''}`
  useLumiereRealtime({
    queryClient,
    organizationId,
    activeCompanyId: activeCompanyReady ? activeCompanyId : null,
    actorIdentity: identity === "unknown" ? null : identity,
    resources,
    enabled: permissionsReady !== false && currentUser?.id === identity,
    sameOrigin: workOsEnabled,
    beforeConnect: workOsEnabled ? async (_signal, failures = 0) => {
      if (failures > 0) resetRealtimeSessionCache()
      await ensureRealtimeSession(realtimeScope)
    } : undefined,
  })
  return null
}

function ErpSessionBridge({
  children,
  serverIdentity,
  organizationId,
  companyIds,
}: {
  children: React.ReactNode
  serverIdentity?: string
  organizationId?: number
  companyIds?: readonly number[]
}) {
  const { connected } = useStdbConnection()
  const { subscriptionReady } = useSubscriptionCache()

  return (
    <ErpSessionProvider
      value={{
        identity: serverIdentity ?? null,
        connected:
          connected
          || subscriptionReady
          || Boolean(serverIdentity && serverIdentity !== "unknown"),
        organizationId: organizationId ?? undefined,
        companyIds,
      }}
    >
      {children}
    </ErpSessionProvider>
  )
}

// ─── Root providers ───────────────────────────────────────────────────────────

function AuthorityUnavailableAlert() {
  const { t } = useTranslation()
  return (
    <main
      data-testid="authority-unavailable"
      role="alert"
      className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground"
    >
      <div className="w-full max-w-md space-y-4 rounded-(--panel-radius) border border-destructive/35 bg-card p-6 text-card-foreground shadow-sm">
        <div className="space-y-1">
          <h1 className="text-base font-semibold">{t("workspaceShell.sessionAuthority.title")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("workspaceShell.sessionAuthority.description")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex h-8 items-center justify-center rounded-(--control-radius) bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("common.reloadPage")}
        </button>
      </div>
    </main>
  )
}

export function Providers({
  children,
  serverIdentity,
  serverRoleNames,
  authorityExpiresAtMicros,
  organizationId,
  companyIds,
  fieldAccess,
}: {
  children: React.ReactNode
  serverIdentity?: string
  serverRoleNames?: string[]
  serverRoleIds?: readonly number[]
  authorityExpiresAtMicros?: number | null
  organizationId?: number
  companyIds?: readonly number[]
  fieldAccess?: FieldAccessContext
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            retry: (failureCount, error) => {
              if (failureCount >= 2) return false
              const status = errorHttpStatus(error)
              if (status === 401 || status === 403 || status === 404 || status === 429) {
                return false
              }
              return true
            },
          },
        },
      }),
  )
  const [authorityUnavailable, setAuthorityUnavailable] = useState(false)
  const markAuthorityUnavailable = useCallback(() => {
    queryClient.clear()
    setAuthorityUnavailable(true)
  }, [queryClient])

  return (
    <I18nProvider>
      <CurrencyLocaleBridge>
      <ThemeProvider>
        <SonnerToaster />
        <Suspense fallback={null}>
          <PostHogPageView />
        </Suspense>
        <LumiereApiProvider client={webApi}>
          <QueryClientProvider client={queryClient}>
            {authorityUnavailable ? (
              <AuthorityUnavailableAlert />
            ) : (
              <StdbSubscriptionProvider
                fieldAccess={fieldAccess}
                organizationId={organizationId}
                companyIds={companyIds}
                serverIdentity={serverIdentity}
                serverRoleNames={serverRoleNames}
                keysFor={realtimeQueryKeysForResource}
              >
                <ErpSessionBridge
                  serverIdentity={serverIdentity}
                  organizationId={organizationId}
                  companyIds={companyIds}
                >
                  <ProfileLanguageBridge />
                  <AuthorityExpiryRefresh
                    expiresAtMicros={authorityExpiresAtMicros}
                    onUnavailable={markAuthorityUnavailable}
                  />
                  <RBACBridge
                    serverIdentity={serverIdentity}
                    organizationId={organizationId}
                    initialFieldAccess={fieldAccess}
                  >
                    <LumiereRealtimeBridge organizationId={organizationId} />
                    <DocumentTemplateProvider>
                      <NavigationGuardProvider>{children}</NavigationGuardProvider>
                    </DocumentTemplateProvider>
                  </RBACBridge>
                </ErpSessionBridge>
              </StdbSubscriptionProvider>
            )}
          </QueryClientProvider>
        </LumiereApiProvider>
      </ThemeProvider>
      </CurrencyLocaleBridge>
    </I18nProvider>
  )
}
