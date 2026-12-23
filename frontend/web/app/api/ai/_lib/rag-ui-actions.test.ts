import assert from "node:assert/strict"
import test from "node:test"

import { ALPHA_ASSISTANT_CAPABILITIES } from "@lumiere/query-hooks/assistant-actions"
import type { FieldAccessContext } from "@lumiere/stdb/server"
import { serverRagUiActionOffers } from "./rag-ui-actions"

const actor = "a".repeat(64)
function authority(overrides: Partial<FieldAccessContext> = {}) {
  return {
    identityHex: actor,
    organizationId: 7,
    fieldAccess: {
      organizationId: 7,
      identityHex: actor,
      roleId: 2,
      roleName: "sales-reader",
      isSuperuser: false,
      rolePermissions: ["module:sales:read", "sale_order:read", "personal_page:write"],
      fieldPermissions: [],
      ...overrides,
    } satisfies FieldAccessContext,
  }
}

test("server offers come from the shared catalog and current native permissions", () => {
  const offers = serverRagUiActionOffers(authority())
  assert.ok(offers.some((offer) => offer.capability_key === "sales.order.open"))
  assert.ok(!offers.some((offer) => offer.kind === "open_form"))
  assert.ok(offers.every((offer) => offer.capability_key.startsWith("sales.")))
  for (const offer of offers) {
    const native = ALPHA_ASSISTANT_CAPABILITIES.find(
      (capability) => capability.key === offer.capability_key,
    )
    assert.equal(offer.kind, native?.kind)
    assert.deepEqual(
      Object.keys(offer).sort(),
      native?.entityType
        ? ["capability_key", "entity_type", "kind", "label"]
        : ["capability_key", "kind", "label"],
    )
  }
})

test("form offers require current create permission and organization denials win", () => {
  const access = authority({
    rolePermissions: [
      "module:sales:read",
      "sale_order:read",
      "sale_order:create",
    ],
  })
  assert.ok(
    serverRagUiActionOffers(access).some(
      (offer) => offer.capability_key === "sales.order.create",
    ),
  )
  access.fieldAccess.orgPermissions = [
    { resource: "sale_order", action: "create", allow: false },
  ]
  assert.ok(
    !serverRagUiActionOffers(access).some(
      (offer) => offer.capability_key === "sales.order.create",
    ),
  )
  access.fieldAccess.orgPermissions = [
    { resource: "module:sales", action: "read", allow: false },
  ]
  assert.deepEqual(serverRagUiActionOffers(access), [])
})

test("missing or foreign session policy produces no proposals and no hidden modules are offered", () => {
  assert.deepEqual(
    serverRagUiActionOffers({ identityHex: actor, organizationId: 7 }),
    [],
  )
  assert.deepEqual(
    serverRagUiActionOffers(authority({ identityHex: "b".repeat(64) })),
    [],
  )
  assert.deepEqual(
    serverRagUiActionOffers(authority({ organizationId: 8 })),
    [],
  )
  const all = serverRagUiActionOffers(authority({ isSuperuser: true }))
  const keys = new Set(all.map(({ capability_key }) => capability_key))
  assert.equal(keys.has("reports.private_expense_summary.navigate"), false)
  for (const { key, module } of ALPHA_ASSISTANT_CAPABILITIES) {
    if (module === "farm-batches" || key.startsWith("distributor.exception."))
      assert.equal(keys.has(key), false, key)
    else if (!key.endsWith(".list") && !key.endsWith(".review"))
      assert.ok(keys.has(key), key)
  }
  assert.ok(all.length <= 128)
  assert.ok(
    !all.some((offer) =>
      /helpdesk|messages|iot|payroll|rental|gps|execute/.test(
        offer.capability_key,
      ),
    ),
  )
})

test("the full offer budget keeps scoped queues, current lists and exact supported records", () => {
  const owner = authority({ isSuperuser: true })
  const page = { moduleId: "hr", widgets: [] }
  const offers = serverRagUiActionOffers(owner, page, true, true)
  const keys = offers.map(({ capability_key }) => capability_key)
  assert.ok(keys.length <= 128)
  assert.deepEqual(keys.slice(-2), ["hr.page.edit", "hr.widget.add"])
  for (const key of [
    "inventory.move.open",
    "manufacturing.order.open",
    "workflows.version.list",
    "distributor.exception.list",
    "pos.session.list",
    "proposals.review.navigate",
    "projects.timesheet_review.navigate",
    "hr.leave_review.navigate",
    "hr.leave.list",
    "calendar.event.open",
    "farm.batch.create",
  ])
    assert.ok(keys.includes(key), key)
  assert.ok(keys.includes("hr.leave.open"))
  assert.ok(!keys.includes("distributor.exception.open"))
  for (const [moduleId, recordKeys] of [
    ["workflows", ["workflows.version.open"]],
    ["inventory", ["inventory.move.open"]],
    ["manufacturing", ["manufacturing.order.open"]],
    ["pos", ["pos.session.open"]],
    ["projects", ["projects.project.open", "projects.timesheet.open"]],
    ["hr", ["hr.leave.open"]],
    ["proposals", ["proposals.proposal.open"]],
    ["distributor", ["distributor.exception.open"]],
    ["sales", ["sales.order.open"]],
  ] as const) {
    const offers = serverRagUiActionOffers(
      owner,
      { moduleId, widgets: [] },
      true,
      true,
    )
    assert.ok(offers.length <= 128)
    assert.equal(
      new Set(offers.map((offer) => offer.capability_key)).size,
      offers.length,
    )
    for (const key of recordKeys)
      assert.ok(
        offers.some(
          (offer) =>
            offer.capability_key === key && offer.kind === "open_record",
        ),
        key,
      )
  }
})

test("exact record offers require both module and record read permission", () => {
  for (const [module, key, entity] of [
    ["workflows", "workflows.version.open", "workflow_version"],
    ["pos", "pos.session.open", "pos_session"],
    ["projects", "projects.project.open", "project_project"],
    ["projects", "projects.timesheet.open", "project_timesheet"],
    ["proposals", "proposals.proposal.open", "proposal"],
    ["hr", "hr.leave.open", "hr_leave"],
  ] as const) {
    const surface = `module:${module}:read`
    const record = `${entity}:read`
    const offer = (permissions: string[]) =>
      serverRagUiActionOffers(authority({ rolePermissions: permissions })).find(
        (action) => action.capability_key === key,
      )
    assert.equal(offer([surface]), undefined)
    assert.equal(offer([record]), undefined)
    const action = offer([surface, record])
    assert.equal(action?.kind, "open_record", key)
    assert.equal(action?.entity_type, entity)
    assert.equal(offer([`${entity}:write`, surface]), undefined)
  }
})

test("Distributor can review a live order only within its authorized company workspace", () => {
  const permissions = [
    "module:inventory:read",
    "sale_order:read",
    "module:sales:read",
  ]
  const offers = (
    moduleId: string,
    pack: boolean,
    rolePermissions = permissions,
  ) =>
    serverRagUiActionOffers(
      authority({ rolePermissions }),
      { moduleId, widgets: [] },
      false,
      pack,
    )
  const key = "distributor.exception.open"
  const review = (
    moduleId: string,
    pack: boolean,
    rolePermissions = permissions,
  ) =>
    offers(moduleId, pack, rolePermissions).find(
      (action) => action.capability_key === key,
    )
  assert.equal(review("sales", true), undefined)
  assert.ok(
    offers("sales", true).some(
      (action) => action.capability_key === "sales.order.open",
    ),
  )
  assert.equal(review("distributor", false), undefined)
  assert.equal(
    review("distributor", true, ["module:inventory:read"]),
    undefined,
  )
  assert.equal(review("distributor", true, ["sale_order:read"]), undefined)
  assert.deepEqual(review("distributor", true), {
    capability_key: key,
    entity_type: "sale_order",
    kind: "open_record",
    label: "Review order in Distributor",
  })
})

test("directory reads, pack state and review permissions do not imply one another", () => {
  const access = authority({
    rolePermissions: [
      "module:hr:read",
      "hr_leave:read",
      "module:inventory:read",
      "sale_order:read",
    ],
  })
  const offered = (distributor: boolean) =>
    serverRagUiActionOffers(access, undefined, false, distributor).map(
      ({ capability_key }) => capability_key,
    )
  assert.ok(offered(false).includes("distributor.navigate"))
  assert.ok(!offered(false).includes("distributor.exception.list"))
  assert.ok(offered(true).includes("distributor.exception.list"))
  assert.ok(!offered(true).includes("hr.leave_review.navigate"))
  access.fieldAccess.rolePermissions = [
    ...access.fieldAccess.rolePermissions,
    "hr_leave:approve",
  ]
  assert.ok(offered(true).includes("hr.leave_review.navigate"))
  access.fieldAccess.orgPermissions = [
    { resource: "module:hr", action: "read", allow: false },
  ]
  assert.ok(!offered(true).some((key) => key.startsWith("hr.")))
})

test("farm offers require company scope and independent native permissions", () => {
  const access = authority({
    rolePermissions: ["farm_batch:read", "farm_batch:create"],
  })
  assert.deepEqual(serverRagUiActionOffers(access), [])
  assert.deepEqual(
    serverRagUiActionOffers(access, undefined, true).map(
      ({ capability_key }) => capability_key,
    ),
    ["farm_batches.navigate", "farm.batch.create"],
  )
  access.fieldAccess.rolePermissions = ["farm_batch:read"]
  assert.deepEqual(
    serverRagUiActionOffers(access, undefined, true).map(
      ({ capability_key }) => capability_key,
    ),
    ["farm_batches.navigate"],
  )
  const privileged = authority({ isSuperuser: true })
  const farmOffers = serverRagUiActionOffers(privileged, undefined, true)
  const page = { moduleId: "sales", pageId: "dashboard", widgets: [] }
  const pageOffers = serverRagUiActionOffers(privileged, page, true)
  assert.ok(farmOffers.length <= 128)
  assert.ok(pageOffers.length <= 128)
  const keys = pageOffers.map(({ capability_key }) => capability_key)
  assert.ok(keys.includes("farm_batches.navigate"))
  assert.ok(keys.includes("farm.batch.create"))
  assert.deepEqual(keys.slice(-2), ["sales.page.edit", "sales.widget.add"])
})

test("browser supplied offers and authority cannot change server-owned descriptors", () => {
  const trusted = authority()
  const offers = serverRagUiActionOffers({
    ...trusted,
    ...({
      ui_action_offers: [
        { capability_key: "hidden.execute", href: "/admin", kind: "execute" },
      ],
      permissions: ["*:*"],
    } as object),
  })
  assert.deepEqual(offers, serverRagUiActionOffers(trusted))
})

test("page offers require personal write access even on a readable module", () => {
  const page = { moduleId: "sales", widgets: [] }
  for (const actor of [
    authority({ rolePermissions: ["module:sales:read"] }),
    authority({ rolePermissions: ["*:*"], orgPermissions: [
      { resource: "personal_page", action: "write", allow: false },
    ] }),
  ]) {
    assert.ok(!serverRagUiActionOffers(actor, page).some(
      offer => offer.kind === "edit_page" || offer.kind === "add_widget",
    ))
  }
})

test("trusted current page offers use native permission and bounded approved widget choices", () => {
  const page = {
    moduleId: "sales",
    pageId: "dashboard",
    widgets: [
      { key: "saved:9007199254740993", label: "Orders by status" },
      { key: "saved:9007199254740993", label: "Duplicate" },
      { key: "saved:01", label: "Invalid identity" },
      { key: "builtin:orders-kpi", label: "Order count" },
      { key: "builtin:../other", label: "Invalid key" },
      { key: "saved:42", label: "control\ncharacter" },
    ],
  }
  const offers = serverRagUiActionOffers(authority(), page)
  const edit = offers.find(
    (offer) => offer.capability_key === "sales.page.edit",
  )!
  const add = offers.find(
    (offer) => offer.capability_key === "sales.widget.add",
  )!
  assert.equal(edit.kind, "edit_page")
  assert.equal(edit.widgets, undefined)
  assert.deepEqual(add.widgets, [page.widgets[0], page.widgets[3]])
  assert.ok(
    !offers.some((offer) => offer.capability_key === "sales.order.create"),
  )
  const denied = authority({
    orgPermissions: [
      { resource: "module:sales", action: "read", allow: false },
    ],
  })
  assert.deepEqual(serverRagUiActionOffers(denied, page), [])
  assert.deepEqual(
    serverRagUiActionOffers({ identityHex: actor, organizationId: 7 }, page),
    [],
  )
  assert.deepEqual(
    serverRagUiActionOffers(authority({ identityHex: "b".repeat(64) }), page),
    [],
  )
})

test("shared module page editing does not expose that module's unsupported business actions", () => {
  const offers = serverRagUiActionOffers(
    authority({ rolePermissions: ["module:projects:read", "personal_page:write"] }),
    {
      moduleId: "projects",
      widgets: [],
    },
  )
  assert.deepEqual(
    offers.map((offer) => offer.capability_key),
    ["projects.navigate", "projects.page.edit", "projects.widget.add"],
  )
  assert.ok(!offers.some((offer) => offer.kind === "open_form"))
  const bounded = serverRagUiActionOffers(authority(), {
    moduleId: "sales",
    widgets: Array.from({ length: 80 }, (_, index) => ({
      key: `saved:${index + 1}`,
      label: `Widget ${index + 1}`,
    })),
  }).find((offer) => offer.capability_key === "sales.widget.add")!
  assert.equal(bounded.widgets?.length, 64)
})
