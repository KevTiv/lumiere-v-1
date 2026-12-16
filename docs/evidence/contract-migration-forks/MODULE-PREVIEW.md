# Temporary source extraction — do not merge or deploy

The module and its schema-dependent crates are the exact combined sources from
local integration `cdfbe116982a1b7c2b83b40a0f213ad54da87461`. This draft is
only for compiling the reconciliation module on a hosted runner after a local
memory limit terminated the build. Its application contract pin and migration
catalog are intentionally not a combined release. Use the module artifact only
for source-driven code generation in the isolated integration workspace.

This draft is not a feature PR, does not authorize contract publication, and
must not be merged into main or used to deploy any environment.

Follow-up: run the existing code generator after compilation on isolated
loopback and retain raw SDK/schema inputs and the generated candidate as
artifacts. Generator source, policy and query audit inputs are taken from
`5f7b94c4cfe874a586bd0ff312c6d76afbe9f2a3`. Reconstruction dispatch at that
revision is a bootstrap-only, incomplete regeneration from the verified v198
manifest; it must be overwritten by the actual combined generated dispatch
before any deployable module is built. No candidate can be published here.
