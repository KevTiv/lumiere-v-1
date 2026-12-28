"use client"
import { helpdeskTicketState, ticketPriority } from "@lumiere/erp-shared/state-registry"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { withInlineEdits } from "@lumiere/ui/lib/with-inline-edits"
import type { KpiTileDef } from "@lumiere/ui/lib/kpi-tiles"
import { ticketKpis } from "./ticket-kpis"
import { requiredInlineText, ticketPriorityPatch } from "@/lib/inline-edit-params"

import { useCallback, useEffect, useMemo, useState } from "react"
import { canUseModuleData, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useTranslation } from "@lumiere/i18n"
import {
  ModuleView,
  RecordChatter,
  FormModal,
  CsvImportModal,
  CSV_IMPORT_CONTRACTS,
  csvImportForm,
  newHelpdeskTicketForm,
  newHelpdeskTeamForm,
  newHelpdeskStageForm,
  newHelpdeskSlaForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  helpdeskTicketDetailForm,
  helpdeskTicketsWithBoard,
} from "@lumiere/ui"
import type { FormConfig, ModuleConfig, EntityAction, EntityTableConfig, EntityViewConfig } from "@lumiere/ui"
import { helpdeskModuleConfig } from "@/lib/module-dashboard-configs"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useHelpdeskModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useHelpdeskTickets,
  useHelpdeskTeams,
  useHelpdeskStages,
  useHelpdeskSlas,
  useCreateTicket,
  useCreateHelpdeskTeam,
  useCreateHelpdeskStage,
  useCreateHelpdeskSla,
  useUpdateTicket,
  useAssignTicket,
  useCloseTicket,
  useReopenTicket,
  useImportHelpdeskTicketCsv,
  useImportHelpdeskTeamCsv,
  useImportHelpdeskStageCsv,
  useImportHelpdeskSlaCsv,
} from "@lumiere/query-hooks/hooks/helpdesk"
import type {
  UpdateTicketParams,
  HelpdeskTicket,
  HelpdeskTeam,
  HelpdeskStage,
  HelpdeskSla,
} from "@lumiere/query-hooks/hooks/helpdesk"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import {
  toCreateHelpdeskSlaParams,
  toCreateHelpdeskStageParams,
  toCreateHelpdeskTeamParams,
  toCreateTicketParams,
} from "@/lib/helpdesk-create-params"
import {
  helpdeskTeamRowsToSelectOptions,
  helpdeskStageRowsToSelectOptionsWithTeams,
  helpdeskSlaRowsToSelectOptions,
} from "@/lib/form-lookup"
import { identityToHex, normalizeHelpdeskTicketRow, ticketIsClosable, ticketIsReopenable } from "@/lib/helpdesk-display"
import { useOrgUsers } from "@lumiere/query-hooks/hooks/inventory"
import { HelpdeskTicketDialog } from "./helpdesk-ticket-dialog"
import { XCircle, RotateCcw, Pencil } from "lucide-react"

interface HelpdeskClientProps {
  initialTickets?: HelpdeskTicket[]
  initialTeams?: HelpdeskTeam[]
  initialStages?: HelpdeskStage[]
  initialSlas?: HelpdeskSla[]
  organizationId?: number
}

type HelpdeskClientLoadedProps = Omit<HelpdeskClientProps, "organizationId"> & {
  organizationId: number
}

type MutableUpdateTicketParams = {
  -readonly [K in keyof UpdateTicketParams]?: UpdateTicketParams[K]
}

function helpdeskPriorityValue(priority: unknown): string {
  return ticketPriority.id(priority)?.toLowerCase() ?? "normal"
}

function toUpdateTicketPriority(priority: string): UpdateTicketParams["priority"] {
  if (priority === "low") return { tag: "Low" }
  if (priority === "high") return { tag: "High" }
  if (priority === "urgent") return { tag: "Urgent" }
  return { tag: "Normal" }
}

export function HelpdeskClient(props: HelpdeskClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <HelpdeskClientLoaded {...props} organizationId={props.organizationId} />
}

const HELPDESK_CSV_CONTRACT = {
  ticket: "helpdeskTicket",
  team: "helpdeskTeam",
  stage: "helpdeskStage",
  sla: "helpdeskSla",
} as const

function HelpdeskClientLoaded({
  initialTickets,
  initialTeams,
  initialStages,
  initialSlas,
  organizationId,
}: HelpdeskClientLoadedProps) {
  useHelpdeskModuleSubscription()
  const { t } = useTranslation()
  const moduleConfig = useMemo(() => helpdeskModuleConfig(t), [t])
  const tabIds = useMemo(() => moduleConfig.tabs.map((tab) => tab.id), [moduleConfig.tabs])
  const { activeTab, setActiveTab } = useModuleTab(moduleConfig.defaultTab ?? "dashboard", tabIds)
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string } | null>(null)
  const [csvImportKind, setCsvImportKind] = useState<"ticket" | "team" | "stage" | "sla" | null>(null)

  const ticketsRead = moduleCollection(useHelpdeskTickets(orgId, initialTickets))
  const ticketsRaw = ticketsRead.rows
  const ticketsLoading = ticketsRead.state.status === "loading"
  const teamsRead = moduleCollection(useHelpdeskTeams(orgId, initialTeams))
  const teams = teamsRead.rows
  const stagesRead = moduleCollection(useHelpdeskStages(orgId, initialStages))
  const stages = stagesRead.rows
  const slasRead = moduleCollection(useHelpdeskSlas(orgId, initialSlas))
  const slas = slasRead.rows
  const { data: orgUsers = [] } = useOrgUsers()

  const tickets = useMemo(
    () => (ticketsRaw as Record<string, unknown>[]).map(normalizeHelpdeskTicketRow),
    [ticketsRaw],
  )

  const createTicket = useCreateTicket(orgId)
  const createTeam = useCreateHelpdeskTeam(orgId)
  const createStage = useCreateHelpdeskStage(orgId)
  const createSla = useCreateHelpdeskSla(orgId)
  const updateTicket = useUpdateTicket(orgId)
  const assignTicket = useAssignTicket(orgId)
  const closeTicket = useCloseTicket(orgId)
  const reopenTicket = useReopenTicket(orgId)
  const importTicketsCsv = useImportHelpdeskTicketCsv(orgId)
  const importTeamsCsv = useImportHelpdeskTeamCsv(orgId)
  const importStagesCsv = useImportHelpdeskStageCsv(orgId)
  const importSlasCsv = useImportHelpdeskSlaCsv(orgId)

  const [selectedTicket, setSelectedTicket] = useState<Record<string, unknown> | null>(null)
  const [ticketDialogOpen, setTicketDialogOpen] = useState(false)
  const [ticketBusy, setTicketBusy] = useState(false)

  const teamFieldOptions = useMemo(() => {
    const fromApi = helpdeskTeamRowsToSelectOptions(teams)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("common.lookup.noTeams"), disabled: true }]
  }, [teams, t])

  const stageFieldOptions = useMemo(
    () =>
      helpdeskStageRowsToSelectOptionsWithTeams(stages, teams).length > 0
        ? helpdeskStageRowsToSelectOptionsWithTeams(stages, teams)
        : [{ value: "", label: t("common.lookup.noStages"), disabled: true }],
    [stages, teams, t],
  )

  const slaFieldOptions = useMemo(() => {
    const fromApi = helpdeskSlaRowsToSelectOptions(slas)
    if (fromApi.length > 0) return [{ value: "", label: t("helpdesk.forms.newTicket.fields.slaPlaceholder") }, ...fromApi]
    return [{ value: "", label: t("helpdesk.forms.newTicket.fields.slaPlaceholder"), disabled: true }]
  }, [slas, t])

  const stageOptionsForSlaTab = useMemo(() => {
    const o = helpdeskStageRowsToSelectOptionsWithTeams(stages, teams)
    return o.length > 0 ? o : [{ value: "", label: t("common.lookup.noStages"), disabled: true }]
  }, [stages, teams, t])

  const teamFormConfig = useMemo(() => newHelpdeskTeamForm(t), [t])
  const stageFormConfig = useMemo(
    () => mergeSelectOptionsForFields(newHelpdeskStageForm(t), { teamId: teamFieldOptions }),
    [t, teamFieldOptions],
  )
  const slaFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newHelpdeskSlaForm(t), {
        teamId: teamFieldOptions,
        stageId: stageOptionsForSlaTab,
      }),
    [t, teamFieldOptions, stageOptionsForSlaTab],
  )

  const ticketFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newHelpdeskTicketForm(t), {
        teamId: teamFieldOptions,
        stageId: stageFieldOptions,
        slaId: slaFieldOptions,
      }),
    [t, teamFieldOptions, stageFieldOptions, slaFieldOptions],
  )

  const priorityOptions = useMemo(
    () => [
      { value: "low", label: t("helpdesk.forms.newTicket.fields.options.low") },
      { value: "normal", label: t("helpdesk.forms.newTicket.fields.options.normal") },
      { value: "high", label: t("helpdesk.forms.newTicket.fields.options.high") },
      { value: "urgent", label: t("helpdesk.forms.newTicket.fields.options.urgent") },
    ],
    [t],
  )

  const agentSelectOptions = useMemo(() => {
    return (orgUsers as Record<string, unknown>[]).map((u) => {
      const raw = u.identity ?? u.identityHex ?? u.userIdentity
      const value =
        typeof raw === "string"
          ? raw
          : identityToHex(raw)
            ? `0x${identityToHex(raw)}`
            : ""
      const label = String(u.name ?? u.email ?? value.slice(0, 10))
      return { value, label }
    }).filter((o) => o.value !== "")
  }, [orgUsers])

  const ticketDetailFormConfig = useMemo(() => {
    if (!selectedTicket) return null
    const id = String(selectedTicket.id ?? "")
    const st = helpdeskTicketState.id(selectedTicket.state) ?? ""
    const pr = helpdeskPriorityValue(selectedTicket.priority)
    const stageId = String(selectedTicket.stageId ?? "")
    const uid = selectedTicket.userId
    const agentValue =
      typeof uid === "string"
        ? uid
        : identityToHex(uid)
          ? `0x${identityToHex(uid)}`
          : ""
    return helpdeskTicketDetailForm(t, {
      ticketId: id,
      name: String(selectedTicket.name ?? ""),
      description: String(selectedTicket.description ?? ""),
      stageId,
      priority: pr,
      agentIdentityHex: agentValue,
      stateTag: st,
      stageOptions: stageFieldOptions.filter((o) => !("disabled" in o && o.disabled)),
      priorityOptions,
      agentOptions: agentSelectOptions,
    })
  }, [selectedTicket, t, stageFieldOptions, priorityOptions, agentSelectOptions])

  const ticketRowActions = useMemo((): EntityAction[] => {
    return [
      {
        id: "edit-ticket",
        label: t("helpdesk.actions.editTicket"),
        icon: Pencil,
        requiresSelection: true,
        onClick: (rows) => {
          const row = rows[0]
          if (!row) return
          setSelectedTicket(row)
          setTicketDialogOpen(true)
        },
      },
      {
        id: "close-ticket",
        label: t("helpdesk.forms.ticketDetail.closeTicket"),
        icon: XCircle,
        requiresSelection: true,
        isApplicable: (rows) => rows.every(ticketIsClosable),
        successMessage: t("common.actionCompleted", { action: t("helpdesk.forms.ticketDetail.closeTicket") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id || !ticketIsClosable(row)) return
          await closeTicket.mutateAsync({ ticketId: Number(row.id) })
        },
      },
      {
        id: "reopen-ticket",
        label: t("helpdesk.forms.ticketDetail.reopenTicket"),
        icon: RotateCcw,
        requiresSelection: true,
        isApplicable: (rows) => rows.every(ticketIsReopenable),
        successMessage: t("common.actionCompleted", { action: t("helpdesk.forms.ticketDetail.reopenTicket") }),
        onClick: async (rows) => {
          const row = rows[0]
          if (!row?.id || !ticketIsReopenable(row)) return
          await reopenTicket.mutateAsync({ ticketId: Number(row.id) })
        },
      },
    ]
  }, [t, closeTicket, reopenTicket])

  const ticketsEntityConfig = useMemo((): EntityViewConfig => {
    const tab = moduleConfig.tabs.find((x) => x.id === "tickets")
    const base = tab?.entityConfig
    if (!base || base.view.mode !== "table") {
      return {
        id: "helpdesk-tickets-table",
        title: t("helpdesk.tickets.title"),
        view: { mode: "table", rowKey: "id", columns: [], actions: ticketRowActions },
      }
    }
    const view = base.view as EntityTableConfig
    return withInlineEdits(
      {
        ...base,
        view: {
          ...view,
          actions: ticketRowActions,
        },
      },
      {
        name: {
          kind: "text",
          save: async (row, value) => {
            const name = requiredInlineText(
              value,
              t("helpdesk.inlineEdit.nameRequired", { defaultValue: "A ticket needs a subject" }),
            )
            await updateTicket.mutateAsync({ ticketId: Number(row.id), params: { name } })
          },
        },
        priority: {
          kind: "select",
          options: priorityOptions,
          save: async (row, value) => {
            await updateTicket.mutateAsync({ ticketId: Number(row.id), params: ticketPriorityPatch(value) })
          },
        },
      },
    )
  }, [moduleConfig.tabs, t, ticketRowActions, updateTicket, priorityOptions])

  const liveSections = useMemo(() => {
    const active = tickets.filter((tk) => {
      const s = String(tk.state)
      return s === "New" || s === "InProgress" || s === "OnHold"
    }).length
    const closed = tickets.filter((tk) => String(tk.state) === "Closed").length
    const urgent = tickets.filter((tk) => String(tk.priority) === "urgent").length
    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                { label: t("helpdesk.dashboard.totalTickets"), value: String(tickets.length), icon: "HelpCircle" },
                { label: t("helpdesk.dashboard.open"), value: String(active), icon: "AlertCircle" },
                { label: t("helpdesk.dashboard.solved"), value: String(closed), icon: "CheckCircle" },
                { label: t("helpdesk.dashboard.urgent"), value: String(urgent), icon: "Zap" },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            new_ticket: () => setQuickActionForm({ form: ticketFormConfig, action: "createTicket" }),
            import_tickets_csv: () => setCsvImportKind("ticket"),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: (w.data.actions as { id: string; label: string; icon?: string; color?: string }[]).map(
                (a) => ({
                  ...a,
                  onClick:
                    handlers[a.id] ??
                    (() => {
                      console.warn(`Unhandled quick action: ${a.id}`)
                    }),
                }),
              ),
            },
          }
        }
        return w
          })
  }, [tickets, moduleConfig, t, ticketFormConfig])

  const addCsvToolbar = useCallback(
    (
      ec: EntityViewConfig | undefined,
      id: string,
      label: string,
      contract: "helpdeskTeam" | "helpdeskStage" | "helpdeskSla",
      kind: "team" | "stage" | "sla",
    ): EntityViewConfig | undefined => {
      if (!ec || ec.view.mode !== "table") return ec
      return {
        ...ec,
        view: {
          ...ec.view,
          actions: [
            {
              id,
              label,
              permission: { resource: CSV_IMPORT_CONTRACTS[contract].resource, action: "create" },
              onClick: () => setCsvImportKind(kind),
            },
            ...(ec.view.actions ?? []),
          ],
        },
      }
    },
    [],
  )

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
          if (tab.id === "dashboard" && ticketsRead.state.status === "ready") {
            return {
              ...tab,
              primaryAction: (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                  title={t("helpdesk.liveQueueHint", {
                    defaultValue: "Live support ticket queue.",
                  })}
                >
                  <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  {t("common.live", { defaultValue: "Live" })}
                </span>
              ),
            }
          }
          if (tab.id === "tickets") {
            return {
              ...tab,
              createForm: ticketFormConfig,
              entityConfig: helpdeskTicketsWithBoard(t, ticketsEntityConfig),
            }
          }
          if (tab.id === "teams") {
            return { ...tab, createForm: teamFormConfig, entityConfig: addCsvToolbar(tab.entityConfig, "csv-teams", t("helpdesk.actions.importTeamsCsv", { defaultValue: "Import teams (CSV)" }), "helpdeskTeam", "team") }
          }
          if (tab.id === "stages") {
            return { ...tab, createForm: stageFormConfig, entityConfig: addCsvToolbar(tab.entityConfig, "csv-stages", t("helpdesk.actions.importStagesCsv", { defaultValue: "Import stages (CSV)" }), "helpdeskStage", "stage") }
          }
          if (tab.id === "slas") {
            return { ...tab, createForm: slaFormConfig, entityConfig: addCsvToolbar(tab.entityConfig, "csv-slas", t("helpdesk.actions.importSlasCsv", { defaultValue: "Import SLAs (CSV)" }), "helpdeskSla", "sla") }
          }
          return tab
        }),
      }) as ModuleConfig,
    [liveSections, moduleConfig, ticketFormConfig, teamFormConfig, stageFormConfig, slaFormConfig, ticketsEntityConfig, ticketsRead.state.status, addCsvToolbar, t],
  )

  const data = useMemo(
    () => ({
      tickets,
      teams,
      stages,
      slas,
    }),
    [tickets, teams, stages, slas],
  )

  const kpiStrips = useMemo<Record<string, { tiles: KpiTileDef[]; loading?: boolean }>>(
    () => ({
      tickets: {
        tiles: ticketKpis(tickets as Record<string, unknown>[], { t, now: new Date(), currencyCodeById: new Map() }),
        loading: ticketsLoading,
      },
    }),
    [tickets, ticketsLoading, t],
  )

  const dataState = {
    dashboard: ticketsRead.state,
    tickets: ticketsRead.state,
    teams: teamsRead.state,
    stages: stagesRead.state,
    slas: slasRead.state,
  }
  const actionTabs: Record<string, keyof typeof dataState> = {
    createTicket: "tickets", createHelpdeskTeam: "teams", createHelpdeskStage: "stages", createHelpdeskSla: "slas",
  }
  const csvTabs = { ticket: "tickets", team: "teams", stage: "stages", sla: "slas" } as const
  const actionUsable = (action: string) => {
    const tab = actionTabs[action]
    return tab == null || canUseModuleData(dataState[tab])
  }
  const ticketsUsable = canUseModuleData(ticketsRead.state)
  const quickActionUsable = quickActionForm == null || actionUsable(quickActionForm.action)
  const csvSourceState = csvImportKind == null ? undefined : dataState[csvTabs[csvImportKind]]
  useEffect(() => {
    // Dialogs close when the collection they act on becomes denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!ticketsUsable) {
      setTicketDialogOpen(false)
      setSelectedTicket(null)
    }
  }, [quickActionUsable, ticketsUsable])

  const handleFormSubmit = async (tabId: string, action: string, formData: Record<string, unknown>) => {
    if (!actionUsable(action)) throw new Error("Required data is unavailable. Refresh and try again.")
    if (action === "createTicket") {
      const params = toCreateTicketParams(formData)
      if (!params) {
        throw new Error("Select a team and stage and enter a ticket subject before saving. Your entries are retained.")
      }
      await createTicket.mutateAsync(params)
      return
    }

    if (action === "createHelpdeskTeam") {
      const params = toCreateHelpdeskTeamParams(formData)
      if (!params) {
        throw new Error("Enter a team name before saving. Your entries are retained.")
      }
      await createTeam.mutateAsync(params)
      return
    }

    if (action === "createHelpdeskStage") {
      const params = toCreateHelpdeskStageParams(formData)
      if (!params) {
        throw new Error("Enter a stage name before saving. Your entries are retained.")
      }
      await createStage.mutateAsync(params)
      return
    }

    if (action === "createHelpdeskSla") {
      const params = toCreateHelpdeskSlaParams(formData)
      if (!params) {
        throw new Error("Enter an SLA name and select a team and stage before saving. Your entries are retained.")
      }
      await createSla.mutateAsync(params)
    }
  }

  const isFormMutationPending =
    createTicket.isPending ||
    createTeam.isPending ||
    createStage.isPending ||
    createSla.isPending ||
    updateTicket.isPending ||
    assignTicket.isPending ||
    closeTicket.isPending ||
    reopenTicket.isPending ||
    importTicketsCsv.isPending ||
    importTeamsCsv.isPending ||
    importStagesCsv.isPending ||
    importSlasCsv.isPending

  const onRowClick = (tabId: string, row: Record<string, unknown>) => {
    if (tabId !== "tickets") return
    setSelectedTicket(row)
    setTicketDialogOpen(true)
  }

  const handleTicketSave = async (formData: Record<string, unknown>) => {
    if (!selectedTicket) throw new Error("Select a ticket before saving.")
    if (!ticketsUsable) throw new Error("Required data is unavailable. Refresh and try again.")
    const ticketId = Number(selectedTicket.id)
    const origName = String(selectedTicket.name ?? "")
    const origDesc = selectedTicket.description != null ? String(selectedTicket.description) : ""
    const origStage = String(selectedTicket.stageId ?? "")
    const origPr = helpdeskPriorityValue(selectedTicket.priority)
    const origAgent = identityToHex(selectedTicket.userId)
    const name = String(formData.name ?? "").trim()
    const desc = formData.description != null ? String(formData.description) : ""
    const stageId = String(formData.stageId ?? "")
    const pr = String(formData.priority ?? "normal").toLowerCase()
    const agentVal = String(formData.agentIdentityHex ?? "")
    const agentHex = agentVal.replace(/^0x/i, "").toLowerCase()

    setTicketBusy(true)
    try {
      const params: MutableUpdateTicketParams = {}
      if (name !== origName) params.name = name
      if (desc !== origDesc) params.description = (desc === "" ? null : desc) as UpdateTicketParams["description"]
      if (stageId !== origStage && stageId !== "") params.stageId = BigInt(stageId)
      if (pr !== origPr) params.priority = toUpdateTicketPriority(pr)
      if (Object.keys(params).length > 0) {
        await updateTicket.mutateAsync({ ticketId, params })
      }
      if (agentHex !== origAgent && ticketIsClosable(selectedTicket)) {
        if (agentVal !== "") {
          await assignTicket.mutateAsync({
            ticketId,
            agentIdentityHex: agentVal,
          })
        }
      }
      setTicketDialogOpen(false)
      setSelectedTicket(null)
    } finally {
      setTicketBusy(false)
    }
  }

  return (
    <>
      <ModuleView
        config={config}
        data={data}
        dataState={dataState}
        kpiStrips={kpiStrips}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        onFormSubmit={handleFormSubmit}
        onRowClick={onRowClick}
        isPending={isFormMutationPending}
      />
      <FormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? ticketFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      {csvImportKind ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={`helpdesk_${csvImportKind}`}
          key={csvImportKind}
          onClose={() => setCsvImportKind(null)}
          config={csvImportForm(
            t,
            t(`helpdesk.forms.csvImport.${csvImportKind}.title`),
            t(`helpdesk.forms.csvImport.${csvImportKind}.description`),
          )}
          columns={CSV_IMPORT_CONTRACTS[HELPDESK_CSV_CONTRACT[csvImportKind]]}
          templateFileName={`helpdesk-${csvImportKind}-import-template.csv`}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvImportKind === "ticket") await importTicketsCsv.mutateAsync(text)
            else if (csvImportKind === "team") await importTeamsCsv.mutateAsync(text)
            else if (csvImportKind === "stage") await importStagesCsv.mutateAsync(text)
            else await importSlasCsv.mutateAsync(text)
          }}
        />
      ) : null}
      {ticketDetailFormConfig && selectedTicket && ticketsUsable ? (
        <HelpdeskTicketDialog
          open={ticketDialogOpen}
          onOpenChange={(open) => {
            setTicketDialogOpen(open)
            if (!open) setSelectedTicket(null)
          }}
          formConfig={ticketDetailFormConfig}
          stateTag={helpdeskTicketState.id(selectedTicket.state) ?? ""}
          isBusy={ticketBusy}
          discussion={
            organizationId && /^\d+$/.test(String(selectedTicket.id)) ? (
              <RecordChatter
                organizationId={organizationId}
                resModel="helpdesk_ticket"
                resId={BigInt(String(selectedTicket.id))}
                recordTitle={String(selectedTicket.name ?? "")}
              />
            ) : undefined
          }
          onSave={handleTicketSave}
          onCloseTicket={async () => {
            if (!selectedTicket || !ticketIsClosable(selectedTicket)) return
            setTicketBusy(true)
            try {
              await closeTicket.mutateAsync({ ticketId: Number(selectedTicket.id) })
              setTicketDialogOpen(false)
              setSelectedTicket(null)
            } finally {
              setTicketBusy(false)
            }
          }}
          onReopenTicket={async () => {
            if (!selectedTicket || !ticketIsReopenable(selectedTicket)) return
            setTicketBusy(true)
            try {
              await reopenTicket.mutateAsync({ ticketId: Number(selectedTicket.id) })
              setTicketDialogOpen(false)
              setSelectedTicket(null)
            } finally {
              setTicketBusy(false)
            }
          }}
        />
      ) : null}
    </>
  )
}
