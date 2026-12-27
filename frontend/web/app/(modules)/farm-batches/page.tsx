import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { FarmBatchesWorkspace } from "./farm-batches-workspace"
import { FarmOperationsGate } from "./farm-operations-gate"

export const metadata: Metadata = {
  title: "Production & Jobs",
}

export default async function FarmBatchesPage() {
  const session = await getStdbSession()
  return (
    <FarmOperationsGate organizationId={session?.organizationId}>
      <FarmBatchesWorkspace organizationId={session?.organizationId} />
    </FarmOperationsGate>
  )
}
