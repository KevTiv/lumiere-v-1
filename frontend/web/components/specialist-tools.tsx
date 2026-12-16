"use client"

import { useEffect, useState, type ReactNode } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import {
  ArrowLeft,
  ChartNoAxesCombined,
  ClipboardCheck,
  MapPin,
  PanelsTopLeft,
  ScanSearch,
} from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import {
  specialistHandoff,
  specialistReturnHref,
  type SpecialistAccess,
  type SpecialistOrigin,
} from "../lib/specialist-navigation"
import { ModuleActivity } from "./module-activity"

const icons = {
  "ai-action-drafts": ClipboardCheck,
  map: MapPin,
  trackers: ChartNoAxesCombined,
  forensics: ScanSearch,
  "presentation-preview": PanelsTopLeft,
}

/** Only the authorizing server knows the fields available to this editor. */
function PreviewAccess({ children }: { children: ReactNode }) {
  const [allowed, setAllowed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void fetch("/api/presentation/preview", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return
        const options = (await response.json()) as { fields?: unknown }
        if (!controller.signal.aborted && Array.isArray(options?.fields) && options.fields.length > 0)
          setAllowed(true)
      })
      .catch(() => {
        /* Leave the shortcut hidden when permissions cannot be verified. */
      })
    return () => controller.abort()
  }, [])
  return allowed ? children : null
}

export function SpecialistTools({ firstOrgProfile }: { firstOrgProfile: boolean }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()
  const { t } = useTranslation()
  const session = useErpSession()
  const { permissionsReady, checkPermission, isAdmin } = useRBAC()
  const access: SpecialistAccess = {
    profile: useWorkspaceProfile(),
    firstOrg: firstOrgProfile,
    admin: isAdmin(),
    ready: permissionsReady === true && session.activeCompanyReady === true,
    identity: session.identity,
    organizationId: session.organizationId,
    companyId: session.activeCompanyId,
    companyIds: session.companyIds,
    canRead: (resource) => checkPermission(resource, "read").allowed,
  }
  // The shared layout survives client navigation. Never put source filters or the actor in a link.
  const [origin, setOrigin] = useState<SpecialistOrigin | null>(null)
  const next = specialistHandoff(pathname, search.toString(), access)
  const back = origin && specialistReturnHref(origin, pathname, access)
  useEffect(() => {
    if (origin && !back && (origin.pathname !== pathname || origin.scope !== next?.origin.scope))
      setOrigin(null)
  }, [origin, back, pathname, next?.origin.scope])

  const activity = next?.tool === "forensics"
  const Icon = next ? icons[next.tool] : ArrowLeft
  const label = t(next ? "specialistTools." + next.tool : "specialistTools.return")
  const action =
    next || back ? (
      <Button
        variant={activity ? "outline" : "ghost"}
        size="sm"
        className="shrink-0 gap-1.5 pointer-coarse:min-w-11"
        aria-label={label}
        title={label}
        data-testid={next ? "specialist-open-" + next.tool : "specialist-return"}
        onClick={() => {
          if (next) {
            setOrigin(next.origin)
            router.push(next.href)
          } else if (back) {
            router.replace(back, { scroll: false })
            setOrigin(null)
          }
        }}
      >
        <Icon aria-hidden="true" className="size-4" />
        <span className={activity ? undefined : "hidden @3xl:inline"}>{label}</span>
      </Button>
    ) : null

  return (
    <>
      {next?.tool === "presentation-preview" ? (
        <PreviewAccess key={next.origin.scope}>{action}</PreviewAccess>
      ) : (
        !activity && action
      )}
      <ModuleActivity auditAction={activity ? action : null} />
    </>
  )
}
