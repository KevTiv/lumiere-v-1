import assert from "node:assert/strict"
import test from "node:test"
import {
  LAYOUT_PREFIX,
  dashboardAudience,
  parseDashboardAudience,
  publishedDashboard,
  reconcilePlacements,
  viewerDashboard,
} from "./dashboard-publication"

const large = "9007199254740993"
const widgets = [
  { id: large, name: "Shop Sales", model: "shop_sales_rwf", width: 4, positionY: 0 },
  { id: "2", name: "Orders", model: "sale_order", width: 6, positionY: 1 },
]
const dashboard = {
  id: 8,
  companyId: "9",
  widgetIds: [large, 2],
  shareWith: [],
  shareWithGroups: ["7"],
}
const initial = [
  { widgetId: large, width: 4 },
  { widgetId: "2", width: 6 },
]
const latest = [
  { widgetId: "2", width: 8 },
  { widgetId: large, width: 12 },
]
const metadata =
  LAYOUT_PREFIX +
  JSON.stringify({
    original: "legacy",
    versions: [
      { revision: 0, placements: initial },
      { revision: 1, placements: latest },
    ],
  })

test("one saved insight retains its ID and independent sizes and order in each placement", () => {
  const overview = publishedDashboard(dashboard, widgets)
  const sales = publishedDashboard({ ...dashboard, metadata }, widgets)
  assert.deepEqual(overview.placements, initial)
  assert.deepEqual(sales.placements, latest)
  assert.deepEqual(
    sales.widgets.map((row) => [row.id, row.width, row.positionY]),
    [
      ["2", 8, 0],
      [large, 12, 1],
    ],
  )
  assert.equal(widgets[0]?.width, 4)
  assert.equal(sales.canPublish, true)
  assert.equal(sales.revision, 1)
  assert.deepEqual(reconcilePlacements(sales.placements, sales.history[0]!.placements), initial)
})

test("rollback cannot revive hidden or deleted definitions and keeps new attachments", () => {
  const changed = publishedDashboard({ ...dashboard, metadata, widgetIds: ["2", "3"] }, [
    ...widgets,
    { id: "3", width: 12 },
  ])
  assert.deepEqual(changed.placements, [
    { widgetId: "2", width: 8 },
    { widgetId: "3", width: 12 },
  ])
  assert.deepEqual(reconcilePlacements(changed.placements, changed.history[0]!.placements), [
    { widgetId: "2", width: 6 },
    { widgetId: "3", width: 12 },
  ])
  const missing = publishedDashboard({ ...dashboard, metadata }, widgets.slice(1))
  assert.equal(missing.canPublish, false)
  assert.ok(!missing.widgets.some((widget) => widget.id === large))
})

test("declines malformed history, incomplete audience, missing company or unsafe IDs", () => {
  for (const patch of [
    { metadata: LAYOUT_PREFIX + "invalid" },
    { shareWithGroups: undefined },
    { shareWith: ["user"] },
    { companyId: null },
    { widgetIds: [Number(large), 2] },
    { widgetIds: ["2", "2"] },
  ])
    assert.equal(publishedDashboard({ ...dashboard, ...patch }, widgets).canPublish, false)
  const user = "a".repeat(64)
  assert.deepEqual(parseDashboardAudience(user + ", " + user, "7, " + large), {
    expectedUsers: [user],
    expectedGroups: ["7", large],
  })
  assert.equal(dashboardAudience({ share_with: [], share_with_groups: ["01"] }), null)
  assert.equal(parseDashboardAudience("", "18446744073709551616"), null)
  const layout = publishedDashboard(dashboard, widgets)
  const changed = publishedDashboard({ ...dashboard, shareWith: [user] }, widgets)
  assert.notEqual(layout.fingerprint, changed.fingerprint)
})

test("team publication preserves the viewer’s chosen order and widths, and reset follows the team", () => {
  const team = publishedDashboard({ ...dashboard, metadata }, widgets)
  const mine = [{ source: "saved", widgetId: large, width: 6 }]
  const view = viewerDashboard(team, mine)
  assert.deepEqual(
    view.widgets.map((row) => [row.id, row.width]),
    [
      [large, 6],
      ["2", 8],
    ],
  )
  assert.deepEqual(viewerDashboard(team, []).placements, latest)
  assert.deepEqual(
    viewerDashboard(team, [{ source: "saved", widgetId: "3", width: 12 }]).placements,
    latest,
  )
})
