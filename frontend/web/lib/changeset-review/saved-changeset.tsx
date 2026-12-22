"use client"

import { lazy, Suspense, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { apiFetch } from "../api-fetch"
import { ChangesetReview } from "./changeset-review"
import { reviewLabels } from "./labels"
import { previewScopeKey, readChangeset, sourceHref, type PreviewScope } from "./model"

const Sample = process.env.NODE_ENV === "development" ? lazy(() => import("./sample")) : null

// The actor key may include an email address. Avoid copying it into browser storage.
async function checkpointKey(key: string) {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))
    return (
      "changeset:" +
      Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
    )
  } catch {
    return undefined
  }
}

function LiveChangeset({ scope }: { scope: PreviewScope }) {
  const { i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const key = previewScopeKey(scope)
  const query = useQuery({
    queryKey: ["import-changeset", key],
    queryFn: async ({ signal }) => ({
      preview: await readChangeset(apiFetch, scope, signal),
      storageKey: await checkpointKey(key),
    }),
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })
  const data = query.data
  if (query.isFetching) return <p role="status">{label("loading")}</p>
  return (
    <div className="space-y-2 py-2">
      {query.isError || query.isPaused || !data || typeof data.preview === "string" ? (
        <p role="alert">{label(data?.preview === "denied" ? "denied" : "unavailable")}</p>
      ) : (
        <ChangesetReview
          key={data.preview.revision}
          data={data.preview}
          storageKey={data.storageKey}
          sourceHref={(batchId) => sourceHref(scope, batchId)}
        />
      )}
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-11 max-w-full whitespace-normal"
        onClick={() => void query.refetch()}
      >
        {label("refresh")}
      </Button>
    </div>
  )
}

export function SavedChangeset({
  scope,
  taskId,
  grantRevision,
  reviewIds,
}: {
  scope: Pick<PreviewScope, "identity" | "organizationId" | "companyId">
  taskId: string
  grantRevision?: number
  reviewIds: readonly string[]
}) {
  const { i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const [open, setOpen] = useState(false)
  const [sample, setSample] = useState(false)
  const selected = { ...scope, taskId, grantRevision, reviewIds }
  return (
    <div className="mb-3 min-w-0 space-y-2 text-sm">
      <details
        className="rounded-md border px-3"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer py-3 font-medium">{label("title")}</summary>
        {open && <LiveChangeset key={previewScopeKey(selected)} scope={selected} />}
      </details>
      {Sample && (
        <details
          className="rounded-md border border-dashed px-3"
          onToggle={(event) => setSample(event.currentTarget.open)}
        >
          <summary className="cursor-pointer py-3">{label("example")}</summary>
          {sample && (
            <Suspense fallback={<p>{label("loading")}</p>}>
              <Sample />
            </Suspense>
          )}
        </details>
      )}
    </div>
  )
}
