import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { ModuleAction } from "./reviewed-module-actions"

export type ReviewRequest = { label: string; filter: string; record: string }
type Choice = Pick<ModuleAction, "label" | "module" | "resource">
const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ")

export function matchingActions<T extends Choice>(choices: readonly T[], query: string): T[] {
  const tokens = normalize(query).split(" ")
  return choices.filter(item => {
    const terms = normalize(`${item.module} ${item.resource.replaceAll("-", " ")} ${item.label}`)
    return tokens.every(token => terms.includes(token))
  })
}

// Resolve only a fresh operator message against the visible choices. Never
// accept command names, arguments or confirmation from a conversation.
export function reviewIntent(text: string, choices: readonly Choice[]) {
  const input = text.trim()
  const explicit = /^\/review(?:\s|$)/i.test(input)
  const query = (explicit ? input.slice(7) : input).trim()
  const [label, raw, ...extra] = query.split("#")
  const exact = choices.filter(item => normalize(item.label) === normalize(label))
  if (!explicit && (raw == null || exact.length !== 1 || /[\r\n]/.test(input))) return
  const record = raw?.trim() ?? ""
  if (extra.length || /[\r\n]/.test(query) || label.length > 120 ||
      (raw != null && (!/^[1-9]\d{0,19}$/.test(record) || !parseStrictU64(record)))) {
    return { content: "Use one action and a positive record ID, for example /review Start warehouse task #21." }
  }
  if (exact.length === 1) {
    const label = exact[0].label
    return {
      request: { label, record, filter: "" },
      content: `${label}${record ? ` · #${record}` : ""}. Review the record and confirm the action in the ERP panel. No changes were made.`,
    }
  }
  // An ID without an exact action may refer to a different resource.
  const matches = matchingActions(choices, label)
  if (!matches.length) return { content: "No available ERP actions match this request." }
  return {
    request: { label: "", record: "", filter: label.trim() },
    content: `Choose an action and enter the record ID in the ERP panel. ${matches.length} available. No changes were made.`,
  }
}
