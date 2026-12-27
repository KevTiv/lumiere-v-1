import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  buildApplyChangeOrderMetadata,
  buildChangeOrderApplyPreview,
  computeTaskHourAdjustments,
  getChangeOrderIneligibleReason,
  isChangeOrderEligibleToApply,
  resolveRecordLabel,
} from './change-order-preview';
import { ProjectChangeOrdersPanel } from './project-change-orders-panel';

test('eligibility matches server rules: draft and approved are eligible, applied and cancelled are not', () => {
  assert.equal(isChangeOrderEligibleToApply({ state: 'draft' }), true);
  assert.equal(isChangeOrderEligibleToApply({ state: 'approved' }), true);
  assert.equal(isChangeOrderEligibleToApply({ state: { tag: 'Approved' } }), true);
  assert.equal(getChangeOrderIneligibleReason({ state: 'draft' }), undefined);

  assert.equal(isChangeOrderEligibleToApply({ state: 'applied' }), false);
  assert.equal(getChangeOrderIneligibleReason({ state: 'applied' }), 'already_applied');

  assert.equal(isChangeOrderEligibleToApply({ state: 'cancelled' }), false);
  assert.equal(getChangeOrderIneligibleReason({ state: 'cancelled' }), 'cancelled');

  assert.equal(isChangeOrderEligibleToApply({ state: 'unknown' }), false);
  assert.equal(getChangeOrderIneligibleReason({ state: 'unknown' }), 'invalid_state');
});

test('before/after preview distributes hours proportionally across deterministically sorted root tasks', () => {
  const co = {
    id: 11,
    projectId: 5,
    name: 'CO-1 Scope expansion',
    state: 'draft',
    baselineBudget: 10000,
    budgetDelta: 2500,
    revisedBudget: 12500,
    baselinePlannedHours: 100,
    plannedHoursDelta: 40,
    revisedPlannedHours: 140,
    rateDeltaPercent: 5,
  };
  const tasks = [
    { id: 20, sequence: 20, name: 'Build', plannedHours: 70, parentId: null },
    { id: 10, sequence: 10, name: 'Design', plannedHours: 30, parentId: null },
    { id: 30, sequence: 5, name: 'Subtask', plannedHours: 15, parentId: 10 },
  ];

  const preview = buildChangeOrderApplyPreview(co, tasks, null, {
    currencyCode: 'EUR',
    hourAllocationMode: 'proportional',
  });

  assert.equal(preview.eligible, true);
  assert.equal(preview.beforeBudget, 10000);
  assert.equal(preview.afterBudget, 12500);
  assert.equal(preview.beforePlannedHours, 100);
  assert.equal(preview.afterPlannedHours, 140);
  assert.equal(preview.baselineDrifted, false);
  assert.equal(preview.noTasksWarning, false);
  assert.deepEqual(preview.taskAdjustments, [
    { taskId: '10', taskName: 'Design', beforeHours: 30, deltaHours: 12, afterHours: 42 },
    { taskId: '20', taskName: 'Build', beforeHours: 70, deltaHours: 28, afterHours: 98 },
  ]);
});

test('proportional allocation splits evenly when root tasks have zero planned hours', () => {
  const tasks = [
    { id: 1, sequence: 1, name: 'Discovery', plannedHours: 0 },
    { id: 2, sequence: 2, name: 'Delivery', plannedHours: 0 },
    { id: 3, sequence: 3, name: 'Handover', plannedHours: 0 },
  ];
  const adjustments = computeTaskHourAdjustments(tasks, 10, 'proportional', null);
  assert.deepEqual(
    adjustments.map((item) => ({ id: item.taskId, after: item.afterHours })),
    [
      { id: '1', after: 3.33 },
      { id: '2', after: 3.33 },
      { id: '3', after: 3.34 },
    ],
  );
});

test('target_task mode assigns all extra hours to the chosen task and clamps negative deltas at zero', () => {
  const tasks = [
    { id: 10, name: 'Design', plannedHours: 30 },
    { id: 20, name: 'QA', plannedHours: 10 },
  ];

  const positive = computeTaskHourAdjustments(tasks, 25, 'target_task', '20');
  assert.deepEqual(positive, [
    { taskId: '20', taskName: 'QA', beforeHours: 10, deltaHours: 25, afterHours: 35 },
  ]);

  const negative = computeTaskHourAdjustments(tasks, -50, 'target_task', '20');
  assert.deepEqual(negative, [
    { taskId: '20', taskName: 'QA', beforeHours: 10, deltaHours: -10, afterHours: 0 },
  ]);
});

test('preview detects baseline drift and flags projects with no tasks', () => {
  const co = {
    id: 12,
    name: 'CO-2 Adjustment',
    state: 'approved',
    baselineBudget: 10000,
    budgetDelta: 1000,
    revisedBudget: 11000,
    baselinePlannedHours: 100,
    plannedHoursDelta: 15,
    revisedPlannedHours: 115,
    rateDeltaPercent: 0,
  };
  const baseline = {
    currentBudget: 12500,
    currentPlannedHours: 120,
  };

  const preview = buildChangeOrderApplyPreview(co, [], baseline, { currencyCode: 'USD' });
  assert.equal(preview.beforeBudget, 12500);
  assert.equal(preview.afterBudget, 11000);
  assert.equal(preview.baselineDrifted, true);
  assert.equal(preview.noTasksWarning, true);
  assert.deepEqual(preview.taskAdjustments, []);
});

test('apply metadata encodes hour allocation mode and validates target task selection', () => {
  assert.equal(buildApplyChangeOrderMetadata(0, 'proportional', null), null);
  assert.equal(
    buildApplyChangeOrderMetadata(12, 'proportional', null),
    JSON.stringify({ hour_allocation_mode: 'proportional' }),
  );
  assert.equal(
    buildApplyChangeOrderMetadata(12, 'target_task', '42'),
    JSON.stringify({ hour_allocation_mode: 'target_task', target_task_id: 42 }),
  );
  assert.throws(() => buildApplyChangeOrderMetadata(12, 'target_task', ''), /target task/i);
});

test('resolveRecordLabel resolves names, handles option wrappers, and falls back safely', () => {
  const labels = new Map([['7', 'Ada Lovelace']]);
  assert.equal(resolveRecordLabel(7, labels), 'Ada Lovelace');
  assert.equal(resolveRecordLabel({ some: 7 }, labels), 'Ada Lovelace');
  assert.equal(resolveRecordLabel(99, labels), '#99');
  assert.equal(resolveRecordLabel(null, labels), '—');
  assert.equal(resolveRecordLabel({ none: [] }, labels), '—');
});

test('ProjectChangeOrdersPanel shows resolved project name, baseline summary, and Apply only on eligible rows', () => {
  Object.assign(globalThis, { React });
  const html = renderToStaticMarkup(
    React.createElement(ProjectChangeOrdersPanel, {
      projectId: '5',
      projectName: 'Platform Rollout',
      currencyCode: 'EUR',
      projectLabels: new Map([['5', 'Platform Rollout']]),
      baseline: {
        originalBudget: 20000,
        currentBudget: 25000,
        originalPlannedHours: 100,
        currentPlannedHours: 120,
      },
      tasks: [{ id: 1, name: 'Core API', plannedHours: 120 }],
      changeOrders: [
        {
          id: 1,
          projectId: 5,
          name: 'CO-1 Discovery',
          state: 'applied',
          budgetDelta: 5000,
          revisedBudget: 25000,
          plannedHoursDelta: 20,
          revisedPlannedHours: 120,
          rateDeltaPercent: 0,
        },
        {
          id: 2,
          projectId: 5,
          name: 'CO-2 Security Review',
          state: 'draft',
          budgetDelta: 3000,
          revisedBudget: 28000,
          plannedHoursDelta: 15,
          revisedPlannedHours: 135,
          rateDeltaPercent: 2.5,
        },
        {
          id: 3,
          projectId: 5,
          name: 'CO-3 Dropped Scope',
          state: 'cancelled',
          budgetDelta: -1000,
          revisedBudget: 24000,
          plannedHoursDelta: -10,
          revisedPlannedHours: 110,
          rateDeltaPercent: 0,
        },
      ],
      onNewChangeOrder: () => {},
      onApplyChangeOrder: async () => {},
    }),
  );

  assert.match(html, /Platform Rollout/);
  assert.match(html, /CO-1 Discovery/);
  assert.match(html, /CO-2 Security Review/);
  assert.match(html, /apply-change-order-2/);
  assert.doesNotMatch(html, /apply-change-order-1/);
  assert.doesNotMatch(html, /apply-change-order-3/);
  assert.match(html, /Project baseline/);
});
