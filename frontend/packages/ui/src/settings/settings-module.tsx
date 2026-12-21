"use client"

import type { ComponentType, ReactNode } from "react"
import { useCallback, useId } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"

import { cn } from "@/lib/utils"
import { useRBAC } from "@/lib/rbac-context"
import { isSettingsSectionVisibleForProfile, settingsSections } from "@/lib/rbac-defaults"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  User,
  Palette,
  Users,
  Shield,
  ScrollText,
  Settings2,
  BookMarked,
  Building,
  Sparkles,
  KeyRound,
} from "lucide-react"
import { UserManagement } from "./user-management"
import { RoleManagement } from "./role-management"
import { AuditLog } from "./audit-log"
import { ProfileSettings } from "./profile-settings"
import { UnifiedFormConfigSettings } from "./unified-form-config-settings"
import { UserCustomFields } from "./user-custom-fields"
import { OrganizationSettings } from "./organization-settings"
import { AiSettings } from "./ai-settings"
import { SsoSettings } from "./sso-settings"

const iconMap: Record<string, ComponentType<{ className?: string }>> = {
  user: User,
  palette: Palette,
  users: Users,
  shield: Shield,
  scroll: ScrollText,
  settings2: Settings2,
  bookmarked: BookMarked,
  building: Building,
  sparkles: Sparkles,
  keyround: KeyRound,
}

const settingsGroups = [
  {
    id: "account",
    title: "Account",
    sectionIds: ["profile", "appearance", "custom-fields"],
  },
  {
    id: "organization",
    title: "Organization",
    sectionIds: ["organization", "users", "roles", "sso"],
  },
  {
    id: "data",
    title: "Data & integrations",
    sectionIds: [],
  },
  {
    id: "platform",
    title: "Platform",
    sectionIds: ["ai", "form-config", "audit"],
  },
] as const

export type SettingsGroupId = (typeof settingsGroups)[number]["id"]

/** A section supplied by the host app (e.g. integrations) that lives in the same nav as the built-in ones. */
export interface SettingsExtraSection {
  id: string
  groupId: SettingsGroupId
  title: string
  description: string
  icon?: ComponentType<{ className?: string }>
  content: ReactNode
}

interface NavSection {
  id: string
  groupId: SettingsGroupId
  title: string
  description: string
  Icon: ComponentType<{ className?: string }>
}

const SECTION_QUERY_PARAM = "section"

interface SettingsModuleProps {
  className?: string
  extraSections?: SettingsExtraSection[]
  uploadInvoiceLogo?: (file: File, companyId: string | null) => Promise<string>
  firstOrgProfile?: boolean
}

export function SettingsModule({
  className,
  extraSections = [],
  uploadInvoiceLogo,
  firstOrgProfile = false,
}: SettingsModuleProps) {
  const { t } = useTranslation()
  const sectionId = useId()
  const headingId = useId()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { checkPermission, isAdmin } = useRBAC()

  const builtIn: NavSection[] = settingsSections
    .filter(
      (section) =>
        isSettingsSectionVisibleForProfile(section.id, isAdmin(), firstOrgProfile) &&
        checkPermission(section.requiredPermission, section.requiredAction).allowed,
    )
    .map((section) => {
      const group = settingsGroups.find((g) => (g.sectionIds as readonly string[]).includes(section.id))
      return {
        id: section.id,
        groupId: group?.id ?? "platform",
        title: t(`settings.sections.${section.id}.title`, { defaultValue: section.title }),
        description: t(`settings.sections.${section.id}.description`, { defaultValue: section.description }),
        Icon: iconMap[section.icon] || User,
      }
    })
  // Personal language preferences remain available in the alpha profile and
  // without dashboard:settings; organization administration stays gated above.
  const ownProfile: NavSection[] =
    builtIn.some((section) => section.id === "profile")
      ? []
      : [
          {
            id: "my-profile",
            groupId: "account",
            title: t("settings.sections.my-profile.title"),
            description: t("settings.sections.my-profile.description"),
            Icon: User,
          },
        ]
  const extras: NavSection[] = extraSections.map((section) => ({
    id: section.id,
    groupId: section.groupId,
    title: section.title,
    description: section.description,
    Icon: section.icon ?? Settings2,
  }))

  const groups = settingsGroups
    .map((group) => ({
      ...group,
      sections: [
        ...group.sectionIds
          .map((id) => builtIn.find((section) => section.id === id))
          .filter((section): section is NavSection => Boolean(section)),
        ...ownProfile.filter((section) => section.groupId === group.id),
        ...extras.filter((section) => section.groupId === group.id),
      ],
    }))
    .filter((group) => group.sections.length > 0)

  const allSections = groups.flatMap((group) => group.sections)
  const requested = searchParams?.get(SECTION_QUERY_PARAM)
  const active = allSections.find((section) => section.id === requested) ?? allSections[0] ?? null

  const selectSection = useCallback(
    (id: string) => {
      const next = new URLSearchParams(searchParams?.toString() ?? "")
      next.set(SECTION_QUERY_PARAM, id)
      router.replace(`${pathname}?${next.toString()}`, { scroll: false })
    },
    [pathname, router, searchParams],
  )

  const renderSectionContent = () => {
    if (!active) return null
    const extra = extraSections.find((section) => section.id === active.id)
    if (extra) return extra.content
    switch (active.id) {
      case "users":
        return <UserManagement />
      case "roles":
        return <RoleManagement />
      case "sso":
        return <SsoSettings />
      case "audit":
        return <AuditLog />
      case "my-profile":
        return <ProfileSettings section="profile" />
      case "profile":
      case "appearance":
        return <ProfileSettings section={active.id} />
      case "form-config":
        return <UnifiedFormConfigSettings />
      case "custom-fields":
        return <UserCustomFields />
      case "organization":
        return (
          <OrganizationSettings
            uploadInvoiceLogo={uploadInvoiceLogo}
            onOpenIntegrations={
              extraSections.some((section) => section.id === "integrations")
                ? () => selectSection("integrations")
                : undefined
            }
          />
        )
      case "ai":
        return <AiSettings />
      default:
        return null
    }
  }

  return (
    <div className={cn("@container/settings min-w-0", className)} data-testid="settings-module">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-(--group-gap) @min-[56rem]/settings:grid-cols-[220px_minmax(0,1fr)] @min-[56rem]/settings:items-start">
        <nav aria-label={t("settings.page.title")} className="min-w-0 @min-[56rem]/settings:sticky @min-[56rem]/settings:top-[calc(var(--workspace-header-height,0rem)+1rem)] @min-[56rem]/settings:max-h-[calc(100svh-var(--workspace-header-height,0rem)-3rem)] @min-[56rem]/settings:overflow-y-auto">
          {active ? (
            <div className="space-y-1 @min-[56rem]/settings:hidden">
              <label htmlFor={sectionId} className="text-sm font-medium">
                {t("settings.selectSection", { defaultValue: "Settings section" })}
              </label>
              <Select value={active.id} onValueChange={selectSection}>
                <SelectTrigger id={sectionId} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groups.map((group) => (
                    <SelectGroup key={group.id}>
                      <SelectLabel>
                        {t(`settings.groups.${group.id}`, {
                          defaultValue: group.title,
                        })}
                      </SelectLabel>
                      {group.sections.map((section) => (
                        <SelectItem key={section.id} value={section.id}>
                          {section.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {isAdmin() && (
            <Badge variant="outline" className="mb-3 hidden gap-1 border-border text-muted-foreground @min-[56rem]/settings:inline-flex">
              <Shield className="h-3 w-3" />
              {t("settings.adminAccess")}
            </Badge>
          )}
          <div className="hidden flex-col gap-5 p-1 @min-[56rem]/settings:flex">
            {groups.map((group) => (
              <div key={group.id} className="flex flex-col gap-1">
                <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                  {t(`settings.groups.${group.id}`, { defaultValue: group.title })}
                </p>
                {group.sections.map((section) => {
                  const isActive = section.id === active?.id
                  return (
                    <button
                      key={section.id}
                      type="button"
                      data-testid={`settings-section-${section.id}`}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "flex min-h-(--control-height) items-center gap-2 rounded-(--control-radius) px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-muted font-medium text-foreground"
                          : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                      )}
                      onClick={() => selectSection(section.id)}
                    >
                      <section.Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{section.title}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </nav>

        {active ? (
          <section aria-labelledby={headingId} className="min-w-0 space-y-(--group-gap)">
            <header>
              <h2 id={headingId} className="text-base font-semibold leading-6 tracking-tight">{active.title}</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">{active.description}</p>
            </header>
            {renderSectionContent()}
          </section>
        ) : null}
      </div>
    </div>
  )
}
