import type { CalendarEvent } from "@lumiere/ui"
import type { Duty } from "./register"

export function openWork(
  rows: Duty[],
  actor: string,
  view: "tasks" | "approvals" | "overview" | "accounting",
) {
  return rows
    .filter((duty) => {
      if (duty.state !== "Open" && duty.state !== "InReview") return false
      if (view === "approvals") return duty.state === "InReview" && duty.reviewer === actor
      if (view === "tasks") return duty.owner === actor
      return true
    })
    .sort((a, b) => Number(a.dueMicros) - Number(b.dueMicros))
}

export function asDeadline(duty: Duty): CalendarEvent {
  const cutoff = new Date(Number(duty.dueMicros) / 1000)
  return {
    id: "formality-" + duty.id,
    title: duty.title,
    startTime: cutoff,
    endTime: cutoff,
    type: "deadline",
    status: "confirmed",
    visibility: "private",
    attendees: [],
    createdBy: duty.createdBy,
    isRecurring: false,
  }
}

export function href(id: string, company: number) {
  return "/formalities?companyId=" + company + "&occurrence=" + encodeURIComponent(id)
}
