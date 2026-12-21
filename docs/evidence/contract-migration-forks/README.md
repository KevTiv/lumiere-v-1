# December 2026 published migration lineage incident

These files are immutable evidence only. They are **not** ledger entries and
must never be included in the application migration catalog from this directory.
The archive is intentionally outside the active migration ledger so the
integration preflight continues to enforce unique executable migration IDs.
They preserve the exact bytes that were published under mutually incompatible
immutable contracts tags. Do not edit them or move a tag.

| Contracts tag | Application source | Released version | SQL SHA-256 (exact bytes) |
| --- | --- | --- | --- |
| v0.3.198 | #588 | 68 (draft review job) | `9fffc9f041df3632f8c4ca450e612fbcf654369dcdc572ece0a22fb1baad8e07` |
| v0.3.199 | #587, `8906d8f0b36abb15fbdf55225c25f1b28678fbfd` | 41 (workflow schedule control) | `6609c570904ced8b314856d45a0217ea4bf290365cc67d01eb444ddc286c3c78` |
| v0.3.200 | #587 | 68 (workflow schedule control) | `045b9a7b64d15f4492ec6a6b909da99e9d9c0357e1e1eb0de7e84a511f7a8946` |
| v0.3.201 and v0.3.202 | #590 | 68 (formalities register) | `ab8b499cedf00b95b582c6580bf16310ab4c51348542800056840015f9b213af` |
| v0.3.202 | #590 | 69 (formalities scheduling) | `4eea8d2b81bd417ab4d8fa2af706a4bba335907512d812ddd285909d2c5ad1a3` |

Application main at `b4a9ef29859d0a0d5797833e87e89b68428af166` pins
v0.3.197. The production database ledger was inspected using a read-only
transaction on 2026-12-16. It contained 67 entries, max version 67.
Its entire metadata/SQL checksum digest reproduced the application main
catalog fingerprint
`sha256:0380ed81d7abba914e8941d50bae23fa427e98981d3f5b73c88fa7b78f30c559`.
The isolated alpha database was offline and its applied history was not read.
No database was modified.

v0.3.199 is another branch divergence: it omits generated migration 43 from
v0.3.197 and uses an old pending number 41 which is an explicitly authored
application migration on main. The later workflow migration 68 has the
same generated SQL body as that 41 but different artifact header/checksum.

## Recovery gate (superseded by approved 2026-12-17 disposition)

> **Status:** Resolved on 2026-12-17 — see [Exact incident disposition](#exact-incident-disposition-approved-2026-12-17) below. The earlier release hold and `v0.3.198`-preservation instructions were superseded when the repository owner approved `v0.3.200` as canonical migration 68 and `v0.3.203` as canonical migration 69 (both published and pinned).

The release guard compares the immutable generated history across tags starting
at `v0.3.197` and validates the SQL checksums. Branch pushes must not allocate
ad-hoc contract releases, and operators must not bypass the guard by choosing
whichever pin is newest.

The earlier proposed recovery draft that would have preserved `v0.3.198` as
migration 68 was **not** adopted; instead, the approved disposition below keeps
`v0.3.200` through migration 68 and emits PR #588 as migration 69 in `v0.3.203`.
Verify every supported environment against the canonical prefix before
deployment. An environment with an alternate 68 checksum (`v0.3.198`,
`v0.3.201`, `v0.3.202`) or the alternate generated 41/69 history requires a
separately reviewed lineage-specific recovery; normal startup must continue to
reject the mismatched history. Do not change persisted checksums or names, or
modify or re-tag the old SQL artifacts.

With the approved disposition complete and `v0.3.203` published and pinned, the
initial release hold is lifted; future releases must remain strictly append-only
above `v0.3.203`.

### Exact incident disposition (approved 2026-12-17)

[`lineage-disposition.json`](lineage-disposition.json) pins every incident tag's
commit, manifest blob and ordered migration fingerprint. Following PR #587
landing `v0.3.200` on `main`, the repository owner approved keeping `v0.3.200`
through migration 68 (`workflow_schedule_control`) as the canonical prefix and
reusing version 69 directly for PR #588's `ai_draft_review_job` projection in
`v0.3.203` (since `api-server`'s migration catalog requires strictly contiguous
versions and the alternate `v0.3.198`, `v0.3.201` and `v0.3.202` forks were not
applied to production or the retired legacy alpha environment). Remaining branch
schemas (formalities and symbolic expense tables) will be emitted sequentially
above version 69.

The guard verifies every incident tag (`v0.3.197`–`v0.3.202`) and SQL byte,
verifies that `v0.3.203` matches the exact approved `successor_history_sha256`
and `successor_schema_hash`, and enforces strictly append-only future releases
from `v0.3.203` onward. This does not change application database acceptance: a
database containing an alternate applied migration remains rejected and requires
separately reviewed recovery.
