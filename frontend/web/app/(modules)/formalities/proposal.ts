import type { Bindings, Pack, PeriodUnit } from "./rule-types"

export type Setup = {
  key: string
  start: string
  cadence: PeriodUnit | "event"
  step: number
  offset: number
  at: string
  zone: string
  registration: string
  eventDate: string
  holidays: string
  owner: string
  reviewer: string
  backup: string
  documentId: number
  versionId: number
}
export function guided(setup: Setup): { configuration: Pack; bindings: Bindings } {
  const notice = setup.cadence === "event"
  const configuration: Pack = {
    schemaVersion: 1,
    rules: [
      {
        key: setup.key,
        source: "authority",
        effectiveFrom: setup.start,
        when: { fact: "registration.active", eq: true },
        ...(setup.cadence === "event"
          ? { event: "agreement.termEnd" }
          : { period: { unit: setup.cadence, step: setup.step, anchor: setup.start } }),
        due: {
          from: notice ? "event.date" : "period.end",
          days: setup.offset,
          unit: "calendar",
          roll: notice ? "none" : "nextWorkingDay",
          calendar: notice ? null : "local",
          zone: setup.zone,
          at: setup.at,
        },
        reminders: [{ daysBefore: 10 }, { daysBefore: 3 }, { daysBefore: 1 }],
        targetDaysBefore: 3,
        workflow: notice ? "decide-renewal" : "prepare-review-file",
        owner: "preparer",
        reviewer: "controller",
        ...(setup.backup ? { backup: "alternate" } : {}),
        proof: [notice ? "renewalDecision" : "authorityAcknowledgement"],
      },
    ],
  }
  const bindings: Bindings = {
    roles: {
      preparer: setup.owner,
      controller: setup.reviewer,
      ...(setup.backup ? { alternate: setup.backup } : {}),
    },
    sources: { authority: { documentId: setup.documentId, versionId: setup.versionId } },
    calendars: notice
      ? {}
      : {
          local: {
            version: "v1",
            holidays: setup.holidays
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean),
          },
        },
    facts: {
      "registration.active": [
        { since: setup.start, value: setup.registration ? setup.registration === "yes" : null },
      ],
    },
    events: notice && setup.eventDate ? { "agreement.termEnd": setup.eventDate } : {},
  }
  return { configuration, bindings }
}

// Only the portable document crosses the editor/Harness boundary.
export function portable(config: Pack) {
  return JSON.stringify(
    { schemaVersion: config.schemaVersion, rules: config.rules, fields: config.fields },
    null,
    2,
  )
}
export type Revision = {
  pack: string
  revision: number
  stage: "draft" | "approved" | "active" | "suspended"
  hash: string
  reviewer: string
  proposer: string
  configuration: Pack
  bindings: Bindings
  revert?: number
  reason?: string
  plans: {
    effective: Pack["rules"][number]
    provenance: Record<string, string>
    blockers: string[]
    removed: string[]
    changedOwner: boolean
    dates: { key: string; start: string; end: string; dueMicros: number; trace: string[]; hash: string }[]
  }[]
}
export function latest(rows: Revision[], pack: string) {
  return rows.filter((r) => r.pack === pack).sort((a, b) => b.revision - a.revision)[0]
}
