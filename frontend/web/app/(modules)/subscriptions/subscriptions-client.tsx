"use client"

import { entityEnumTag, formatEntityReference } from "@lumiere/ui/lib/entity-row-values"
import { subscriptionStateOf } from "./subscription-status"

import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { Button } from "@lumiere/ui/components/button"
import { ImportMenu } from "@lumiere/ui/components/import-menu"
import { CurrencyFormatProvider, useCurrencyFormat, useRBAC } from "@lumiere/ui"
import { useRouter } from "next/navigation"
import { NewTabLink } from "../../../components/new-tab-link"
import { useErpSession } from "@lumiere/erp-session"
import { BillingCalendarPanel } from "./billing-calendar-panel"
import { SubscriptionOverview } from "./subscription-overview"
import { SubscriptionCreateDialog } from "./subscription-create-dialog"
import { inSubscriptionScope, subscriptionHandoffsLoading, subscriptionQueueHref, eligibleSubscriptionOrders, eligibleSubscriptionPlans, subscriptionInvoices, invoiceOutstanding, subscriptionActionPermissions } from "./subscription-workflow"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"

import { canUseModuleData, moduleCollection, moduleQueryState, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { canActivatePlan, canDeactivatePlan } from "./subscription-plan-actions"
import {
  PLAN_BILLING_PERIODS,
  PLAN_PAYMENT_MODES,
  planEditDefaults,
  toBundleCreateParams,
  toPlanUpdateParams,
  type PlanEditFailure,
} from "./subscription-plan-edit"
import {
  ModuleView,
  FormModal,
  useFormDialog,
  newSubscriptionForm,
  newSubscriptionPlanForm,
  newDeferredRevenueScheduleForm,
  newRevenueRecognitionRuleForm,
  createSubscriptionPriceTierForm,
  recognizeDeferredRevenueLineForm,
  importSubscriptionPlanCsvForm,
  importSubscriptionCsvForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  subscriptionsTableConfig,
  subscriptionPlansTableConfig,
  subscriptionsWithBoard,
  subscriptionLinesTableConfig,
  subscriptionAmendmentsTableConfig,
  subscriptionUsageEventsTableConfig,
  subscriptionUsageChargesTableConfig,
  subscriptionRatingBacklogTableConfig,
  subscriptionPriceTiersTableConfig,
  subscriptionPastDueTableConfig,
  subscriptionDueToBillTableConfig,
  subscriptionBundlesTableConfig,
  subscriptionEntitlementsTableConfig,
  subscriptionPaymentIntentsTableConfig,
  deferredRevenueLinesTableConfig,
  revenueRecognitionRulesTableConfig,
} from "@lumiere/ui"
import { EntityLabelsProvider, labelsFromOptions, labelsFromRows } from "@lumiere/ui"
import type { EntityAction, EntityTableConfig, EntityViewConfig, FormConfig, ModuleConfig } from "@lumiere/ui"
import {
  PlayCircle,
  PauseCircle,
  XCircle,
  FileText,
  ClipboardCheck,
  CheckCircle2,
  CircleSlash,
  RefreshCw,
  Pencil,
  Gauge,
  Activity,
  AlertTriangle,
  Shield,
} from "lucide-react"
import { subscriptionsModuleConfig } from "@/lib/module-dashboard-configs"
import { useSubscriptionsModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useSubscriptions,
  useSubscriptionBillingRuns,
  useSubscriptionPlans,
  useSubscriptionLines,
  useSubscriptionAmendments,
  useSubscriptionUsageEvents,
  useSubscriptionUsageCharges,
  useSubscriptionRatingBacklog,
  useSubscriptionPriceTiers,
  useCreateSubscriptionPriceTier,
  useSubscriptionPastDue,
  useSubscriptionDueToBill,
  useSubscriptionBundles,
  useSubscriptionEntitlements,
  useSubscriptionPaymentIntents,
  useCreateSubscription,
  useCreateSubscriptionPlan,
  useActivateSubscriptionPlan,
  useDeactivateSubscriptionPlan,
  useUpdateSubscriptionPlan,
  useCreateSubscriptionBundle,
  useDeferredRevenueSchedules,
  useDeferredRevenueLines,
  useRevenueRecognitionRules,
  useCreateDeferredRevenueSchedule,
  useRecognizeDeferredRevenue,
  useCreateRevenueRecognitionRule,
  useActivateRevenueRecognitionRule,
  useDeactivateRevenueRecognitionRule,
  useImportSubscriptionPlanCsv,
  useImportSubscriptionCsv,
  type Subscription,
  type SubscriptionPlan,
  type DeferredRevenueSchedule,
  type DeferredRevenueLine,
  type RevenueRecognitionRule,
} from "@lumiere/query-hooks/hooks/subscriptions"
import {
  toCreateSubscriptionFromSaleOrderParams,
  toCreateSubscriptionPlanParams,
} from "@/lib/subscriptions-create-params"
import {
  buildCreateDeferredRevenueScheduleParams,
  buildCreateRevenueRecognitionRuleParams,
  buildCreateSubscriptionPriceTierParams,
  buildRecognizeDeferredRevenueParams,
} from "@/lib/subscriptions-revenue-params"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { isSubscriptionActionApplicable, type SubscriptionActionId } from "./subscription-actions"
import { useSubscriptionActions, type SubscriptionDialogAction } from "./use-subscription-actions"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useSaleOrders, usePricelists, type SaleOrder, type ProductPricelist } from "@lumiere/query-hooks/hooks/sales"
import { useProductCategories, useProducts } from "@lumiere/query-hooks/hooks/inventory"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import type { ChartValueFormat } from "@lumiere/ui/lib/chart-format"
import { mrrAndChurnHistory, planMix } from "./subscription-dashboard-charts"
import { useHistoryPeriod } from "@/lib/use-history-period"
import { InvalidHistoryPeriod } from "../../../components/invalid-history-period"
import { useAccountJournals, useAccountAccounts, useAccountMoves, useAccountMoveLines, useAccountPayments } from "@lumiere/query-hooks/hooks/accounting"
import { subscriptionRecordLinks } from "@lumiere/query-hooks/hooks/cross-record-links"
import { CrossRecordLinks } from "../../../components/order-handoff-links"
import { useModuleTab } from "@/hooks/use-module-tab"
import type { Product } from "@lumiere/stdb/types"
import {
  saleOrderRowsToSelectOptions,
  subscriptionPlanRowsToSelectOptions,
  pricelistRowsToSelectOptions,
  productRowsToSelectOptions,
  productCategoryRowsToSelectOptions,
  accountJournalRowsToSelectOptions,
  accountAccountRowsToSelectOptions,
  accountMoveRowsToSelectOptions,
  accountMoveLineRowsToSelectOptions,
  currencyOptionsFromRows,
} from "@/lib/form-lookup"

interface SubscriptionsClientProps {
  initialSubscriptions?: Subscription[]
  initialPlans?: SubscriptionPlan[]
  initialDeferredSchedules?: DeferredRevenueSchedule[]
  initialDeferredLines?: DeferredRevenueLine[]
  initialRecognitionRules?: RevenueRecognitionRule[]
  initialSaleOrders?: SaleOrder[]
  initialPricelists?: ProductPricelist[]
  initialProducts?: Product[]
  organizationId?: number
}

type SubscriptionsClientLoadedProps = Omit<SubscriptionsClientProps, "organizationId"> & {
  organizationId: number
}

export function SubscriptionsClient(props: SubscriptionsClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <SubscriptionsClientLoaded {...props} organizationId={props.organizationId} />
}

function SubscriptionsClientLoaded({
  initialSubscriptions,
  initialPlans,
  initialDeferredSchedules,
  initialDeferredLines,
  initialRecognitionRules,
  initialSaleOrders,
  initialPricelists,
  initialProducts,
  organizationId,
}: SubscriptionsClientLoadedProps) {
  useSubscriptionsModuleSubscription()
  const { t } = useTranslation()
  const { activeCompanyReady } = useErpSession()
  const router = useRouter()
  const [historyPeriod, setHistoryPeriod, invalidHistoryPeriod] = useHistoryPeriod("all")
  const { checkPermission, permissionsReady } = useRBAC()
  const [createOpen, setCreateOpen] = useState(false)
  const [assistantPrompt, setAssistantPrompt] = useState<string | undefined>()
  const moduleConfig = useMemo(() => subscriptionsModuleConfig(t), [t])
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    moduleConfig.tabs.map((tab) => tab.id),
  )
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string } | null>(
    null,
  )
  useEffect(() => { setQuickActionForm(null); setCreateOpen(false) }, [orgId, operatingCompanyId])
  const [recognizeLineId, setRecognizeLineId] = useState<string | null>(null)
  const [recognizeMoveId, setRecognizeMoveId] = useState("")

  const subscriptionsQuery = useSubscriptions(orgId, initialSubscriptions)
  const subscriptions = canUseModuleData(moduleQueryState(subscriptionsQuery)) ? subscriptionsQuery.data ?? [] : []
  const { data: billingRuns = [], isPending: billingRunsPending, isLoading: billingRunsLoading, isError: billingRunsError } = useSubscriptionBillingRuns(orgId)
  const plansQuery = useSubscriptionPlans(orgId, initialPlans)
  const plans = canUseModuleData(moduleQueryState(plansQuery)) ? plansQuery.data ?? [] : []
  const subscriptionLinesQuery = useSubscriptionLines(orgId)
  const subscriptionLines = canUseModuleData(moduleQueryState(subscriptionLinesQuery)) ? subscriptionLinesQuery.data ?? [] : []
  const subscriptionAmendmentsQuery = useSubscriptionAmendments(orgId)
  const subscriptionAmendments = canUseModuleData(moduleQueryState(subscriptionAmendmentsQuery)) ? subscriptionAmendmentsQuery.data ?? [] : []
  const usageEventsQuery = useSubscriptionUsageEvents(orgId)
  const usageEvents = canUseModuleData(moduleQueryState(usageEventsQuery)) ? usageEventsQuery.data ?? [] : []
  const usageChargesQuery = useSubscriptionUsageCharges(orgId)
  const usageCharges = canUseModuleData(moduleQueryState(usageChargesQuery)) ? usageChargesQuery.data ?? [] : []
  const ratingBacklogQuery = useSubscriptionRatingBacklog(orgId)
  const ratingBacklog = canUseModuleData(moduleQueryState(ratingBacklogQuery)) ? ratingBacklogQuery.data ?? [] : []
  const priceTiersQuery = useSubscriptionPriceTiers(orgId)
  const priceTiers = canUseModuleData(moduleQueryState(priceTiersQuery)) ? priceTiersQuery.data ?? [] : []
  const pastDueQuery = useSubscriptionPastDue(orgId)
  const pastDue = canUseModuleData(moduleQueryState(pastDueQuery)) ? pastDueQuery.data ?? [] : []
  const dueToBillQuery = useSubscriptionDueToBill(orgId)
  const dueToBill = canUseModuleData(moduleQueryState(dueToBillQuery)) ? dueToBillQuery.data ?? [] : []
  const entitlementsQuery = useSubscriptionEntitlements(orgId)
  const entitlements = canUseModuleData(moduleQueryState(entitlementsQuery)) ? entitlementsQuery.data ?? [] : []
  const bundlesQuery = useSubscriptionBundles(orgId)
  const bundles = canUseModuleData(moduleQueryState(bundlesQuery)) ? bundlesQuery.data ?? [] : []
  const bundleRows = useMemo(
    () => {
      const planLabels = labelsFromRows(plans)
      return bundles.map((bundle) => ({
        ...bundle,
        planName: formatEntityReference(bundle.planId, { labels: planLabels }),
      }))
    },
    [bundles, plans],
  )
  const paymentIntentsQuery = useSubscriptionPaymentIntents(orgId)
  const paymentIntents = canUseModuleData(moduleQueryState(paymentIntentsQuery)) ? paymentIntentsQuery.data ?? [] : []
  const deferredSchedulesQuery = useDeferredRevenueSchedules(orgId, initialDeferredSchedules)
  const deferredSchedules = canUseModuleData(moduleQueryState(deferredSchedulesQuery)) ? deferredSchedulesQuery.data ?? [] : []
  const deferredLinesQuery = useDeferredRevenueLines(orgId, initialDeferredLines)
  const deferredLines = canUseModuleData(moduleQueryState(deferredLinesQuery)) ? deferredLinesQuery.data ?? [] : []
  const recognitionRulesQuery = useRevenueRecognitionRules(orgId, initialRecognitionRules)
  const recognitionRules = canUseModuleData(moduleQueryState(recognitionRulesQuery)) ? recognitionRulesQuery.data ?? [] : []
  const saleOrdersQuery = useSaleOrders(orgId, initialSaleOrders)
  const { rows: saleOrders } = moduleCollection(saleOrdersQuery)
  const pricelistsQuery = usePricelists(orgId, initialPricelists)
  const { rows: pricelists } = moduleCollection(pricelistsQuery)
  const productsQuery = useProducts(orgId, initialProducts)
  const { rows: products } = moduleCollection(productsQuery)
  const { data: productCategories = [] } = useProductCategories(orgId)
  const journalsQuery = useAccountJournals(orgId)
  const { rows: journals } = moduleCollection(journalsQuery)
  const { data: accounts = [] } = useAccountAccounts(orgId)
  const { data: accountMoves = [], isPending: accountMovesPending, isLoading: accountMovesLoading, isError: accountMovesError, error: _accountMovesFailure, refetch: _refetchAccountMoves } = useAccountMoves(orgId)
  const { data: accountPayments = [], isPending: accountPaymentsPending, isLoading: accountPaymentsLoading, isError: accountPaymentsError } = useAccountPayments(orgId)
  const { data: accountMoveLines = [] } = useAccountMoveLines(orgId)
  const currenciesRead = moduleCollection(useCurrencies())
  const currencies = currenciesRead.rows
  const contactsQuery = useContacts(orgId)

  const createSubscription = useCreateSubscription(orgId, operatingCompanyId)
  const createPlan = useCreateSubscriptionPlan(orgId, operatingCompanyId)
  const subscriptionActions = useSubscriptionActions(orgId, operatingCompanyId, canUseModuleData(moduleQueryState(subscriptionsQuery)))
  const createPriceTier = useCreateSubscriptionPriceTier(orgId, operatingCompanyId)
  const createDeferredSchedule = useCreateDeferredRevenueSchedule(orgId, operatingCompanyId)
  const recognizeDeferred = useRecognizeDeferredRevenue(orgId, operatingCompanyId)
  const createRecognitionRule = useCreateRevenueRecognitionRule(orgId, operatingCompanyId)
  const activateRule = useActivateRevenueRecognitionRule(orgId, operatingCompanyId)
  const deactivateRule = useDeactivateRevenueRecognitionRule(orgId, operatingCompanyId)
  const importPlanCsv = useImportSubscriptionPlanCsv(orgId, operatingCompanyId)
  const activatePlan = useActivateSubscriptionPlan(orgId, operatingCompanyId)
  const deactivatePlan = useDeactivateSubscriptionPlan(orgId, operatingCompanyId)
  const updatePlan = useUpdateSubscriptionPlan(orgId, operatingCompanyId)
  const createBundle = useCreateSubscriptionBundle(orgId, operatingCompanyId)
  const { askForm, cancelForm, formDialog } = useFormDialog()
  const plansUsableRef = useRef(true)
  plansUsableRef.current = canUseModuleData(moduleQueryState(plansQuery))
  const importSubscriptionCsv = useImportSubscriptionCsv(orgId, operatingCompanyId)

  const isFormMutationPending =
    subscriptionActions.pending ||
    createSubscription.isPending ||
    createPlan.isPending ||
    createPriceTier.isPending ||
    createDeferredSchedule.isPending ||
    recognizeDeferred.isPending ||
    createRecognitionRule.isPending ||
    activateRule.isPending ||
    activatePlan.isPending ||
    deactivatePlan.isPending ||
    updatePlan.isPending ||
    createBundle.isPending ||
    deactivateRule.isPending ||
    importPlanCsv.isPending ||
    importSubscriptionCsv.isPending

  const saleOrderOptions = useMemo(() => {
    const fromApi = saleOrderRowsToSelectOptions(eligibleSubscriptionOrders(saleOrders, { organizationId: orgId, companyId: operatingCompanyId }))
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noSaleOrders"), disabled: true }]
  }, [saleOrders, orgId, operatingCompanyId, t])

  const planFieldOptions = useMemo(() => {
    const fromApi = subscriptionPlanRowsToSelectOptions(eligibleSubscriptionPlans(plans, { organizationId: orgId, companyId: operatingCompanyId }))
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noSubscriptionPlans"), disabled: true }]
  }, [plans, orgId, operatingCompanyId, t])

  const pricelistFieldOptions = useMemo(() => {
    const fromApi = pricelistRowsToSelectOptions(pricelists)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noPricelists"), disabled: true }]
  }, [pricelists, t])

  const journalFieldOptions = useMemo(() => {
    const fromApi = accountJournalRowsToSelectOptions(journals)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noJournals"), disabled: true }]
  }, [journals, t])

  const productFieldOptions = useMemo(() => {
    const fromApi = productRowsToSelectOptions(products)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noProducts"), disabled: true }]
  }, [products, t])

  const accountFieldOptions = useMemo(() => {
    const fromApi = accountAccountRowsToSelectOptions(accounts)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noAccounts"), disabled: true }]
  }, [accounts, t])

  const currencyFieldOptions = useMemo(() => {
    const fromApi = currencyOptionsFromRows(currencies)
    return fromApi.length > 0
      ? fromApi
      : [{ value: "", label: "No currencies available", disabled: true }]
  }, [currencies])

  const contacts = contactsQuery.data
  const entityLabels = useMemo(
    () => ({
      subscriptionId: labelsFromRows(subscriptions),
      planId: labelsFromRows(plans),
      partnerId: labelsFromRows(contacts),
      currencyId: labelsFromOptions(currencyFieldOptions),
    }),
    [subscriptions, plans, contacts, currencyFieldOptions],
  )

  const recognizeMoveSelectOptions = useMemo(() => {
    const posted = accountMoves.filter((move) => entityEnumTag(move.state) === "Posted")
    const fromApi = accountMoveRowsToSelectOptions(posted)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noAccounts"), disabled: true }]
  }, [accountMoves, t])

  const recognizeMoveLineSelectOptions = useMemo(() => {
    const lines = accountMoveLines.filter((line) => {
      if (!recognizeMoveId) return true
      return String(line.moveId ?? "") === recognizeMoveId
    })
    const fromApi = accountMoveLineRowsToSelectOptions(lines)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noAccounts"), disabled: true }]
  }, [accountMoveLines, recognizeMoveId, t])

  const subscriptionFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newSubscriptionForm(t), {
        saleOrderId: saleOrderOptions,
        planId: planFieldOptions,
      }),
    [t, saleOrderOptions, planFieldOptions],
  )

  const planFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newSubscriptionPlanForm(t), {
        pricelistId: pricelistFieldOptions,
        journalId: journalFieldOptions,
        productId: productFieldOptions,
      }),
    [t, pricelistFieldOptions, journalFieldOptions, productFieldOptions],
  )

  const deferredScheduleFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newDeferredRevenueScheduleForm(t), {
        journalId: journalFieldOptions,
        accountId: accountFieldOptions,
        deferredAccountId: accountFieldOptions,
        currencyId: currencyFieldOptions,
      }),
    [t, journalFieldOptions, accountFieldOptions, currencyFieldOptions],
  )

  const recognitionRuleFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newRevenueRecognitionRuleForm(t), {
        recognitionAccountId: accountFieldOptions,
        deferredAccountId: accountFieldOptions,
        expenseAccountId: [{ value: "", label: "—" }, ...accountFieldOptions.filter((o) => o.value !== "")],
        productCategoryIds: productCategoryRowsToSelectOptions(productCategories),
        productIds: productFieldOptions,
      }),
    [t, accountFieldOptions, productCategories, productFieldOptions],
  )

  const importPlanCsvFormConfig = useMemo(() => importSubscriptionPlanCsvForm(t), [t])
  const importSubscriptionCsvFormConfig = useMemo(() => importSubscriptionCsvForm(t), [t])

  const subscriptionRowActions = useMemo((): EntityAction[] => {
    const gate = (id: SubscriptionActionId) => (rows: Record<string, unknown>[]) =>
      rows.length === 1 && rows.every((row) => inSubscriptionScope(row, { organizationId: orgId, companyId: operatingCompanyId })
        && subscriptionActionPermissions(id).every(([resource, action]) => checkPermission(resource, action).allowed)
        && isSubscriptionActionApplicable(id, subscriptionStateOf(row))
        && (id !== "pay-invoice" || (!billingRunsLoading && !billingRunsError && !accountMovesLoading && !accountMovesError
          && subscriptionInvoices(row, billingRuns, accountMoves, { organizationId: orgId, companyId: operatingCompanyId }).some((invoice) => (invoiceOutstanding(invoice) ?? 0) > 0))))
    const direct = (
      id: string,
      action: SubscriptionActionId,
      label: string,
      icon: EntityAction["icon"],
      _opts: { gated?: boolean; toast?: boolean } = {},
    ): EntityAction => ({
      id,
      label,
      icon,
      variant: "outline",
      requiresSelection: true,
      isApplicable: gate(action),
      onClick: async (rows) => {
        const r = rows[0]
        if (!r || !gate(action)(rows)) return
        subscriptionActions.openDialog(action, BigInt(String(r.id)))
      },
    })
    const dialog = (
      id: string,
      action: SubscriptionDialogAction,
      label: string,
      icon: EntityAction["icon"],
    ): EntityAction => ({
      id,
      label,
      icon,
      variant: "outline",
      requiresSelection: true,
      isApplicable: gate(action),
      onClick: (rows) => {
        const r = rows[0]
        if (!r || !gate(action)(rows)) return
        subscriptionActions.openDialog(action, BigInt(String(r.id)))
      },
    })
    return [
      direct("activate-sub", "activate", t("subscriptions.actions.activate"), PlayCircle, { toast: true }),
      dialog("close-sub", "close", t("subscriptions.actions.close"), XCircle),
      dialog("gen-inv", "generate-invoice", t("subscriptions.actions.generateInvoice"), FileText),
      dialog("pay-inv", "pay-invoice", t("subscriptions.actions.payInvoice", { defaultValue: "Apply payment" }), CheckCircle2),
      dialog("amend-sub", "amend", t("subscriptions.actions.amend", { defaultValue: "Amend" }), Pencil),
      direct("pause-sub", "pause", t("subscriptions.actions.pause", { defaultValue: "Pause" }), PauseCircle),
      direct("resume-sub", "resume", t("subscriptions.actions.resume", { defaultValue: "Resume" }), PlayCircle),
      dialog("renew-sub", "renew", t("subscriptions.actions.renew", { defaultValue: "Renew" }), RefreshCw),
      dialog("cancel-sub", "cancel", t("subscriptions.actions.cancel", { defaultValue: "Cancel + credit" }), XCircle),
      dialog("ingest-usage", "ingest-usage", t("subscriptions.actions.ingestUsage", { defaultValue: "Ingest usage" }), Activity),
      direct("rate-usage", "rate-usage", t("subscriptions.actions.rateUsage", { defaultValue: "Rate usage" }), Gauge, { gated: false }),
      dialog("set-commitment", "set-commitment", t("subscriptions.actions.setCommitment", { defaultValue: "Set commitment" }), CheckCircle2),
      direct("record-failure", "record-failure", t("subscriptions.actions.recordFailure", { defaultValue: "Record payment fail" }), AlertTriangle),
      direct("advance-dunning", "advance-dunning", t("subscriptions.actions.advanceDunning", { defaultValue: "Advance dunning" }), Shield, { gated: false }),
      direct("refresh-flags", "refresh-flags", t("subscriptions.actions.refreshFlags", { defaultValue: "Refresh exception flags" }), RefreshCw, { gated: false }),
    ]
  }, [t, subscriptionActions, orgId, operatingCompanyId, checkPermission, billingRuns, billingRunsLoading, billingRunsError, accountMoves, accountMovesLoading, accountMovesError])

  const deferredLineActions = useMemo((): EntityAction[] => {
    return [
      {
        id: "recognize-line",
        label: t("subscriptions.actions.recognizeLine"),
        icon: ClipboardCheck,
        variant: "default",
        requiresSelection: true,
        isApplicable: (rows) => rows.every((row) => !(row.recognized === true || row.recognized === 1)),
        onClick: (rows) => {
          const r = rows[0]
          if (!r) return
          if (r.recognized === true || r.recognized === 1) return
          setRecognizeLineId(String(r.id))
        },
      },
    ]
  }, [t])

  const recognitionRuleActions = useMemo((): EntityAction[] => {
    return [
      {
        id: "activate-rule",
        label: t("subscriptions.actions.activateRule"),
        icon: CheckCircle2,
        variant: "outline",
        requiresSelection: true,
        successMessage: t("common.actionCompleted", { action: t("subscriptions.actions.activateRule") }),
        onClick: async (rows) => {
          const r = rows[0]
          if (!r) return
          await activateRule.mutateAsync({ ruleId: BigInt(String(r.id)) })
        },
      },
      {
        id: "deactivate-rule",
        label: t("subscriptions.actions.deactivateRule"),
        icon: CircleSlash,
        variant: "outline",
        requiresSelection: true,
        successMessage: t("common.actionCompleted", { action: t("subscriptions.actions.deactivateRule") }),
        onClick: async (rows) => {
          const r = rows[0]
          if (!r) return
          await deactivateRule.mutateAsync({ ruleId: BigInt(String(r.id)) })
        },
      },
    ]
  }, [t, activateRule, deactivateRule])

  const planEntityConfig = useMemo((): EntityViewConfig => {
    const base = subscriptionPlansTableConfig(t)
    const view = base.view as EntityTableConfig
    const activateLabel = t("subscriptions.plans.actions.activate", { defaultValue: "Activate plan" })
    const deactivateLabel = t("subscriptions.plans.actions.deactivate", { defaultValue: "Deactivate plan" })
    const editLabel = t("subscriptions.plans.actions.edit", { defaultValue: "Edit plan" })
    const bundleLabel = t("subscriptions.plans.actions.newBundle", { defaultValue: "New bundle" })
    const failedTitle = (action: string) => t("subscriptions.plans.actions.failed", { defaultValue: "{{action}} failed", action })
    /** Runs a command and reports success or failure itself, so a cancelled dialog is not a success. */
    const runCommand = async (action: string, work: () => Promise<unknown>) => {
      try {
        await work()
        showWorkflowToast({ kind: "success", title: t("common.actionCompleted", { action }) })
      } catch (error) {
        showWorkflowToast({
          kind: "error",
          title: failedTitle(action),
          description: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const planEditProblem = (reason: PlanEditFailure): string => {
      switch (reason) {
        case "name":
          return t("subscriptions.plans.edit.invalidName", { defaultValue: "Enter a plan name." })
        case "code":
          return t("subscriptions.plans.edit.invalidCode", { defaultValue: "A plan code cannot be blank." })
        case "billingPeriod":
          return t("subscriptions.plans.edit.invalidBillingPeriod", { defaultValue: "Choose a billing period: day, week, month or year." })
        case "billingPeriodUnit":
          return t("subscriptions.plans.edit.invalidBillingPeriodUnit", { defaultValue: "The billing interval must be a whole number of at least 1." })
        case "recurringInvoiceDay":
          return t("subscriptions.plans.edit.invalidInvoiceDay", { defaultValue: "The invoice day must be a whole number from 1 to 28." })
        case "paymentMode":
          return t("subscriptions.plans.edit.invalidPaymentMode", { defaultValue: "Choose a payment mode: draft invoice or automated payment." })
        case "trialDuration":
          return t("subscriptions.plans.edit.invalidTrialDuration", { defaultValue: "The trial duration must be a whole number of 0 or more." })
        case "unchanged":
          return t("subscriptions.plans.edit.unchanged", { defaultValue: "Nothing to change." })
      }
    }
    const promptEdit = async (plan: Record<string, unknown>) => {
      if (!plansUsableRef.current) return
      const current = planEditDefaults(plan)
      const values = await askForm({
        title: editLabel,
        fields: [
          { id: "name", name: "name", label: t("subscriptions.plans.columns.name"), type: "text", required: true, defaultValue: current.name, width: "1/2" },
          { id: "code", name: "code", label: t("subscriptions.plans.columns.code"), type: "text", defaultValue: current.code, width: "1/2" },
          { id: "description", name: "description", label: t("subscriptions.plans.edit.description", { defaultValue: "Description" }), type: "textarea", defaultValue: current.description },
          {
            id: "billingPeriod",
            name: "billingPeriod",
            label: t("subscriptions.plans.columns.billingPeriod"),
            type: "select",
            required: true,
            defaultValue: current.billingPeriod,
            width: "1/2",
            options: PLAN_BILLING_PERIODS.map((value) => ({
              value,
              label: t(`subscriptions.plans.edit.billingPeriods.${value}`, { defaultValue: value.charAt(0).toUpperCase() + value.slice(1) }),
            })),
          },
          { id: "billingPeriodUnit", name: "billingPeriodUnit", label: t("subscriptions.plans.columns.billingPeriodUnit"), type: "number", required: true, min: 1, step: 1, defaultValue: current.billingPeriodUnit, width: "1/2" },
          { id: "recurringInvoiceDay", name: "recurringInvoiceDay", label: t("subscriptions.plans.edit.recurringInvoiceDay", { defaultValue: "Invoice day (1-28)" }), type: "number", required: true, min: 1, max: 28, step: 1, defaultValue: current.recurringInvoiceDay, width: "1/2" },
          {
            id: "paymentMode",
            name: "paymentMode",
            label: t("subscriptions.plans.edit.paymentMode", { defaultValue: "Payment mode" }),
            type: "select",
            required: true,
            defaultValue: current.paymentMode,
            width: "1/2",
            options: PLAN_PAYMENT_MODES.map((value) => ({
              value,
              label: t(`subscriptions.plans.edit.paymentModes.${value}`, {
                defaultValue: value === "draft_invoice" ? "Draft invoice" : "Automated payment",
              }),
            })),
          },
          { id: "trialPeriod", name: "trialPeriod", label: t("subscriptions.plans.columns.trialPeriod"), type: "switch", defaultValue: current.trialPeriod, width: "1/2" },
          { id: "trialDuration", name: "trialDuration", label: t("subscriptions.plans.columns.trialDuration"), type: "number", min: 0, step: 1, defaultValue: current.trialDuration, width: "1/2" },
          { id: "isPublished", name: "isPublished", label: t("subscriptions.plans.edit.isPublished", { defaultValue: "Published" }), type: "switch", defaultValue: current.isPublished, width: "1/2" },
          { id: "isDefault", name: "isDefault", label: t("subscriptions.plans.columns.isDefault"), type: "switch", defaultValue: current.isDefault, width: "1/2" },
        ],
      })
      if (values == null || !plansUsableRef.current) return
      const result = toPlanUpdateParams(values, plan)
      if (!result.ok) {
        showWorkflowToast({
          kind: result.reason === "unchanged" ? "info" : "error",
          title: result.reason === "unchanged" ? planEditProblem(result.reason) : failedTitle(editLabel),
          description: result.reason === "unchanged" ? undefined : planEditProblem(result.reason),
        })
        return
      }
      await runCommand(editLabel, () => updatePlan.mutateAsync({ planId: BigInt(String(plan.id)), params: result.params }))
    }
    const promptNewBundle = async (selected: Record<string, unknown> | undefined) => {
      if (!plansUsableRef.current) return
      const planOptions = subscriptionPlanRowsToSelectOptions(plans as unknown as Record<string, unknown>[])
      const values = await askForm({
        title: bundleLabel,
        fields: [
          { id: "planId", name: "planId", label: t("subscriptions.plans.bundle.plan", { defaultValue: "Plan" }), type: "select", required: true, searchable: true, defaultValue: selected?.id != null ? String(selected.id) : "", options: planOptions },
          { id: "name", name: "name", label: t("subscriptions.plans.columns.name"), type: "text", required: true, width: "1/2" },
          { id: "code", name: "code", label: t("subscriptions.plans.columns.code"), type: "text", required: true, width: "1/2" },
          { id: "active", name: "active", label: t("subscriptions.plans.columns.active"), type: "switch", defaultValue: true },
        ],
      })
      if (values == null || !plansUsableRef.current) return
      const params = toBundleCreateParams(values, plans as unknown as Record<string, unknown>[])
      if (params == null) {
        showWorkflowToast({
          kind: "error",
          title: failedTitle(bundleLabel),
          description: t("subscriptions.plans.bundle.invalid", { defaultValue: "Choose a plan and enter a name and a code." }),
        })
        return
      }
      await runCommand(bundleLabel, () => createBundle.mutateAsync(params))
    }
    const actions: EntityAction[] = [
      {
        id: "edit-plan",
        label: editLabel,
        variant: "outline",
        requiresSelection: true,
        permission: { resource: "subscription_plan", action: "write" },
        onClick: (rows) => {
          const r = rows[0]
          if (!r) return
          return promptEdit(r)
        },
      },
      {
        id: "new-bundle",
        label: bundleLabel,
        variant: "outline",
        // The reducer checks subscription:write, not the plan resource.
        permission: { resource: "subscription", action: "write" },
        onClick: (rows) => promptNewBundle(rows[0]),
      },
      {
        id: "activate-plan",
        label: activateLabel,
        icon: CheckCircle2,
        variant: "outline",
        requiresSelection: true,
        permission: { resource: "subscription_plan", action: "write" },
        isApplicable: (rows) => rows.every((r) => canActivatePlan(r)),
        successMessage: t("common.actionCompleted", { action: activateLabel }),
        onClick: async (rows) => {
          const r = rows[0]
          if (!r) return
          await activatePlan.mutateAsync({ planId: BigInt(String(r.id)) })
        },
      },
      {
        id: "deactivate-plan",
        label: deactivateLabel,
        icon: CircleSlash,
        variant: "outline",
        requiresSelection: true,
        permission: { resource: "subscription_plan", action: "write" },
        isApplicable: (rows) => rows.every((r) => canDeactivatePlan(r)),
        confirm: {
          title: deactivateLabel,
          description: t("subscriptions.plans.actions.deactivateConfirm", {
            defaultValue: "Deactivating a plan also unpublishes it, so it can no longer be chosen for new subscriptions.",
          }),
          confirmLabel: deactivateLabel,
          cancelLabel: t("common.cancel", { defaultValue: "Cancel" }),
        },
        successMessage: t("common.actionCompleted", { action: deactivateLabel }),
        onClick: async (rows) => {
          const r = rows[0]
          if (!r) return
          await deactivatePlan.mutateAsync({ planId: BigInt(String(r.id)) })
        },
      },
    ]
    return { ...base, view: { ...view, actions: [...(view.actions ?? []), ...actions] } } as EntityViewConfig
  }, [t, activatePlan, deactivatePlan, updatePlan, createBundle, askForm, plans])

  const companyCurrencyRows = useCompanies(Number(orgId), orgId > 0n).data ?? []
  const { locale } = useCurrencyFormat()
  const liveSections = useMemo(() => {
    const now = new Date()
    const currencyCodeById = currencyCodeMap(currencies)
    const chartSubscriptions = subscriptions.filter((subscription) => inSubscriptionScope(subscription, { organizationId: orgId, companyId: operatingCompanyId }))
    const subscriptionCurrencies = new Set(chartSubscriptions.map((row) => currencyCodeById.get(String(row.currencyId)) ?? ""))
    if (chartSubscriptions.length === 0) {
      const base = companyCurrencyRows.find(company => company.id === operatingCompanyId)?.currencyId
      const code = base == null ? undefined : currencyCodeById.get(String(base))
      if (code) subscriptionCurrencies.add(code)
    }
    const [onlyCurrency] = [...subscriptionCurrencies]
    const money: ChartValueFormat =
      subscriptionCurrencies.size === 1 && onlyCurrency ? { kind: "currency", currency: onlyCurrency } : { kind: "number" }

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (["sub-mrr-churn", "sub-plan-mix"].includes(w.id) && (subscriptionCurrencies.size !== 1 || subscriptionCurrencies.has(""))) {
          return { ...w, type: "diagnostic", data: { code: "missing-measure", message: "This aggregate requires one known currency. Mixed currencies need verified conversion." } }
        }
        if (w.type === "combo-chart" && w.id === "sub-mrr-churn") {
          return {
            ...w,
            title: t("subscriptions.workflow.contractMrrHistory", { currency: onlyCurrency }),
            data: { ...w.data, values: mrrAndChurnHistory(chartSubscriptions, now, historyPeriod, locale), valueFormat: money },
          }
        }
        if (w.type === "share-bar" && w.id === "sub-plan-mix") {
          return {
            ...w,
            title: t("subscriptions.workflow.contractMrrByPlan", { defaultValue: "Current contract MRR by plan ({{currency}})", currency: onlyCurrency }),
            data: { ...w.data, ...planMix(chartSubscriptions, plans, now), valueFormat: money },
          }
        }
        return w
          })
  }, [historyPeriod, locale, companyCurrencyRows, subscriptions, plans, currencies, moduleConfig, orgId, operatingCompanyId, t])

  const reviewQueue = useMemo(() => {
    const scope = { organizationId: orgId, companyId: operatingCompanyId }
    const availableIds = new Set(subscriptions.filter((row) => inSubscriptionScope(row, scope)).map((row) => String(row.id)))
    return (config: EntityViewConfig, tab: "overview" | "billing"): EntityViewConfig => {
      if (config.view.mode !== "table") return config
      const hrefFor = (row: Record<string, unknown>) => subscriptionQueueHref(row, scope, availableIds, tab)
      return {
        ...config,
        view: {
          ...config.view,
          rowActions: [{
            id: "review-subscription",
            label: t("subscriptions.workflow.viewSubscription"),
            permission: { resource: "subscription", action: "read" },
            isApplicable: (row) => hrefFor(row) != null,
            onClick: (row) => { const href = hrefFor(row); if (href) router.push(href) },
          }],
        },
      }
    }
  }, [orgId, operatingCompanyId, router, subscriptions, t])

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: moduleConfig.tabs.map((tab) => {
          if (tab.id === "subscriptions")
            return {
              ...tab,
              createForm: subscriptionFormConfig,
              entityConfig: subscriptionsWithBoard(t, subscriptionsTableConfig(t, subscriptionRowActions)),
              recordSheet: {
                titleKey: "code",
                statusKey: "state",
                auditTableName: "subscription",
                discussion: {},
                openHref: (record) => (record.id == null ? undefined : `/subscriptions/${String(record.id)}`),
                detailConfig: { mode: "detail", sections: [{ id: "subscription", fields: [
                  { key: "code", label: t("subscriptions.subscriptions.columns.code") },
                  { key: "description", type: "markdown", label: t("subscriptions.subscriptions.columns.description") },
                ] }] },
                customTabs: [{
                  id: "handoffs",
                  label: "Billing run invoices & reconciled payments",
                  content: (record) => subscriptionHandoffsLoading({
                    activeCompanyReady,
                    companyId: operatingCompanyId,
                    billingRunsPending,
                    billingRunsLoading,
                    billingRunsError,
                    accountMovesPending,
                    accountMovesLoading,
                    accountMovesError,
                  })
                    ? <p role="status">Loading linked records…</p>
                    : <CrossRecordLinks testIdPrefix="subscription-handoff"
                        result={billingRunsError || accountMovesError
                          ? { status: "unavailable", links: [], reason: "Linked billing records are unavailable" }
                          : subscriptionRecordLinks(record, { organizationId: orgId, companyId: operatingCompanyId },
                              billingRuns, accountMoves,
                              accountPaymentsError || accountPaymentsLoading || accountPaymentsPending ? undefined : accountPayments)}
                      />,
                }],
              },
            }
          if (tab.id === "plans") return { ...tab, createForm: planFormConfig, entityConfig: planEntityConfig }
          if (tab.id === "lines")
            return { ...tab, entityConfig: subscriptionLinesTableConfig(t) }
          if (tab.id === "amendments")
            return { ...tab, entityConfig: subscriptionAmendmentsTableConfig(t) }
          if (tab.id === "usage-events")
            return { ...tab, entityConfig: subscriptionUsageEventsTableConfig(t) }
          if (tab.id === "usage-charges")
            return { ...tab, entityConfig: subscriptionUsageChargesTableConfig(t) }
          if (tab.id === "rating-backlog")
            return { ...tab, entityConfig: reviewQueue(subscriptionRatingBacklogTableConfig(t), "overview") }
          if (tab.id === "price-tiers")
            return {
              ...tab,
              createForm: mergeSelectOptionsForFields(createSubscriptionPriceTierForm(t), {
                planId: subscriptionPlanRowsToSelectOptions(
                  plans as Record<string, unknown>[],
                ),
              }),
              entityConfig: subscriptionPriceTiersTableConfig(t),
            }
          if (tab.id === "past-due")
            return { ...tab, entityConfig: reviewQueue(subscriptionPastDueTableConfig(t), "billing") }
          if (tab.id === "due-to-bill")
            return { ...tab, entityConfig: reviewQueue(subscriptionDueToBillTableConfig(t), "billing") }
          if (tab.id === "bundles") return { ...tab, entityConfig: subscriptionBundlesTableConfig(t) }
          if (tab.id === "entitlements")
            return { ...tab, entityConfig: subscriptionEntitlementsTableConfig(t) }
          if (tab.id === "payment-intents")
            return { ...tab, entityConfig: subscriptionPaymentIntentsTableConfig(t) }
          if (tab.id === "deferred-schedules") return { ...tab, createForm: deferredScheduleFormConfig }
          if (tab.id === "deferred-lines")
            return {
              ...tab,
              entityConfig: deferredRevenueLinesTableConfig(t, deferredLineActions),
            }
          if (tab.id === "recognition-rules")
            return {
              ...tab,
              createForm: recognitionRuleFormConfig,
              entityConfig: revenueRecognitionRulesTableConfig(t, recognitionRuleActions),
            }
          return tab
        }),
      }) as ModuleConfig,
    [
      moduleConfig,
      subscriptionFormConfig,
      planFormConfig,
      deferredScheduleFormConfig,
      recognitionRuleFormConfig,
      t,
      subscriptionRowActions,
      reviewQueue,
      deferredLineActions,
      recognitionRuleActions,
      planEntityConfig,
      plans,
      orgId,
      activeCompanyReady,
      operatingCompanyId,
      billingRuns,
      billingRunsPending,
      billingRunsLoading,
      billingRunsError,
      accountMoves,
      accountMovesPending,
      accountMovesLoading,
      accountMovesError,
      accountPayments,
      accountPaymentsPending,
      accountPaymentsLoading,
      accountPaymentsError,
    ],
  )

  const data = useMemo(
    () => {
      const scope = { organizationId: orgId, companyId: operatingCompanyId }
      const currencyById = (rows: readonly { id: bigint; currencyId: bigint }[]) =>
        new Map(rows.map((row) => [String(row.id), row.currencyId]))
      const subCurrencies = currencyById(subscriptions.filter((row) => inSubscriptionScope(row, scope)))
      const planCurrencies = currencyById(plans.filter((row) => inSubscriptionScope(row, scope)))
      return {
        subscriptions: subscriptions as unknown as Record<string, unknown>[],
        plans: plans as unknown as Record<string, unknown>[],
        lines: subscriptionLines as unknown as Record<string, unknown>[],
        amendments: subscriptionAmendments as unknown as Record<string, unknown>[],
        "usage-events": usageEvents as unknown as Record<string, unknown>[],
        "usage-charges": usageCharges.map((row) => ({ ...row, currencyId: inSubscriptionScope(row, scope) ? subCurrencies.get(String(row.subscriptionId)) : undefined })),
        "rating-backlog": ratingBacklog as unknown as Record<string, unknown>[],
        "price-tiers": priceTiers.map((row) => ({ ...row, currencyId: inSubscriptionScope(row, scope) ? planCurrencies.get(String(row.planId)) : undefined })),
        "past-due": pastDue as unknown as Record<string, unknown>[],
        "due-to-bill": dueToBill as unknown as Record<string, unknown>[],
        bundles: bundleRows,
        entitlements: entitlements as unknown as Record<string, unknown>[],
        "payment-intents": paymentIntents as unknown as Record<string, unknown>[],
        "deferred-schedules": deferredSchedules as unknown as Record<string, unknown>[],
        "deferred-lines": deferredLines as unknown as Record<string, unknown>[],
        "recognition-rules": recognitionRules as unknown as Record<string, unknown>[],
      }
    },
    [
      orgId,
      operatingCompanyId,
      subscriptions,
      plans,
      subscriptionLines,
      subscriptionAmendments,
      usageEvents,
      usageCharges,
      ratingBacklog,
      priceTiers,
      pastDue,
      dueToBill,
      bundleRows,
      entitlements,
      paymentIntents,
      deferredSchedules,
      deferredLines,
      recognitionRules,
    ],
  )

  const dataState = {
    dashboard: { status: "ready" as const },
    "subscriptions": moduleQueryState(subscriptionsQuery),
    "plans": moduleQueryState(plansQuery),
    "lines": moduleQueryState(subscriptionLinesQuery),
    "amendments": moduleQueryState(subscriptionAmendmentsQuery),
    "usage-events": moduleQueryState(usageEventsQuery),
    "usage-charges": moduleQueryState(usageChargesQuery),
    "rating-backlog": moduleQueryState(ratingBacklogQuery),
    "price-tiers": moduleQueryState(priceTiersQuery),
    "past-due": moduleQueryState(pastDueQuery),
    "due-to-bill": moduleQueryState(dueToBillQuery),
    "entitlements": moduleQueryState(entitlementsQuery),
    "bundles": moduleQueryState(bundlesQuery),
    "payment-intents": moduleQueryState(paymentIntentsQuery),
    "deferred-schedules": moduleQueryState(deferredSchedulesQuery),
    "deferred-lines": moduleQueryState(deferredLinesQuery),
    "recognition-rules": moduleQueryState(recognitionRulesQuery),
  }

  const actionTabs: Record<string, keyof typeof dataState> = {
    createSubscription: "subscriptions", importSubscriptionCsv: "subscriptions",
    createPlan: "plans", importPlanCsv: "plans", createPriceTier: "price-tiers",
    createDeferredSchedule: "deferred-schedules", createRecognitionRule: "recognition-rules",
  }
  const actionUsable = (action: string) => {
    const tab = actionTabs[action]
    if (tab == null || !canUseModuleData(dataState[tab])) return false
    const lookups = action === "createSubscription" ? [saleOrdersQuery, plansQuery]
      : action === "createPlan" ? [pricelistsQuery, journalsQuery, productsQuery] : []
    return lookups.every((query) => moduleQueryState(query).status === "ready")
  }
  const planSetupMissing = quickActionForm?.action === "createPlan" && actionUsable("createPlan")
    && (pricelists.length === 0 || journals.length === 0 || products.length === 0)
  const quickActionUsable = !planSetupMissing && (quickActionForm == null || actionUsable(quickActionForm.action))
  const quickActionDenied = quickActionForm != null && dataState[actionTabs[quickActionForm.action]]?.status === "denied"
  const plansUsable = canUseModuleData(dataState.plans)
  const recognizeUsable = canUseModuleData(dataState["deferred-lines"])
  useEffect(() => {
    if (!plansUsable) cancelForm()
    if (quickActionDenied) setQuickActionForm(null)
    if (!recognizeUsable) {
      setRecognizeLineId(null)
      setRecognizeMoveId("")
    }
  }, [plansUsable, recognizeUsable, quickActionDenied, cancelForm])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    if (!actionUsable(action)) throw new Error(t("subscriptions.forms.sourceUnavailable", { defaultValue: "Required records could not be verified. Retry the source list before saving. Your entries are retained." }))
    if (action === "createSubscription") {
      const params = toCreateSubscriptionFromSaleOrderParams(formData, saleOrders, operatingCompanyId)
      if (!params) throw new Error(t("subscriptions.forms.newSubscription.invalidSelection", { defaultValue: "Select a sales order from the active company, a plan, and a valid start date. Your entries are retained." }))
      await createSubscription.mutateAsync(params)
      showWorkflowToast({ kind: "success", title: t("subscriptions.workflow.draftCreated"), description: t("subscriptions.workflow.draftExplanation"), action: { label: t("subscriptions.workflow.viewSubscriptions"), onClick: () => router.push("/subscriptions?tab=subscriptions&filter=state:draft") } })
    } else if (action === "createPlan") {
      const params = toCreateSubscriptionPlanParams(formData, pricelists, operatingCompanyId)
      if (!params) throw new Error(t("subscriptions.forms.newPlan.invalidSelection", { defaultValue: "Enter a plan name and select a price list with a currency, an invoice journal, and a product." }))
      await createPlan.mutateAsync(params)
    } else if (action === "createPriceTier") {
      const params = buildCreateSubscriptionPriceTierParams(formData)
      await createPriceTier.mutateAsync(params)
    } else if (action === "createDeferredSchedule") {
      const params = buildCreateDeferredRevenueScheduleParams(formData)
      await createDeferredSchedule.mutateAsync(params)
    } else if (action === "createRecognitionRule") {
      const raw = { ...formData }
      if (raw.expenseAccountId != null && String(raw.expenseAccountId).trim() !== "") {
        raw.expenseAccountId = raw.expenseAccountId
      } else {
        delete raw.expenseAccountId
      }
      const params = buildCreateRevenueRecognitionRuleParams(raw)
      await createRecognitionRule.mutateAsync(params)
    } else if (action === "importPlanCsv") {
      const raw = formData.csvData
      if (raw == null || String(raw).trim() === "") throw new Error(t("subscriptions.forms.csvRequired", { defaultValue: "Choose or paste the CSV data before importing." }))
      await importPlanCsv.mutateAsync({ csvData: String(raw) })
    } else if (action === "importSubscriptionCsv") {
      const raw = formData.csvData
      if (raw == null || String(raw).trim() === "") throw new Error(t("subscriptions.forms.csvRequired", { defaultValue: "Choose or paste the CSV data before importing." }))
      await importSubscriptionCsv.mutateAsync({ csvData: String(raw) })
    } else {
      throw new Error(t("subscriptions.forms.unsupportedAction", { defaultValue: "This form action is unavailable. Close and reopen the form before trying again." }))
    }
  }

  const recognizeForm = useMemo(
    () =>
      mergeSelectOptionsForFields(recognizeDeferredRevenueLineForm(t), {
        moveId: recognizeMoveSelectOptions,
        moveLineId: recognizeMoveLineSelectOptions,
      }),
    [t, recognizeMoveSelectOptions, recognizeMoveLineSelectOptions],
  )

  const canImportPlans = checkPermission("subscription_plan", "create").allowed
  const canImportSubscriptions = checkPermission("subscription", "create").allowed
  const calendarTitle = t("operationalWorkspaces.p3.calendar", { defaultValue: "Billing calendar" })
  const billingCalendar = activeCompanyReady === true && dataState.subscriptions.status === "ready" &&
    operatingCompanyId > 0n && permissionsReady === true && checkPermission("subscription", "read").allowed
    ? [createPageContentSection({
        id: "subscription-billing-calendar",
        title: calendarTitle,
        shortcut: calendarTitle,
        hideTitle: true,
        content: <BillingCalendarPanel key={String(operatingCompanyId)} rows={subscriptions} locale={locale}
          scope={{ organizationId: orgId, companyId: operatingCompanyId }}
          currencies={currencyCodeMap(currenciesRead.state.status === "ready" ? currencies : [])} />,
      })]
    : []
  const dashboardSections = [
    createPageContentSection({
      id: "subscription-overview",
      title: t("subscriptions.workflow.needsAttention"),
      hideTitle: true,
      content: <SubscriptionOverview scope={{ organizationId: orgId, companyId: operatingCompanyId }} subscriptions={{ rows: subscriptions, state: dataState.subscriptions }} dueToBill={{ rows: dueToBill, state: dataState["due-to-bill"] }} pastDue={{ rows: pastDue, state: dataState["past-due"] }} canCreate={permissionsReady !== false && checkPermission("subscription", "create").allowed && dataState.subscriptions.status === "ready"} onCreate={() => setCreateOpen(true)} />,
    }),
    ...billingCalendar,
    ...(dataState.subscriptions.status === "ready" ? liveSections.filter((section) => section.id === "sub-charts") : []),
    createPageContentSection({
      id: "subscription-history-basis",
      title: t("subscriptions.workflow.historyBasisTitle"),
      content: <p className="text-sm text-muted-foreground">{t("subscriptions.workflow.historyBasis")}</p>,
    }),
    ...(canImportPlans || canImportSubscriptions ? [createPageContentSection({
      id: "subscription-imports",
      title: t("subscriptions.workflow.imports"),
      hideTitle: true,
      content: (
        <ImportMenu options={[
          {
            id: "plans",
            label: t("subscriptions.dashboard.importPlanCsv"),
            onSelect: canImportPlans ? () => setQuickActionForm({ form: importPlanCsvFormConfig, action: "importPlanCsv" }) : undefined,
          },
          {
            id: "subscriptions",
            label: t("subscriptions.dashboard.importSubscriptionCsv"),
            onSelect: canImportSubscriptions ? () => setQuickActionForm({ form: importSubscriptionCsvFormConfig, action: "importSubscriptionCsv" }) : undefined,
          },
        ]} />
      ),
    })] : []),
  ]

  const workspace = withDashboardSections({
    ...config,
    tabs: config.tabs.map((tab) => tab.id === "subscriptions" ? { ...tab, insightSections: billingCalendar } : tab),
  }, dashboardSections)

  return (
    <CurrencyFormatProvider currencies={currencies} rowCurrencyKey="currencyId">
    <EntityLabelsProvider value={entityLabels}>
      <ModuleView config={workspace} data={data} dataState={dataState} activeTab={activeTab} onActiveTabChange={setActiveTab} onFormSubmit={handleFormSubmit} isPending={isFormMutationPending}
        dashboardContent={invalidHistoryPeriod ? <InvalidHistoryPeriod onClear={() => setHistoryPeriod("all")} /> : undefined}
        dashboardTimeRange={historyPeriod}
        onDashboardTimeRangeChange={setHistoryPeriod}
        historyTimeZone="UTC"
        assistantFormBlocked={createOpen || quickActionForm !== null}
        onAssistantFormScopeChange={() => { setCreateOpen(false); setQuickActionForm(null); setAssistantPrompt(undefined) }}
        onOpenCreateForm={(tabId, assistant) => {
          setAssistantPrompt(assistant?.prompt)
          if (tabId === "subscriptions") setCreateOpen(true)
          else { const tab = config.tabs.find((candidate) => candidate.id === tabId); if (tab?.createForm && tab.createAction) setQuickActionForm({ form: tab.createForm, action: tab.createAction }) }
        }} />
      {createOpen && <SubscriptionCreateDialog key={`${orgId}:${operatingCompanyId}`} open={quickActionForm === null} onClose={() => { setCreateOpen(false); setAssistantPrompt(undefined) }} scope={{ organizationId: orgId, companyId: operatingCompanyId }} assistantPrompt={assistantPrompt} orders={saleOrders} plans={plans} currencies={currencies} customers={moduleQueryState(contactsQuery).status === "ready" ? contactsQuery.data ?? [] : []}
        sourceState={mergeModuleStates([dataState.subscriptions, moduleQueryState(saleOrdersQuery), dataState.plans])}
        onRetry={() => { void saleOrdersQuery.refetch(); void plansQuery.refetch(); void subscriptionsQuery.refetch() }}
        onCreatePlan={checkPermission("subscription_plan", "create").allowed ? () => setQuickActionForm({ form: planFormConfig, action: "createPlan" }) : undefined}
        pending={createSubscription.isPending}
        onSubmit={async (values) => {
          if (!checkPermission("subscription", "create").allowed) throw new Error(t("subscriptions.workflow.source.denied"))
          await handleFormSubmit("subscriptions", "createSubscription", values)
        }} />}

      <FormModal
        open={quickActionForm !== null}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.action === "createSubscription" ? subscriptionFormConfig
          : quickActionForm?.action === "createPlan" ? planFormConfig
          : quickActionForm?.form ?? subscriptionFormConfig}
        isPending={isFormMutationPending}
        submissionDisabled={!quickActionUsable}
        formLeadingActions={planSetupMissing ? <div className="flex flex-wrap items-center gap-2">
          <NewTabLink href="/accounting?tab=account-journals">{t("subscriptions.workflow.openAccounting")}</NewTabLink>
          <NewTabLink href="/sales?tab=pricelists">{t("subscriptions.workflow.openCatalog")}</NewTabLink>
          <Button type="button" variant="outline" size="sm" onClick={() => { void pricelistsQuery.refetch(); void productsQuery.refetch(); void journalsQuery.refetch() }}>{t("subscriptions.workflow.refreshSetup")}</Button>
        </div> : !quickActionUsable ? <Button type="button" variant="outline" onClick={() => {
          const tab = quickActionForm ? actionTabs[quickActionForm.action] : undefined
          const state = tab ? dataState[tab] : undefined
          if (state && "onRetry" in state) state.onRetry?.()
          const lookups = quickActionForm?.action === "createSubscription" ? [saleOrdersQuery, plansQuery]
            : quickActionForm?.action === "createPlan" ? [pricelistsQuery, journalsQuery, productsQuery] : []
          lookups.forEach((query) => { void query.refetch() })
        }}>{t("common.retry", { defaultValue: "Retry" })}</Button> : undefined}
        submitError={planSetupMissing ? t("subscriptions.workflow.planSetup") : !quickActionUsable ? t("subscriptions.forms.sourceUnavailable", { defaultValue: "Required records could not be verified. Retry the source list before saving. Your entries are retained." }) : null}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      {canUseModuleData(dataState.subscriptions) && subscriptionActions.dialogs}
      {plansUsable && formDialog}
      <FormModal
        key={recognizeLineId != null ? `recognize-${recognizeMoveId || "new"}` : "recognize-closed"}
        open={recognizeLineId !== null && recognizeUsable}
        onOpenChange={(open) => {
          if (!open) {
            setRecognizeLineId(null)
            setRecognizeMoveId("")
          }
        }}
        config={recognizeForm}
        onValuesChange={(values) => {
          const moveId = String(values.moveId ?? "")
          if (moveId !== recognizeMoveId) setRecognizeMoveId(moveId)
        }}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (recognizeLineId == null || !recognizeUsable) throw new Error(t("subscriptions.forms.sourceUnavailable", { defaultValue: "Required records could not be verified. Retry the source list before saving. Your entries are retained." }))
          const moveId = formData.moveId
          const moveLineId = formData.moveLineId
          const params = buildRecognizeDeferredRevenueParams({ moveId, moveLineId })
          await recognizeDeferred.mutateAsync({
            lineId: BigInt(recognizeLineId),
            params,
          })
          setRecognizeLineId(null)
        }}
      />
    </EntityLabelsProvider>
    </CurrencyFormatProvider>
  )
}
