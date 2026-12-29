import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverFetchQueryListState } from "@/lib/server-query"
import { CalendarClient } from "./calendar-client"

export const metadata: Metadata = {
  title: "Calendar",
}

export default async function CalendarPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <CalendarClient />
  }

  const events = await serverFetchQueryListState(session, "calendar-events")
  if (events.status === "denied" || events.status === "unavailable") {
    return (
      <div className="min-w-0 space-y-(--group-gap)" role="alert">
        <div className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/10 p-(--panel-padding) text-sm text-foreground">
          Calendar data {events.status}: {events.message}
        </div>
      </div>
    )
  }

  return (
    <CalendarClient
      initialEvents={events.rows}
      organizationId={session.organizationId}
    />
  )
}
