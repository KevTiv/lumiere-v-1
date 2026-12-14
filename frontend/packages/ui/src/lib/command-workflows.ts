"use client"

import { farmImportHref, moduleTabHref, ownerQueueHref, type WorkspaceQueue } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import type { NavGroup, NavLinkItem } from "./navigation-catalog"
import { useRBAC } from "./rbac-context"
import { isSettingsSectionAdmitted } from "./rbac-defaults"
import type { Action, Resource } from "./rbac-types"
import { useWorkspaceQueueLinks, useWorkspaceScope } from "./use-workspace-queue-links"

export interface CommandWorkflow extends NavLinkItem {
  key: string
  aliases: string[]
  myWork: boolean
}

// Keep native queue labels, links and permissions in sync with Daily Work.
const queueAliases: Record<WorkspaceQueue, string> = {
  proposalReview: "pending bids|pending proposals|proposal review",
  timesheetReview: "validate hours|pending timesheets|time entries",
  leaveReview: "approve leave|pending leave|leave requests",
  deliveryExceptions: "outstanding shipments|credit hold",
  manufacturingOrders: "work orders|production orders|quality check",
  posSessions: "close register|register reconciliation",
  workflowVersions: "workflow simulation|versions",
}

const myWork = new Set(["approvals", "proposalReview", "timesheetReview", "leaveReview", "reviewCount"])

interface Destination {
  key: string
  surfaceId: string
  label: string
  aliases: string
  href: string | ((companyId: string) => string)
  permissions: [Resource, Action][]
  settingsSection?: string
}

const destinations: readonly Destination[] = [
  {
    key: "approvals", surfaceId: "approvals", label: "My approvals", aliases: "my approvals|review approval",
    href: "/approvals", permissions: [["workflow_human_task", "read"]],
  },
  {
    key: "failedRuns", surfaceId: "workflows", label: "Failed workflow runs", aliases: "failed runs|failed workflows|dead letters",
    href: moduleTabHref("workflows", "deadLetters"), permissions: [["workflow_outbox", "read"]],
  },
  {
    key: "cycleCount", surfaceId: "warehouse", label: "Start a cycle count", aliases: "count stock|cycle count|inventory count",
    href: moduleTabHref("warehouse", "cycle-wizard"), permissions: [["stock_cycle_count", "read"], ["stock_cycle_count", "create"]],
  },
  {
    key: "reviewCount", surfaceId: "warehouse", label: "Review stock counts", aliases: "review count|count approvals",
    href: moduleTabHref("warehouse", "cycle-counts"),
    permissions: [
      ["warehouse", "read"], ["warehouse_sync_intent", "read"], ["stock_cycle_count", "read"],
      ["stock_cycle_count", "write"], ["stock_picking", "write"],
    ],
  },
  {
    key: "lowStock", surfaceId: "warehouse", label: "Low stock", aliases: "low stock|stock alerts",
    href: ownerQueueHref("lowStockProducts"), permissions: [["stock_quant", "read"]],
  },
  {
    key: "lateDeliveries", surfaceId: "distributor", label: "Late deliveries", aliases: "late deliveries|overdue dispatches",
    href: "/distributor?stage=overdue-dispatches", permissions: [["stock_picking", "read"]],
  },
  {
    key: "payslips", surfaceId: "hr", label: "Review payslips", aliases: "review payslips|payroll",
    href: moduleTabHref("hr", "payslips"), permissions: [["hr_payslip", "read"]],
  },
  {
    key: "users", surfaceId: "settings", label: "Invite users", aliases: "invite user|manage members",
    href: "/settings?section=users", settingsSection: "users", permissions: [["admin:users", "read"], ["admin:users", "create"]],
  },
  {
    key: "roles", surfaceId: "settings", label: "Manage roles", aliases: "manage roles|permissions",
    href: "/settings?section=roles", settingsSection: "roles", permissions: [["admin:roles", "read"]],
  },
  {
    key: "imports", surfaceId: "settings", label: "Import data", aliases: "import data|import job",
    href: "/settings?section=imports", permissions: [],
  },
  {
    key: "forms", surfaceId: "settings", label: "Configure forms", aliases: "edit template|form templates",
    href: "/settings?section=form-config", settingsSection: "form-config", permissions: [["admin:roles", "update"]],
  },
  {
    key: "farmImport", surfaceId: "farm-batches", label: "Import flock", aliases: "import flock|import farm batch",
    href: farmImportHref, permissions: [["farm_batch", "create"]],
  },
  {
    key: "farmBatch", surfaceId: "farm-batches", label: "New farm batch", aliases: "new batch|new flock",
    href: "/farm-batches?form=new-batch", permissions: [["farm_batch", "create"]],
  },
  {
    key: "documentHolds", surfaceId: "documents", label: "Review document holds", aliases: "review hold|legal holds",
    href: moduleTabHref("documents", "documents"), permissions: [["document", "read"], ["document", "admin"]],
  },
  {
    key: "vehicles", surfaceId: "fleet", label: "Vehicle service and inspections", aliases: "service vehicle|inspect vehicle|maintenance|service|inspect",
    href: moduleTabHref("fleet", "fleet-vehicles"), permissions: [["fleet_vehicle", "read"]],
  },
  {
    key: "newEvent", surfaceId: "calendar", label: "New calendar event", aliases: "new event|schedule meeting",
    href: "/calendar?create=event", permissions: [["calendar_event", "read"], ["calendar_event", "create"]],
  },
  {
    key: "reports", surfaceId: "reports", label: "Run report", aliases: "run report|saved reports",
    href: moduleTabHref("reports", "reports"), permissions: [["financial_report", "read"]],
  },
  {
    key: "overdueInvoices", surfaceId: "accounting", label: "Overdue invoices", aliases: "overdue invoices|late payments",
    href: ownerQueueHref("overdueInvoices"), permissions: [["account_move", "read"]],
  },
  {
    key: "draftBills", surfaceId: "accounting", label: "Draft bills", aliases: "draft bills|draft vendor bills",
    href: ownerQueueHref("draftBills"), permissions: [["account_move", "read"]],
  },
]

/** Search offers a destination only when its owning surface and operation are available. */
export function useCommandWorkflows(groups: readonly NavGroup[], enabled: boolean): CommandWorkflow[] {
  const { t } = useTranslation()
  const { checkPermission, isAdmin } = useRBAC()
  const scope = useWorkspaceScope()
  const queues = useWorkspaceQueueLinks(groups, enabled)
  if (!enabled || !scope) return []

  const aliases = (key: string, fallback: string) =>
    t(`commandPalette.workflows.${key}.aliases`, { defaultValue: fallback }).split("|")

  const workflows: CommandWorkflow[] = queues.map((queue) => {
    // The session list stays discoverable for readers. Closing also requires
    // write and close grants. The POS page checks session ownership and state.
    const allowAliases = queue.key !== "posSessions" || (
      checkPermission("pos_config", "read").allowed &&
      checkPermission("pos_session", "write").allowed &&
      checkPermission("pos_session", "close").allowed
    )
    return {
      ...queue,
      aliases: allowAliases ? [...aliases(queue.key, queueAliases[queue.key]), queue.keywords] : [queue.keywords],
      myWork: myWork.has(queue.key),
    }
  })

  // Farm discovery is gated by buildNavGroups. Distributor setup stays visible
  // when disabled, so its work must also pass the company-specific queue gate.
  const distributorEnabled = queues.some((queue) => queue.key === "deliveryExceptions")
  const parents = new Map(groups.flatMap((group) => group.items.map((item) => [item.surfaceId, item])))
  for (const target of destinations) {
    const parent = parents.get(target.surfaceId)
    if (!parent || !checkPermission(parent.resource, "read").allowed) continue
    if (target.surfaceId === "distributor" && !distributorEnabled) continue
    if (target.settingsSection && !isSettingsSectionAdmitted(target.settingsSection, isAdmin())) continue
    if (!target.permissions.every(([resource, action]) => checkPermission(resource, action).allowed)) continue
    workflows.push({
      ...parent,
      key: target.key,
      href: typeof target.href === "function" ? target.href(String(scope.companyId)) : target.href,
      label: t(`commandPalette.workflows.${target.key}.label`, { defaultValue: target.label }),
      aliases: aliases(target.key, target.aliases),
      myWork: myWork.has(target.key),
    })
  }
  return workflows
}
