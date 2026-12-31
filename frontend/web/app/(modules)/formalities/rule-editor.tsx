"use client"
import { useRef, useState, type FormEvent } from "react"
import { useQuery, useMutation } from "@tanstack/react-query"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { RuleRevisionChanges } from "./rule-revision-changes"
import { FormalitySelect } from "./formality-select"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch } from "@/lib/api-fetch"
import { paymentFileChoices } from "@/lib/payment-review"
import { read, type Scope } from "./use-register"
import { guided, latest, portable, type Revision, type Setup } from "./proposal"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const field = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm"
const date = (micros: number) => new Date(micros / 1000).toISOString()
type Props = { scope: Scope; people: readonly { label: string; value: string }[]; path: string }
type Page = {
  actor: string
  canManage: boolean
  data: Revision[]
  jobs: { ruleKey: string; status: string; nextMicros: number; updatedAt: number | null; kind: string }[]
}

export function RuleEditor(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <details
      className="rounded-(--panel-radius) border bg-card p-(--panel-padding) text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Rules, previews and scheduling</summary>
      {open && <Editor key={JSON.stringify(props.scope)} {...props} />}
    </details>
  )
}
function Editor({ scope: { org, company, actor }, path, people }: Props) {
  const [pack, setPack] = useState("company-duties")
  const [reviewer, setReviewer] = useState("")
  const [configuration, setConfig] = useState("")
  const [bindings, setBindings] = useState("{}")
  const [revert, setRevert] = useState<number>()
  const [reason, setReason] = useState("")
  const [event, setEvent] = useState(false)
  const [setupError, setSetupError] = useState("")
  const reviewerAvailable = people.some((person) => person.value === reviewer && person.value !== actor)
  const pending = useRef({ key: "", id: "" })
  const page = useQuery({
    queryKey: ["formalities", org, company, actor, "rules"],
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
    queryFn: ({ signal }) => read<Page>(path + "&workView=rules", signal),
  })
  const rows = page.data?.data ?? []
  const head = latest(rows, pack)
  const files = useQuery({
    queryKey: ["formalities", org, company, actor, "sources"],
    retry: false,
    gcTime: 0,
    enabled: page.data?.canManage === true,
    queryFn: async ({ signal }) => {
      const result = await read<{ data: { id: string; currentVersionId: string }[] }>(
        `/api/query/documents?organizationId=${org}&companyId=${company}`,
        signal,
      )
      return paymentFileChoices(result.data, org, BigInt(company)).map((x) => ({
        ...x,
        version: Number(result.data.find((r) => String(r.id) === x.value)?.currentVersionId),
      }))
    },
  })
  const save = useMutation({
    retry: false,
    mutationFn: async (action: object) => {
      const input = {
        companyId: company,
        pack,
        expectedRevision: head?.revision ?? 0,
        actionJson: JSON.stringify(action),
      }
      const key = JSON.stringify(input)
      if (key !== pending.current.key) pending.current = { key, id: crypto.randomUUID() }
      const { urlPath, init } = stdbBffCommandPost("change_formality_rule", {
        ...input,
        requestId: pending.current.id,
      })
      const headers = new Headers(init.headers)
      headers.set("x-lumiere-organization-id", String(org))
      headers.set("x-lumiere-expected-actor", actor)
      const result = await apiFetch(urlPath, { ...init, headers })
      if (result.status === 409)
        throw new Error("The current revision or source changed. Refresh and review it again.")
      if (!result.ok || (await result.json()).outcome?.revision !== input.expectedRevision + 1)
        throw new Error(
          "Could not confirm this revision. Check the proposal, roles, permissions and source version.",
        )
      pending.current = { key: "", id: "" }
    },
    onSuccess: async () => {
      setRevert(undefined)
      await page.refetch()
    },
  })
  function setup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const v = (key: string) => String(f.get(key) ?? "")
    const file = !files.isError && files.data?.find((x) => x.value === v("source"))
    if (!file || !v("owner") || !v("cadence") || !reviewerAvailable) {
      setSetupError(
        "Select a cycle, an authorized owner, an independent reviewer and a current source version.",
      )
      return
    }
    setSetupError("")
    const input: Setup = {
      key: v("key"),
      start: v("start"),
      cadence: v("cadence") as Setup["cadence"],
      step: Number(v("step")),
      offset: Number(v("offset")),
      at: v("at"),
      zone: v("zone"),
      holidays: v("holidays"),
      registration: v("registration"),
      eventDate: v("eventDate"),
      owner: v("owner"),
      reviewer,
      backup: v("backup"),
      documentId: Number(file.value),
      versionId: file.version,
    }
    const proposal = guided(input)
    setConfig(portable(proposal.configuration))
    setBindings(JSON.stringify(proposal.bindings, null, 2))
    setRevert(undefined)
  }
  if (page.isError || (page.data && page.data.actor !== actor))
    return <p role="alert">Rule access unavailable.</p>
  if (!page.data) return <p>Loading rules…</p>
  const manager = page.data.canManage
  const blocked = head?.plans.some((p) => p.blockers.length > 0)
  return (
    <fieldset disabled={save.isPending} className="mt-4 min-w-0 space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label>
          Rule pack
          <input
            className={field}
            list="packs"
            value={pack}
            onChange={(e) => {
              setPack(e.target.value)
              setRevert(undefined)
            }}
          />
        </label>
        <datalist id="packs">
          {[...new Set(rows.map((r) => r.pack))].map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <Button variant="outline" onClick={() => page.refetch()}>
          Refresh rules
        </Button>
      </div>
      {[...new Set(rows.map((r) => r.pack))].map((k) => (
        <button
          key={k}
          className="mr-3 underline"
          onClick={() => {
            setPack(k)
            setRevert(undefined)
          }}
        >
          {k} · {latest(rows, k)?.stage}
        </button>
      ))}
      {manager && (
        <>
          <FormalitySelect
            label="Independent reviewer"
            emptyLabel="Select a reviewer"
            value={reviewer}
            onValueChange={setReviewer}
            options={people.filter((p) => p.value !== actor)}
          />
          <details>
            <summary className="cursor-pointer font-medium">Guided setup</summary>
            <p className="mt-2 text-muted-foreground">
              Example offsets only. Check the source, local holidays and applicable dates before review.
            </p>
            <ValidatedForm className="mt-3 grid gap-3 sm:grid-cols-3" onSubmit={setup}>
              <label>
                Rule key
                <input name="key" className={field} required defaultValue="periodic-return" />
              </label>
              <label>
                Effective from
                <input name="start" type="date" className={field} required />
              </label>
              <FormalitySelect
                label="Cycle"
                name="cadence"
                required
                defaultValue="month"
                onValueChange={(value) => setEvent(value === "event")}
                options={["month", "quarter", "year", "fiscal", "once", "event"].map((k) => ({
                  value: k,
                  label: k,
                }))}
              />
              {event ? (
                <label>
                  Term end
                  <input type="date" className={field} name="eventDate" />
                </label>
              ) : (
                <label>
                  Every N cycles
                  <input
                    name="step"
                    required
                    type="number"
                    defaultValue="1"
                    min="1"
                    max="120"
                    className={field}
                  />
                </label>
              )}
              <label>
                Days from {event ? "event" : "period end"}
                <input
                  name="offset"
                  key={String(event)}
                  type="number"
                  defaultValue={event ? -60 : 15}
                  required
                  className={field}
                />
              </label>
              <label>
                Local cutoff
                <input type="time" required name="at" defaultValue="17:00" className={field} />
              </label>
              <label>
                Time zone
                <input name="zone" required defaultValue="Africa/Kigali" className={field} />
              </label>
              {!event && (
                <label>
                  Holidays, comma separated
                  <input name="holidays" placeholder="YYYY-MM-DD" className={field} />
                </label>
              )}
              <FormalitySelect
                label="Registration active"
                name="registration"
                emptyLabel="Unknown"
                options={[
                  { value: "yes", label: "Yes" },
                  { value: "no", label: "No" },
                ]}
              />
              <FormalitySelect label="Owner" name="owner" defaultValue={actor} required options={people} />
              <FormalitySelect label="Backup" name="backup" emptyLabel="Unassigned" options={people} />
              <FormalitySelect
                label="Source document"
                name="source"
                required
                placeholder="Select a version"
                options={(files.isError ? [] : (files.data ?? [])).map((x) => ({
                  value: x.value,
                  label: `${x.label} · v${x.version}`,
                }))}
              />
              {setupError && (
                <p role="alert" className="sm:col-span-3">
                  {setupError}
                </p>
              )}
              <Button type="submit" disabled={!reviewerAvailable}>
                Prepare configuration
              </Button>
            </ValidatedForm>
          </details>
          <div className="grid gap-3 md:grid-cols-2">
            <label>
              Portable JSON for editor or Harness
              <textarea
                className={field + " font-mono"}
                rows={7}
                value={configuration}
                onChange={(e) => {
                  setConfig(e.target.value)
                  setRevert(undefined)
                }}
              />
              <input
                type="file"
                accept=".json,application/json"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    setConfig(await file.text())
                    setBindings("{}")
                    setRevert(undefined)
                  }
                }}
              />
            </label>
            <label>
              Local bindings and facts
              <textarea
                className={field + " font-mono"}
                rows={7}
                value={bindings}
                onChange={(e) => setBindings(e.target.value)}
              />
            </label>
          </div>
          <p className="text-muted-foreground">
            Rebind each source version, calendar and role here. Review decisions and access grants are
            discarded on import.
          </p>
          <Button
            disabled={!configuration || !reviewerAvailable || !pack}
            onClick={() => save.mutate({ draft: { configuration, bindings, reviewer, revert } })}
          >
            Save draft and preview
          </Button>
        </>
      )}
      {save.isError && <p role="alert">{save.error.message}</p>}
      {head && (
        <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
          <h3 className="font-semibold">
            Revision {head.revision} · {head.stage}
          </h3>
          <p className="break-all font-mono text-xs">{head.hash}</p>
          {head.reason && <p>{head.reason}</p>}
          {head.plans.map((plan) => (
            <div key={plan.effective.key} className="space-y-2">
              <h4 className="font-semibold">
                {plan.effective.key} · {plan.effective.due.zone}
              </h4>
              <RuleRevisionChanges rows={rows} head={head} plan={plan} people={people} />
              {plan.blockers.map((b) => (
                <p key={b} role="alert">
                  Review required · {b}
                </p>
              ))}
              {plan.changedOwner && <p>Owner changed</p>}
              {plan.removed.length > 0 && <p>Dates removed from preview · {plan.removed.join(", ")}</p>}
              <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {plan.dates.map((d) => (
                  <li key={d.key}>
                    <details>
                      <summary className="cursor-pointer">
                        {d.end} → {date(d.dueMicros).slice(0, 16).replace("T", " ")} UTC
                      </summary>
                      {d.trace.map((step) => (
                        <p key={step}>{step}</p>
                      ))}
                      <p className="break-all font-mono text-xs">{d.hash}</p>
                    </details>
                  </li>
                ))}
              </ol>
              <details>
                <summary>Effective settings, provenance and local bindings</summary>
                <pre className="max-h-80 overflow-auto">
                  {JSON.stringify(
                    { effective: plan.effective, provenance: plan.provenance, bindings: head.bindings },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <a
              download={head.pack + ".json"}
              href={"data:application/json;charset=utf-8," + encodeURIComponent(portable(head.configuration))}
              className="underline"
            >
              Export template
            </a>
            {head.stage === "draft" && head.reviewer === actor && (
              <Button disabled={blocked} onClick={() => save.mutate({ approve: { hash: head.hash } })}>
                Approve this revision
              </Button>
            )}
            {head.stage === "approved" && head.proposer === actor && (
              <Button onClick={() => save.mutate({ activate: { hash: head.hash } })}>
                Activate reviewed rule
              </Button>
            )}
            {manager && head.stage === "active" && (
              <>
                <Input
                  aria-label="Suspension reason"
                  placeholder="Suspension reason"
                  className="w-56"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <Button
                  variant="outline"
                  disabled={!reason.trim()}
                  onClick={() => save.mutate({ suspend: { reason } })}
                >
                  Suspend generation
                </Button>
              </>
            )}
            {manager &&
              rows
                .filter((r) => r.pack === pack && (r === head || r.stage === "active"))
                .map((r) => (
                  <Button
                    variant="outline"
                    key={r.revision}
                    onClick={() => {
                      setConfig(portable(r.configuration))
                      setBindings(JSON.stringify(r.bindings, null, 2))
                      setReviewer(r.reviewer)
                      setRevert(r === head ? undefined : r.revision)
                    }}
                  >
                    {r === head ? "Edit as new draft" : "Revert to revision " + r.revision}
                  </Button>
                ))}
          </div>
        </div>
      )}
      {page.data.jobs.map((job, i) => (
        <p key={i}>
          {job.ruleKey} · {job.kind} · {job.status} · Last update{" "}
          {job.updatedAt ? new Date(job.updatedAt / 1000).toLocaleString() : "Unknown"}{" "}
          {job.nextMicros < Date.now() * 1000 ? "· Evaluation due" : ""}
        </p>
      ))}
    </fieldset>
  )
}
