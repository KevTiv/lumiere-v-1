"use client"

import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { I18nProvider } from "@lumiere/i18n"
import { ThemeProvider } from "../../../../../packages/ui/src/components/theme-provider"
import { Button } from "../../../../../packages/ui/src/components/button"
import { TenantPrivacyPanel } from "../../../../app/(modules)/ai-harness/tenant-privacy-panel"
import { RunLifecyclePanel } from "../../../../app/(modules)/ai-harness/run-lifecycle-panel"
import { savedLifecycleRun } from "../../../../app/(modules)/ai-harness/run-lifecycle"
import { EvidenceReviewerPanel } from "../../../../app/(modules)/ai-harness/evidence-reviewer-panel"

const companies = [{ id: 7, name: "Synthetic review company", currencyId: 1 }]

function HarnessInspectorFixture() {
  const savedRun = savedLifecycleRun(useSearchParams())
  const [ready, setReady] = useState(false)
  const [view, setView] = useState<"runs" | "evidence" | "privacy">("runs")
  useEffect(() => setReady(true), [])
  return <main className="mx-auto flex min-w-0 max-w-5xl flex-col gap-4 p-3 sm:p-6 [overflow-wrap:anywhere]">
    <p data-testid="harness-inspector-fixture" data-ready={ready} className="text-xs text-muted-foreground">Synthetic AI inspection UI. Browser fixtures supply authorized read responses; no live ERP data or saved effects.</p>
    <div className="flex flex-wrap gap-3"><Button onClick={() => setView("runs")}>Review runs</Button><Button onClick={() => setView("evidence")}>Review evidence</Button><Button onClick={() => setView("privacy")}>Privacy settings</Button></div>
    {view === "runs" ? <RunLifecyclePanel companies={companies} savedRun={savedRun} /> : view === "evidence" ? <EvidenceReviewerPanel companies={companies} /> : <TenantPrivacyPanel companies={companies} organizationId="27" />}
  </main>
}

export default function Page() {
  return <I18nProvider language="en"><ThemeProvider defaultTheme="light"><HarnessInspectorFixture /></ThemeProvider></I18nProvider>
}
