import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { ArchiveMessage, HistoryModule, Mapping, Proposal } from "./whatsapp-history-types"

type Order = "DMY" | "MDY"

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
const clip = (s: string, limit = 120) => s.trim().slice(0, limit).replace(/[\ud800-\udbff]$/, "").trim()
const dates = /\b(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./](?:\d{4}|\d{2}))\b/g
const relative = /\b(today|aujourd['’]hui|leo|tomorrow|demain|kesho|yesterday|hier|jana)\b/g
const clocks = /\b(\d{1,2})(?:(?::|\s*h\s*)(\d{2})(?:\s*([ap])\.?m)?|\s*([ap])\.?m|\s*h)\b/g

// Parse wall dates without JS locale parsing, time zones or invalid-date rollover.
export function isoDate(token: string, order: Order) {
  const match = /^(\d{1,4})([-./])(\d{1,2})\2(\d{1,4})$/.exec(token)
  if (!match) return ""
  const [, a, , b, c] = match
  const [year, month, day] = a!.length === 4 ? [a!, b!, c!]
    : order === "DMY" ? [c!, b!, a!] : [c!, a!, b!]
  if (year === "0000") return ""
  const iso = [year.length === 2 ? "20" + year : year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")
  const instant = new Date(iso + "T00:00:00Z")
  return Number.isFinite(+instant) && instant.toISOString().startsWith(iso + "T") ? iso : ""
}

function reportDate(text: string, timestamp: string, order: Order, fallback: boolean) {
  const explicit = text.match(dates) ?? []
  const days = text.match(relative) ?? []
  if (explicit.length + days.length > 1) return ""
  if (explicit[0]) return isoDate(explicit[0], order)
  // Never substitute the message date for a partial or unresolved date.
  if (/\b(?:\d{1,2}\/\d{1,2}|next|last|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jumatatu|jumanne|jumatano|alhamisi|ijumaa|jumamosi|jumapili)\b/.test(text)) return ""
  const base = isoDate(timestamp.match(dates)?.[0] ?? "", order)
  if (!base || !days[0]) return fallback ? base : ""
  const delta = /tomorrow|demain|kesho/.test(days[0]) ? 1 : /yesterday|hier|jana/.test(days[0]) ? -1 : 0
  return new Date(Date.parse(base + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10)
}

export function reportTime(text: string) {
  const matches = Array.from(text.matchAll(clocks))
  if (matches.length !== 1) return ""
  const [, h, m, ampm, hourOnly] = matches[0]!
  const period = ampm || hourOnly
  const hour = Number(h)
  if (Number(m ?? 0) > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return ""
  const adjusted = period ? hour % 12 + (period === "p" ? 12 : 0) : hour
  return String(adjusted).padStart(2, "0") + ":" + (m ?? "00")
}

// Preserve significant digits. Accept consistent 3-digit groups and a decimal
// comma or point, leaving ambiguous / malformed expressions for manual review.
function decimal(token: string) {
  const parts = token.split(/[., ]/)
  const last = parts.at(-1)!
  let fraction = ""
  if (parts.length > 1 && last.length < 3) {
    const separator = token.at(-last.length - 1)!
    token = token.slice(0, -last.length - 1)
    if (separator === " " || token.includes(separator)) return ""
    fraction = last.replace(/0+$/, "")
  }
  if (!/^(?:\d+|\d{1,3}([., ])\d{3}(?:\1\d{3})*)$/.test(token)) return ""
  const whole = token.replace(/[., ]/g, "").replace(/^0+(?=\d)/, "")
  if (whole.length > 15) return ""
  return whole + (fraction ? "." + fraction : "")
}

const currencies: Record<string, string> = {
  FRW: "RWF", RF: "RWF", RWF: "RWF", KSH: "KES", KSHS: "KES", KES: "KES",
  TSH: "TZS", TZS: "TZS", UGX: "UGX", USH: "UGX", BIF: "BIF", CDF: "CDF",
  EUR: "EUR", "€": "EUR", USD: "USD", "US$": "USD", GBP: "GBP", "£": "GBP",
  XOF: "XOF", XAF: "XAF", NGN: "NGN", ZAR: "ZAR", INR: "INR", CAD: "CAD",
  "$": "", CFA: "",
}
const symbol = Object.keys(currencies).map(code => code.replace("$", "\\$")).join("|")
const prefix = new RegExp("(?<![a-z0-9])(" + symbol + ")\\s*$", "i")
const suffix = new RegExp("^\\s*(" + symbol + ")(?![a-z0-9])", "i")
const number = /\d+(?:[., ]\d+)*/g
const moneyLabel = /\b(?:amount|total|cash|pos|register|count(?:ed)?|till|closing|drawer|balance|expense|spent|paid|payment|caisse|montant|solde|depenses?|paye|paiement|malipo|nimelipa|nimetumia|taslimu)\s*(?:is|was|de)?\s*[:=]?\s*$/i

export function money(text: string) {
  const found: { amount: string; currency: string }[] = []
  for (const match of text.matchAll(number)) {
    const raw = match[0]
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + raw.length)
    const left = prefix.exec(before)
    const right = suffix.exec(after)
    if (!left && !right && (!moneyLabel.test(before) || /^\s*[:#]/.test(after))) continue
    const code = (left?.[1] ?? right?.[1] ?? "").toUpperCase()
    const invalid = (left && right && currencies[code] !== currencies[right[1]!.toUpperCase()])
      || /[-−+(]\s*$/.test(left ? before.slice(0, -left[0].length) : before)
      || (!right && /^(?:[a-z]|[.,:/-]\d|\s*%|\s+(?:million|thousand|k|m)\b)/i.test(after))
      || (!left && /[\w./-]$/.test(before))
    found.push({ amount: invalid ? "" : decimal(raw), currency: currencies[code] ?? "" })
  }
  return found.length === 1 && found[0]!.amount ? found[0]! : { amount: "", currency: "" }
}

function classify(text: string, amount: string): HistoryModule {
  if (/\?|(?:\b(?:cancelled|canceled|pending|failed|not|never|unpaid|reversed|estimate|maybe|annulee?|impaye|pas|bado|haijalipwa)\b)/.test(text)) return "other"
  if (/\b(?:meeting|meet|appointment|conference|rendez[ -]vous|rdv|reunion|mkutano|kikao)\b/.test(text)) return "calendar"
  if (/\b(?:check[ -]?(?:in|out)|checked (?:in|out)|clock(?:ed)? (?:in|out)|attendance|absent[e]?|arrived (?:at work|at \d+)|shift (?:started|ended)|pointage|arrivee?|present[e]? au travail|(?:nime|ame|tume)fika kazini|hajafika kazini)\b/.test(text)) return "attendance"
  if (/\b(?:please order|order(?:ed)? \d+|ordered|purchase order|supplier order|order from|commande[r]?|agiza|agizo)\b/.test(text)) return "purchasing"
  if (/\b(?:follow[ -]?up|remind|to[ -]?do|task|action item|submit|call|please|rappel|envoyer|appeler|kumbusha|tafadhali)\b/.test(text)) return "task"
  if (/\b(?:cash (?:register|drawer|count|on hand|at close|balance)|(?:closing|counted|opening) cash|till (?:count|balance|close)|solde de caisse|fond[s]? de caisse|fedha taslimu)\b/.test(text)
    || (amount && /\b(?:cash|pos|register|till|caisse|taslimu)\b/.test(text) && !/\b(?:paid|received|payment|spent|paye|recu|depense|malipo|deposit|transferred)\b/.test(text))) return "pos"
  if (/\b(?:expenses?|spent|paid for|taxi fare|fuel cost|depenses?|paye pour|frais de|(?:nime|tume|ame)tumia|gharama)\b/.test(text)
    || (amount && /\b(?:paid|paye)\b.{1,36}\b(?:for|pour)\b(?!\s+(?:invoice|bill|facture)\b)/.test(text))) return "expense"
  if (/\b(?:received|delivered|recu|(?:nime|tume|ame)pokea)\s+\d+\s+(?:bags?|boxes|cartons?|units?|kg|litres?|sacs?|boites?|unites?)\b/.test(text)) return "inventory"
  if (/\b(?:payment|paid|transferred|deposit|cash received|virement|encaisse|paiement|acompte|malipo|(?:nime|tume|ame)lipa)\b/.test(text)
    || (amount && /\b(?:received|recu|paye|(?:nime|tume|ame)pokea)\b/.test(text))) return "payment"
  if (/\b(?:stock|inventory|on hand|remaining|units? left|delivery|livraison|restent?|stoo|imebaki|zimebaki)\b/.test(text)
    || /\b(?:received|delivered|recu|(?:nime|tume|ame)pokea)\s+\d+\s+\p{L}/u.test(text)) return "inventory"
  return "other"
}

function goods(text: string) {
  const candidates = Array.from(text.matchAll(number)).filter(match =>
    !prefix.test(text.slice(0, match.index)) && !suffix.test(text.slice(match.index + match[0].length)))
  if (candidates.length !== 1) return { quantity: "", item: "" }
  const match = candidates[0]!
  const before = text.slice(0, match.index)
  const after = text.slice(match.index + match[0].length)
  if (/[\w#./+-]$/.test(before) || /[-/:%]/.test(after[0] ?? "") ||
    /\b(?:po|ref|sku|order no)\s*[:#]?\s*$/i.test(before)) return { quantity: "", item: "" }
  const quantity = decimal(match[0])
  const product = after.trim().split(/[,;.!?@\n]|\s+(?:from|for|at|worth|left|remaining|in stock|today|tomorrow|demain|leo|kesho|zimebaki|imebaki)\b/i)[0]!
  const labelled = /\b(?:stock|inventory|commande|order)\s*[:=]?\s*([^:;,\n]+?)\s*[:=]\s*$/i.exec(before)
  const item = clip(labelled?.[1] ?? product)
  return { quantity, item: quantity && /^\p{L}/u.test(item) ? item : "" }
}

/** Offline suggestions only. A matching export sender label never proves identity. */
export function extractWhatsApp(row: ArchiveMessage, order: Order, mappings: Mapping[]): Proposal {
  const text = row.text.slice(0, 4000)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/<attached:[^>\r\n]*>/gi, "").replace(/^.*\(file attached\)\s*$/gim, "")
    .replace(/(?:https?:\/\/|wamid\.)\S+/gi, " ").replace(/[^\S\n]+/g, " ").trim()
  const normalized = fold(text)
  const withoutDates = normalized.replace(dates, " ").replace(clocks, " ")
  const funds = money(withoutDates)
  const module = classify(normalized, funds.amount)
  const hasMoney = ["pos", "expense", "payment", "purchasing"].includes(module)
  const hasGoods = module === "inventory" || module === "purchasing"
  const matches = mappings.filter(m => row.sender.trim() && m.sender.trim() === row.sender.trim())
  const mapping = matches.length === 1 ? matches[0] : undefined
  const contactId = parseStrictU64(mapping?.contactId)
  const store = /\b(?:store|branch|magasin|boutique|duka)\s*[:=]\s*([^,;\n]{1,120}?)(?=[,;\n]|\s+(?:cash|caisse|till|pos|stock|amount|total|balance|closing|montant|taslimu)\b|$)/i.exec(text)?.[1]
  const reference = /\b(?:ref(?:erence)?|référence|receipt|invoice|po)\b\s*[:#=-]?\s*([a-z0-9][a-z0-9/-]{0,119})\b/i.exec(text)?.[1]
  const concrete = !["calendar", "task", "other"].includes(module)
  return {
    module, title: clip(text.split("\n")[0]!, 160),
    date: module === "other" ? "" : reportDate(normalized, row.timestamp, order, concrete),
    time: module === "other" ? "" : reportTime(normalized),
    ...(hasMoney ? funds : { amount: "", currency: "" }),
    ...(hasGoods ? goods(text.replace(dates, " ").replace(clocks, " ")) : { quantity: "", item: "" }),
    store: clip(store ?? mapping?.store ?? ""), contactId: contactId ? String(contactId) : "",
    reference: reference && /\d/.test(reference) ? reference : "", notes: "",
  }
}
