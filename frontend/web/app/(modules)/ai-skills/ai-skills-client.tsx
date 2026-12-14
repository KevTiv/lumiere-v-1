"use client"

import { recordOptions, withLinkedPickers } from "@/lib/linked-options"
import { useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { toCreateAiSkillParams } from "@lumiere/erp-shared/ai-create-params"
import { Button, DashboardHeader, FormModal, Input, MissingOrganization, useRBAC, type FormConfig } from "@lumiere/ui"
import { EmptyStateCard } from "@lumiere/ui/components/empty-state-card"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { ListToolbar, ListToolbarField, ListToolbarFields } from "@lumiere/ui/composed/list-toolbar"
import {
  useRegisteredAiSkills,
  useAiTeamMemberSkills,
  useAiTeamMembers,
  useAssignTeamMemberSkill,
  useCreateAiSkill,
  useProvisionAiSurfaces,
  useSetAiSkillActive,
  useSyncAiSkills,
  useUnassignTeamMemberSkill,
  useUpsertAiSkillConfig,
  type AiSkillListItem,
} from "@lumiere/query-hooks/hooks/ai-skills"
import { agentRunCanBeCancelled, useAiAgentRuns, useCancelAiAgentRun } from "@lumiere/query-hooks/hooks/ai-agent-runs"
import { moduleQueryState, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"

import { SkillRegistryPanel } from "./skill-registry-panel"
import { SkillUserAccessPanel } from "./skill-user-access-panel"

export { AI_SKILLS_UI_REDUCERS } from "@/lib/ai-skills-ui-reducers"

type Translate = ReturnType<typeof useTranslation>["t"]

const createSkillForm = (t: Translate): FormConfig => ({
  id: "ai-skills-create",
  title: t("aiSkills.forms.create.title"),
  submitLabel: t("aiSkills.actions.createSkill"),
  sections: [
    {
      id: "skill",
      fields: [
        { id: "skill-key", type: "text", name: "skillKey", label: t("aiSkills.fields.skillKey"), required: true, width: "1/2" },
        { id: "name", type: "text", name: "name", label: t("aiSkills.fields.name"), required: true, width: "1/2" },
        { id: "category", type: "text", name: "category", label: t("aiSkills.fields.category"), defaultValue: "custom", width: "1/2" },
        {
          id: "description",
          type: "textarea",
          name: "description",
          label: t("aiSkills.fields.description"),
          rows: 2,
          width: "full",
        },
        {
          id: "prompt-template",
          type: "textarea",
          name: "promptTemplate",
          label: t("aiSkills.fields.promptTemplate"),
          required: true,
          rows: 4,
          width: "full",
        },
        {
          id: "required-tools",
          type: "text",
          name: "requiredTools",
          label: t("aiSkills.fields.requiredToolsCsv"),
          width: "1/2",
        },
        {
          id: "optional-tools",
          type: "text",
          name: "optionalTools",
          label: t("aiSkills.fields.optionalToolsCsv"),
          width: "1/2",
        },
        {
          id: "default-max-steps",
          type: "number",
          name: "defaultMaxSteps",
          label: t("aiSkills.fields.maxSteps"),
          defaultValue: 8,
          width: "1/3",
        },
        {
          id: "default-max-tool-calls",
          type: "number",
          name: "defaultMaxToolCalls",
          label: t("aiSkills.fields.maxToolCalls"),
          defaultValue: 16,
          width: "1/3",
        },
        { id: "is-active", type: "switch", name: "isActive", label: t("aiSkills.fields.active"), defaultValue: true, width: "1/3" },
      ],
    },
  ],
})

const skillConfigForm = (t: Translate, skillName: string): FormConfig => ({
  id: "ai-skills-config",
  title: t("aiSkills.forms.configure.title", { skillName }),
  submitLabel: t("aiSkills.actions.saveConfig"),
  sections: [
    {
      id: "config",
      fields: [
        { id: "is-enabled", type: "switch", name: "isEnabled", label: t("aiSkills.fields.enabled"), defaultValue: true, width: "1/2" },
        {
          id: "config-json",
          type: "textarea",
          name: "configJson",
          label: t("aiSkills.fields.configJson"),
          defaultValue: "{}",
          rows: 4,
          width: "full",
        },
        {
          id: "custom-instructions",
          type: "textarea",
          name: "customInstructions",
          label: t("aiSkills.fields.customInstructions"),
          rows: 3,
          width: "full",
        },
      ],
    },
  ],
})

const setActiveSkillForm = (t: Translate, skillName: string): FormConfig => ({
  id: "ai-skills-set-active",
  title: t("aiSkills.forms.setActive.title", { skillName }),
  submitLabel: t("aiSkills.actions.update"),
  sections: [
    {
      id: "active",
      fields: [
        { id: "active", type: "switch", name: "active", label: t("aiSkills.fields.active"), defaultValue: true, width: "1/2" },
      ],
    },
  ],
})

const assignSkillForm = (t: Translate): FormConfig => ({
  id: "ai-skills-assign",
  title: t("aiSkills.forms.assign.title"),
  submitLabel: t("aiSkills.actions.assignSkill"),
  sections: [
    {
      id: "assignment",
      fields: [
        {
          id: "team-member-id",
          type: "number",
          name: "teamMemberId",
          label: t("aiSkills.fields.teamMemberId"),
          required: true,
          width: "1/2",
        },
        { id: "skill-id", type: "number", name: "skillId", label: t("aiSkills.fields.skillId"), required: true, width: "1/2" },
        {
          id: "module-hint",
          type: "text",
          name: "moduleHint",
          label: t("aiSkills.fields.moduleHintOptional"),
          width: "1/2",
        },
        { id: "is-default", type: "switch", name: "isDefault", label: t("aiSkills.fields.defaultSkill"), width: "1/2" },
      ],
    },
  ],
})

function skillSourceLabel(t: Translate, skill: AiSkillListItem): string {
  if (skill.source === "bundled_md") return t("aiSkills.sources.localMd")
  if (skill.is_system) return t("aiSkills.sources.systemStdb")
  return t("aiSkills.sources.organization")
}

function agentRunStatusLabel(t: Translate, status: string): string {
  if (status === "running") return t("aiSkills.agentRuns.status.running")
  if (status === "pending") return t("aiSkills.agentRuns.status.pending")
  if (status === "awaiting_approval") return t("aiSkills.agentRuns.status.awaitingApproval")
  if (status === "agent_settled") return t("aiSkills.agentRuns.status.agentSettled")
  if (status === "budget_parked") return t("aiSkills.agentRuns.status.budgetParked")
  if (status === "completed") return t("aiSkills.agentRuns.status.completed")
  if (status === "cancelled") return t("aiSkills.agentRuns.status.cancelled")
  if (status === "failed") return t("aiSkills.agentRuns.status.failed")
  return status
}

export function AiSkillsClient({ organizationId }: { organizationId?: number }) {
  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />
  return <AiSkillsAccess organizationId={organizationId} />
}

function AiSkillsAccess({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const { activeCompanyReady, identity } = useErpSession()
  const selectedCompanyId = useOperatingCompanyId(organizationId)
  const companyId = activeCompanyReady ? selectedCompanyId : null
  if (permissionsReady !== true || !identity || !activeCompanyReady) {
    return <Skeleton className="h-28 w-full" aria-label={t("aiSkills.states.loadingSkills")} />
  }
  if (!checkPermission("ai_skill", "read").allowed) return <ModuleDataNotice state={{ status: "denied" }} />
  return (
    <AiSkillsLoaded
      key={JSON.stringify([identity, organizationId, companyId])}
      organizationId={organizationId}
      operatingCompanyId={companyId}
      identity={identity}
    />
  )
}

function AiSkillsLoaded({
  organizationId,
  operatingCompanyId,
  identity,
}: {
  organizationId: number
  operatingCompanyId: number | null
  identity: string
}) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const { orgId } = orgBigInts(organizationId)
  const skillsQuery = useRegisteredAiSkills(organizationId)
  const membersQuery = useAiTeamMembers(orgId)
  const assignmentsQuery = useAiTeamMemberSkills(orgId)
  const { data: skills = [], isLoading, error } = skillsQuery
  const { data: teamMembers = [] } = membersQuery
  const assignmentsState = moduleQueryState(assignmentsQuery)
  const assignmentInputsState = mergeModuleStates([moduleQueryState(membersQuery), moduleQueryState(skillsQuery)])
  const canManageAssignments = permissionsReady === true && checkPermission("ai_team_member", "write").allowed
  const canAssignSkill = canManageAssignments
    && assignmentInputsState.status === "ready"
    && assignmentsState.status === "ready"
  const syncSkills = useSyncAiSkills(organizationId)
  const provisionSurfaces = useProvisionAiSurfaces(organizationId, operatingCompanyId ?? undefined)
  const companySetup = operatingCompanyId != null && provisionSurfaces.data?.company_setup?.company_id === operatingCompanyId
    ? provisionSurfaces.data.company_setup
    : undefined
  const canCreateSkill = permissionsReady === true && checkPermission("ai_skill", "create").allowed
  const canWriteSkill = permissionsReady === true && checkPermission("ai_skill", "write").allowed
  const canProvisionSurfaces = canCreateSkill && canWriteSkill && checkPermission("ai_agent", "write").allowed
  const canManageSkillAccess = permissionsReady === true
    && checkPermission("role", "write").allowed
    && checkPermission("user_organization", "write").allowed
    && checkPermission("user_role_assignment", "create").allowed
    && checkPermission("user_role_assignment", "delete").allowed
    && checkPermission("org_permission", "create").allowed
    && checkPermission("org_permission", "delete").allowed
  const createSkill = useCreateAiSkill(organizationId)
  const setSkillActive = useSetAiSkillActive(organizationId)
  const upsertConfig = useUpsertAiSkillConfig()
  const assignSkill = useAssignTeamMemberSkill(organizationId)
  const unassignSkill = useUnassignTeamMemberSkill(organizationId)
  const agentRunsQuery = useAiAgentRuns(organizationId, operatingCompanyId, identity)
  const agentRunsState = moduleQueryState(agentRunsQuery)
  const canCancelRun = permissionsReady === true && checkPermission("ai_agent_run", "write").allowed
  const cancelRun = useCancelAiAgentRun(organizationId)

  const [modal, setModal] = useState<"create" | "assign" | "config" | "active" | null>(null)
  const [configSkill, setConfigSkill] = useState<{ id: number; name: string; companyId: number } | null>(null)
  const [skillSearch, setSkillSearch] = useState("")
  const [activeSkillTarget, setActiveSkillTarget] = useState<{ id: number; name: string } | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)

  const closeModal = () => {
    setModal(null)
    setConfigSkill(null)
    setActiveSkillTarget(null)
    setSubmitError(null)
  }

  const sortedSkills = useMemo(
    () => [...skills].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    [skills],
  )

  const skillSearchTerm = skillSearch.trim().toLocaleLowerCase()
  const matchingSkills = skillSearchTerm
    ? sortedSkills.filter((skill) => [skill.name, skill.skill_key, skill.category].some((value) => value.toLocaleLowerCase().includes(skillSearchTerm)))
    : sortedSkills

  const teamMemberNameById = useMemo(() => {
    const map = new Map<number, string>()
    for (const row of teamMembers) {
      const id = Number(row.id)
      if (Number.isFinite(id) && id > 0) {
        map.set(id, String(row.name ?? t("aiSkills.labels.memberNumber", { id })))
      }
    }
    return map
  }, [teamMembers, t])

  const assignSkillPickerForm = useMemo(
    () =>
      withLinkedPickers(assignSkillForm(t), {
        teamMemberId: recordOptions(teamMembers as unknown as Record<string, unknown>[], (row) => row.name),
        skillId: recordOptions(skills as unknown as Record<string, unknown>[], (row) => row.name),
      }),
    [teamMembers, skills, t],
  )

  const skillNameById = useMemo(() => {
    const map = new Map<number, string>()
    for (const skill of skills) {
      if (skill.id > 0) map.set(skill.id, skill.name)
    }
    return map
  }, [skills])

  const handleSync = async () => {
    if (!canWriteSkill || provisionSurfaces.isPending) return
    setSyncMessage(null)
    try {
      const response = await syncSkills.mutateAsync()
      setSyncMessage(t("aiSkills.messages.syncSuccess", { count: response.synced.length }))
    } catch (e) {
      setSyncMessage(e instanceof Error ? e.message : String(e))
    }
  }

  const handleModalSubmit = async (formData: Record<string, unknown>) => {
    setSubmitError(null)
    try {
      if (modal === "create" && canCreateSkill) {
        const params = toCreateAiSkillParams(formData)
        if (!params) throw new Error(t("common.paramsMapper.invalidSkill"))
        await createSkill.mutateAsync(params)
        setModal(null)
      } else if (modal === "config" && canWriteSkill && configSkill && configSkill.companyId === operatingCompanyId) {
        const configRaw = String(formData.configJson ?? "{}").trim()
        JSON.parse(configRaw)
        await upsertConfig.mutateAsync({
          companyId: configSkill.companyId,
          skillId: configSkill.id,
          isEnabled: Boolean(formData.isEnabled),
          configJson: configRaw,
          customInstructions: String(formData.customInstructions ?? "").trim() || undefined,
        })
        setModal(null)
        setConfigSkill(null)
      } else if (modal === "assign") {
        if (!canAssignSkill) throw new Error(t("aiSkills.assignments.unavailable", { defaultValue: "Skill assignments are unavailable." }))
        await assignSkill.mutateAsync({
          teamMemberId: BigInt(Number(formData.teamMemberId)),
          skillId: BigInt(Number(formData.skillId)),
          isDefault: Boolean(formData.isDefault),
          moduleHint: String(formData.moduleHint ?? "").trim() || undefined,
        })
        setModal(null)
      } else if (modal === "active" && canWriteSkill && activeSkillTarget) {
        await setSkillActive.mutateAsync({
          skillId: activeSkillTarget.id,
          active: Boolean(formData.active),
        })
        setModal(null)
        setActiveSkillTarget(null)
      }
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : String(e))
    }
  }

  const isPending =
    syncSkills.isPending ||
    provisionSurfaces.isPending ||
    createSkill.isPending ||
    setSkillActive.isPending ||
    upsertConfig.isPending ||
    assignSkill.isPending ||
    unassignSkill.isPending

  return (
    <div className="space-y-(--group-gap)">
      <DashboardHeader
        title={t("aiSkills.title")}
        description={t("aiSkills.description")}
        actions={[
          ...(canCreateSkill ? [{
            label: t("aiSkills.actions.createSkill"),
            testId: "ai-skills-create",
            onClick: () => {
              setSubmitError(null)
              setModal("create")
            },
          }] : []),
          ...(canWriteSkill ? [{
            label: syncSkills.isPending
              ? t("aiSkills.actions.syncing")
              : t("aiSkills.actions.syncBundledSkills"),
            onClick: () => handleSync(),
            variant: "outline" as const,
          }] : []),
        ]}
      />

      {canProvisionSurfaces ? <section aria-labelledby="ai-feature-setup-title" className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="ai-feature-setup-title" className="text-sm font-semibold">AI binding and catalog setup</h2>
            <p className="text-sm text-muted-foreground">Apply eligible company defaults while preserving custom settings and disabled skills.</p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={isPending || !canProvisionSurfaces || !operatingCompanyId || !!companySetup}
            onClick={() => provisionSurfaces.mutate()}
            data-testid="ai-skills-provision-surfaces"
          >
            {provisionSurfaces.isPending ? "Applying bindings…" : "Apply binding/catalog defaults"}
          </Button>
        </div>
        {!operatingCompanyId ? (
          <p className="text-sm text-muted-foreground">{t("aiSkills.setup.companyRequired")}</p>
        ) : null}
        {companySetup ? (
          <div role="status" className="space-y-2 text-sm">
            <p>{companySetup.message}</p>
            <ul className="space-y-1">
              {provisionSurfaces.data?.skills.map((skill) => (
                <li key={skill.skill_key} className="flex flex-wrap justify-between gap-2">
                  <span>{t(`aiSkills.setup.skills.${skill.skill_key}`)}</span>
                  <span className="text-muted-foreground">{t(`aiSkills.setup.status.${skill.status}`)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {provisionSurfaces.error ? (
          <p role="alert" className="text-sm text-destructive">{provisionSurfaces.error.message}</p>
        ) : null}
      </section> : null}

      {syncMessage ? (
        <p className="text-sm text-muted-foreground" role="status">
          {syncMessage}
        </p>
      ) : null}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error instanceof Error ? error.message : String(error)}
        </p>
      ) : null}

      {isLoading ? <p className="text-sm text-muted-foreground">{t("aiSkills.states.loadingSkills")}</p> : null}

      {sortedSkills.length > 0 ? (
        <ListToolbar>
          <ListToolbarFields search={
            <ListToolbarField label={t("aiSkills.catalog.search", { defaultValue: "Search skills" })}>
              <Input type="search" value={skillSearch} onChange={(event) => setSkillSearch(event.target.value)} />
            </ListToolbarField>
          } />
        </ListToolbar>
      ) : null}
      {!isLoading && !error && matchingSkills.length === 0 ? (
        <EmptyStateCard
          compact
          title={skillSearchTerm
            ? t("aiSkills.catalog.noResults", { defaultValue: "No skills match your search" })
            : t("aiSkills.catalog.empty", { defaultValue: "No registered skills available" })}
        />
      ) : null}
      <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {matchingSkills.map((skill) => (
          <div
            key={`${skill.skill_key}-${skill.id}`}
            className="min-w-0 rounded-xl border border-border bg-card p-4 [overflow-wrap:anywhere]"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-semibold">{skill.name}</p>
              <span className="rounded bg-muted px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                {skillSourceLabel(t, skill)}
              </span>
            </div>
            <p className="mt-1 font-mono text-[11px] text-muted-foreground">{skill.skill_key}</p>
            <p className="mt-2 text-xs text-muted-foreground">
              {skill.description ?? t("aiSkills.labels.categorySkill", { category: skill.category })}
            </p>
            {skill.id > 0 && canWriteSkill ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="ai-skills-set-active"
                  className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50"
                  disabled={setSkillActive.isPending}
                  onClick={() => {
                    setSubmitError(null)
                    setActiveSkillTarget({ id: skill.id, name: skill.name })
                    setModal("active")
                  }}
                >
                  {t("aiSkills.actions.setActive")}
                </button>
                <button
                  type="button"
                  className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50"
                  disabled={!operatingCompanyId}
                  onClick={() => {
                    if (!operatingCompanyId) return
                    setSubmitError(null)
                    setConfigSkill({ id: skill.id, name: skill.name, companyId: operatingCompanyId })
                    setModal("config")
                  }}
                >
                  {t("aiSkills.actions.configure")}
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {canManageSkillAccess ? (
        <SkillUserAccessPanel key={organizationId} organizationId={organizationId} skills={sortedSkills} />
      ) : null}

      <SkillRegistryPanel
        organizationId={orgId}
        companyId={operatingCompanyId}
        skills={sortedSkills.filter((skill) => !skill.is_system && !skill.execution_route)}
      />

      <section className="rounded-xl border border-border bg-card" data-testid="ai-skill-assignments-panel">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4">
          <div>
            <h2 className="text-base font-semibold">{t("aiSkills.assignments.title")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("aiSkills.assignments.description")}
            </p>
          </div>
          <button
            type="button"
            data-testid="ai-skills-assign"
            disabled={!canAssignSkill}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted/50"
            onClick={() => {
              setSubmitError(null)
              setModal("assign")
            }}
          >
            {t("aiSkills.actions.assignSkill")}
          </button>
        </div>
        <div className="divide-y divide-border">
          {assignmentsState.status === "loading" ? (
            <p role="status" className="px-(--panel-padding) py-(--group-gap) text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : assignmentsState.status !== "ready" ? (
            <ModuleDataNotice state={{ ...assignmentsState, message: t("aiSkills.assignments.unavailable", { defaultValue: "Skill assignments are unavailable." }) }} />
          ) : !assignmentsQuery.data?.length ? (
            <p className="px-(--panel-padding) py-(--group-gap) text-sm text-muted-foreground">{t("aiSkills.assignments.empty")}</p>
          ) : (
            assignmentsQuery.data.map((row) => {
              const assignmentId = Number(row.id)
              const memberId = Number(row.teamMemberId)
              const skillId = Number(row.skillId)
              return (
                <div
                  key={String(row.id)}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium">
                      {teamMemberNameById.get(memberId) ?? t("aiSkills.labels.memberNumber", { id: memberId })} →{" "}
                      {skillNameById.get(skillId) ?? t("aiSkills.labels.skillNumber", { id: skillId })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("aiSkills.labels.assignmentNumber", { id: assignmentId })}
                      {row.isDefault ? t("aiSkills.labels.defaultSuffix") : ""}
                    </p>
                    {unassignSkill.isError && unassignSkill.variables === assignmentId ? (
                      <p role="alert" className="mt-1 text-xs text-destructive">{unassignSkill.error.message}</p>
                    ) : null}
                  </div>
                  {canManageAssignments ? (
                    <button
                      type="button"
                      className="text-xs text-destructive hover:underline"
                      disabled={unassignSkill.isPending}
                      onClick={async () => {
                        if (!(await confirmDialog({ description: t("aiSkills.confirm.removeAssignment") }))) return
                        unassignSkill.mutate(assignmentId)
                      }}
                    >
                      {t("aiSkills.actions.unassign")}
                    </button>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
        {assignmentsState.status === "ready" && assignmentInputsState.status !== "ready" && assignmentInputsState.status !== "loading" ? (
          <ModuleDataNotice state={{ ...assignmentInputsState, message: t("aiSkills.assignments.inputsUnavailable", { defaultValue: "The skill or team-member list is unavailable." }) }} />
        ) : null}
      </section>

      {modal === "create" && canCreateSkill ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) closeModal()
          }}
          config={createSkillForm(t)}
          isPending={isPending}
          closeOnSubmit={false}
          submitError={submitError}
          onSubmit={handleModalSubmit}
        />
      ) : null}

      {modal === "config" && canWriteSkill && configSkill && configSkill.companyId === operatingCompanyId ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) closeModal()
          }}
          config={skillConfigForm(t, configSkill.name)}
          isPending={isPending}
          closeOnSubmit={false}
          submitError={submitError}
          onSubmit={handleModalSubmit}
        />
      ) : null}

      {modal === "assign" ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) closeModal()
          }}
          config={assignSkillPickerForm}
          isPending={isPending}
          closeOnSubmit={false}
          submitError={submitError}
          onSubmit={handleModalSubmit}
        />
      ) : null}

      {modal === "active" && canWriteSkill && activeSkillTarget ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) closeModal()
          }}
          config={setActiveSkillForm(t, activeSkillTarget.name)}
          isPending={isPending}
          closeOnSubmit={false}
          submitError={submitError}
          onSubmit={handleModalSubmit}
        />
      ) : null}

      <section className="rounded-xl border border-border bg-card p-4 space-y-3" data-testid="ai-agent-runs-panel">
        <h2 className="text-base font-semibold">{t("aiSkills.agentRuns.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("aiSkills.agentRuns.description")}</p>
        {operatingCompanyId === null ? (
          <p role="status" className="text-sm text-muted-foreground">{t("aiSkills.agentRuns.chooseCompany", { defaultValue: "Select a company to view its agent runs." })}</p>
        ) : agentRunsState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>
        ) : agentRunsState.status !== "ready" ? (
          <ModuleDataNotice
            state={agentRunsState.status === "denied"
              ? agentRunsState
              : { ...agentRunsState, message: t("aiSkills.agentRuns.unavailable") }}
          />
        ) : !agentRunsQuery.data?.length ? (
          <p className="text-sm text-muted-foreground">{t("aiSkills.agentRuns.empty")}</p>
        ) : (
          <ul className="space-y-2">
            {agentRunsQuery.data.map((run) => (
              <li key={run.id} className="flex items-center justify-between gap-3 rounded border px-3 py-2 text-sm">
                <div>
                  <p className="font-medium">{run.runKey || t("aiSkills.labels.number", { id: run.id })}</p>
                  <p className="text-xs text-muted-foreground">
                    {agentRunStatusLabel(t, run.status)}
                    {run.summary ? ` — ${run.summary}` : ""}
                    {run.stepCount != null ? t("aiSkills.agentRuns.stepCount", { count: run.stepCount }) : ""}
                  </p>
                  {cancelRun.isError && cancelRun.variables?.runId === run.id && cancelRun.variables.companyId === run.companyId ? (
                    <p role="alert" className="mt-1 text-xs text-destructive">{cancelRun.error.message}</p>
                  ) : null}
                </div>
                {canCancelRun && agentRunCanBeCancelled(run.status) ? (
                  <button
                    type="button"
                    className="text-xs underline"
                    disabled={cancelRun.isPending}
                    onClick={() => cancelRun.mutate({ companyId: run.companyId, runId: run.id })}
                  >
                    {t("aiSkills.actions.cancel")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {confirmDialogNode}
    </div>
  )
}
