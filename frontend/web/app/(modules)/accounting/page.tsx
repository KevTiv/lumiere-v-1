import type { Metadata } from "next"
import { PageChangesetInsights } from "../../../components/changeset-insights"
import { FormalWork } from "../formalities/work-list"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { AccountingClient } from "./accounting-client"

export const metadata: Metadata = {
  title: "Accounting",
}

const SSR_RESOURCES = [
  // Generated company-scoped reads load after active-company resolution in the browser.
  "fiscal-years",
  "account-periods",
] as const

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

  const [fiscalYears, accountPeriods] = await serverPrefetchQueryLists(session, SSR_RESOURCES)

  return (
    <>
      <FormalWork view="accounting" />
      <PageChangesetInsights organizationId={session.organizationId} surface="accounting" />
      <AccountingClient
        initialFiscalYears={fiscalYears}
        initialAccountPeriods={accountPeriods}
        organizationId={session.organizationId}
      />
    </>
  )
}
