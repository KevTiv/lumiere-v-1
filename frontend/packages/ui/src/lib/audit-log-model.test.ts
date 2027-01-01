import { describe, expect, it } from "vitest"
import { activityKind, auditEvent, auditFieldNames, countByDay, dayKey, isAccessChange, timeBuckets } from "./audit-log-model"

const actor = "ab".repeat(32)

describe("audit log model", () => {
  it("keeps the actor and compares captured fields from an HTTP row", () => {
    const event = auditEvent({
      id: 9, table_name: "sale_order", record_id: "9007199254740993", action: "UPDATE",
      old_values: { some: '{"state":"Draft","note":"same","total":1}' }, new_values: '{"state":"Sale","note":"same","total":2.50}',
      changed_fields: ["state"], user_identity: [`0x${actor.toUpperCase()}`], timestamp: { __timestamp_micros_since_unix_epoch__: 1_725_494_400_000_000 },
    })
    expect(event).toMatchObject({ id: "9", kind: "update", recordId: "9007199254740993", actor })
    expect(event.occurredAt?.toISOString()).toBe("2024-09-05T00:00:00.000Z")
    expect(event.changes.map(({ field }) => field)).toEqual(["state", "total"])
    expect(auditFieldNames(event)).toEqual(["state"])
  })

  it("does not invent a time, an actor or a comparison", () => {
    const event = auditEvent({ id: 1, action: "CREATE", tableName: "role", newValues: "plain text", timestamp: null })
    expect(event).toMatchObject({ occurredAt: null, actor: "", changes: [], rawBefore: null, rawAfter: "plain text" })
  })

  it("distinguishes an absent field from an empty one", () => {
    const { changes } = auditEvent({ newValues: '{"a":null,"b":"x"}' })
    expect(changes).toEqual([{ field: "a", before: undefined, after: null }, { field: "b", before: undefined, after: "x" }])
  })

  it("classifies audit actions and history operations", () => {
    expect(["UPDATE", "update_product", "add_document_version", "DELETE", "LOGIN", "recalculate_x", ""].map(activityKind))
      .toEqual(["update", "update", "create", "delete", "session", "other", "other"])
    expect(isAccessChange({ tableName: "org_permission" })).toBe(true)
    expect(isAccessChange({ tableName: "pos_session" })).toBe(false)
  })

  it("counts by local day and by equal bucket, ignoring dates outside the window", () => {
    const start = new Date(2026, 3, 30), end = new Date(2026, 4, 1)
    const dates = [new Date(2026, 3, 30, 0, 0), new Date(2026, 3, 30, 23, 59), end, null]
    expect(countByDay(dates).get("2026-04-30")).toBe(2)
    expect(dayKey(end)).toBe("2026-05-01")
    const buckets = timeBuckets(dates, start, end, 24)
    expect([buckets[0]?.count, buckets[23]?.count, buckets.reduce((sum, { count }) => sum + count, 0)]).toEqual([1, 1, 2])
  })
})
