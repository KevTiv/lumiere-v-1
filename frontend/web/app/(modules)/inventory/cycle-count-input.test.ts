import assert from "node:assert/strict";
import test from "node:test";
import {
  CYCLE_COUNT_PERMISSIONS,
  assertCycleCountScope,
  cycleCountId,
  cycleCountQuantity,
  prepareCycleCountLine,
} from "./cycle-count-input";

import {
  countAssignees,
  countFilter,
  countProducts,
  inCountCompany,
  prepareCountPlan,
  previewRotation,
  verifiedPlanId,
  type CountProduct,
} from "./cycle-count-plan";
import { scheduleFor } from "./cycle-count-schedule";
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json";

const message = "Invalid count";
const input = {
  cycleCountId: "90071992547409931",
  productId: "90071992547409932",
  locationId: "90071992547409933",
  uomId: "90071992547409934",
  stockUomId: "90071992547409934",
  quantity: "0.125",
};

test("count input preserves large native IDs and its exact stock unit", () => {
  const result = prepareCycleCountLine(input, message);
  assert.equal(result.cycleCountId, 90071992547409931n);
  assert.equal(result.params.productId, 90071992547409932n);
  assert.equal(result.params.locationId, 90071992547409933n);
  assert.equal(result.params.uomId, 90071992547409934n);
  assert.equal(result.params.qtyCounted, 0.125);
  assert.equal(prepareCycleCountLine({ ...input, quantity: "0" }, message).params.qtyCounted, 0);
});

test("blank, negative and nonfinite count values never become zero", () => {
  for (const value of [
    "",
    " ",
    "bad",
    "-1",
    "0x10",
    "Infinity",
    "1e999",
    NaN,
    Infinity,
    -1,
    null,
    undefined,
    false,
    {},
  ]) {
    assert.throws(() => cycleCountQuantity(value, message), /Invalid count/);
  }
  assert.equal(cycleCountQuantity("1e-3", message), 0.001);
});

test("missing, fractional, unsafe or out-of-range record IDs cannot dispatch", () => {
  for (const value of ["", "0", "-1", "1.5", Number.MAX_SAFE_INTEGER + 1, "18446744073709551616", null]) {
    assert.throws(() => cycleCountId(value, message), /Invalid count/);
  }
});

test("a different or missing stock unit cannot silently change the counted quantity meaning", () => {
  assert.throws(() => prepareCycleCountLine({ ...input, stockUomId: 5n }, message), /Invalid count/);
  assert.throws(() => prepareCycleCountLine({ ...input, stockUomId: undefined }, message), /Invalid count/);
});

test("scope assertions reject unmount, company/account changes and permission revocation", () => {
  const expected = { organizationId: "1", companyId: "2", actorId: "reader" };
  const current = { ...expected, mounted: true, allowed: true };
  assert.doesNotThrow(() => assertCycleCountScope(expected, current, message));
  for (const change of [
    { mounted: false },
    { allowed: false },
    { organizationId: "3" },
    { companyId: "3" },
    { companyId: "" },
    { actorId: "other" },
    { actorId: "" },
  ]) {
    assert.throws(() => assertCycleCountScope(expected, { ...current, ...change }, message), /Invalid count/);
  }
});

test("count operations keep their native permission resources and actions", () => {
  assert.deepEqual(CYCLE_COUNT_PERMISSIONS, {
    plan: { resource: "stock_cycle_count", action: "create" },
    start: { resource: "stock_cycle_count", action: "write" },
    line: { resource: "stock_count_sheet", action: "create" },
    validate: { resource: "stock_cycle_count", action: "write" },
    post: { resource: "stock_cycle_count", action: "write" },
  });
});

const scope = { organizationId: 1n, companyId: 2n };
const products: CountProduct[] = Array.from({ length: 6 }, (_, index) => ({
  value: String(index + 1),
  label: "Item " + (index + 1),
  category: index < 3 ? "10" : "20",
  priority: 0,
  tracking: "none",
  uomId: "8",
}));
const rotation = {
  locations: ["9", "10"],
  products,
  counts: [],
  start: "2027-01-04",
  days: 3,
  perDay: 2,
  weekdays: true,
  frequency: "weekly",
} as const;

test("draft scope and stock unit are read back by exact request within the selected company", () => {
  const identity = "af".repeat(32);
  const plan = prepareCountPlan(
    {
      locationId: "8",
      products: ["3", "5", "7"],
      categories: [],
      due: "2027-01-04",
    },
    {
      name: "Recount",
      mode: "product",
      frequency: "weekly",
      owner: "user/" + identity,
      percentage: "5",
      tolerance: "0.5",
    },
    "proof",
    message,
  );
  const row = {
    ...plan.params,
    id: "90071992547409932",
    organizationId: 1,
    companyId: 2,
    locationId: 8,
    state: "draft",
    userId: identity,
    nextCountDate: "2027-01-04T00:00:00Z",
  };
  const wire = stdbParamsToJson(plan.params, "CreateCycleCountPlanParams");
  assert.deepEqual(wire.product_ids, [3, 5, 7]);
  assert.deepEqual(wire.user_id, { some: { __identity__: "0x" + identity } });
  assert.equal(verifiedPlanId([{ ...row, companyId: 3 }, row], scope, plan), row.id);
  for (const change of [
    { companyId: 3 },
    { userId: null },
    { nextCountDate: null },
    { productIds: [3] },
    { metadata: "other" },
    { tolerancePercentage: 9 },
  ]) {
    assert.equal(verifiedPlanId([{ ...row, ...change }], scope, plan), undefined);
  }
  assert.equal(verifiedPlanId([row, row], scope, plan), undefined);
  assert.equal(
    prepareCycleCountLine({ ...input, lotId: "90071992547409935" }, message).params.lotId,
    90071992547409935n,
  );
});

test("legacy empty lists are all products, restricted scopes and redaction never widen", () => {
  const all = { product_ids: [], product_category_ids: [], count_by: "product" };
  const item = products[0]!;
  assert.ok(countFilter(all)?.includes(item));
  assert.ok(countFilter({ ...all, product_category_ids: [10] })?.includes(item));
  assert.equal(countFilter({ ...all, product_category_ids: [20] })?.includes(item), false);
  assert.equal(countFilter({ ...all, product_ids: [7] })?.includes(item), false);
  assert.equal(countFilter({ productIds: [] }), undefined);
  assert.equal(countFilter({ ...all, product_ids: [null] }), undefined);
  assert.equal(inCountCompany({ organizationId: 1, companyId: null }, scope), true);
  assert.equal(inCountCompany({ organizationId: 1, companyId: 5 }, scope), false);
  assert.equal(inCountCompany({ organizationId: 3, companyId: 2 }, scope), false);
  const identity = "ab".repeat(32);
  const user = {
    identity,
    name: "Jean",
    isActive: true,
    membership: { organizationId: 1, companyId: 2, isActive: true, userIdentity: identity },
  };
  const team = { organizationId: 1, id: "9", name: "Team", isActive: true };
  assert.deepEqual(
    countAssignees(
      [user, { ...user, isActive: false }, { ...user, membership: { ...user.membership, companyId: 3 } }],
      [team, { ...team, organizationId: 3 }],
      scope,
    ),
    [
      { value: "user/" + identity, label: "Jean" },
      { value: "team/9", label: "Team" },
    ],
  );
  const product = {
    organizationId: 1,
    id: 2,
    name: "Feed",
    active: true,
    categId: 10,
    uomId: 8,
    type: "storable",
    tracking: "none",
  };
  const units = [{ id: 8, name: "Bag", organizationId: 1, isActive: true }];
  assert.deepEqual(
    countProducts(
      [product, { ...product, id: 3, type: "service" }, { ...product, id: 4, active: false }],
      units,
      scope,
    ).map((p) => p.value),
    ["2"],
  );
});

test("six plans cover two locations and twelve pairs once across three days", () => {
  const plan = previewRotation({ ...rotation, locations: [...rotation.locations], counts: [] });
  assert.ok(plan);
  assert.equal(plan.batches.length, 6);
  assert.equal(
    new Set(plan.batches.flatMap((batch) => batch.products.map((id) => batch.locationId + "/" + id))).size,
    12,
  );
  assert.equal(plan.overflow, 0);
  const drafts = plan.batches.map((batch) => ({
    state: "draft",
    countBy: "rotation",
    locationId: batch.locationId,
    productIds: batch.products,
    productCategoryIds: [],
    nextCountDate: batch.due,
  }));
  for (const start of ["2027-01-04", "2027-02-04"]) {
    const replay = previewRotation({
      ...rotation,
      locations: [...rotation.locations],
      start,
      counts: drafts,
    });
    assert.deepEqual(replay, { batches: [], blocked: 12, overflow: 0, upcoming: 0 });
  }
  const retry = previewRotation({
    ...rotation,
    locations: [...rotation.locations],
    counts: drafts.slice(0, 2),
  });
  assert.deepEqual(retry?.batches, plan.batches.slice(2));
});

test("rotation respects working days, priority, capacity, open scopes and verified completions", () => {
  const history = [
    { locationId: "9", state: "in_progress", productIds: [], productCategoryIds: [20] },
    {
      locationId: "9",
      state: "posted",
      countBy: "rotation",
      lastCountDate: "2027-01-04",
      productIds: ["1"],
      productCategoryIds: [],
    },
  ];
  const planned = previewRotation({
    ...rotation,
    products: products.map((p) => (p.value === "3" ? { ...p, priority: 2 } : p)),
    locations: ["9"],
    counts: history,
    start: "2027-01-08",
    perDay: 1,
  });
  assert.deepEqual(planned, {
    batches: [{ locationId: "9", products: ["3"], categories: [], due: "2027-01-08" }],
    blocked: 3,
    overflow: 1,
    upcoming: 1,
  });
  assert.equal(previewRotation({ ...rotation, locations: ["9"], counts: [], perDay: 0 }), null);
  assert.equal(previewRotation({ ...rotation, locations: ["9"], counts: [], start: "2027-02-30" }), null);
  assert.equal(
    previewRotation({ ...rotation, locations: ["9"], counts: [{ locationId: "9", state: "draft" }] }),
    null,
  );
});

const settings = { zone: "Africa/Kigali", time: "08:00", remaining: 3, weekdays: true };
const assigned = {
  name: "Weekly",
  mode: "rotation",
  frequency: "weekly",
  owner: "user/" + "ab".repeat(32),
  percentage: "5",
  tolerance: "0",
  schedule: settings,
} as const;
const batch = { locationId: "8", products: ["5"], categories: [], due: "2027-01-04" };

test("scheduling requires explicit opt-in, a person, a valid local clock and a bounded cadence", () => {
  const manual = prepareCountPlan(batch, { ...assigned, schedule: undefined }, "proof", message);
  assert.equal(manual.params.metadata, "count-request:proof");
  for (const change of [
    { owner: "" },
    { owner: "team/8" },
    { frequency: "yearly" },
    { mode: "product" },
  ] as const) {
    assert.throws(() => prepareCountPlan(batch, { ...assigned, ...change }, "proof", message));
  }
  for (const change of [
    { time: "24:00" },
    { time: "08:60" },
    { zone: "Bogus" },
    { remaining: 0 },
    { remaining: 13 },
    { remaining: 1.2 },
  ]) {
    const schedule = { ...settings, ...change };
    assert.throws(() => prepareCountPlan(batch, { ...assigned, schedule }, "proof", message));
  }
});

test("only complete server receipts verify scheduled drafts and expose current rotation controls", () => {
  const plan = prepareCountPlan(batch, assigned, "proof/8/2027-01-04", message);
  const receipt = {
    due: Date.parse("2027-01-04T06:00:00Z") * 1000,
    paused: false,
    notified: null,
    escalated: null,
    successor: null,
  };
  const metadata = (fields = {}) => plan.params.metadata + "\n" + JSON.stringify({ ...receipt, ...fields });
  const row = {
    ...plan.params,
    id: "90071992547409932",
    organizationId: 1,
    companyId: 2,
    locationId: 8,
    state: "draft",
    userId: "ab".repeat(32),
    metadata: metadata(),
    nextCountDate: "2027-01-04T00:00:00Z",
  };
  assert.equal(verifiedPlanId([row], scope, plan), row.id);
  assert.equal(verifiedPlanId([{ ...row, metadata: plan.params.metadata }], scope, plan), undefined);
  assert.equal(scheduleFor(row, scope)?.id, BigInt(row.id));
  assert.equal(scheduleFor({ ...row, metadata: metadata({ paused: true }) }, scope)?.paused, true);
  assert.equal(scheduleFor({ ...row, state: "posted" }, scope)?.remaining, 3);
  for (const change of [
    { metadata: metadata({ successor: 4 }) },
    { metadata: metadata({ due: null }) },
    { metadata: row.metadata + "\nextra" },
    { metadata: "count-request:proof" },
    { companyId: 3 },
    { organizationId: 2 },
    { state: "cancelled" },
  ])
    assert.equal(scheduleFor({ ...row, ...change }, scope), undefined);
});
