"use client"

import { useId, type ReactNode } from "react"
import { Accordion } from "@base-ui/react/accordion"
import { Check, ChevronDown, Languages, Palette, PanelsTopLeft, type LucideIcon } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { languageOptions, languagePreference, profileLanguage, useTranslation, type SupportedLanguage } from "@lumiere/i18n"
import { useUpdateUserProfile } from "@lumiere/query-hooks/hooks/auth"
import { AppearancePicker, LayoutSurfacePicker } from "../components/appearance-picker"
import { Button } from "../components/button"
import { useSidebar } from "../components/sidebar"
import { useTheme } from "../components/theme-provider"

export type ContentWidth = "centered" | "full"

function PreferenceSection({ value, label, icon: Icon, summary, children }: {
  value: string
  label: string
  icon: LucideIcon
  summary: ReactNode
  children: ReactNode
}) {
  const summaryId = useId()
  return (
    <Accordion.Item value={value}>
      <Accordion.Header>
        <Accordion.Trigger aria-label={label} aria-describedby={summaryId}
          className="group flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-start font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-muted">
          <span className="flex items-center gap-2.5">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {label}
          </span>
          <span id={summaryId} className="ms-auto min-w-0 text-end text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
            {summary}
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded:rotate-180" />
        </Accordion.Trigger>
      </Accordion.Header>
      <Accordion.Panel className="px-1 pt-3 pb-2">{children}</Accordion.Panel>
    </Accordion.Item>
  )
}

function LayoutChoice<T extends string>({ label, options, value, onChange, testId }: {
  label: string
  options: [T, string][]
  value: T
  onChange: (choice: T) => void
  testId?: string
}) {
  const labelId = useId()
  return (
    <div role="group" aria-labelledby={labelId} className="grid min-w-0 grid-cols-[minmax(0,36%)_minmax(0,1fr)] items-center gap-2">
      <span id={labelId} className="text-xs font-medium [overflow-wrap:anywhere]">{label}</span>
      <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5">
        {options.map(([id, name]) => (
          <Button key={id} size="sm" variant="ghost" aria-pressed={value === id} onClick={() => onChange(id)}
            data-testid={testId && `${testId}-${id}`}
            className="h-auto min-h-8 min-w-0 whitespace-normal px-1 text-xs [overflow-wrap:anywhere] aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-sm">
            {name}
          </Button>
        ))}
      </div>
    </div>
  )
}

function LanguageSection() {
  const { t, i18n } = useTranslation()
  const { organizationId } = useErpSession()
  const update = useUpdateUserProfile(BigInt(organizationId ?? 0))
  const { language, loanwords } = languagePreference(i18n.language)
  const current = languageOptions.find(option => option.value === language)

  // The profile bridge applies the saved language after the mutation refreshes the account.
  function save(next: SupportedLanguage) {
    if (!update.isPending && next !== profileLanguage(language, loanwords)) update.mutate({ language: next })
  }

  return (
    <PreferenceSection value="language" label={t("workspaceShell.language")} icon={Languages}
      summary={update.isPending ? t("common.saving") : <span lang={language}>{current?.label}</span>}>
      <div role="group" aria-label={t("settings.profile.language")} aria-busy={update.isPending}>
        {languageOptions.map(option => (
          <Button key={option.value} lang={option.value} variant="ghost" disabled={update.isPending}
            className="min-h-9 w-full justify-between px-3 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            aria-pressed={language === option.value} onClick={() => save(profileLanguage(option.value, loanwords))}>
            {option.label}
            {language === option.value && <Check aria-hidden="true" />}
          </Button>
        ))}
      </div>
      {language === "rw" && (
        <fieldset className="mt-2 border-t pt-2" disabled={update.isPending}>
          <legend className="px-1 text-xs text-muted-foreground">{t("settings.profile.loanwords")}</legend>
          <div className="grid grid-cols-2 gap-2">
            {languageOptions.map(({ value, label }) => (value === "en" || value === "fr") && (
              <Button key={value} lang={value} variant="outline" aria-pressed={loanwords === value}
                className="px-1 text-xs aria-pressed:border-primary aria-pressed:bg-accent"
                onClick={() => save(profileLanguage("rw", value))}>
                {label}
                {loanwords === value && <Check aria-hidden="true" />}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      {update.isError && <p role="alert" className="px-2 pt-2 text-sm text-destructive">{t("settings.profile.saveError")}</p>}
    </PreferenceSection>
  )
}

export function WorkspacePreferences({ contentWidth, onContentWidthChange }: {
  contentWidth: ContentWidth
  onContentWidthChange: (next: ContentWidth) => void
}) {
  const { t } = useTranslation()
  const { theme, palette, density, setDensity } = useTheme()
  const { isMobile, preferredOpen, setOpen } = useSidebar()
  const compact = t("workspaceShell.compact")
  const comfortable = t("workspaceShell.comfortable")
  const centered = t("workspaceShell.centered")
  const full = t("workspaceShell.fullWidth")

  return (
    <Accordion.Root className="-mx-1">
      <PreferenceSection value="appearance" label={t("workspaceShell.appearance")} icon={Palette}
        summary={`${t(`settings.profile.palettes.${palette}`)} · ${t(`settings.profile.themes.${theme}`)}`}>
        <AppearancePicker compact />
      </PreferenceSection>
      <PreferenceSection value="layout" label={t("workspaceShell.layout")} icon={PanelsTopLeft}
        summary={<>{density === "compact" ? compact : comfortable}{!isMobile && ` · ${contentWidth === "centered" ? centered : full}`}</>}>
        <div className="space-y-2">
          <LayoutChoice label={t("workspaceShell.density")} testId="workspace-density" value={density} onChange={setDensity}
            options={[["comfortable", comfortable], ["compact", compact]]} />
          {!isMobile && (
            <>
              <LayoutChoice label={t("workspaceShell.contentWidth")} value={contentWidth} onChange={onContentWidthChange}
                options={[["centered", centered], ["full", full]]} />
              <LayoutChoice label={t("workspaceShell.navigation")} value={preferredOpen ? "expanded" : "compact"}
                onChange={next => setOpen(next === "expanded")} options={[["expanded", t("workspaceShell.expanded")], ["compact", compact]]} />
            </>
          )}
          <LayoutSurfacePicker compact />
        </div>
      </PreferenceSection>
      <LanguageSection />
    </Accordion.Root>
  )
}
