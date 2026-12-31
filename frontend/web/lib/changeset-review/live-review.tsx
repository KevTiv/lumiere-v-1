import { useState, type ReactNode } from "react"
import { accountMoveBatchHref, moduleBackfillRecordHref } from "@lumiere/erp-shared/record-links"
import { Button } from "@lumiere/ui/components/button"
import { isExcluded, readyGroups, type ReviewAction } from "./commands"
import { holdLabel, type reviewLabels } from "./labels"
import { canStage, isNative, hasSelection, type Changeset, type Group, type Review } from "./model"

export type LiveActions = {
  earlier?: (before: number) => Promise<NonNullable<Changeset["activity"]>>
  permitted?: boolean
  busy: boolean
  send: (action: ReviewAction) => void
  onHandoff?: () => void
  renderSuggestion?: (group: Group) => ReactNode
}

type Label = ReturnType<typeof reviewLabels>
type Props = { review: Review; live: LiveActions; label: Label }
const touch = "h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"

function Note({
  title,
  note,
  onChange,
}: {
  title: string
  note: string
  onChange: (note: string) => void
}) {
  return (
    <label className="block">
      {title}
      <textarea
        className="block w-full rounded-md border bg-background p-2"
        rows={2}
        value={note}
        onChange={(event) => onChange(event.currentTarget.value)}
        aria-invalid={[...note].length > 500}
      />
      <span className="text-xs tabular-nums">{[...note].length} / 500</span>
    </label>
  )
}

export function ReviewStatus({ review, live, label, groups }: Props & { groups: Group[] }) {
  const active = hasSelection(review)
  const ready = readyGroups(groups, review).length
  return (
    <div className="space-y-2 rounded-(--panel-radius) bg-muted p-(--panel-padding)">
      <p role="status" className="font-medium">
        {label(review.status === "draft" ? "changesetDraft" : review.status)}
        {active && (
          <>
            {" "}
            · {label("excluded")} {review.excluded.length}
          </>
        )}
      </p>
      {review.status === "approved" && <p>{label("resets")}</p>}
      {review.note && (
        <p className="whitespace-pre-wrap">
          {label("note")} · {review.note}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {review.canRecover && (
          <Button
            type="button"
            className={touch}
            disabled={live.busy}
            onClick={() => live.send({ action: "recover" })}
          >
            {label("recover")}
          </Button>
        )}
        {ready > 0 && (
          <Button
            type="button"
            className={touch}
            disabled={live.busy}
            onClick={() => live.send({ action: "stageAll", note: active ? review.note : "" })}
          >
            {label("stageAll")} ({ready})
          </Button>
        )}
        {live.onHandoff && (
          <Button
            type="button"
            className={touch}
            variant="outline"
            disabled={live.busy}
            onClick={live.onHandoff}
          >
            {label("handoff")}
          </Button>
        )}
      </div>
    </div>
  )
}

export function GroupActions({ group, review, live, label }: Props & { group: Group }) {
  const active = hasSelection(review)
  const staged = active && review.staged.includes(group.id)
  const excluded = active && isExcluded(group, new Set(review.excluded))
  const hidden = active && group.dependencies?.filter((id) => review.excluded.includes(id)).length
  const [note, setNote] = useState(active ? review.note : "")
  const disabled = live.busy || [...note].length > 500
  const separate =
    active &&
    !staged &&
    review.staged.length > 0 &&
    (isNative(group) ||
      review.effects?.some((e) => e.adapter === "sku" || e.adapter === "draft_amendment"))
  const groupId = group.id
  return (
    <div className="space-y-2">
      {canStage(group) && (isNative(group) || separate) && <p>{label("separate")}</p>}
      {group.reports && (
        <>
          <p>{label("pendingSource")}</p>
          <ul className="divide-y">
            {group.reports.map((r) => (
              <li key={r.itemId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <strong>
                    {label("report")} #{r.header ?? r.row} · {r.currency} {r.amount ?? "—"}
                  </strong>
                  <p>
                    {label("sources")} #{r.row} · {label("computedAmount")} {r.computed ?? "—"}
                  </p>
                  {r.holds.map((code) => (
                    <p key={code}>{holdLabel(code, label)}</p>
                  ))}
                </div>
                {active && review.recommendations?.[group.id] === r.itemId ? (
                  <strong>{label("recommended")}</strong>
                ) : (
                  <Button
                    className={touch}
                    type="button"
                    disabled={disabled || excluded}
                    variant="outline"
                    onClick={() =>
                      live.send({ action: "recommend", groupId, itemId: r.itemId, note })
                    }
                  >
                    {label("recommend")} #{r.row}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {group.blocker && <p>{holdLabel(group.blocker, label)}</p>}
      {!!hidden && (
        <p>
          {label("excluded")} · {label("historical")} {hidden}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!excluded && canStage(group) && (
          <Button
            type="button"
            className={touch}
            disabled={disabled || separate}
            onClick={() => live.send({ action: staged ? "unstage" : "stage", groupId, note })}
          >
            {label(staged ? "unstage" : "stage")}
          </Button>
        )}
        {group.blocker !== "already_verified" && (
          <Button
            type="button"
            className={touch}
            variant="outline"
            disabled={disabled}
            onClick={() => live.send({ action: excluded ? "include" : "exclude", groupId, note })}
          >
            {label(
              excluded
                ? "include"
                : group.targetId && group.kind === "conflict"
                  ? "keepErp"
                  : "exclude",
            )}
          </Button>
        )}
      </div>
      <details>
        <summary className="cursor-pointer py-2">{label("note")}</summary>
        <Note title={label("note")} note={note} onChange={setNote} />
        <Button
          type="button"
          className={touch}
          variant="outline"
          disabled={disabled}
          onClick={() => live.send({ action: "save", groupId, note })}
        >
          {label("saveNote")}
        </Button>
      </details>
    </div>
  )
}

export function SelectionImpact({ review, label }: Pick<Props, "review" | "label">) {
  if (!hasSelection(review) || !review.staged.length) return null
  return (
    <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
      {!!review.impact.length && <p>{label("safeEffect")}</p>}
      {review.effects?.some((e) =>
        ["period_sale", "physical_count", "customer_summary"].includes(e.adapter),
      ) && <p>{label("observationOnly")}</p>}
      <ul className="tabular-nums">
        {review.effects?.map(({ adapter, amount, currency, groups }) => (
          <li key={adapter + (currency ?? "")}>
            <strong>
              {label(adapter)} · {groups}
            </strong>
            {amount !== null && (
              <>
                {" "}
                · {currency} {amount}
              </>
            )}
          </li>
        ))}
        {review.impact.map(({ currency, amount, lines, journals }) => (
          <li key={currency}>
            <strong>
              {currency} {amount}
            </strong>{" "}
            · {label("historical")} {lines} · {label("posted")} {journals}
          </li>
        ))}
      </ul>
      <p>
        {label("selection")} · <code>{review.selection}</code>
      </p>
    </div>
  )
}

export function Selection({ review, live, label }: Props) {
  const [note, setNote] = useState("")
  if (!hasSelection(review) || !review.staged.length) return null
  return (
    <div className="space-y-2">
      <SelectionImpact review={review} label={label} />
      {live.permitted === false && <p role="status">{label("disabled")}</p>}
      {review.status === "draft" && (
        <Note
          title={label(review.impact.length ? "financeNote" : "note")}
          note={note}
          onChange={setNote}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {review.status === "approved" ? (
          !review.canApply ? (
            <p>{label("approverOnly")}</p>
          ) : (
            <Button
              type="button"
              className={touch}
              disabled={live.busy || live.permitted === false}
              onClick={() => live.send({ action: "merge" })}
            >
              {label("merge")}
            </Button>
          )
        ) : (
          <Button
            type="button"
            className={touch}
            disabled={
              live.busy || live.permitted === false || !note.trim() || [...note].length > 500
            }
            onClick={() => live.send({ action: "approve", note })}
          >
            {label("approve")}
          </Button>
        )}
        <Button
          type="button"
          className={touch}
          variant="outline"
          disabled={live.busy}
          onClick={() => live.send({ action: "cancel" })}
        >
          {label("cancel")}
        </Button>
      </div>
    </div>
  )
}

export function Outcomes({
  review,
  companyId,
  label,
  groups,
  openGroup,
}: {
  review: Review
  companyId: number
  label: Label
  groups: Group[]
  openGroup: (groupId: string) => void
}) {
  const available = new Set(groups.map((group) => group.id))
  return (
    <ul className="divide-y">
      {review.outcomes.map(
        ({ groupId, journalId, adapter, targetId, status, reason, recordIds }) => (
          <li key={groupId} className="space-y-1 py-2">
            <strong>{label(status)}</strong> · {label(adapter ?? "journal")}{" "}
            {(journalId || targetId) && "#" + (journalId ?? targetId)}
            {status === "blocked" ? (
              <>
                <p>{holdLabel(reason ?? "review_required", label)}</p>
                {available.has(groupId) && (
                  <Button
                    type="button"
                    className={touch}
                    variant="outline"
                    onClick={() => openGroup(groupId)}
                  >
                    {label("reviewGroup")}
                  </Button>
                )}
              </>
            ) : !journalId ? (
              <div className="flex flex-wrap gap-2">
                {recordIds.map((id) =>
                  adapter === "draft_amendment" || adapter === "expense_link" ? (
                    <a key={id} className="underline" href={accountMoveBatchHref([id], companyId)}>
                      {label("journal")} #{id}
                    </a>
                  ) : (
                    <span key={id}>
                      {label("record")} #{id}
                    </span>
                  ),
                )}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <a className="underline" href={accountMoveBatchHref([journalId], companyId)}>
                  {label("journal")} #{journalId}
                </a>
                {recordIds.map((recordId) => (
                  <a
                    key={recordId}
                    className="underline"
                    href={moduleBackfillRecordHref("shop_sales", { companyId, recordId })}
                  >
                    {label("shop_sale")} #{recordId}
                  </a>
                ))}
              </div>
            )}
          </li>
        ),
      )}
    </ul>
  )
}
