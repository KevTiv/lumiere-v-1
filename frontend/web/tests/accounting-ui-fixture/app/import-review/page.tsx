"use client"
import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { ThemeProvider } from "@lumiere/ui/components/theme-provider"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { ImportReviewPanel } from "../../../../lib/import-review-workspace"
import { DataImportWorkspace } from "../../../../lib/data-import-workspace"
import { WorkbookDirectory } from "../../../../app/(modules)/documents/workbooks/workbook-directory"
import { webApi } from "../../../../lib/lumiere-web-http"

export default function Page() {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  const [result, setResult] = useState("")
  const [workspace, setWorkspace] = useState(false)
  const [directory, setDirectory] = useState(false)
  const [checkpoint, setCheckpoint] = useState(false)
  const [actor, setActor] = useState("ab".repeat(32))
  const [companyId, setCompanyId] = useState(9001)
  return (
    <LumiereApiProvider client={webApi}>
      <QueryClientProvider client={client}>
        <I18nProvider language="en">
          <RBACProvider useDefaultFixtures>
            <ErpSessionProvider
              value={{
                identity: actor,
                connected: true,
                organizationId: 8001,
                companyIds: [9001, 9002],
              }}
            >
              <ThemeProvider defaultTheme="light">
                <main className="p-6">
                  <button
                    type="button"
                    onClick={() => setActor("cd".repeat(32))}
                  >
                    Change review actor
                  </button>
                  <button type="button" onClick={() => setCompanyId(9002)}>
                    Change review company
                  </button>
                  <p>
                    Synthetic source review fixture. HTTP responses are
                    simulated; no live ERP effects.
                  </p>
                  <button type="button" onClick={() => setWorkspace(true)}>
                    Open import handoff fixture
                  </button>
                  <button type="button" onClick={() => setCheckpoint(true)}>Open review checkpoint fixture</button>
                  <button type="button" onClick={() => setDirectory(true)}>Open workbook library fixture</button>
                  {directory ? <WorkbookDirectory context={{ identity: actor, organizationId: 8001, companyId }} /> : workspace ? (
                    <DataImportWorkspace organizationId={8001} urlSearch={window.location.search} />
                  ) : (
                    <ImportReviewPanel
                      organizationId={8001}
                      companyId={companyId}
                      initialId="1"
                      historySource={checkpoint ? { taskId: "e".repeat(32), sessionKey: "checkpoint-fixture" } : undefined}
                      onContinue={(source) => setResult(source.csv)}
                    />
                  )}
                  <output data-testid="reviewed-csv">{result}</output>
                </main>
              </ThemeProvider>
            </ErpSessionProvider>
          </RBACProvider>
        </I18nProvider>
      </QueryClientProvider>
    </LumiereApiProvider>
  )
}
