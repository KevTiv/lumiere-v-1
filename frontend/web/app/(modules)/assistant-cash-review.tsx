"use client"

import { useState } from "react"
import { Button } from "@lumiere/ui/components/button"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import { apiFetch } from "@/lib/api-fetch"
import type { GovernedLlmSkillInput, GovernedLlmSkillResult } from "@lumiere/query-hooks/hooks/ai-skills"
import {
  cashRunResult,
  sameCashOffer,
  chatReadPlan,
  type CashOffer,
  type PlannerInput,
} from "@/lib/assistant-read-plan"
import { financeReviewInput } from "./ai-harness/finance-review-model"

export type PendingReview = { scope: string; input: PlannerInput; offer: CashOffer }
export type CashConfirmation = { review: PendingReview; date: string; question: string }

export async function planChatRead(input: PlannerInput, signal: AbortSignal) {
  const response = await apiFetch("/api/ai/rag/plan", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw new Error("I couldn’t check this request. No review was started.")
  return chatReadPlan.parse(await response.json())
}

function cashInput(date: string) {
  return financeReviewInput("finance_report_review", {
    date,
    reportKey: "cash_mobile_money_v1",
    timezone: "UTC",
    baselineDate: "",
    recordId: "",
    recordKind: "",
    query: "",
  })
}

export async function confirmCashReview(
  { review, date }: CashConfirmation,
  signal: AbortSignal,
  isCurrent: () => boolean,
  dispatch: (input: GovernedLlmSkillInput) => Promise<GovernedLlmSkillResult>,
): Promise<{ content: string; runId?: number }> {
  const inputs = cashInput(date)
  if (!inputs || signal.aborted || !isCurrent()) throw new Error("Request a new review in this conversation.")
  const current = await planChatRead(review.input, signal)
  if (signal.aborted || !isCurrent() || !sameCashOffer(review.offer, current)) {
    return { content: "The estimate or access changed. Request a new review to confirm the current terms." }
  }
  // The prompt and page context are never sent as finance skill inputs. A lost
  // response can follow a charge, so leave a single unconfirmed attempt.
  const result = await dispatch({
    companyId: review.input.companyId,
    agentId: review.offer.estimate.agent_id,
    inputs,
  })
    .then((reply) => cashRunResult(reply, review.offer))
    .catch(() => undefined)
  return result
    ? { content: result.assistantText, runId: result.runId }
    : { content: "I couldn’t confirm the outcome. Check run history before starting another review." }
}

export function AssistantCashReview({
  review,
  onConfirm,
  onCancel,
}: {
  review: PendingReview
  onConfirm: (confirmation: CashConfirmation) => void
  onCancel: () => void
}) {
  const [date, setDate] = useState(review.offer.through ?? "")
  const { estimated_units, currency, agent_id } = review.offer.estimate
  return (
    <section aria-label="Review cash and mobile money" className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <strong>Cash and mobile money · Agent #{agent_id}</strong>
      <label className="block" htmlFor="chat-cash-date">
        As of (UTC)
      </label>
      <DatePicker id="chat-cash-date" value={date} onChange={setDate} timeZone="UTC" />
      <p>
        Estimated {estimated_units} {currency} budget units for one generation and one review at full context.
        Retries may cost more.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!cashInput(date)}
          onClick={() =>
            onConfirm({
              review,
              date,
              question: `Run the cash and mobile-money review as of ${date} UTC with agent #${agent_id}.`,
            })
          }
        >
          Confirm review
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  )
}
