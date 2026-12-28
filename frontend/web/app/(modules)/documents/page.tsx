import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { DocumentsClient } from "./documents-client"

export const metadata: Metadata = {
  title: "Documents",
}

const SSR_RESOURCES = [
  "documents",
  "document-versions",
  "knowledge-articles",
  "knowledge-categories",
  "document-folders",
  "ai-document-processing-jobs",
  "ai-insights",
] as const

export default async function DocumentsPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <DocumentsClient />
  }

  const [
    documents,
    _documentVersions,
    articles,
    categories,
    folders,
    processingJobs,
    insights,
  ] = await serverPrefetchQueryLists(session, SSR_RESOURCES)

  return (
    <DocumentsClient
      initialDocuments={documents}
      initialArticles={articles}
      initialCategories={categories}
      initialFolders={folders}
      initialProcessingJobs={processingJobs}
      initialAiInsights={insights}
      organizationId={session.organizationId}
    />
  )
}
