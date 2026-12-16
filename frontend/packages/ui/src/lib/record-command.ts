import {
  fleetVehicleHref,
  manufacturingOrderRecordPageHref,
  posSessionRecordPageHref,
  projectTimesheetsHref,
} from "@lumiere/erp-shared/record-links"
import type { Action, Resource } from "./rbac-types"
import { normalizeSearchText } from "./record-search"

/** Match complete words and keep the original spelling of a name or reference. */
export function matchRecordCommand<T extends { aliases: readonly string[] }>(
  query: string,
  commands: readonly T[],
): { command: T; reference: string } | undefined {
  const words = query.trim().split(/\s+/)
  const normalized = normalizeSearchText(query)
  let match: T | undefined
  let prefix = ""
  for (const command of commands) {
    for (const alias of command.aliases) {
      const candidate = normalizeSearchText(alias)
      // An exact phrase belongs to the workflow picker, even if a shorter verb matches.
      if (normalized === candidate) return undefined
      if (candidate.length > prefix.length && normalized.startsWith(candidate + " ")) {
        prefix = candidate
        match = command
      }
    }
  }
  if (!match) return undefined
  return { command: match, reference: words.slice(prefix.split(" ").length).join(" ") }
}

export interface RecordCommand {
  key: string
  model: string
  label: string
  aliases: string[]
  /** Additional permissions beyond the module and record read grants. */
  permissions: readonly (readonly [Resource, Action])[]
  href: (id: string) => string
}

const commands = [
  {
    key: "service", model: "fleet_vehicle",
    label: "Service history", aliases: "service|vehicle service|service history",
    permissions: [["fleet_service_record", "read"]],
    href: (id) => fleetVehicleHref(id, "service"),
  },
  {
    key: "inspect", model: "fleet_vehicle",
    label: "Inspections", aliases: "inspect|vehicle inspections",
    permissions: [["fleet_inspection", "read"]],
    href: (id) => fleetVehicleHref(id, "inspections"),
  },
  {
    key: "timeEntries", model: "project_project",
    label: "Time entries", aliases: "time entries|project timesheets",
    permissions: [["project_timesheet", "read"]],
    href: projectTimesheetsHref,
  },
  {
    key: "quality", model: "mrp_production",
    label: "Manufacturing quality", aliases: "quality check|check quality",
    permissions: [["mrp_workorder", "read"], ["quality_check", "read"]],
    href: (id) => `${manufacturingOrderRecordPageHref(id)}?tab=workorders`,
  },
  {
    key: "closeSession", model: "pos_session",
    label: "Session review", aliases: "close|close session|close register",
    permissions: [["pos_config", "read"], ["pos_session", "write"], ["pos_session", "close"]],
    href: posSessionRecordPageHref,
  },
  {
    key: "reschedule", model: "calendar_event",
    label: "Review event", aliases: "reschedule|reschedule event",
    permissions: [["calendar_event", "write"]],
    href: (id) => `/calendar/events/${id}`,
  },
  {
    key: "versions", model: "document",
    label: "Version history", aliases: "versions|document versions",
    permissions: [["document_version", "read"]],
    href: (id) => `/documents/${id}?tab=versions`,
  },
] satisfies Array<Omit<RecordCommand, "aliases"> & { aliases: string }>

export function recordCommands(t: (key: string, options: { defaultValue: string }) => string): RecordCommand[] {
  return commands.map((command) => {
    const key = `commandPalette.records.actions.${command.key}`
    const translated = t(`${key}.aliases`, { defaultValue: command.aliases })
    return {
      ...command,
      label: t(`${key}.label`, { defaultValue: command.label }),
      aliases: [...new Set([...command.aliases.split("|"), ...translated.split("|")])],
    }
  })
}
