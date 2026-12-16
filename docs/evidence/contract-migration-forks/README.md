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

## Recovery gate

Stable release is held pending review. Branch pushes must not allocate another
contract release. The release guard compares the immutable generated history
across tags starting at v0.3.197 and validates the SQL checksums; publication requires the exact reviewed
incident disposition described below. Do not bypass it by choosing whichever
pin is newest.

A proposed application-main-lineage recovery must preserve its 67 published
and applied entries and the earliest published generated migration 68
(v0.3.198), then reconcile all other reviewed schema changes and generate new
migrations above every reserved application and released version. Verify every
supported environment against the canonical prefix before deployment. An
environment with either alternate 68 checksum or the alternate generated
41/69 history requires a separately reviewed lineage-specific recovery;
normal startup must continue to reject the mismatched history. Do not change
persisted checksums or names, or modify or re-tag the old SQL artifacts.

Until all relevant supported environment histories and an authoritative
forward lineage are reviewed and the complete generated and populated-database
validation passes, do not authorize a replacement stable contract version.

### Exact incident disposition (prepare-only)

[`lineage-disposition.json`](lineage-disposition.json) pins every incident tag's
commit, manifest blob and ordered migration fingerprint. The proposed canonical
prefix uses v0.3.198 through migration 68 plus the exact, separately released
formality scheduling migration 69 from v0.3.202. The SQL of migration 69 has no
SQL foreign-key dependency on the alternate formality register migration 68.
All register/workflow/symbolic additions must be emitted from the combined
source above version 69, not repurposed from one historical branch's SQL.

The guard verifies every incident tag and SQL byte, then requires strictly
append-only future releases from this canonical prefix. The special incident
path does not change application database acceptance: a database containing an
alternate applied migration remains rejected and requires separately reviewed
recovery. `--prepare-only` can inspect a promoted generated candidate, but
neither release workflow nor direct publication invokes that option.

`recovery_approval` remains null until the repository owner explicitly authorizes
this lineage and a legacy environment disposition, and reviewed validation
references plus the exact first successor tag, migration fingerprint and IR
schema hash are available. Publication with an absent or mismatched approval
continues to fail closed. Do not populate this record using unverified candidate
artifacts or a higher contracts version as a substitute for review.
