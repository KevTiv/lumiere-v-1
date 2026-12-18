"use client"

import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { I18nProvider } from "@lumiere/i18n"
import { WorkflowDesigner } from "../../../../app/(modules)/workflows/workflow-designer"
import { WorkflowScheduleControls } from "../../../../app/(modules)/workflows/workflow-schedule-controls"
import { newDraft, type Draft } from "../../../../app/(modules)/workflows/workflow-design"

const api = createLumiereApiClient({ baseUrl: "" })

export default function BuilderFixture() {
  const [client] = useState(() => new QueryClient())
  const [draft, setDraft] = useState(newDraft)
  const [open, setOpen] = useState(true)
  const [verified, setVerified] = useState(false)
  async function save(next: Draft) {
    setDraft({ ...next, versionId: 7, revision: next.revision + 1 })
    setOpen(false)
  }
  return <QueryClientProvider client={client}><LumiereApiProvider client={api}><I18nProvider language="en">
    <button onClick={() => setOpen(true)}>Open draft</button>
    <output data-testid="saved-design">{JSON.stringify(draft)}</output>
    {!open && (verified ? <p>Schedule verified</p> :
      <WorkflowScheduleControls organizationId={1n} companyId={2} versionId={8} revision={3}
        paused={false} onComplete={() => setVerified(true)} />)}
    {open && <WorkflowDesigner initial={draft} scope="1:2"
      roles={[{ id: "1", name: "Purchasing manager" }, { id: "2", name: "Accounts receivable" }]}
      currencies={[{ id: "1", code: "USD", scale: 2 }]}
      loadRecords={async () => [{ id: "27", name: "PO-0027", amount: "6200", currencyId: "1" }]}
      canSchedule canStock canPurchase onSave={save} onClose={() => setOpen(false)} />}
  </I18nProvider></LumiereApiProvider></QueryClientProvider>
}
