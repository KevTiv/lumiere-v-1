"use client"

import { useEffect, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { Check, ChevronRight, Pin, ShieldCheck, SlidersHorizontal } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Checkbox } from "../components/checkbox"
import {
  Dialog,
  DialogDescription,
  DialogTitle,
} from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { useRBAC } from "../lib/rbac-context"
import { cn } from "../lib/utils"
import type { ModuleConfig } from "../lib/module-types"
import type { ModuleDataState } from "../lib/module-data-state"
import { missingRequirements, type WorkspaceToolsConfig } from "../lib/workspace-access"

const limit = 5
type Preferences = { power: boolean; pins?: string[] }
function readPreferences(scope: string): Preferences {
  try {
    const parsed = JSON.parse(localStorage.getItem(scope) ?? "null")
    return {
      power: parsed?.power === true,
      pins:
        Array.isArray(parsed?.pins) && parsed.pins.every((id: unknown) => typeof id === "string")
          ? [...new Set<string>(parsed.pins)].slice(0, limit)
          : undefined,
    }
  } catch {
    return { power: false }
  }
}

export function useWorkspaceTools(
  config: ModuleConfig,
  tab: string,
  options?: WorkspaceToolsConfig,
  states?: Record<string, ModuleDataState>,
) {
  const { t } = useTranslation()
  const { currentUser, permissionsReady, checkPermission, roles } = useRBAC()
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()
  const scope =
    options &&
    currentUser?.id &&
    permissionsReady &&
    options.organizationId > 0 &&
    options.companyId != null &&
    options.companyId > 0 &&
    checkPermission(options.readResource, "read").allowed
      ? `workspace:v1:${encodeURIComponent(currentUser.id)}:${options.organizationId}:${options.companyId}:${config.id}`
      : undefined
  const [stored, setStored] = useState<{ scope: string; value: Preferences }>()
  const [panel, setPanel] = useState<"pins" | "access" | null>(null)
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    setPanel(null)
    setStored(scope ? { scope, value: readPreferences(scope) } : undefined)
  }, [scope])
  const ready = scope && stored?.scope === scope
  const power = Boolean(ready && stored.value.power)
  useEffect(() => {
    if (!power) return
    const handle = (event: KeyboardEvent) => {
      if (
        !event.altKey ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.repeat ||
        event.defaultPrevented ||
        !/^[1-5]$/.test(event.key) ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') ||
        (event.target instanceof Element &&
          event.target.closest("input,textarea,select,[contenteditable=true],[role=textbox]"))
      )
        return
      const link = nav.current?.querySelectorAll("a")[Number(event.key) - 1]
      if (link) {
        event.preventDefault()
        link.click()
      }
    }
    window.addEventListener("keydown", handle)
    return () => window.removeEventListener("keydown", handle)
  }, [power])
  if (!options || !ready) return { view: { power: false } }
  const update = (patch: Partial<Preferences>) => {
    const value = { ...stored.value, ...patch }
    setStored({ scope, value })
    try {
      localStorage.setItem(scope, JSON.stringify(value))
    } catch {
      /* Session only */
    }
  }
  const prioritized = (item: (typeof options.shortcuts)[number]) =>
    Number(
      (item.prioritizeFor && !missingRequirements(item.prioritizeFor.requires, checkPermission).length) ||
        false,
    )
  const eligible = options.shortcuts
    .filter(
      (item) =>
        config.tabs.some((candidate) => candidate.id === item.tab) &&
        states?.[item.tab]?.status !== "denied" &&
        !options.readSources?.[item.tab]?.some(
          (resource) => checkPermission(resource, "read").rule?.effect === "deny",
        ) &&
        !missingRequirements(item.requires ?? [], checkPermission).length,
    )
    .sort((a, b) => prioritized(b) - prioritized(a))
  const pins = stored.value.pins ?? eligible.map((item) => item.id)
  const visible = pins.flatMap((id) => eligible.filter((item) => item.id === id)).slice(0, limit)
  const ids = visible.map((item) => item.id)
  const actions = (
    <>
      <Button
        size="sm"
        variant={power ? "default" : "outline"}
        aria-pressed={power}
        title={t("workspaceShell.tools.powerView")}
        onClick={() => update({ power: !power })}
      >
        <SlidersHorizontal className="size-3.5" aria-hidden />
        <span data-slot="header-action-label">{t("workspaceShell.tools.powerView")}</span>
      </Button>
      <Button size="sm" variant="ghost" title={t("workspaceShell.tools.myAccess")} onClick={() => setPanel("access")}>
        <ShieldCheck className="size-3.5" aria-hidden />
        <span data-slot="header-action-label">{t("workspaceShell.tools.myAccess")}</span>
      </Button>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) setPanel(null)
        }}
      >
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>
              {panel === "pins"
                ? t("workspaceShell.tools.pinnedShortcuts")
                : t("workspaceShell.tools.myAccessTitle", { title: config.title })}
            </DialogTitle>
            <DialogDescription>
              {panel === "pins"
                ? t("workspaceShell.tools.pinsDescription")
                : t("workspaceShell.tools.accessDescription", { companyId: options.companyId })}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            {panel === "pins" ? (
              <>
                {eligible.map((item) => {
                  const pinned = ids.includes(item.id)
                  return (
                    <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 border-b text-sm">
                      <Checkbox
                        checked={pinned}
                        disabled={!pinned && ids.length >= limit}
                        onCheckedChange={() =>
                          update({ pins: pinned ? ids.filter((id) => id !== item.id) : [...ids, item.id] })
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {pinned && (
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                          Alt + {ids.indexOf(item.id) + 1}
                        </span>
                      )}
                    </label>
                  )
                })}
                <Button className="mt-4" size="sm" variant="outline" onClick={() => update({ pins: undefined })}>
                  {t("workspaceShell.tools.restoreShortcuts")}
                </Button>
              </>
            ) : (
              options.duties.map((duty) => {
                const missing = missingRequirements(duty.requires, checkPermission)
                const hasDenied = missing.some((item) => item.denied)
                return (
                  <details key={duty.label} className="group/duty border-b py-3 text-sm">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium [&::-webkit-details-marker]:hidden">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/duty:rotate-90" aria-hidden />
                        <span className="truncate">{duty.label}</span>
                      </span>
                      <span
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1 text-xs",
                          missing.length
                            ? hasDenied
                              ? "text-destructive"
                              : "text-warning"
                            : "text-success",
                        )}
                      >
                        {missing.length ? (
                          hasDenied ? (
                            t("workspaceShell.tools.denied")
                          ) : (
                            t("workspaceShell.tools.missingGrants")
                          )
                        ) : (
                          <>
                            <Check className="size-3.5" />
                            {t("workspaceShell.tools.granted")}
                          </>
                        )}
                      </span>
                    </summary>
                    {duty.requires.map(([resource, action]) => {
                      const { rule, allowed } = checkPermission(resource, action)
                      const role = roles.find((r) => r.id === rule?.subject)
                      return (
                        <div
                          key={resource + action}
                          className="mt-2 flex flex-wrap justify-between gap-1 text-xs text-muted-foreground"
                        >
                          <code className="break-all">
                            {resource}:{action}
                          </code>
                          <span>
                            {allowed
                              ? (role?.name ?? t("workspaceShell.tools.allowed"))
                              : rule?.effect === "deny"
                                ? t("workspaceShell.tools.explicitDenial")
                                : t("workspaceShell.tools.noGrant")}
                          </span>
                        </div>
                      )
                    })}
                  </details>
                )
              })
            )}
          </ErpModalBody>
        </ErpModalContent>
      </Dialog>
    </>
  )
  const bar = power && eligible.length > 0 && (
    <nav
      ref={nav}
      aria-label={t("workspaceShell.tools.pinnedShortcuts")}
      className="flex min-w-0 flex-wrap items-center gap-1 border-y py-1.5"
    >
      {visible.map((item, index) => {
        const query = new URLSearchParams({ tab: item.tab, ...item.query })
        if (search?.get("company")) query.set("company", search.get("company")!)
        const href = `${pathname}?${query}`
        const current =
          tab === item.tab &&
          Object.entries(item.query ?? {}).every(([key, value]) => search?.get(key) === value)
        return (
          <a
            key={item.id}
            href={href}
            aria-keyshortcuts={`Alt+${index + 1}`}
            title={`Alt + ${index + 1}`}
            aria-current={current ? "page" : undefined}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.altKey ||
                event.defaultPrevented
              )
                return
              event.preventDefault()
              router.push(href, { scroll: false })
            }}
            className={cn(
              "inline-flex min-h-8 pointer-coarse:min-h-11 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              current && "bg-accent text-accent-foreground shadow-2xs hover:bg-accent hover:text-accent-foreground",
            )}
          >
            {item.label}
            {states?.[item.tab]?.status === "ready" && item.count != null && (
              <span className="rounded bg-muted px-1.5 text-xs tabular-nums">{item.count}</span>
            )}
          </a>
        )
      })}
      <Button className="ml-auto" size="sm" variant="ghost" onClick={() => setPanel("pins")}>
        <Pin className="size-3.5" aria-hidden />
        {t("workspaceShell.tools.editPins")}
      </Button>
    </nav>
  )
  return {
    actions,
    bar,
    view: { power, listScope: `${scope}:${tab}`, presets: options.columnPresets?.[tab] },
  }
}
