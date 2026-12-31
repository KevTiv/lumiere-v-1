"use client"

import { lazy, Suspense, useState } from "react"
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { apiFetch } from "../api-fetch"
import type { ImportChangesetFocus } from "../import-task-navigation"
import { ChangesetReview } from "./changeset-review"
import {
  canWrite,
  disabledWriteAdapters,
  submitReview,
  type Producer,
  type ReviewAction,
  type ReviewFailure,
} from "./commands"
import type { LiveActions } from "./live-review"
import { reviewLabels } from "./labels"
import {
  earlierActivity,
  previewScopeKey,
  readChangeset,
  resolveChangesetFocus,
  sourceHref,
  type PreviewScope,
} from "./model"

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

type Options = Pick<LiveActions, "onHandoff" | "renderSuggestion"> & { producer?: Producer }

function LiveChangeset({
  scope, producer = "erp", focus, onClearFocus, ...options
}: Options & { scope: PreviewScope; focus?: ImportChangesetFocus; onClearFocus?: () => void }) {
  const { i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const key = previewScopeKey(scope)
  const queryKey = ["import-changeset", key]
  const client = useQueryClient()
  const [failure, setFailure] = useState<ReviewFailure>()
  const query = useQuery({
    queryKey,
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
  const busy = useIsMutating({ mutationKey: queryKey }) > 0
  const mutation = useMutation({
    mutationKey: queryKey,
    gcTime: 0,
    retry: false,
    // Never queue a financial decision to run later when the network returns.
    networkMode: "always",
    mutationFn: async (edit: ReviewAction) => {
      if (!data || typeof data.preview === "string") return "denied" as const
      return submitReview(apiFetch, scope, producer, data.preview, edit)
    },
    onSuccess: async (result, edit) => {
      if (edit.action === "merge" || edit.action === "recover") {
        void client.invalidateQueries({ queryKey: ["changeset-observations"] })
        void client.invalidateQueries({ queryKey: ["changeset-insights"] })
      }
      if (typeof result === "string") setFailure(result)
      if (result === "invalid") return
      // A focus refresh can race a command. Never let a pre-command GET
      // restore an older draft, or put a revoked preview back on screen.
      if (result === "denied") {
        await client.cancelQueries({ queryKey })
      } else if (
        result === "stale" ||
        result === "uncertain" ||
        client.isFetching({ queryKey }) ||
        client.getQueryData(queryKey) !== data
      ) {
        await client.invalidateQueries({ queryKey })
        return
      }
      client.setQueriesData<typeof data>(
        { queryKey, type: "active" },
        (current) => current && { ...current, preview: result },
      )
    },
  })
  function send(edit: ReviewAction) {
    if (client.isMutating({ mutationKey: queryKey }) || client.isFetching({ queryKey })) return
    setFailure(undefined)
    mutation.mutate(edit)
  }
  if (query.isFetching) return <p role="status">{label("loading")}</p>
  const preview =
    query.isError || query.isPaused || !data || typeof data.preview === "string"
      ? undefined
      : data.preview
  const initialFocus = preview && focus ? resolveChangesetFocus(preview, focus) : undefined
  const disabled = preview ? disabledWriteAdapters(preview, producer) : []
  return (
    <div className="space-y-2 py-2">
      {failure && failure !== "denied" && (
        <p role="alert">{label(failure === "invalid" ? "rejected" : failure)}</p>
      )}
      {disabled.length > 0 && (
        <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding)">
          <strong>
            {producer === "erp" ? "ERP" : "Harness"} · {disabled.map(label).join(", ")}
          </strong>{" "}
          {label("reviewOnly")}
        </p>
      )}
      {!preview ? (
        <p role="alert">{label(data?.preview === "denied" ? "denied" : "unavailable")}</p>
      ) : focus && !initialFocus ? (
        <div className="space-y-2" role="status">
          <p>{label("staleFocus")}</p>
          <Button type="button" variant="outline" onClick={onClearFocus}>
            {label("openCurrentComparison")}
          </Button>
        </div>
      ) : (
        <ChangesetReview
          key={preview.revision}
          data={preview}
          initialFocus={initialFocus}
          live={{
            ...options,
            busy,
            send,
            permitted: canWrite(preview, producer),
            earlier: (before) => earlierActivity(apiFetch, scope, before),
          }}
          storageKey={data?.storageKey}
          sourceHref={(batchId) => sourceHref(scope, batchId)}
        />
      )}
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-11 max-w-full whitespace-normal"
        disabled={busy}
        onClick={() => {
          setFailure(undefined)
          void query.refetch()
        }}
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
  focus,
  onClearFocus,
  ...options
}: Options & {
  scope: Pick<PreviewScope, "identity" | "organizationId" | "companyId">
  taskId: string
  grantRevision?: number
  reviewIds: readonly string[]
  focus?: ImportChangesetFocus
  onClearFocus?: () => void
}) {
  const { i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const focusKey = focus ? `${focus.revision}:${focus.groupId}` : undefined
  const [expanded, setExpanded] = useState<{ focusKey?: string; open: boolean }>()
  const open = expanded && expanded.focusKey === focusKey ? expanded.open : !!focus
  const [sample, setSample] = useState(false)
  const selected = { ...scope, taskId, grantRevision, reviewIds }
  return (
    <div className="mb-3 min-w-0 space-y-2 text-sm">
      <details
        open={open}
        className="rounded-(--panel-radius) border px-3"
        onToggle={(event) => setExpanded({ focusKey, open: event.currentTarget.open })}
      >
        <summary className="cursor-pointer py-3 font-medium">{label("title")}</summary>
        {open && (
          <LiveChangeset
            key={JSON.stringify([previewScopeKey(selected), focus])}
            scope={selected}
            focus={focus}
            onClearFocus={() => {
              setExpanded({ open: true })
              onClearFocus?.()
            }}
            {...options}
          />
        )}
      </details>
      {Sample && (
        <details
          className="rounded-(--panel-radius) border border-dashed px-3"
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
