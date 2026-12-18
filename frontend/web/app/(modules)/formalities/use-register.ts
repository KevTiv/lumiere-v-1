"use client"

import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { invalidateStdbQueryResources } from "@lumiere/query-hooks/hooks/stdb"
import { apiFetch } from "../../../lib/api-fetch"
import { asId, type Duty, type Register } from "./register"

export type Scope = { org: number; company: number; actor: string }
type Change = { action: object; duty?: Duty }
type Outcome = { id: string; revision: number; state: Duty["state"] }

export async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await apiFetch(path, { signal, cache: "no-store" })
  if (!response.ok) throw new Error("Cannot read this record. Check your company and access.")
  return response.json()
}

export function useRegister({ org, company, actor }: Scope, id: string | null) {
  const client = useQueryClient()
  const key = ["formalities", org, company, actor] as const
  const path = `/api/query/formalities?organizationId=${org}&companyId=${company}`
  const [page, setPage] = useState<Register>()
  const [error, setError] = useState(false)
  const [reloadId, reload] = useState(0)
  const [now, setNow] = useState(Date.now)
  const refresh = () => reload((n) => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function watch() {
      let cursor = ""
      while (!signal.aborted) {
        const next = await read<Register>(path + cursor, signal)
        if (signal.aborted) return
        if (!next.cursor || !Array.isArray(next.data) || next.actor !== actor)
          throw new Error("Session changed")
        setPage(next)
        setNow(Date.now())
        setError(false)
        cursor = "&cursor=" + encodeURIComponent(next.cursor)
      }
    }
    void watch().catch(() => {
      if (!signal.aborted) {
        setPage(undefined)
        setError(true)
      }
    })
    return () => controller.abort()
  }, [path, actor, reloadId])

  const selected = page?.data.find((row) => row.id === id)
  const detail = useQuery({
    queryKey: [...key, id, selected?.revision],
    enabled: Boolean(selected),
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await read<Register<Duty>>(
        `/api/authoritative/formalities/${id}?companyId=${company}`,
        signal,
      )
      if (result.actor !== actor || result.data.id !== id || result.data.revision !== selected?.revision) {
        refresh()
        throw new Error("Duty changed. Review the current revision.")
      }
      return result.data
    },
  })

  // Retain the same key across a lost response. Any change to the payload
  // or revision is a new intent and must never reuse the previous key.
  const pending = useRef<{ input: string; requestId: string } | null>(null)
  const change = useMutation({
    retry: false,
    mutationFn: async ({ action, duty }: Change): Promise<Outcome> => {
      const input = {
        companyId: company,
        occurrenceId: duty ? asId(duty.id) : 0,
        expectedRevision: duty?.revision ?? 0,
        actionJson: JSON.stringify(action),
      }
      const fingerprint = JSON.stringify(input)
      if (pending.current?.input !== fingerprint)
        pending.current = { input: fingerprint, requestId: crypto.randomUUID() }
      const { urlPath, init } = stdbBffCommandPost("change_formality", {
        ...input,
        requestId: pending.current.requestId,
      })
      const headers = new Headers(init.headers)
      headers.set("x-lumiere-organization-id", String(org))
      headers.set("x-lumiere-expected-actor", actor)
      const response = await apiFetch(urlPath, { ...init, headers })
      if (response.status === 409) {
        refresh()
        throw new Error("Someone changed this duty. Check the latest revision before trying again.")
      }
      if (!response.ok)
        throw new Error(
          "The change could not be confirmed. Check permissions, assignments and the current proof.",
        )
      const body = (await response.json()) as { outcome: Outcome }
      if (!body.outcome || body.outcome.revision !== input.expectedRevision + 1)
        throw new Error("Missing confirmation. Retry to check the saved revision.")
      pending.current = null
      return body.outcome
    },
    onSuccess: () => {
      refresh()
      void client.invalidateQueries({ queryKey: key })
      invalidateStdbQueryResources(client, org, ["tax-deadlines"])
    },
  })
  return { page, now, error, refresh, detail, selected, change, path }
}
