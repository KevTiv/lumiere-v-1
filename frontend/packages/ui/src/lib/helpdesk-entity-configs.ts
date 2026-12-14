import { helpdeskTicketLabels, ticketPriorityLabels } from "@lumiere/i18n/state-labels"
import { entityColumnLayouts } from "./entity-column-layouts"
import type { TFunction } from "i18next"
import type { EntityViewConfig } from "./entity-view-types"
import { withReadOnlyStateBoard } from "./entity-state-board"

/** Matches SpacetimeDB `HelpdeskTicketState` variant names. */
const ticketStateBadges = (t: TFunction) => ({
  badgeVariants: {
    New: "secondary",
    InProgress: "default",
    OnHold: "outline",
    Closed: "default",
    Cancelled: "destructive",
  },
  badgeLabels: helpdeskTicketLabels.badges(t),
  searchValues: helpdeskTicketLabels.searchValues,
}) as const

// Stored helpdesk filters and the table projection use lowercase priority keys.
const priorityOptions = (t: TFunction) =>
  ticketPriorityLabels.options(t).map(({ value, label }) => ({ value: value.toLowerCase(), label }))

const priorityBadges = (t: TFunction) => ({
  badgeVariants: { low: "secondary", normal: "outline", high: "default", urgent: "destructive" },
  badgeLabels: Object.fromEntries(priorityOptions(t).map(({ value, label }) => [value, label])),
  searchValues: (query: string) => ticketPriorityLabels.searchValues(query).map((id) => id.toLowerCase()),
}) as const

// ── Helpdesk Tickets ──────────────────────────────────────────────────────────
export const helpdeskTicketsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "helpdesk-tickets-table",
  title: t("helpdesk.tickets.title"),
  description: t("helpdesk.tickets.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("helpdesk.tickets.searchPlaceholder"),
    searchKeys: ["name", "description", "partnerName"],
    filters: [
      {
        key: "state",
        label: t("helpdesk.tickets.filters.state.label"),
        type: "select",
        options: helpdeskTicketLabels.options(t),
      },
      {
        key: "priority",
        label: t("helpdesk.tickets.filters.priority.label"),
        type: "select",
        options: priorityOptions(t),
      },
    ],
    columns: [
      { key: "name", label: t("helpdesk.tickets.columns.name"), width: "min-w-48" },
      { key: "partnerName", label: t("helpdesk.tickets.columns.partnerName"), width: "min-w-36" },
      { key: "partnerEmail", label: t("helpdesk.tickets.columns.partnerEmail"), width: "min-w-40" },
      { key: "state", label: t("helpdesk.tickets.columns.state"), type: "badge", ...ticketStateBadges(t) },
      { key: "priority", label: t("helpdesk.tickets.columns.priority"), type: "badge", ...priorityBadges(t) },
      { key: "slaReached", label: t("helpdesk.tickets.columns.slaReached"), type: "boolean" },
      { key: "slaDeadline", label: t("helpdesk.tickets.columns.slaDeadline"), type: "date" },
      { key: "createdAt", label: t("helpdesk.tickets.columns.createdAt"), type: "date" },
    ],
    emptyMessage: t("helpdesk.tickets.emptyMessage"),
    emptyState: {
      title: t("helpdesk.tickets.emptyMessage"),
      description: t("helpdesk.tickets.emptyState.description", { defaultValue: "Tickets track every customer request from first contact to resolution, so nothing gets lost." }),
      permission: { resource: "helpdesk_ticket", action: "create" },
      learnHint: t("helpdesk.tickets.emptyState.hint", { defaultValue: "Assign tickets to a team and SLAs will time them for you." }),
    },
  },
})

export const helpdeskTeamsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "helpdesk-teams-table",
  title: t("helpdesk.teams.title"),
  description: t("helpdesk.teams.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("helpdesk.teams.searchPlaceholder"),
    searchKeys: ["name", "description"],
    columns: [
      { key: "name", label: t("helpdesk.teams.columns.name"), width: "min-w-40" },
      { key: "description", type: "markdown", label: t("helpdesk.teams.columns.description"), layout: entityColumnLayouts.description },
      { key: "isActive", label: t("helpdesk.teams.columns.isActive"), type: "boolean" },
      { key: "createdAt", label: t("helpdesk.teams.columns.createdAt"), type: "date" },
    ],
    emptyMessage: t("helpdesk.teams.emptyMessage"),
  },
})

export const helpdeskStagesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "helpdesk-stages-table",
  title: t("helpdesk.stages.title"),
  description: t("helpdesk.stages.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("helpdesk.stages.searchPlaceholder"),
    searchKeys: ["name", "description"],
    columns: [
      { key: "name", label: t("helpdesk.stages.columns.name"), width: "min-w-36" },
      { key: "teamId", label: t("helpdesk.stages.columns.teamId"), width: "min-w-24" },
      { key: "sequence", label: t("helpdesk.stages.columns.sequence"), type: "number" },
      { key: "isClosed", label: t("helpdesk.stages.columns.isClosed"), type: "boolean" },
      { key: "createdAt", label: t("helpdesk.stages.columns.createdAt"), type: "date" },
    ],
    emptyMessage: t("helpdesk.stages.emptyMessage"),
  },
})

export const helpdeskSlasTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "helpdesk-slas-table",
  title: t("helpdesk.slas.title"),
  description: t("helpdesk.slas.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("helpdesk.slas.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "name", label: t("helpdesk.slas.columns.name"), width: "min-w-40" },
      { key: "teamId", label: t("helpdesk.slas.columns.teamId"), width: "min-w-24" },
      { key: "stageId", label: t("helpdesk.slas.columns.stageId"), width: "min-w-24" },
      { key: "priority", label: t("helpdesk.slas.columns.priority"), width: "min-w-24" },
      { key: "timeDays", label: t("helpdesk.slas.columns.timeDays"), type: "number" },
      { key: "timeHours", label: t("helpdesk.slas.columns.timeHours"), type: "number" },
      { key: "isActive", label: t("helpdesk.slas.columns.isActive"), type: "boolean" },
    ],
    emptyMessage: t("helpdesk.slas.emptyMessage"),
  },
})

// ── Registry ──────────────────────────────────────────────────────────────────
export const helpdeskEntityConfigs = (t: TFunction): Record<string, EntityViewConfig> => ({
  "helpdesk-tickets-table": helpdeskTicketsTableConfig(t),
  "helpdesk-teams-table": helpdeskTeamsTableConfig(t),
  "helpdesk-stages-table": helpdeskStagesTableConfig(t),
  "helpdesk-slas-table": helpdeskSlasTableConfig(t),
})

/** Read-only board of tickets by state; moving a ticket stays a workflow action. */
export const helpdeskTicketsWithBoard = (t: TFunction, config: EntityViewConfig): EntityViewConfig =>
  withReadOnlyStateBoard(t, config, {
    groupKey: "state",
    card: {
      titleKey: "name",
      fields: [
        { key: "partnerName", label: t("helpdesk.tickets.columns.partnerName") },
        { key: "priority", label: t("helpdesk.tickets.columns.priority"), type: "badge", ...priorityBadges(t) },
      ],
      footerFields: [
        { key: "slaDeadline", label: t("helpdesk.tickets.columns.slaDeadline"), type: "date" },
      ],
    },
  })
