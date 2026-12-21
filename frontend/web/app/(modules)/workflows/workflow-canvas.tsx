"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  Background, BackgroundVariant, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow, ReactFlowProvider,
  useReactFlow, useUpdateNodeInternals, useViewport, type BuiltInEdge, type Connection, type Edge, type Node, type NodeChange, type NodeProps,
} from "@xyflow/react"
import "@xyflow/react/dist/base.css"
import {
  Check, ChevronLeft, ChevronRight, CircleCheckBig, ClipboardCheck, Clock3, Flag, GitBranch, ListChecks, Maximize, Minus, MousePointerClick,
  Plus, Timer, UsersRound, Webhook, Workflow,
} from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { type Currency, type Draft, type NodeLayout, type Step, type StepKind } from "./workflow-design"
import { canvasGraph, cardHeight, cardWidth, reconnectSteps, type Card } from "./workflow-canvas-model"

const styles = {
  Task: { icon: ListChecks, color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  Parallel: { icon: UsersRound, color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  External: { icon: Webhook, color: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
  Approval: { icon: CircleCheckBig, color: "bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  Delay: { icon: Timer, color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  Trigger: { icon: MousePointerClick, color: "bg-teal-500/10 text-teal-700 dark:text-teal-300" },
  Schedule: { icon: Clock3, color: "bg-teal-500/10 text-teal-700 dark:text-teal-300" },
  Condition: { icon: GitBranch, color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  Confirm: { icon: ClipboardCheck, color: "bg-teal-500/10 text-teal-700 dark:text-teal-300" },
  Finish: { icon: Flag, color: "bg-muted text-muted-foreground" },
}

export function StepIcon({ kind }: { kind: keyof typeof styles }) {
  const { icon: Icon, color } = styles[kind]
  return <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${color}`}><Icon className="size-5" /></span>
}

interface Props {
  draft: Draft
  roles: { id: string; name: string }[]
  layout: NodeLayout
  onLayout: (layout: NodeLayout) => void
  currencyScale: number
  currencies?: Currency[]
  canDispatch?: boolean
  selected: string
  path: string[] | null
  outcomes?: Record<string, "approved" | "rejected">
  editable: boolean
  select: (key: string) => void
  reorder: (steps: Step[]) => void
  add: (kind: StepKind, position?: { x: number; y: number }) => void
}

type FlowNode = Node<{
  card: Card
  gate: boolean
  active: boolean
  visited: boolean
  targetColor?: string
  onSelect?: () => void
}, "step">

const neutral = "hsl(var(--muted-foreground))"
const positive = "var(--color-emerald-500)"
const negative = "var(--color-rose-500)"

function Port({ id, position, label, color = neutral, target = false, left, hidden = false }: {
  id: string; position: Position; label?: string; color?: string; target?: boolean; left?: string; hidden?: boolean
}) {
  const labelClass = position === Position.Bottom ? "top-full left-1/2 mt-3 ms-2" : "top-1/2 left-full ms-3 -mt-6"
  return <>
    <Handle id={id} type={target ? "target" : "source"} position={position} title={label ?? (target ? "Input" : "Next step")}
      style={{ left, width: 13, height: 13, backgroundColor: color, visibility: hidden ? "hidden" : undefined }}
      isConnectable={hidden ? false : undefined}
      className="rounded-full border-2 border-card transition-shadow hover:ring-4 hover:ring-primary/25" />
    {label && <span className={`pointer-events-none absolute whitespace-nowrap rounded-md bg-background px-1 text-[11px] font-semibold ${labelClass}
      ${color === negative ? "text-rose-700 dark:text-rose-300" : color === neutral ? "text-muted-foreground" : "text-emerald-700 dark:text-emerald-300"}`}>{label}</span>}
  </>
}

function StepCard({ data, selected }: NodeProps<FlowNode>) {
  const { card: { id, kind, title, detail, parallel }, active, visited, onSelect, gate, targetColor } = data
  const description = parallel ? `${detail} · ${parallel.join(", ")}` : detail
  const approval = kind === "Approval"
  const updateHandles = useUpdateNodeInternals()
  useEffect(() => { updateHandles(id) }, [id, kind, gate, targetColor, updateHandles])
  return (
    <div data-flow-node={id} aria-current={active ? "step" : undefined}
      className={`relative flex h-full w-full items-center rounded-xl border bg-card text-card-foreground shadow-sm
        ${active || selected ? "border-primary ring-2 ring-primary/20" : visited ? "border-emerald-500" : ""}`}>
      {id !== "start" && <Port target id="in" position={kind === "Confirm" ? Position.Top : Position.Left}
        left={kind === "Confirm" ? "74%" : undefined} />}
      {kind === "Confirm" && <Port target id="direct" position={Position.Top} left="50%" />}
      {id !== "start" && <Port target id="rejected" hidden={!targetColor} color={targetColor} position={gate ? Position.Right : Position.Bottom}
        left={approval || kind === "Condition" ? "25%" : undefined} />}
      <button type="button" className="flex h-full min-w-0 flex-1 cursor-[inherit] items-center gap-2.5 rounded-xl px-3 text-left outline-offset-2 enabled:hover:bg-muted/40 disabled:pointer-events-none"
        disabled={!onSelect} onClick={onSelect} aria-label={`${title}, ${description}`} title={`${title} · ${description}`}>
        <StepIcon kind={parallel ? "Parallel" : kind} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{title}</span>
          <span className="mt-1 line-clamp-2 text-xs leading-4 text-muted-foreground">{detail}</span>
        </span>
      </button>
      {visited && <Check className="me-3 size-4 text-emerald-600" aria-label="Visited" />}
      {id !== "end" && <Port id="next" position={gate && approval ? Position.Bottom : Position.Right}
        color={approval || kind === "Condition" ? positive : neutral}
        label={approval ? "Approve" : kind === "Condition" ? "Yes" : undefined} />}
      {approval && <Port id="reject" position={gate ? Position.Right : Position.Bottom} color={negative} label="Reject" />}
      {kind === "Condition" && <Port id={gate ? "bypass" : "reject"} position={Position.Bottom} label="No" />}
    </div>
  )
}

const nodeTypes = { step: StepCard }
const stepKinds = ["Task", "Approval", "Condition", "Delay", "External"] as const
const dropType = "application/x-lumiere-step"
const fitOptions = { padding: 0.18, maxZoom: 1.15 }

function ViewTools({ arrange }: { arrange?: () => void }) {
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const { zoom } = useViewport()
  return <Panel position="bottom-left" style={{ margin: 8 }} className="flex items-center rounded-lg border bg-background p-0.5 shadow-sm">
    <Button size="icon-sm" variant="ghost" aria-label="Zoom out" onClick={() => void zoomOut()}><Minus /></Button>
    <span className="w-12 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
    <Button size="icon-sm" variant="ghost" aria-label="Zoom in" onClick={() => void zoomIn()}><Plus /></Button>
    <Button size="icon-sm" variant="ghost" aria-label="Fit workflow" title="Fit workflow"
      onClick={() => void fitView(fitOptions)}><Maximize /></Button>
    {arrange && <Button size="icon-sm" variant="ghost" aria-label="Auto arrange" title="Auto arrange" onClick={arrange}>
      <Workflow />
    </Button>}
  </Panel>
}

function Canvas({ draft, roles, selected, path, outcomes, editable, select, reorder, add, layout, onLayout, currencyScale, currencies, canDispatch }: Props) {
  const flow = useReactFlow<FlowNode>()
  const viewport = useRef<HTMLDivElement>(null)
  const [offsets, setOffsets] = useState<NodeLayout>({})
  const [group, setGroup] = useState<string[]>([])
  const [message, setMessage] = useState("")
  const canMove = editable && !path
  const canWire = canMove && !draft.purchase_gate && !draft.sales_shortage
  const canAdd = canWire && draft.steps.length < 32
  const palette = stepKinds.filter(kind => kind !== "External" || canDispatch)
  const { cards, links } = useMemo(() => canvasGraph(draft, roles, layout, currencyScale, currencies),
    [draft, roles, layout, currencyScale, currencies])
  const approvalIds = new Set(draft.steps.filter(s => s.kind === "Approval").map(s => s.key))
  const targetColors = new Map(links.filter(edge => edge.port === "reject").map(edge =>
    [edge.target, approvalIds.has(edge.source) ? negative : neutral]))
  const index = cards.findIndex(c => c.id === selected)
  const trace = path && [...path, selected]
  const nodes: FlowNode[] = cards.map(card => ({
    id: card.id, type: "step", width: cardWidth, height: cardHeight, measured: { width: cardWidth, height: cardHeight }, position: offsets[card.id] ?? card.position,
    selected: group.length > 1 && canMove && group.includes(card.id), data: {
      card, gate: !!draft.purchase_gate, active: selected === card.id, visited: !!path?.includes(card.id),
      targetColor: targetColors.get(card.id),
      onSelect: path || card.id === "end" ? undefined : () => select(card.id),
    },
  }))

  const edges: BuiltInEdge[] = links.map(({ source, target, port }, index) => {
    const reject = port === "reject"
    const active = trace?.some((key, i) => key === source && trace[i + 1] === target)
      && (!outcomes?.[source] || reject === (outcomes[source] === "rejected"))
    const color = reject && approvalIds.has(source) ? negative : active ? positive : neutral
    return {
      id: source + ":" + port, source, target, sourceHandle: port,
      targetHandle: reject ? "rejected" : port === "bypass" ? "direct" : "in",
      type: "smoothstep", pathOptions: { borderRadius: 12, offset: reject ? draft.purchase_gate ? 64 : 64 + index % 4 * 12 : 24 },
      style: { stroke: color, strokeWidth: active ? 2.5 : 1.7, strokeDasharray: reject ? "6 5" : undefined, opacity: trace && !active ? 0.25 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color }, selectable: false,
      reconnectable: canWire ? "target" : false,
    }
  })

  // Keep the inspected step in view without resetting zoom while the user edits its fields.
  useEffect(() => {
    if (!flow.viewportInitialized) return
    const frame = requestAnimationFrame(() => {
      const node = flow.getNode(selected)
      const box = viewport.current
      if (!node || !box) return
      const { x, y, zoom } = flow.getViewport()
      const left = node.position.x * zoom + x
      const top = node.position.y * zoom + y
      if (left < 8 || left + cardWidth * zoom > box.clientWidth - 8 || top < 8 || top + cardHeight * zoom > box.clientHeight - 42) {
        void flow.setCenter(node.position.x + cardWidth / 2, node.position.y + cardHeight / 2, { zoom })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [selected, cards.length, flow])

  function changeNodes(changes: NodeChange<FlowNode>[]) {
    if (!canMove) return
    const positions: NodeLayout = Object.create(null)
    const selection = new Set(group)
    let moving = false
    for (const change of changes) {
      if (change.type === "select") {
        if (change.selected) selection.add(change.id)
        else selection.delete(change.id)
      }
      if (change.type === "position" && change.position) {
        moving ||= !!change.dragging
        positions[change.id] = change.position
      }
    }
    if (changes.some(change => change.type === "select")) setGroup([...selection])
    if (!Object.keys(positions).length) return
    // Keep intermediate drag positions out of the draft and its undo history.
    setOffsets(moving ? positions : {})
    if (!moving) onLayout({ ...layout, ...positions })
  }

  function result({ source, sourceHandle, target }: Connection | Edge) {
    return canWire && reconnectSteps(draft.steps, source, sourceHandle, target)
  }
  function connect(connection: Connection) {
    const next = result(connection)
    if (!next) return
    if (next.some((s, i) => s !== draft.steps[i])) {
      reorder(next)
      select(connection.source)
    }
    setMessage("")
  }

  return <div className="flex min-h-0 min-w-0 flex-col">
    {canWire && <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b bg-background p-2 sm:gap-2">
      <span className="mx-2 hidden text-xs font-medium text-muted-foreground lg:inline">Add step</span>
      {palette.map(kind => {
        const { icon: Icon, color } = styles[kind]
        return <Button key={kind} size="sm" variant="outline" aria-label={`Add ${kind.toLowerCase()}`}
          className="cursor-grab active:cursor-grabbing" draggable={canAdd}
          onDragStart={event => {
            event.dataTransfer.setData(dropType, kind)
            event.dataTransfer.effectAllowed = "copy"
          }}
          disabled={!canAdd} onClick={() => add(kind)}><Icon className={`${color} rounded`} />{kind}</Button>
      })}
    </div>}
    <div ref={viewport} className="relative min-h-0 flex-1 bg-muted/30"
      onDragOver={event => {
        if (canAdd && event.dataTransfer.types.includes(dropType)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = "copy"
        }
      }}
      onDrop={event => {
        const kind = palette.find(k => k === event.dataTransfer.getData(dropType))
        if (!canAdd || !kind) return
        event.preventDefault()
        const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
        add(kind, { x: point.x - cardWidth / 2, y: point.y - cardHeight / 2 })
      }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={changeNodes}
        fitView fitViewOptions={{ ...fitOptions, minZoom: 0.74 }} minZoom={0.02} maxZoom={2}
        snapToGrid snapGrid={[8, 8]} nodeDragThreshold={4} nodeClickDistance={4}
        nodesDraggable={canMove} nodesConnectable={canWire} edgesReconnectable={canWire}
        nodesFocusable={false} edgesFocusable={false} elementsSelectable={canMove} deleteKeyCode={null}
        onConnect={connect} onReconnect={(_, connection) => connect(connection)}
        isValidConnection={connection => !!result(connection)}
        onConnectStart={() => setMessage("")}
        onConnectEnd={(_, state) => {
          if (state.toNode && !state.isValid) setMessage("Choose a different step. Branches can only go forward.")
        }}
        onPaneClick={() => setMessage("")}
        aria-label="Workflow canvas">
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="hsl(var(--muted-foreground) / 0.3)" />
        {canWire && <Panel position="top-center" style={{ marginTop: 10 }} className="pointer-events-none hidden w-max max-w-[85%] text-center text-xs text-muted-foreground lg:block">
          <span role="status" className="rounded-md bg-background/90 px-2 py-1">
            {message || "Drag to position steps · Connect ports to change the order or branch destination"}
          </span>
        </Panel>}
        {!path && <Panel position="top-left" style={{ margin: 8 }} className="flex items-center rounded-lg border bg-background shadow-sm lg:hidden">
          <Button size="icon-sm" variant="ghost" aria-label="Previous node" disabled={index < 1}
            onClick={() => select(cards[index - 1]!.id)}><ChevronLeft /></Button>
          <span className="px-1 text-center text-xs tabular-nums">{index + 1} / {cards.length - 1}</span>
          <Button size="icon-sm" variant="ghost" aria-label="Next node" disabled={index >= cards.length - 2}
            onClick={() => select(cards[index + 1]!.id)}><ChevronRight /></Button>
        </Panel>}
        <ViewTools arrange={canMove ? () => {
          onLayout({})
          requestAnimationFrame(() => void flow.fitView(fitOptions))
        } : undefined} />
        <MiniMap ariaLabel="Workflow overview" pannable zoomable nodeBorderRadius={6}
          nodeColor={node => node.id === selected ? "hsl(var(--primary))" : neutral}
          style={{ width: 128, height: 80, marginBottom: 22 }} bgColor="hsl(var(--background))"
          maskColor="color-mix(in srgb, hsl(var(--muted)) 55%, transparent)" maskStrokeColor="hsl(var(--border))"
          className="hidden overflow-hidden rounded-lg border shadow-sm lg:block" />
      </ReactFlow>
    </div>
  </div>
}

export function WorkflowCanvas(props: Props) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>
}
