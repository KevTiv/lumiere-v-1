import assert from "node:assert/strict"
import test from "node:test"
import {
  selectedMapLayer,
  specialistHandoff,
  specialistReturnHref,
  type SpecialistAccess,
} from "./specialist-navigation"

const access: SpecialistAccess = {
  identity: "operator",
  organizationId: 4,
  companyId: 7,
  companyIds: [7, 8],
  profile: "finance-alpha",
  firstOrg: false,
  admin: true,
  ready: true,
  canRead: () => true,
}

const journeys = [
  ["/approvals", "task=82", "/ai-action-drafts", "ai_action_draft"],
  ["/ai-harness", "tab=red-action-drafts&runId=21", "/ai-action-drafts", "dashboard:analytics"],
  ["/fleet", "", "/map?layer=vehicle", "fleet_vehicle"],
  ["/inventory", "tab=warehouses&filter=id%3A15", "/map?layer=warehouse", "warehouse"],
  ["/warehouse", "tab=warehouses&filter=id%3A15", "/map?layer=warehouse", "warehouse"],
  ["/pos", "tab=admin&terminal=83", "/map?layer=pos", "pos_terminal"],
  [
    "/reports",
    "tab=reports&period=7d&periodTimeZone=Africa%2FKigali&filter=id%3A99",
    "/trackers?period=7d&periodTimeZone=Africa%2FKigali",
    "dashboard_widget",
  ],
  ["/accounting", "tab=journal-entries", "/presentation-preview", "account_move"],
  [
    "/sales/orders/35",
    "history=activity&historyCompany=7&historyEvent=org%3A9007199254740993&tab=orders",
    "/forensics?area=sales&historyCompany=7&historyEvent=org%3A9007199254740993",
    "admin:audit-log",
  ],
] as const

test("each contextual action carries only destination filters and restores the original work", () => {
  for (const [pathname, search, href] of journeys) {
    const next = specialistHandoff(pathname, search, access)
    assert.ok(next, pathname)
    assert.equal(next.href, href)
    assert.equal(
      specialistReturnHref(next.origin, href.split("?")[0]!, access),
      pathname + (search ? "?" + search : ""),
    )
    assert.equal(specialistReturnHref(next.origin, "/messages", access), null)
  }
})

test("first-org policy, admission, read grants and company membership also apply on return", () => {
  for (const [pathname, search, href, permission] of journeys) {
    const next = specialistHandoff(pathname, search, access)!
    const isActivityLog = href.startsWith("/forensics")
    const denied = [
      { ...access, ready: false },
      ...(isActivityLog ? [{ ...access, firstOrg: true, admin: false }] : [{ ...access, firstOrg: true }]),
      { ...access, companyIds: [8] },
      { ...access, identity: null },
      { ...access, canRead: (resource: string) => resource !== permission },
    ]
    for (const subject of denied) {
      assert.equal(specialistHandoff(pathname, search, subject), null, pathname)
    }
    for (const subject of [
      ...denied,
      { ...access, identity: "other" },
      { ...access, companyId: 8 },
      { ...access, organizationId: 6 },
    ]) {
      assert.equal(specialistReturnHref(next.origin, href.split("?")[0]!, subject), null, pathname)
    }
    if (isActivityLog) {
      assert.equal(specialistHandoff(pathname, search, { ...access, firstOrg: true, admin: true })?.href, href)
    }
  }
})

test("activity retains exact authorized events only from an audited area", () => {
  for (const area of ["accounting", "sales", "purchasing", "inventory"]) {
    assert.equal(specialistHandoff("/" + area, "history=activity", access)?.href, "/forensics?area=" + area)
    assert.equal(specialistHandoff("/" + area, "history=activity", { ...access, admin: false }), null)
  }
  assert.equal(specialistHandoff("/warehouse", "history=activity", access)?.href, "/forensics?area=inventory")
  assert.equal(specialistHandoff("/products", "history=activity", access)?.href, "/forensics?area=inventory")
  for (const query of [
    "historyCompany=8&historyEvent=3",
    "historyCompany=7",
    "historyEvent=8",
    "historyCompany=7&historyEvent=org%3A0",
  ]) {
    assert.equal(specialistHandoff("/sales", "history=activity&" + query, access), null)
  }
  for (const path of [
    "/reports",
    "/messages",
    "/iot",
    "/helpdesk",
    "/sales/../other",
    "//sales",
    "/sales/%2e%2e",
  ]) {
    assert.equal(specialistHandoff(path, "history=activity", access), null)
  }
})

test("omit unrelated tabs, inaccessible targets and invalid periods", () => {
  for (const [pathname, query] of [
    ["/fleet", "tab=fleet-service-records"],
    ["/pos", "tab=register"],
    ["/warehouse", "tab=lots"],
    ["/ai-harness", "tab=report-composer"],
    ["/reports", "period=invalid"],
    ["/reports", "period=7d&periodTimeZone=not-a-zone"],
    ["/accounting", "tab=invoices"],
    ["/fleet/vehicles/1", ""],
  ] as const) {
    assert.equal(specialistHandoff(pathname, query, access), null)
  }
  assert.equal(specialistHandoff("/accounting", "tab=journal-entries", { ...access, admin: false }), null)
  for (const blocked of ["module:fleet", "module:map"]) {
    assert.equal(
      specialistHandoff("/fleet", "", { ...access, canRead: (resource) => resource !== blocked }),
      null,
    )
  }
})

test("a copied layer link never enables unknown or inaccessible map resources", () => {
  for (const [layer, module, table] of [
    ["warehouse", "module:inventory", "warehouse"],
    ["pos", "module:pos", "pos_terminal"],
    ["vehicle", "module:fleet", "fleet_vehicle"],
  ] as const) {
    assert.equal(selectedMapLayer(layer, access.canRead), layer)
    assert.equal(
      selectedMapLayer(layer, (key) => key !== module),
      null,
    )
    assert.equal(
      selectedMapLayer(layer, (key) => key !== table),
      null,
    )
  }
  assert.equal(selectedMapLayer("unknown", access.canRead), null)
})
