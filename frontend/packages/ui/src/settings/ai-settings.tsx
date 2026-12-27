"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import {
  toCreateAiAgentParams,
  toCreateAiInsightParams,
  toCreateAiTeamMemberParams,
} from "@lumiere/erp-shared/ai-create-params"
import { FormModal, mergeFieldDefaultValues } from "@lumiere/ui"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { toast } from "sonner"
import {
  useAiAgents,
  useCreateAiAgent,
  useCreateAiInsight,
  useCreateAiTeamMember,
  useDismissAiInsight,
  useRecordAiSpend,
  useSetAiAgentActive,
  useSetAiAgentAction,
  useUpdateAiAgent,
} from "@lumiere/query-hooks/hooks/ai-agents"
import {
  useAiReducerAllowlist,
  useCreateAiReducerAllowlist,
  useDeleteAiReducerAllowlist,
  useSetAiReducerAllowlistEnabled,
} from "@lumiere/query-hooks/hooks/ai-reducer-allowlist"
import {
  useAiGatewayHealth,
  useAiMemoryIngest,
  useAiMemorySearch,
  type AiActivityReference,
} from "@lumiere/query-hooks/hooks/ai-memory"
import { aiAgentCreateFormConfig, aiAgentEditFormConfig } from "@/lib/ai-agent-form-configs"
import { aiReducerAllowlistCreateFormConfig } from "@/lib/ai-reducer-allowlist-form-configs"
import { apiFetch } from "@/lib/api-fetch"
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ProviderLogo, type ProviderId } from "../components/provider-logo"
import { Bot, Database, Loader2, Plus, RefreshCw, Search, Shield, Trash2, Coins } from "lucide-react"
import { hasCompleteAiAgentConfiguration } from "./ai-agent-configuration"

type Row = Record<string, unknown>

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "bigint") return Number(v)
  if (typeof v === "string" && v !== "") return Number(v)
  return 0
}

function str(v: unknown): string {
  return v == null ? "" : String(v)
}

function bool(v: unknown): boolean {
  return v === true
}

function agentAllowedActions(row: Row): string[] {
  const raw = row.allowedActions ?? row.allowed_actions
  if (!Array.isArray(raw)) return []
  return raw.map((item) => String(item))
}

function numFromForm(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v
  const n = Number.parseFloat(String(v ?? ""))
  return Number.isFinite(n) ? n : 0
}

function u32FromForm(v: unknown): number {
  return Math.round(numFromForm(v))
}

function strOrNull(v: unknown): string | null {
  const s = String(v ?? "").trim()
  return s === "" ? null : s
}

function optF64(v: unknown): number | null {
  const s = String(v ?? "").trim()
  if (s === "") return null
  const n = Number.parseFloat(s)
  return Number.isFinite(n) ? n : null
}

function optU32(v: unknown): number | null {
  const s = String(v ?? "").trim()
  if (s === "") return null
  const n = Math.round(Number.parseFloat(s))
  return Number.isFinite(n) ? n : null
}

function buildUpdateAiAgentParams(data: Record<string, unknown>): Record<string, unknown> {
  return {
    temperature: numFromForm(data.temperature),
    maxTokens: u32FromForm(data.maxTokens),
    rateLimitPerMinute: u32FromForm(data.rateLimitPerMinute),
    contextWindow: optU32(data.contextWindow),
    topP: optF64(data.topP),
    frequencyPenalty: optF64(data.frequencyPenalty),
    presencePenalty: optF64(data.presencePenalty),
    systemPrompt: strOrNull(data.systemPrompt),
    monthlyBudget: optF64(data.monthlyBudget),
  }
}

function severityLabel(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "string") return v
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>
    if (typeof o.tag === "string") return o.tag
    const keys = Object.keys(o)
    if (keys.length === 1) return keys[0] ?? ""
  }
  return String(v)
}

async function fetchQuery(resource: string): Promise<Row[]> {
  const r = await apiFetch(`/api/query/${resource}`)
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string }
    throw new Error(j.error ?? `Query ${resource} failed`)
  }
  const j = (await r.json()) as { data?: Row[] }
  return j.data ?? []
}

export function AiSettings() {
  const { t } = useTranslation()
  const { organizationId, activeCompanyId } = useErpSession()

  const orgReady = organizationId != null && organizationId > 0
  const orgId = organizationId ?? 0

  const agentsQuery = useAiAgents(orgId, orgReady)
  const refetchAgents = agentsQuery.refetch
  const allowlistQuery = useAiReducerAllowlist(orgId, orgReady)
  const createAllowlistMutation = useCreateAiReducerAllowlist(orgId)
  const deleteAllowlistMutation = useDeleteAiReducerAllowlist(orgId)
  const setAllowlistEnabledMutation = useSetAiReducerAllowlistEnabled(orgId)
  const createAgentMutation = useCreateAiAgent(orgId)
  const updateAgentMutation = useUpdateAiAgent(orgId)
  const setActiveMutation = useSetAiAgentActive(orgId)
  const setActionMutation = useSetAiAgentAction(orgId)
  const createTeamMemberMutation = useCreateAiTeamMember(orgId)
  const dismissInsightMutation = useDismissAiInsight(orgId)
  const createInsightMutation = useCreateAiInsight(orgId)
  const recordSpendMutation = useRecordAiSpend(orgId)

  const memoryIngestMutation = useAiMemoryIngest()
  const memorySearchMutation = useAiMemorySearch()
  const gatewayHealthMutation = useAiGatewayHealth()
  const [memoryTestQuery, setMemoryTestQuery] = useState("")
  const [memoryResourceKind, setMemoryResourceKind] = useState<AiActivityReference["resource_kind"]>("sale_order")
  const [memoryResourceId, setMemoryResourceId] = useState("")
  const memoryReferenceReady = /^[1-9][0-9]{0,19}$/.test(memoryResourceId)
    && BigInt(memoryResourceId) <= 18_446_744_073_709_551_615n
  const [memorySearchPreview, setMemorySearchPreview] = useState<string | null>(null)

  const agents = agentsQuery.data ?? []
  const allowlistEntries = allowlistQuery.data ?? []

  const [allowlistOpen, setAllowlistOpen] = useState(false)
  const [allowlistFormKey, setAllowlistFormKey] = useState(0)
  const [allowlistFormError, setAllowlistFormError] = useState<string | null>(null)

  const [members, setMembers] = useState<Row[]>([])
  const [insights, setInsights] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)

  const [createAgentOpen, setCreateAgentOpen] = useState(false)
  const [createFormKey, setCreateFormKey] = useState(0)
  const [createAgentError, setCreateAgentError] = useState<string | null>(null)
  const [editAgent, setEditAgent] = useState<Row | null>(null)
  const [editAgentError, setEditAgentError] = useState<string | null>(null)
  const [createMemberOpen, setCreateMemberOpen] = useState(false)
  const [sampleInsightOpen, setSampleInsightOpen] = useState(false)

  const createFormConfig = useMemo(() => aiAgentCreateFormConfig(t), [t])
  const allowlistCreateFormConfig = useMemo(() => aiReducerAllowlistCreateFormConfig(t), [t])
  const editFormBase = useMemo(() => aiAgentEditFormConfig(t), [t])
  const editFormConfig = useMemo(() => {
    if (!editAgent) return editFormBase
    const id = num(editAgent.id)
    const merged = mergeFieldDefaultValues(editFormBase, {
      agentId: String(id),
      temperature: Number(editAgent.temperature ?? 0.7),
      maxTokens: num(editAgent.maxTokens),
      rateLimitPerMinute: num(editAgent.rateLimitPerMinute),
      contextWindow: editAgent.contextWindow != null ? String(editAgent.contextWindow) : "",
      topP: editAgent.topP != null ? String(editAgent.topP) : "",
      frequencyPenalty: editAgent.frequencyPenalty != null ? String(editAgent.frequencyPenalty) : "",
      presencePenalty: editAgent.presencePenalty != null ? String(editAgent.presencePenalty) : "",
      systemPrompt: str(editAgent.systemPrompt),
      monthlyBudget:
        editAgent.monthlyBudget != null && editAgent.monthlyBudget !== undefined
          ? String(editAgent.monthlyBudget)
          : "",
    })
    return { ...merged, description: str(editAgent.name) }
  }, [editAgent, editFormBase])

  const [newMember, setNewMember] = useState({
    name: "",
    aiAgentId: "" as string,
    role: "Assistant",
    responseStyle: "Friendly",
    responsibilities: "",
    expertiseAreas: "",
  })

  const [sampleSeverity, setSampleSeverity] = useState("Medium")
  const [sampleTitle, setSampleTitle] = useState("")
  const [sampleDescription, setSampleDescription] = useState("")

  const [spendByAgent, setSpendByAgent] = useState<Record<string, string>>({})

  const loadSecondary = useCallback(async () => {
    if (!orgReady) return
    setLoading(true)
    try {
      const [m, i] = await Promise.all([fetchQuery("ai-team-members"), fetchQuery("ai-insights")])
      setMembers(m)
      setInsights(i)
    } catch (e) {
      toast.error(t("settings.ai.loadError"), {
        description: e instanceof Error ? e.message : t("settings.ai.loadErrorDescription"),
      })
    } finally {
      setLoading(false)
    }
  }, [orgReady, t])

  const refreshAll = useCallback(async () => {
    if (!orgReady) return
    setLoading(true)
    try {
      const [m, i] = await Promise.all([fetchQuery("ai-team-members"), fetchQuery("ai-insights")])
      setMembers(m)
      setInsights(i)
      await refetchAgents()
      await allowlistQuery.refetch()
    } catch (e) {
      toast.error(t("settings.ai.loadError"), {
        description: e instanceof Error ? e.message : t("settings.ai.loadErrorDescription"),
      })
    } finally {
      setLoading(false)
    }
  }, [orgReady, refetchAgents, t])

  useEffect(() => {
    if (!orgReady) return
    void loadSecondary()
  }, [orgReady, loadSecondary])

  const activeInsights = useMemo(
    () => insights.filter((r) => !bool(r.dismissed)),
    [insights],
  )

  const handleCreateMember = async () => {
    if (!orgId) return
    const aid = Number.parseInt(newMember.aiAgentId, 10)
    if (!Number.isFinite(aid)) {
      toast.error(t("settings.ai.pickAgent"))
      return
    }
    try {
      const params = toCreateAiTeamMemberParams({
        name: newMember.name.trim() || "Member",
        aiAgentId: aid,
        role: newMember.role.trim(),
        responseStyle: newMember.responseStyle.trim(),
        isActive: true,
        responsibilities: newMember.responsibilities,
        expertiseAreas: newMember.expertiseAreas,
      })
      if (!params) throw new Error(t("common.paramsMapper.invalidTeamMember"))
      await createTeamMemberMutation.mutateAsync({
        companyId: null,
        params: params as unknown as Record<string, unknown>,
      })
      toast.success(t("settings.ai.memberCreated"))
      setCreateMemberOpen(false)
      setNewMember({
        name: "",
        aiAgentId: "",
        role: "Assistant",
        responseStyle: "Friendly",
        responsibilities: "",
        expertiseAreas: "",
      })
      await refreshAll()
    } catch (e) {
      toast.error(t("settings.ai.mutationError"), {
        description: e instanceof Error ? e.message : "",
      })
    }
  }

  const handleDismissInsight = async (row: Row) => {
    try {
      const cid = row.companyId != null && row.companyId !== undefined ? num(row.companyId) : null
      await dismissInsightMutation.mutateAsync({ companyId: cid, insightId: num(row.id) })
      toast.success(t("settings.ai.insightDismissed"))
      await refreshAll()
    } catch (e) {
      toast.error(t("settings.ai.mutationError"), {
        description: e instanceof Error ? e.message : "",
      })
    }
  }

  const handleCreateSampleInsight = async () => {
    try {
      const params = toCreateAiInsightParams({
        severity: sampleSeverity,
        title: sampleTitle.trim() || t("settings.ai.sampleInsightDefaultTitle"),
        description: sampleDescription.trim() || t("settings.ai.sampleInsightDefaultDescription"),
        relatedModel: "settings",
        confidence: 0.85,
        tags: "ui, sample",
        recommendations: "",
      })
      if (!params) throw new Error(t("common.paramsMapper.invalidInsight"))
      await createInsightMutation.mutateAsync({ companyId: null, params: params as unknown as Record<string, unknown> })
      toast.success(t("settings.ai.insightCreated"))
      setSampleInsightOpen(false)
      setSampleTitle("")
      setSampleDescription("")
      await refreshAll()
    } catch (e) {
      toast.error(t("settings.ai.mutationError"), {
        description: e instanceof Error ? e.message : "",
      })
    }
  }

  const handleToggleAgentAction = async (
    agent: Row,
    action: "chat" | "analytics_read" | "analytics_run" | "web_search",
    enabled: boolean,
  ) => {
    if (!orgId) return
    const id = num(agent.id)
    try {
      await setActionMutation.mutateAsync({ agentId: id, action, enabled })
      toast.success(enabled ? "Action enabled" : "Action disabled", {
        description: action.replace(/_/g, " "),
      })
      await refetchAgents()
      await allowlistQuery.refetch()
    } catch (e) {
      toast.error(t("settings.ai.mutationError"), {
        description: e instanceof Error ? e.message : "",
      })
    }
  }

  const handleRecordSpend = async (agentId: number) => {
    if (!orgId) return
    const raw = spendByAgent[String(agentId)] ?? "0"
    const tokens = Math.round(Number.parseFloat(raw))
    if (!Number.isFinite(tokens) || tokens <= 0) {
      toast.error(t("settings.ai.tokensInvalid"))
      return
    }
    try {
      await recordSpendMutation.mutateAsync({ agentId, tokensUsed: tokens })
      toast.success(t("settings.ai.spendRecorded"))
      setSpendByAgent((prev) => ({ ...prev, [String(agentId)]: "" }))
      await refreshAll()
    } catch (e) {
      toast.error(t("settings.ai.mutationError"), {
        description: e instanceof Error ? e.message : "",
      })
    }
  }

  if (organizationId == null) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-muted-foreground">
          {t("settings.formConfig.noOrganization")}
        </CardContent>
      </Card>
    )
  }

  const listLoading = loading || agentsQuery.isLoading || allowlistQuery.isLoading
  const agentOpsPending =
    createAgentMutation.isPending || updateAgentMutation.isPending || setActiveMutation.isPending || setActionMutation.isPending
  const allowlistPending =
    createAllowlistMutation.isPending ||
    deleteAllowlistMutation.isPending ||
    setAllowlistEnabledMutation.isPending
  const mutating =
    createTeamMemberMutation.isPending ||
    dismissInsightMutation.isPending ||
    createInsightMutation.isPending ||
    recordSpendMutation.isPending ||
    memoryIngestMutation.isPending ||
    memorySearchMutation.isPending ||
    gatewayHealthMutation.isPending ||
    allowlistPending

  return (
    <div className="space-y-(--group-gap)">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">{t("settings.ai.title")}</h2>
          <p className="text-muted-foreground text-sm">{t("settings.ai.description")}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => void refreshAll()}
          disabled={listLoading}
        >
          {listLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("settings.formConfig.refresh")}
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        {t("settings.ai.spendNote")}
      </p>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-5 w-5 shrink-0" />
              {t("settings.ai.allowlistTitle")}
            </CardTitle>
            <CardDescription>{t("settings.ai.allowlistDescription")}</CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="gap-1"
            onClick={() => {
              setAllowlistFormKey((k) => k + 1)
              setAllowlistFormError(null)
              setAllowlistOpen(true)
            }}
            disabled={mutating || !orgReady}
          >
            <Plus className="h-4 w-4" />
            {t("settings.ai.allowlistAdd")}
          </Button>
        </CardHeader>
        <CardContent>
          {allowlistEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.ai.allowlistEmpty")}</p>
          ) : (
            <ul className="divide-y divide-divider rounded-lg border border-border">
              {allowlistEntries.map((row) => {
                const id = num(row.id)
                return (
                  <li
                    key={id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm"
                    data-testid={`ai-reducer-allowlist-row-${id}`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <span className="font-mono text-xs font-medium">{str(row.reducerName)}</span>
                      <p className="text-xs text-muted-foreground">
                        {str(row.permissionResource)} · {str(row.permissionAction)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={bool(row.enabled)}
                          onCheckedChange={(checked) => {
                            void (async () => {
                              try {
                                await setAllowlistEnabledMutation.mutateAsync({
                                  allowlistId: id,
                                  enabled: checked,
                                })
                                toast.success(t("settings.ai.allowlistUpdated"))
                              } catch (e) {
                                toast.error(t("settings.ai.mutationError"), {
                                  description: e instanceof Error ? e.message : "",
                                })
                              }
                            })()
                          }}
                          disabled={mutating}
                        />
                        <span className="text-xs text-muted-foreground">
                          {t("settings.ai.allowlistEnabled")}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive gap-1"
                        disabled={mutating}
                        onClick={() => {
                          void (async () => {
                            try {
                              await deleteAllowlistMutation.mutateAsync(id)
                              toast.success(t("settings.ai.allowlistDeleted"))
                            } catch (e) {
                              toast.error(t("settings.ai.mutationError"), {
                                description: e instanceof Error ? e.message : "",
                              })
                            }
                          })()
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Database className="h-5 w-5 shrink-0" />
                {t("settings.ai.memoryTitle")}
              </CardTitle>
              <CardDescription>{t("settings.ai.memoryDescription")}</CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mutating || !orgReady}
              className="gap-1 shrink-0"
              onClick={() => {
                setMemorySearchPreview(null)
                void gatewayHealthMutation.mutate(undefined, {
                  onSuccess: (data) => {
                    const ok = data.configured === true && data.upstreamOk === true
                    const description =
                      typeof data.message === "string"
                        ? data.message
                        : data.detail ?? JSON.stringify(data.gateway ?? data)
                    if (ok) {
                      toast.success(t("settings.ai.memoryGatewayOk"), { description })
                    } else {
                      toast.error(t("settings.ai.memoryGatewayDown"), { description })
                    }
                  },
                  onError: (e) => {
                    toast.error(t("settings.ai.memoryGatewayDown"), {
                      description: e instanceof Error ? e.message : String(e),
                    })
                  },
                })
              }}
            >
              {gatewayHealthMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {t("settings.ai.memoryHealthCheck")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground">{t("settings.ai.memoryOpsNote")}</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="memory-resource-kind">{t("settings.ai.memoryRecordTypeLabel", { defaultValue: "Record type" })}</Label>
              <Select value={memoryResourceKind} onValueChange={(value) => setMemoryResourceKind(value as AiActivityReference["resource_kind"])}>
                <SelectTrigger id="memory-resource-kind" className="w-48"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {([
                    ["sale_order", "Sale order"], ["purchase_order", "Purchase order"],
                    ["project_task", "Task"], ["account_move", "Journal entry"],
                    ["mrp_production", "Manufacturing order"], ["product", "Product"], ["contact", "Contact"],
                  ] as const).map(([value, label]) => <SelectItem key={value} value={value}>{t(`settings.ai.memoryRecordTypes.${value}`, { defaultValue: label })}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="memory-resource-id">{t("settings.ai.memoryRecordId", { defaultValue: "Record ID" })}</Label>
              <Input id="memory-resource-id" className="w-48" inputMode="numeric" value={memoryResourceId} onChange={(event) => setMemoryResourceId(event.target.value)} disabled={mutating || !orgReady} />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={mutating || !orgReady || !activeCompanyId || !memoryReferenceReady}
              onClick={() => {
                if (!activeCompanyId || !memoryReferenceReady) return
                setMemorySearchPreview(null)
                void memoryIngestMutation.mutate({ companyId: activeCompanyId, resources: [{ resource_kind: memoryResourceKind, resource_id: memoryResourceId }] }, {
                  onSuccess: (data) => {
                    toast.success(t("settings.ai.memoryIngestDone"), {
                      description: t("settings.ai.memoryIngestOutcome", {
                        indexed: data.indexed,
                        unchanged: data.unchanged,
                        withheld: data.withheld,
                      }),
                    })
                  },
                  onError: (e) =>
                    toast.error(t("settings.ai.mutationError"), {
                      description: e instanceof Error ? e.message : "",
                    }),
                })
              }}
            >
              {memoryIngestMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <Database className="h-4 w-4 mr-1" />
              )}
              {t("settings.ai.memoryIngest")}
            </Button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1">
              <Label htmlFor="memory-test-query" className="text-xs">
                {t("settings.ai.memoryTestQuery")}
              </Label>
              <Input
                id="memory-test-query"
                value={memoryTestQuery}
                onChange={(e) => setMemoryTestQuery(e.target.value)}
                placeholder={t("settings.ai.memoryTestPlaceholder")}
                disabled={mutating || !orgReady}
              />
            </div>
            <Button
              type="button"
              size="sm"
              disabled={
                mutating ||
                !orgReady ||
                !activeCompanyId ||
                memorySearchMutation.isPending ||
                memoryTestQuery.trim() === ""
              }
              onClick={() =>
                void memorySearchMutation
                  .mutateAsync({
                    query: memoryTestQuery.trim(),
                    companyId: activeCompanyId ?? 0,
                    top_k: 8,
                  })
                  .then(
                    (data) => {
                      const hits = data.hits ?? []
                      const top = hits
                        .slice(0, 3)
                        .map((h) => `${h.resource_kind}:${h.resource_id}`)
                        .join(" · ")
                      setMemorySearchPreview(top || t("settings.ai.memoryNoHits"))
                      toast.success(t("settings.ai.memorySearchDone"), {
                        description: `${t("settings.ai.memoryHitsLabel")}: ${String(hits.length)}`,
                      })
                    },
                    (e: unknown) =>
                      toast.error(t("settings.ai.mutationError"), {
                        description: e instanceof Error ? e.message : "",
                      }),
                  )
              }
            >
              {memorySearchMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <Search className="h-4 w-4 mr-1" aria-hidden="true" />
              )}
              {t("settings.ai.memorySearchRun")}
            </Button>
          </div>
          {memorySearchPreview != null ? (
            <p className="text-xs text-muted-foreground">{memorySearchPreview}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Bot className="h-5 w-5" />
              {t("settings.ai.agentsTitle")}
            </CardTitle>
            <CardDescription>{t("settings.ai.agentsDescription")}</CardDescription>
          </div>
          <Button
            size="sm"
            className="gap-1"
            onClick={() => {
              setCreateFormKey((k) => k + 1)
              setCreateAgentError(null)
              setCreateAgentOpen(true)
            }}
          >
            <Plus className="h-4 w-4" />
            {t("settings.ai.addAgent")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {listLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : agents.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.ai.noAgents")}</p>
          ) : (
            <ul className="space-y-4">
              {agents.map((a) => {
                const id = num(a.id)
                return (
                  <li
                    key={id}
                    className="flex flex-col gap-3 rounded-lg border border-border p-4 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                        <span className="font-medium truncate">{str(a.name)}</span>
                        {bool(a.isDefault) && (
                          <span className="text-xs text-muted-foreground">{t("settings.ai.default")}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          {((): React.ReactNode => {
                            const key = str(a.provider).toLowerCase()
                            const logo: ProviderId | null = key.includes("mistral")
                              ? "mistral"
                              : key.includes("openai")
                                ? "openai"
                                : key.includes("anthropic") || key.includes("claude")
                                  ? "anthropic"
                                  : key.includes("google") || key.includes("gemini")
                                    ? "google"
                                    : null
                            return logo ? <ProviderLogo provider={logo} /> : null
                          })()}
                          {str(a.provider)}
                        </span>
                        <span className="font-mono text-xs">{str(a.model)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t("settings.ai.monthlySpend")}: {Number(a.monthlySpend ?? 0).toFixed(4)}
                        {a.monthlyBudget != null ? ` / ${t("settings.ai.budget")} ${Number(a.monthlyBudget).toFixed(2)}` : ""}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-4">
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={agentAllowedActions(a).includes("chat")}
                            onCheckedChange={(checked) => {
                              void handleToggleAgentAction(a, "chat", checked)
                            }}
                            disabled={mutating || agentOpsPending}
                            aria-label="Allow this agent to answer chat"
                          />
                          <span className="text-xs text-muted-foreground">Chat</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={agentAllowedActions(a).includes("analytics_read")}
                            onCheckedChange={(checked) => {
                              void handleToggleAgentAction(a, "analytics_read", checked)
                            }}
                            disabled={mutating || agentOpsPending}
                          />
                          <span className="text-xs text-muted-foreground">Analytics read</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={agentAllowedActions(a).includes("analytics_run")}
                            onCheckedChange={(checked) => {
                              void handleToggleAgentAction(a, "analytics_run", checked)
                            }}
                            disabled={mutating || agentOpsPending}
                          />
                          <span className="text-xs text-muted-foreground">Analytics run</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={agentAllowedActions(a).includes("web_search")}
                            onCheckedChange={(checked) => {
                              void handleToggleAgentAction(a, "web_search", checked)
                            }}
                            disabled={mutating || agentOpsPending}
                          />
                          <span className="text-xs text-muted-foreground">Web search</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={bool(a.isActive)}
                          onCheckedChange={(c) => {
                            void (async () => {
                              try {
                                await setActiveMutation.mutateAsync({ agentId: id, isActive: c })
                                toast.success(
                                  c
                                    ? t("settings.ai.agentActivated")
                                    : t("settings.ai.agentDeactivated"),
                                )
                              } catch (e) {
                                toast.error(t("settings.ai.mutationError"), {
                                  description: e instanceof Error ? e.message : "",
                                })
                              }
                            })()
                          }}
                          disabled={mutating || agentOpsPending}
                        />
                        <span className="text-sm text-muted-foreground">{t("settings.ai.active")}</span>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditAgent(a)}
                        disabled={mutating || agentOpsPending || !hasCompleteAiAgentConfiguration(a)}
                        title={!hasCompleteAiAgentConfiguration(a) ? "Full agent settings are unavailable. You can still change individual action bindings." : undefined}
                      >
                        {t("settings.ai.edit")}
                      </Button>
                      <div className="flex items-center gap-2">
                        <Input
                          className="w-24 h-8"
                          type="number"
                          min={1}
                          placeholder={t("settings.ai.tokensPlaceholder")}
                          value={spendByAgent[String(id)] ?? ""}
                          onChange={(e) =>
                            setSpendByAgent((prev) => ({ ...prev, [String(id)]: e.target.value }))
                          }
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          className="gap-1 shrink-0"
                          disabled={mutating}
                          onClick={() => void handleRecordSpend(id)}
                        >
                          <Coins className="h-3.5 w-3.5" />
                          {t("settings.ai.recordSpend")}
                        </Button>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>{t("settings.ai.teamTitle")}</CardTitle>
            <CardDescription>{t("settings.ai.teamDescription")}</CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="gap-1"
            onClick={() => setCreateMemberOpen(true)}
            disabled={agents.length === 0}
          >
            <Plus className="h-4 w-4" />
            {t("settings.ai.addMember")}
          </Button>
        </CardHeader>
        <CardContent>
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.ai.noMembers")}</p>
          ) : (
            <ul className="divide-y divide-divider rounded-lg border border-border">
              {members.map((m) => {
                const mid = num(m.id)
                const agentName = str(agents.find((x) => num(x.id) === num(m.aiAgentId))?.name) || `#${num(m.aiAgentId)}`
                return (
                  <li key={mid} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="font-medium">{str(m.name)}</span>
                    <span className="flex flex-wrap items-center gap-x-2.5 text-muted-foreground">
                      <span>{str(m.role)}</span>
                      <span>{agentName}</span>
                    </span>
                    {!bool(m.isActive) ? (
                      <Badge variant="warning" className="text-xs">
                        {t("settings.ai.inactive")}
                      </Badge>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>{t("settings.ai.insightsTitle")}</CardTitle>
            <CardDescription>{t("settings.ai.insightsDescription")}</CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => setSampleInsightOpen(true)}>
            {t("settings.ai.addSampleInsight")}
          </Button>
        </CardHeader>
        <CardContent>
          {activeInsights.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.ai.noInsights")}</p>
          ) : (
            <ul className="space-y-3">
              {activeInsights.map((ins) => {
                const iid = num(ins.id)
                return (
                  <li key={iid} className="rounded-lg border border-border p-3 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{str(ins.title)}</span>
                          <Badge variant="outline">{severityLabel(ins.severity)}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">{str(ins.description)}</p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive gap-1"
                        disabled={mutating}
                        onClick={() => void handleDismissInsight(ins)}
                      >
                        <Trash2 className="h-4 w-4" />
                        {t("settings.ai.dismiss")}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <FormModal
        key={createFormKey}
        open={createAgentOpen}
        onOpenChange={(o) => {
          setCreateAgentOpen(o)
          if (!o) setCreateAgentError(null)
        }}
        config={createFormConfig}
        closeOnSubmit={false}
        submitError={createAgentError}
        onSubmit={async (data) => {
          setCreateAgentError(null)
          if (!orgId) return
          try {
            const params = toCreateAiAgentParams(data)
            if (!params) throw new Error(t("common.paramsMapper.invalidAgent"))
            await createAgentMutation.mutateAsync(params as unknown as Record<string, unknown>)
            toast.success(t("settings.ai.agentCreated"))
            setCreateAgentOpen(false)
          } catch (e) {
            setCreateAgentError(e instanceof Error ? e.message : t("settings.ai.mutationError"))
          }
        }}
      />

      {editAgent != null ? (
        <FormModal
          key={`edit-${num(editAgent.id)}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setEditAgent(null)
              setEditAgentError(null)
            }
          }}
          config={editFormConfig}
          closeOnSubmit={false}
          submitError={editAgentError}
          onSubmit={async (data) => {
            setEditAgentError(null)
            if (!orgId) return
            if (!hasCompleteAiAgentConfiguration(editAgent)) {
              setEditAgentError("Full agent settings are unavailable. Reopen settings with access to the complete configuration.")
              return
            }
            const aid = Number.parseInt(String(data.agentId), 10)
            if (!Number.isFinite(aid)) {
              setEditAgentError(t("settings.ai.mutationError"))
              return
            }
            try {
              await updateAgentMutation.mutateAsync({
                agentId: aid,
                params: buildUpdateAiAgentParams(data),
              })
              toast.success(t("settings.ai.agentUpdated"))
              setEditAgent(null)
            } catch (e) {
              setEditAgentError(e instanceof Error ? e.message : t("settings.ai.mutationError"))
            }
          }}
        />
      ) : null}

      <Dialog open={createMemberOpen} onOpenChange={setCreateMemberOpen}>
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>{t("settings.ai.createMemberTitle")}</DialogTitle>
            <DialogDescription>{t("settings.ai.createMemberDescription")}</DialogDescription>
          </ErpModalHeader>
          <ErpModalBody spacing="compact" className="@container">
            <div className="grid gap-2">
              <Label>{t("settings.ai.agent")}</Label>
              <Select value={newMember.aiAgentId} onValueChange={(v) => setNewMember({ ...newMember, aiAgentId: v })}>
                <SelectTrigger>
                  <SelectValue placeholder={t("settings.ai.pickAgent")} />
                </SelectTrigger>
                <SelectContent>
                  {agents.map((a) => (
                    <SelectItem key={num(a.id)} value={String(num(a.id))}>
                      {str(a.name)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label>{t("settings.ai.name")}</Label>
              <Input value={newMember.name} onChange={(e) => setNewMember({ ...newMember, name: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
              <div className="grid gap-2">
                <Label>{t("settings.ai.role")}</Label>
                <Input value={newMember.role} onChange={(e) => setNewMember({ ...newMember, role: e.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label>{t("settings.ai.responseStyle")}</Label>
                <Input
                  value={newMember.responseStyle}
                  onChange={(e) => setNewMember({ ...newMember, responseStyle: e.target.value })}
                />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>{t("settings.ai.responsibilities")}</Label>
              <Input
                placeholder={t("settings.ai.csvHint")}
                value={newMember.responsibilities}
                onChange={(e) => setNewMember({ ...newMember, responsibilities: e.target.value })}
              />
            </div>
            <div className="grid gap-2">
              <Label>{t("settings.ai.expertiseAreas")}</Label>
              <Input
                placeholder={t("settings.ai.csvHint")}
                value={newMember.expertiseAreas}
                onChange={(e) => setNewMember({ ...newMember, expertiseAreas: e.target.value })}
              />
            </div>
          </ErpModalBody>
          <ErpModalFooter>
            <Button variant="outline" onClick={() => setCreateMemberOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void handleCreateMember()} disabled={mutating}>
              {mutating ? <Loader2 className="h-4 w-4 animate-spin" /> : t("settings.ai.create")}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>

      <FormModal
        key={allowlistFormKey}
        open={allowlistOpen}
        onOpenChange={(o) => {
          setAllowlistOpen(o)
          if (!o) setAllowlistFormError(null)
        }}
        config={allowlistCreateFormConfig}
        closeOnSubmit={false}
        submitError={allowlistFormError}
        onSubmit={async (data) => {
          setAllowlistFormError(null)
          if (!orgId) return
          try {
            await createAllowlistMutation.mutateAsync(data)
            toast.success(t("settings.ai.allowlistCreated"))
            setAllowlistOpen(false)
            await allowlistQuery.refetch()
          } catch (e) {
            setAllowlistFormError(e instanceof Error ? e.message : t("settings.ai.mutationError"))
          }
        }}
      />

      <Dialog open={sampleInsightOpen} onOpenChange={setSampleInsightOpen}>
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>{t("settings.ai.sampleInsightTitle")}</DialogTitle>
            <DialogDescription>{t("settings.ai.sampleInsightDescription")}</DialogDescription>
          </ErpModalHeader>
          <ErpModalBody spacing="compact" className="@container">
            <div className="grid gap-2">
              <Label>{t("settings.ai.severity")}</Label>
              <Select value={sampleSeverity} onValueChange={setSampleSeverity}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["Info", "Low", "Medium", "High", "Critical"] as const).map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label>{t("settings.ai.insightTitleField")}</Label>
              <Input value={sampleTitle} onChange={(e) => setSampleTitle(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label>{t("settings.ai.insightDescriptionField")}</Label>
              <Textarea rows={3} value={sampleDescription} onChange={(e) => setSampleDescription(e.target.value)} />
            </div>
          </ErpModalBody>
          <ErpModalFooter>
            <Button variant="outline" onClick={() => setSampleInsightOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void handleCreateSampleInsight()} disabled={mutating}>
              {mutating ? <Loader2 className="h-4 w-4 animate-spin" /> : t("settings.ai.create")}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </div>
  )
}
