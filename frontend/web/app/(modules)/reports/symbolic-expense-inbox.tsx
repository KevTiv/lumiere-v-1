"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { Button } from "@lumiere/ui/components/button"
import { downloadPrivatePdf } from "./symbolic-expense-download"
import { postPrivateExpense } from "./symbolic-expense-http"
import { reviewRequest, type ReviewPeriod, type ReviewScope } from "./symbolic-expense-model"
import { readOffer, type ExpenseProposal, type ProposalInbox, type RunOffer } from "./symbolic-expense-proposals"

const labels = {
  posting: "Posting evidence",
  count_and_total: "Expense count and total",
  receipts: "Missing receipts",
}

type Selection =
  | { kind: "review" | "declining" | "preparing" | "decline"; proposal: ExpenseProposal }
  | { kind: "ready" | "confirming" | "uncertain"; proposal: ExpenseProposal; offer: RunOffer }

type Props = {
  scope: ReviewScope
  period: ReviewPeriod
  companyName: string
  inbox: ProposalInbox
  onFinish: (kind: "saved" | "declined" | "stale" | "denied", id?: string) => void
}

// The form unmounts this inbox on a period, session or company change and
// when the page becomes hidden. A confirmation never follows a new selection.
export function ExpenseProposalInbox({ scope, period, companyName, inbox, onFinish }: Props) {
  const [selected, setSelected] = useState<Selection | null>(null)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])

  async function submit(action: "prepare" | "decline" | "confirm") {
    const request = reviewRequest(scope, period)
    if (!selected || !request || active.current) return
    const { proposal } = selected
    const reference = { proposalId: proposal.proposalId, designDigest: proposal.designDigest }
    let body: object
    if (action === "confirm") {
      if (!inbox.canRun || (selected.kind !== "ready" && selected.kind !== "uncertain")) return
      body = { companyId: scope.companyId, requestId: selected.offer.requestId, nonce: selected.offer.nonce }
      setSelected({ ...selected, kind: "confirming" })
    } else if (action === "prepare") {
      if (!inbox.canRun || selected.kind !== "review") return
      body = { ...request, ...reference }
      setSelected({ kind: "preparing", proposal })
    } else {
      if (proposal.status !== "pending" || selected.kind !== "decline") return
      body = { companyId: scope.companyId, ...reference }
      setSelected({ kind: "declining", proposal })
    }

    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    try {
      const response = await postPrivateExpense(scope, `proposals/${action}`, body, signal)
      signal.throwIfAborted()
      if (response.status === 401 || response.status === 403) return onFinish("denied")
      if (response.status >= 400 && response.status < 500) return onFinish("stale")
      if (!response.ok) throw new Error("Request unavailable")

      if (action === "decline" && response.status === 204) return onFinish("declined")
      if (action === "prepare" && response.headers.get("content-type")?.split(";")[0] === "application/json") {
        const offer = readOffer(await response.json())
        signal.throwIfAborted()
        if (!offer) return onFinish("stale")
        setSelected({ kind: "ready", proposal, offer })
        return
      }
      if (action === "confirm") {
        const id = await downloadPrivatePdf(response, signal)
        if (!signal.aborted) onFinish("saved", id)
        return
      }
      onFinish("stale")
    } catch {
      if (signal.aborted) return
      // Only a deliberate retry can reuse the same request ID and nonce.
      // Never prepare a second run to recover an uncertain one.
      if (action === "confirm" && "offer" in selected) setSelected({ ...selected, kind: "uncertain" })
      else onFinish("stale")
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return (
    <section aria-label="Proposed layouts" className="space-y-3 border-t pt-4 text-sm">
      <h4 className="font-semibold">Proposed layouts</h4>
      {!inbox.canRun && <p role="status">Runs are disabled for this company. You can still review or decline pending layouts.</p>}
      {!selected ? (
        <>
          {inbox.proposals.length === 0 && <p role="status">No layouts to review for this company.</p>}
          <ul className="space-y-2">
            {inbox.proposals.map((proposal, index) => (
              <li key={proposal.proposalId} className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding)">
                <div className="min-w-0">
                  <p className="font-medium">Layout {index + 1} · {proposal.status === "accepted" ? "Accepted" : "Pending review"}</p>
                  <p className="break-all text-muted-foreground">Client ID <bdi>{proposal.clientId}</bdi></p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => setSelected({ kind: "review", proposal })}>
                  Review layout {index + 1}
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p className="break-all">Client ID <bdi>{selected.proposal.clientId}</bdi></p>
          <ol className="list-decimal space-y-1 pl-5">
            {selected.proposal.blocks.map(block => <li key={block}>{labels[block]}</li>)}
          </ol>
          <p className="font-medium">{companyName} · {period.month} · {period.timezone}</p>
          {selected.kind === "review" && (
            <>
              <p>These sections contain no expense values. Accepting a layout prepares a private run for your review. Only your final confirmation reads the records.</p>
              <div className="flex flex-wrap gap-2">
                {inbox.canRun && (
                  <Button type="button" onClick={() => void submit("prepare")}>
                    {selected.proposal.status === "pending" ? "Accept and review run" : "Review run"}
                  </Button>
                )}
                {selected.proposal.status === "pending" && <Button type="button" variant="outline" onClick={() => setSelected({ ...selected, kind: "decline" })}>Decline layout</Button>}
                <Button type="button" variant="ghost" onClick={() => setSelected(null)}>Back to layouts</Button>
              </div>
            </>
          )}
          {selected.kind === "decline" && (
            <>
              <p>Remove this proposal from the inbox without running a report?</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="destructive" onClick={() => void submit("decline")}>Confirm decline</Button>
                <Button type="button" variant="ghost" onClick={() => setSelected({ kind: "review", proposal: selected.proposal })}>Cancel</Button>
              </div>
            </>
          )}
          {selected.kind === "ready" && (
            <>
              <p role="status">Ready for your confirmation. Lumière will read this company’s records, save a private PDF and download it. The proposing client receives no results.</p>
              <Button type="button" onClick={() => void submit("confirm")}>Confirm run and save PDF</Button>
            </>
          )}
          {selected.kind === "uncertain" && (
            <>
              <p role="alert">The download could not be verified. Check report history or recover this same request. Changing the period or leaving this view clears the recovery option.</p>
              <Button type="button" onClick={() => void submit("confirm")}>Recover same request</Button>
            </>
          )}
          {selected.kind === "preparing" && <p role="status">Checking the layout and your access…</p>}
          {selected.kind === "declining" && <p role="status">Declining the layout…</p>}
          {selected.kind === "confirming" && <p role="status">Checking access and preparing your PDF…</p>}
        </>
      )}
    </section>
  )
}
