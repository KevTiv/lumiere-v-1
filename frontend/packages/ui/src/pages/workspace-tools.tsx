"use client"

import { useEffect, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { Check, Pin, ShieldCheck, SlidersHorizontal } from "lucide-react"
import { Button } from "../components/button"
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
        variant={power ? "default" : "outline"}
        aria-pressed={power}
        onClick={() => update({ power: !power })}
      >
        <SlidersHorizontal aria-hidden />
        Power view
      </Button>
      <Button variant="ghost" onClick={() => setPanel("access")}>
        <ShieldCheck aria-hidden />
        My access
      </Button>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) setPanel(null)
        }}
      >
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>{panel === "pins" ? "Pinned shortcuts" : `My access · ${config.title}`}</DialogTitle>
            <DialogDescription>
              {panel === "pins"
                ? "Choose up to five destinations in the order you use them. Press Alt + 1–5 to open a pinned destination."
                : `Company ${options.companyId} · Your current permissions are shown below. Company, record and workflow rules still apply.`}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            {panel === "pins" ? (
              <>
                {eligible.map((item) => {
                  const pinned = ids.includes(item.id)
                  return (
                    <label key={item.id} className="flex min-h-11 items-center gap-3 border-b text-sm">
                      <input
                        type="checkbox"
                        checked={pinned}
                        disabled={!pinned && ids.length >= limit}
                        onChange={() =>
                          update({ pins: pinned ? ids.filter((id) => id !== item.id) : [...ids, item.id] })
                        }
                      />
                      {item.label}
                      {pinned && (
                        <span className="ml-auto text-xs text-muted-foreground">
                          Alt + {ids.indexOf(item.id) + 1}
                        </span>
                      )}
                    </label>
                  )
                })}
                <Button className="mt-4" variant="outline" onClick={() => update({ pins: undefined })}>
                  Restore suggested shortcuts
                </Button>
              </>
            ) : (
              options.duties.map((duty) => {
                const missing = missingRequirements(duty.requires, checkPermission)
                return (
                  <details key={duty.label} className="border-b py-3 text-sm">
                    <summary className="cursor-pointer font-medium">
                      {duty.label}
                      <span className="float-right inline-flex items-center gap-1 text-xs text-muted-foreground">
                        {missing.length ? (
                          missing.some((item) => item.denied) ? (
                            "Denied"
                          ) : (
                            "Missing grants"
                          )
                        ) : (
                          <>
                            <Check className="size-4" />
                            Granted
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
                              ? (role?.name ?? "Allowed")
                              : rule?.effect === "deny"
                                ? "Explicit denial"
                                : "No grant"}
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
      aria-label="Pinned shortcuts"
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
              "inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-medium hover:bg-muted",
              current && "bg-accent text-accent-foreground",
            )}
          >
            {item.label}
            {states?.[item.tab]?.status === "ready" && item.count != null && (
              <span className="rounded bg-muted px-1.5 text-xs tabular-nums">{item.count}</span>
            )}
          </a>
        )
      })}
      <Button className="ml-auto" variant="ghost" onClick={() => setPanel("pins")}>
        <Pin aria-hidden />
        Edit pins
      </Button>
    </nav>
  )
  return {
    actions,
    bar,
    view: { power, listScope: `${scope}:${tab}`, presets: options.columnPresets?.[tab] },
  }
}
