# Local runner acceptance

**Status: fixture-only.** Managed chat remains the default. The production gateway returns `enabled: false` for authorized device discovery and has no live pairing, native socket, or browser run handlers. No live pairing, provider turn, or ERP readback is established by this evidence.

The first proposed device pilot uses an authorized, signed-in Codex CLI on macOS and company 4097. The question is read-only and needs one inventory item the pilot user can already read. Record the served build, runner and CLI versions, company, fixture or live mode, run and attempt IDs, terminal state, and approved evidence link for each result. Keep pairing codes, provider credentials, account-wide quota values, and record contents out of the proof.

WebMCP page tools and Browser MCP browser testing are independent of Local Runner. Neither is a prerequisite or grants access to the runner's scoped ERP tools. A signed-in browser walkthrough using Browser MCP is not proof that a native runner paired or that a provider funded a turn.

## Coverage

| Scenario | Fixture or unit coverage | Live acceptance (not run) |
| --- | --- | --- |
| Device pairing | Gateway units cover one-time codes, expiry, device credentials, and actor/company boundaries; discovery stays disabled. These are not an end-to-end pairing test. | Pair the macOS runner as the intended user. Verify its reported device and CLI readiness, and check revocation. |
| Duplicate dispatch and reconnect | Host replay verifies one adapter launch and replay after the acknowledged event. The browser fixture checks thread-scoped background activity and cursor-based reconnect and reload with one start request. | Switch conversations and reload web chat mid-turn. The original run remains visible only in its own conversation and finishes once. |
| Stop and unknown outcome | Host replay checks repeated cancellation and unconfirmed outcomes. The browser fixture checks that failed or accepted stop requests do not show `Cancelled` without a terminal event. | Stop an active turn from chat, verify the terminal confirmation, and distinguish an interrupted stream from a confirmed stop. |
| Billing and provider state | Browser fixtures show reported funding, missing usage, offline devices and explicit provider switching; adapter fixtures cover reported usage and auth states. | Confirm the actual payer, capture only reported usage scope, and exercise the signed-out or limited path with an authorized test account. |
| Evidence and permissions | Browser units reject raw candidates; gateway units exercise admission and lease scope. | Ask why the test item is low on stock. Verify the inventory source and readback under the pilot user's grants, and check company isolation. |
| Draft and approval | No live Local Runner approval or ERP mutation is established by the browser fixture. | Outside the first read-only pilot. Requires a separately approved test record and verification through the normal ERP approval and write path. |
| Managed chat | Local Runner browser fixture starts with Managed chat selected. Use the separate existing assistant-turn and chat workspace checks for the managed experience. | Confirm managed chat remains available when local selection is disabled. |

## Run locally

From the repository root, run `node --test 'local-runner/**/*.test.mjs' scripts/tests/local-runner-replay.test.mjs`. This exercises recorded provider protocols and synthetic sessions through the native host. It uses no account or ERP data.

The web regressions run with `pnpm --dir frontend/web test:unit`. From `frontend/web` with Playwright dependencies installed, run `pnpm exec playwright test --config playwright.ai-chat.config.ts local-runner-browser.spec.ts`. It drives the same browser client and controls used by chat, but the host page and all gateway responses are fixtures.

## Release blockers

1. Durable gateway storage and handlers for enrollment, revocation, run and attempt state, event replay, and stop requests. An accepted stop request is not a terminal cancellation.
2. Authenticated native transport that binds each device to the authorized actor and company, with lease fencing and verified provider isolation.
3. Scoped ERP execution under that actor and company, with verified readback before an answer is released.
4. On the exact release build, observed live pairing, reattach without duplicate dispatch, confirmed cancellation, ERP readback, and payer attribution. Record each CLI and funding mode independently. Fixture success does not establish live readiness, plan eligibility, or actual charges.
