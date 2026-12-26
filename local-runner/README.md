# Lumière local runner

Managed chat remains the default. **Production Local Runner discovery is disabled; there is no live Local Runner pilot on this build.** The native runner has adapters for a user's installed Codex, Claude Code, Antigravity, and Mistral Vibe CLIs. It launches supported providers from a private working directory; provider credentials stay with the CLI. The runner keeps a device credential and unacknowledged attempt events in its private local state directory.

The browser only offers a new local turn when discovery reports an online device, a ready provider, and scoped MCP capability. Funding and usage are displayed only as reported; missing values are not zero cost or proof of subscription coverage. Reconnect follows the same run, not a new provider turn. A stop request is not confirmation that the run was cancelled.

Local Runner's scoped ERP MCP channel is independent of both WebMCP page tools and Browser MCP browser testing. Access to either browser surface does not pair a device, enable Local Runner, or grant ERP access.

## Development

Use Node 24 or later. Run the protocol, host, adapter, and reconnect fixtures from the repository root.

```sh
node --test 'local-runner/**/*.test.mjs' scripts/tests/local-runner-replay.test.mjs
node local-runner/bin/lumiere-runner.mjs --help
```

The fixtures use synthetic sessions and do not invoke a live provider. Use the following commands only against an authorized, compatible gateway that can issue a one-time code and accept native connections; the production gateway in this implementation cannot serve this workflow.

```sh
node local-runner/bin/lumiere-runner.mjs pair --gateway https://your-runner-gateway
node local-runner/bin/lumiere-runner.mjs run
```

Production enablement requires durable gateway storage, authenticated native transport, verified provider isolation, and scoped ERP execution with verified readback. See the [release blockers and acceptance matrix](../docs/evidence/local-runner-pilot.md).

## Protocol

Version 1 is defined in [v1.mjs](./protocol/v1.mjs). The native socket sends the device ID and device bearer in separate headers. Pairing exchanges the code for that credential once. The server binds dispatch to its stored device, actor and company. A dispatch carries the run ID, attempt ID and lease ID. Those IDs fence subsequent events, permission replies and cancellation. The server acknowledges a sequence only after persisting the corresponding event.

The provider's final text is sent as a candidate for server verification. The browser consumes a separate event projection and receives an answer only after server admission.
