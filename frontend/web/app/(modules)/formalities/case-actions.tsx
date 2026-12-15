import { useState } from "react"
import { Button } from "@lumiere/ui/components/button"
import type { Duty } from "./register"

type Props = {
  duty: Duty
  actor: string
  manage: boolean
  write: boolean
  files?: { value: string; version: string; label: string }[]
  submit: (action: object, duty: Duty) => Promise<void>
}
export function CaseActions({ duty, actor, manage, write, files, submit }: Props) {
  const [reason, setReason] = useState("")
  const [when, setWhen] = useState("")
  const [source, setSource] = useState("")
  const owner = actor === duty.owner && write
  const reviewer = actor === duty.reviewer && write
  const open = duty.state === "Open"
  const schedule = duty.schedule
  const file = files?.find((f) => f.value === source)
  const micros = new Date(when).getTime() * 1000
  const act = (action: object | string) => submit({ action }, duty)
  const field = "block w-full rounded-md border bg-background p-2"
  return (
    <>
      {schedule && (
        <div className="space-y-1">
          <p>
            Workflow {schedule.workflow ?? "pending"} · {schedule.state}
            {schedule.escalated ? " · Escalated" : ""}
          </p>
          <p>Internal target · {new Date(schedule.target / 1000).toLocaleString()}</p>
          {schedule.inbox > 0 && (
            <p role="status">
              {schedule.inbox === 1 ? "1 reminder" : schedule.inbox + " reminders"} delivered to you
            </p>
          )}
          <details>
            <summary>How the deadline was calculated</summary>
            {schedule.trace.map((step) => (
              <p key={step}>{step}</p>
            ))}
            <p className="break-all font-mono text-xs">{schedule.hash}</p>
          </details>
        </div>
      )}
      {(open || duty.state === "InReview") && (
        <div className="space-y-2">
          {owner && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => act("Acknowledge")}>
                Acknowledge
              </Button>
              {schedule && (
                <Button
                  variant="outline"
                  onClick={() => act({ ReminderConsent: { enabled: !schedule.consent } })}
                >
                  {schedule.consent ? "Mute reminders" : "Enable reminders"}
                </Button>
              )}
            </div>
          )}
          {(reviewer || (open && (manage || (owner && schedule)))) && (
            <label className="block">
              Reason for decision
              <input
                className={field}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          {reviewer && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!reason.trim()}
                onClick={() => act({ RequestEvidence: { reason } })}
              >
                Request evidence
              </Button>
              {!open && (
                <Button
                  variant="outline"
                  disabled={!reason.trim()}
                  onClick={() => act({ Return: { reason } })}
                >
                  Return for correction
                </Button>
              )}
            </div>
          )}
          {open && ((owner && schedule) || (manage && !duty.deadlineId)) && (
            <label className="block">
              New time in your time zone
              <input
                type="datetime-local"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
                className={field}
              />
            </label>
          )}
          {owner && open && schedule && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!(micros > Date.now() * 1000 && micros < Number(duty.dueMicros))}
                onClick={() => act({ Snooze: { until_micros: micros } })}
              >
                Snooze reminders only
              </Button>
              <Button
                variant="outline"
                disabled={!reason.trim()}
                onClick={() => act({ Escalate: { reason } })}
              >
                Escalate to backup
              </Button>
            </div>
          )}
          {manage && open && !duty.deadlineId && (
            <details>
              <summary>Extend the legal deadline</summary>
              <label>
                Evidence
                <select value={source} onChange={(e) => setSource(e.target.value)} className={field}>
                  <option value="">Select an authorized file</option>
                  {files?.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label} · v{f.version}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                variant="outline"
                disabled={!reason.trim() || !file || !(micros > Number(duty.dueMicros))}
                onClick={() =>
                  file &&
                  act({
                    Extend: {
                      reason,
                      due_micros: micros,
                      document_id: Number(file.value),
                      version_id: Number(file.version),
                    },
                  })
                }
              >
                Confirm extension
              </Button>
            </details>
          )}
        </div>
      )}
    </>
  )
}
