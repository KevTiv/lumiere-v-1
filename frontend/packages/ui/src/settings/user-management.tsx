"use client"

import { MemberAccessPreview } from "./member-access-preview"
import { useMemo, useState } from "react"
import { useRBAC } from "@/lib/rbac-context"
import {
  useAddOrgMember,
  useAddUserToOrganization,
  useCreateUserInvite,
  useRemoveUserFromOrganization,
  useSettingsRoles,
  useSettingsUsers,
  useSetMemberAccess,
  useUpdateOrgMemberDetails,
  useUpdateOrgMemberRole,
  type SettingsUserRecord,
} from "@lumiere/query-hooks/hooks/auth"
import { useEmployees } from "@lumiere/query-hooks/hooks/hr"
import { useErpSession } from "@lumiere/erp-session"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { 
  Search, 
  Plus, 
  MoreHorizontal, 
  Pencil, 
  Trash2, 
  UserCheck,
  UserX,
  Mail
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Role } from "@/lib/rbac-types"
import { useTranslation } from "@lumiere/i18n"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { rolePillClassForColor, userStatusPillClass } from "@/lib/theme-colors"
import { useDiscardGuard } from "../forms/use-discard-guard"
import { FormModal } from "../forms/form-modal"
import {
  addOrgMemberForm,
  addUserToOrganizationForm,
  updateOrgMemberDetailsForm,
  updateOrgMemberRoleForm,
} from "../lib/settings-platform-form-configs"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

function identityHexForAssign(value: string): string {
  const normalized = value.trim().replace(/^0x/i, "").toLowerCase()
  return normalized ? `0x${normalized}` : value.trim()
}

export function UserManagement() {
  const { t } = useTranslation()
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const { organizationId } = useErpSession()
  const orgReady = hasValidOrganizationId(organizationId)
  const orgBigInt = orgReady ? BigInt(organizationId) : 0n
  const [searchQuery, setSearchQuery] = useState("")
  const { data: users = [], isLoading, refetch } = useSettingsUsers(orgBigInt, searchQuery)
  const { data: roles = [] } = useSettingsRoles(orgBigInt)
  const setMemberAccess = useSetMemberAccess(orgBigInt)
  const createInvite = useCreateUserInvite(orgBigInt)
  const addOrgMember = useAddOrgMember(orgBigInt)
  const addUserToOrganization = useAddUserToOrganization(orgBigInt)
  const updateOrgMemberDetails = useUpdateOrgMemberDetails(orgBigInt)
  const updateOrgMemberRole = useUpdateOrgMemberRole(orgBigInt)
  const removeUser = useRemoveUserFromOrganization(orgBigInt)
  const { checkPermission } = useRBAC()
  const [editingUser, setEditingUser] = useState<SettingsUserRecord | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [selectedRoles, setSelectedRoles] = useState<string[]>([])
  const [memberStatus, setMemberStatus] = useState("active")
  const [primaryRoleId, setPrimaryRoleId] = useState("")
  const [inviteEmail, setInviteEmail] = useState("")
  const [jobTitle, setJobTitle] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [memberModal, setMemberModal] = useState<"addByName" | "addById" | "updateDetails" | "updateRole" | null>(null)
  const [memberError, setMemberError] = useState<string | null>(null)
  const { data: employees = [] } = useEmployees(orgBigInt)
  const { data: companies = [] } = useCompanies(orgReady ? organizationId : 0, memberModal === "addByName" || memberModal === "addById")
  const companyOptions = companies.map((company) => ({ value: String(company.id), label: String(company.name ?? company.id) }))

  const memberSelectOptions = useMemo(
    () =>
      users
        .filter((user) => user.userOrgId != null)
        .map((user) => ({
          value: String(user.userOrgId),
          label: String(user.name ?? user.email ?? user.userOrgId),
        })),
    [users],
  )

  const employeeSelectOptions = useMemo(
    () =>
      (employees as Record<string, unknown>[]).map((row) => ({
        value: String(row.id ?? ""),
        label: String(row.name ?? row.id ?? ""),
      })),
    [employees],
  )

  const savedRoles = editingUser?.roles.filter(id => id !== editingUser.primaryRoleId) ?? []
  const memberGuard = useDiscardGuard({
    open: isDialogOpen,
    dirty:
      inviteEmail !== "" ||
      jobTitle !== (editingUser?.department ?? "") ||
      memberStatus !== (editingUser?.status === "inactive" ? "inactive" : "active") ||
      primaryRoleId !== (editingUser?.primaryRoleId ?? "") ||
      selectedRoles.length !== savedRoles.length ||
      selectedRoles.some(id => !savedRoles.includes(id)),
    pending: isSaving,
    onClose: () => setIsDialogOpen(false),
  })

  const canEdit = checkPermission("admin:users", "update").allowed
  const canDelete = checkPermission("admin:users", "delete").allowed
  const canCreate = checkPermission("admin:users", "create").allowed

  const roleOptions = roles.map((role) => ({ value: role.id, label: role.name }))
  const roleNameOptions = roles.map((role) => ({ value: role.name, label: role.name }))

  const filteredUsers = users.filter(user =>
    user.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    user.email.toLowerCase().includes(searchQuery.toLowerCase()) ||
    user.department?.toLowerCase().includes(searchQuery.toLowerCase())
  )

  const handleEditUser = (user: SettingsUserRecord) => {
    setEditingUser(user)
    setInviteEmail("")
    setJobTitle(user.department ?? "")
    setMemberStatus(user.status === "inactive" ? "inactive" : "active")
    setSelectedRoles(user.roles.filter(id => id !== user.primaryRoleId))
    setPrimaryRoleId(user.primaryRoleId)
    setMemberError(null)
    setIsDialogOpen(true)
  }

  const handleCreateUser = () => {
    setEditingUser(null)
    setInviteEmail("")
    setJobTitle("")
    setMemberStatus("active")
    setSelectedRoles([])
    setPrimaryRoleId("")
    setMemberError(null)
    setIsDialogOpen(true)
  }

  const handleSaveUser = async (formData: FormData) => {
    if (!orgReady) return

    const email = String(formData.get("email") ?? "").trim()

    setIsSaving(true)
    setMemberError(null)
    try {
      if (editingUser) {
        if (!primaryRoleId) throw new Error('Choose a primary role')
        await setMemberAccess.mutateAsync({
          user: editingUser, primaryRoleId,
          roleIds: [...new Set([primaryRoleId, ...selectedRoles])],
          isActive: formData.get('status') === 'active',
          jobTitle: formData.has('department') ? String(formData.get('department') ?? '').trim() : undefined,
        })
      } else {
        if (!email) throw new Error("Email is required")
        if (selectedRoles.length !== 1) throw new Error("Choose one initial role for this invitation")
        await createInvite.mutateAsync({
          email,
          roleId: selectedRoles[0],
        })
      }
      await refetch()
      setIsDialogOpen(false)
    } catch (error) {
      setMemberError(error instanceof Error ? error.message : t("settings.formConfig.fieldUpdateError"))
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeleteUser = async (user: SettingsUserRecord) => {
    if (!(await confirmDialog({ description: t("settings.users.deleteConfirm") }))) return
    try {
      await removeUser.mutateAsync(identityHexForAssign(user.id))
      await refetch()
    } catch (error) {
      setMemberError(error instanceof Error ? error.message : t("settings.formConfig.fieldDeleteError"))
    }
  }

  const handleToggleStatus = async (user: SettingsUserRecord) => {
    if (!user.userOrgId) {
      console.warn("Missing organization membership id; cannot update user status.")
      return
    }
    const nextActive = user.status !== "active"
    try {
      await setMemberAccess.mutateAsync({
        user, primaryRoleId: user.primaryRoleId, roleIds: user.roles, isActive: nextActive,
      })
      await refetch()
    } catch (error) {
      setMemberError(error instanceof Error ? error.message : t("settings.formConfig.fieldUpdateError"))
    }
  }

  const getRoleName = (roleId: string): string => {
    return roles.find(r => r.id === roleId)?.name || roleId
  }

  const getRoleColor = (roleId: string): string => {
    const role = roles.find(r => r.id === roleId)
    return rolePillClassForColor(role?.color as Role["color"] | undefined)
  }

  return (
    <div className="space-y-(--group-gap)">
      {memberError && !isDialogOpen && <p role="alert" className="text-sm text-destructive">{memberError}</p>}
      <div className="flex items-center justify-between gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            data-testid="settings-users-search"
            placeholder={t("settings.users.searchPlaceholder")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        {canCreate && (
          <Button onClick={handleCreateUser} className="gap-2" disabled={!orgReady || isSaving}>
            <Plus className="h-4 w-4" />
            {t("settings.users.addUser")}
          </Button>
        )}
      </div>

      {canCreate && orgReady ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setMemberError(null)
              setMemberModal("addByName")
            }}
          >
            {t("settings.adminOps.members.addExistingButton")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setMemberError(null)
              setMemberModal("addById")
            }}
          >
            {t("settings.adminOps.members.addByRoleIdButton")}
          </Button>
          {canEdit ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setMemberError(null)
                  setMemberModal("updateDetails")
                }}
              >
                {t("settings.adminOps.members.updateDetailsButton")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setMemberError(null)
                  setMemberModal("updateRole")
                }}
              >
                {t("settings.adminOps.members.updateRoleButton")}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {!orgReady ? (
        <p className="text-sm text-muted-foreground">{t("settings.formConfig.noOrganization")}</p>
      ) : (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {isLoading
              ? t("common.loading")
              : t("settings.users.usersCount", { count: filteredUsers.length })}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y divide-border">
            {filteredUsers.map((user) => (
              <div 
                key={user.id}
                data-testid={`settings-user-row-${user.email}`}
                className="flex items-center justify-between px-(--panel-padding) py-(--item-padding) hover:bg-muted/50 transition-colors"
              >
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-medium">
                    {user.name.split(" ").map(n => n[0]).join("")}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{user.name}</span>
                      <Badge variant="outline" className={userStatusPillClass[user.status]}>
                        {user.status}
                      </Badge>
                    </div>
                    <div className="text-sm text-muted-foreground flex items-center gap-2">
                      <Mail className="size-3.5" />
                      {user.email}
                      {user.department && (
                        <>
                          <span className="text-border">•</span>
                          {user.department}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex gap-1">
                    {user.roles.map(roleId => (
                      <Badge 
                        key={roleId} 
                        variant="outline"
                        className={getRoleColor(roleId)}
                      >
                        {getRoleName(roleId)}
                      </Badge>
                    ))}
                  </div>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("settings.users.actionsFor", { name: user.name || user.email })}
                        data-testid={`settings-user-actions-${user.email}`}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {canEdit && (
                        <DropdownMenuItem data-testid="settings-user-edit" onClick={() => handleEditUser(user)}>
                          <Pencil className="h-4 w-4 mr-2" />
                          {t("settings.users.actions.edit")}
                        </DropdownMenuItem>
                      )}
                      {canEdit && (
                        <DropdownMenuItem onClick={() => handleToggleStatus(user)}>
                          {user.status === "active" ? (
                            <>
                              <UserX className="h-4 w-4 mr-2" />
                              {t("settings.users.actions.deactivate")}
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-4 w-4 mr-2" />
                              {t("settings.users.actions.activate")}
                            </>
                          )}
                        </DropdownMenuItem>
                      )}
                      {canDelete && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem 
                            onClick={() => void handleDeleteUser(user)}
                            className="text-destructive"
                          >
                            <Trash2 className="h-4 w-4 mr-2" />
                            {t("settings.users.actions.delete")}
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
      )}

      <Dialog open={isDialogOpen} onOpenChange={(open) => { if (open) setIsDialogOpen(true); else memberGuard.requestClose() }}>
        <ErpModalContent size="form" showCloseButton={!isSaving}>
          <ErpModalHeader>
            <DialogTitle>
              {editingUser ? t("settings.users.editUser") : t("settings.users.createUser")}
            </DialogTitle>
            <DialogDescription>
              {editingUser
                ? t("settings.users.editDescription")
                : t("settings.users.createDescription")
              }
            </DialogDescription>
          </ErpModalHeader>
          {memberGuard.discardPrompt}
          <ValidatedForm
            onSubmit={(event) => {
              event.preventDefault()
              void handleSaveUser(new FormData(event.currentTarget))
            }}
            className="flex min-h-0 flex-auto flex-col"
          >
            <ErpModalBody>
            <fieldset disabled={isSaving} className="flex min-w-0 flex-col gap-4">
            {editingUser && <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">{t("settings.users.fullName")}</Label>
                <Input 
                  id="name" 
                  name="name"
                  defaultValue={editingUser?.name}
                  required
                  disabled={Boolean(editingUser)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">{t("settings.users.email")}</Label>
                <Input 
                  id="email" 
                  name="email"
                  type="email"
                  defaultValue={editingUser?.email}
                  required
                  disabled={Boolean(editingUser)}
                />
              </div>
            </div>}
            {!editingUser && <div className="space-y-2"><Label htmlFor="invite-email">{t("settings.users.email")}</Label><Input id="invite-email" name="email" type="email" required autoComplete="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} /></div>}
            {editingUser && <p className="text-sm text-muted-foreground">Identity email is managed through WorkOS. Members can edit their display name in account settings.</p>}
            {editingUser && <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="department">Job title</Label>
                <Input 
                  id="department" 
                  name="department"
                  value={jobTitle}
                  onChange={(event) => setJobTitle(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="status">{t("settings.users.status")}</Label>
                <Select name="status" value={memberStatus} onValueChange={setMemberStatus}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">{t("settings.users.statuses.active")}</SelectItem>
                    <SelectItem value="inactive">{t("settings.users.statuses.inactive")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>}
            {editingUser && <div className="space-y-2"><Label>Primary role</Label><Select value={primaryRoleId} onValueChange={setPrimaryRoleId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{roles.map(role => {
                const temporary = editingUser.roleAssignments.some(a => a.roleId === role.id && a.expiresAtMs != null)
                return <SelectItem key={role.id} value={role.id} disabled={temporary || role.isActive === false}>{role.name}{temporary ? " (temporary)" : ""}</SelectItem>
              })}</SelectContent></Select></div>}
            <div className="space-y-2">
              <Label>{editingUser ? "Additional roles" : "Initial role"}</Label>
              <div className="grid gap-2 rounded-(--panel-radius) border p-(--panel-padding) sm:grid-cols-2">
                {roles.filter(role => !editingUser || role.id !== primaryRoleId).map((role) => (
                  <div key={role.id} className="flex items-center gap-2">
                    <Checkbox
                      id={role.id}
                      data-testid={`settings-user-role-${role.id}`}
                      disabled={role.isActive === false && !selectedRoles.includes(role.id)}
                      checked={selectedRoles.includes(role.id)}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setSelectedRoles(prev => editingUser ? [...prev, role.id] : [role.id])
                        } else {
                          setSelectedRoles(prev => prev.filter(r => r !== role.id))
                        }
                      }}
                    />
                    <Label htmlFor={role.id} className="text-sm font-normal">
                      {role.name}
                    </Label>
                  </div>
                ))}
              </div>
            </div>
            {editingUser && <MemberAccessPreview organizationId={orgBigInt} member={editingUser} roles={roles}
              proposedIds={[primaryRoleId, ...selectedRoles]} active={memberStatus === "active"} />}
            {memberError && <p role="alert" className="break-words text-sm text-destructive">{memberError}</p>}
            </fieldset>
            </ErpModalBody>
            <ErpModalFooter>
              <Button type="button" variant="outline" disabled={isSaving} onClick={memberGuard.requestClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" data-testid="settings-user-save" disabled={isSaving || !orgReady}>
                {editingUser ? t("settings.users.saveChanges") : t("settings.users.createUser")}
              </Button>
            </ErpModalFooter>
          </ValidatedForm>
        </ErpModalContent>
      </Dialog>

      {memberModal ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setMemberModal(null)
              setMemberError(null)
            }
          }}
          config={
            memberModal === "addByName"
              ? addOrgMemberForm(t, roleNameOptions, companyOptions)
              : memberModal === "addById"
                ? addUserToOrganizationForm(t, roleOptions, companyOptions)
                : memberModal === "updateRole"
                  ? updateOrgMemberRoleForm(t, roleNameOptions, memberSelectOptions)
                  : updateOrgMemberDetailsForm(t, memberSelectOptions, employeeSelectOptions)
          }
          isPending={
            addOrgMember.isPending ||
            addUserToOrganization.isPending ||
            updateOrgMemberDetails.isPending ||
            updateOrgMemberRole.isPending
          }
          closeOnSubmit={false}
          submitError={memberError}
          onSubmit={async (data) => {
            setMemberError(null)
            try {
              if (memberModal === "addByName") {
                await addOrgMember.mutateAsync(data)
              } else if (memberModal === "addById") {
                await addUserToOrganization.mutateAsync(data)
              } else if (memberModal === "updateRole") {
                await updateOrgMemberRole.mutateAsync({
                  userOrgId: data.userOrgId as string | number,
                  roleName: String(data.roleName ?? ""),
                })
              } else {
                await updateOrgMemberDetails.mutateAsync({
                  userOrgId: data.userOrgId as string | number,
                  params: {
                    jobTitle: data.jobTitle ? String(data.jobTitle) : null,
                    employeeId: data.employeeId ? String(data.employeeId) : null,
                    departmentId: null,
                  },
                })
              }
              await refetch()
              setMemberModal(null)
            } catch (error) {
              setMemberError(error instanceof Error ? error.message : String(error))
            }
          }}
        />
      ) : null}
      {confirmDialogNode}
    </div>
  )
}
