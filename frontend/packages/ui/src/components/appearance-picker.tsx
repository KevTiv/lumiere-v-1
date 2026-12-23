"use client"

import { type ReactNode, useId } from "react"
import { Check, LayoutTemplate, Monitor, Moon, Sparkles, Sun } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "../lib/utils"
import { paletteIds, type PaletteId } from "../lib/theme-storage"
import { Switch } from "./switch"
import { useTheme, type Theme } from "./theme-provider"

const choice = "relative flex min-w-0 flex-col items-center justify-center gap-2 rounded-lg border p-1.5 text-xs font-medium [overflow-wrap:anywhere] transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground aria-pressed:ring-1 aria-pressed:ring-primary"

function SelectedMark() {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
      <Check className="size-3" strokeWidth={3} />
    </span>
  )
}

// Scope the real palette tokens to each miniature so changing the page mode
// never inverts the light and dark examples. System shows half of each.
function ModePreview({ mode, palette }: { mode: Theme; palette: PaletteId }) {
  return (
    <span aria-hidden="true" className="relative block aspect-[1.65] w-full overflow-hidden rounded-md ring-1 ring-foreground/10">
      {(mode === "system" ? ["light", "dark"] : [mode]).map((side) => (
        <svg
          key={side}
          data-preview-mode={side}
          data-preview-palette={palette}
          viewBox="0 0 99 60"
          className={cn("absolute inset-0 w-full bg-background", mode === "system" && side === "dark" && "[clip-path:inset(0_0_0_50%)]")}
        >
          <path d="M0 0h26v60H0z" className="fill-sidebar" />
          <rect x="5" y="7" width="12" height="4" rx="2" className="fill-sidebar-primary" />
          <path d="M6 20h14M6 27h10M6 34h12" strokeLinecap="round" strokeWidth="2.5" className="stroke-sidebar-foreground/40" />
          <path d="M26 0h73v15H26z" className="fill-header" />
          <rect x="32" y="6" width="29" height="4" rx="2" className="fill-header-foreground/70" />
          <rect x="32" y="18" width="61" height="35" rx="3" className="fill-card stroke-border" />
          <path d="M39 25h18M39 31h11" strokeLinecap="round" strokeWidth="2.5" className="stroke-muted-foreground/50" />
          <path d="M60 46v-9h5v9zm8 0V30h5v16zm8 0V34h5v12zm8 0V25h5v21z" className="fill-primary" />
        </svg>
      ))}
    </span>
  )
}

function ChoiceGroup({ title, description, children }: {
  title: string
  description?: string
  children: ReactNode
}) {
  const titleId = useId()
  return (
    <div role="group" aria-labelledby={titleId} className={cn(
      "grid min-w-0 gap-2",
      description && "py-5 first:pt-0 last:pb-0 @2xl:grid-cols-[minmax(12rem,1fr)_minmax(22rem,1.5fr)] @2xl:items-center @2xl:gap-8",
    )}>
      <div>
        <p id={titleId} className={cn("text-sm font-semibold", description && "text-base")}>{title}</p>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </div>
  )
}

export function AppearancePicker({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation()
  const labels: Record<PaletteId, string> = {
    default: t("settings.profile.palettes.default"),
    ocean: t("settings.profile.palettes.ocean"),
    clay: t("settings.profile.palettes.clay"),
    plum: t("settings.profile.palettes.plum"),
  }
  const { theme, setTheme, resolvedTheme, palette, setPalette, colorVisionSupport, setColorVisionSupport } = useTheme()
  const colorVisionId = useId()
  return (
    <div className={compact ? "space-y-3" : "@container divide-y"}>
      <ChoiceGroup
        title={t("settings.profile.theme")}
        description={compact ? undefined : t("settings.profile.themeDesc")}
      >
        <div className="grid grid-cols-3 gap-2">
          {([
            ["light", Sun, t("settings.profile.themes.light")],
            ["dark", Moon, t("settings.profile.themes.dark")],
            ["system", Monitor, t("settings.profile.themes.system")],
          ] as const).map(([id, Icon, label]) => (
            <button type="button" key={id} aria-pressed={theme === id} onClick={() => setTheme(id)} className={choice}>
              <ModePreview mode={id} palette={palette} />
              <span className="flex flex-wrap items-center justify-center gap-1 pb-0.5">
                <Icon aria-hidden="true" className="size-3.5" />{label}
              </span>
              {theme === id && <span className="absolute end-1 top-1 rounded-full ring-2 ring-card"><SelectedMark /></span>}
            </button>
          ))}
        </div>
      </ChoiceGroup>
      <ChoiceGroup
        title={t("settings.profile.palette")}
        description={compact ? undefined : t("settings.profile.paletteDesc")}
      >
        <div className="grid grid-cols-2 gap-2">
          {paletteIds.map((id) => (
            <button type="button" key={id} aria-pressed={palette === id} onClick={() => setPalette(id)}
              className={cn(choice, compact && "min-h-10 flex-row justify-start gap-2 px-2 pointer-coarse:min-h-11")}>
              <span aria-hidden="true" data-preview-mode={resolvedTheme} data-preview-palette={id}
                className={cn("grid h-5 grid-cols-[1.4fr_1fr_1.6fr_1fr] overflow-hidden rounded ring-1 ring-foreground/10", compact ? "w-10 shrink-0" : "w-full")}>
                <span className="bg-sidebar" />
                <span className={id === "ocean" || id === "clay" ? "bg-sidebar-primary" : "bg-accent"} />
                <span className="bg-primary" />
                <span className="bg-chart-2" />
              </span>
              <span className={cn("flex w-full min-w-0 items-center justify-between gap-1", !compact && "px-1 pb-0.5")}>
                {labels[id]}{palette === id && <SelectedMark />}
              </span>
            </button>
          ))}
        </div>
      </ChoiceGroup>
      <div className={cn("flex items-center justify-between gap-4", compact ? "min-h-8" : "py-5")}>
        <div>
          <label id={colorVisionId + "-label"} htmlFor={colorVisionId} className={cn("cursor-pointer font-medium", compact ? "text-sm" : "text-base")}>
            {t("settings.profile.colorVision")}
          </label>
          <p id={colorVisionId + "-hint"} className={compact ? "sr-only" : "mt-1 text-sm text-muted-foreground"}>
            {t("settings.profile.colorVisionDesc")}
          </p>
        </div>
        <Switch
          nativeButton
          render={<button type="button" />}
          id={colorVisionId}
          aria-labelledby={colorVisionId + "-label"}
          aria-describedby={colorVisionId + "-hint"}
          checked={colorVisionSupport}
          onCheckedChange={setColorVisionSupport}
        />
      </div>
      {!compact && <LayoutSurfacePicker />}
    </div>
  )
}

export function LayoutSurfacePicker({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation()
  const { shell, setShell } = useTheme()
  return (
    <ChoiceGroup
      title={t("settings.profile.shell")}
      description={compact ? undefined : t("settings.profile.shellDesc")}
    >
      <div className={cn("grid gap-2", compact ? "grid-cols-2" : "grid-cols-1 @sm:grid-cols-2")}>
        {([
          ["default", LayoutTemplate, t("settings.profile.shells.default")],
          ["css-art", Sparkles, t("settings.profile.shells.cssArt")],
        ] as const).map(([id, Icon, label]) => (
          <button type="button" key={id} aria-pressed={shell === id} onClick={() => setShell(id)}
            className={cn(choice, "min-h-11 flex-row justify-start text-left", compact ? "px-2" : "px-3 text-sm")}>
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span className="flex-1">{label}</span>
            {shell === id && <SelectedMark />}
          </button>
        ))}
      </div>
    </ChoiceGroup>
  )
}
