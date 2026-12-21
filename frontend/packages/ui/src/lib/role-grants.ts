import { ASSISTANT_PAGE_CAPABILITIES } from "@lumiere/query-hooks/assistant-actions"
import { previewRoleGrants } from "./workspace-access"
import { resourceGroups } from "./rbac-defaults"
import type { Action } from "./rbac-types"

export type GrantSelection = Map<string, Set<Action>>
type Expand = (grants: Map<string, Set<string>>) => string[]

const editable = new Set(
  resourceGroups.flatMap((group) =>
    group.resources.flatMap(({ resource, actions }) => actions.map((action) => `${resource}:${action}`)),
  ),
)

/** Only map exact, editable grants. An unknown string must never turn into a read grant. */
export function roleSelection(raw: readonly string[]): GrantSelection {
  const values: GrantSelection = new Map()
  for (const grant of raw) {
    if (!editable.has(grant)) continue
    const index = grant.lastIndexOf(":")
    const resource = grant.slice(0, index)
    const actions = values.get(resource) ?? new Set<Action>()
    actions.add(grant.slice(index + 1) as Action)
    values.set(resource, actions)
  }
  return values
}

export function inheritedGrant(raw: readonly string[], resource: string, action: Action) {
  const alternatives = ["*:*", "*:all", `*:${action}`, `${resource}:*`, `${resource}:all`]
  if (action !== "admin") alternatives.push("*:manage")
  if (action !== "admin" && action !== "manage" && !editable.has(`${resource}:manage`))
    alternatives.push(`${resource}:manage`)
  return raw.find((grant) => alternatives.includes(grant))
}

/** Diff the editable surface instead of reconstructing a role from a partial catalog.
 * Expand UI equivalents only for changed controls. No-op edits preserve source order.
 */
export function roleGrantDiff(raw: readonly string[], selected: GrantSelection, expand: Expand) {
  const before = new Set(expand(roleSelection(raw)))
  const after = new Set(expand(selected))
  const removed = raw.filter((grant) => before.has(grant) && !after.has(grant))
  const added = [...after].filter((grant) => !before.has(grant) && !raw.includes(grant))
  const permissions = [...raw.filter((grant) => !removed.includes(grant)), ...added]
  const preserved = raw.filter((grant) => !editable.has(grant) && !removed.includes(grant))
  return { permissions, added, removed, preserved }
}

/** Migration preview for this role alone, including hosts sharing a parent resource. */
export function pageAccessImpact(rawPermissions: string[]) {
  const check = previewRoleGrants([{ id: "draft", rawPermissions }], ["draft"], true)
  const readable = ASSISTANT_PAGE_CAPABILITIES.filter(
    (capability) => capability.kind === "edit_page" && check(capability.permission.resource, "read").allowed,
  ).map((capability) => capability.module)
  return { readable, canSave: check("personal_page", "write").allowed }
}
