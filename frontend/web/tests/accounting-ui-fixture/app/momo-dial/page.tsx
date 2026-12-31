"use client"

import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { I18nProvider } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { MomoDialDialog, RegisterMomoDialCode } from "../../../../components/momo-dial-code"

const api = createLumiereApiClient({ baseUrl: "" })
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

export default function Page() {
  const [direction, setDirection] = useState<"collect" | "pay" | null>(null)
  const [recorded, setRecorded] = useState(false)
  return (
    <LumiereApiProvider client={api}><QueryClientProvider client={client}><I18nProvider language="en">
      <main className="space-y-3 p-4">
        <Button onClick={() => setDirection("collect")}>Open invoice code</Button>
        <Button onClick={() => setDirection("pay")}>Open bill code</Button>
        {recorded ? <p>Payment form requested</p> : null}
        <section aria-label="Register"><RegisterMomoDialCode companyId={1} methodLabel="Shop MoMo" amount={3500} /></section>
        <section aria-label="Airtel register"><RegisterMomoDialCode companyId={1} methodLabel="Airtel Money" amount={3500} /></section>
        <MomoDialDialog
          key={direction ?? "closed"}
          open={direction != null}
          onOpenChange={(open) => !open && setDirection(null)}
          companyId={1}
          direction={direction ?? "collect"}
          defaultAmount="25000"
          onRecordPayment={() => setRecorded(true)}
        />
      </main>
    </I18nProvider></QueryClientProvider></LumiereApiProvider>
  )
}
