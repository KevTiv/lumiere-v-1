import { FormalWork } from "../formalities/work-list"
import { getStdbSession } from "@/lib/api-session"
import { ApprovalsClient } from "./approvals-client"

export default async function ApprovalsPage() {
  const session = await getStdbSession()
  return (
    <>
      <FormalWork view="approvals" />
      <ApprovalsClient organizationId={session?.organizationId} />
    </>
  )
}
