"use client"

import { RuleEditor } from "./rule-editor"
import { CaseActions } from "./case-actions"
import Link from "next/link"
import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Button } from "@lumiere/ui/components/button"
import { Empty, EmptyHeader, EmptyTitle } from "@lumiere/ui/components/empty"
import { Input } from "@lumiere/ui/components/input"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { FormalitySelect } from "./formality-select"
import { useAuthorizedPeople } from "@/lib/use-authorized-people"
import { personIdentity } from "@/lib/authorized-people"
import { paymentFileChoices } from "@/lib/payment-review"
import { apiFetch } from "@/lib/api-fetch"
import {
  asId,
  assignment,
  localTime,
  matches,
  newDuty,
  views,
  type Candidate,
  type Duty,
  type View,
} from "./register"
import { read, useRegister, type Scope } from "./use-register"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const card = "space-y-4 rounded-lg border bg-card p-5"
const muted = "text-sm text-muted-foreground"
const short = (actor: string) => actor.slice(0, 10) + "…"

export default function FormalitiesPage() {
  const { t } = useTranslation()
  const session = useErpSession()
  const actor = personIdentity(session.identity)
  const { currentUser, permissionsReady, roles, policies } = useRBAC()
  const org = session.organizationId
  const company = session.activeCompanyId
  if (!session.activeCompanyReady || !permissionsReady) {
    return <PageSkeleton kind="workspace" aria-label="Loading formalities…" />
  }
  if (
    !actor ||
    !org ||
    !company ||
    personIdentity(currentUser?.id) !== actor ||
    !session.companyIds?.includes(company)
  ) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title={t("formalities.title")} />
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Select an active company to open the formalities register.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    )
  }
  return (
    <Register
      key={JSON.stringify([org, company, actor, roles, policies])}
      org={org}
      company={company}
      actor={actor}
    />
  )
}

function AssignmentFields({
  duty,
  actor,
  people,
}: {
  duty?: Duty
  actor: string
  people: ReturnType<typeof useAuthorizedPeople>
}) {
  // The directory temporarily clears its options while rechecking permissions.
  // Keep the selected IDs so a rejected or interrupted save can be retried.
  const [selected, setSelected] = useState({
    owner: duty?.owner ?? actor,
    reviewer: duty?.reviewer ?? "",
  })
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {(["owner", "reviewer"] as const).map((role) => (
        <FormalitySelect
          key={role}
          label={role === "owner" ? "Preparer" : "Independent reviewer"}
          placeholder="Select a person"
          required
          name={role}
          value={selected[role]}
          onValueChange={(value) => setSelected((previous) => ({ ...previous, [role]: value }))}
          options={people.options.filter((p) => role === "owner" || p.value !== (duty?.createdBy ?? actor))}
        />
      ))}
      {people.status !== "ready" && <p className={muted}>Waiting for access to the people directory.</p>}
    </div>
  )
}

function Register(scope: Scope) {
  const { t } = useTranslation()
  const { org, company, actor } = scope
  const [id, select] = useState<string | null>(() => {
    if (typeof window === "undefined") return null
    const params = new URLSearchParams(window.location.search)
    return params.get("companyId") === String(company) ? params.get("occurrence") : null
  })
  const [adding, setAdding] = useState(false)
  const [view, setView] = useState<View>("All")
  const [term, setTerm] = useState("")
  const [message, notify] = useState("")
  const [kind, setKind] = useState("Registration")
  const [taxId, setTaxId] = useState("")
  const { page, now, error, refresh, selected, detail, change, path } = useRegister(scope, id)
  const people = useAuthorizedPeople(org)
  const names = new Map(people.options.map((p) => [p.value, p.label]))
  const name = (value: string) => names.get(value) ?? (value === actor ? "You" : short(value))
  const duty = selected && !detail.isError ? detail.data : undefined
  const { checkPermission } = useRBAC()
  const tax = useQuery({
    queryKey: ["formalities", org, company, actor, "preview"],
    enabled: adding && kind === "Tax" && page?.canCreate === true,
    queryFn: ({ signal }) => read<{ data: Candidate[] }>(path + "&workView=tax-preview", signal),
    retry: false,
    gcTime: 0,
  })
  const source = !tax.isError && !tax.isFetching ? tax.data?.data.find((row) => row.id === taxId) : undefined
  const files = useQuery({
    queryKey: ["formalities", org, company, actor, "files", duty?.id, duty?.revision],
    enabled:
      duty?.state === "Open" &&
      ((duty.owner === actor && page?.canWrite === true) || page?.canManage === true),
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const result = await read<{ data: { id: string; currentVersionId: string }[] }>(
        `/api/query/documents?organizationId=${org}&companyId=${company}`,
        signal,
      )
      return paymentFileChoices(result.data, org, BigInt(company)).map((choice) => ({
        ...choice,
        version: String(result.data.find((r) => String(r.id) === choice.value)?.currentVersionId),
      }))
    },
  })
  if (error)
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title={t("formalities.title")} />
        <ModuleDataNotice
          state={{
            status: "error",
            message: "Register unavailable. Check your company and access.",
            onRetry: refresh,
          }}
        />
      </div>
    )
  if (!page) return <PageSkeleton kind="workspace" aria-label="Loading formalities…" />
  const visible = page.data
    .filter(
      (row) => matches(row, view, actor, now) && row.title.toLowerCase().includes(term.trim().toLowerCase()),
    )
    .sort((a, b) => Number(a.dueMicros) - Number(b.dueMicros))
  const choose = (next: string | null) => {
    select(next)
    setAdding(next == null)
    setKind("Registration")
    setTaxId("")
    notify("")
  }
  async function submit(action: object, record?: Duty) {
    notify("")
    try {
      const outcome = await change.mutateAsync({ action, duty: record })
      choose(outcome.id)
      notify(`Saved revision ${outcome.revision} · ${outcome.state}`)
    } catch (e) {
      notify(e instanceof Error ? e.message : "The change could not be saved.")
    }
  }
  async function form(event: FormEvent<HTMLFormElement>, op: string) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const value = (key: string) => String(values.get(key) ?? "").trim()
    try {
      if (op === "Create" || op === "Assign") {
        const [owner, reviewer] = await people.validateSelection([value("owner"), value("reviewer")])
        const assigned = assignment(owner!, reviewer!, duty?.createdBy ?? actor)
        if (op === "Assign") await submit({ action: { Assign: assigned } }, duty)
        else
          await submit(
            newDuty(kind, value("title"), assigned, value("cutoff"), source, values.has("confirm")),
          )
      } else if (op === "Attach") {
        const file = files.data?.find((f) => f.value === value("file"))
        if (!file || files.isError) throw new Error("Choose a current document version.")
        await submit(
          { action: { Attach: { document_id: asId(file.value), version_id: asId(file.version) } } },
          duty,
        )
      } else {
        const reason = value("reason")
        const decision = value("decision")
        const allowed = duty?.state === "Open" ? ["Waive", "Cancel"] : ["Correct"]
        if (!duty || !allowed.includes(decision)) throw new Error("Select a decision for this duty.")
        if (!reason) throw new Error("Provide a reason for this decision.")
        await submit({ action: { [decision]: { reason } } }, duty)
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : "Check the selected values.")
    }
  }
  async function download(record: Duty) {
    const file = record.proof
    if (!file) return
    try {
      const url = `/api/documents/formality-review?organizationId=${org}&companyId=${company}&occurrenceId=${record.id}&revision=${record.revision}&versionId=${file.versionId}`
      const response = await apiFetch(url, { cache: "no-store" })
      if (!response.ok) throw new Error()
      const a = document.createElement("a")
      a.href = URL.createObjectURL(await response.blob())
      a.download = file.fileName
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    } catch {
      notify("This version is no longer available. Reload the duty before reviewing it.")
      refresh()
    }
  }
  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title={t("formalities.title")}
        description={`Company ${company} · ${page.actionableCount} ready for your action`}
        primaryAction={
          page.canCreate ? (
            <Button size="sm" disabled={change.isPending} onClick={() => choose(null)}>
              New duty
            </Button>
          ) : undefined
        }
        secondaryAction={
          <Button variant="outline" size="sm" onClick={refresh}>
            Refresh
          </Button>
        }
      />
      {(page.canManage || page.canWrite) && <RuleEditor scope={scope} people={people.options} path={path} />}
      <div className="flex flex-wrap gap-1" aria-label="Register views">
        {views.map((v) => (
          <Button
            key={v}
            size="sm"
            aria-pressed={view === v}
            variant={view === v ? "secondary" : "ghost"}
            onClick={() => setView(v)}
          >
            {v}
          </Button>
        ))}
      </div>
      {message && (
        <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm">
          {message}
        </p>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <section className={card}>
          <Input
            aria-label="Search duties"
            placeholder="Search duties"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          {view === "Due" && <p className={muted}>Due in the next seven days, including today.</p>}
          {view === "Blocked" && (
            <p className={muted}>Open duties waiting for another participant or permission.</p>
          )}
          {!visible.length && <p className={muted}>No duties in this view.</p>}
          <ul className="divide-y">
            {visible.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  disabled={change.isPending}
                  aria-pressed={id === r.id}
                  onClick={() => choose(r.id)}
                  className="flex w-full flex-wrap justify-between gap-2 rounded px-(--panel-padding) py-(--item-padding) text-left hover:bg-muted aria-pressed:bg-muted"
                >
                  <span className="min-w-0 break-words">
                    <strong>{r.title}</strong>
                    <span className="block text-xs text-muted-foreground">
                      {r.kind} · {name(r.owner)}
                    </span>
                  </span>
                  <span className="text-sm">
                    {r.next === "Closed" ? r.state : r.next}
                    <span
                      className={
                        matches(r, "Overdue", actor, now)
                          ? "block text-xs text-destructive"
                          : "block text-xs text-muted-foreground"
                      }
                    >
                      {localTime(r.dueMicros)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <fieldset className={card + " min-w-0 text-sm"} disabled={change.isPending}>
          {adding && page.canCreate ? (
            <ValidatedForm className="space-y-4" onSubmit={(e) => form(e, "Create")}>
              <h2 className="text-base font-semibold">Register a duty</h2>
              <FormalitySelect
                label="Type"
                value={kind}
                onValueChange={(value) => {
                  setKind(value)
                  setTaxId("")
                }}
                options={[
                  ...["Registration", "Permit", "Insurance", "Other"].map((k) => ({ value: k, label: k })),
                  ...(checkPermission("tax_deadline", "write").allowed
                    ? [{ value: "Tax", label: "Import an Accounting deadline" }]
                    : []),
                ]}
              />
              {kind === "Tax" && (
                <FormalitySelect
                  label="Standalone deadline"
                  placeholder={tax.isError ? "Unable to load deadlines" : "Select a deadline"}
                  required
                  value={taxId}
                  onValueChange={setTaxId}
                  options={(tax.isError ? [] : (tax.data?.data ?? [])).map((t) => ({
                    value: t.id,
                    label: `#${t.id} · ${t.title} · ${localTime(t.due)}`,
                  }))}
                />
              )}
              <label className="block" key={source?.id ?? "new"}>
                Title
                <Input className="mt-1" required maxLength={240} name="title" defaultValue={source?.title} />
              </label>
              {kind !== "Tax" ? (
                <label className="block">
                  Local cutoff ({Intl.DateTimeFormat().resolvedOptions().timeZone})
                  <Input type="datetime-local" className="mt-1" required name="cutoff" />
                </label>
              ) : (
                source && (
                  <label key={source.updated + source.id} className="block rounded border px-(--panel-padding) py-(--item-padding)">
                    <input type="checkbox" required name="confirm" /> Link #{source.id} · {source.status} ·{" "}
                    {localTime(source.due)}. {source.periodWarning && `${source.periodWarning}. `}
                    {source.reopen && "Reopen this outcome and require new proof."} Cancelling the duty
                    restores the previous deadline.
                  </label>
                )
              )}
              <AssignmentFields actor={actor} people={people} duty={duty} />
              <Button type="submit" disabled={people.status !== "ready" || (kind === "Tax" && !source)}>
                Register duty
              </Button>
            </ValidatedForm>
          ) : !duty ? (
            <p className={muted}>
              {detail.isError
                ? "The selected revision is unavailable. Refresh to try again."
                : selected
                  ? "Loading duty…"
                  : "Select a duty to see its proof and history."}
            </p>
          ) : (
            <section key={duty.id + ":" + duty.revision} className="space-y-4">
              <div>
                <p className={muted}>
                  {duty.kind} · Revision {duty.revision} · {duty.state}
                </p>
                <h2 className="break-words text-base font-semibold">{duty.title}</h2>
                <p>{localTime(duty.dueMicros)}</p>
              </div>
              <p>
                Preparer · {name(duty.owner)}
                <br />
                Reviewer · {name(duty.reviewer)}
              </p>
              {duty.deadlineId ? (
                <Link
                  className="text-primary underline"
                  href={`/accounting?tab=tax-deadlines&recordId=${duty.deadlineId}`}
                >
                  Accounting deadline #{duty.deadlineId}
                </Link>
              ) : duty.schedule ? (
                <p>
                  Scheduled duty · Legal cutoff {new Date(Number(duty.dueMicros) / 1000).toLocaleString()}
                </p>
              ) : (
                <p>Manually registered by {name(duty.createdBy)}</p>
              )}
              <CaseActions
                key={duty.id + "-" + duty.revision}
                duty={duty}
                actor={actor}
                files={files.isError ? undefined : files.data}
                manage={page.canManage}
                write={page.canWrite}
                submit={submit}
              />
              {duty.proof && (
                <div>
                  <Button variant="outline" onClick={() => download(duty)}>
                    Download proof · v{duty.proof.versionId}
                  </Button>
                  <p className="break-all text-xs text-muted-foreground">
                    {duty.proof.fileName} · SHA-256 {duty.proof.checksum}
                  </p>
                </div>
              )}
              {duty.state === "Open" && duty.owner === actor && page.canWrite && (
                <>
                  <ValidatedForm className="space-y-2" onSubmit={(e) => form(e, "Attach")}>
                    <FormalitySelect
                      label="Current company document"
                      placeholder="Choose your file"
                      required
                      name="file"
                      options={files.isError ? [] : (files.data ?? [])}
                    />
                    <div className="flex items-center gap-3">
                      <Button type="submit" variant="outline" disabled={files.isError || !files.data?.length}>
                        {duty.hasProof ? "Replace proof" : "Attach proof"}
                      </Button>
                      <Link href="/documents" className="text-primary underline">
                        Open Documents
                      </Link>
                    </div>
                  </ValidatedForm>
                  {duty.hasProof && (
                    <Button onClick={() => submit({ action: "RequestReview" }, duty)}>Request review</Button>
                  )}
                </>
              )}
              {duty.state === "InReview" && duty.reviewer === actor && duty.proof && page.canWrite && (
                <Button onClick={() => submit({ action: "Verify" }, duty)}>Verify reviewed proof</Button>
              )}
              {page.canManage && duty.state === "Open" && (
                <details>
                  <summary className="cursor-pointer">Change assignment</summary>
                  <ValidatedForm className="mt-3 space-y-3" onSubmit={(e) => form(e, "Assign")}>
                    <AssignmentFields actor={actor} people={people} duty={duty} />
                    <Button type="submit" variant="outline">
                      Reassign and clear proof
                    </Button>
                  </ValidatedForm>
                </details>
              )}
              {page.canManage && !(duty.state === "Cancelled" && duty.deadlineId) && (
                <details>
                  <summary className="cursor-pointer">Manage outcome</summary>
                  <ValidatedForm className="mt-2 space-y-2" onSubmit={(e) => form(e, "Decision")}>
                    <FormalitySelect
                      label="Decision"
                      placeholder="Select a decision"
                      name="decision"
                      required
                      options={
                        duty.state === "Open"
                          ? [
                              { value: "Waive", label: "Waive duty" },
                              {
                                value: "Cancel",
                                label: duty.deadlineId ? "Cancel and reverse import" : "Cancel duty",
                              },
                            ]
                          : [{ value: "Correct", label: "Reopen for correction and require fresh proof" }]
                      }
                    />
                    <Input
                      name="reason"
                      placeholder="Reason"
                      aria-label="Decision reason"
                      maxLength={500}
                      required
                    />
                    <Button type="submit" variant="outline">
                      Record decision
                    </Button>
                  </ValidatedForm>
                </details>
              )}
              <h3 className="border-t pt-4 font-semibold">History</h3>
              <ol className="space-y-3">
                {duty.history?.map((h) => (
                  <li key={h.revision}>
                    {h.revision}. {h.action} · {name(h.actor)}
                    <p className={muted}>{localTime(h.atMicros)}</p>
                    {h.reason && <p className="break-words">{h.reason}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </fieldset>
      </div>
    </div>
  )
}
