# COV-00D lifecycle evidence

**22 of 22 owners have all four kinds of evidence recorded.** The [evidence matrix](../evidence/cov-00d-lifecycle-evidence.json) identifies the test or implementation, what it shows, and the remaining work for every module. The audited parent is `46d89a8dda62158db0a93e8f81f0ea4e9df998a0`.

Each row needs a domain invariant (D), authenticated operation (A), principal operator action through the UI (O), and an exact saved effect with replay or recovery evidence (E). These examples cover selected paths. A complete row does not imply that every variant, external provider or production deployment has passed.

## Operator scenarios

The 22 owners cite 29 distinct principal browser specs. Distributor shares invoice recovery with Accounting. Test setup may use fixtures. A principal transition has to be performed through the product.

| Owner | Surface | Floor | Principal browser specs | First organization |
| --- | --- | --- | --- | --- |
| COV-03 | CRM | U3 | [cov01d-opportunity-order-effect](../../frontend/web/tests/e2e/cov01d-opportunity-order-effect.spec.ts) | enabled |
| COV-04 | Sales | U3 | [mvp-sales-returns](../../frontend/web/tests/e2e/mvp-sales-returns.spec.ts) | enabled |
| COV-05 | Purchasing | U3 | [cov05-p2p-operator-lifecycle](../../frontend/web/tests/e2e/cov05-p2p-operator-lifecycle.spec.ts), [cov05e-upstream-procurement](../../frontend/web/tests/e2e/cov05e-upstream-procurement.spec.ts) | enabled |
| COV-06 | Inventory / WMS | U2 | [cov06-picking-lifecycle](../../frontend/web/tests/e2e/cov06-picking-lifecycle.spec.ts), [cov06d-cycle-count-adjustment](../../frontend/web/tests/e2e/cov06d-cycle-count-adjustment.spec.ts), [cov06f-serial-tracked-picking](../../frontend/web/tests/e2e/cov06f-serial-tracked-picking.spec.ts) | review |
| COV-07 | Manufacturing / Quality | U2 | [cov07-operator-lifecycle](../../frontend/web/tests/e2e/cov07-operator-lifecycle.spec.ts) | review |
| COV-08 | Accounting / Finance / Assets | U3 | [cov08-closed-period-post](../../frontend/web/tests/e2e/cov08-closed-period-post.spec.ts), [cov08-finance-lifecycle](../../frontend/web/tests/e2e/cov08-finance-lifecycle.spec.ts), [cov08-invoice-payment-recovery](../../frontend/web/tests/e2e/cov08-invoice-payment-recovery.spec.ts) | enabled |
| COV-09 | HR / Payroll | U2 | [cov09-hr-payroll-lifecycle](../../frontend/web/tests/e2e/cov09-hr-payroll-lifecycle.spec.ts) | review |
| COV-10 | Projects / Tasks | U2 | [cov10-project-timesheet-validation](../../frontend/web/tests/e2e/cov10-project-timesheet-validation.spec.ts) | review |
| COV-11 | Expenses | U2 | [cov11-expense-sheet-lifecycle](../../frontend/web/tests/e2e/cov11-expense-sheet-lifecycle.spec.ts) | enabled |
| COV-12 | Subscriptions | U2 | [cov12-subscription-invoice-run](../../frontend/web/tests/e2e/cov12-subscription-invoice-run.spec.ts), [cov12-subscription-lifecycle](../../frontend/web/tests/e2e/cov12-subscription-lifecycle.spec.ts) | enabled |
| COV-13 | POS | U2 | [cov13-pos-session-close](../../frontend/web/tests/e2e/cov13-pos-session-close.spec.ts) | review |
| COV-14 | Helpdesk | U2 | [cov14-helpdesk-sla](../../frontend/web/tests/e2e/cov14-helpdesk-sla.spec.ts) | review |
| COV-15 | Fleet | U2 | [cov15-fleet-service-cost](../../frontend/web/tests/e2e/cov15-fleet-service-cost.spec.ts) | review |
| COV-16 | IoT | U2 | [cov16-iot-alert-resolve](../../frontend/web/tests/e2e/cov16-iot-alert-resolve.spec.ts) | review |
| COV-17 | Proposals | U3 | [cov17-proposal-approve-convert](../../frontend/web/tests/e2e/cov17-proposal-approve-convert.spec.ts) | review |
| COV-18 | Documents / Knowledge | U2 | [cov18-document-lock-version](../../frontend/web/tests/e2e/cov18-document-lock-version.spec.ts) | review |
| COV-19 | Calendar + Messages / Communications | U2 | [cov19-message-post](../../frontend/web/tests/e2e/cov19-message-post.spec.ts) | review |
| COV-20 | Reports / Analytics | U3 | [cov20-dashboard-lifecycle](../../frontend/web/tests/e2e/cov20-dashboard-lifecycle.spec.ts) | enabled |
| COV-21 | Approvals / Workflow automation | U2 | [cov21-approval-decision](../../frontend/web/tests/e2e/cov21-approval-decision.spec.ts) | review |
| COV-22 | Imports / Data Ops + Forms / Templates | U2 | [cov22-form-publish-import-commit](../../frontend/web/tests/e2e/cov22-form-publish-import-commit.spec.ts), [import-rollback](../../frontend/web/tests/e2e/import-rollback.spec.ts) | review |
| COV-23 | Organization / Company / Settings / Auth | U3 | [cov23-operator-lifecycle](../../frontend/web/tests/e2e/cov23-operator-lifecycle.spec.ts) | review |
| COV-24 | Distributor workspace | U2 | [cov08-invoice-payment-recovery](../../frontend/web/tests/e2e/cov08-invoice-payment-recovery.spec.ts), [cov24-distributor-workspace](../../frontend/web/tests/e2e/cov24-distributor-workspace.spec.ts) | review |

## Verification

Run the following commands at the repository root.

```sh
python3 -B scripts/validate-cov00c-correctness-census.py
python3 -B scripts/validate-cov00d-evidence-matrix.py --require-complete
python3 -B scripts/validate-cov27-launch-manifest.py
```

The checks reject missing owners, invalid source citations, direct API calls as principal browser evidence, known latest-row effect lookups and catalog drift. A missing, partial or inapplicable dimension cannot satisfy the 22-owner check.

The full E2E workflow compares all planned timing shards with the tested Git SHA. The `lifecycle-operators` artifact records the count of passing tests for each cited file. Missing files, skips, expected failures and flaky outcomes fail verification. A targeted run never produces full-run verification.

## Earlier executions

The [six full-suite shards on 82a000cf](https://github.com/KevTiv/lumiere-v-1/actions/runs/49269494091) reported expected outcomes for 44 tests across the 28 principal files that existed at that revision. The overall run failed in two other specs. The [targeted run on 46d89a8d](https://github.com/KevTiv/lumiere-v-1/actions/runs/49294464641) passed. Both runs predate the revised scenarios and the additional Helpdesk SLA spec. Only a fresh full run can verify the current operator paths.

See [COV-27](./erp-cov27-full-stack-certification-status.md) for separate release and exposure decisions.
