import type { LowStockScanResult } from "@lumiere/erp-shared/ai-low-stock-schemas"
import { resolveAiSourceHref } from "@lumiere/erp-shared/ai-source-links"
import { i18n } from "@lumiere/i18n"
import type { ChatMessageSourceRef, ChatSkillTurn } from "@lumiere/ui/lib/ai-chat-types"
import { markdown, readableText } from "./assistant-record-text"

function identityHex(value: string) {
  return value.trim().toLowerCase().replace(/^0x/, "")
}

// Only render protected ERP rows and their canonical record links. A denied
// scan must never look like a successful run with zero matching products.
export function lowStockReply(
  scan: LowStockScanResult,
  turn: ChatSkillTurn,
  scope: { companyId: number; organizationId: number; identity: string },
) {
  const { outcome, skill, correlation } = scan.decision.decision
  const { threshold } = turn.inputs
  if (
    outcome !== "allow" ||
    skill.skillKey !== turn.skillKey ||
    skill.version !== turn.version ||
    correlation.companyId !== scope.companyId ||
    correlation.organizationId !== scope.organizationId ||
    !correlation.actorId ||
    identityHex(correlation.actorId) !== identityHex(scope.identity) ||
    scan.items.length > 100 ||
    scan.items.some(
      (item) =>
        item.companyId !== scope.companyId ||
        item.organizationId !== scope.organizationId ||
        !Number.isSafeInteger(item.productId) ||
        item.productId <= 0 ||
        !Number.isFinite(item.quantityOnHand) ||
        item.quantityOnHand < 0 ||
        item.quantityOnHand > threshold,
    )
  )
    throw new Error(i18n.t("aiChat.deck.stockDenied"))

  const sources: ChatMessageSourceRef[] = []
  const visible = scan.items.slice(0, 10)
  const lines = visible.map((item) => {
    const entity = { entity_type: "product", entity_id: String(item.productId) }
    const label = readableText(item.name) || readableText(item.sku) || `#${item.productId}`
    sources.push({
      ...entity,
      kind: "live",
      trust: "authoritative",
      instruction_trust: "untrusted",
      label,
      href: resolveAiSourceHref(entity),
    })
    return `- **${markdown(label)}** · ${item.quantityOnHand}`
  })
  const summary = i18n.t("aiChat.deck.stockResult", { total: scan.items.length, threshold })
  if (scan.items.length > visible.length) lines.push("", i18n.t("aiChat.deck.stockLimited"))
  return { content: [summary, "", ...lines].join("\n").trim(), sources }
}
