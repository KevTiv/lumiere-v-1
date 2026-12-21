import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAllocationRequestId,
  buildOmnichannelAllocationMetadata,
  parsePersistedAllocationPlan,
  planOrderAllocation,
  rankAllocationWarehouses,
  type AllocationWarehouseInput,
} from './allocation-preview';

const sampleWarehouses: AllocationWarehouseInput[] = [
  {
    id: '20',
    code: 'KGL-HUB',
    name: 'Kigali Hub',
    lotStockId: '200',
    sequence: 10,
    active: true,
    resupplyWhIds: [],
  },
  {
    id: '10',
    code: 'MAIN',
    name: 'Main Warehouse',
    lotStockId: '100',
    sequence: 10,
    active: true,
    resupplyWhIds: ['20', '30'],
  },
  {
    id: '30',
    code: 'NBO-OVF',
    name: 'Nairobi Overflow',
    lotStockId: '300',
    sequence: 20,
    active: true,
    resupplyWhIds: [],
  },
  {
    id: '99',
    code: 'ARCH',
    name: 'Archived Warehouse',
    lotStockId: '990',
    sequence: 1,
    active: false,
    resupplyWhIds: [],
  },
];

test('rankAllocationWarehouses orders primary/resupply deterministically and excludes inactive warehouses', () => {
  const direct = rankAllocationWarehouses(sampleWarehouses, '10', 'direct');
  assert.deepEqual(
    direct.map((w) => w.warehouseId),
    ['10', '20', '30'],
  );

  // Explicit priority override flips order deterministically.
  const overridden = rankAllocationWarehouses(
    sampleWarehouses,
    '10',
    'web',
    new Map([
      ['30', 1],
      ['20', 2],
      ['10', 3],
    ]),
  );
  assert.deepEqual(
    overridden.map((w) => w.warehouseId),
    ['30', '20', '10'],
  );
});

test('planOrderAllocation splits across warehouses and creates bounded backorder with exact conservation', () => {
  const plan = planOrderAllocation({
    orderId: '501',
    primaryWarehouseId: '10',
    channel: 'direct',
    allowSplit: true,
    allowBackorder: true,
    warehouses: sampleWarehouses,
    quants: [
      { productId: '701', locationId: '100', quantity: 6, reservedQuantity: 2 }, // 4 avail
      { productId: '701', locationId: '200', quantity: 3, reservedQuantity: 0 }, // 3 avail
      { productId: '701', locationId: '300', quantity: 2, reservedQuantity: 1 }, // 1 avail
    ],
    lines: [
      {
        lineId: '1',
        productId: '701',
        productName: 'Solar Inverter 5kW',
        requestedQty: 11,
        sequence: 10,
      },
    ],
  });

  assert.equal(plan.conserved, true);
  assert.equal(plan.blockedShortfall, false);
  assert.equal(plan.totalRequestedQty, 11);
  assert.equal(plan.totalAllocatedQty, 8);
  assert.equal(plan.totalBackorderedQty, 3);
  assert.equal(plan.lines.length, 1);
  assert.deepEqual(
    plan.lines[0].splits.map((s) => [s.warehouseId, s.reservedQty, s.availableAfter]),
    [
      ['10', 4, 0],
      ['20', 3, 0],
      ['30', 1, 0],
    ],
  );
  assert.equal(plan.lines[0].backorder?.warehouseId, '10');
  assert.equal(plan.lines[0].backorder?.backorderedQty, 3);
  assert.match(plan.lines[0].backorder?.rationale ?? '', /bounded backorder/);
});

test('planOrderAllocation flags blockedShortfall when backorders are disabled', () => {
  const plan = planOrderAllocation({
    orderId: '502',
    primaryWarehouseId: '10',
    channel: 'store',
    allowSplit: false,
    allowBackorder: false,
    warehouses: sampleWarehouses,
    quants: [{ productId: '701', locationId: '100', quantity: 2, reservedQuantity: 0 }],
    lines: [
      {
        lineId: '1',
        productId: '701',
        productName: 'Battery Pack',
        requestedQty: 5,
        sequence: 10,
      },
    ],
  });

  assert.equal(plan.blockedShortfall, true);
  assert.equal(plan.totalAllocatedQty, 0);
  assert.equal(plan.totalBackorderedQty, 5);
  assert.equal(plan.conserved, true);
});

test('parsePersistedAllocationPlan parses Rust omnichannel_allocation metadata JSON accurately', () => {
  const rawMetadata = JSON.stringify({
    omnichannel_allocation: {
      schema_version: 1,
      request_id: 'alloc-ui:501:web:r0:s1:b1',
      order_id: 501,
      channel: 'web',
      primary_warehouse_id: 10,
      status: 'reserved',
      allow_split: true,
      allow_backorder: true,
      pickings_created: false,
      total_requested_qty: 5,
      total_allocated_qty: 4,
      total_backordered_qty: 1,
      lines: [
        {
          line_id: 1,
          product_id: 701,
          product_name: 'Solar Inverter',
          requested_qty: 5,
          allocated_qty: 4,
          backordered_qty: 1,
          splits: [
            {
              warehouse_id: 10,
              warehouse_code: 'MAIN',
              warehouse_name: 'Main Warehouse',
              location_id: 100,
              priority_rank: 1,
              reserved_qty: 4,
              available_before: 4,
              available_after: 0,
              rationale: 'Primary warehouse covered 4 of 5',
            },
          ],
          backorder: {
            warehouse_id: 10,
            warehouse_code: 'MAIN',
            warehouse_name: 'Main Warehouse',
            backordered_qty: 1,
            rationale: '1 unit placed on bounded backorder',
          },
        },
      ],
      routing_summary: ['Solar Inverter: 4 reserved, 1 backordered'],
    },
  });

  const parsed = parsePersistedAllocationPlan(rawMetadata);
  assert.ok(parsed);
  assert.equal(parsed.source, 'persisted');
  assert.equal(parsed.status, 'reserved');
  assert.equal(parsed.totalAllocatedQty, 4);
  assert.equal(parsed.totalBackorderedQty, 1);
  assert.equal(parsed.conserved, true);
  assert.equal(parsed.lines[0].splits[0].warehouseCode, 'MAIN');
  assert.equal(parsed.lines[0].backorder?.backorderedQty, 1);

  const reqId = buildAllocationRequestId('501', 'web', '3', true, true);
  assert.equal(reqId, 'alloc-ui:501:web:r3:s1:b1');
  const encoded = JSON.parse(
    buildOmnichannelAllocationMetadata({
      requestId: reqId,
      allowSplit: true,
      allowBackorder: true,
    }),
  ) as { request_id: string; action: string; allow_split: boolean; allow_backorder: boolean };
  assert.equal(encoded.request_id, reqId);
  assert.equal(encoded.action, 'allocate');
});
