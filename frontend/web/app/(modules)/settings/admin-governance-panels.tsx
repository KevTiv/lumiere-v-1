"use client"

import { useMemo, useState, type FormEvent } from "react"
import Link from "next/link"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  FormModal,
  useRBAC,
  type FormConfig,
} from "@lumiere/ui"
import { Badge } from "@lumiere/ui/components/badge"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lumiere/ui/components/card"
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalFooter,
  ErpModalHeader,
} from "@lumiere/ui/components/erp-modal"
import { Field, FieldGroup, FieldLabel } from "@lumiere/ui/components/field"
import { Input } from "@lumiere/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { useDiscardGuard } from "@lumiere/ui/forms/use-discard-guard"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { grantPermission, revokePermission } from "@lumiere/stdb/client-ui-bridge"
import {
  useAuditRules,
  useCreateAuditRule,
  useEndUserSession,
  useRecordPrivacyConsent,
  useSettingsRoles,
  useSettingsUsers,
  useUpdateAuditRule,
  useUserSessions,
} from "@lumiere/query-hooks/hooks/auth"
import { useContacts, usePrivacyConsents } from "@lumiere/query-hooks/hooks/crm"
import { useStdbQuery } from "@lumiere/query-hooks/hooks/stdb"
import {
  CheckCircle2,
  ExternalLink,
  Pencil,
  Plus,
  Power,
  ShieldAlert,
  Trash2,
  UserX,
} from "lucide-react"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

type AnyRow = EntityRow

function normalizeIdentity(raw: unknown): string {
  const unwrapped = unwrapSome(raw)
  if (unwrapped == null) return ""
  if (typeof unwrapped === "string") return unwrapped.trim().replace(/^0x/i, "").toLowerCase()
  if (typeof unwrapped === "object") {
    const obj = unwrapped as { __identity__?: unknown; toHexString?: unknown }
    if (typeof obj.__identity__ === "string") {
      return obj.__identity__.trim().replace(/^0x/i, "").toLowerCase()
    }
    if (typeof obj.toHexString === "function") {
      return String((obj.toHexString as () => string)()).trim().replace(/^0x/i, "").toLowerCase()
    }
  }
  return String(unwrapped).trim().replace(/^0x/i, "").toLowerCase()
}

function formatTimestamp(raw: unknown): string {
  const value = unwrapSome(raw)
  if (value == null) return "—"
  if (typeof value === "object" && value !== null && "microsSinceUnixEpoch" in value) {
    const micros = Number((value as { microsSinceUnixEpoch: bigint | number | string }).microsSinceUnixEpoch)
    if (!Number.isFinite(micros) || micros <= 0) return "—"
    return new Date(micros / 1000).toLocaleString()
  }
  if (typeof value === "number" || typeof value === "bigint") {
    const num = Number(value)
    if (!Number.isFinite(num) || num <= 0) return "—"
    const ms = num > 1e14 ? num / 1000 : num
    return new Date(ms).toLocaleString()
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value
  }
  return "—"
}

function readTag(raw: unknown): string {
  if (typeof raw === "string") return raw
  if (raw && typeof raw === "object") {
    const obj = raw as { tag?: unknown }
    if (typeof obj.tag === "string") return obj.tag
    const firstKey = Object.keys(obj)[0]
    if (firstKey) return firstKey
  }
  return ""
}

function capitalizeLabel(raw: string): string {
  if (!raw) return "—"
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase()
}

function readPermissionSubject(row: AnyRow): { kind: "Role" | "User"; value: string } {
  const directRole = unwrapSome(row.roleId ?? row.role_id)
  if (directRole != null && String(directRole).trim() !== "") {
    return { kind: "Role", value: String(directRole) }
  }
  const subject = row.subject
  if (subject && typeof subject === "object") {
    const obj = subject as {
      tag?: unknown
      value?: unknown
      Role?: unknown
      role?: unknown
      User?: unknown
      user?: unknown
    }
    if (obj.tag === "Role" || obj.tag === "role") {
      return { kind: "Role", value: String(obj.value ?? "") }
    }
    if (obj.tag === "User" || obj.tag === "user") {
      return { kind: "User", value: normalizeIdentity(obj.value) }
    }
    const roleVal = obj.Role ?? obj.role
    if (roleVal != null && String(roleVal).trim() !== "") {
      return { kind: "Role", value: String(roleVal) }
    }
    const userVal = obj.User ?? obj.user
    if (userVal != null) {
      return { kind: "User", value: normalizeIdentity(userVal) }
    }
  }
  return { kind: "User", value: "" }
}

// ─── 1. Audit Rules Panel ────────────────────────────────────────────────────

export function AuditRulesPanel({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const orgId = BigInt(organizationId)
  const { checkPermission } = useRBAC()
  const rulesQuery = useAuditRules(orgId)
  const createRule = useCreateAuditRule(orgId)
  const updateRule = useUpdateAuditRule(orgId)

  const [createOpen, setCreateOpen] = useState(false)
  const [editingRule, setEditingRule] = useState<AnyRow | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const canCreate = checkPermission("audit_rule", "create").allowed
  const canWrite = checkPermission("audit_rule", "write").allowed
  const queryState = moduleQueryState(rulesQuery)
  const rows = (rulesQuery.data ?? []) as unknown as AnyRow[]
  const pager = usePagedRows(rows)

  const createFormConfig: FormConfig = useMemo(
    () => ({
      id: "settings-create-audit-rule",
      title: t("settings.adminGovernance.auditRules.createTitle", { defaultValue: "Add audit rule" }),
      description: t("settings.adminGovernance.auditRules.createDescription", {
        defaultValue: "Choose which table and events should be recorded in the organization audit log.",
      }),
      submitLabel: t("settings.adminGovernance.auditRules.createSubmit", { defaultValue: "Create rule" }),
      sections: [
        {
          id: "rule",
          fields: [
            {
              id: "table-name",
              type: "text",
              name: "tableName",
              label: t("settings.adminGovernance.auditRules.tableLabel", { defaultValue: "Table / resource" }),
              placeholder: "sale_order",
              required: true,
              width: "full",
            },
            {
              id: "log-writes",
              type: "switch",
              name: "logWrites",
              label: t("settings.adminGovernance.auditRules.logWrites", { defaultValue: "Log writes" }),
              defaultValue: true,
              width: "1/2",
            },
            {
              id: "log-deletes",
              type: "switch",
              name: "logDeletes",
              label: t("settings.adminGovernance.auditRules.logDeletes", { defaultValue: "Log deletes" }),
              defaultValue: true,
              width: "1/2",
            },
            {
              id: "log-reads",
              type: "switch",
              name: "logReads",
              label: t("settings.adminGovernance.auditRules.logReads", { defaultValue: "Log reads" }),
              defaultValue: false,
              width: "1/2",
            },
            {
              id: "log-logins",
              type: "switch",
              name: "logLogins",
              label: t("settings.adminGovernance.auditRules.logLogins", { defaultValue: "Log logins" }),
              defaultValue: false,
              width: "1/2",
            },
            {
              id: "is-active",
              type: "switch",
              name: "isActive",
              label: t("settings.adminGovernance.auditRules.active", { defaultValue: "Active" }),
              defaultValue: true,
              width: "1/2",
            },
            {
              id: "metadata",
              type: "text",
              name: "metadata",
              label: t("settings.adminGovernance.auditRules.notes", { defaultValue: "Notes (optional)" }),
              width: "full",
            },
          ],
        },
      ],
    }),
    [t],
  )

  const editFormConfig: FormConfig | null = useMemo(() => {
    if (!editingRule) return null
    const tableName = String(editingRule.tableName ?? editingRule.table_name ?? "")
    return {
      id: "settings-edit-audit-rule",
      title: t("settings.adminGovernance.auditRules.editTitle", {
        defaultValue: "Edit audit rule: {{table}}",
        table: tableName,
      }),
      submitLabel: t("settings.adminGovernance.auditRules.saveChanges", { defaultValue: "Save changes" }),
      sections: [
        {
          id: "rule",
          fields: [
            {
              id: "edit-log-writes",
              type: "switch",
              name: "logWrites",
              label: t("settings.adminGovernance.auditRules.logWrites", { defaultValue: "Log writes" }),
              defaultValue: Boolean(editingRule.logWrites ?? editingRule.log_writes),
              width: "1/2",
            },
            {
              id: "edit-log-deletes",
              type: "switch",
              name: "logDeletes",
              label: t("settings.adminGovernance.auditRules.logDeletes", { defaultValue: "Log deletes" }),
              defaultValue: Boolean(editingRule.logDeletes ?? editingRule.log_deletes),
              width: "1/2",
            },
            {
              id: "edit-log-reads",
              type: "switch",
              name: "logReads",
              label: t("settings.adminGovernance.auditRules.logReads", { defaultValue: "Log reads" }),
              defaultValue: Boolean(editingRule.logReads ?? editingRule.log_reads),
              width: "1/2",
            },
            {
              id: "edit-log-logins",
              type: "switch",
              name: "logLogins",
              label: t("settings.adminGovernance.auditRules.logLogins", { defaultValue: "Log logins" }),
              defaultValue: Boolean(editingRule.logLogins ?? editingRule.log_logins),
              width: "1/2",
            },
            {
              id: "edit-is-active",
              type: "switch",
              name: "isActive",
              label: t("settings.adminGovernance.auditRules.active", { defaultValue: "Active" }),
              defaultValue: Boolean(editingRule.isActive ?? editingRule.is_active),
              width: "full",
            },
          ],
        },
      ],
    }
  }, [editingRule, t])

  const handleToggleActive = async (row: AnyRow) => {
    setActionError(null)
    setStatusMessage(null)
    const ruleId = String(row.id ?? "")
    const currentlyActive = Boolean(row.isActive ?? row.is_active)
    const tableName = String(row.tableName ?? row.table_name ?? "")
    try {
      await updateRule.mutateAsync({
        ruleId,
        params: { isActive: !currentlyActive },
      })
      setStatusMessage(
        !currentlyActive
          ? t("settings.adminGovernance.auditRules.enabledStatus", {
              defaultValue: "Activated audit rule for {{table}}.",
              table: tableName,
            })
          : t("settings.adminGovernance.auditRules.disabledStatus", {
              defaultValue: "Deactivated audit rule for {{table}}.",
              table: tableName,
            }),
      )
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Card data-testid="settings-audit-rules-panel">
      <CardHeader>
        <CardTitle className="text-base">
          {t("settings.adminGovernance.auditRules.title", { defaultValue: "Audit rules" })}
        </CardTitle>
        <CardDescription>
          {t("settings.adminGovernance.auditRules.description", {
            defaultValue: "Configure which tables and operations are automatically logged to the audit trail.",
          })}
        </CardDescription>
        {canCreate ? (
          <CardAction>
            <Button
              type="button"
              size="sm"
              data-testid="settings-audit-rules-create"
              onClick={() => {
                setActionError(null)
                setStatusMessage(null)
                setCreateOpen(true)
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden />
              {t("settings.adminGovernance.auditRules.addRule", { defaultValue: "Add rule" })}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {statusMessage ? (
          <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
            {statusMessage}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        ) : null}

        {queryState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading", { defaultValue: "Loading…" })}
          </p>
        ) : queryState.status !== "ready" ? (
          <ModuleDataNotice state={queryState} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("settings.adminGovernance.auditRules.empty", {
              defaultValue: "No audit rules are configured yet.",
            })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.auditRules.tableColumn", { defaultValue: "Table / resource" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.auditRules.eventsColumn", { defaultValue: "Events" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.auditRules.statusColumn", { defaultValue: "Status" })}
                  </th>
                  <th className="py-2 text-right font-medium">
                    {t("settings.adminGovernance.common.actions", { defaultValue: "Actions" })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((row) => {
                  const id = String(row.id ?? "")
                  const tableName = String(row.tableName ?? row.table_name ?? "—")
                  const isActive = Boolean(row.isActive ?? row.is_active)
                  const events: string[] = []
                  if (row.logReads ?? row.log_reads) events.push("Reads")
                  if (row.logWrites ?? row.log_writes) events.push("Writes")
                  if (row.logDeletes ?? row.log_deletes) events.push("Deletes")
                  if (row.logLogins ?? row.log_logins) events.push("Logins")
                  return (
                    <tr key={id} className="border-b last:border-0" data-testid={`audit-rule-row-${id}`}>
                      <td className="py-2.5 pr-4 font-medium">{tableName}</td>
                      <td className="py-2.5 pr-4">
                        <div className="flex flex-wrap gap-1">
                          {events.length > 0 ? (
                            events.map((evt) => (
                              <Badge key={evt} variant="secondary" className="font-normal">
                                {evt}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4">
                        <Badge variant={isActive ? "default" : "outline"}>
                          {isActive
                            ? t("settings.adminGovernance.auditRules.active", { defaultValue: "Active" })
                            : t("settings.adminGovernance.auditRules.inactive", { defaultValue: "Inactive" })}
                        </Badge>
                      </td>
                      <td className="py-2.5 text-right">
                        {canWrite ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={updateRule.isPending}
                              onClick={() => void handleToggleActive(row)}
                              data-testid={`audit-rule-toggle-${id}`}
                            >
                              <Power className="mr-1 h-3.5 w-3.5" aria-hidden />
                              {isActive
                                ? t("settings.adminGovernance.auditRules.disable", { defaultValue: "Disable" })
                                : t("settings.adminGovernance.auditRules.enable", { defaultValue: "Enable" })}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={updateRule.isPending}
                              onClick={() => {
                                setActionError(null)
                                setStatusMessage(null)
                                setEditingRule(row)
                              }}
                              data-testid={`audit-rule-edit-${id}`}
                            >
                              <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden />
                              {t("settings.adminGovernance.common.edit", { defaultValue: "Edit" })}
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <TablePager {...pager} />
          </div>
        )}
      </CardContent>

      <FormModal
        open={createOpen}
        onOpenChange={setCreateOpen}
        config={createFormConfig}
        draft={false}
        isPending={createRule.isPending}
        onSubmit={async (formData) => {
          const tableName = String(formData.tableName ?? "").trim()
          if (!tableName) throw new Error("Table or resource name is required")
          await createRule.mutateAsync({
            tableName,
            logReads: Boolean(formData.logReads),
            logWrites: Boolean(formData.logWrites),
            logDeletes: Boolean(formData.logDeletes),
            logLogins: Boolean(formData.logLogins),
            isActive: formData.isActive !== false,
            metadata: formData.metadata ? String(formData.metadata) : undefined,
          })
          setCreateOpen(false)
          setStatusMessage(
            t("settings.adminGovernance.auditRules.createdStatus", {
              defaultValue: "Created audit rule for {{table}}.",
              table: tableName,
            }),
          )
        }}
      />

      {editingRule && editFormConfig ? (
        <FormModal
          key={`edit-audit-rule-${String(editingRule.id)}`}
          open
          onOpenChange={(open) => {
            if (!open) setEditingRule(null)
          }}
          config={editFormConfig}
          draft={false}
          isPending={updateRule.isPending}
          onSubmit={async (formData) => {
            const ruleId = String(editingRule.id ?? "")
            if (!ruleId) throw new Error("Audit rule is unavailable")
            await updateRule.mutateAsync({
              ruleId,
              params: {
                logReads: Boolean(formData.logReads),
                logWrites: Boolean(formData.logWrites),
                logDeletes: Boolean(formData.logDeletes),
                logLogins: Boolean(formData.logLogins),
                isActive: Boolean(formData.isActive),
              },
            })
            const tableName = String(editingRule.tableName ?? editingRule.table_name ?? "")
            setEditingRule(null)
            setStatusMessage(
              t("settings.adminGovernance.auditRules.updatedStatus", {
                defaultValue: "Updated audit rule for {{table}}.",
                table: tableName,
              }),
            )
          }}
        />
      ) : null}
    </Card>
  )
}

// ─── 2. User Sessions Panel ──────────────────────────────────────────────────

export function UserSessionsPanel({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const orgId = BigInt(organizationId)
  const { confirm, dialog } = useConfirmDialog()
  const sessionsQuery = useUserSessions(orgId)
  const usersQuery = useSettingsUsers(orgId)
  const endSession = useEndUserSession(orgId)

  const [actionError, setActionError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const usersByIdentity = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>()
    for (const user of usersQuery.data ?? []) {
      map.set(normalizeIdentity(user.id), { name: user.name, email: user.email })
    }
    return map
  }, [usersQuery.data])

  const queryState = moduleQueryState(sessionsQuery)
  const rows = useMemo(
    () =>
      [...((sessionsQuery.data ?? []) as AnyRow[])].sort((a, b) => {
        const aActive = Boolean(a.isActive ?? a.is_active) ? 1 : 0
        const bActive = Boolean(b.isActive ?? b.is_active) ? 1 : 0
        if (aActive !== bActive) return bActive - aActive
        return Number(b.id ?? 0) - Number(a.id ?? 0)
      }),
    [sessionsQuery.data],
  )
  const pager = usePagedRows(rows)

  const handleRevoke = async (row: AnyRow, userLabel: string) => {
    setActionError(null)
    setStatusMessage(null)
    const ok = await confirm({
      title: t("settings.adminGovernance.sessions.revokeConfirmTitle", {
        defaultValue: "Revoke user session?",
      }),
      description: t("settings.adminGovernance.sessions.revokeConfirmDescription", {
        defaultValue: "End the active session for {{user}}. They will need to sign in again.",
        user: userLabel,
      }),
      confirmLabel: t("settings.adminGovernance.sessions.revokeAction", { defaultValue: "Revoke session" }),
    })
    if (!ok) return
    try {
      await endSession.mutateAsync(String(row.id ?? ""))
      setStatusMessage(
        t("settings.adminGovernance.sessions.revokedStatus", {
          defaultValue: "Ended session for {{user}}.",
          user: userLabel,
        }),
      )
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Card data-testid="settings-sessions-panel">
      <CardHeader>
        <CardTitle className="text-base">
          {t("settings.adminGovernance.sessions.title", { defaultValue: "User sessions" })}
        </CardTitle>
        <CardDescription>
          {t("settings.adminGovernance.sessions.description", {
            defaultValue: "Review active and recent sign-in sessions across your organization and revoke access when needed.",
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {statusMessage ? (
          <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
            {statusMessage}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        ) : null}

        {queryState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading", { defaultValue: "Loading…" })}
          </p>
        ) : queryState.status !== "ready" ? (
          <ModuleDataNotice state={queryState} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("settings.adminGovernance.sessions.empty", {
              defaultValue: "No user sessions are recorded for this organization.",
            })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.sessions.userColumn", { defaultValue: "User" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.sessions.statusColumn", { defaultValue: "Status" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.sessions.networkColumn", { defaultValue: "IP / device" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.sessions.lastActivityColumn", { defaultValue: "Last activity" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.sessions.expiresColumn", { defaultValue: "Expires" })}
                  </th>
                  <th className="py-2 text-right font-medium">
                    {t("settings.adminGovernance.common.actions", { defaultValue: "Actions" })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((row) => {
                  const id = String(row.id ?? "")
                  const identity = normalizeIdentity(row.userIdentity ?? row.user_identity)
                  const user = usersByIdentity.get(identity)
                  const userLabel = user
                    ? user.name || user.email
                    : t("settings.adminGovernance.sessions.unknownUser", { defaultValue: "Organization member" })
                  const isActive = Boolean(row.isActive ?? row.is_active)
                  const ip = unwrapSome(row.ipAddress ?? row.ip_address)
                  const device = unwrapSome(row.deviceInfo ?? row.device_info ?? row.userAgent ?? row.user_agent)
                  return (
                    <tr key={id} className="border-b last:border-0" data-testid={`session-row-${id}`}>
                      <td className="py-2.5 pr-4">
                        <div className="font-medium">{userLabel}</div>
                        {user?.email ? (
                          <div className="text-xs text-muted-foreground">{user.email}</div>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-4">
                        <Badge variant={isActive ? "default" : "outline"}>
                          {isActive
                            ? t("settings.adminGovernance.sessions.active", { defaultValue: "Active" })
                            : t("settings.adminGovernance.sessions.ended", { defaultValue: "Ended" })}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">
                        <div>{ip ? String(ip) : "—"}</div>
                        {device ? (
                          <div className="max-w-[16rem] truncate text-xs" title={String(device)}>
                            {String(device)}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">
                        {formatTimestamp(row.lastActivity ?? row.last_activity ?? row.startedAt ?? row.started_at)}
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">
                        {formatTimestamp(row.expiresAt ?? row.expires_at)}
                      </td>
                      <td className="py-2.5 text-right">
                        {isActive ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={endSession.isPending}
                            onClick={() => void handleRevoke(row, userLabel)}
                            data-testid={`session-revoke-${id}`}
                          >
                            <UserX className="mr-1 h-3.5 w-3.5" aria-hidden />
                            {t("settings.adminGovernance.sessions.revoke", { defaultValue: "Revoke" })}
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <TablePager {...pager} />
          </div>
        )}
      </CardContent>
      {dialog}
    </Card>
  )
}

// ─── 3. Privacy Consent Panel ────────────────────────────────────────────────

export function PrivacyConsentPanel({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const orgId = BigInt(organizationId)
  const { confirm, dialog } = useConfirmDialog()
  const consentsQuery = usePrivacyConsents(orgId)
  const contactsQuery = useContacts(orgId)
  const recordConsent = useRecordPrivacyConsent(orgId)

  const [recordOpen, setRecordOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const contactsById = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>()
    for (const contact of (contactsQuery.data ?? []) as unknown as AnyRow[]) {
      const id = String(contact.id ?? "")
      if (!id) continue
      const name = String(contact.name ?? contact.displayName ?? contact.display_name ?? "")
      const email = String(unwrapSome(contact.email) ?? "")
      map.set(id, { name, email })
    }
    return map
  }, [contactsQuery.data])

  const contactOptions = useMemo(
    () =>
      Array.from(contactsById.entries())
        .map(([value, info]) => ({
          value,
          label: info.name
            ? info.email
              ? `${info.name} (${info.email})`
              : info.name
            : info.email || value,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [contactsById],
  )

  const queryState = moduleQueryState(consentsQuery)
  const rows = useMemo(
    () =>
      [...((consentsQuery.data ?? []) as unknown as AnyRow[])].sort(
        (a, b) => Number(b.id ?? 0) - Number(a.id ?? 0),
      ),
    [consentsQuery.data],
  )
  const pager = usePagedRows(rows)

  const recordFormConfig: FormConfig = useMemo(
    () => ({
      id: "settings-record-privacy-consent",
      title: t("settings.adminGovernance.consent.recordTitle", { defaultValue: "Record privacy consent" }),
      description: t("settings.adminGovernance.consent.recordDescription", {
        defaultValue: "Select a contact and record their grant or revocation decision.",
      }),
      submitLabel: t("settings.adminGovernance.consent.recordSubmit", { defaultValue: "Save consent" }),
      sections: [
        {
          id: "consent",
          fields: [
            {
              id: "contact-picker",
              type: "select",
              name: "contactId",
              label: t("settings.adminGovernance.consent.contactLabel", { defaultValue: "Contact" }),
              options: contactOptions,
              required: true,
              width: "full",
            },
            {
              id: "consent-type",
              type: "text",
              name: "consentType",
              label: t("settings.adminGovernance.consent.typeLabel", { defaultValue: "Consent type" }),
              defaultValue: "marketing",
              placeholder: "marketing",
              required: true,
              width: "1/2",
            },
            {
              id: "consent-granted",
              type: "switch",
              name: "granted",
              label: t("settings.adminGovernance.consent.grantedLabel", { defaultValue: "Granted" }),
              defaultValue: true,
              width: "1/2",
            },
            {
              id: "consent-metadata",
              type: "textarea",
              name: "metadata",
              label: t("settings.adminGovernance.consent.notesLabel", { defaultValue: "Notes (optional)" }),
              rows: 2,
              width: "full",
            },
          ],
        },
      ],
    }),
    [contactOptions, t],
  )

  const handleToggleConsent = async (row: AnyRow, contactLabel: string) => {
    setActionError(null)
    setStatusMessage(null)
    const contactId = String(row.contactId ?? row.contact_id ?? "")
    const consentType = String(row.consentType ?? row.consent_type ?? "")
    const currentlyGranted = Boolean(row.granted)
    const nextGranted = !currentlyGranted

    if (!nextGranted) {
      const ok = await confirm({
        title: t("settings.adminGovernance.consent.revokeConfirmTitle", {
          defaultValue: "Revoke consent?",
        }),
        description: t("settings.adminGovernance.consent.revokeConfirmDescription", {
          defaultValue: "Record a revocation of {{type}} consent for {{contact}}.",
          type: consentType,
          contact: contactLabel,
        }),
        confirmLabel: t("settings.adminGovernance.consent.revokeAction", { defaultValue: "Revoke" }),
      })
      if (!ok) return
    }

    try {
      await recordConsent.mutateAsync({
        contactId,
        consentType,
        granted: nextGranted,
        ipAddress: null,
        userAgent: null,
        metadata: null,
      })
      setStatusMessage(
        nextGranted
          ? t("settings.adminGovernance.consent.grantedStatus", {
              defaultValue: "Granted {{type}} consent for {{contact}}.",
              type: consentType,
              contact: contactLabel,
            })
          : t("settings.adminGovernance.consent.revokedStatus", {
              defaultValue: "Revoked {{type}} consent for {{contact}}.",
              type: consentType,
              contact: contactLabel,
            }),
      )
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Card data-testid="settings-privacy-consent-panel">
      <CardHeader>
        <CardTitle className="text-base">
          {t("settings.adminGovernance.consent.title", { defaultValue: "Privacy consent" })}
        </CardTitle>
        <CardDescription>
          {t("settings.adminGovernance.consent.description", {
            defaultValue: "Track and update contact consent decisions for marketing and data processing.",
          })}
        </CardDescription>
        <CardAction>
          <Button
            type="button"
            size="sm"
            disabled={contactOptions.length === 0}
            data-testid="settings-consent-record"
            onClick={() => {
              setActionError(null)
              setStatusMessage(null)
              setRecordOpen(true)
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" aria-hidden />
            {t("settings.adminGovernance.consent.recordButton", { defaultValue: "Record consent" })}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {statusMessage ? (
          <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
            {statusMessage}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        ) : null}

        {queryState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading", { defaultValue: "Loading…" })}
          </p>
        ) : queryState.status !== "ready" ? (
          <ModuleDataNotice state={queryState} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("settings.adminGovernance.consent.empty", {
              defaultValue: "No privacy consent decisions have been recorded yet.",
            })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.consent.contactColumn", { defaultValue: "Contact" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.consent.typeColumn", { defaultValue: "Consent type" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.consent.statusColumn", { defaultValue: "Decision" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.consent.recordedColumn", { defaultValue: "Recorded" })}
                  </th>
                  <th className="py-2 text-right font-medium">
                    {t("settings.adminGovernance.common.actions", { defaultValue: "Actions" })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((row) => {
                  const id = String(row.id ?? "")
                  const contactId = String(row.contactId ?? row.contact_id ?? "")
                  const contact = contactsById.get(contactId)
                  const contactLabel = contact?.name || contact?.email || t("settings.adminGovernance.consent.unknownContact", { defaultValue: "Contact" })
                  const consentType = String(row.consentType ?? row.consent_type ?? "—")
                  const isGranted = Boolean(row.granted)
                  const when = isGranted
                    ? formatTimestamp(row.grantedAt ?? row.granted_at)
                    : formatTimestamp(row.revokedAt ?? row.revoked_at)
                  return (
                    <tr key={id} className="border-b last:border-0" data-testid={`consent-row-${id}`}>
                      <td className="py-2.5 pr-4">
                        <div className="font-medium">{contactLabel}</div>
                        {contact?.email && contact.name ? (
                          <div className="text-xs text-muted-foreground">{contact.email}</div>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-4">{consentType}</td>
                      <td className="py-2.5 pr-4">
                        <Badge variant={isGranted ? "default" : "destructive"}>
                          {isGranted
                            ? t("settings.adminGovernance.consent.granted", { defaultValue: "Granted" })
                            : t("settings.adminGovernance.consent.revoked", { defaultValue: "Revoked" })}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{when}</td>
                      <td className="py-2.5 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={recordConsent.isPending}
                          onClick={() => void handleToggleConsent(row, contactLabel)}
                          data-testid={`consent-toggle-${id}`}
                        >
                          {isGranted ? (
                            <>
                              <ShieldAlert className="mr-1 h-3.5 w-3.5" aria-hidden />
                              {t("settings.adminGovernance.consent.revokeAction", { defaultValue: "Revoke" })}
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="mr-1 h-3.5 w-3.5" aria-hidden />
                              {t("settings.adminGovernance.consent.grantAction", { defaultValue: "Grant" })}
                            </>
                          )}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <TablePager {...pager} />
          </div>
        )}
      </CardContent>

      <FormModal
        open={recordOpen}
        onOpenChange={setRecordOpen}
        config={recordFormConfig}
        draft={false}
        isPending={recordConsent.isPending}
        onSubmit={async (formData) => {
          const contactId = String(formData.contactId ?? "").trim()
          const consentType = String(formData.consentType ?? "").trim()
          if (!contactId) throw new Error("Contact is required")
          if (!consentType) throw new Error("Consent type is required")
          await recordConsent.mutateAsync({
            contactId,
            consentType,
            granted: Boolean(formData.granted),
            ipAddress: null,
            userAgent: null,
            metadata: formData.metadata ? String(formData.metadata) : null,
          })
          setRecordOpen(false)
          const info = contactsById.get(contactId)
          setStatusMessage(
            t("settings.adminGovernance.consent.savedStatus", {
              defaultValue: "Saved {{type}} consent for {{contact}}.",
              type: consentType,
              contact: info?.name || info?.email || "contact",
            }),
          )
        }}
      />
      {dialog}
    </Card>
  )
}

// ─── 4. Organization Permissions Panel ───────────────────────────────────────

type PermissionAction = "Read" | "Write" | "Create" | "Delete" | "All"
type PermissionEffect = "Allow" | "Deny"

const PERMISSION_ACTIONS: readonly PermissionAction[] = ["Read", "Write", "Create", "Delete", "All"]

export function OrgPermissionsPanel({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const orgId = BigInt(organizationId)
  const qc = useQueryClient()
  const { checkPermission, permissionsReady } = useRBAC()
  const { confirm, dialog } = useConfirmDialog()

  const canRead = permissionsReady && checkPermission("org_permission", "read").allowed
  const canCreate = permissionsReady && checkPermission("org_permission", "create").allowed
  const canDelete = permissionsReady && checkPermission("org_permission", "delete").allowed

  const permissionsQuery = useStdbQuery("org-permissions", orgId, {
    enabled: canRead && orgId > 0n,
    staleTime: 0,
  })
  const rolesQuery = useSettingsRoles(orgId)
  const usersQuery = useSettingsUsers(orgId)

  const [grantOpen, setGrantOpen] = useState(false)
  const [subjectType, setSubjectType] = useState<"Role" | "User">("Role")
  const [subjectValue, setSubjectValue] = useState("")
  const [resource, setResource] = useState("")
  const [action, setAction] = useState<PermissionAction>("Read")
  const [effect, setEffect] = useState<PermissionEffect>("Allow")
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const rolesById = useMemo(() => {
    const map = new Map<string, string>()
    for (const role of rolesQuery.data ?? []) {
      map.set(String(role.id), role.name)
    }
    return map
  }, [rolesQuery.data])

  const usersByIdentity = useMemo(() => {
    const map = new Map<string, { name: string; email: string; id: string }>()
    for (const user of usersQuery.data ?? []) {
      map.set(normalizeIdentity(user.id), { name: user.name, email: user.email, id: user.id })
    }
    return map
  }, [usersQuery.data])

  const roleOptions = useMemo(
    () =>
      (rolesQuery.data ?? [])
        .map((role) => ({ value: String(role.id), label: role.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [rolesQuery.data],
  )

  const userOptions = useMemo(
    () =>
      (usersQuery.data ?? [])
        .map((user) => ({
          value: user.id,
          label: user.name ? (user.email ? `${user.name} (${user.email})` : user.name) : user.email,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [usersQuery.data],
  )

  const { requestClose: requestCloseGrant, discardPrompt: grantDiscardPrompt } = useDiscardGuard({
    open: grantOpen,
    dirty:
      subjectType !== "Role" ||
      // The first role is preselected, so it is not the user's edit.
      (subjectValue !== "" && subjectValue !== roleOptions[0]?.value) ||
      resource !== "" ||
      action !== "Read" ||
      effect !== "Allow",
    pending: submitting,
    onClose: () => setGrantOpen(false),
  })

  const rows = useMemo(
    () =>
      [...((permissionsQuery.data ?? []) as unknown as AnyRow[])].sort(
        (a, b) => Number(b.id ?? 0) - Number(a.id ?? 0),
      ),
    [permissionsQuery.data],
  )
  const pager = usePagedRows(rows)
  const queryState = canRead ? moduleQueryState(permissionsQuery) : ({ status: "denied" } as const)

  const invalidatePermissions = async () => {
    await qc.invalidateQueries({ queryKey: ["stdb", "org-permissions"] })
    await qc.invalidateQueries({ queryKey: ["org-permissions"] })
    await qc.invalidateQueries({ queryKey: ["policy-snapshot"] })
  }

  const handleGrant = async (event: FormEvent) => {
    event.preventDefault()
    setFormError(null)
    setActionError(null)
    setStatusMessage(null)

    const trimmedResource = resource.trim()
    if (!subjectValue) {
      setFormError(
        subjectType === "Role"
          ? t("settings.adminGovernance.permissions.roleRequired", { defaultValue: "Select a role." })
          : t("settings.adminGovernance.permissions.userRequired", { defaultValue: "Select a user." }),
      )
      return
    }
    if (!trimmedResource) {
      setFormError(
        t("settings.adminGovernance.permissions.resourceRequired", { defaultValue: "Enter a resource name." }),
      )
      return
    }

    setSubmitting(true)
    try {
      await grantPermission(orgId, {
        subjectType,
        subjectValue: subjectType === "Role" ? BigInt(subjectValue) : subjectValue,
        resource: trimmedResource,
        action,
        effect,
      })
      await invalidatePermissions()
      setGrantOpen(false)
      setSubjectValue("")
      setResource("")
      setStatusMessage(
        t("settings.adminGovernance.permissions.grantedStatus", {
          defaultValue: "Saved {{effect}} {{action}} permission on {{resource}}.",
          effect,
          action,
          resource: trimmedResource,
        }),
      )
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  const handleRevoke = async (row: AnyRow, subjectLabel: string, resourceName: string) => {
    setActionError(null)
    setStatusMessage(null)
    const ok = await confirm({
      title: t("settings.adminGovernance.permissions.revokeConfirmTitle", {
        defaultValue: "Revoke permission?",
      }),
      description: t("settings.adminGovernance.permissions.revokeConfirmDescription", {
        defaultValue: "Remove the permission on {{resource}} for {{subject}}.",
        resource: resourceName,
        subject: subjectLabel,
      }),
      confirmLabel: t("settings.adminGovernance.permissions.revokeAction", { defaultValue: "Revoke" }),
    })
    if (!ok) return
    setSubmitting(true)
    try {
      await revokePermission(orgId, BigInt(String(row.id ?? "0")))
      await invalidatePermissions()
      setStatusMessage(
        t("settings.adminGovernance.permissions.revokedStatus", {
          defaultValue: "Revoked permission on {{resource}} for {{subject}}.",
          resource: resourceName,
          subject: subjectLabel,
        }),
      )
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card data-testid="settings-org-permissions-panel">
      <CardHeader>
        <CardTitle className="text-base">
          {t("settings.adminGovernance.permissions.title", { defaultValue: "Direct permission grants" })}
        </CardTitle>
        <CardDescription>
          {t("settings.adminGovernance.permissions.description", {
            defaultValue:
              "Review and revoke explicit resource permission overrides. Use User Management and Roles & Permissions for standard role assignments.",
          })}
        </CardDescription>
        {canCreate ? (
          <CardAction>
            <Button
              type="button"
              size="sm"
              data-testid="settings-permissions-grant"
              onClick={() => {
                setFormError(null)
                setActionError(null)
                setStatusMessage(null)
                setSubjectType("Role")
                setSubjectValue(roleOptions[0]?.value ?? "")
                setResource("")
                setAction("Read")
                setEffect("Allow")
                setGrantOpen(true)
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden />
              {t("settings.adminGovernance.permissions.grantButton", { defaultValue: "Grant permission" })}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>
            {t("settings.adminGovernance.permissions.reuseHint", {
              defaultValue: "Need to invite users or edit role bundles?",
            })}
          </span>
          <Link href="/settings?section=users" className="inline-flex items-center gap-1 text-primary hover:underline">
            {t("settings.sections.users.title")}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </Link>
          <Link href="/settings?section=roles" className="inline-flex items-center gap-1 text-primary hover:underline">
            {t("settings.sections.roles.title")}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </Link>
        </div>

        {statusMessage ? (
          <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
            {statusMessage}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        ) : null}

        {queryState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading", { defaultValue: "Loading…" })}
          </p>
        ) : queryState.status !== "ready" ? (
          <ModuleDataNotice state={queryState} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("settings.adminGovernance.permissions.empty", {
              defaultValue: "No explicit permission grants are configured for this organization.",
            })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.permissions.subjectColumn", { defaultValue: "Subject" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.permissions.resourceColumn", { defaultValue: "Resource" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.permissions.actionColumn", { defaultValue: "Action" })}
                  </th>
                  <th className="py-2 pr-4 font-medium">
                    {t("settings.adminGovernance.permissions.effectColumn", { defaultValue: "Effect" })}
                  </th>
                  <th className="py-2 text-right font-medium">
                    {t("settings.adminGovernance.common.actions", { defaultValue: "Actions" })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((row) => {
                  const id = String(row.id ?? "")
                  const subject = readPermissionSubject(row)
                  const user = subject.kind === "User" ? usersByIdentity.get(subject.value) : undefined
                  const subjectLabel =
                    subject.kind === "Role"
                      ? rolesById.get(subject.value) ??
                        t("settings.adminGovernance.permissions.unknownRole", { defaultValue: "Role" })
                      : user?.name || user?.email || t("settings.adminGovernance.permissions.unknownUser", { defaultValue: "Organization user" })
                  const resourceName = String(row.resource ?? "—")
                  const actionText = capitalizeLabel(readTag(row.action))
                  const effectText = capitalizeLabel(readTag(row.effect))
                  const isDeny = effectText.toLowerCase() === "deny"
                  return (
                    <tr key={id} className="border-b last:border-0" data-testid={`permission-row-${id}`}>
                      <td className="py-2.5 pr-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="font-normal">
                            {subject.kind}
                          </Badge>
                          <span className="font-medium">{subjectLabel}</span>
                        </div>
                        {user?.email && user.name ? (
                          <div className="text-xs text-muted-foreground">{user.email}</div>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs">{resourceName}</td>
                      <td className="py-2.5 pr-4">{actionText}</td>
                      <td className="py-2.5 pr-4">
                        <Badge variant={isDeny ? "destructive" : "default"}>{effectText}</Badge>
                      </td>
                      <td className="py-2.5 text-right">
                        {canDelete ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={submitting}
                            onClick={() => void handleRevoke(row, subjectLabel, resourceName)}
                            data-testid={`permission-revoke-${id}`}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden />
                            {t("settings.adminGovernance.permissions.revokeAction", { defaultValue: "Revoke" })}
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <TablePager {...pager} />
          </div>
        )}
      </CardContent>

      <Dialog open={grantOpen} onOpenChange={(open) => { if (open) setGrantOpen(true); else requestCloseGrant() }}>
        <ErpModalContent size="form">
          <ValidatedForm onSubmit={(event) => void handleGrant(event)}>
            <ErpModalHeader>
              <DialogTitle>
                {t("settings.adminGovernance.permissions.grantTitle", { defaultValue: "Grant permission" })}
              </DialogTitle>
              <DialogDescription>
                {t("settings.adminGovernance.permissions.grantDescription", {
                  defaultValue: "Choose a role or user and specify the resource access rule.",
                })}
              </DialogDescription>
            </ErpModalHeader>
            {grantDiscardPrompt}
            <ErpModalBody>
              <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="perm-subject-type">
                    {t("settings.adminGovernance.permissions.subjectTypeLabel", { defaultValue: "Subject type" })}
                  </FieldLabel>
                  <Select
                    value={subjectType}
                    onValueChange={(value) => {
                      const next = value === "User" ? "User" : "Role"
                      setSubjectType(next)
                      setSubjectValue(next === "Role" ? roleOptions[0]?.value ?? "" : userOptions[0]?.value ?? "")
                    }}
                  >
                    <SelectTrigger id="perm-subject-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Role">
                        {t("settings.adminGovernance.permissions.roleOption", { defaultValue: "Role" })}
                      </SelectItem>
                      <SelectItem value="User">
                        {t("settings.adminGovernance.permissions.userOption", { defaultValue: "User" })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel htmlFor="perm-subject-picker">
                    {subjectType === "Role"
                      ? t("settings.adminGovernance.permissions.roleLabel", { defaultValue: "Role" })
                      : t("settings.adminGovernance.permissions.userLabel", { defaultValue: "User" })}
                  </FieldLabel>
                  <Select value={subjectValue} onValueChange={setSubjectValue}>
                    <SelectTrigger id="perm-subject-picker">
                      <SelectValue
                        placeholder={
                          subjectType === "Role"
                            ? t("settings.adminGovernance.permissions.chooseRole", { defaultValue: "Select a role" })
                            : t("settings.adminGovernance.permissions.chooseUser", { defaultValue: "Select a user" })
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {(subjectType === "Role" ? roleOptions : userOptions).map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="perm-resource">
                    {t("settings.adminGovernance.permissions.resourceColumn", { defaultValue: "Resource" })}
                  </FieldLabel>
                  <Input
                    id="perm-resource"
                    value={resource}
                    onChange={(event) => setResource(event.target.value)}
                    placeholder="sale_order"
                    required
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="perm-action">
                    {t("settings.adminGovernance.permissions.actionColumn", { defaultValue: "Action" })}
                  </FieldLabel>
                  <Select
                    value={action}
                    onValueChange={(value) => setAction(value as PermissionAction)}
                  >
                    <SelectTrigger id="perm-action">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PERMISSION_ACTIONS.map((item) => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel htmlFor="perm-effect">
                    {t("settings.adminGovernance.permissions.effectColumn", { defaultValue: "Effect" })}
                  </FieldLabel>
                  <Select
                    value={effect}
                    onValueChange={(value) => setEffect(value as PermissionEffect)}
                  >
                    <SelectTrigger id="perm-effect">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Allow">Allow</SelectItem>
                      <SelectItem value="Deny">Deny</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </FieldGroup>

              {formError ? (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {formError}
                </p>
              ) : null}
            </ErpModalBody>
            <ErpModalFooter>
              <Button type="button" variant="outline" onClick={requestCloseGrant} disabled={submitting}>
                {t("common.cancel", { defaultValue: "Cancel" })}
              </Button>
              <Button type="submit" disabled={submitting} data-testid="settings-permissions-grant-submit">
                {t("settings.adminGovernance.permissions.grantButton", { defaultValue: "Grant permission" })}
              </Button>
            </ErpModalFooter>
          </ValidatedForm>
        </ErpModalContent>
      </Dialog>

      {dialog}
    </Card>
  )
}
