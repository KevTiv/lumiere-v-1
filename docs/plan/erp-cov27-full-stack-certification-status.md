# COV-27 launch certification

**Full launch remains blocked.** [COV-00D](./erp-cov00d-evidence-calibration-status.md) has recorded lifecycle evidence for all 22 owners. The [launch manifest](../evidence/cov27-workforce-launch-manifest.json) preserves the existing catalog permissions and U2/U3 floors.

| Gate | Owners | Remaining work |
| --- | ---: | --- |
| `finance-alpha-only` | 7 | The existing finance pilot covers CRM, Sales, Purchasing, Accounting, Expenses, Subscriptions and Reports. Each needs U5 acceptance for a full launch. |
| `review-pending` | 15 | Review the recorded examples, repeat the release tests and resolve the module-specific blockers listed in the manifest. Payroll still needs provider verification for statutory submission. Imports and forms span other modules and have no independent route admission. |
| `blocked-by-visible-stubs` | 0 | The payslip toolbar no longer offers the unavailable Single Touch Payroll action. The validator continues to check for visible stubs. |
| `admitted` | 0 | All four dimensions, U5 acceptance and explicit catalog exposure are required. |

## Checks

Run `pnpm --dir frontend cov-launch-manifest:check` to validate the 22 owners against the evidence matrix, product catalog, module routes, operation ownership and visible stubs. The validator rejects stale blockers, missing routes, ambiguous catalog matches and early admission. A pilot entry requires the dedicated finance catalog helper. A module at `review-pending` requires all four recorded dimensions and review exposure.

The operation census uses static analysis. A UI reference cannot establish operator success. The full browser gate separately verifies the principal specs for the tested commit. Provider credentials, human usability review, deployment and live acceptance remain separate release checks.
