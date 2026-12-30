import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverFetchQueryListState } from "@/lib/server-query"
import { ProposalsClient } from "./proposals-client"

export const metadata: Metadata = {
  title: "Proposals",
}

export default async function ProposalsPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <ProposalsClient />
  }

  const proposals = await serverFetchQueryListState(session, "proposals")
  if (proposals.status === "denied" || proposals.status === "unavailable") {
    return (
      <div className="min-w-0 space-y-(--group-gap)" role="alert">
        <div className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/10 p-(--panel-padding) text-sm text-foreground">
          Proposal data {proposals.status}: {proposals.message}
        </div>
      </div>
    )
  }

  return (
    <ProposalsClient
      initialProposals={proposals.rows}
      organizationId={session.organizationId}
    />
  )
}
