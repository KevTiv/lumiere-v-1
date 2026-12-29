"use client"

import { useContext, useMemo, useRef } from "react"
import { useErpSession } from "@lumiere/erp-session"
import type { CompanyQueryRow } from "@lumiere/stdb/resource-reads"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useTranslation } from "@lumiere/i18n"
import { Building2, Check, ChevronsUpDown } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { NavigationEditorContext } from "../forms/navigation-guard-context"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

type CompanyOption = CompanyQueryRow & {
  displayName?: string
  legalName?: string
  currencyCode?: string
  currency_code?: string
}

function companyLabel(row: CompanyOption): string {
  const name = row.name ?? row.displayName ?? row.legalName
  if (typeof name === "string" && name.trim()) return name.trim()
  const id = row.id
  return id != null ? `Company #${String(id)}` : "Company"
}

function companyInitials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase()
  return label.slice(0, 2).toUpperCase() || "CO"
}

function companySubtitle(row: CompanyOption | undefined): string | null {
  if (!row) return null
  const currency = typeof row.currencyCode === "string"
    ? row.currencyCode
    : typeof row.currency_code === "string"
      ? row.currency_code
      : null
  const code = typeof row.code === "string" && row.code.trim() ? row.code.trim() : null
  if (code && currency) return `${code} · ${currency}`
  if (currency) return currency
  if (code) return code
  return null
}

interface CompanySwitcherProps {
  collapsed?: boolean
  className?: string
  /** `"sidebar-header"` replaces the brand slot at the top of the sidebar; `"header"` matches the workspace top bar. */
  variant?: "default" | "sidebar-header" | "header"
}

export function CompanySwitcher({
  collapsed = false,
  className,
  variant = "default",
}: CompanySwitcherProps) {
  const { t } = useTranslation()
  const { identity, organizationId, companyIds, setActiveCompanyId, activeCompanyReady } = useErpSession()
  const navigation = useContext(NavigationEditorContext)
  const orgId = organizationId ?? 0
  const orgReady = organizationId != null && organizationId > 0
  const companiesQuery = useCompanies(orgId, orgReady)
  const operatingCompanyId = useOperatingCompanyId(organizationId)

  const companies = companiesQuery.data ?? []
  const currentScope = JSON.stringify([identity, organizationId])
  const latest = useRef({ currentScope, operatingCompanyId, activeCompanyReady, companyIds, setActiveCompanyId, companies })
  latest.current = { currentScope, operatingCompanyId, activeCompanyReady, companyIds, setActiveCompanyId, companies }
  const switchCompany = (id: number) => {
    if (!Number.isSafeInteger(id) || id <= 0 || id === operatingCompanyId) return
    const requestedScope = currentScope
    const apply = () => {
      const current = latest.current
      // A pending prompt cannot carry a selection into another actor/org or revoked membership.
      if (current.currentScope !== requestedScope || !current.activeCompanyReady || current.operatingCompanyId === id
        || !current.companyIds?.includes(id) || !current.companies.some((row) => Number(row.id) === id)) return
      current.setActiveCompanyId?.(id)
    }
    if (navigation) navigation.proceed(apply)
    else apply()
  }

  const currentCompany = useMemo(
    () => companies.find((row) => Number(row.id) === operatingCompanyId),
    [companies, operatingCompanyId],
  )

  const isHeader = variant === "sidebar-header"
  const isTopHeader = variant === "header"

  if (!orgReady) {
    if (!isHeader) return null
    return (
      <div
        className={cn(
          "flex h-9 w-full items-center gap-2.5 rounded-md px-1 text-sidebar-foreground",
          collapsed && "justify-center px-0",
          className,
        )}
        data-testid="company-switcher-brand"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
          L
        </span>
        {!collapsed ? (
          <span className="truncate text-[13.5px] font-semibold tracking-tight">
            {t("nav.erpSystem")}
          </span>
        ) : null}
      </div>
    )
  }

  if (companiesQuery.isLoading || !activeCompanyReady) {
    return (
      <div
        className={cn(
          isHeader
            ? "flex h-9 w-full items-center gap-2.5 rounded-md px-1 text-sm text-muted-foreground"
            : isTopHeader
              ? "flex h-8 items-center gap-2 rounded-md border border-border bg-transparent px-2 text-xs text-header-foreground/75"
              : "flex items-center gap-2 rounded-md border border-sidebar-border px-2.5 py-2 text-sm text-muted-foreground",
          collapsed && "justify-center px-0",
          className,
        )}
        data-testid="company-switcher-loading"
      >
        <span className={cn("flex shrink-0 items-center justify-center rounded-md", isTopHeader ? "size-5 text-header-foreground/70" : "size-7 bg-muted text-muted-foreground")}>
          <Spinner aria-hidden="true" className="size-3.5" />
        </span>
        {!collapsed ? <span className={cn("truncate", isTopHeader ? "text-xs" : "text-[13px]")}>{t("nav.companySwitcher.loading")}</span> : null}
      </div>
    )
  }

  if (companies.length <= 1) {
    if (!currentCompany && operatingCompanyId == null) {
      if (!isHeader) return null
      return (
        <div
          className={cn(
            "flex h-9 w-full items-center gap-2.5 rounded-md px-1 text-sidebar-foreground",
            collapsed && "justify-center px-0",
            className,
          )}
          data-testid="company-switcher-static"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
            L
          </span>
          {!collapsed ? (
            <span className="truncate text-[13.5px] font-semibold tracking-tight">
              {t("nav.erpSystem")}
            </span>
          ) : null}
        </div>
      )
    }
    const label = currentCompany ? companyLabel(currentCompany) : t("nav.companySwitcher.singleCompany")
    const subtitle = companySubtitle(currentCompany)
    if (isHeader) {
      return (
        <div
          className={cn(
            "flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-1 text-sidebar-foreground",
            collapsed && "justify-center px-0",
            className,
          )}
          title={label}
          data-testid="company-switcher-static"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-[11px] font-bold tracking-wide text-sidebar-primary-foreground">
            {companyInitials(label)}
          </span>
          {!collapsed ? (
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-[13.5px] font-semibold leading-tight tracking-tight text-sidebar-foreground">
                {label}
              </span>
              {subtitle ? (
                <span className="block truncate text-[11.5px] leading-tight text-muted-foreground">
                  {subtitle}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      )
    }
    return (
      <div
        className={cn(
          isTopHeader
            ? "flex h-8 items-center gap-2 rounded-md border border-border bg-transparent px-2 text-xs text-header-foreground"
            : "flex items-center gap-2 rounded-md border border-sidebar-border bg-sidebar-accent/40 px-2.5 py-1.5 text-sm text-sidebar-foreground",
          collapsed && "justify-center px-2",
          className,
        )}
        title={label}
        data-testid="company-switcher-static"
      >
        <Building2 className={cn("shrink-0", isTopHeader ? "size-3.5 text-header-foreground/75" : "h-4 w-4")} />
        {!collapsed ? <span className="truncate font-medium">{label}</span> : null}
      </div>
    )
  }

  const currentLabel = currentCompany
    ? companyLabel(currentCompany)
    : t("nav.companySwitcher.selectCompany")
  const currentSub = companySubtitle(currentCompany)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={isHeader || isTopHeader ? "ghost" : "outline"}
          size={isTopHeader ? "sm" : undefined}
          className={cn(
            isHeader
              ? "h-9 w-full justify-start gap-2.5 rounded-md px-1 text-sidebar-foreground hover:bg-sidebar-accent/70 aria-expanded:bg-sidebar-accent"
              : isTopHeader
                ? "h-8 w-full justify-start gap-1.5 rounded-md border border-border bg-transparent px-2 text-header-foreground hover:bg-foreground/10 hover:text-header-foreground aria-expanded:bg-foreground/10"
                : "h-8 w-full justify-start gap-2 rounded-md border-sidebar-border bg-sidebar-accent/40 px-2.5 text-sidebar-foreground hover:bg-sidebar-accent",
            collapsed && "w-full justify-center px-0",
            className,
          )}
          title={collapsed ? currentLabel : undefined}
          data-testid="company-switcher-trigger"
        >
          {isHeader ? (
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-[11px] font-bold tracking-wide text-sidebar-primary-foreground">
              {companyInitials(currentLabel)}
            </span>
          ) : (
            <Building2 className={cn("shrink-0", isTopHeader ? "size-3.5 text-header-foreground/75" : "h-4 w-4")} />
          )}
          {!collapsed ? (
            <>
              <span className="min-w-0 flex-1 text-left">
                <span
                  className={cn(
                    "block truncate leading-tight",
                    isTopHeader
                      ? "text-xs font-medium text-header-foreground"
                      : "text-[13.5px] font-semibold tracking-tight text-sidebar-foreground",
                  )}
                >
                  {currentLabel}
                </span>
                {isHeader && currentSub ? (
                  <span className="block truncate text-[11.5px] font-normal leading-tight text-muted-foreground">
                    {currentSub}
                  </span>
                ) : null}
              </span>
              <ChevronsUpDown className={cn("size-3.5 shrink-0", isTopHeader ? "text-header-foreground/70" : "text-muted-foreground")} />
            </>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="w-[268px]">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
          {t("nav.companySwitcher.switchCompany")}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {companies.map((row) => {
          const id = Number(row.id)
          const label = companyLabel(row)
          const sub = companySubtitle(row)
          const isCurrent = operatingCompanyId === id
          return (
            <DropdownMenuItem
              key={String(row.id)}
              onClick={() => switchCompany(id)}
              className="flex items-center gap-2.5 py-2"
              data-testid={`company-switcher-option-${id}`}
            >
              <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-semibold text-foreground">
                {companyInitials(label)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium leading-tight">{label}</p>
                <p className="truncate text-xs leading-tight text-muted-foreground">
                  {sub ?? `#${id}`}
                </p>
              </div>
              {isCurrent ? (
                <Check className="size-4 shrink-0 text-primary" aria-label={t("nav.companySwitcher.current")} />
              ) : null}
            </DropdownMenuItem>
          )
        })}
        {isHeader ? (
          <>
            <DropdownMenuSeparator />
            <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
              <span className="flex size-4 items-center justify-center rounded-sm bg-primary text-[11px] font-bold text-primary-foreground">
                L
              </span>
              <span>{t("nav.erpSystem")}</span>
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
