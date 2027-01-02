import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { DocumentsClient } from "./documents-client"

export const metadata: Metadata = {
  title: "Documents",
}

const SSR_RESOURCES = [
  "knowledge-articles",
  "knowledge-categories",
  "ai-document-processing-jobs",
  "ai-insights",
] as const

export default async function DocumentsPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <DocumentsClient />
  }

  const [
    articles,
    categories,
    processingJobs,
    insights,
  ] = await serverPrefetchQueryLists(session, SSR_RESOURCES)

  return (
    <DocumentsClient
      initialArticles={articles}
      initialCategories={categories}
      initialProcessingJobs={processingJobs}
      initialAiInsights={insights}
      organizationId={session.organizationId}
    />
  )
}
