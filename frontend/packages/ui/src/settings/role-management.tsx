"use client"

import { useState } from "react"
import { useRBAC } from "@/lib/rbac-context"
import { pageAccessImpact, inheritedGrant, roleGrantDiff, roleSelection } from "../lib/role-grants"
import { resourceGroups } from "@/lib/rbac-defaults"
import {
  permissionsMapToStrings,
  useCreateRole,
  useCreateSodConflictRule,
  useSettingsRoles,
  useSodConflictRules,
  useUpdateRole,
  useUpdateSodConflictRule,
} from "@lumiere/query-hooks/hooks/auth"
import { useErpSession } from "@lumiere/erp-session"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { 
  Plus, 
  Pencil, 
  Trash2, 
  Shield,
  Lock,
  Check,
} from "lucide-react"
import type { Role, Resource, Action } from "@/lib/rbac-types"
import { cn } from "@/lib/utils"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { rolePillClassForColor, roleSwatchClass } from "@/lib/theme-colors"
import { toast } from "sonner"
import { useDiscardGuard } from "../forms/use-discard-guard"
import { FieldPermissionsEditor } from "./field-permissions-editor"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const roleColors = [
  { value: "blue", label: "Blue", class: roleSwatchClass.blue },
  { value: "green", label: "Green", class: roleSwatchClass.green },
  { value: "orange", label: "Orange", class: roleSwatchClass.orange },
  { value: "red", label: "Red", class: roleSwatchClass.red },
  { value: "purple", label: "Purple", class: roleSwatchClass.purple },
  { value: "teal", label: "Teal", class: roleSwatchClass.teal },
] as const

export function RoleManagement() {
  const { t } = useTranslation()
  const actionLabels: Partial<Record<Action, string>> = {
    read: t("settings.roles.actions.read"),
    create: t("settings.roles.actions.create"),
    write: t("settings.roles.actions.write"),
    update: t("settings.roles.actions.update"),
    delete: t("settings.roles.actions.delete"),
    manage: t("settings.roles.actions.manage"),
    execute: t("settings.roles.actions.execute"),
    post: t("settings.roles.actions.post"),
    reverse: t("settings.roles.actions.reverse"),
    reconcile: t("settings.roles.actions.reconcile"),
    cancel: t("settings.roles.actions.cancel"),
    send: t("settings.roles.actions.send"),
  }
  const actionLabel = (action: Action) => actionLabels[action] ?? action
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const { organizationId } = useErpSession()
  const orgReady = hasValidOrganizationId(organizationId)
  const orgBigInt = orgReady ? BigInt(organizationId) : 0n
  const { data: rolesData = [], isLoading, refetch } = useSettingsRoles(orgBigInt)
  const roles = rolesData as Role[]
  const createRole = useCreateRole(orgBigInt)
  const updateRole = useUpdateRole(orgBigInt)
  const createSodRule = useCreateSodConflictRule(orgBigInt)
  const updateSodRule = useUpdateSodConflictRule(orgBigInt)
  const { data: sodRules = [], refetch: refetchSodRules } = useSodConflictRules(orgBigInt)
  const { checkPermission } = useRBAC()
  const [editingRole, setEditingRole] = useState<Role | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [sodModalOpen, setSodModalOpen] = useState(false)
  const [sodError, setSodError] = useState<string | null>(null)
  const [sodPermissionA, setSodPermissionA] = useState("")
  const [sodPermissionB, setSodPermissionB] = useState("")
  const [sodDescription, setSodDescription] = useState("")
  const [selectedPermissions, setSelectedPermissions] = useState<Map<string, Set<Action>>>(new Map())
  const [selectedColor, setSelectedColor] = useState<Role["color"]>("blue")
  const [roleName, setRoleName] = useState("")
  const [roleDescription, setRoleDescription] = useState("")
  const [fieldRulesDirty, setFieldRulesDirty] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [roleError, setRoleError] = useState<string | null>(null)

  const canEdit = checkPermission("admin:roles", "update").allowed

  const canDelete = checkPermission("admin:roles", "delete").allowed
  const canCreate = checkPermission("admin:roles", "create").allowed
  const canManagePolicies = checkPermission("admin:permissions", "manage").allowed

  const original = editingRole?.rawPermissions ?? []
  const changes = roleGrantDiff(original, selectedPermissions, permissionsMapToStrings)
  const incomplete = Boolean(editingRole && !editingRole.rawPermissions)
  const pageImpact = pageAccessImpact(changes.permissions)
  const canSave = !incomplete && !editingRole?.isSystem && (editingRole ? canEdit : canCreate)
  const roleGuard = useDiscardGuard({
    open: isDialogOpen,
    dirty:
      roleName !== (editingRole?.name ?? "") ||
      roleDescription !== (editingRole?.description ?? "") ||
      selectedColor !== (editingRole?.color ?? "blue") ||
      changes.added.length > 0 ||
      changes.removed.length > 0 ||
      fieldRulesDirty,
    pending: isSaving,
    onClose: () => setIsDialogOpen(false),
  })
  const sodGuard = useDiscardGuard({
    open: sodModalOpen,
    dirty: Boolean(sodPermissionA || sodPermissionB || sodDescription),
    pending: createSodRule.isPending,
    onClose: () => setSodModalOpen(false),
  })
  const addResponsibility = (grants: readonly string[]) => {
    setSelectedPermissions(previous => {
      const next = new Map(previous)
      for (const [resource, actions] of roleSelection(grants)) {
        const updated = new Set(previous.get(resource))
        for (const action of actions) {
          if (!inheritedGrant(original, resource, action)) updated.add(action)
        }
        next.set(resource, updated)
      }
      return next
    })
  }

  const handleEditRole = (role: Role) => {
    setEditingRole(role)
    setRoleName(role.name)
    setRoleDescription(role.description ?? "")
    setSelectedColor(role.color)
    setRoleError(null)
    setSelectedPermissions(roleSelection(role.rawPermissions ?? []))
    setIsDialogOpen(true)
  }

  const handleCreateRole = () => {
    setRoleError(null)
    setEditingRole(null)
    setRoleName("")
    setRoleDescription("")
    setSelectedColor("blue")
    setSelectedPermissions(new Map())
    setIsDialogOpen(true)
  }

  const handleTogglePermission = (resource: Resource, action: Action) => {
    setSelectedPermissions(prev => {
      const newMap = new Map(prev)
      const existing = new Set(newMap.get(resource))
      
      if (existing.has(action)) {
        existing.delete(action)
        if (existing.size === 0) {
          newMap.delete(resource)
        }
      } else {
        existing.add(action)
        newMap.set(resource, existing)
      }
      
      return newMap
    })
  }

  const handleToggleAllActions = (resource: Resource, actions: Action[]) => {
    setSelectedPermissions(prev => {
      const newMap = new Map(prev)
      const existing = new Set(newMap.get(resource))
      const allSelected = actions.every(a => existing.has(a))
      
      if (allSelected) {
        newMap.delete(resource)
      } else {
        newMap.set(resource, new Set(actions))
      }
      
      return newMap
    })
  }

  const handleSaveRole = async (formData: FormData) => {
    if (!orgReady) return

    const name = formData.get("name") as string
    const description = formData.get("description") as string
    if (!canSave) return
    const permissionStrings = changes.permissions
    const metadata = JSON.stringify({
      color: selectedColor,
      uiPermissions: permissionStrings,
    })

    setIsSaving(true)
    try {
      if (editingRole) {
        await updateRole.mutateAsync({
          roleId: editingRole.id,
          params: {
            name,
            description,
            // The role projection deliberately omits private metadata.
            ...(changes.added.length || changes.removed.length ? { permissions: permissionStrings } : {}),
          },
        })
      } else {
        await createRole.mutateAsync({
          name,
          description: description || null,
          permissions: permissionStrings,
          isActive: true,
          parentId: null,
          metadata,
        })
      }
      await refetch()
      setIsDialogOpen(false)
    } catch (error) {
      setRoleError(error instanceof Error ? error.message : t("settings.formConfig.fieldUpdateError"))
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeleteRole = async (roleId: string) => {
    const role = roles.find(r => r.id === roleId)
    if (role?.isSystem) {
      toast.error(t("settings.roles.systemCannotDelete"))
      return
    }
    if (await confirmDialog({ description: t("settings.roles.deleteConfirm") })) {
      setRoleError(null)
      try {
        await updateRole.mutateAsync({ roleId, params: { isActive: false } })
        await refetch()
      } catch (error) {
        setRoleError(error instanceof Error ? error.message : t("settings.formConfig.fieldDeleteError"))
      }
    }
  }

  const countPermissions = (role: Role): number => {
    if (role.permissions.some(p => p.resource === "*" && p.action === "*")) {
      return resourceGroups.reduce((acc, group) => 
        acc + group.resources.reduce((a, r) => a + r.actions.length, 0), 0
      )
    }
    const knownResources = new Set(resourceGroups.flatMap((group) => group.resources.map((res) => res.resource)))
    return role.permissions.filter(p => p.effect === "allow" && p.resource !== "*" && knownResources.has(p.resource)).length
  }

  return (
    <div className="space-y-(--group-gap)">
      {roleError && <p role="alert" className="text-sm text-destructive">{roleError}</p>}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold">{t("settings.roles.title")}</h3>
          <p className="text-sm text-muted-foreground">
            {t("settings.roles.description")}
          </p>
          <p className="text-xs text-muted-foreground mt-2 max-w-3xl leading-relaxed">
            {t("settings.roles.fieldPolicyHint")}
          </p>
        </div>
        {canCreate && (
          <Button onClick={handleCreateRole} className="gap-2" disabled={!orgReady || isSaving}>
            <Plus className="h-4 w-4" />
            {t("settings.roles.createRole")}
          </Button>
        )}
      </div>

      {!orgReady ? (
        <p className="text-sm text-muted-foreground">{t("settings.formConfig.noOrganization")}</p>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : (
      <div className="grid gap-4 md:grid-cols-2">
        {roles.map((role) => (
          <Card key={role.id} className="relative">
            {role.isSystem && (
              <Badge 
                variant="outline" 
                className="absolute top-3 right-3 gap-1 text-xs"
              >
                <Lock className="size-3.5" />
                {t("settings.roles.system")}
              </Badge>
            )}
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className={cn("p-2 rounded-lg border", rolePillClassForColor(role.color))}>
                  <Shield className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle className="text-base">{role.name}</CardTitle>
                  <CardDescription className="text-sm mt-1">
                    {role.description}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between">
                <div className="text-sm text-muted-foreground">
                  {t("settings.roles.permissionsCount", { count: countPermissions(role) })}
                </div>
                <div className="flex gap-2">
                  {canEdit && !role.isSystem && (
                    <Button 
                      variant="outline" 
                      size="sm"
                      onClick={() => handleEditRole(role)}
                    >
                      <Pencil className="h-4 w-4 mr-1" />
                      {t("settings.roles.edit")}
                    </Button>
                  )}
                  {canDelete && !role.isSystem && (
                    <Button 
                      variant="outline" 
                      size="sm"
                      onClick={() => handleDeleteRole(role.id)}
                      className="text-destructive hover:text-destructive"
                      aria-label={t("settings.roles.deleteRole", { name: role.name })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      )}

      {canManagePolicies && orgReady ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("settings.roles.sod.cardTitle")}</CardTitle>
            <CardDescription>{t("settings.roles.sod.cardDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSodError(null)
                  setSodPermissionA("")
                  setSodPermissionB("")
                  setSodDescription("")
                  setSodModalOpen(true)
                }}
              >
                <Plus className="h-4 w-4 mr-1" />
                {t("settings.roles.sod.addRule")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void refetchSodRules()}>
                {t("common.refresh")}
              </Button>
            </div>
            {sodRules.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("settings.roles.sod.empty")}</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {sodRules.map((rule) => {
                  const id = String(rule.id ?? "")
                  const a = String(rule.permissionA ?? "")
                  const b = String(rule.permissionB ?? "")
                  const desc = String(rule.description ?? "")
                  const isActive = rule.isActive !== false
                  return (
                    <li key={id} className="flex items-start justify-between gap-3 rounded-(--panel-radius) bg-muted/30 px-3 py-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 font-medium">
                          <span>
                            {a} ↔ {b}
                          </span>
                          {!isActive ? (
                            <Badge variant="secondary">{t("settings.roles.sod.inactive")}</Badge>
                          ) : null}
                        </div>
                        {desc ? <div className="text-muted-foreground">{desc}</div> : null}
                      </div>
                      {isActive ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={updateSodRule.isPending}
                          onClick={() => {
                            void updateSodRule
                              .mutateAsync({ ruleId: id, params: { isActive: false } })
                              .then(() => void refetchSodRules())
                              .catch((error) => {
                                setSodError(error instanceof Error ? error.message : String(error))
                              })
                          }}
                        >
                          {t("settings.roles.sod.deactivate")}
                        </Button>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Dialog open={isDialogOpen} onOpenChange={(open) => { if (open) setIsDialogOpen(true); else roleGuard.requestClose() }}>
        <ErpModalContent size="form" showCloseButton={!isSaving}>
          <ErpModalHeader>
            <DialogTitle>
              {editingRole ? t("settings.roles.editTitle", { name: editingRole.name }) : t("settings.roles.createTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.roles.createDescription")}
            </DialogDescription>
          </ErpModalHeader>
          {roleGuard.discardPrompt}
          <ValidatedForm
            onSubmit={(event) => {
              event.preventDefault()
              void handleSaveRole(new FormData(event.currentTarget))
            }}
            className="flex min-h-0 flex-auto flex-col"
          >
            <ErpModalBody>
            <fieldset disabled={isSaving} className="flex min-w-0 flex-col gap-(--group-gap)">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">{t("settings.roles.roleName")}</Label>
                <Input 
                  id="name" 
                  name="name"
                  value={roleName}
                  onChange={(event) => setRoleName(event.target.value)}
                  required
                  disabled={editingRole?.isSystem}
                />
              </div>
              {!editingRole && <div className="space-y-2">
                <Label>{t("settings.roles.color")}</Label>
                <div className="flex gap-2">
                  {roleColors.map(color => (
                    <button
                      key={color.value}
                      aria-label={color.value}
                      aria-pressed={selectedColor === color.value}
                      type="button"
                      onClick={() => setSelectedColor(color.value)}
                      className={`w-8 h-8 rounded-full ${color.class} flex items-center justify-center transition-transform ${
                        selectedColor === color.value ? "ring-2 ring-offset-2 ring-offset-background ring-primary scale-110" : ""
                      }`}
                    >
                      {selectedColor === color.value && (
                        <Check className="h-4 w-4 text-white" />
                      )}
                    </button>
                  ))}
                </div>
              </div>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="description">{t("settings.roles.roleDescription")}</Label>
              <Textarea 
                id="description" 
                name="description"
                value={roleDescription}
                onChange={(event) => setRoleDescription(event.target.value)}
                rows={2}
              />
            </div>

            <div className="space-y-2">
              <Label>Add responsibilities</Label>
              <p className="text-xs text-muted-foreground">Add grants to this draft, then review the changes below. Report writing includes generation, export and archiving.</p>
              <div className="flex flex-wrap gap-2">
                {[
                  { label: "Finance viewer", grants: ["module:accounting:read", "module:reports:read", "financial_report:read"] },
                  { label: "Personal layouts", grants: ["personal_page:write"] },
                  { label: t("common.listToolbar.publishGrant", { defaultValue: "List defaults" }), grants: ["list_view_default:write", "admin:roles:read"] },
                  { label: "Prepare invoices and bills", grants: ["module:accounting:read", "account_move:read", "account_move:create"] },
                  { label: "Financial reporting", grants: ["module:reports:read", "financial_report:read", "financial_report:create", "financial_report:write"] },
                  { label: "Widget design", grants: ["module:reports:read", "dashboard_widget:read", "dashboard_widget:create"] },
                ].map(item => (
                  <Button key={item.label} type="button" size="sm" variant="outline" onClick={() => addResponsibility(item.grants)}>
                    <Plus />{item.label}
                  </Button>
                ))}
              </div>
              <Label>{t("settings.roles.permissions")}</Label>
              <Card>
                <CardContent className="p-0">
                  <Accordion type="multiple" className="w-full">
                    {resourceGroups.map((group) => (
                      <AccordionItem key={group.id} value={group.id}>
                        <AccordionTrigger className="px-4 hover:no-underline">
                          <span className="font-medium">{group.labelKey ? t(group.labelKey) : group.label}</span>
                        </AccordionTrigger>
                        <AccordionContent className="px-4 pb-4">
                          <div className="space-y-3">
                            {group.resources.map((resource) => {
                              const resourceLabel = resource.labelKey ? t(resource.labelKey) : resource.label
                              const currentPerms = selectedPermissions.get(resource.resource) || new Set()
                              const covered = (a: Action) => inheritedGrant(original, resource.resource, a)
                              const allSelected = resource.actions.every(a => currentPerms.has(a) || !!covered(a))
                              
                              return (
                                <div key={resource.resource} className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border last:border-0">
                                  <div className="flex items-center gap-3">
                                    <Switch
                                      aria-label={resourceLabel}
                                      disabled={resource.actions.some(covered)}
                                      checked={allSelected}
                                      onCheckedChange={() => handleToggleAllActions(resource.resource, resource.actions)}
                                    />
                                    <span className="text-sm">{resource.resource === "business_history" ? t("recordChanges.permission") : resourceLabel}</span>
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {resource.actions.map(action => {
                                      const checked = currentPerms.has(action) || !!covered(action)
                                      return (
                                        <Button
                                          type="button" key={action} size="sm" variant={checked ? "secondary" : "outline"}
                                          aria-label={resourceLabel + " " + actionLabel(action)} aria-pressed={checked}
                                          disabled={!!covered(action)}
                                          onClick={() => handleTogglePermission(resource.resource, action)}
                                        >
                                          {covered(action) ? <Lock /> : checked ? <Check /> : null}
                                          {actionLabel(action)}
                                        </Button>
                                      )
                                    })}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                </CardContent>
              </Card>
            </div>

            <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm [overflow-wrap:anywhere]" aria-live="polite">
              <h3 className="font-semibold">Review permission changes</h3>
              {!!changes.added.length && <p>Adding · {changes.added.join(", ")}</p>}
              {!!changes.removed.length && <p>Removing · {changes.removed.join(", ")}</p>}
              {!changes.added.length && !changes.removed.length && <p>No permission changes</p>}
              {!incomplete && <details>
                <summary className="cursor-pointer">Personal pages · {pageImpact.readable.length} readable modules · {pageImpact.canSave ? "Editing enabled" : "View only"}</summary>
                <p className="mt-1 text-xs text-muted-foreground">This role alone can open {pageImpact.readable.join(", ") || "no registered modules"}. Personal layouts allow edits in every module a member can read. Other roles and policy overrides still apply.</p>
              </details>}
              {!!changes.preserved.length && <details>
                <summary className="cursor-pointer">Preserved grants ({changes.preserved.length})</summary>
                <p className="mt-1 text-xs text-muted-foreground">These grants stay in place. A lock marks access covered by a wildcard.</p>
                <p className="mt-1 font-mono text-xs">{changes.preserved.join(", ")}</p>
              </details>}
              {incomplete && <p role="alert">Grant details are unavailable. Reload roles before editing.</p>}
            </div>

            {editingRole && canManagePolicies && orgReady ? (
              <FieldPermissionsEditor
                organizationId={organizationId}
                roleId={editingRole.id}
                roleName={editingRole.name}
                canEdit={canEdit}
                onDirtyChange={setFieldRulesDirty}
              />
            ) : null}

            {roleError && <p role="alert" className="break-words text-sm text-destructive">{roleError}</p>}
            </fieldset>
            </ErpModalBody>
            <ErpModalFooter>
              <Button type="button" variant="outline" disabled={isSaving} onClick={roleGuard.requestClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={isSaving || !orgReady || !canSave}>
                {editingRole ? t("settings.roles.saveChanges") : t("settings.roles.createRole")}
              </Button>
            </ErpModalFooter>
          </ValidatedForm>
        </ErpModalContent>
      </Dialog>

      {sodModalOpen ? (
        <Dialog open onOpenChange={(open) => { if (!open) sodGuard.requestClose() }}>
          <ErpModalContent size="form">
            <ErpModalHeader>
              <DialogTitle>{t("settings.roles.sod.addTitle")}</DialogTitle>
              <DialogDescription>{t("settings.roles.sod.addDescription")}</DialogDescription>
            </ErpModalHeader>
            {sodGuard.discardPrompt}
            <ValidatedForm
              className="flex min-h-0 flex-auto flex-col"
              onSubmit={async (event) => {
                event.preventDefault()
                setSodError(null)
                try {
                  await createSodRule.mutateAsync({
                    permissionA: sodPermissionA,
                    permissionB: sodPermissionB,
                    description: sodDescription || undefined,
                  })
                  setSodModalOpen(false)
                } catch (error) {
                  setSodError(error instanceof Error ? error.message : String(error))
                }
              }}
            >
              <ErpModalBody>
                <div className="space-y-2">
                  <Label htmlFor="sod-permission-a">{t("settings.roles.sod.permissionA")}</Label>
                  <Input
                    id="sod-permission-a"
                    value={sodPermissionA}
                    onChange={(e) => setSodPermissionA(e.target.value)}
                    placeholder="account_payment:create"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="sod-permission-b">{t("settings.roles.sod.permissionB")}</Label>
                  <Input
                    id="sod-permission-b"
                    value={sodPermissionB}
                    onChange={(e) => setSodPermissionB(e.target.value)}
                    placeholder="account_payment:post"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="sod-description">{t("settings.roles.sod.description")}</Label>
                  <Textarea
                    id="sod-description"
                    value={sodDescription}
                    onChange={(e) => setSodDescription(e.target.value)}
                    rows={2}
                  />
                </div>
                {sodError ? <p className="text-sm text-destructive">{sodError}</p> : null}
              </ErpModalBody>
              <ErpModalFooter>
                <Button type="button" variant="outline" disabled={createSodRule.isPending} onClick={sodGuard.requestClose}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={createSodRule.isPending}>
                  {t("settings.roles.sod.submit")}
                </Button>
              </ErpModalFooter>
            </ValidatedForm>
          </ErpModalContent>
        </Dialog>
      ) : null}
      {confirmDialogNode}
    </div>
  )
}
