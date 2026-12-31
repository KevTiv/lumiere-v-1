"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { WorkspaceKpiStrip } from "@lumiere/ui/pages/workspace-kpi-strip"
import type { Action, Resource } from "@lumiere/ui/lib/rbac-types"
import { useTranslation } from "@lumiere/i18n"
import { POSPage } from "@lumiere/ui/pos/pos-page"
import {
  DashboardHeader,
  EntityView,
  entityTableConfigFromView,
  useCurrencyFormat,
  FormModal,
  MissingOrganization,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  posFormConfigs,
  posConfigsAdminTableConfig,
  posSessionsAdminTableConfig,
  posTerminalsAdminTableConfig,
  type FormConfig,
} from "@lumiere/ui"
import type { PosFormAction } from "@lumiere/ui"
import { Tabs, TabsContent } from "@lumiere/ui/components/tabs"
import { WorkspaceTabsList as TabsList, WorkspaceTabsTrigger as TabsTrigger } from "@lumiere/ui/components/workspace-tabs"
import { Button } from "@lumiere/ui/components/button"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { posModuleConfig } from "@/lib/module-dashboard-configs"
import { usePosModuleSubscription } from "@/lib/module-subscription-hooks"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import {
  posConfigRowsToSelectOptions,
  posSessionRowsToSelectOptions,
  posTerminalRowsToSelectOptions,
} from "@/lib/form-lookup"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { usePosLoyaltyPrograms } from "@lumiere/query-hooks/hooks/sales"
import { cashVarianceLimit, configInUse, drawerDecision } from "@lumiere/query-hooks/hooks/pos-drawer"
import { CloseSessionForm, VarianceLimitForm } from "./pos-drawer-actions"
import { cashReportMessageId } from "./pos-cash-review"
import { RegisterMomoDialCode } from "../../../components/momo-dial-code"
import { NewTabLink } from "../../../components/new-tab-link"
import { usePOS } from "./use-pos"
import { canManageDrawer, isPosSessionOpen, posHourlySalesHref, posSessionCanClose, posSessionHref, registerSetup } from "./pos-session"
import { posSessionOwner } from "./pos-checkout"
import { useModuleTab } from "@/hooks/use-module-tab"
import { ModulePageComposition, usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import type { PosConfig, PosSession, PosTerminal, Product } from "@lumiere/stdb/types"

interface PosClientProps {
  initialProducts?: Product[]
  initialTerminals?: PosTerminal[]
  initialConfigs?: PosConfig[]
  initialSessions?: PosSession[]
  organizationId?: number
}

type PosClientLoadedProps = Omit<PosClientProps, "organizationId"> & {
  organizationId: number
}

export function PosClient(props: PosClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }

  return <PosCompanyWorkspace {...props} organizationId={props.organizationId} />
}

function PosCompanyWorkspace(props: PosClientLoadedProps) {
  const { t } = useTranslation()
  const { activeCompanyReady, identity } = useErpSession()
  const companyId = useDefaultOperatingCompanyBigInt(props.organizationId) ?? 0n
  if (!activeCompanyReady) {
    return <PageSkeleton kind="workspace" aria-label={t("common.loading")} />
  }
  return <PosClientLoaded key={`${props.organizationId}:${companyId}:${identity}`} {...props} companyId={companyId} />
}

function PosClientLoaded({
  organizationId,
  initialProducts,
  initialTerminals,
  initialConfigs,
  initialSessions,
  companyId,
}: PosClientLoadedProps & { companyId: bigint }) {
  usePosModuleSubscription()
  const { t } = useTranslation()
  const { orgId } = orgBigInts(organizationId)
  const { identity } = useErpSession()
  const rbac = useRBAC()
  const { permissionsReady, checkPermission } = rbac
  const searchParams = useSearchParams()
  const terminalParam = searchParams.get("terminal")
  const messageId = cashReportMessageId(searchParams.get("cashReportMessageId"))
  const moduleConfig = useMemo(() => posModuleConfig(t), [t])
  const { activeTab, setActiveTab } = useModuleTab("register", moduleConfig.tabs.map((tab) => tab.id))
  const [posAction, setPosAction] = useState<PosFormAction | null>(null)
  const [countId, setCountId] = useState<string>()
  const [limitId, setLimitId] = useState<string>()
  const { money } = useCurrencyFormat()
  const pos = usePOS(
    orgId,
    companyId,
    initialProducts,
    initialTerminals,
    initialConfigs,
    initialSessions,
    posAction === "createConfig",
    t("pos.categories.uncategorized", { defaultValue: "Uncategorized" }),
  )
  const { catalogProductCount, ...posPageProps } = pos

  const { data: loyaltyPrograms = [] } = usePosLoyaltyPrograms(orgId)

  const terminalId = terminalParam != null && /^\d+$/.test(terminalParam) ? parseStrictU64(terminalParam) : undefined
  const focusedTerminal = terminalId ? pos.terminals.find((terminal) => parseStrictU64(terminal.id) === terminalId) : undefined
  const terminalRows = terminalParam == null ? pos.terminals : focusedTerminal ? [focusedTerminal] : []
  const writeSession = checkPermission("pos_session", "write").allowed
  const configs = new Map(pos.configs.map(config => [String(config.id), config]))
  const countable = pos.sessions.filter(session => posSessionCanClose(session, configs.get(String(session.configId))))
  const closeSessions = countable.filter(session => posSessionOwner(session, identity))
  const pending = pos.sessions.filter(session => drawerDecision(session)?.status === "pending")
  const countSession = closeSessions.find(session => String(session.id) === countId)
  const countConfig = countSession && configs.get(String(countSession.configId))
  const limitConfig = limitId && configs.get(limitId)
  const actionPermissions: Record<PosFormAction, readonly [Resource, Action]> = {
    createTerminal: ["pos_terminal", "create"],
    updateTerminal: ["pos_terminal", "write"],
    createConfig: ["pos_config", "create"],
    activateConfig: ["pos_config", "write"],
    deactivateConfig: ["pos_config", "write"],
    openSession: ["pos_session", "create"],
    computeTotals: ["pos_session", "write"],
    closeSession: ["pos_session", "close"],
  }
  function canRun(action: PosFormAction) {
    return companyId > 0n && permissionsReady !== false && checkPermission(...actionPermissions[action]).allowed &&
      (action !== "closeSession" || writeSession)
  }

  const terminalOptions = useMemo(() => {
    const fromApi = posTerminalRowsToSelectOptions(pos.terminals)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("pos.admin.terminals.emptyMessage"), disabled: true }]
  }, [pos.terminals, t])

  const setup = useMemo(
    () => registerSetup(pos.configs, pos.sessions.filter((session) => posSessionOwner(session, identity))),
    [pos.configs, pos.sessions, identity],
  )
  const setupReady = companyId > 0n && !!identity && permissionsReady !== false && pos.isHydrated
  const setupFailed = !!(pos.sessionReadError || pos.configReadError)
  const hourlyHref = activeTab === "register" && setupReady && !setupFailed && permissionsReady === true &&
    checkPermission("pos_session", "read").allowed && checkPermission("pos_order", "read").allowed
    ? posHourlySalesHref(pos.register.sessionId)
    : undefined
  const manageLimit = setupReady && !setupFailed && canManageDrawer(rbac)
  const configTable = posConfigsAdminTableConfig(t)
  const configView = entityTableConfigFromView(configTable.view)
  configTable.view = {
    ...configView,
    columns: [...configView.columns, {
      key: "cashVarianceLimit",
      label: t("pos.drawer.limit", { defaultValue: "Cash variance limit" }),
      sortable: false,
      render(_value, row) {
        const config = configs.get(String(row.id))
        const limit = config && cashVarianceLimit(config)
        if (!config || limit == null) return "—"
        const busy = configInUse(pos.sessions, config.id)
        return (
          <div className="flex flex-wrap items-center gap-2">
            {money(limit, config.currencyId)}
            {manageLimit && (busy
              ? <span className="text-xs text-muted-foreground">{t("pos.drawer.locked", { defaultValue: "Close active sessions to edit" })}</span>
              : <Button size="sm" variant="outline" onClick={() => setLimitId(String(config.id))}>
                  {t("pos.drawer.editLimit", { defaultValue: "Edit limit" })}
                </Button>)}
          </div>
        )
      },
    }],
  }
  const nextAction = setupReady && !setupFailed && setup.action && canRun(setup.action) ? setup.action : null
  const configOptions = useMemo(() => {
    const fromApi = posConfigRowsToSelectOptions(posAction === "openSession" ? setup.available : pos.configs)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("pos.admin.configs.emptyMessage"), disabled: true }]
  }, [pos.configs, posAction, setup.available, t])

  const sessionOptions = useMemo(() => {
    const fromApi = posSessionRowsToSelectOptions(countable)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("pos.admin.sessions.emptyMessage"), disabled: true }]
  }, [countable, t])

  const posActionForm = useMemo((): FormConfig | null => {
    if (!posAction) return null
    const base = posFormConfigs(t)[posAction]
    if (posAction === "createConfig") {
      return mergeSelectOptionsForFields(base, pos.setupOptions)
    }
    if (posAction === "updateTerminal") {
      return mergeFieldDefaultValues(
        mergeSelectOptionsForFields(base, { terminalId: terminalOptions }),
        focusedTerminal ? { terminalId: String(focusedTerminal.id) } : {},
      )
    }
    if (posAction === "activateConfig" || posAction === "deactivateConfig" || posAction === "openSession") {
      return mergeSelectOptionsForFields(base, { configId: configOptions })
    }
    if (posAction === "computeTotals" || posAction === "closeSession") {
      return mergeSelectOptionsForFields(base, {
        sessionId: posAction === "closeSession" ? posSessionRowsToSelectOptions(closeSessions) : sessionOptions,
      })
    }
    return base
  }, [posAction, t, terminalOptions, configOptions, sessionOptions, focusedTerminal, closeSessions, pos.setupOptions])

  const handlePosActionSubmit = async (data: Record<string, unknown>) => {
    if (!posAction || !canRun(posAction)) throw new Error(t("common.permissionDenied", { defaultValue: "Permission denied" }))
    if (posAction === "createTerminal") await pos.createTerminal(data)
    else if (posAction === "updateTerminal") await pos.updatePrimaryTerminal(data)
    else if (posAction === "createConfig") await pos.createDefaultConfig(data)
    else if (posAction === "activateConfig") await pos.activateConfig(data)
    else if (posAction === "deactivateConfig") await pos.deactivateConfig(data)
    else if (posAction === "openSession") {
      if (!setupReady || setupFailed || !setup.available.some((row) => String(row.id) === String(data.configId))) {
        throw new Error(t("pos.register.configChanged"))
      }
      await pos.openSession(data)
    }
    else if (posAction === "computeTotals" || posAction === "closeSession") {
      const options = posAction === "computeTotals" ? countable : closeSessions
      if (setupFailed || !options.some(row => String(row.id) === String(data.sessionId))) {
        throw new Error(t("pos.register.configChanged"))
      }
      if (posAction === "computeTotals") await pos.computeSessionTotals(data)
      else setCountId(String(data.sessionId))
    }
    setPosAction(null)
  }

  const { target, slot } = usePageCompositionActionSlot()

  const adminActions: PosFormAction[] = [
    "createTerminal",
    "updateTerminal",
    "createConfig",
    "activateConfig",
    "deactivateConfig",
    "openSession",
    "computeTotals",
    "closeSession",
  ]

  return (
    <div
      className="flex h-full flex-col gap-4"
      data-testid="module-view-pos"
      data-hydrated={pos.isHydrated ? "true" : "false"}
    >
      <DashboardHeader
        title={moduleConfig.title}
        description={moduleConfig.description}
        secondaryAction={
          <>
            {hourlyHref && (
              <NewTabLink href={hourlyHref}>
                {t("operationalWorkspaces.p2.pos.reviewSales", { defaultValue: "Hourly sales" })}
              </NewTabLink>
            )}
            {slot}
          </>
        }
      />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList>
          {moduleConfig.tabs.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id} data-testid={`pos-tab-${tab.id}`}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="register" className="mt-4 min-h-0 flex-1">
          <ModulePageComposition moduleId="pos" pageId="register" title={moduleConfig.tabs.find((tab) => tab.id === "register")?.label ?? moduleConfig.title} placement="content" actionTarget={target}>
            <div className="flex h-[calc(100dvh-14rem)] min-h-[32rem] min-w-0 flex-col gap-3">
              {setupReady && !setupFailed && pos.register.sessionId && !pos.register.productsLoading && !pos.register.productsError && catalogProductCount === 0 ? (
                <div
                  role="status"
                  data-testid="pos-empty-catalog-notice"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border bg-muted/40 px-4 py-3 text-sm"
                >
                  <p className="text-muted-foreground">
                    {t("pos.register.noPosProducts", {
                      defaultValue:
                        'No products are enabled for Point of Sale yet. Enable "Available in POS" and set a sales price on products in Inventory.',
                    })}
                  </p>
                  <Link href="/products" className="shrink-0 font-medium text-primary underline">
                    {t("pos.register.openProducts", { defaultValue: "Open Products in Inventory" })}
                  </Link>
                </div>
              ) : null}
              <POSPage {...posPageProps} renderWalletCode={pos.register.currency === "RWF" && companyId > 0n
                ? (methodLabel, amount) => <RegisterMomoDialCode companyId={Number(companyId)} methodLabel={methodLabel} amount={amount} />
                : undefined} setupPrompt={
                !setupReady ? (
                  <PageSkeleton kind="workspace" aria-label={t("common.loading")} />
                ) : setupFailed ? (
                  <p role="alert">{t("pos.register.readFailed")}</p>
                ) : nextAction ? (
                  <div className="space-y-2" data-testid="pos-register-setup">
                    <p className="text-sm text-muted-foreground">{t("pos.register.getStarted")}</p>
                    <Button disabled={pos.isPosLifecyclePending} onClick={() => setPosAction(nextAction)}>
                      {posFormConfigs(t)[nextAction].title}
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p role="status" className="text-sm text-muted-foreground">
                      {setup.action ? t("pos.register.askManager") : t("pos.register.reviewSetup")}
                    </p>
                    {!setup.action && (
                      <Button variant="outline" onClick={() => setActiveTab("admin")}>
                        {moduleConfig.tabs.find((tab) => tab.id === "admin")?.label}
                      </Button>
                    )}
                  </div>
                )
              } />
            </div>
          </ModulePageComposition>
        </TabsContent>

        <TabsContent value="admin" className="mt-4 space-y-(--group-gap) overflow-y-auto">
          <ModulePageComposition moduleId="pos" pageId="admin" title={moduleConfig.tabs.find((tab) => tab.id === "admin")?.label ?? moduleConfig.title} placement="content" actionTarget={target}>
            <div className="min-w-0 space-y-4">
              {setupReady && !setupFailed ? (
                <WorkspaceKpiStrip items={[
                  { id: "open-sessions", label: t("pos.register.openSessions", { defaultValue: "Open sessions" }), value: pos.sessions.filter(isPosSessionOpen).length },
                  { id: "all-sessions", label: t("pos.admin.sessions.title"), value: pos.sessions.length },
                ]} />
              ) : null}
              {adminActions.some(canRun) ? (
                <div className="rounded-(--panel-radius) border border-border p-(--panel-padding)">
 <p className="mb-3 text-xs font-semibold text-muted-foreground">
                    {t("pos.admin.operations")}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {adminActions.filter(canRun).map((action) => (
                      <Button
                        key={action}
                        size="sm"
                        variant={action === nextAction && !pos.register.sessions.length ? "default" : "outline"}
                        disabled={pos.isPosLifecyclePending || (action === "openSession" && nextAction !== "openSession") ||
                          (action === "closeSession" && (setupFailed || closeSessions.length === 0)) ||
                          (action === "computeTotals" && (setupFailed || countable.length === 0))}
                        onClick={() => {
                          if (action === "closeSession" && closeSessions.length === 1) setCountId(String(closeSessions[0]!.id))
                          else setPosAction(action)
                        }}
                      >
                        {posFormConfigs(t)[action].title}
                      </Button>
                    ))}
                  </div>
                  {loyaltyPrograms.length > 0 ? (
                    <p className="mt-3 text-xs text-muted-foreground">
                      {loyaltyPrograms.length} loyalty program(s) available — manage under Sales → Loyalty.
                    </p>
                  ) : null}
                  {pos.posLifecycleError ? (
                    <p className="mt-3 rounded-(--panel-radius) bg-destructive/10 p-2 text-xs text-destructive">
                      {pos.posLifecycleError}
                    </p>
                  ) : null}
                </div>
                ) : null}
              {setupReady && !setupFailed && pending.length > 0 && (
                <section className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm" data-testid="pos-pending-drawers">
                  <h3 className="font-semibold">{t("pos.drawer.pending", { defaultValue: "Awaiting manager review" })}</h3>
                  {pending.map(row => (
                    <Link key={String(row.id)} className="block text-primary underline" href={posSessionHref(row)!}>
                      {row.name} · {configs.get(String(row.configId))?.name}
                    </Link>
                  ))}
                </section>
              )}
              {terminalParam != null ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <p>{focusedTerminal?.name ?? t("pos.register.terminalUnavailable", { defaultValue: "The linked terminal is unavailable in this company." })}</p>
                  <Link className="font-medium text-primary underline" href="/pos?tab=admin">
                    {t("pos.register.allTerminals", { defaultValue: "Show all terminals" })}
                  </Link>
                </div>
              ) : null}
              {pos.terminalReadError ? <p role="alert">{pos.terminalReadError}</p> : (
                <EntityView config={posTerminalsAdminTableConfig(t)} data={terminalRows} />
              )}
              {pos.configReadError ? <p role="alert">{pos.configReadError}</p> : (
                <EntityView config={configTable} data={pos.configs} />
              )}
              {pos.sessionReadError || pos.configReadError ? <p role="alert">{pos.sessionReadError ?? pos.configReadError}</p> : (
                <>
                  {messageId && (
                    <p className="text-sm">{messageId.startsWith("history-")
                      ? t("pos.cash.selectHistoricalSession", { defaultValue: "Choose the matching register session for this user-supplied report. Check the store, date and till. Closed sessions accept historical evidence only." })
                      : t("pos.cash.selectSession", { defaultValue: "Select the open session for this WhatsApp report. Check the store and register before saving." })}</p>
                  )}
                  <EntityView config={posSessionsAdminTableConfig(t, { recordHref: (session) => {
                    const href = posSessionHref(session)
                    return messageId && href ? href + "?tab=cash-review&cashReportMessageId=" + messageId : href
                  } })} data={pos.sessions} />
                </>
              )}
            </div>
          </ModulePageComposition>
        </TabsContent>
      </Tabs>

      {countConfig && countSession && canRun("closeSession") && !setupFailed && (
        <CloseSessionForm organizationId={orgId} companyId={companyId} config={countConfig} session={countSession}
          dismiss={() => setCountId(undefined)} />
      )}
      {limitConfig && manageLimit && (
        <VarianceLimitForm organizationId={orgId} companyId={companyId} config={limitConfig}
          busy={configInUse(pos.sessions, limitConfig.id)} dismiss={() => setLimitId(undefined)} />
      )}
      {posAction && posActionForm && canRun(posAction) ? (
        <FormModal
          open
          showSubmitSuccessToast={posAction !== "closeSession"}
          draft={posAction !== "closeSession" && posAction !== "computeTotals"}
          onOpenChange={(open) => !open && setPosAction(null)}
          config={posActionForm}
          isPending={pos.isPosLifecyclePending}
          submitError={pos.posLifecycleError}
          onSubmit={handlePosActionSubmit}
        />
      ) : null}
    </div>
  )
}
