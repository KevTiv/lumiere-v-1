"use client"

import { useState } from "react"
import { useRBAC } from "@/lib/rbac-context"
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
  X
} from "lucide-react"
import type { Role, Resource, Action } from "@/lib/rbac-types"
import { cn } from "@/lib/utils"
import { useTranslation, i18n } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { rolePillClassForColor, roleSwatchClass } from "@/lib/theme-colors"
import { FieldPermissionsEditor } from "./field-permissions-editor"

const roleColors = [
  { value: "blue", get label() { return i18n.t("settings.roleManagement.text.blue") }, class: roleSwatchClass.blue },
  { value: "green", get label() { return i18n.t("settings.roleManagement.text.green") }, class: roleSwatchClass.green },
  { value: "orange", get label() { return i18n.t("settings.roleManagement.text.orange") }, class: roleSwatchClass.orange },
  { value: "red", get label() { return i18n.t("settings.roleManagement.text.red") }, class: roleSwatchClass.red },
  { value: "purple", get label() { return i18n.t("settings.roleManagement.text.purple") }, class: roleSwatchClass.purple },
  { value: "teal", get label() { return i18n.t("settings.roleManagement.text.teal") }, class: roleSwatchClass.teal },
] as const

export function RoleManagement() {
  const { t } = useTranslation()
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
  const [isSaving, setIsSaving] = useState(false)
  const [roleError, setRoleError] = useState<string | null>(null)

  const canEdit = checkPermission("admin:roles", "update").allowed

  const canDelete = checkPermission("admin:roles", "delete").allowed
  const canCreate = checkPermission("admin:roles", "create").allowed
  const canManagePolicies = checkPermission("admin:permissions", "manage").allowed

  const initializePermissions = (role: Role | null) => {
    const permMap = new Map<string, Set<Action>>()
    const knownResources = new Set(resourceGroups.flatMap((group) => group.resources.map((res) => res.resource)))
    
    if (role) {
      // Check for wildcard permission
      const hasWildcard = role.permissions.some(p => p.resource === "*" && p.action === "*")
      
      if (hasWildcard) {
        // Set all permissions
        resourceGroups.forEach(group => {
          group.resources.forEach(res => {
            permMap.set(res.resource, new Set(res.actions))
          })
        })
      } else {
        role.permissions.forEach(perm => {
          if (perm.effect === "allow") {
            if (perm.resource === "*" || !knownResources.has(perm.resource)) return
            const existing = permMap.get(perm.resource as string) || new Set()
            if (perm.action === "*") {
              const resourceDef = resourceGroups
                .flatMap(g => g.resources)
                .find(r => r.resource === perm.resource)
              if (resourceDef) {
                resourceDef.actions.forEach(a => existing.add(a))
              }
            } else {
              existing.add(perm.action)
            }
            permMap.set(perm.resource as string, existing)
          }
        })
      }
    }
    
    setSelectedPermissions(permMap)
  }

  const handleEditRole = (role: Role) => {
    setEditingRole(role)
    setSelectedColor(role.color)
    initializePermissions(role)
    setIsDialogOpen(true)
  }

  const handleCreateRole = () => {
    setEditingRole(null)
    setSelectedColor("blue")
    setSelectedPermissions(new Map())
    setIsDialogOpen(true)
  }

  const handleTogglePermission = (resource: Resource, action: Action) => {
    setSelectedPermissions(prev => {
      const newMap = new Map(prev)
      const existing = newMap.get(resource) || new Set()
      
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
      const existing = newMap.get(resource) || new Set()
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
    const permissionStrings = permissionsMapToStrings(selectedPermissions)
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
            permissions: permissionStrings,
            metadata,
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
      alert(t("settings.roles.systemCannotDelete"))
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
          <h3 className="text-lg font-medium">{t("settings.roles.title")}</h3>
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
                <Lock className="h-3 w-3" />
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
                  {canEdit && (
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
                    <li key={id} className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2">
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

      <Dialog open={isDialogOpen} onOpenChange={(open) => { if (!isSaving) setIsDialogOpen(open) }}>
        <ErpModalContent size="form" showCloseButton={!isSaving}>
          <ErpModalHeader>
            <DialogTitle>
              {editingRole ? t("settings.roles.editTitle", { name: editingRole.name }) : t("settings.roles.createTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.roles.createDescription")}
            </DialogDescription>
          </ErpModalHeader>
          <form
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
                  defaultValue={editingRole?.name}
                  required
                  disabled={editingRole?.isSystem}
                />
              </div>
              <div className="space-y-2">
                <Label>{t("settings.roles.color")}</Label>
                <div className="flex gap-2">
                  {roleColors.map(color => (
                    <button
                      key={color.value}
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
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="description">{t("settings.roles.roleDescription")}</Label>
              <Textarea 
                id="description" 
                name="description"
                defaultValue={editingRole?.description}
                rows={2}
              />
            </div>

            <div className="space-y-2">
              <Label>{t("settings.roles.permissions")}</Label>
              <Card>
                <CardContent className="p-0">
                  <Accordion type="multiple" className="w-full">
                    {resourceGroups.map((group) => (
                      <AccordionItem key={group.id} value={group.id}>
                        <AccordionTrigger className="px-4 hover:no-underline">
                          <span className="font-medium">{group.label}</span>
                        </AccordionTrigger>
                        <AccordionContent className="px-4 pb-4">
                          <div className="space-y-3">
                            {group.resources.map((resource) => {
                              const currentPerms = selectedPermissions.get(resource.resource) || new Set()
                              const allSelected = resource.actions.every(a => currentPerms.has(a))
                              
                              return (
                                <div key={resource.resource} className="flex items-center justify-between py-2 border-b border-border last:border-0">
                                  <div className="flex items-center gap-3">
                                    <Switch
                                      checked={allSelected}
                                      onCheckedChange={() => handleToggleAllActions(resource.resource, resource.actions)}
                                    />
                                    <span className="text-sm">{resource.resource === "business_history" ? t("recordChanges.permission") : resource.label}</span>
                                  </div>
                                  <div className="flex gap-1">
                                    {resource.actions.map(action => (
                                      <Badge
                                        key={action}
                                        render={
                                          <button
                                            type="button"
                                            aria-label={`${resource.label} ${action}`}
                                            aria-pressed={currentPerms.has(action)}
                                          />
                                        }
                                        variant="outline"
                                        className={`cursor-pointer transition-colors ${
                                          currentPerms.has(action)
                                            ? "bg-primary/10 text-primary border-primary"
                                            : "opacity-50"
                                        }`}
                                        onClick={() => handleTogglePermission(resource.resource, action)}
                                      >
                                        {currentPerms.has(action) ? (
                                          <Check className="h-3 w-3 mr-1" />
                                        ) : (
                                          <X className="h-3 w-3 mr-1" />
                                        )}
                                        {action}
                                      </Badge>
                                    ))}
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

            {editingRole && canManagePolicies && orgReady ? (
              <FieldPermissionsEditor
                organizationId={organizationId}
                roleId={editingRole.id}
                roleName={editingRole.name}
                canEdit={canEdit}
              />
            ) : null}

            {roleError && <p role="alert" className="break-words text-sm text-destructive">{roleError}</p>}
            </fieldset>
            </ErpModalBody>
            <ErpModalFooter>
              <Button type="button" variant="outline" disabled={isSaving} onClick={() => setIsDialogOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={isSaving || !orgReady}>
                {editingRole ? t("settings.roles.saveChanges") : t("settings.roles.createRole")}
              </Button>
            </ErpModalFooter>
          </form>
        </ErpModalContent>
      </Dialog>

      {sodModalOpen ? (
        <Dialog open onOpenChange={setSodModalOpen}>
          <ErpModalContent size="form">
            <ErpModalHeader>
              <DialogTitle>{t("settings.roles.sod.addTitle")}</DialogTitle>
              <DialogDescription>{t("settings.roles.sod.addDescription")}</DialogDescription>
            </ErpModalHeader>
            <form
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
                <Button type="button" variant="outline" onClick={() => setSodModalOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={createSodRule.isPending}>
                  {t("settings.roles.sod.submit")}
                </Button>
              </ErpModalFooter>
            </form>
          </ErpModalContent>
        </Dialog>
      ) : null}
      {confirmDialogNode}
    </div>
  )
}
