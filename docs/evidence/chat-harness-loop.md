# Chat routing and execution coverage

The entry points below distinguish code that a signed-in chat can reach from
standalone test coverage. No live tenant, provider call or deployment is needed
for the checks here.

| Stage | What is connected | Where to check |
| --- | --- | --- |
| Interpret | The opt-in planner uses validated English, French, Kinyarwanda, Swahili and Brazilian Portuguese lexicons. Unknown questions keep the existing retrieval path. | `ai-gateway/src/harness/{lexicon,read_plan,localized_record}.rs` |
| Read | Exact record lookups go through fresh authorization in RAG. Sales summaries, farm metrics, calendars, tasks and document metadata use the existing scoped web readers. Ambiguity asks for a more specific reference. | `ai-gateway/src/routes/rag.rs`, `frontend/web/lib/assistant-{domain-reads,support-records}.ts` |
| Offer | The web server derives `start_skill_run` from the session. For an explicit cash review the gateway checks actor skill access, agent scope, model policy, prices and budget. This step does no generation or reservation. | `frontend/web/app/api/ai/rag/plan/route.ts`, `ai-gateway/src/orchestrator/chat_estimate.rs` |
| Confirm | The user can change the UTC reporting date or cancel. Confirmation repeats the preview and checks scope, agent, price versions, units and currency. Only the typed report key, date, time zone and selected agent enter the existing finance route. | `frontend/web/app/(modules)/assistant-cash-review.tsx` |
| Execute | The admitted skill runner resolves grants and policy, bounds execution and checks each provider attempt. Cash review reads the finance data, verifies the result and generates a summary. Report analysis also has a decision and conditional reasoning step. Ordinary RAG uses a generation graph. | `ai-gateway/src/orchestrator/{run,governed_program,governed_programs,intelligence_router,spend_admission}.rs` |
| Return | Conversation history retains the run ID for inspection. Only completed, matching runs show summary text. Approval, budget and review waits stay distinct. An unknown transport outcome prompts inspection and has no automatic retry. | `frontend/web/app/(modules)/modules-shell.tsx`, `frontend/web/lib/assistant-read-plan.ts` |

## Pilot and rollback

Deploy the gateway before enabling any web company. The web server accepts
comma-separated organization and company ID pairs in
`LUMIERE_CHAT_READ_PLANNER_COMPANIES`, for example `7:12,7:42`. The default is
empty. Removing the pairs and reloading the session restores the previous path.
The flag grants no permissions and provisions no skills, models or budgets.

Try `Total Shop Sales for "East" in February 2024`, `Montre la facture #42`
or `Review cash report as of 2024-02-29` in a fresh managed chat. The last
question offers a point-in-time cash and mobile-money report. The estimate
assumes one full-context generation and one review. Retries and actual usage
can change the final charge. A missing price or variable fallback route
suppresses the offer. Confirm only in a company authorized for paid runs.

## Evidence and remaining work

- The gateway unit suite checks at least 40 constructed routing cases per locale.
  The web and gateway tests share 19 English examples in
  `ai-gateway/src/harness/chat_read_parity.json`. This measures fixture parity.
  Independent language evaluation and native review of Kinyarwanda and Swahili
  remain open. The existing readers and confirmation text use English.
- The browser case in `frontend/web/tests/harness-inspector-ui.spec.ts` uses
  synthetic HTTP responses. Signed-in provider, spend settlement and persisted
  evidence still need a live rehearsal.
- AIH-32 still needs permission-filtered candidate buttons for ambiguous names
  and retirement of the legacy web parsers after wider parity. AIH-34 covers
  one finance skill. Additional report types need their own validated inputs,
  estimates and durable decision references.
- The runtime uses registered decision graphs. `agent_loop.rs` defines interfaces.
  The standalone `run_proposal_loop` in `proposal_loop.rs` has test callers only.
  General multi-step chat still needs an admitted graph, bounded capability
  inventory, durable approval and resume handling, and end-to-end verification
  that denied, repeated or unverified proposals cannot be published.
  `work_program.rs` also keeps production admission disabled.
