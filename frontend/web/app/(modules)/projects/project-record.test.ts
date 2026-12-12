import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { companyReviewRows } from '../../../lib/company-review-queue';
import { capacityPeriod } from './capacity-view';
import { ResourceAllocationPanel } from './projects-panels';
import { AdvancedPsaPanel } from './advanced-psa-panel';
import { projectIntegrationRow } from './project-integration-intent';
import {
  getProjectFieldValue,
  hoursLogged,
  projectHref,
  projectStatusTag,
  rowsOfProject,
  taskBoardState,
} from './project-record';

test('project integration requests only appear for the active company', () => {
  const rows = [
    { id: 1, organization_id: '7', company_id: '8', status: 'applied' },
    { id: 2, organizationId: 7, companyId: 9, status: 'applied' },
    { id: 3, organizationId: 4, companyId: 8, status: 'unavailable' },
  ];
  assert.deepEqual(companyReviewRows('project-integration-intents', rows, 7n, 8n), [rows[0]]);
  assert.equal(companyReviewRows('project-integration-intents', [{ id: 1 }], 7n, 8n), undefined);
});

test('a project request without a provider is saved without promising delivery', () => {
  assert.deepEqual(
    projectIntegrationRow({
      intent_type: 'payroll_export',
      project_id: '9007199254740993',
      idempotency_key: 'march-run',
      status: 'unavailable',
      last_error: 'provider_unavailable',
      attempt_count: 0,
    }),
    {
      intentType: 'Payroll export',
      projectId: 9007199254740993n,
      idempotencyKey: 'march-run',
      status: 'Provider unavailable',
      result: 'Saved without sending',
    },
  );
  assert.equal(projectIntegrationRow({ status: 'unavailable' }).status, 'Provider unavailable');
});

test('legacy results, uncertain attempts and incomplete evidence always need provider review', () => {
  for (const evidence of [
    { status: 'applied', result_ref: 'stub:calendar_sync:7:legacy' },
    { status: 'applied', resultRef: 'receipt-123', appliedAt: 123 },
    { status: 'applied' },
    { status: 'failed', lastError: 'private error' },
    { status: 'review_required' },
    { status: 'pending' },
    { status: 'unavailable', resultRef: 'receipt-123' },
    { status: 'unavailable', attemptCount: 1 },
    { status: 'unavailable', last_error: 'timeout' },
    { status: 'unavailable', applied_at: 123 },
    {},
  ]) {
    const row = projectIntegrationRow({ ...evidence, payload: 'private payload' });
    assert.equal(row.status, 'Review required');
    assert.equal(row.result, 'Delivery unverified');
    assert.doesNotMatch(JSON.stringify(row), /private|stub|receipt-123/);
  }
});

test('the project panel displays review and unsent states without exposing old references', () => {
  Object.assign(globalThis, { React });
  const html = renderToStaticMarkup(
    React.createElement(AdvancedPsaPanel, {
      forecast: [],
      changeOrders: [],
      earnedValue: [],
      intents: [
        { intentType: 'e_invoice', status: 'applied', resultRef: 'stub:e_invoice:legacy' },
        { intentType: 'calendar_sync', status: 'unavailable' },
      ],
      onNewChangeOrder: () => {},
      onLinkSubcontractor: () => {},
      onNewIntent: () => {},
      onRefreshForecast: () => {},
      onRefreshEvm: () => {},
    }),
  );
  assert.match(html, /Review required/);
  assert.match(html, /Saved without sending/);
  assert.match(html, /Check earlier requests with the provider/);
  assert.doesNotMatch(html, /stub:|applied/);
});

test('a project links to its own page', () => {
  assert.equal(projectHref({ id: 2 }), '/projects/2');
  assert.equal(projectHref({}), undefined);
});

test('the status reads from a tagged, keyed or plain value', () => {
  assert.equal(projectStatusTag({ tag: 'Paused' }), 'Paused');
  assert.equal(projectStatusTag({ Done: [] }), 'Done');
  assert.equal(projectStatusTag('InProgress'), 'InProgress');
  assert.equal(projectStatusTag(null), '');
});

test('related rows and logged hours belong to one project', () => {
  const rows = [
    { id: 1, projectId: 5, unitAmount: 2 },
    { id: 2, project_id: '5', unit_amount: 1.5 },
    { id: 3, projectId: 6, unitAmount: 9 },
  ];

  const own = rowsOfProject(rows, '5');
  assert.deepEqual(
    own.map((r) => r.id),
    [1, 2],
  );
  assert.equal(hoursLogged(own), 3.5);
  assert.equal(hoursLogged([]), 0);
});

test('edit-form defaults come from the project row', () => {
  const project = { name: 'Site', partnerId: 4, dateStart: 1_700_000_000_000_000 };

  assert.equal(getProjectFieldValue(project, 'name'), 'Site');
  assert.equal(getProjectFieldValue(project, 'partnerId'), '4');
  assert.equal(getProjectFieldValue(project, 'dateStart'), '2023-11-14');
  assert.equal(getProjectFieldValue(project, 'billType'), 'customer_task');
  assert.equal(getProjectFieldValue(project, 'unknown'), '');
});

test('taskBoardState reads the state tag and defaults to InProgress', () => {
  assert.equal(taskBoardState({ state: { tag: 'Done' } }), 'Done');
  assert.equal(taskBoardState({ state: 'ChangesRequested' }), 'ChangesRequested');
  assert.equal(taskBoardState({}), 'InProgress');
  assert.equal(taskBoardState({ state: { tag: 'Bogus' } }), 'InProgress');
});

test('capacity labels preserve the complete UTC period and exact final microsecond', () => {
  const first = BigInt(Date.parse('2026-03-23T00:00:00Z')) * 1000n;
  const last = first + 7n * 86400000000n - 1n;
  assert.equal(capacityPeriod({ periodStart: { microsSinceUnixEpoch: first }, periodEnd: last.toString() }), '2026-03-23 – 2026-03-29');
  assert.equal(capacityPeriod({ period_start: '2026-03-29', period_end: '2026-03-29T23:59:59.999999Z' }), '2026-03-29');
  assert.equal(capacityPeriod({ periodStart: 'malformed', periodEnd: 0 }), '—');
});

test('capacity recovery is available only with permission and cannot be submitted twice while pending', () => {
  const panel = (allowed: boolean, refreshing: boolean) => renderToStaticMarkup(
    React.createElement(ResourceAllocationPanel, {
      employees: [{ id: 2, name: 'Marta' }],
      hrResources: [],
      allocations: [],
      skills: [],
      employeeSkills: [],
      capacity: [{
        id: 1, employeeId: 2, availableHours: 40, leaveHours: 8, allocatedHours: 18,
        actualHours: 6, remainingHours: 8, periodStart: '2026-03-23', periodEnd: '2026-03-29',
      }],
      refreshing,
      onRefreshCapacity: allowed ? () => {} : undefined,
    }),
  );
  assert.doesNotMatch(panel(false, false), /Refresh capacity/);
  const ready = panel(true, false);
  assert.match(ready, /Refresh capacity and 90-day forecast/);
  assert.match(ready, /2026-03-23 – 2026-03-29/);
  assert.match(ready, /Still booked/);
  assert.match(ready, /18.0h/);
  assert.match(panel(true, true), /disabled=""[^>]*>Refreshing/);
});
