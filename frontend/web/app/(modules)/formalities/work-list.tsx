"use client"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { personIdentity } from "@/lib/authorized-people"
import { read } from "./use-register"
import { href, openWork } from "./work"
import type { Register } from "./register"

export function useFormalWork() {
  const session = useErpSession()
  const actor = personIdentity(session.identity)
  const { currentUser, permissionsReady, roles, policies } = useRBAC()
  const company = session.activeCompanyId
  const org = session.organizationId
  const enabled = Boolean(
    org &&
    company &&
    actor &&
    session.activeCompanyReady &&
    session.companyIds?.includes(company) &&
    permissionsReady &&
    personIdentity(currentUser?.id) === actor,
  )
  const query = useQuery({
    queryKey: ["formalities", org, company, actor, "work", roles, policies],
    enabled,
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
    queryFn: ({ signal }) =>
      read<Register>(`/api/query/formalities?organizationId=${org}&companyId=${company}`, signal),
  })
  return {
    actor: actor ?? "",
    company: company ?? 0,
    rows: enabled && !query.isError && query.data?.actor === actor ? (query.data?.data ?? []) : [],
  }
}

const titles = {
  tasks: "My duties",
  approvals: "Proof awaiting my review",
  overview: "Daily briefing · Open duties",
  accounting: "Formalities and deadlines",
}
export function FormalWork({ view }: { view: keyof typeof titles }) {
  const { actor, company, rows } = useFormalWork()
  const items = openWork(rows, actor, view)
  if (!items.length) return null
  return (
    <section aria-label={titles[view]} className="mb-(--section-gap) rounded-(--panel-radius) border bg-card px-4 py-3 text-sm">
      <details open={view === "approvals" || view === "tasks"}>
        <summary className="cursor-pointer font-medium">
          {titles[view]} · {items.length}
        </summary>
        <ul className="mt-2 max-h-52 divide-y overflow-auto">
          {items.map((duty) => (
            <li key={duty.id}>
              <Link
                className="flex flex-wrap items-baseline justify-between gap-2 py-2 hover:underline"
                href={href(duty.id, company)}
              >
                <span>
                  {duty.title}
                  {duty.schedule?.escalated ? " · Escalated" : ""}
                  {duty.schedule && duty.schedule.inbox > 0 && (
                    <span className="ml-2 rounded-md bg-muted px-2 py-1 text-xs">
                      {duty.schedule.inbox === 1 ? "1 reminder" : duty.schedule.inbox + " reminders"}
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground">
                  {duty.state === "InReview" ? "In review · " : ""}
                  {duty.schedule && <>Target {new Date(duty.schedule.target / 1000).toLocaleString()} · </>}
                  Due {new Date(Number(duty.dueMicros) / 1000).toLocaleString()}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
