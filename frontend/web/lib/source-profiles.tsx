"use client"

import { useState, type FormEvent } from "react"
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { apiFetch } from "./api-fetch"
import { useAuthorizedPeople } from "./use-authorized-people"
import {
  changeProfile,
  listProfiles,
  readProfile,
  sections,
  reasons,
  type Scope,
} from "./source-profiles-client"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const captions = {
  identity: "Product identity",
  verify: "Check values",
  date: "Date",
  duplicate: "Possible duplicate",
  amount: "Amount",
  requested: "Awaiting review",
  acknowledge: "Acknowledged",
  return_for_revision: "Sent back for revision",
}
const pageSize = 250
const control = "block min-h-11 w-full min-w-0 max-w-full rounded-md border bg-background px-2"
const touch = "h-auto min-h-11 max-w-full whitespace-normal"
const fieldLabel = (key: string) => key.replaceAll("_", " ")
const reference = (id: string) => "…" + id.slice(-8)
const profileKey = (p: { profileId: string; revision: number }) => p.profileId + "." + p.revision

export default function SourceProfiles({ scope }: { scope: Scope }) {
  const { t } = useTranslation()
  const label = (key: string, fallback: string) =>
    t(`settings.sourceProfiles.${key}`, { defaultValue: fallback })
  const [selected, select] = useState("")
  const [page, setPage] = useState(0)
  const [slot, setSlot] = useState("")
  const [requestId, chooseRequest] = useState("")
  const [selection, setSelection] = useState<{ token: string; rows: number[] }>()
  const [notice, setNotice] = useState<"saved" | "failed">()
  const queryClient = useQueryClient()
  const key = ["source-profiles", scope.identity, scope.organizationId, scope.companyId]
  const query = useQuery({
    queryKey: [...key, selected],
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: async ({ signal }) => {
      const list = await listProfiles(apiFetch, scope, signal)
      const profile = list.profiles.find((p) => profileKey(p) === selected)
      // A revoked recipient can make the projection unreadable. Keep the
      // publisher's independently authorized revoke action available.
      const inbox = profile
        ? await readProfile(apiFetch, scope, profile, signal).catch(() => undefined)
        : undefined
      const available =
        selected === "new" && list.canPublish ? await sections(apiFetch, scope, signal) : undefined
      return { ...list, profile, inbox, available }
    },
  })
  const live = query.isSuccess && !query.isFetching && !query.isPaused ? query.data : undefined
  const people = useAuthorizedPeople(scope.organizationId, !!live?.available)
  const write = useMutation({
    gcTime: 0,
    retry: false,
    networkMode: "always",
    mutationFn: async (action: Parameters<typeof changeProfile>[2]) => {
      if (action.action === "publish") await people.validateSelection([action.recipient])
      await changeProfile(apiFetch, scope, action)
    },
    onSettled: async (_, error, action) => {
      setNotice(error ? "failed" : "saved")
      if (!error && (action.action === "publish" || action.action === "revoke")) select("")
      setSelection(undefined)
      await queryClient.invalidateQueries({ queryKey: key })
    },
  })
  const busy = write.isPending
  const inbox = live?.inbox
  const detail = inbox?.detail
  const section = slot ? live?.available?.[Number(slot)] : undefined
  const active = inbox?.requests.find((r) => r.requestId === requestId) ?? inbox?.requests[0]
  const picked = selection && selection.token === detail?.reviewToken ? selection.rows : []
  const records = detail?.rows.slice(page * pageSize, (page + 1) * pageSize) ?? []
  const caption = (key: keyof typeof captions) => label(key, captions[key])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !live) return
    const values = new FormData(event.currentTarget)
    const field = (key: string) => String(values.get(key) ?? "").trim()
    const fields = values.getAll("fields").map(String)
    if (!fields.length) return setNotice("failed")
    if (section) {
      const expires = new Date(field("expiresAt"))
      if (!(expires.getTime() > Date.now())) return setNotice("failed")
      const sales = section.sales
        ? Object.fromEntries(
            ["shop", "from", "toExclusive", "currency", "locale", "unit", "coverage"].map((key) => [
              key,
              field(key),
            ]),
          )
        : undefined
      write.mutate({
        action: "publish",
        section,
        fields,
        recipient: field("recipient"),
        expiresAt: expires.toISOString(),
        sales,
      })
    } else if (inbox && picked.length) {
      write.mutate({ action: "request", inbox, fields, rows: picked, reason: field("reason") })
    }
  }

  const checkboxes = (keys: string[]) => (
    <fieldset>
      <legend>{label("fields", "Select fields")}</legend>
      <div className="flex flex-wrap gap-x-4">
        {keys.map((field) => (
          <label key={field} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name="fields" value={field} />
            {fieldLabel(field)}
          </label>
        ))}
      </div>
    </fieldset>
  )
  return (
    <section className="min-w-0 space-y-3 pb-3 [overflow-wrap:anywhere]">
      <p>
        {label(
          "scope",
          "Share selected fields from one recipe section. Acknowledging a request does not apply changes to ERP records.",
        )}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">
          {label("profile", "Source profile")}
          <select
            className={control}
            disabled={!live || busy}
            value={selected}
            onChange={(event) => {
              select(event.currentTarget.value)
              setNotice(undefined)
              setSelection(undefined)
              setPage(0)
              setSlot("")
              chooseRequest("")
            }}
          >
            <option value="">{label("choose", "Choose a profile")}</option>
            {live?.profiles.map((p) => (
              <option key={profileKey(p)} value={profileKey(p)}>
                {p.role === "reviewer"
                  ? label("shared", "Shared by me")
                  : label("received", "Assigned to me")}{" "}
                · {reference(p.profileId)} · v{p.revision}
              </option>
            ))}
            {live?.canPublish && (
              <option value="new">{label("new", "Share a recipe section")}</option>
            )}
          </select>
        </label>
        <Button
          type="button"
          className={touch}
          variant="outline"
          disabled={busy || query.isFetching}
          onClick={() => {
            select("")
            setNotice(undefined)
            setSelection(undefined)
            void query.refetch()
          }}
        >
          {label("refresh", "Refresh profiles")}
        </Button>
      </div>
      {query.isFetching && <p role="status">{label("loading", "Loading profiles…")}</p>}
      {(query.isError ||
        query.isPaused ||
        (live && selected && !live.available && !live.inbox)) && (
        <p role="alert">
          {label("unavailable", "Profile unavailable. Refresh to check current access.")}
        </p>
      )}
      {notice === "failed" && (
        <p role="alert">
          {label(
            "failed",
            "Could not confirm the change. Check the latest profile and your selection before trying again.",
          )}
        </p>
      )}
      {notice === "saved" && <p role="status">{label("saved", "Profile activity saved.")}</p>}
      {live && !live.profiles.length && !selected && <p>{label("empty", "No active profiles.")}</p>}
      {live?.available && (
        <ValidatedForm onSubmit={submit}>
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <label>
              {label("recipe", "Saved recipe and section")}
              <select
                className={control}
                required
                value={slot}
                onChange={(event) => setSlot(event.currentTarget.value)}
              >
                <option value="">{label("chooseSection", "Choose a section")}</option>
                {live.available.map((s, i) => (
                  <option key={i} value={i}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {!live.available.length && (
              <p>
                {label(
                  "noRecipes",
                  "Save a recipe with supported fields before sharing a section.",
                )}
              </p>
            )}
            {section && (
              <div key={slot} className="space-y-2">
                {checkboxes(section.fields)}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label>
                    {label("recipient", "Recipient")}
                    <select className={control} name="recipient" required defaultValue="">
                      <option value="">{label("person", "Choose a person")}</option>
                      {people.options
                        .filter((p) => p.value !== scope.identity)
                        .map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    {label("expires", "Access expires at local time")}
                    <input type="datetime-local" className={control} required name="expiresAt" />
                  </label>
                  {section.sales && (
                    <>
                      {Object.entries({
                        shop: "Shop",
                        currency: "Currency code",
                        locale: "Locale",
                        unit: "Unit",
                        from: "First day",
                        toExclusive: "First day excluded",
                      }).map(([field, name]) => (
                        <label key={field}>
                          {label(field, name)}
                          <input
                            required
                            name={field}
                            className={control}
                            type={field === "from" || field === "toExclusive" ? "date" : "text"}
                            pattern={field === "currency" ? "[A-Z]{3}" : undefined}
                          />
                        </label>
                      ))}
                      <label>
                        {label("coverage", "Coverage")}
                        <select name="coverage" className={control} required defaultValue="">
                          <option value="">—</option>
                          <option value="incremental">{label("incremental", "Incremental")}</option>
                          <option value="snapshot">{label("snapshot", "Snapshot")}</option>
                        </select>
                      </label>
                    </>
                  )}
                </div>
                {people.status !== "ready" && (
                  <p>
                    {label("directory", "A verified directory is required to share this section.")}
                  </p>
                )}
                <Button type="submit" className={touch} disabled={people.status !== "ready"}>
                  {label("publish", "Share selected fields")}
                </Button>
              </div>
            )}
          </fieldset>
        </ValidatedForm>
      )}
      {detail && (
        <ValidatedForm key={detail.reviewToken} onSubmit={submit}>
          <fieldset disabled={busy} className="min-w-0 space-y-2">
            {detail.commands.includes("request_review") && checkboxes(detail.fields)}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                className={touch}
                variant="outline"
                disabled={!page}
                onClick={() => setPage(page - 1)}
              >
                {label("previous", "Previous")}
              </Button>
              <span>
                {records.length ? page * pageSize + 1 : 0}–{page * pageSize + records.length} /{" "}
                {detail.rows.length}
              </span>
              <Button
                type="button"
                className={touch}
                variant="outline"
                disabled={(page + 1) * pageSize >= detail.rows.length}
                onClick={() => setPage(page + 1)}
              >
                {label("next", "Next")}
              </Button>
            </div>
            <div className="max-h-80 overflow-auto">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-background">
                  <tr>
                    <th>{label("row", "Row")}</th>
                    {detail.fields.map((k) => (
                      <th key={k} className="p-2">
                        {fieldLabel(k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {records.map((record, i) => {
                    const row = page * pageSize + i + 1
                    return (
                      <tr key={row} className="border-t">
                        <th>
                          <label className="flex min-h-11 items-center gap-2">
                            {detail.commands.includes("request_review") && (
                              <input
                                type="checkbox"
                                checked={picked.includes(row)}
                                disabled={picked.length >= 250 && !picked.includes(row)}
                                onChange={(event) =>
                                  setSelection({
                                    token: detail.reviewToken,
                                    rows: event.currentTarget.checked
                                      ? [...picked, row]
                                      : picked.filter((p) => p !== row),
                                  })
                                }
                              />
                            )}
                            {row}
                          </label>
                        </th>
                        {detail.fields.map((k) => (
                          <td key={k} className="p-2">
                            {record[k] ?? "—"}
                          </td>
                        ))}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {detail.commands.includes("request_review") && (
              <div className="flex flex-wrap items-end gap-2">
                <label>
                  {label("reason", "Reason")}
                  <select name="reason" className={control}>
                    {reasons.map((r) => (
                      <option key={r} value={r}>
                        {caption(r)}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  type="button"
                  className={touch}
                  variant="outline"
                  onClick={() =>
                    setSelection({
                      token: detail.reviewToken,
                      rows: records.map((_, i) => page * pageSize + i + 1),
                    })
                  }
                >
                  {label("page", "Select this page only")}
                </Button>
                <Button type="submit" className={touch} disabled={!picked.length}>
                  {label("request", "Request review")} ({picked.length}/250)
                </Button>
              </div>
            )}
          </fieldset>
        </ValidatedForm>
      )}
      {inbox && (
        <section className="space-y-2 border-t pt-2">
          <h4 className="font-medium">{label("requests", "Review requests")}</h4>
          {!active ? (
            <p>{label("emptyRequests", "No requests for the current section.")}</p>
          ) : (
            <>
              <select
                className={control}
                aria-label={label("requests", "Review requests")}
                disabled={busy}
                value={active.requestId}
                onChange={(event) => chooseRequest(event.currentTarget.value)}
              >
                {inbox.requests.map((r) => (
                  <option value={r.requestId} key={r.requestId}>
                    {caption(r.status)} · {caption(r.reason)} · {reference(r.requestId)}
                  </option>
                ))}
              </select>
              <ul className="max-h-64 overflow-auto">
                {active.rows.map((item) => (
                  <li className="border-t py-2" key={item.row}>
                    #{item.row} ·{" "}
                    {active.fields
                      .map((k) => fieldLabel(k) + " " + (item.proposal[k] ?? "—"))
                      .join(" · ")}
                  </li>
                ))}
              </ul>
              {inbox.canReview && active.status === "requested" && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    className={touch}
                    disabled={busy}
                    onClick={() =>
                      write.mutate({
                        action: "review",
                        inbox,
                        requestId: active.requestId,
                        decision: "acknowledge",
                      })
                    }
                  >
                    {label("ack", "Acknowledge")}
                  </Button>
                  <Button
                    type="button"
                    className={touch}
                    disabled={busy}
                    variant="outline"
                    onClick={() =>
                      write.mutate({
                        action: "review",
                        inbox,
                        requestId: active.requestId,
                        decision: "return_for_revision",
                      })
                    }
                  >
                    {label("return", "Return for revision")}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {live?.canPublish && live.profile?.role === "reviewer" && (
        <details>
          <summary className="cursor-pointer py-3">{label("stop", "Stop sharing")}</summary>
          <Button
            type="button"
            className={touch}
            disabled={busy}
            variant="destructive"
            onClick={() =>
              live.profile && write.mutate({ action: "revoke", profile: live.profile })
            }
          >
            {label("revoke", "Revoke access to this profile")} · {reference(live.profile.profileId)}
          </Button>
        </details>
      )}
    </section>
  )
}
