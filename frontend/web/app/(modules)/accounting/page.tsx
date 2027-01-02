import type { Metadata } from "next"
import { PageChangesetInsights } from "../../../components/changeset-insights"
import { FormalWork } from "../formalities/work-list"
import { getStdbSession } from "@/lib/api-session"
import { AccountingClient } from "./accounting-client"

export const metadata: Metadata = {
  title: "Accounting",
}

export default async function AccountingPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return (
      <>
        <FormalWork view="accounting" />
        <AccountingClient />
      </>
    )
  }

  return (
    <>
      <FormalWork view="accounting" />
      <PageChangesetInsights organizationId={session.organizationId} surface="accounting" />
      <AccountingClient organizationId={session.organizationId} />
    </>
  )
}
