import { useState } from "react"
import { useStdbQuery } from "@lumiere/query-hooks/hooks/stdb"
import { useRBAC } from "../lib/rbac-context"
import { mapOrgPermissionRowsToPolicyRules } from "../lib/rbac-defaults"
import type { SettingsRoleRecord, SettingsUserRecord } from "@lumiere/query-hooks/hooks/auth"
import {
  financeDuties,
  missingRequirements,
  previewRoleGrants,
  type Requirement,
} from "../lib/workspace-access"

export function MemberAccessPreview({
  organizationId,
  member,
  roles,
  proposedIds,
  active,
}: {
  organizationId: bigint
  member: SettingsUserRecord
  roles: SettingsRoleRecord[]
  proposedIds: string[]
  active: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const { permissionsReady, checkPermission } = useRBAC()
  const enabled =
    expanded && permissionsReady && organizationId > 0n && checkPermission("org_permission", "read").allowed
  const policies = useStdbQuery("org-permissions", organizationId, { enabled, staleTime: 0 })
  const rows = enabled && policies.isSuccess && !policies.isFetching ? policies.data : undefined
  const mapped = mapOrgPermissionRowsToPolicyRules(rows ?? [])
  const complete = rows && rows.length === mapped.length
  const rules = complete ? mapped : []
  const before = previewRoleGrants(roles, member.roles, member.status === "active", rules, member.id)
  const after = previewRoleGrants(roles, proposedIds, active, rules, member.id)
  const expired = member.roleAssignments.some((a) => a.expiresAtMs != null && a.expiresAtMs <= Date.now())
  const incomplete = [...member.roles, ...proposedIds].some(
    (id) => !roles.find((role) => role.id === id)?.rawPermissions,
  )
  return (
    <details
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className="rounded-(--panel-radius) border p-(--panel-padding) text-sm"
    >
      <summary className="cursor-pointer font-medium">
        Preview finance access {member.companyId && `· Company ${member.companyId}`}
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        {complete
          ? "Includes assigned roles and organization policies."
          : "Role grants only. Organization policies could change this result."}{" "}
        Field restrictions and workflow rules still apply. The server checks conflicts on save.
      </p>
      {member.roleAssignments.map(
        (a) =>
          a.expiresAtMs != null && (
            <p key={a.assignmentId} className="mb-2 text-xs">
              {roles.find((role) => role.id === a.roleId)?.name ?? "Temporary assignment"} expires{" "}
              {new Date(a.expiresAtMs).toLocaleString()}
            </p>
          ),
      )}
      {expired ? (
        <p role="status">An assignment expired. Reload users to compare access.</p>
      ) : incomplete ? (
        <p role="status">Some role permissions are unavailable. A comparison cannot be calculated.</p>
      ) : (
        Object.entries(financeDuties).map(([moduleId, duties]) => (
          <section key={moduleId} className="mt-4">
            <h4 className="font-semibold capitalize">{moduleId}</h4>
            {duties.map((duty) => {
              const needs: Requirement[] = [[`module:${moduleId}`, "read"], ...duty.requires]
              const previous = !missingRequirements(needs, before).length
              const missing = missingRequirements(needs, after)
              const granted = !missing.length
              return (
                <div key={duty.label} className="border-b py-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span>{duty.label}</span>
                    <strong className="shrink-0">
                      {granted ? (previous ? "Retained" : "Added") : previous ? "Removed" : "No grant"}
                    </strong>
                  </div>
                  {!!missing.length && (
                    <p className="mt-1 break-words text-muted-foreground">
                      {missing.map((item) => (item.denied ? "Denied " : "Needs ") + item.grant).join(", ")}
                    </p>
                  )}
                </div>
              )
            })}
          </section>
        ))
      )}
    </details>
  )
}
