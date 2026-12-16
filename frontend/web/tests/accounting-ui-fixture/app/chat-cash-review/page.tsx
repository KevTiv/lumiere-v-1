"use client"

import { useState, useEffect } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { I18nProvider } from "@lumiere/i18n"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { Button } from "@lumiere/ui/components/button"
import { useAiFinanceReview } from "@lumiere/query-hooks/hooks/ai-skills"
import {
  AssistantCashReview,
  confirmCashReview,
  planChatRead,
  type PendingReview,
} from "../../../../app/(modules)/assistant-cash-review"

const api = createLumiereApiClient({ baseUrl: "" })
const input = { companyId: 7, locale: "en", query: "Review cash report 2024-02-29" }

function Fixture() {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const [pending, setPending] = useState<PendingReview>()
  const [message, setMessage] = useState("")
  const { mutateAsync } = useAiFinanceReview("finance_report_review")
  return (
    <main className="max-w-sm p-3">
      <Button
        disabled={!ready}
        onClick={async () => {
          const offer = await planChatRead(input, new AbortController().signal)
          if (offer.plan === "handoff") setPending({ scope: "fixture", input, offer })
        }}
      >
        Request review
      </Button>
      {pending && (
        <AssistantCashReview
          review={pending}
          onCancel={() => setPending(undefined)}
          onConfirm={async (confirmation) => {
            setPending(undefined)
            const reply = await confirmCashReview(
              confirmation,
              new AbortController().signal,
              () => true,
              mutateAsync,
            )
            setMessage(reply.content)
          }}
        />
      )}
      <p role="status">{message}</p>
    </main>
  )
}

export default function Page() {
  const [client] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={client}>
      <I18nProvider language="en">
        <LumiereApiProvider client={api}>
          <Fixture />
        </LumiereApiProvider>
      </I18nProvider>
    </QueryClientProvider>
  )
}
