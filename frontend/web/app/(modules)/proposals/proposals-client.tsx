"use client"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { ProposalFollowupPanel } from "./proposal-followup-panel"
import { awardNeedsOrder } from "./proposal-followups"
import { scopedById } from "../../../components/operational-followups-model"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useCompanyReviewQueue } from "@/lib/use-company-review-queue"
import { canUseModuleData, moduleCollection, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import { i18n, useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { AskAboutWorkspaceRecord } from "../../../components/ask-about-record-button"
import { variantTag } from "@lumiere/erp-workflows"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { useModuleTab } from "@/hooks/use-module-tab"
import {
  ModuleView,
  FormModal,
  newProposalForm,
  editProposalForm,
  proposalsTableConfig,
  MissingOrganization,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  convertOpportunityToOrderForm,
} from "@lumiere/ui"
import type { EntityAction, FormConfig, ModuleConfig } from "@lumiere/ui"
import { proposalsModuleConfig } from "@/lib/module-dashboard-configs"
import { useProposalsModuleSubscription } from "@/lib/module-subscription-hooks"
import { proposalPrimaryLabel } from "@lumiere/stdb/read-models"
import {
  useProposals,
  useCreateProposal,
  useUpdateProposal,
  useUpdateProposalStatus,
  useApproveProposal,
  useConvertProposalToSaleOrder,
} from "@lumiere/query-hooks/hooks/proposals"
import { usePricelists, useSaleOrders } from "@lumiere/query-hooks/hooks/sales"
import { proposalOrderLinks } from "@lumiere/query-hooks/hooks/cross-record-links"
import { CrossRecordLinks } from "../../../components/order-handoff-links"
import { useWarehouseChoice } from "@/lib/use-warehouse-choice"
import { withFormChoiceSetup } from "@lumiere/ui/lib/form-choice-setup"
import type { Proposal } from "@lumiere/query-hooks/hooks/proposals"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { fetchQueryList, rqBigIntKey } from "@lumiere/query-hooks/http"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { currencyOptionsFromRows } from "@/lib/form-lookup"
import {
  Archive,
  Award,
  Check,
  ExternalLink,
  Eye,
  FileOutput,
  Pencil,
  Send,
  ThumbsDown,
} from "lucide-react"

interface ProposalsClientProps {
  initialProposals?: Proposal[]
  organizationId?: number
}

type ProposalsClientLoadedProps = Omit<ProposalsClientProps, "organizationId"> & {
  organizationId: number
}

const BUILTIN_PROPOSAL_TEMPLATES: Record<string, unknown>[] = [
  {
    id: "tpl-commercial",
    get name() { return i18n.t("proposals.builtInTemplates.commercialProposal") },
    get category() { return i18n.t("proposals.builtInTemplates.commercial") },
    sectionCount: 5,
    get description() { return i18n.t("proposals.proposalsClient.executiveSummaryScopeTimelinePricingAndTerms") },
    usageCount: 0,
    createdAt: new Date().toISOString(),
  },
  {
    id: "tpl-tender",
    get name() { return i18n.t("proposals.builtInTemplates.tenderResponse") },
    get category() { return i18n.t("proposals.builtInTemplates.tender") },
    sectionCount: 7,
    get description() { return i18n.t("proposals.proposalsClient.complianceMatrixMethodologyTeamAndBidPricing") },
    usageCount: 0,
    createdAt: new Date().toISOString(),
  },
  {
    id: "tpl-grant",
    get name() { return i18n.t("proposals.builtInTemplates.grantApplication") },
    get category() { return i18n.t("proposals.builtInTemplates.grant") },
    sectionCount: 6,
    get description() { return i18n.t("proposals.proposalsClient.needStatementOutcomesBudgetAndEvaluationCriteria") },
    usageCount: 0,
    createdAt: new Date().toISOString(),
  },
]

function normalizeProposalStatus(raw: unknown): string {
  const status = variantTag(raw).toLowerCase()
  return status ? status[0]!.toUpperCase() + status.slice(1) : "Draft"
}

function isApprovedForAward(approval: unknown): boolean {
  return approval != null && !(typeof approval === "object" && "none" in approval)
}

function proposalFieldValue(row: Record<string, unknown>, fieldName: string): unknown {
  switch (fieldName) {
    case "title":
      return row.title ?? ""
    case "clientName":
      return row.clientName ?? row.client_name ?? ""
    case "value":
      return row.value ?? 0
    case "deadline":
      if (row.deadline == null) return ""
      if (typeof row.deadline === "string") return row.deadline.split("T")[0]
      return new Date(Number(row.deadline) / 1000).toISOString().split("T")[0]
    case "description":
      return row.description ?? ""
    default:
      return ""
  }
}

export function ProposalsClient(props: ProposalsClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <ProposalsCompanyWorkspace {...props} organizationId={props.organizationId} />
}

function ProposalsCompanyWorkspace(props: ProposalsClientLoadedProps) {
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(props.organizationId) ?? 0n
  return (
    <ProposalsClientLoaded
      key={`${props.organizationId}:${operatingCompanyId}`}
      {...props}
      operatingCompanyId={operatingCompanyId}
    />
  )
}

function ProposalsClientLoaded({
  initialProposals,
  organizationId,
  operatingCompanyId,
}: ProposalsClientLoadedProps & { operatingCompanyId: bigint }) {
  useProposalsModuleSubscription()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const moduleConfig = useMemo(() => proposalsModuleConfig(t), [t])
  const { orgId } = orgBigInts(organizationId)
  const { activeCompanyReady } = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const companyReady = activeCompanyReady === true && operatingCompanyId > 0n
  const canReview = permissionsReady === true && checkPermission("module:proposals", "read").allowed &&
    checkPermission("proposal", "read").allowed
  const canCreate = companyReady && permissionsReady !== false && checkPermission("proposal", "create").allowed
  const canWrite = companyReady && permissionsReady !== false && checkPermission("proposal", "write").allowed
  const canConvert = canWrite && checkPermission("sale_order", "create").allowed
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string } | null>(null)
  const [editRow, setEditRow] = useState<Record<string, unknown> | null>(null)
  const [convertProposalId, setConvertProposalId] = useState<string | number | null>(null)
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? "dashboard",
    moduleConfig.tabs.map((tab) => tab.id),
  )

  const proposalsRead = moduleCollection(useProposals(orgId, initialProposals))
  const proposals = useMemo(
    () => companyReady
      ? proposalsRead.rows
        .filter((row) => parseStrictU64(row.companyId) === operatingCompanyId)
        .map((row) => ({ ...row, status: normalizeProposalStatus(row.status) }))
      : [],
    [companyReady, operatingCompanyId, proposalsRead.rows],
  )
  const review = useCompanyReviewQueue("proposals", proposalsRead, orgId, operatingCompanyId)
  const reviewState: ModuleDataState = !companyReady || !permissionsReady
    ? { status: "loading" }
    : canReview ? review.state : { status: "denied" }
  const reviewCount = reviewState.status === "ready" ? review.rows.length : null
  const reviewRows = useMemo(
    () => reviewCount == null ? [] : review.rows.map((row) => ({ ...row, status: "Review" })),
    [review.rows, reviewCount],
  )
  const { data: currencies = [] } = useCurrencies()
  const createProposal = useCreateProposal(orgId, operatingCompanyId)
  const updateProposal = useUpdateProposal(orgId, operatingCompanyId)
  const updateProposalStatus = useUpdateProposalStatus(orgId, operatingCompanyId)
  const approveProposal = useApproveProposal(orgId, operatingCompanyId)
  const convertProposal = useConvertProposalToSaleOrder(orgId, operatingCompanyId)
  const { data: pricelists = [] } = usePricelists(orgId)
  const { options: warehouseOptions, help: warehouseChoiceHelp } = useWarehouseChoice(orgId, operatingCompanyId)
  const { data: saleOrders = [], isLoading: saleOrdersLoading, isError: saleOrdersError } = useSaleOrders(orgId)

  const isPending =
    createProposal.isPending ||
    updateProposal.isPending ||
    updateProposalStatus.isPending ||
    approveProposal.isPending ||
    convertProposal.isPending

  const convertFormConfig = useMemo((): FormConfig => {
    const options = (rows: unknown[]) =>
      rows.map((value) => {
        const row = value as { id?: unknown; name?: unknown }
        return { value: String(row.id ?? ""), label: String(row.name ?? row.id ?? "") }
      })
    const pricelistOptions = options(pricelists)
    const base = mergeSelectOptionsForFields(
      { ...convertOpportunityToOrderForm(t), id: "convert-proposal-order" },
      { pricelistId: pricelistOptions, warehouseId: warehouseOptions },
    )
    const defaults: { pricelistId?: string; warehouseId?: string } = {}
    if (pricelistOptions[0]) defaults.pricelistId = pricelistOptions[0].value
    if (warehouseOptions[0]) defaults.warehouseId = warehouseOptions[0].value
    return withFormChoiceSetup(mergeFieldDefaultValues(base, defaults), { warehouseId: warehouseChoiceHelp })
  }, [t, pricelists, warehouseOptions, warehouseChoiceHelp])

  const currencyOptions = useMemo(() => currencyOptionsFromRows(currencies), [currencies])
  const proposalCreateForm = useMemo(
    () => mergeSelectOptionsForFields(newProposalForm(t), { currencyId: currencyOptions }),
    [t, currencyOptions],
  )

  const activeCount = proposals.filter((p) => {
    const s = normalizeProposalStatus(p.status)
    return s === "Draft" || s === "Review" || s === "Submitted"
  }).length
  const awardedCount = proposals.filter((p) => normalizeProposalStatus(p.status) === "Awarded").length
  const submittedCount = proposals.filter((p) => normalizeProposalStatus(p.status) === "Submitted").length

  const pipelineValues = new Map<string, number>()
  for (const proposal of proposals) {
    if (proposal.status === "Rejected" || proposal.status === "Archived" || proposal.value == null) continue
    const code = currencies.find((row) => String(row.id) === String(proposal.currencyId))?.code
    const value = Number(proposal.value)
    if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code) || !Number.isFinite(value)) continue
    pipelineValues.set(code, (pipelineValues.get(code) ?? 0) + value)
  }
  const pipelineValueLabel = [...pipelineValues]
    .map(([currency, value]) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value))
    .join(" · ") || "—"

  const setStatus = useCallback(
    async (proposalId: string | number | bigint, status: string) => {
      await updateProposalStatus.mutateAsync({ proposalId, status })
    },
    [updateProposalStatus],
  )

  const proposalRowActions = useMemo((): EntityAction[] => {
    return [
      {
        id: "open-proposal",
        label: t("proposals.actions.open"),
        icon: ExternalLink,
        variant: "outline",
        requiresSelection: true,
        onClick: (rows) => {
          const row = rows[0]
          if (!row?.id) return
          const title = encodeURIComponent(String(row.title ?? ""))
          router.push(`/proposals/${row.id}?title=${title}&orgId=${organizationId}`)
        },
      },
      {
        id: "edit-proposal",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.edit"),
        icon: Pencil,
        requiresSelection: true,
        onClick: (rows) => {
          const row = rows[0]
          if (row) setEditRow(row)
        },
      },
      {
        id: "submit-review",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.submitForReview"),
        icon: Eye,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) => rows.every((row) => normalizeProposalStatus(row.status) === "Draft"),
        successMessage: t("common.actionCompleted", { action: t("proposals.actions.submitForReview") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id || normalizeProposalStatus(row.status) !== "Draft") return
          await setStatus(row.id as string | number, "review")
        },
      },
      {
        id: "submit-proposal",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.submit"),
        icon: Send,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) => rows.every((row) => normalizeProposalStatus(row.status) === "Review"),
        successMessage: t("common.actionCompleted", { action: t("proposals.actions.submit") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id || normalizeProposalStatus(row.status) !== "Review") return
          await setStatus(row.id as string | number, "submitted")
        },
      },
      {
        id: "approve-proposal",
        permission: { resource: "proposal", action: "approve" },
        label: t("proposals.actions.approveForAward", { defaultValue: "Approve for award" }),
        icon: Check,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) => rows.every((row) => normalizeProposalStatus(row.status) === "Submitted" && !isApprovedForAward(row.awardApprovedAt ?? row.award_approved_at)),
        onClick: async ([row]) => {
          if (!row?.id) return
          await approveProposal.mutateAsync(String(row.id))
        },
      },
      {
        id: "award-proposal",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.award"),
        icon: Award,
        variant: "default",
        requiresSelection: true,
        isApplicable: (rows) => rows.every((row) => normalizeProposalStatus(row.status) === "Submitted" && isApprovedForAward(row.awardApprovedAt ?? row.award_approved_at)),
        successMessage: t("common.actionCompleted", { action: t("proposals.actions.award") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id || normalizeProposalStatus(row.status) !== "Submitted") return
          await setStatus(row.id as string | number, "awarded")
        },
      },
      {
        id: "convert-proposal-order",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.convertToSaleOrder"),
        icon: FileOutput,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) =>
          canConvert && rows.every(awardNeedsOrder),
        onClick: (rows) => {
          const row = rows[0]
          if (!canConvert || !row?.id || !awardNeedsOrder(row)) return
          setConvertProposalId(row.id as string | number)
        },
      },
      {
        id: "reject-proposal",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.reject"),
        icon: ThumbsDown,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) =>
          rows.every((row) => {
            const s = normalizeProposalStatus(row.status)
            return s !== "Rejected" && s !== "Archived"
          }),
        successMessage: t("common.actionCompleted", { action: t("proposals.actions.reject") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id) return
          const s = normalizeProposalStatus(row.status)
          if (s === "Rejected" || s === "Archived") return
          await setStatus(row.id as string | number, "rejected")
        },
      },
      {
        id: "archive-proposal",
        permission: { resource: "proposal", action: "write" },
        label: t("proposals.actions.archive"),
        icon: Archive,
        variant: "outline",
        requiresSelection: true,
        isApplicable: (rows) =>
          rows.every((row) => {
            const s = normalizeProposalStatus(row.status)
            return s === "Awarded" || s === "Rejected"
          }),
        successMessage: t("common.actionCompleted", { action: t("proposals.actions.archive") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id) return
          const s = normalizeProposalStatus(row.status)
          if (s === "Archived") return
          if (s !== "Awarded" && s !== "Rejected") return
          await setStatus(row.id as string | number, "archived")
        },
      },
    ]
  }, [t, setStatus, approveProposal, canConvert, router, organizationId])

  const editFormConfig = useMemo((): FormConfig | null => {
    if (!editRow) return null
    const base = editProposalForm(t)
    const defaults: Record<string, unknown> = {}
    for (const section of base.sections) {
      for (const field of section.fields) {
        defaults[field.name] = proposalFieldValue(editRow, field.name)
      }
    }
    return mergeFieldDefaultValues(base, defaults)
  }, [editRow, t])

  const liveSections = useMemo(() => {
    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                { label: t("proposals.proposalsClient.activeProposals"), value: String(activeCount), icon: "ClipboardList" },
                { label: t("proposals.proposals.filters.status.options.Submitted"), value: String(submittedCount), icon: "Send" },
                { label: t("proposals.proposals.filters.status.options.Awarded"), value: String(awardedCount), icon: "Award" },
                { label: t("crm.dashboard.pipelineValue"), value: pipelineValueLabel, icon: "TrendingUp" },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            new_proposal: () => setQuickActionForm({ form: proposalCreateForm, action: "createProposal" }),
            use_template: () => setActiveTab("templates"),
            review_pending: () => setActiveTab("proposal-review"),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions
                .filter(({ id }) => (id !== "new_proposal" || canCreate) && (id !== "review_pending" || canReview))
                .map((action) => ({
                  ...action,
                  label: action.id === "review_pending" && reviewCount != null
                    ? t("proposals.review.loaded", { total: reviewCount })
                    : action.label,
                  onClick: handlers[action.id],
                })),
            },
          }
        }
        return w
          })
  }, [activeCount, submittedCount, awardedCount, pipelineValueLabel, canCreate, canReview, reviewCount, moduleConfig, proposalCreateForm, setActiveTab, t])

  const proposalInsights = useMemo(() => {
    if (!companyReady || !canReview || proposalsRead.state.status !== "ready") return []
    const title = t("operationalWorkspaces.p3.proposals", { defaultValue: "Proposal follow-up" })
    return [createPageContentSection({
      id: "proposal-followups",
      title,
      shortcut: title,
      content: <ProposalFollowupPanel rows={proposalsRead.rows} scope={{ organizationId: orgId, companyId: operatingCompanyId }}
        onConvert={canConvert && !isPending ? setConvertProposalId : undefined} />,
    })]
  }, [companyReady, canReview, proposalsRead.state.status, proposalsRead.rows, t, orgId, operatingCompanyId, canConvert, isPending])

  const config = useMemo(
    (): ModuleConfig => ({
      ...moduleConfig,
      tabs: withDashboardSections(moduleConfig, [...liveSections, ...proposalInsights]).tabs.map((tab) => {
        if (tab.id === "proposals" || tab.id === "proposal-review") {
          const reviewing = tab.id === "proposal-review"
          const entityConfig = proposalsTableConfig(t, {
            formatProposalDisplayName: proposalPrimaryLabel,
            actions: reviewing
              ? proposalRowActions.filter(({ id }) => ["open-proposal", "edit-proposal", "submit-proposal", "reject-proposal"].includes(id))
              : proposalRowActions,
          })
          if (reviewing && entityConfig.view.mode === "table") {
            entityConfig.id = "proposal-review-table"
            entityConfig.view.filters = []
            entityConfig.view.emptyMessage = t("proposals.review.empty")
          }
          return {
            ...tab,
            ...(!reviewing && {
              insightSections: proposalInsights,
              createForm: proposalCreateForm,
              createPermission: { resource: "proposal", action: "create" as const },
            }),
            entityConfig,
            recordSheet: {
              titleKey: "title",
              statusKey: "status",
              auditTableName: "proposal",
              actions: (row, close) => <AskAboutWorkspaceRecord actionKey="proposals.proposal.open"
                companyId={row.companyId ?? row.company_id} recordId={row.id}
                label={String(row.title ?? "")} activeTab={tab.id} closeRecord={close} />,
              detailConfig: { mode: "detail", sections: [{ id: "proposal", fields: [
                { key: "title", label: t("proposals.proposals.columns.title") },
                { key: "clientName", label: t("proposals.proposals.columns.clientName") },
              ] }] },
              customTabs: [{
                id: "handoffs",
                label: t("proposals.proposals.columns.saleOrderId"),
                content: (record) => saleOrdersLoading ? <p>{t("subscriptions.subscriptionsClient.loadingLinkedRecords")}</p> : (
                  <CrossRecordLinks testIdPrefix="proposal-handoff"
                    result={saleOrdersError
                      ? { status: "unavailable", links: [], reason: t("proposals.proposalsClient.linkedSalesUnavailable") }
                      : proposalOrderLinks(record, { organizationId: orgId, companyId: operatingCompanyId }, saleOrders)}
                  />
                ),
              }],
            },
          }
        }
        return tab
      }),
    }),
    [liveSections, moduleConfig, proposalCreateForm, proposalRowActions, t, orgId, operatingCompanyId, saleOrders, saleOrdersLoading, saleOrdersError, proposalInsights],
  )

  const data = useMemo(
    () => ({
      proposals: proposals as unknown as Record<string, unknown>[],
      "proposal-review": reviewRows,
      templates: BUILTIN_PROPOSAL_TEMPLATES,
    }),
    [proposals, reviewRows],
  )

  const dataState = { dashboard: proposalsRead.state, proposals: proposalsRead.state, "proposal-review": reviewState }
  const conversionSource = convertProposalId != null && canReview && proposalsRead.state.status === "ready"
    ? scopedById(proposalsRead.rows, { organizationId: orgId, companyId: operatingCompanyId }).get(String(convertProposalId))
    : undefined
  const proposalsUsable = companyReady && canUseModuleData(proposalsRead.state)
  useEffect(() => {
    // Proposal dialogs close when the proposals read is denied or fails.
    if (proposalsUsable) return
    setQuickActionForm(null)
    setEditRow(null)
    setConvertProposalId(null)
  }, [proposalsUsable])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    if (!proposalsUsable) throw new Error(t("calendar.calendarClient.requiredDataIsUnavailableRefreshAndTryAgain"))
    if (action === "createProposal") {
      if (!canCreate) throw new Error(t("common.permissionDenied", { defaultValue: "Permission denied" }))
      const title = String(formData.title ?? "").trim()
      if (!title) return
      const descriptionRaw = formData.description != null ? String(formData.description).trim() : ""
      const typeRaw = formData.type != null ? String(formData.type).trim() : ""
      const partnerRaw = formData.partnerId ?? formData.partner_id
      const currencyId = Number(formData.currencyId)
      if (!Number.isSafeInteger(currencyId) || currencyId <= 0) return
      await createProposal.mutateAsync({
        title,
        clientName: String(formData.clientName ?? "").trim(),
        currencyId,
        value: Number(formData.value ?? 0),
        deadline: formData.deadline ? new Date(String(formData.deadline)) : undefined,
        description: descriptionRaw || undefined,
        partnerId:
          partnerRaw != null && String(partnerRaw).trim() !== ""
            ? BigInt(String(partnerRaw))
            : undefined,
        metadata: typeRaw ? JSON.stringify({ type: typeRaw }) : undefined,
      })

      let created: Record<string, unknown> | undefined
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const rows = await queryClient.fetchQuery({
          queryKey: ["proposals", rqBigIntKey(orgId)],
          queryFn: () => fetchQueryList("/api/query/proposals", t("proposals.errors.failedToFetchProposals")),
        })
        created = [...rows]
          .filter((row) => String(row.title ?? "") === title)
          .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))[0]
        if (created?.id != null) break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }

      if (created?.id == null) {
        throw new Error(t("proposals.proposalsClient.proposalWasCreatedButDidNotAppearInTheProposalsQuery", { value1: title }))
      }

      router.push(
        `/proposals/${String(created.id)}?title=${encodeURIComponent(title)}&orgId=${organizationId}`,
      )
      return
    }
    if (action === "updateProposal" && editRow?.id != null) {
      if (!canWrite) throw new Error(t("common.permissionDenied", { defaultValue: "Permission denied" }))
      await updateProposal.mutateAsync({
        proposalId: editRow.id as string | number,
        title: String(formData.title ?? "").trim(),
        clientName: String(formData.clientName ?? "").trim(),
        value: Number(formData.value ?? 0),
        deadline: formData.deadline ? String(formData.deadline) : null,
        description: formData.description != null ? String(formData.description) : null,
      })
      setEditRow(null)
    }
  }

  return (
    <>
      {currencyOptions.length > 0 ? (
        <span className="sr-only" data-testid="proposal-currencies-ready">
          {t("proposals.proposalsClient.currencyOptionsReady")}{" "}</span>
      ) : null}
      <ModuleView
        config={config}
        data={data}
        dataState={dataState}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        isPending={isPending}
        onFormSubmit={handleFormSubmit}
      />
      <FormModal
        open={quickActionForm !== null && proposalsUsable && canCreate}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? proposalCreateForm}
        isPending={isPending}
        onSubmit={async (formData) => {
          if (quickActionForm) await handleFormSubmit("dashboard", quickActionForm.action, formData)
        }}
      />
      {convertProposalId != null && conversionSource && awardNeedsOrder(conversionSource) && canConvert ? (
        <FormModal
          open
          onOpenChange={(open) => !open && setConvertProposalId(null)}
          config={convertFormConfig}
          isPending={isPending}
          onSubmit={async (formData) => {
            if (!warehouseOptions.some(choice => choice.value === String(formData.warehouseId))) {
              throw new Error(warehouseChoiceHelp.message)
            }
            const order = await convertProposal.mutateAsync({
              proposalId: convertProposalId,
              pricelistId: String(formData.pricelistId ?? ""),
              warehouseId: String(formData.warehouseId ?? ""),
            })
            setConvertProposalId(null)
            showWorkflowToast({
              kind: "success",
              title: t("proposals.actions.saleOrderCreated", { defaultValue: "Sales order created" }),
              action: {
                label: t("proposals.actions.openSaleOrder", { defaultValue: "Open sales order" }),
                onClick: () => router.push(`/sales/orders/${order.id}`),
              },
            })
          }}
        />
      ) : null}
      {editFormConfig && proposalsUsable && canWrite ? (
        <FormModal
          open
          onOpenChange={(open) => !open && setEditRow(null)}
          config={editFormConfig}
          isPending={isPending}
          onSubmit={async (formData) => handleFormSubmit("proposals", "updateProposal", formData)}
        />
      ) : null}
    </>
  )
}
