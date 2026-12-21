import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import type { GovernedLlmSkillResult } from "@lumiere/query-hooks/hooks/ai-skills"
import { parseAssistantDomainRead } from "./assistant-domain-reads"
import { parseAssistantSupportRecord } from "./assistant-support-records"
import { plannerScope } from "./chat-planner-scope"
import { chatReadPlan, directRead, cashRunResult, sameCashOffer, type CashOffer } from "./assistant-read-plan"

test("planner enrollment uses exact organization/company pairs, without wildcard or coercion", () => {
  assert.deepEqual(plannerScope(7, "7:4, 7:4,7:42, 8:9, 7:*,7:0,7:05,7:2:3,07:8,7:9007199254740993"), {
    organizationId: 7,
    companyIds: [4, 42],
  })
  assert.deepEqual(plannerScope(7, "").companyIds, [])
})

test("shared Rust planner cases match existing English support, sales and farm reads", () => {
  const cases: [string, unknown][] = JSON.parse(
    readFileSync(new URL("../../../ai-gateway/src/harness/chat_read_parity.json", import.meta.url), "utf8"),
  )
  for (const [question, raw] of cases) {
    const plan = chatReadPlan.parse(raw)
    const { support, domain } = directRead(plan)
    assert.deepEqual(support, parseAssistantSupportRecord(question), question)
    const expected = parseAssistantDomainRead(question, { farmEnabled: true })
    if (expected?.kind === "clarify") assert.equal(domain?.kind, "clarify", question)
    else assert.deepEqual(domain, expected && JSON.parse(JSON.stringify(expected)), question)
  }
})

const quote: CashOffer = {
  plan: "handoff",
  skill: "finance_report_review",
  from: "2024-02-29",
  through: "2024-02-29",
  estimate: { agent_id: 7, estimated_units: "9007199254740993", currency: "USD", prices: ["2.1", "3.4"] },
}

test("invalid or unbounded selectors and non-catalog handoffs never reach an owner", () => {
  assert.deepEqual(chatReadPlan.parse(quote), quote)
  for (const plan of [
    { plan: "record", id: "42" },
    { plan: "support_record", target: "document", id: 10 },
    { plan: "support_record", target: "document", id: "18446744073709551616" },
    { plan: "farm_comparison", selectors: [{ id: "1", reference: "other" }] },
    { plan: "farm_comparison", selectors: Array(6).fill({ id: "42" }) },
    { plan: "period_summary", module: "sales", from: "2024-02-29", through: "2024-02-10" },
    { ...quote, skill: "create_payment" },
    { ...quote, through: "2024-03-01" },
    { ...quote, inputs: { query: "unexpected" } },
    { ...quote, estimate: { ...quote.estimate, estimated_units: -1 } },
  ])
    assert.equal(chatReadPlan.safeParse(plan).success, false)
})

test("permission loss, agent changes and a new price version all invalidate confirmation", () => {
  assert.ok(sameCashOffer(quote, chatReadPlan.parse(quote)))
  assert.equal(sameCashOffer(quote, { plan: "unavailable" }), false)
  for (const delta of [
    { agent_id: 8 },
    { currency: "RWF" },
    { prices: ["2.2", "3.4"] },
    { estimated_units: "1" },
  ]) {
    assert.equal(sameCashOffer(quote, { ...quote, estimate: { ...quote.estimate, ...delta } }), false)
  }
})

test("only the confirmed skill and agent can link a run, only completion displays its summary", () => {
  const reply = (status: string, changes = {}, outcome = "allow") =>
    cashRunResult(
      {
        decision: { decision: { outcome } },
        run: {
          status,
          agent_id: 7,
          run_id: 42,
          skill_key: quote.skill,
          summary: "Verified summary",
          ...changes,
        },
      } as GovernedLlmSkillResult,
      quote,
    )
  assert.equal(reply("completed")?.runId, 42)
  assert.match(reply("completed")!.assistantText, /Verified summary/)
  for (const status of ["budget_parked", "awaiting_approval", "failed", "agent_settled", "unknown"]) {
    assert.doesNotMatch(reply(status)!.assistantText, /Verified summary|Completed/)
  }
  assert.equal(reply("completed", {}, "deny"), undefined)
  for (const changes of [
    { agent_id: 8 },
    { skill_key: "report_analysis" },
    { run_id: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(reply("completed", changes), undefined)
  }
})
