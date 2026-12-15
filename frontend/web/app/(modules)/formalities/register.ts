import { personIdentity } from "../../../lib/authorized-people"

export type Duty = {
  id: string
  title: string
  revision: number
  dueMicros: string
  next: string
  kind: string
  deadlineId: string | null
  hasProof: boolean
  actionable: boolean
  owner: string
  reviewer: string
  createdBy: string
  state: "Open" | "InReview" | "Verified" | "Waived" | "Cancelled"
  schedule?: {
    state: string
    workflow: number | null
    target: number
    trace: string[]
    hash: string
    inbox: number
    consent: boolean
    escalated: boolean
  }
  proof?: { fileName: string; versionId: string; checksum: string }
  history?: { revision: number; actor: string; action: string; reason?: string; atMicros: string }[]
}

export type Candidate = {
  id: string
  title: string
  due: string
  updated: string
  status: string
  reopen: boolean
  periodWarning: string | null
}
export type Register<T = Duty[]> = {
  data: T
  actor: string
  actionableCount: number
  canManage: boolean
  canCreate: boolean
  canWrite: boolean
  cursor?: string
}
export const views = [
  "All",
  "Assigned to me",
  "Due",
  "Overdue",
  "Awaiting proof",
  "Blocked",
  "Closed",
] as const
export type View = (typeof views)[number]
export function matches(duty: Duty, view: View, actor: string, now: number) {
  if (view === "All") return true
  const open = duty.state === "Open" || duty.state === "InReview"
  if (view === "Closed") return !open
  if (!open) return false
  const remaining = BigInt(duty.dueMicros) - BigInt(now) * 1000n
  switch (view) {
    case "Assigned to me":
      return duty.owner === actor || (duty.state === "InReview" && duty.reviewer === actor)
    case "Due":
      return remaining >= 0n && remaining <= 604800000000n
    case "Overdue":
      return remaining < 0n
    case "Awaiting proof":
      return duty.state === "Open" && !duty.hasProof
    case "Blocked":
      return !duty.actionable
  }
}

export function asId(value: string) {
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== value)
    throw new Error("The ID cannot be represented safely.")
  return id
}

export function assignment(owner: string, reviewer: string, creator: string) {
  const bytes = (actor: string) => {
    const id = personIdentity(actor)
    if (!id) throw new Error("Choose an active person.")
    return Array.from({ length: 32 }, (_, i) => parseInt(id.slice(i * 2, i * 2 + 2), 16))
  }
  if ([owner, creator].some((value) => personIdentity(value) === personIdentity(reviewer))) {
    throw new Error("Choose a reviewer who is neither the creator nor the preparer.")
  }
  return { owner: bytes(owner), reviewer: bytes(reviewer) }
}

export function newDuty(
  kind: string,
  title: string,
  people: ReturnType<typeof assignment>,
  date: string,
  source?: Candidate,
  confirmed = false,
) {
  if (!title.trim()) throw new Error("Enter a title.")
  if ((kind === "Tax") !== Boolean(source) || (source && !confirmed))
    throw new Error("Review and confirm the exact deadline before importing.")
  const due = source ? Number(source.due) : new Date(date).getTime() * 1000
  if (!Number.isSafeInteger(due) || (source && !Number.isSafeInteger(Number(source.updated))))
    throw new Error("Choose a valid cutoff.")
  return {
    kind,
    action: { Create: { title: title.trim(), due_micros: due, ...people } },
    migration: source
      ? { deadline_id: asId(source.id), updated_micros: Number(source.updated), reopen: source.reopen }
      : undefined,
  }
}

export function localTime(micros: string) {
  return new Date(Number(BigInt(micros) / 1000n)).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })
}
