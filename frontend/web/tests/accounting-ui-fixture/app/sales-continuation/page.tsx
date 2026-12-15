"use client"

import { useState } from "react"
import { SalesContinuationView } from "../../../../components/sales-continuation-view"
import { salesScenario } from "../../../sales-continuation-fixture"

export default function SalesFixture() {
  const [scenario] = useState(() => salesScenario(typeof window !== "undefined" && window.location.search === "?split"))
  const [log, setLog] = useState("")
  const [revision, reset] = useState(0)
  return <main className="mx-auto max-w-sm p-4">
    <SalesContinuationView key={revision} read={scenario.read} previewOrders={scenario.previewOrders} write={async (step, values) => {
      try { await scenario.write(step, values) }
      finally { setLog(scenario.calls.join(",")) }
    }} permitted={() => true} />
    <button onClick={() => reset(n => n + 1)}>Reopen conversation</button>
    <output data-testid="commands">{log}</output>
  </main>
}
