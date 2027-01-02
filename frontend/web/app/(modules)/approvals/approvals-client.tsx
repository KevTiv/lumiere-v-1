"use client"

import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { OperationalPageComposition } from "../../../components/operational-page-composition"

import { useEffect, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { assistantAllows, draftPermissions } from "@/lib/assistant-permissions"
import { DashboardHeader, MissingOrganization, Button, Label, useRBAC } from "@lumiere/ui"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@lumiere/ui/components/tabs"
import { useAiActionDraftInbox } from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { AiActionDraftsClient } from "../ai-action-drafts/ai-action-drafts-client"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { Badge } from "@lumiere/ui/components/badge"
import { Textarea } from "@lumiere/ui/components/textarea"
import {
  approvalRecordHref,
  humanTaskCompanyId,
  humanTaskId,
  humanTaskRevision,
  humanTaskSubjectId,
  humanTaskSubjectModel,
  isAiDraftApprovalRequest,
  taskStatusTag,
  useClaimHumanTask,
  useDecideHumanTask,
  useCommentHumanTask,
  useHumanTaskInbox,
  type HumanTaskRow,
} from "@lumiere/query-hooks/hooks/approvals"
import {
  approvalActorOptions,
  approvalSelection,
  resolveApprovalActor,
} from "@lumiere/query-hooks/hooks/approval-controls"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { apiFetch } from "@lumiere/query-hooks/http"
import { parseWorkBoardPage, workActionsForActor, workBoardQueryKey, workBoardQueryPath, type WorkBoardScope, type WorkTaskRow } from "@lumiere/query-hooks/hooks/work-board-model"
import { AskAboutRecordButton } from "../../../components/ask-about-record-button"
import { canReadWorkflowWork } from "../../../components/work-board/work-board-permissions"
import { CheckCircle2, ExternalLink, FilePenLine, Hand, XCircle } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessTone,
} from "@lumiere/ui/components/process-tree"
import { approvalInboxTarget, approvalRequestTarget, approvalTaskMatchesTarget, approvalSubjectKind } from "./approval-inbox-view"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { PaymentReviewButton } from "../../../components/payment-review-button"
import { ApprovalSourceDetails } from "./approval-source-details"
import { SubmissionReview } from "../../../components/submission-review"
import { approvalRequestedEffect } from "./approval-source-summary"

function hasValidOrganizationId(value?: number): value is number {
  return value != null && value > 0
}

export function ApprovalsClient({
  organizationId,
  initialView = "approvals",
  draftId,
}: {
  organizationId?: number
  initialView?: "approvals" | "ai-drafts"
  draftId?: number
}) {
  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />
  return <ApprovalsLoaded organizationId={organizationId} initialView={initialView} draftId={draftId} />
}

function ApprovalsLoaded({
  organizationId,
  initialView,
  draftId,
}: {
  organizationId: number
  initialView: "approvals" | "ai-drafts"
  draftId?: number
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const session = useErpSession()
  const { identity } = session
  const rbac = useRBAC()
  const { checkPermission, permissionsReady, currentUser, roles, policies } = rbac
  const drafts = draftPermissions(assistantAllows(rbac, session.organizationId === organizationId ? identity : null))
  const requestedView = searchParams.get("view") === "ai-drafts" ? "ai-drafts" : initialView
  const activeView: "approvals" | "ai-drafts" =
    requestedView === "ai-drafts" && drafts.read ? "ai-drafts" : "approvals"
  const canReviewRules = permissionsReady === true && checkPermission("module:workflows", "read").allowed
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const aiDraftScopeKey = JSON.stringify([identity, organizationId, operatingCompanyId])
  const aiDraftInboxQuery = useAiActionDraftInbox(
    organizationId,
    drafts.read && Boolean(identity) && operatingCompanyId != null && session.activeCompanyReady === true,
    aiDraftScopeKey,
    operatingCompanyId ?? undefined,
  )
  const pendingAiDraftsCount = useMemo(
    () =>
      (aiDraftInboxQuery.data ?? []).filter(
        (row) => String(row.companyId) === String(operatingCompanyId) && String(row.status ?? "").toLowerCase() === "pending",
      ).length,
    [aiDraftInboxQuery.data, operatingCompanyId],
  )
  const setActiveView = (nextView: string) => {
    const params = new URLSearchParams(searchParams.toString())
    if (nextView === "ai-drafts") {
      params.set("view", "ai-drafts")
    } else {
      params.delete("view")
      params.delete("draft")
    }
    const qs = params.toString()
    router.replace(qs ? `/approvals?${qs}` : "/approvals", { scroll: false })
  }
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()
  const exactRequested = searchParams.has("taskId") || searchParams.has("taskCompany")
  const exactTaskId = approvalRequestTarget(searchParams.get("taskId"), searchParams.get("taskCompany"), operatingCompanyId)
  const exactScopeReady = permissionsReady === true && canReadWorkflowWork(checkPermission) && session.activeCompanyReady === true
    && session.organizationId === organizationId && currentUser?.id === identity
    && Boolean(identity) && identity !== "unknown"
  const exactScope: WorkBoardScope = {
    organizationId,
    companyId: operatingCompanyId ?? 0,
    actorIdentity: identity ?? "",
    authorizationKey: JSON.stringify({ currentUser, roles, policies }),
    scope: "finance",
    view: "eligible",
  }
  const exactQuery = useQuery({
    queryKey: [...workBoardQueryKey(exactScope), "approval", exactTaskId],
    enabled: exactTaskId !== null && exactScopeReady,
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const response = await apiFetch(`${workBoardQueryPath(exactScope)}&taskId=${exactTaskId}`, { cache: "no-store", signal })
      if (response.status === 403 || response.status === 404) return []
      if (!response.ok) throw new Error("Approval read failed")
      return parseWorkBoardPage(await response.json(), exactScope).data.filter((row) => String(row.id) === exactTaskId)
    },
  })
  const inboxQuery = useHumanTaskInbox(
    organizationId,
    operatingCompanyId,
    operatingCompanyId != null && !exactRequested,
  )
  const claimTask = useClaimHumanTask(organizationId, exactRequested ? exactScope : undefined)
  const decideTask = useDecideHumanTask(organizationId, exactRequested ? exactScope : undefined)
  const commentTask = useCommentHumanTask(organizationId)

  const [actionError, setActionError] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<number | null>(null)
  const [rejectReason, setRejectReason] = useState("")
  const [commentingId, setCommentingId] = useState<number | null>(null)
  const [commentText, setCommentText] = useState("")
  const [actingForByTask, setActingForByTask] = useState<Record<number, string>>({})
  useEffect(() => {
    setActionError(null)
    setRejectingId(null)
    setRejectReason("")
    setCommentingId(null)
    setCommentText("")
    setActingForByTask({})
  }, [identity, organizationId, operatingCompanyId, exactTaskId])

  const pendingTasks = useMemo(
    () =>
      (inboxQuery.data ?? []).filter((row) => {
        const status = taskStatusTag(row)
        return status === "Open" || status === "Claimed"
      }),
    [inboxQuery.data],
  )

  const target = useMemo(
    () => approvalInboxTarget(searchParams.get("model"), searchParams.get("resId")),
    [searchParams],
  )
  const recordFilterRequested = exactRequested || searchParams.has("model") || searchParams.has("resId")
  const exactRows = exactTaskId && exactScopeReady && exactQuery.isSuccess ? exactQuery.data : undefined
  const visibleTasks = useMemo(
    () => exactRequested ? exactRows ?? [] : target ? pendingTasks.filter((row) => approvalTaskMatchesTarget(row, target)) : recordFilterRequested ? [] : pendingTasks,
    [exactRequested, exactRows, pendingTasks, target, recordFilterRequested],
  )

  const aiDraftCount = useMemo(
    () => visibleTasks.filter(isAiDraftApprovalRequest).length,
    [visibleTasks],
  )

  const busy = claimTask.isPending || decideTask.isPending || commentTask.isPending || (exactRequested && exactQuery.isFetching)
  const read = exactRequested ? exactQuery : inboxQuery
  const loading = exactRequested ? exactQuery.isFetching && !exactRows : inboxQuery.isPending

  const runAction = async (action: () => Promise<void>) => {
    setActionError(null)
    try { await action() }
    catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t("approvals.errors.actionFailed", { defaultValue: "The request could not be completed. Your comment or reason is retained." }))
    }
  }

  const handleClaim = async (row: HumanTaskRow) => {
    if (operatingCompanyId == null) return
    const taskId = humanTaskId(row)
    const requested = Object.hasOwn(actingForByTask, taskId) ? actingForByTask[taskId] : undefined
    const selection = approvalSelection(row, operatingCompanyId, requested)
    await claimTask.mutateAsync({
      companyId: selection.companyId,
      taskId: selection.requestId,
      expectedRevision: selection.expectedTaskRevision,
      actingFor: selection.actingFor,
    })
    if (exactRequested) void exactQuery.refetch()
  }

  const handleDecide = async (
    row: HumanTaskRow,
    decision: "Approve" | "Reject" | "Complete",
    comment?: string,
  ) => {
    if (operatingCompanyId == null) return
    const taskId = humanTaskId(row)
    const requested = Object.hasOwn(actingForByTask, taskId) ? actingForByTask[taskId] : undefined
    const selection = approvalSelection(row, operatingCompanyId, requested)
    await decideTask.mutateAsync({
      companyId: selection.companyId,
      taskId: selection.requestId,
      expectedTaskRevision: selection.expectedTaskRevision,
      expectedInstanceRevision: selection.expectedInstanceRevision,
      decision: { tag: decision },
      actingFor: selection.actingFor,
      comment: comment ?? null,
    })
    if (exactRequested) void exactQuery.refetch()
  }

  const handleReject = async (row: HumanTaskRow) => {
    const reason = rejectReason.trim()
    if ((row.requireCommentOnReject ?? row.require_comment_on_reject) && !reason) return
    await handleDecide(row, "Reject", reason || undefined)
    setRejectingId(null)
    setRejectReason("")
  }

  const handleComment = async (row: HumanTaskRow) => {
    if (!commentText.trim()) return
    await commentTask.mutateAsync({
      companyId: humanTaskCompanyId(row),
      taskId: humanTaskId(row),
      expectedRevision: humanTaskRevision(row),
      comment: commentText.trim(),
    })
    if (exactRequested) void exactQuery.refetch()
    setCommentingId(null)
    setCommentText("")
  }

  const approvalInboxContent = (
    <OperationalPageComposition
        moduleId="approvals"
        title={t("approvals.review.title", { defaultValue: "Approval inbox" })}
        actionTarget={compositionTarget}
        sections={exactRequested ? [] : [createPageContentSection({
          id: "approval-inbox-counts",
          title: t("approvals.review.inboxSummary", { defaultValue: "Approval inbox summary" }),
          width: "1/2",
          content: <div className="rounded-(--panel-radius) border p-(--panel-padding)">
            <h3 className="font-semibold">{t("approvals.review.inboxSummary", { defaultValue: "Approval inbox summary" })}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{operatingCompanyId == null || inboxQuery.isPending || inboxQuery.isError
              ? t("approvals.errors.countUnavailable", { defaultValue: "Task count unavailable" })
              : t("approvals.companyTaskCount", { defaultValue: "{{open}} open and {{claimed}} claimed tasks in this company, across all source records.", open: pendingTasks.filter((row) => taskStatusTag(row) === "Open").length, claimed: pendingTasks.filter((row) => taskStatusTag(row) === "Claimed").length })}</p>
          </div>,
        })]}
      >
        <div className="min-w-0 space-y-(--group-gap)">

          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span data-testid="approvals-inbox-count">
              {operatingCompanyId == null ? t("financeReview.selectCompany", { defaultValue: "Select a company" }) : read.isError ? t("approvals.errors.countUnavailable", { defaultValue: "Task count unavailable" }) : loading ? t("approvals.loading", { defaultValue: "Loading approval tasks…" }) : exactRequested
                ? t("approvals.review.linkedRequest", { defaultValue: "Linked approval request" }) : recordFilterRequested
                ? t("approvals.countFiltered", { defaultValue: "{{shown}} of {{total}} open tasks", shown: visibleTasks.length, total: pendingTasks.length })
                : t("approvals.count", { defaultValue: "{{count}} open tasks", defaultValue_one: "{{count}} open task", count: pendingTasks.length })}
            </span>
            {operatingCompanyId != null && !read.isError ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                title={t("approvals.liveQueueHint", { defaultValue: "Live approval queue for the active company." })}
              >
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {t("common.live", { defaultValue: "Live" })}
              </span>
            ) : null}
            {!read.isError && !loading && aiDraftCount > 0 ? (
              <Badge variant="secondary">
                <FilePenLine className="h-3.5 w-3.5" aria-hidden="true" />
                {aiDraftCount} AI draft{aiDraftCount === 1 ? "" : "s"}
              </Badge>
            ) : null}
            {read.isFetching ? <Spinner aria-hidden="true" /> : null}
            {recordFilterRequested && (
              <Link href="/approvals" className="text-primary underline-offset-4 hover:underline">
                {t("approvals.review.clearRecordFilter", { defaultValue: "Show all requests" })}
              </Link>
            )}
          </div>

          {actionError ? <p role="alert" className="break-words text-sm text-destructive">{actionError}</p> : null}
          {operatingCompanyId == null ? (
            <div
              className={workspaceStyles.emptyNotice}
              data-testid="approvals-inbox-no-company"
            >
              Select an operating company to load your authorized task inbox.
            </div>
          ) : read.isError && (!exactRequested || exactScopeReady) ? (
            <div data-testid="approvals-inbox-error">
              <ModuleDataNotice
                state={{
                  status: "error",
                  message: t("approvals.errors.loadFailed", { defaultValue: "Approval tasks could not be loaded. Retry before making a decision." }),
                  onRetry: read.isFetching || busy ? undefined : () => { void read.refetch() },
                }}
              />
            </div>
          ) : loading ? (
            <PageSkeleton
              kind="workspace"
              aria-label={t("approvals.loading", { defaultValue: "Loading approval tasks…" })}
            />
          ) : visibleTasks.length === 0 ? (
            <div
              className={workspaceStyles.emptyNotice}
              data-testid="approvals-inbox-empty"
            >
              {exactRequested
                ? t("approvals.empty.linkedRequest", { defaultValue: "This approval request is unavailable in the current company." })
                : target
                ? t("approvals.empty.target", { defaultValue: "No open approval task matches this record." })
                : recordFilterRequested
                  ? t("approvals.empty.invalidTarget", { defaultValue: "This request link does not identify a valid record. Show all requests to browse the company inbox." })
                  : t("approvals.empty.noTasks", { defaultValue: "No requests are waiting for approval in this company. New requests appear here when a business action needs review." })}
            </div>
          ) : (
            (() => {
              const kindLabels = {
                purchaseOrder: t("approvals.review.kinds.purchaseOrder", { defaultValue: "Purchase order" }),
                salesOrder: t("approvals.review.kinds.salesOrder", { defaultValue: "Sales order" }),
                accountingDocument: t("approvals.review.kinds.accountingDocument", { defaultValue: "Accounting document" }),
                payment: t("approvals.review.kinds.payment", { defaultValue: "Payment" }),
                expenseReport: t("approvals.review.kinds.expenseReport", { defaultValue: "Expense report" }),
                aiDraft: t("approvals.review.kinds.aiDraft", { defaultValue: "AI draft" }),
                record: t("approvals.review.kinds.record", { defaultValue: "Business record" }),
              } as const

              const kindMeta: Record<keyof typeof kindLabels, { monogram: string; tone: ProcessTone }> = {
                purchaseOrder: { monogram: "PO", tone: "category-1" },
                salesOrder: { monogram: "SO", tone: "category-4" },
                accountingDocument: { monogram: "AC", tone: "category-5" },
                payment: { monogram: "PY", tone: "category-7" },
                expenseReport: { monogram: "EX", tone: "category-2" },
                aiDraft: { monogram: "AI", tone: "category-3" },
                record: { monogram: "BR", tone: "neutral" },
              }

              const grouped = new Map<keyof typeof kindLabels, HumanTaskRow[]>()
              for (const row of visibleTasks) {
                const kind = approvalSubjectKind(humanTaskSubjectModel(row) ?? "")
                const bucket = grouped.get(kind)
                if (bucket) bucket.push(row)
                else grouped.set(kind, [row])
              }

              return (
                <ProcessCard>
                  {Array.from(grouped.entries()).map(([kind, rows]) => {
                    const meta = kindMeta[kind]
                    const claimedCount = rows.filter((row) => taskStatusTag(row) === "Claimed").length
                    const openCount = rows.length - claimedCount
                    const groupSummary = [
                      openCount > 0 ? `${openCount} open` : null,
                      claimedCount > 0 ? `${claimedCount} claimed` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || `${rows.length} pending`

                    return (
                      <ProcessGroup
                        key={kind}
                        monogram={meta.monogram}
                        tone={meta.tone}
                        title={kindLabels[kind]}
                        summary={groupSummary}
                        defaultOpen
                      >
                        <ProcessBranch
                          title={t("approvals.review.title", { defaultValue: "Approval inbox" })}
                          summary={`${rows.length} request${rows.length === 1 ? "" : "s"} awaiting review`}
                        >
                          {rows.map((row) => {
                            const taskId = humanTaskId(row)
                            const model = humanTaskSubjectModel(row) ?? ""
                            const resId = humanTaskSubjectId(row) ?? 0
                            const recordHref = approvalRecordHref(model, resId)
                            const isAiDraft = isAiDraftApprovalRequest(row)
                            const status = taskStatusTag(row)
                            const taskKind = typeof row.kind === "string" ? row.kind : row.kind?.tag ?? Object.keys(row.kind ?? {})[0]
                            const completeOnly = taskKind === "Complete" || taskKind === "EvidenceReview"
                            const isPending = Number.isSafeInteger(taskId) && (status === "Open" || status === "Claimed")
                            const requireComment =
                              row.requireCommentOnReject ?? row.require_comment_on_reject ?? false
                            const requestedActor = Object.hasOwn(actingForByTask, taskId)
                              ? actingForByTask[taskId]
                              : undefined
                            const selectedActor = resolveApprovalActor(row, requestedActor)
                            const exactActions = exactRequested ? workActionsForActor(row as WorkTaskRow, selectedActor) : undefined
                            const canClaim = exactActions == null || exactActions.includes("claim")
                            const canApprove = exactActions == null || exactActions.includes(completeOnly ? "complete" : "approve")
                            const canReject = exactActions == null || exactActions.includes("reject")
                            const actorOptions = approvalActorOptions(row)
                            const needsActorSelection = selectedActor == null
                            const showActorSelection = row.directlyEligible !== true || actorOptions.length > 0
                            const requestedEffect = row.paymentPosting ? t("approvals.review.paymentFiles.effect") : approvalRequestedEffect(row, t)
                            const statusLabel = t(`workBoard.status.${status}`, { defaultValue: status })

                            return (
                              <ProcessStep
                                key={`${identity}:${operatingCompanyId}:${taskId}:${humanTaskRevision(row)}`}
                                testId={`approval-card-${row.id}`}
                                icon={isAiDraft ? <FilePenLine /> : <CheckCircle2 />}
                                iconTone={isAiDraft ? "category-3" : meta.tone}
                                title={
                                  <span className="inline-flex flex-wrap items-center gap-1.5">
                                    {row.stepName && <span>{row.stepName} ·</span>}
                                    <span>
                                      {kindLabels[kind]} {resId > 0 ? `#${resId}` : ""}
                                    </span>
                                    {isAiDraft ? (
                                      <Badge variant="secondary" className="gap-1 font-normal">
                                        <FilePenLine className="size-3" aria-hidden="true" />
                                        AI draft
                                      </Badge>
                                    ) : null}
                                  </span>
                                }
                                detail={!showActorSelection ? t("approvals.review.actingAsSelf", { defaultValue: "Acting as yourself" }) : undefined}
                                status={isPending ? "attention" : "done"}
                                statusLabel={statusLabel}
                                active={isPending}
                                defaultOpen
                                actions={
                                  <div className="flex flex-wrap items-center gap-2">
                                    {exactRequested ? <AskAboutRecordButton entityType="workflow_human_task" recordId={String(row.id)} label={`#${row.id} · ${kindLabels[kind]}`} activeTab="dashboard" /> : null}
                                    {recordHref ? (
                                      <Link
                                        href={recordHref}
                                        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                                      >
                                        Open record
                                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                                      </Link>
                                    ) : null}
                                  </div>
                                }
                              >
                                <div className="space-y-(--section-gap)">
                                  <ApprovalSourceDetails organizationId={organizationId} companyId={humanTaskCompanyId(row)} model={model} subjectId={String(resId)} />
                                  {isPending && ["hr_leave", "hr_expense_sheet", "expense_sheet"].includes(model) && (
                                    <SubmissionReview kind={model === "hr_leave" ? "leave" : "expense"} organizationId={organizationId} companyId={humanTaskCompanyId(row)} subjectId={String(resId)} />
                                  )}
                                  <p className="text-sm font-medium">{requestedEffect
                                    ? t("approvals.review.requestedEffect", { defaultValue: "Requested effect: {{effect}}", effect: requestedEffect })
                                    : t("approvals.review.effectNotExposed", { defaultValue: "The exact requested effect is not exposed here. Review the request in its source workspace before approving; approval can execute a business action." })}</p>

                                  {isPending ? (
                                    <div className="space-y-3 border-t border-divider pt-3">
                                      <div className="flex flex-wrap items-end gap-2">
                                        {showActorSelection ? (
                                          <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
                                            {t("workBoard.actingAs", { defaultValue: "Acting as" })}
                                            <Select
                                              value={String(selectedActor ?? "") || "__none__"}
                                              onValueChange={(selectValue) => {
                                                const nextValue = selectValue === "__none__" ? "" : selectValue
                                                setActingForByTask((current) => ({
                                                  ...current,
                                                  [taskId]: nextValue,
                                                }))
                                              }}
                                              disabled={busy}
                                            >
                                              <SelectTrigger
                                                data-testid={`approval-acting-for-${taskId}`}
                                                aria-label={"Acting as"}
                                              >
                                                <SelectValue />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {row.directlyEligible === true ? <SelectItem value={"__none__"}>Myself</SelectItem> : null}
                                                {row.directlyEligible !== true && needsActorSelection ? (
                                                  <SelectItem value={"__none__"}>Select an eligible principal</SelectItem>
                                                ) : null}
                                                {actorOptions.map((option) => (
                                                  <SelectItem key={option.identityHex} value={String(option.identityHex)}>
                                                    {option.label}
                                                  </SelectItem>
                                                ))}
                                              </SelectContent>
                                            </Select>
                                          </label>
                                        ) : null}
                                        {canApprove && row.paymentPosting ? (
                                          <PaymentReviewButton
                                            task={row}
                                            organizationId={organizationId}
                                            companyId={humanTaskCompanyId(row)}
                                            actor={selectedActor}
                                            disabled={busy || needsActorSelection}
                                            approve={() => void runAction(() => handleDecide(row, "Approve"))}
                                          />
                                        ) : canApprove ? (
                                          <Button
                                            size="sm"
                                            data-testid={`approval-${completeOnly ? "complete" : "approve"}-${taskId}`}
                                            onClick={() => void runAction(() => handleDecide(row, completeOnly ? "Complete" : "Approve"))}
                                            disabled={busy || needsActorSelection}
                                          >
                                            <CheckCircle2 className="mr-1.5 h-4 w-4" />
                                            {completeOnly ? t("approvals.completeTask", { defaultValue: "Complete task" }) : "Approve"}
                                          </Button>
                                        ) : null}
                                        {status === "Open" && canClaim ? (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            data-testid={`approval-claim-${taskId}`}
                                            onClick={() => void runAction(() => handleClaim(row))}
                                            disabled={busy || needsActorSelection}
                                          >
                                            <Hand className="mr-1.5 h-4 w-4" />
                                            Claim
                                          </Button>
                                        ) : null}
                                        {canReject && !completeOnly ? (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            data-testid={`approval-reject-${taskId}`}
                                            onClick={() => {
                                              setRejectingId(rejectingId === taskId ? null : taskId)
                                              setCommentingId(null)
                                              setRejectReason("")
                                            }}
                                            disabled={busy || needsActorSelection}
                                          >
                                            <XCircle className="mr-1.5 h-4 w-4" />
                                            Reject
                                          </Button>
                                        ) : null}
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          data-testid={`approval-comment-${taskId}`}
                                          onClick={() => {
                                            setCommentingId(commentingId === taskId ? null : taskId)
                                            setRejectingId(null)
                                            setCommentText("")
                                          }}
                                          disabled={busy}
                                        >
                                          Comment
                                        </Button>
                                      </div>

                                      {needsActorSelection ? (
                                        <p className="text-xs text-muted-foreground" role="status">
                                          Select a currently eligible principal before claiming or deciding this task.
                                        </p>
                                      ) : null}

                                      {commentingId === taskId ? (
                                        <div className="space-y-3 border-t border-divider pt-3">
                                          <Label htmlFor={`approval-comment-text-${taskId}`}>{t("approvals.review.comment")}</Label>
                                          <Textarea
                                            id={`approval-comment-text-${taskId}`}
                                            variant="plain"
                                            value={commentText}
                                            onChange={(e) => setCommentText(e.target.value)}
                                            rows={3}
                                            data-testid={`approval-comment-text-${taskId}`}
                                          />
                                          <Button
                                            size="sm"
                                            disabled={!commentText.trim() || busy}
                                            data-testid={`approval-comment-confirm-${taskId}`}
                                            onClick={() => void runAction(() => handleComment(row))}
                                          >
                                            Save comment
                                          </Button>
                                        </div>
                                      ) : null}

                                      {rejectingId === taskId ? (
                                        <div className="space-y-3 border-t border-divider pt-3">
                                          <Label htmlFor={`approval-reject-text-${taskId}`}>{requireComment ? t("approvals.review.rejectReasonRequired") : t("approvals.review.rejectReasonOptional")}</Label>
                                          <Textarea
                                            id={`approval-reject-text-${taskId}`}
                                            variant="plain"
                                            aria-required={requireComment}
                                            value={rejectReason}
                                            onChange={(e) => setRejectReason(e.target.value)}
                                            rows={3}
                                            data-testid={`approval-reject-reason-${taskId}`}
                                          />
                                          <Button
                                            size="sm"
                                            variant="destructive"
                                            disabled={(requireComment && !rejectReason.trim()) || busy}
                                            data-testid={`approval-reject-confirm-${taskId}`}
                                            onClick={() => void runAction(() => handleReject(row))}
                                          >
                                            Confirm rejection
                                          </Button>
                                        </div>
                                      ) : null}

                                      <details className="group rounded-(--panel-radius) bg-muted/20 px-3 py-2">
                                        <summary className="flex cursor-pointer items-center justify-between py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground" data-testid={`approval-review-${taskId}`}>
                                          {t("approvals.review.open", { defaultValue: "Review assignment" })}
                                        </summary>
                                        <div className="mt-2 space-y-2 border-t border-divider pt-2">
                                          <p className="text-xs text-muted-foreground">
                                            {recordHref
                                              ? t("approvals.review.sourceHint", { defaultValue: "Open the source record to check its current details before deciding. A decision may execute the business action requested by this workflow." })
                                              : t("approvals.review.sourceUnavailable", { defaultValue: "A source record link is unavailable for this request. Review the request in its owning workspace before deciding." })}
                                          </p>
                                          <p className="text-xs text-muted-foreground">
                                            {status === "Open"
                                              ? t("approvals.review.openHint", { defaultValue: "This assignment is open. Claim it before deciding if the workflow requires a claimant." })
                                              : t("approvals.review.claimedHint", { defaultValue: "This assignment has been claimed. Check the source record and your selected acting principal before deciding." })}
                                          </p>
                                          <details className="text-xs text-muted-foreground">
                                            <summary className="cursor-pointer py-1 font-medium">{t("approvals.review.provenance", { defaultValue: "Review provenance" })}</summary>
                                            <dl className="mt-1 grid gap-2 break-words sm:grid-cols-2">
                                              <div><dt>{t("approvals.review.taskRevision", { defaultValue: "Task revision" })}</dt><dd>{humanTaskRevision(row)}</dd></div>
                                              <div><dt>{t("approvals.review.workflowRevision", { defaultValue: "Workflow revision" })}</dt><dd>{row.instanceRevision ?? row.instance_revision ?? "—"}</dd></div>
                                              <div className="sm:col-span-2"><dt>{t("approvals.review.sourceRevision", { defaultValue: "Reviewed source revision" })}</dt><dd className="break-all font-mono">{row.subjectRevisionHash ?? row.subject_revision_hash ?? "—"}</dd></div>
                                            </dl>
                                          </details>
                                        </div>
                                      </details>
                                    </div>
                                  ) : null}
                                </div>
                              </ProcessStep>
                            )
                          })}
                        </ProcessBranch>
                      </ProcessGroup>
                    )
                  })}
                </ProcessCard>
              )
            })()
          )}

          {canReviewRules && <section className="space-y-2 border-t border-divider pt-4">
            <h2 className="font-semibold">{t("approvals.policy.title", { defaultValue: "Approval rules" })}</h2>
            <p className="text-sm text-muted-foreground">
              {t("approvals.policy.description", { defaultValue: "Approval rules determine which business actions need review." })}{" "}
              <Link href="/workflows" className="text-primary hover:underline">
                {t("approvals.policy.link", { defaultValue: "Manage approval rules" })}
              </Link>
            </p>
          </section>}
        </div>
      </OperationalPageComposition>
  )

  return (
    <div className="space-y-(--group-gap)" data-testid="module-view-approvals">
      <DashboardHeader
        secondaryAction={activeView === "approvals" ? compositionSlot : undefined}
        title={t("approvals.review.title", { defaultValue: "Approval inbox" })}
        description={t("approvals.inboxDescription", { defaultValue: "Review requests for the selected company. Open a record before you approve or reject it." })}
      />
      {drafts.read ? (
        <Tabs value={activeView} onValueChange={setActiveView} className="space-y-(--group-gap)">
          <TabsList>
            <TabsTrigger value="approvals" data-testid="approvals-tab-requests">
              {t("approvals.review.title", { defaultValue: "Approval inbox" })}
              {!read.isError && !loading && pendingTasks.length > 0 ? (
                <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-xs">
                  {pendingTasks.length}
                </Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="ai-drafts" data-testid="approvals-tab-ai-drafts">
              <FilePenLine className="mr-1.5 size-3.5" aria-hidden />
              {t("aiHarness.decomposed.approvals.tab", { defaultValue: "AI drafts" })}
              {pendingAiDraftsCount > 0 ? (
                <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-xs">
                  {pendingAiDraftsCount}
                </Badge>
              ) : null}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ai-drafts" className="mt-0">
            <AiActionDraftsClient organizationId={organizationId} draftId={draftId} />
          </TabsContent>

          <TabsContent value="approvals" className="mt-0">
            {approvalInboxContent}
          </TabsContent>
        </Tabs>
      ) : (
        approvalInboxContent
      )}
    </div>
  )
}
