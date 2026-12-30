"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@lumiere/ui/components/tabs"
import {
  HistoryFieldDiff,
  type HistoryFieldDiffRow,
} from "@lumiere/ui/entity-views/history-field-diff"
import { ReviewProposals } from "./review-proposals"
import { holdLabel, reviewLabels } from "./labels"
import {
  GroupActions,
  Outcomes,
  ReviewStatus,
  Selection,
  SelectionImpact,
  type LiveActions,
} from "./live-review"
import {
  groupsForTab,
  kinds,
  restoreCheckpoint,
  sampleImpact,
  sections,
  tabs,
  type Changeset,
  type Checkpoint,
  type Choice,
  type Decisions,
  type Group,
  type Simulation,
} from "./model"
import { OptionSelect } from "@lumiere/ui/components/option-select"

type Label = ReturnType<typeof reviewLabels>
const touch = "min-h-11 h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]"
const control = "block min-h-11 min-w-0 w-full rounded-md border bg-background px-2 text-sm"
const pageSize = 50

function Activity({
  events,
  load,
  language,
  label,
  onOpen,
  groups,
}: {
  events: NonNullable<Changeset["activity"]>
  load: LiveActions["earlier"]
  language?: string
  label: Label
  onOpen: (group: string) => void
  groups: Group[]
}) {
  const [older, setOlder] = useState<typeof events>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const all = [...events, ...older]
  const before = all[all.length - 1]?.version
  const byId = new Map(groups.map((g) => [g.id, g.record]))
  async function more() {
    if (!before || !load || busy) return
    setBusy(true)
    try {
      const rows = await load(before)
      if (!rows.length) throw new Error("Missing history")
      setOlder((previous) => previous.concat(rows))
    } catch {
      setError(true)
      setOlder([])
    } finally {
      setBusy(false)
    }
  }
  if (error) return <p role="alert">{label("unavailable")}</p>
  return (
    <>
      <ol className="divide-y">
        {all.map((event) => (
          <li key={event.version} className="py-2 [overflow-wrap:anywhere]">
            <strong>
              #{event.version} · {label(event.status === "draft" ? "changesetDraft" : event.status)}
            </strong>{" "}
            <time dateTime={event.at}>{new Date(event.at).toLocaleString(language)}</time>
            <p>
              {label("staged")} {event.staged} · {label("excluded")} {event.excluded} ·{" "}
              {label("verified")} {event.verified}
            </p>
            {event.preferredItem && (
              <p>
                {label("recommended")} · {label("record")} #{event.preferredItem}
              </p>
            )}
            {event.note && <p className="whitespace-pre-wrap">{event.note}</p>}
            {event.focus && byId.has(event.focus) && (
              <button
                type="button"
                className="min-h-11 underline"
                onClick={() => event.focus && onOpen(event.focus)}
              >
                {byId.get(event.focus)}
              </button>
            )}
            {event.selection && (
              <details>
                <summary>{label("selection")}</summary>
                <code>{event.selection}</code>
              </details>
            )}
          </li>
        ))}
      </ol>
      {load && before > 1 && (
        <Button type="button" className={touch} disabled={busy} onClick={() => void more()}>
          {label("earlier")}
        </Button>
      )}
    </>
  )
}

function Comparison({
  group,
  label,
  sourcesOpen,
  showSources,
  sourceHref,
}: {
  group: Group
  label: Label
  sourcesOpen: boolean
  showSources: (open: boolean) => void
  sourceHref?: (batchId: string) => string | undefined
}) {
  const changed: HistoryFieldDiffRow[] = []
  const unchanged: HistoryFieldDiffRow[] = []
  group.changes.forEach(({ field, before, after, base }, index) => {
    // Keep an equal amount visible for links so the reviewer can verify the match.
    const rows = before === after && base === before && field !== "amount" ? unchanged : changed
    rows.push({
      id: field + index,
      label: label(field),
      before:
        before === null
          ? { kind: group.kind === "add" ? "absent" : "unavailable" }
          : { kind: "value", value: before },
      after: after === null ? { kind: "unavailable" } : { kind: "value", value: after },
      status: base !== null && (
        <span className="max-w-32 text-xs [overflow-wrap:anywhere]">
          {label("baseline")} · {base}
        </span>
      ),
    })
  })
  const labels = { beforeLabel: label("current"), afterLabel: label("proposed") }
  const resolved = new Map(group.products?.map((product) => [product.groupId, product]))
  const attached = new Set(group.saleLines?.map((line) => line.id))
  const productDetails = (id: string) => {
    const product = resolved.get(id)
    if (!product) return null
    return (
      <p>
        {product.name && product.name + " · "}
        {label("sku")} <strong>{product.sku}</strong> · #{product.productId}
      </p>
    )
  }
  return (
    <article className="min-w-0 space-y-3">
      <div aria-live="polite">
        <h4 className="font-semibold">{group.record}</h4>
        <p>
          {label(group.adapter)} · {label(group.kind)} · {label(group.reason)}
        </p>
        {!!group.holds.length && (
          <ul className="list-inside list-disc">
            {group.holds.map((code) => (
              <li key={code}>{holdLabel(code, label)}</li>
            ))}
          </ul>
        )}
        {group.targetId && (
          <p>
            {label("target")} · {group.targetId}
          </p>
        )}
      </div>
      <HistoryFieldDiff {...labels} fields={changed} />
      {group.products
        ?.filter((product) => !attached.has(product.groupId))
        .map((product) => (
          <div key={product.groupId}>{productDetails(product.groupId)}</div>
        ))}
      {group.saleLines && (
        <details>
          <summary className="cursor-pointer py-2">
            {label("historical")} · {group.saleLines.length}
          </summary>
          <ul className="divide-y">
            {group.saleLines.map((line) => {
              const value = (field: string) =>
                line.changes.find((item) => item.field === field)?.after
              return (
                <li key={line.id} className="py-2">
                  <p>
                    {label(line.kind)} · {line.record}
                  </p>
                  {productDetails(line.id)}
                  <p className="tabular-nums">
                    {value("quantity")} {value("unit")} × {value("unitPrice")} = {value("amount")}{" "}
                    {value("currency")}
                  </p>
                </li>
              )
            })}
          </ul>
        </details>
      )}
      {!!unchanged.length && (
        <details>
          <summary className="cursor-pointer py-2">
            {label("unchanged")} ({unchanged.length})
          </summary>
          <HistoryFieldDiff {...labels} fields={unchanged} />
        </details>
      )}
      {group.sources.length > 0 && (
        <details open={sourcesOpen} onToggle={(event) => showSources(event.currentTarget.open)}>
          <summary className="cursor-pointer py-2">
            {label("sources")} ({group.sources.length})
          </summary>
          {sourcesOpen && (
            <ul>
              {group.sources.map(({ batchId, itemId, row }, index) => {
                const href = sourceHref?.(batchId)
                const reference = batchId + " / " + itemId + " · #" + row
                return (
                  <li key={index} className="py-1">
                    {href ? (
                      <a className="underline" href={href}>
                        {reference}
                      </a>
                    ) : (
                      reference
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </details>
      )}
    </article>
  )
}

function Impact({
  example,
  decisions,
  label,
}: {
  example: Simulation
  decisions: Decisions
  label: Label
}) {
  const { draftDelta, historicalLines, identities } = sampleImpact(example, decisions)
  return (
    <ul className="rounded-(--panel-radius) bg-muted p-(--panel-padding) tabular-nums">
      <li>
        {label("historical")} · {historicalLines}
      </li>
      <li>
        {label("draft")} · RWF {draftDelta > 0 && "+"}
        {draftDelta.toLocaleString("en-US")}
      </li>
      <li>
        {label("identities")} · {identities}
      </li>
      <li>{label("posted")} · 0</li>
      <li>{label("payments")} · 0</li>
      <li>{label("stock")} · 0</li>
    </ul>
  )
}

function initialState(data: Changeset, key?: string) {
  try {
    if (key) return restoreCheckpoint(data, window.sessionStorage.getItem(key))
  } catch {
    /* Storage is optional in private windows. */
  }
  return restoreCheckpoint(data, null)
}

export function ChangesetReview({
  data,
  storageKey,
  sourceHref,
  example,
  live,
  initialFocus,
}: {
  data: Changeset
  storageKey?: string
  sourceHref?: (batchId: string) => string | undefined
  example?: Simulation
  live?: LiveActions
  initialFocus?: Checkpoint
}) {
  const { i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const [state, setState] = useState(() => initialFocus ?? initialState(data, storageKey))
  const [decisions, setDecisions] = useState<Decisions>({})
  const [search, setSearch] = useState("")
  const panel = useRef<HTMLDivElement>(null)
  const { tab } = state
  const { groups } = data
  const review = live && !example ? data.review : undefined
  const visible = groupsForTab(groups, state, decisions, search, review)
  const index = Math.max(
    0,
    visible.findIndex((g) => g.id === state.selected),
  )
  const group = visible[index]
  const start = index - (index % pageSize)
  const tree = sections(visible.slice(start, start + pageSize), label)
  const staged = groupsForTab(groups, { ...state, tab: "staged" }, decisions, "", review).length
  const open = groupsForTab(groups, { ...state, tab: "conflicts" }, decisions, "", review).length
  const selected = new Set(review?.staged)
  const hidden = staged - visible.filter((group) => selected.has(group.id)).length
  const lastStatus = useRef(review?.status)

  useEffect(() => {
    if (
      lastStatus.current !== review?.status &&
      (review?.status === "partial" || review?.status === "verified")
    ) {
      setState((current) => ({ ...current, tab: "activity", sourcesOpen: false }))
    }
    lastStatus.current = review?.status
  }, [review?.status])

  useEffect(() => {
    if (!storageKey) return
    try {
      // Only a scoped revision, an opaque group hash and navigation preferences.
      window.sessionStorage.setItem(
        storageKey,
        JSON.stringify({ ...state, reviewVersion: review?.version }),
      )
    } catch {
      /* Never block review on storage availability. */
    }
  }, [state, storageKey, review?.version])

  function navigate(patch: Partial<Checkpoint>) {
    setState((current) => ({ ...current, ...patch }))
  }
  function decide(choice?: Choice) {
    if (!example || !group) return
    const next = { ...decisions }
    if (choice) next[group.id] = choice
    else delete next[group.id]
    setDecisions(next)
    if (tab === "conflicts" || tab === "staged") {
      const remaining = groupsForTab(groups, state, next, "")
      navigate({
        selected: remaining[index % Math.max(remaining.length, 1)]?.id,
        sourcesOpen: false,
      })
    }
    panel.current?.focus()
  }

  return (
    <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {review && live ? (
        <ReviewStatus
          review={review}
          groups={groups}
          label={label}
          live={{
            ...live,
            send: (action) => {
              live.send(action)
              if (action.action === "stageAll") navigate({ tab: "staged", sourcesOpen: false })
            },
          }}
        />
      ) : (
        <p className="rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding)">{label(example ? "sample" : "preview")}</p>
      )}
      {review && live && storageKey && (
        <ReviewProposals
          data={data}
          storageKey={storageKey}
          current={group?.id}
          busy={live.busy}
          onOpen={(selected) => {
            setSearch("")
            navigate({ tab: "changes", filter: undefined, selected, sourcesOpen: false })
          }}
        />
      )}
      <p role="status">
        {label("groups")} {groups.length} · {label("conflicts")} {open} · {label("staged")} {staged}
        {tab === "changes" && hidden > 0 && review && (
          <>
            {" "}
            · {label("hidden")} {hidden}
          </>
        )}
      </p>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const tab = tabs.find((t) => t === value)
          if (tab) navigate({ tab })
        }}
      >
        <TabsList scrollable aria-label={label("title")}>
          {tabs.map((t) => (
            <TabsTrigger key={t} value={t} className="min-h-11">
              {label(t)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="summary" className="space-y-3">
          {data.sourceCoverage && (
            <div className="space-y-1">
              <p>
                {label("prepared")} · {data.sourceCoverage.total}
              </p>
              {data.sourceCoverage.unclassified.map(({ batchId, count }) => {
                const href = sourceHref?.(batchId)
                return (
                  <p key={batchId}>
                    {label("uncovered")} · {count} ·{" "}
                    {href ? (
                      <a className="underline" href={href}>
                        {label("sources")} #{batchId}
                      </a>
                    ) : (
                      "#" + batchId
                    )}
                  </p>
                )
              })}
            </div>
          )}
          <dl>
            {kinds.map((kind) => (
              <div key={kind} className="flex justify-between gap-2 border-b py-2">
                <dt>{label(kind)}</dt>
                <dd>{groups.filter((g) => g.kind === kind).length}</dd>
              </div>
            ))}
          </dl>
          {example && <Impact example={example} decisions={decisions} label={label} />}
          {review && <SelectionImpact review={review} label={label} />}
        </TabsContent>
        <TabsContent value="activity">
          {!!data.activity?.length && (
            <Activity
              key={review?.version}
              events={data.activity}
              load={live?.earlier}
              language={i18n?.language}
              label={label}
              groups={groups}
              onOpen={(selected) => {
                setSearch("")
                navigate({ tab: "changes", filter: undefined, selected, sourcesOpen: false })
              }}
            />
          )}
          {review && (
            <Outcomes
              review={review}
              companyId={Number(data.companyId)}
              label={label}
              groups={groups}
              openGroup={(selected) => {
                setSearch("")
                navigate({ tab: "changes", filter: undefined, selected, sourcesOpen: false })
                requestAnimationFrame(() => panel.current?.focus())
              }}
            />
          )}
          {review?.selection && (
            <p>
              {label("selection")} · <code>{review.selection}</code>
            </p>
          )}
          <p>
            {label("revision")} · <code>{data.revision}</code>
          </p>
          <ul>
            {groups.map((g) => {
              const decision = decisions[g.id]
              return (
                decision && (
                  <li key={g.id}>
                    {g.record} · {label(decision)}
                  </li>
                )
              )
            })}
          </ul>
        </TabsContent>
        {(["changes", "conflicts", "staged"] as const).map((name) => (
          <TabsContent key={name} value={name} className="min-w-0">
            {name === tab && (
              <div ref={panel} tabIndex={-1} className="space-y-3">
                {name === "staged" && review && live && (
                  <Selection key={review.version} review={review} live={live} label={label} />
                )}
                {name === "staged" && example && (
                  <Impact example={example} decisions={decisions} label={label} />
                )}
                {name === "changes" && (
                  <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                    <label>
                      {label("search")}
                      <input
                        type="search"
                        value={search}
                        className={control}
                        onChange={(event) => setSearch(event.currentTarget.value)}
                      />
                    </label>
                    <label>
                      {label("changes")}
                      <OptionSelect
                        value={state.filter ?? ""}
                        onValueChange={(value) => {
                          const filter = kinds.find((kind) => kind === value)
                          navigate({ filter, selected: undefined, sourcesOpen: false })
                        }}
                      >
                        <option value="">{label("all")}</option>
                        {kinds.map((kind) => (
                          <option key={kind} value={kind}>
                            {label(kind)}
                          </option>
                        ))}
                      </OptionSelect>
                    </label>
                  </div>
                )}
                {group ? (
                  <>
                    <label className="block min-w-0">
                      {label("record")} · {index + 1} / {visible.length}
                      <OptionSelect
                        value={group.id}
                        onValueChange={(value) =>
                          navigate({ selected: value, sourcesOpen: false })
                        }
                      >
                        {tree.map(([title, groups]) => (
                          <optgroup key={title} label={title}>
                            {groups.map((g) => (
                              <option value={g.id} key={g.id}>
                                {g.record}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </OptionSelect>
                    </label>
                    {visible.length > pageSize && (
                      <label className="block">
                        {label("page")}
                        <OptionSelect
                          value={start}
                          onValueChange={(value) =>
                            navigate({
                              selected: visible[Number(value)].id,
                              sourcesOpen: false,
                            })
                          }
                        >
                          {Array.from(
                            { length: Math.ceil(visible.length / pageSize) },
                            (_, page) => (
                              <option key={page} value={page * pageSize}>
                                {page * pageSize + 1}–
                                {Math.min((page + 1) * pageSize, visible.length)}
                              </option>
                            ),
                          )}
                        </OptionSelect>
                      </label>
                    )}
                    <Comparison
                      key={group.id}
                      group={group}
                      label={label}
                      sourceHref={sourceHref}
                      sourcesOpen={state.sourcesOpen}
                      showSources={(sourcesOpen) => navigate({ sourcesOpen })}
                    />
                    {!example && live?.renderSuggestion?.(group)}
                    {review && live && (
                      <GroupActions
                        key={group.id + review.version}
                        group={group}
                        review={review}
                        live={live}
                        label={label}
                      />
                    )}
                    <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background py-2">
                      {example && (
                        <span>
                          {label("staged")} · {staged}
                        </span>
                      )}
                      {example &&
                        (decisions[group.id] ? (
                          <Button type="button" className={touch} onClick={() => decide()}>
                            {label("undo")}
                          </Button>
                        ) : (
                          example[group.id]?.choices.map((choice) => (
                            <Button
                              key={choice}
                              type="button"
                              className={touch}
                              onClick={() => decide(choice)}
                            >
                              {label(choice)}
                            </Button>
                          ))
                        ))}
                      {visible.length > 1 && (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            className={touch}
                            disabled={!index}
                            onClick={() =>
                              navigate({ selected: visible[index - 1].id, sourcesOpen: false })
                            }
                          >
                            {label("previous")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className={touch}
                            disabled={index === visible.length - 1}
                            onClick={() =>
                              navigate({ selected: visible[index + 1].id, sourcesOpen: false })
                            }
                          >
                            {label("next")}
                          </Button>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <p>{label("empty")}</p>
                )}
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  )
}
