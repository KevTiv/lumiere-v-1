import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { projectTaskState } from '@lumiere/erp-shared/state-registry';
import { buildTaskStateCommand } from '@lumiere/query-hooks/hooks/task-state-command';
import { TASK_BOARD_STATES } from '@lumiere/ui/lib/project-task-state';
import { tasksTableConfig } from '@lumiere/ui/lib/projects-entity-configs';
import { newProjectIntegrationIntentForm, queueProjectDeliveryForm, taskStateForm } from '@lumiere/ui/lib/projects-form-configs';

import { companyReviewRows } from '../../../lib/company-review-queue';
import { capacityPeriod } from './capacity-view';
import { ResourceAllocationPanel } from './projects-panels';
import { AdvancedPsaPanel } from './advanced-psa-panel';
import { projectIntegrationRow } from './project-integration-intent';
import {
  getProjectFieldValue,
  hoursLogged,
  projectHref,
  projectRecordHref,
  projectRowClickTarget,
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

test('approval history scopes every decision to the active company and preserves repeated reviews', () => {
  const rejected = { id: '9007199254740993', timesheetId: 3, organizationId: 7, companyId: 8, decision: 'rejected' };
  const reopened = { id: '9007199254740994', timesheetId: 3, organization_id: '7', company_id: '8', decision: 'reopened' };
  const other = { ...rejected, id: '9007199254740995', companyId: 9 };
  const rows = [rejected, other, reopened, { ...rejected, organizationId: 4 }];
  const resource = 'project-timesheet-approvals';
  assert.deepEqual(companyReviewRows(resource, rows, 7n, 8n), [rejected, reopened]);
  assert.deepEqual(companyReviewRows(resource, rows, 7n, 9n), [other]);
  assert.equal(companyReviewRows(resource, [rejected, { id: 8, organizationId: 7 }], 7n, 8n), undefined);
  assert.equal(companyReviewRows(resource, [rejected, rejected], 7n, 8n), undefined);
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
  assert.equal(projectIntegrationRow({ status: 'unavailable' }).status, 'Not sent');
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
      forecast: [
        { employeeId: 7, availableHours: 40, allocatedHours: 10, pipelineHours: 5, forecastRemainingHours: 25 },
      ],
      earnedValue: [
        { projectId: 12, plannedValue: 1000, earnedValue: 800, actualCost: 750, schedulePerformanceIndex: 0.8, costPerformanceIndex: 1.07, percentComplete: 80 },
      ],
      intents: [
        { intentType: 'e_invoice', projectId: 12, status: 'applied', resultRef: 'stub:e_invoice:legacy' },
        { intentType: 'calendar_sync', status: 'unavailable' },
      ],
      projectLabels: new Map([['12', 'Alpha Migration']]),
      employeeLabels: new Map([['7', 'Ada Lovelace']]),
      onLinkSubcontractor: () => {},
      onNewIntent: () => {},
      onRefreshForecast: () => {},
      onRefreshEvm: () => {},
    }),
  );
  assert.match(html, /Review required/);
  assert.match(html, /Saved without sending/);
  assert.match(html, /Check earlier requests with the provider/);
  assert.match(html, /Ada Lovelace/);
  assert.match(html, /Alpha Migration/);
  assert.doesNotMatch(html, /psa-change-orders-table/);
  assert.doesNotMatch(html, /stub:|applied/);
});

test('save-only requests and explicit delivery use separate forms and authorized choices', async () => {
  const instance = createInstance();
  const t = await instance.init({ lng: 'en', resources: {} });
  const saved = newProjectIntegrationIntentForm(t);
  const queued = queueProjectDeliveryForm(t, ['calendar_sync']);
  assert.notEqual(saved.id, queued.id);
  assert.match(saved.description ?? '', /saved without sending/);
  assert.match(queued.description ?? '', /expire after 15 minutes/);
  assert.equal(queued.submitLabel, 'Authorize and queue');
  const fields = queued.sections.flatMap((section) => section.fields);
  assert.equal(fields.some((field) => field.name === 'payload'), false);
  assert.equal(fields.find((field) => field.name === 'projectId')?.required, true);
  const types = fields.find((field) => field.name === 'intentType');
  assert.ok(types?.type === 'select');
  assert.deepEqual(types.options.map(({ value }) => value), ['calendar_sync']);
  assert.deepEqual(fields.find((field) => field.name === 'summary')?.visibleWhen,
    { field: 'intentType', equals: 'calendar_sync' });
});

test('project delivery status needs a scoped, single attempt and preserves redaction', () => {
  const scope = { organizationId: 7n, companyId: 8n };
  const verified = {
    ...scope, id: 2, project_id: 12, intent_type: 'payroll_export', status: 'verified',
    attempt_count: 1, applied_at: 123, result_ref: 'private-receipt', payload: 'private-payload',
  };
  assert.equal(projectIntegrationRow(verified).status, 'Review required');
  assert.equal(projectIntegrationRow(verified, { ...scope, companyId: 9n }).status, 'Review required');
  assert.equal(projectIntegrationRow(verified, scope).status, 'Verified');
  Object.assign(globalThis, { React });
  const html = renderToStaticMarkup(React.createElement(AdvancedPsaPanel, {
    forecast: [], earnedValue: [], deliveryScope: scope,
    projectLabels: new Map([['12', 'Website Redesign']]),
    intents: [
      verified,
      { ...verified, id: 3, attempt_count: 0, applied_at: null, result_ref: null, status: 'delivery_queued' },
      { ...verified, id: 4, applied_at: null, status: 'delivery_claimed' },
      { ...verified, id: 5, status: 'review_required', last_error: 'private-failure' },
    ],
    onLinkSubcontractor: () => {}, onNewIntent: () => {},
    onQueueDelivery: () => {}, onRefreshEvm: () => {},
  }));
  assert.match(html, /Queue delivery/);
  assert.match(html, /Website Redesign/);
  assert.match(html, /Awaiting pickup/);
  assert.match(html, /Checking provider acceptance/);
  assert.match(html, /Provider accepted/);
  assert.match(html, /Review required/);
  assert.doesNotMatch(html, /private-/);
});

test('a project links to its own page', () => {
  assert.equal(projectHref({ id: 2 }), '/projects/2');
  assert.equal(projectHref({}), undefined);
  assert.equal(projectRecordHref({ id: 2 }), '/projects/2');
  assert.equal(
    projectRecordHref({ id: 2 }, '/projects?tab=projects&filter=active%3Atrue'),
    '/projects/2?returnTo=%2Fprojects%3Ftab%3Dprojects%26filter%3Dactive%253Atrue',
  );
  assert.deepEqual(projectRowClickTarget('projects', { id: 2 }), {
    kind: 'navigate',
    href: '/projects/2',
  });
  assert.deepEqual(
    projectRowClickTarget('projects', { id: 2 }, '/projects?tab=projects&listSort=name.asc'),
    {
      kind: 'navigate',
      href: '/projects/2?returnTo=%2Fprojects%3Ftab%3Dprojects%26listSort%3Dname.asc',
    },
  );
  assert.equal(projectRowClickTarget('projects', {}), undefined);
  assert.deepEqual(projectRowClickTarget('tasks', { id: 9 }), { kind: 'editTask' });
  assert.equal(projectRowClickTarget('timesheets', { id: 9 }), undefined);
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
  assert.equal(taskBoardState({ state: { changes_requested: [] } }), 'ChangesRequested');
  assert.equal(taskBoardState({ state: { tag: 'Done', Cancelled: [] } }), 'InProgress');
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

test('task form, board and filters share dispatchable IDs regardless of translated labels', async () => {
  const t = await createInstance().init({
    lng: 'nl',
    resources: { nl: { translation: { projects: { tasks: { states: { Done: 'Gereed' } } } } } },
  });
  const field = taskStateForm(t).sections.flatMap((section) => section.fields).find((field) => field.name === 'state');
  assert.ok(field?.type === 'select');
  const { view } = tasksTableConfig(t);
  assert.ok(view.mode === 'table');
  assert.deepEqual(view.filters?.find(({ key }) => key === 'state')?.options, field.options);
  assert.deepEqual(field.options.map(({ value }) => value), TASK_BOARD_STATES);
  assert.deepEqual(new Set(TASK_BOARD_STATES), new Set(projectTaskState.ids));
  assert.equal(field.options.find(({ value }) => value === 'Done')?.label, 'Gereed');
  for (const { value } of field.options) {
    assert.equal(taskBoardState({ state: value }), value);
    assert.doesNotThrow(() => buildTaskStateCommand('42', value));
  }
  assert.throws(() => buildTaskStateCommand('42', 'Gereed'), /Invalid task state/);
});
