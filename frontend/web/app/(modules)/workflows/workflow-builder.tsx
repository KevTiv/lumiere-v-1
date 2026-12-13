"use client"

import { useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { ArrowDown, ArrowUp, Copy, Plus, Redo2, Trash2, Undo2 } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button, buttonVariants } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import {
  builderModels,
  builderRevisions,
  DraftConflict,
  fetchWorkflowDraft,
  isBuilderModel,
  useSaveWorkflowBuilderDraft,
  type BuilderDraft,
  type BuilderEdge,
  type BuilderNode,
  type BuilderRevision,
} from "@lumiere/query-hooks/hooks/workflow-builder"
import {
  modelStates,
  connectionAllowed,
  decodeDraft,
  newStep,
  prepareDraft,
  removeNode,
  templateDraft,
  templateLabel,
  templates,
  validateDraft,
  type NodeKind,
  type Template,
} from "./builder-graph"
import BuilderCanvas from "./builder-canvas"
import { BuilderDraftReview } from "./builder-draft-review"

const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm disabled:opacity-70"
const uid = () => crypto.randomUUID()
const small = { type: "button", size: "sm", variant: "outline" } as const
const icon = { ...small, size: "icon-sm", variant: "ghost" } as const

interface Props {
  org: bigint
  company: number
  identity: string
  workflows: Record<string, unknown>[]
  versions: Record<string, unknown>[]
  canCreate: boolean
}

interface EditHistory {
  prior: BuilderDraft[]
  draft: BuilderDraft
  future: BuilderDraft[]
}

function start(draft: BuilderDraft): EditHistory {
  return { draft, prior: [], future: [] }
}

export default function WorkflowBuilder({ org, company, identity, workflows, versions, canCreate }: Props) {
  const query = useSearchParams()
  const { t } = useTranslation()
  const label = (kind: NodeKind) => t(`workflows.builder.${kind}`)
  const choices = builderRevisions(workflows, versions, org, company)
  const [history, setHistory] = useState(() => {
    const template = templates.find((key) => key === query?.get("template")) ?? "signal"
    return start(templateDraft(template, uid(), label, query ?? undefined))
  })
  const { draft, prior, future } = history
  const [base, setBase] = useState<BuilderRevision | null>(null)
  const [original, setOriginal] = useState(draft)
  const [selected, setSelected] = useState("start")
  const [opening, setOpening] = useState(false)
  const [pending, setPending] = useState<BuilderRevision | Template | null>(null)
  const [error, setError] = useState("")
  const [filter, setFilter] = useState("")
  const save = useSaveWorkflowBuilderDraft(org, company)
  const busy = opening || save.isPending
  const dirty = draft !== original
  const problem = validateDraft(draft)
  const stale =
    !!base && !choices.some((ref) => ref.versionId === base.versionId && ref.revision === base.revision)
  const issue = stale ? t("workflows.builder.conflict") : error
  const selectedNode = draft.nodes.find((node) => node.key === selected) ?? draft.nodes[0]!
  const nodeIndex = draft.nodes.indexOf(selectedNode)
  const outgoing = draft.edges.filter((edge) => edge.source === selectedNode.key)
  const canBranch = !draft.automatic || selectedNode.kind === "Decision" || outgoing.length === 0
  const palette: NodeKind[] = draft.automatic ? ["Decision", "Timer", "Action", "End"] : ["Decision", "End"]

  const replace = (next: BuilderDraft, ref: BuilderRevision | null) => {
    setBase(ref)
    setOriginal(next)
    setHistory(start(next))
    setSelected(next.nodes[0]!.key)
    setError("")
  }
  const open = async (target: BuilderRevision | Template) => {
    setPending(null)
    if (typeof target === "string") {
      replace(templateDraft(target, uid(), label), null)
      return
    }
    setOpening(true)
    try {
      replace(decodeDraft(await fetchWorkflowDraft(company, target), target, company), target)
    } catch (cause) {
      setError(
        cause instanceof DraftConflict ? t("workflows.builder.conflict") : t("workflows.builder.unavailable"),
      )
    } finally {
      setOpening(false)
    }
  }
  const choose = (target: BuilderRevision | Template) => {
    if (dirty) setPending(target)
    else void open(target)
  }
  const persist = async () => {
    if (problem || busy || stale || (!base && !canCreate)) return
    setError("")
    const expected = prepareDraft(draft)
    try {
      const { ref, detail } = await save.mutateAsync({ draft: expected, base })
      const readback = decodeDraft(detail, ref, company)
      if (JSON.stringify(readback) !== JSON.stringify(expected)) throw new DraftConflict()
      replace(readback, ref)
    } catch (cause) {
      setError(
        cause instanceof DraftConflict ? t("workflows.builder.conflict") : t("workflows.builder.saveError"),
      )
    }
  }
  const edit = (changes: Partial<BuilderDraft>) => {
    if (busy) return
    setError("")
    setHistory({ prior: [...prior.slice(-39), draft], draft: { ...draft, ...changes }, future: [] })
  }
  const add = (node: BuilderNode) => {
    edit({ nodes: [...draft.nodes, node] })
    setSelected(node.key)
  }
  const move = (step: number) => {
    const nodes = [...draft.nodes]
    nodes.splice(nodeIndex, 1)
    nodes.splice(nodeIndex + step, 0, selectedNode)
    edit({ nodes })
  }
  const patchNode = (patch: Partial<BuilderNode>) =>
    edit({ nodes: draft.nodes.map((node) => (node === selectedNode ? { ...node, ...patch } : node)) })
  const patchEdge = (edge: BuilderEdge, patch: Partial<BuilderEdge>) =>
    edit({ edges: draft.edges.map((item) => (item === edge ? { ...item, ...patch } : item)) })
  const connect = (source: string, target: string) => {
    const edges = draft.edges.filter((edge) => edge.source === source)
    if (
      !connectionAllowed(draft, source, target) ||
      (draft.automatic && edges.length > 0 && draft.nodes.find((n) => n.key === source)?.kind !== "Decision")
    ) {
      setError(t("workflows.builder.errors.connection"))
      return
    }
    edit({
      edges: [
        ...draft.edges,
        { key: uid(), source, target, signal: draft.automatic ? "" : `next_${edges.length + 1}`, state: "" },
      ],
    })
    setSelected(source)
  }
  return (
    <section className="@container space-y-3 text-sm" aria-label={t("workflows.builder.title")}>
      <div className="flex flex-wrap items-center gap-2">
        {canCreate &&
          templates.map((key) => (
            <Button {...small} key={key} disabled={busy} onClick={() => choose(key)}>
              <Plus />
              {templateLabel(key, (part) => t(`workflows.builder.${part}`))}
            </Button>
          ))}
        <select
          className={selectClass + " max-w-64"}
          disabled={busy || !choices.length}
          aria-label={t("workflows.builder.open")}
          value=""
          onChange={(event) => {
            const target = choices.find((ref) => ref.versionId === event.target.value)
            if (target) choose(target)
          }}
        >
          <option value="" disabled>
            {t("workflows.builder.open")}
          </option>
          {choices.map((ref) => (
            <option key={ref.versionId} value={ref.versionId}>
              {ref.name} · r{ref.revision}
            </option>
          ))}
        </select>
      </div>
      {pending && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3" role="alert">
          {t("workflows.builder.discard")}
          <Button {...small} onClick={() => setPending(null)}>
            {t("common.cancel")}
          </Button>
          <Button {...small} variant="destructive" onClick={() => void open(pending)}>
            {t("workflows.builder.replace")}
          </Button>
        </div>
      )}
      {issue && (
        <p role="alert" className="text-destructive">
          {issue}
        </p>
      )}
      {canCreate || base ? (
        <fieldset disabled={busy || !!pending} className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-36 flex-1 space-y-1">
              {t("workflows.forms.newWorkflow.fields.name")}
              <Input
                maxLength={100}
                value={draft.name}
                onChange={(event) => edit({ name: event.target.value })}
              />
            </label>
            <label className="grid gap-1">
              {t("workflows.builder.subject")}
              <select
                className={selectClass}
                value={draft.model}
                disabled={!!base}
                onChange={(event) => {
                  if (isBuilderModel(event.target.value)) edit({ model: event.target.value })
                }}
              >
                {builderModels.map((model) => (
                  <option key={model} value={model}>
                    {t(`workflows.builder.${model}`)}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                {...icon}
                aria-label={t("workflows.builder.undo")}
                disabled={!prior.length}
                onClick={() =>
                  setHistory({ prior: prior.slice(0, -1), draft: prior.at(-1)!, future: [draft, ...future] })
                }
              >
                <Undo2 />
              </Button>
              <Button
                {...icon}
                aria-label={t("workflows.builder.redo")}
                disabled={!future.length}
                onClick={() =>
                  setHistory({ prior: [...prior, draft], draft: future[0]!, future: future.slice(1) })
                }
              >
                <Redo2 />
              </Button>
              <Button
                size="sm"
                type="button"
                disabled={!!problem || stale || !dirty}
                onClick={() => void persist()}
              >
                {t("workflows.builder.save")}
              </Button>
              {base && !dirty && !stale && (
                <Link
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                  href={`/workflows?tab=versions&highlight=${base.versionId}`}
                >
                  {t("workflows.builder.review")}
                </Link>
              )}
            </div>
          </div>
          <p className="text-muted-foreground" role="status">
            {t(draft.automatic ? "workflows.builder.autoHint" : "workflows.builder.signalHint")} ·{" "}
            {busy
              ? t("common.loading")
              : dirty || !base
                ? t("workflows.builder.unsaved")
                : t("workflows.builder.saved", { revision: base.revision })}
          </p>
          {problem && (
            <button
              type="button"
              className="text-start text-amber-700 hover:underline dark:text-amber-400"
              onClick={() => problem.node && setSelected(problem.node)}
            >
              {problem.node && draft.nodes.find((n) => n.key === problem.node)?.name}{" "}
              {t(`workflows.builder.errors.${problem.reason}`)}
            </button>
          )}
          <BuilderDraftReview
            key={JSON.stringify([
              org.toString(),
              company,
              identity,
              draft.workflowKey,
              draft.model,
              base?.revision,
            ])}
            original={original}
            draft={draft}
            onSelect={setSelected}
          />
          <div className="grid min-w-0 gap-3 @3xl:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  type="search"
                  className="max-w-40"
                  aria-label={t("workflows.builder.add")}
                  placeholder={t("workflows.builder.add")}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                {palette
                  .filter((kind) => label(kind).toLowerCase().includes(filter.toLowerCase()))
                  .map((kind) => (
                    <Button
                      key={kind}
                      {...small}
                      disabled={draft.nodes.length >= 64}
                      onClick={() => add(newStep(kind, uid(), label))}
                    >
                      <Plus />
                      {label(kind)}
                    </Button>
                  ))}
              </div>
              <div className="hidden @2xl:block">
                <BuilderCanvas
                  key={draft.workflowKey}
                  draft={draft}
                  active={selectedNode.key}
                  select={setSelected}
                  connect={connect}
                  scope={JSON.stringify([
                    "workflow-layout-v1",
                    identity,
                    String(org),
                    company,
                    draft.workflowKey,
                  ])}
                />
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label={t("workflows.diagram.step")}>
                {draft.nodes.map((node, index) => (
                  <Button
                    {...small}
                    className="max-w-full"
                    variant={node === selectedNode ? "secondary" : "outline"}
                    key={node.key}
                    aria-pressed={node === selectedNode}
                    onClick={() => setSelected(node.key)}
                  >
                    <span className="truncate">
                      {index + 1}. {node.name || label(node.kind)}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
            <aside className="min-w-0 space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-1">
                <strong>{label(selectedNode.kind)}</strong>
                <div className="flex">
                  <Button
                    {...icon}
                    aria-label={t("workflows.builder.up")}
                    disabled={!nodeIndex}
                    onClick={() => move(-1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    {...icon}
                    aria-label={t("workflows.builder.down")}
                    disabled={nodeIndex === draft.nodes.length - 1}
                    onClick={() => move(1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    {...icon}
                    aria-label={t("workflows.builder.copy")}
                    disabled={selectedNode.kind === "Start" || draft.nodes.length >= 64}
                    onClick={() => add({ ...selectedNode, key: uid() })}
                  >
                    <Copy />
                  </Button>
                  <Button
                    {...icon}
                    aria-label={t("workflows.builder.remove")}
                    disabled={selectedNode.kind === "Start"}
                    onClick={() => edit(removeNode(draft, selectedNode.key))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
              <label className="grid gap-1">
                {t("workflows.diagram.step")}
                <Input
                  maxLength={100}
                  value={selectedNode.name}
                  onChange={(event) => patchNode({ name: event.target.value })}
                />
              </label>
              {selectedNode.kind === "Timer" && (
                <label className="grid gap-1">
                  {t("workflows.builder.delay")}
                  <Input
                    type="number"
                    min={1}
                    max={31536000}
                    value={selectedNode.delaySeconds || ""}
                    onChange={(event) => patchNode({ delaySeconds: Number(event.target.value) })}
                  />
                </label>
              )}
              {outgoing.map((edge) => (
                <div key={edge.key} className="space-y-2 border-t pt-2">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate">
                      {t("workflows.diagram.to")} · {draft.nodes.find((n) => n.key === edge.target)?.name}
                    </span>
                    <Button
                      {...icon}
                      aria-label={t("workflows.builder.disconnect")}
                      onClick={() => edit({ edges: draft.edges.filter((e) => e !== edge) })}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  {(!draft.automatic || selectedNode.kind === "Decision") && (
                    <label className="grid gap-1">
                      {draft.automatic ? t("workflows.builder.guard") : t("workflows.diagram.signal")}
                      {draft.automatic ? (
                        <select
                          className={selectClass}
                          value={edge.state}
                          onChange={(event) => patchEdge(edge, { state: event.target.value })}
                        >
                          <option value="">{t("workflows.builder.fallback")}</option>
                          {edge.state && !modelStates[draft.model].includes(edge.state) && (
                            <option disabled value={edge.state}>
                              {edge.state}
                            </option>
                          )}
                          {modelStates[draft.model].map((code) => (
                            <option key={code} value={code}>
                              {code}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Input
                          maxLength={128}
                          value={edge.signal}
                          onChange={(event) => patchEdge(edge, { signal: event.target.value })}
                        />
                      )}
                    </label>
                  )}
                </div>
              ))}
              {selectedNode.kind !== "End" && canBranch && (
                <select
                  className={selectClass}
                  disabled={draft.edges.length >= 128}
                  aria-label={t("workflows.builder.connect")}
                  value=""
                  onChange={(event) => connect(selectedNode.key, event.target.value)}
                >
                  <option value="" disabled>
                    {t("workflows.builder.connect")}
                  </option>
                  {draft.nodes
                    .filter((node) => connectionAllowed(draft, selectedNode.key, node.key))
                    .map((node) => (
                      <option key={node.key} value={node.key}>
                        {node.name}
                      </option>
                    ))}
                </select>
              )}
            </aside>
          </div>
        </fieldset>
      ) : (
        <p>{t("workflows.builder.open")}</p>
      )}
    </section>
  )
}
