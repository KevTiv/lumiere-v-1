# JavaScript sandbox foundation

This package implements the Railway provider adapter, scoped dataset broker,
bounded QuickJS runtime, durable operational journal and execution coordinator.
Production execution is disabled in code pending post-release certification.
The HTTP surface authenticates and refuses executable traffic; no environment
variable enables it. See the [implementation status and release gates](../docs/plan/railway-js-sandbox-status.md).

Requires Node 24. Install and run the actual JavaScript and recovery tests:

```sh
npm ci --ignore-scripts
npm test
npm run acceptance:synthetic
npm run acceptance:expense-posting-review
npm run acceptance:protected-computations
```

The synthetic command uses generated fixture data, real QuickJS and a real
temporary SQLite journal. It does not create Railway resources or certify VM
isolation. Runtime template dependencies have a separate lockfile under
`runtime/`; only trusted runner files and QuickJS are shipped into the VM.

The expense posting review acceptance suite submits a versioned
`computationId` to the internal execution dispatcher. The synthetic broker
checks the three native source grants, supplies the normalized expense rows to
a digest-pinned program and verifies the proposed report before saving it.
The suite reopens the actor-scoped report after worker teardown and SQLite
restart. The protected computations suite also runs the product discount
comparison against the fixtures shared with the Rust handler. Its only result
is a winning index, a tie or an unavailable outcome. The caller maps a winner
to the actor's original product selection.

For symbolic expense parity, run both commands from the repository root
after preparing the vendored Rust contracts and installing controller dependencies.

```sh
cargo test --locked -p api-server --lib reports::symbolic::parity
npm --prefix sandbox-controller run acceptance:expense-posting-review
```

Both suites read [the same synthetic vectors](test/fixtures/expense-symbolic-parity-v1.json).
The native test checks the full aggregate, retained currency exclusions, evidence
cap and private summary. The controller submits only normalized rows to QuickJS
and checks the exact aggregate, teardown, settlement and actor-scoped reopen.
The vectors also require both engines to reject unsafe intermediate totals.
These checks use a synthetic VM lifecycle. Hosted isolation and durable ERP
registration still require independent release evidence.

The gateway client and controller share input schemas, program hashes and
artifact names in `programs/manifest.json`. The client prepares a
`ReviewedExecution` for one issued dataset. It uses that same identity to
submit, inspect or cancel the execution and checks the actor-scoped result.

Behind the production admission gate, the actor adapter verifies
configured execution capabilities and the current operation decision from
the API's effective privacy-policy endpoint. The reviewed scope digest is
SHA-256 of compact JSON containing `placementGeneration`, `policySnapshotHash`,
`capabilityGrantsHash`, `computationId` and `privacyRevision` in that order.

The controller is a single-replica service. Operational SQLite storage must use
a private persistent volume before live lifecycle admission; it is not ERP
business authority. Private dataset rows are removed on revocation, expiry or
confirmed execution cleanup. Validated outputs remain scoped and durable.
Production retention, at-rest storage and deletion proof remain certification
gates. Compute admission uses conservative reserved CPU-time units, not an
assertion about Railway invoices.

Railway's `ISOLATED` network mode still permits public internet access. The
guest engine exposes no network, filesystem or subprocess APIs, but this does
not establish an independently certified egress or VM escape boundary. Do not
load customer data or enable the HTTP execution path before those gates pass.
