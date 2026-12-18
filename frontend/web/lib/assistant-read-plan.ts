import { isHistoryDate } from "@lumiere/erp-shared/history-period"
import { parseAssistantActionId } from "@lumiere/query-hooks/assistant-actions"
import type { GovernedLlmSkillResult } from "@lumiere/query-hooks/hooks/ai-skills"
import { z } from "zod"
import type { AssistantDomainRead } from "./assistant-domain-reads"
import type { AssistantSupportRecordRequest } from "./assistant-support-records"
import { isModuleBackfillRecordId } from "./module-backfill-navigation"

const date = z.string().refine(isHistoryDate)
const label = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => !/[\p{Cc}"]/u.test(v) && !!v.trim())
const selector = z.union([
  z.object({ id: z.string().refine(isModuleBackfillRecordId) }).strict(),
  z.object({ reference: label }).strict(),
])
const missing = z.enum([
  "period",
  "source",
  "label_quotes",
  "farm_date",
  "farm_compare",
  "farm_selectors",
  "record",
])
const estimate = z
  .object({
    agent_id: z.number().int().positive().safe(),
    estimated_units: z.string().regex(/^(0|[1-9]\d{0,19})$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
    prices: z.array(z.string().regex(/^\d{1,20}\.\d{1,20}$/)).length(2),
  })
  .strict()

export const chatReadPlan = z
  .discriminatedUnion("plan", [
    z.object({ plan: z.enum(["record", "semantic", "guide", "follow_up", "unavailable"]) }).strict(),
    z.object({ plan: z.literal("clarify"), missing }).strict(),
    z
      .object({
        plan: z.literal("period_summary"),
        module: z.enum(["sales", "shop_sales"]),
        from: date,
        through: date,
        label: label.optional(),
      })
      .strict(),
    z.object({ plan: z.literal("farm_portfolio"), as_of: date.optional() }).strict(),
    z
      .object({
        plan: z.literal("farm_comparison"),
        selectors: z.array(selector).min(1).max(5),
        as_of: date.optional(),
      })
      .strict(),
    z
      .object({
        plan: z.literal("support_record"),
        target: z.enum(["calendar_event", "workflow_human_task", "document"]),
        id: z.string().refine((v) => !!parseAssistantActionId(v)),
      })
      .strict(),
    z
      .object({
        plan: z.literal("handoff"),
        skill: z.literal("finance_report_review"),
        from: date.optional(),
        through: date.optional(),
        estimate,
      })
      .strict(),
  ])
  .refine(
    (p) =>
      (p.plan !== "period_summary" || p.from <= p.through) && (p.plan !== "handoff" || p.from === p.through),
  )
export type ChatReadPlan = z.infer<typeof chatReadPlan>
export type CashOffer = Extract<ChatReadPlan, { plan: "handoff" }>
export type PlannerInput = {
  query: string
  companyId: number
  locale: string
  module?: string
  agentId?: number
}

export function directRead(plan: ChatReadPlan): {
  domain?: AssistantDomainRead
  support?: AssistantSupportRecordRequest
} {
  switch (plan.plan) {
    case "support_record":
      return { support: { kind: plan.target, id: plan.id } }
    case "period_summary":
      return {
        domain: {
          kind: "sales",
          module: plan.module,
          from: plan.from,
          through: plan.through,
          ...(plan.label && { label: plan.label }),
        },
      }
    case "farm_comparison":
      return { domain: { kind: "farm", selectors: plan.selectors, ...(plan.as_of && { asOf: plan.as_of }) } }
    case "farm_portfolio":
      return { domain: { kind: "farm_portfolio", ...(plan.as_of && { asOf: plan.as_of }) } }
    case "clarify":
      return {
        domain: {
          kind: "clarify",
          message: {
            period: "Which reporting period should I use? Give one month or a start and end date.",
            source: "Do you mean shop sales or customer sales?",
            label_quotes: "Put the exact shop or customer name in double quotes.",
            farm_date: "Give a valid date in YYYY-MM-DD format.",
            farm_compare: "Choose two to five farm batches by ID or quoted reference.",
            farm_selectors: "Give a batch ID or a quoted batch reference.",
            record: "Give the exact record ID.",
          }[plan.missing],
        },
      }
    default:
      return {}
  }
}

export function sameCashOffer(expected: CashOffer, current: ChatReadPlan) {
  return (
    current.plan === "handoff" &&
    expected.through === current.through &&
    expected.estimate.agent_id === current.estimate.agent_id &&
    expected.estimate.currency === current.estimate.currency &&
    expected.estimate.estimated_units === current.estimate.estimated_units &&
    expected.estimate.prices.every((v, i) => v === current.estimate.prices[i])
  )
}

export function cashRunResult(result: GovernedLlmSkillResult, offer: CashOffer) {
  const run = result.run
  if (
    result.decision?.decision?.outcome !== "allow" ||
    !run ||
    run.skill_key !== offer.skill ||
    run.agent_id !== offer.estimate.agent_id ||
    !Number.isSafeInteger(run.run_id) ||
    run.run_id <= 0
  )
    return
  const status = {
    completed: "Completed",
    failed: "Failed",
    agent_settled: "Needs review",
    awaiting_approval: "Waiting for approval",
    budget_parked: "Waiting for budget",
  }[run.status]
  return {
    runId: run.run_id,
    assistantText: [
      `Cash and mobile-money review #${run.run_id} · ${typeof status === "string" ? status : "Completion unconfirmed"}`,
      run.status === "completed" && typeof run.summary === "string" ? run.summary : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  }
}
