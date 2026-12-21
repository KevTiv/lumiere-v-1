# TanStack AI in managed chat

**Decision on 21 December 2026** · [Main at b17b3c2b](https://github.com/KevTiv/lumiere-v-1/commit/b17b3c2b08d24b1f8469bddaa4440e207e3e2a41) compared with this working tree.

Use TanStack AI for all managed chat requests. This supersedes the earlier document pilot, which saved 11 production lines and left the SDK disabled by default. The integrated version removes 87 net production lines and costs 80.4 KiB of compressed JavaScript in the offline panel benchmark.

## What moved

- **TAI-01** pinned `@tanstack/ai@1.15.0` and `@tanstack/ai-react@1.5.0`. The lockfile resolves `@tanstack/ai-client@1.6.0`. A [synthetic document fixture](../../frontend/web/tests/fixtures/assistant-document.json) supplies identical answer text and citations for both paths.
- **TAI-02** moved request delivery into the [SDK fetcher](../../frontend/web/lib/assistant-ag-client.ts). It sends the question and permitted references only. The [Next.js proxy](../../frontend/web/app/api/ai/rag/proxy.ts) authenticates and prepares the scoped request, dispatches once to Rust at `/v1/rag` and uses TanStack to encode AG-UI events. Explicit records and spreadsheet selections still use the JSON endpoint and feed the same verified events to the SDK.
- **TAI-03** uses [React useChat](../../frontend/web/lib/use-assistant-chat.ts) to initiate delivery, parse SSE, assemble text, report loading and errors, and stop active requests. Two clients let one conversation finish while the user works in another. The shell preserves scope and routes actions, files, citations and saved history. The panel no longer buffers deltas or schedules animation frames.
- **TAI-04** validates every terminal result and [reconciles an ambiguous history append](../../frontend/web/lib/assistant-history.ts) against the scoped turn, role, content and metadata. A missing write gets one retry. A conflict fails without another append. Neither path repeats generation.

The Rust gateway still verifies the full answer before release. It controls model selection, permissions, evidence and spend. The encoder emits the verified answer as one text event. The SDK also handles split text events. Native scans, approvals, local runner receipts and ERP writes keep their existing execution paths.

## Run identity

| Identifier | Source and use |
| --- | --- |
| `run_id` | Numeric durable model run assigned by Rust. Generated replies, including withheld ones, require a positive safe run ID, agent ID, verdict and provenance. The UI and history use this ID for **Inspect run** in the correct company. |
| `runId` in AG-UI events | Opaque TanStack delivery ID. The client checks it together with the SDK thread and assistant message ID. It cannot supply the numeric model run. |
| `turnId` | Lumière UUID joining the question, terminal result and saved exchange. |
| `requestId` | Support UUID assigned by Next.js. The client compares the header and result and saves it separately from the model run. |

A verified exact record lookup can succeed without generation. It needs one authoritative live source, the matching live snapshot citation and deterministic verification. Context recovery and guide hints can also finish without a model run. Neither path fabricates an inspection link. Invalid identifiers, missing results, truncated bodies and an SDK-generated finish on early EOF fail closed. The transport caps reads at 4 MiB, individual events at 1,048,576 characters and answers at 262,144 characters.

## Production code

| Area | Removed | Added | Net saved |
| --- | ---: | ---: | ---: |
| Shared chat panel | 153 | 16 | 137 |
| Shell, routing and persistence | 159 | 108 | 51 |
| Query hooks and action metadata | 87 | 26 | 61 |
| Turn validation and request builder | 174 | 92 | 82 |
| History and import status | 6 | 27 | −21 |
| Next.js proxy | 3 | 19 | −16 |
| TanStack fetcher, events and React hook | 0 | 205 | −205 |
| Dependency declarations | 0 | 2 | −2 |
| **Total** | **582** | **495** | **87** |

Counts use `git diff --numstat b17b3c2b -- frontend`, including new files and the two runtime dependency declarations. Tests, fixtures, benchmarks, release probes, test commands, docs and the lockfile are excluded. The change removes 95 nonblank lines and 2,336 source bytes. The five initially identified ranges contained 322 lines. Of those, 274 changed. Their replacement hunks added 66 lines. All production code outside those ranges is included in the net figure. The two release probes separately add 16 net lines, bringing the reduction including probes to 71 lines.

## Offline browser replay

Chromium 154.0.8037.57, Node 26.15.1 and pnpm 10.31.0. One warm-up and 30 fresh browser contexts per path. Timings are median / p95 in milliseconds.

| Path | Loaded gzip KiB | React commits | First status | First gated text | Answer with citation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | 450.8 | 3 | 19.8 / 23.5 | 41.6 / 52.3 | 41.6 / 52.3 |
| TanStack | 531.2 | 4 | 22.4 / 25.6 | 37.0 / 43.0 | 50.4 / 60.7 |

The [benchmark](../../frontend/web/scripts/benchmark-assistant.mjs) bundles the real panel and chat reader or hooks, substitutes translation keys and simulates shell callbacks. It measures JavaScript loaded through the first cited answer. Two concurrent tabs also checked different company and model run links. The median visible text arrived 4.6 ms earlier, while completion took 8.8 ms longer and one additional React commit. These measurements exclude real network, model and database time. The full application bundle was outside this measurement.

## Verification

The [SDK tests](../../frontend/web/lib/assistant-ag.test.ts) exercise the real client and encoder with stubbed auth, scope preparation and Rust boundaries. The [history tests](../../frontend/web/lib/assistant-history.test.ts) cover lost acknowledgements and conflicts. The local checks passed 1,747 web tests, 199 chat UI tests and 20 release verification tests. The 57 focused cases are included in the web count. Type checks passed for web, UI and query hooks. A selective Next.js production build compiled and generated `/overview`, `/api/ai/rag` and `/api/ai/rag/stream`.

Run from `frontend` with the pinned toolchain and a Playwright Chromium installation. Set `CHROMIUM_PATH` for a system Chromium.

```sh
pnpm install --frozen-lockfile
pnpm --dir web exec next typegen
NODE_OPTIONS=--max-old-space-size=11000 pnpm --dir web typecheck
pnpm --dir packages/ui typecheck
pnpm --dir packages/query-hooks typecheck
pnpm --dir packages/ui exec vitest run src/ai-chat
pnpm --dir web test:unit
node --test --test-isolation=none ../scripts/tests/verify-grounded-chat.test.mjs
routes='app/api/ai/rag/route.ts,app/api/ai/rag/stream/route.ts,app/(modules)/overview/page.tsx'
pnpm --dir web exec next build --experimental-build-mode compile --debug-build-paths "$routes"
pnpm --dir web exec next build --experimental-build-mode generate --debug-build-paths "$routes"
cd web
node --import tsx --test --test-isolation=none lib/assistant-{turn,history,ag}.test.ts lib/import-task-status.test.ts
node --import tsx scripts/benchmark-assistant.mjs
```

## Release and rollback

**Breaking change.** Deploy the browser, Next.js server and release probes together. `POST /api/ai/rag/stream` requires `x-lumiere-chat-thread`, `x-lumiere-chat-run` and `x-lumiere-chat-turn`. Old clients receive HTTP 400 before dispatch and must refresh. The company switch and legacy browser parser have been removed. The public JSON endpoint and direct Rust API retain their wire formats.

Live tenant authorization, evidence inspection, billing and database recovery still need a staging run. Use the [evidence access scenario](../../frontend/web/tests/e2e/ai-rag-evidence-access.spec.ts) in its dedicated test environment. Check one provider receipt, one saved exchange and the company-scoped run link. Restore the previous matching client, server and probes together to roll back. Inspect uncertain requests by their receipts before retrying. No deployment or paid model call was made during local verification.
