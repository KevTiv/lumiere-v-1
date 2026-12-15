"use client"

import { useEffect, useState } from "react"
import { skipToken, useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { useCompanyVerticalPacks } from "@lumiere/query-hooks/hooks/organization-company"
import type { ErpCommandPaletteProps } from "@lumiere/ui"
import { CommandGroup, CommandItem } from "@lumiere/ui/components/command"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { isRecordSearchQuery } from "@lumiere/ui/lib/record-search"
import { useWorkspaceScope } from "@lumiere/ui/lib/use-workspace-queue-links"
import { ClipboardCheck, ClipboardList, FileInput, Sprout, Truck } from "lucide-react"
import { canOpenAddonCommand, parseAddonCommand, readAddonTarget } from "../lib/command-addon-search"
import { parseWorkItemCommand, resolveWorkItem, type WorkItemMatch } from "../lib/command-work-items"
import { farmOperationsPackKey } from "../lib/farm-operations-access"
import { canReadWorkflowWork } from "./work-board/work-board-permissions"

type RenderResults = NonNullable<ErpCommandPaletteProps["renderWorkflowResults"]>
type Target =
  | { kind: "addon"; match: NonNullable<ReturnType<typeof parseAddonCommand>> }
  | { kind: "work"; match: WorkItemMatch }
type Props = Omit<Parameters<RenderResults>[0], "query" | "t"> & { target: Target }

const icons = {
  reviewApproval: ClipboardCheck, reviewProposal: ClipboardList, importJob: FileInput,
  weighIn: Sprout, flockCosts: Sprout, creditHold: Truck, delivery: Truck,
}

export const renderWorkflowResults: RenderResults = ({ query, t, ...props }) => {
  const addon = parseAddonCommand(query, t)
  if (addon) return <WorkflowResults key={query} target={{ kind: "addon", match: addon }} {...props} />
  const work = parseWorkItemCommand(query, t)
  return work ? <WorkflowResults key={query} target={{ kind: "work", match: work }} {...props} /> : null
}

function WorkflowResults({ target, allowedSurfaceIds, onNavigate, onSummary }: Props) {
  const { t } = useTranslation()
  const workspace = useWorkspaceScope()
  const { currentUser, roles, policies, checkPermission } = useRBAC()
  const { command: { key, label, surface }, reference } = target.match
  const canRead = () => {
    if (!workspace || workspace.identity !== currentUser?.id || !allowedSurfaceIds.has(surface)) return false
    if (target.kind === "addon") return canOpenAddonCommand(target.match.command.key, checkPermission)
    if (key === "reviewApproval") return canReadWorkflowWork(checkPermission)
    return checkPermission(key === "importJob" ? "import_job" : "proposal", "read").allowed
  }
  const eligible = isRecordSearchQuery(reference) && canRead()
  const needsPack = target.kind === "addon" && eligible
  const packs = useCompanyVerticalPacks(BigInt(workspace?.companyId ?? 0), needsPack)
  const packKey = surface === "farm-batches" ? farmOperationsPackKey : "distributor_wholesaler"
  const packEnabled = !needsPack || (packs.isSuccess && !packs.isFetching && packs.data.some((pack) =>
    String(pack.companyId) === String(workspace?.companyId) && pack.packKey === packKey && pack.enabled === true,
  ))
  // The key changes with the input. Unmounting cancels both the timer and any in-flight read.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 160)
    return () => clearTimeout(timer)
  }, [])
  const scope = ready && eligible && packEnabled ? workspace : null
  const query = useQuery({
    queryKey: ["command-workflow", scope, roles, policies, key, reference],
    queryFn: scope ? async ({ signal }) => {
      const { identity, companyId, organizationId } = scope
      return target.kind === "addon"
        ? readAddonTarget(target.match.command.key, reference, { actorId: identity, companyId, organizationId }, signal)
        : resolveWorkItem(target.match, { actorIdentity: identity, companyId, organizationId }, signal)
    } : skipToken,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
  })
  const result = scope && query.isSuccess && !query.isFetching && !query.isPlaceholderData ? query.data : null
  const loading = (eligible && !ready) || (needsPack && packs.isFetching) || (!!scope && query.isFetching)
  const failed = (needsPack && packs.isError) || (!!scope && query.isError)
  const count = result ? 1 : 0
  useEffect(() => { onSummary({ count, loading, failed }) }, [count, loading, failed, onSummary])

  if (loading) return <div role="status" className="p-2 text-sm">{t("commandPalette.records.loading")}</div>
  if (failed) return <div role="alert" className="p-2 text-sm">{t("commandPalette.workflows.failed")}</div>
  if (!result) return null
  const Icon = icons[key]
  const ambiguous = "ambiguous" in result
  const searchOnly = "searchOnly" in result && result.searchOnly
  const title = ambiguous ? t("nav.proposals") : searchOnly ? t("distributor.search") : label
  const detail = "detail" in result ? result.detail : reference
  const workflowKey = searchOnly ? "distributorSearch" : ambiguous ? "proposalReview" : key
  return (
    <CommandGroup heading={t("commandPalette.workflows.heading")}>
      <CommandItem
        value={`record:workflow:${workflowKey}`}
        onSelect={() => { if (canRead() && packEnabled) onNavigate(result.href, workflowKey) }}
      >
        <Icon className="size-4" />
        <span className="truncate">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{detail}</span>
      </CommandItem>
    </CommandGroup>
  )
}
