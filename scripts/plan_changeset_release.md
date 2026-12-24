# Preview one changeset release

Use an authorized local copy of the complete API server setting and a same-company changeset comparison. Run once for each exact organization, company, producer and adapter. The planner only reads local files and prints JSON. It never loads environment variables, contacts a deployment or authorizes a write.

~~~sh
python3 -I -B scripts/plan_changeset_release.py \
  --organization-id "$ORGANIZATION" --company-id "$COMPANY" \
  --producer erp --adapter journal \
  --current-file "$CURRENT_SETTING" --comparison-file "$COMPARISON"
~~~

The current file contains only the full raw value of LUMIERE_CHANGESET_WRITES, including other companies. Preserve its bytes without adding a trailing newline. Use --confirmed-empty only after independently establishing an empty setting. Without the full value, omit both arguments to see blockers for this scope. A company comparison cannot reconstruct the other scopes.

The optional comparison file is the API JSON response with organizationId, companyId and writeAccess. An empty writeAccess object shows that the company has no enabled operations. Missing access data in a supplied comparison, an inconsistent snapshot or malformed settings prevent a plan. Without a comparison, the preview flags server access as unverified. Keep the output private because it contains other companies’ configuration.

Exit 0 means an offline plan is available, 1 means the planner withheld the replacement, and 2 means invalid arguments. Check currentBlockers even on exit 0. Producer and adapter choices match [the server gate](../api-server/src/routes/import_reviews/workflow/changeset/effects.rs). A release only permits that operation on that surface. The server still checks current access, task grants, approvals, holds and the global pause.

Before any separately authorized change, follow [offline changeset acceptance](verify_import_changeset.md) and verify that the complete live value still matches expectedCurrent. If anything differs, refresh the snapshots and replan. Reopen the comparison after a release because the configuration contributes to its revision. For rollback, use the saved original only while the live setting still exactly matches proposed. Otherwise reconcile intervening changes first. Reverting the setting does not undo committed business records.
