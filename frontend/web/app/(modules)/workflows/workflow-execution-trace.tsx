import { ArrowUp, Check, CircleDot, Clock3, GitBranch, ListChecks, Play, Webhook, X } from "lucide-react"
import { executionTrace, type ExecutionInput } from "./workflow-execution-model"

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC",
})

function marker(label: string) {
  switch (label) {
    case "Run started": return { Icon: Play, color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" }
    case "Approved": case "Task completed": case "Purchase order confirmed": case "All parallel tasks completed":
      return { Icon: Check, color: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" }
    case "Condition checked": case "Condition matched": case "Condition did not match":
      return { Icon: GitBranch, color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" }
    case "Parallel tasks started":
      return { Icon: ListChecks, color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" }
    case "Webhook delivered": return { Icon: Webhook, color: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" }
    case "Task escalated": return { Icon: ArrowUp, color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" }
    case "Rejected": case "Run cancelled": case "Permission denied":
      return { Icon: X, color: "bg-rose-500/10 text-rose-700 dark:text-rose-300" }
    case "Delay elapsed": return { Icon: Clock3, color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" }
    default: return { Icon: CircleDot, color: "bg-muted text-muted-foreground" }
  }
}

export function WorkflowExecutionTrace({ versionName, ...input }: ExecutionInput & { versionName: string }) {
  const { entries, partial, waiting } = executionTrace(input)
  return <section className="space-y-3 rounded-xl border p-4" aria-label="Execution path">
    <div className="flex flex-wrap items-baseline justify-between gap-1">
      <h3 className="text-sm font-semibold">Execution path</h3>
      <span className="text-xs text-muted-foreground">Times in UTC</span>
    </div>
    {versionName && <p className="break-words text-sm text-muted-foreground">{versionName}</p>}
    {waiting && <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 p-3 text-sm">
      <Clock3 aria-hidden className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{waiting.status}</p>
        <p className="break-words font-medium">{waiting.name}</p>
      </div>
    </div>}
    {partial && <p className="text-xs text-muted-foreground" role="status">{entries.length
      ? "Only part of this version’s history is available."
      : "No recorded steps are available for this version."}</p>}
    {!!entries.length && <ol>
      {entries.map((entry, index) => {
        const { Icon, color } = marker(entry.summary)
        return <li className="relative flex gap-3 pb-4 last:pb-0" key={index}>
          {index + 1 < entries.length && <span aria-hidden className="absolute start-3 top-6 bottom-0 border-s" />}
          <span className={`grid size-6 shrink-0 place-items-center rounded-full ${color}`}>
            <Icon aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            {entry.gap && <p className="text-xs text-muted-foreground">Earlier steps unavailable</p>}
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-sm font-medium">{entry.summary}</span>
              {entry.at && <time className="text-xs tabular-nums text-muted-foreground" dateTime={entry.at.toISOString()}>
                {dateFormat.format(entry.at)}
              </time>}
            </div>
            {(entry.from || entry.to) && <p className="break-words text-xs text-muted-foreground">
              {entry.from}{entry.from && entry.to && " → "}{entry.to}
            </p>}
          </div>
        </li>
      })}
    </ol>}
  </section>
}
