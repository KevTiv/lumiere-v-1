"use client"

import { useId } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import type { ReviewRow } from "./import-review-model"
import type { ShopSaleProductCandidate } from "./module-backfill-record"
import { findProductTerm, productTermKey } from "./product-vocabulary"
import { useProductVocabulary, useVocabularyAdmin } from "./use-product-vocabulary"

type Match = {
  item: ReviewRow
  candidates: ShopSaleProductCandidate[]
  selected?: ShopSaleProductCandidate
  heldForProduct: boolean
}

type Props = {
  matches: Match[]
  organizationId: number
  companyId: number
  actor: string | null | undefined
  disabled: boolean
  onSelect: (item: ReviewRow, choice?: ShopSaleProductCandidate) => void
}

function productChoiceKey({ productId, variantId }: ShopSaleProductCandidate) {
  return variantId == null ? productId : `${productId}:${variantId}`
}

const protectedFields = [
  "internal_reference",
  "sku",
  "barcode",
  "product_id",
  "variant_id",
  "product_variant_id",
  "variant",
  "pack_size",
  "cut",
  "source_unit",
]

// Live wording may annotate one server-suggested whole product. Never reinterpret
// a pinned review, an edited label, an identifier, or the general catalog list.
function eligibleTerm({ item, candidates, heldForProduct, selected }: Match) {
  const [candidate] = candidates
  const { source, values, confirmedFields, state } = item
  if (
    !heldForProduct ||
    candidates.length !== 1 ||
    candidate?.reason !== "similar_wording" ||
    candidate.variantId != null ||
    (selected && selected !== candidate) ||
    source.productVocabulary ||
    (state !== "confirmed" && !confirmedFields?.includes("product_label"))
  )
    return

  const labels = source.fields.filter((field) => field.key === "product_label")
  const term = labels[0]?.sourceValue
  if (!term || labels.length !== 1 || /\p{N}/u.test(term + candidate.name)) return
  const key = productTermKey(term)
  if (
    key !== productTermKey(values.product_label ?? "") ||
    key !== productTermKey(source.proposed.product_label ?? "") ||
    source.fields.some(
      (field) => protectedFields.includes(field.key) && field.sourceValue?.trim(),
    ) ||
    protectedFields.some((field) => values[field]?.trim() || source.proposed[field]?.trim())
  )
    return
  return term
}

export function ShopSaleProductChoices({
  matches,
  organizationId,
  companyId,
  actor,
  disabled,
  onSelect,
}: Props) {
  const { t } = useTranslation()
  const id = useId()
  const admin = useVocabularyAdmin()
  const session = useErpSession()
  const { identity } = session
  const rows = matches.map((match) => ({ ...match, term: eligibleTerm(match) }))
  const scope =
    !disabled &&
    admin &&
    identity &&
    (actor === identity || actor === identity.replace(/^0x/, "").toLowerCase()) &&
    session.organizationId === organizationId &&
    session.activeCompanyReady &&
    session.activeCompanyId === companyId &&
    session.companyIds?.includes(companyId) &&
    rows.some((row) => row.term)
      ? { identity, organizationId, companyId }
      : null
  const query = useProductVocabulary(scope)
  const vocabulary =
    scope && query.isSuccess && !query.isFetching && !query.isPlaceholderData
      ? query.data
      : undefined

  return (
    <div className="grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2">
      {scope && query.isError && <p role="status">{t("productVocabulary.unavailable")}</p>}
      {rows.map(({ item, candidates, selected, term }) => {
        const options = new Map(
          candidates.map((candidate) => [productChoiceKey(candidate), candidate]),
        )
        if (selected) options.set(productChoiceKey(selected), selected)
        const hasSuggestions = [...options.values()].some(
          (candidate) => candidate.reason === "similar_wording",
        )
        const sourceProduct = hasSuggestions
          ? item.source.fields.find((field) => field.key === "product_label")?.sourceValue
          : undefined
        const sourceProductId = `${id}-${item.id}`
        const entry =
          term && vocabulary && vocabulary.revision > 0
            ? findProductTerm(vocabulary.entries, term)
            : undefined
        const candidate = candidates[0]
        const approved =
          entry &&
          candidate &&
          candidate.productId === entry.productId &&
          productTermKey(candidate.name) === productTermKey(entry.label)
            ? candidate
            : undefined
        return (
          <div className="grid min-w-0 gap-1" key={item.id}>
            <label className="grid min-w-0 gap-1">
              {t("moduleRecords.chooseCatalogProduct", { source: item.source.label })}
              <select
                className="w-full rounded border bg-background p-1"
                aria-describedby={sourceProduct ? sourceProductId : undefined}
                value={selected ? productChoiceKey(selected) : ""}
                disabled={disabled}
                onChange={(event) => onSelect(item, options.get(event.currentTarget.value))}
              >
                <option value="">
                  {hasSuggestions
                    ? t("moduleRecords.chooseCatalogMatch")
                    : t("moduleRecords.matchBySource")}
                </option>
                {[...options].map(([key, choice]) => {
                  const product = choice.sku ? `${choice.name} · ${choice.sku}` : choice.name
                  return (
                    <option key={key} value={key}>
                      {choice === approved
                        ? t("moduleRecords.companyCatalogProductWording", {
                            product,
                            revision: vocabulary?.revision,
                          })
                        : choice.reason === "similar_wording"
                          ? t("moduleRecords.similarCatalogProductWording", { product })
                          : product}
                    </option>
                  )
                })}
              </select>
            </label>
            {sourceProduct ? (
              <p
                id={sourceProductId}
                className="whitespace-pre-wrap break-words text-muted-foreground"
              >
                {t("moduleRecords.sourceProduct")}
                {" · "}
                {sourceProduct}
                {approved && (
                  <span className="block">
                    {t("productVocabulary.evidence", {
                      product: approved.productId,
                      revision: vocabulary?.revision,
                    })}
                  </span>
                )}
              </p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
