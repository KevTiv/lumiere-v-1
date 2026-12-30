"use client"

import { useState } from "react"
import { NewTabLink } from "../../../components/new-tab-link"
import { useTranslation } from "@lumiere/i18n"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { useCurrencyFormat, useRBAC } from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { mergeModuleStates, moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { availabilitySourceState, useAvailabilitySource } from "./use-availability-source"
import { supplierOptions, transferOptions } from "./supply-options-model"
import { StockDraftReview, type SupplyScenario } from "./stock-draft-review"

function SourceStatus({ state }: { state: ModuleDataState }) {
  return state.status === "loading" ? (
    <Skeleton className="h-10 w-full" />
  ) : (
    <ModuleDataNotice state={state} />
  )
}

function Arrival({ day, due }: { day: string; due: string }) {
  const { t } = useTranslation()
  return (
    <span className={day > due ? "font-medium text-destructive" : "text-muted-foreground"}>
      {day > due
        ? t("operationalWorkspaces.supply.late", { defaultValue: "After deadline · {{day}}", day })
        : t("operationalWorkspaces.supply.expected", { defaultValue: "Estimated {{day}}", day })}
    </span>
  )
}

function TransferSources(request: SupplyScenario) {
  const { input } = request
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const warehouses = useAvailabilitySource("warehouses", input)
  const locations = useAvailabilitySource("stock-locations", input)
  const rules = useAvailabilitySource("replenishment-rules", input)
  const state = availabilitySourceState([warehouses, locations, rules])
  if (state.status !== "ready" || !warehouses.data || !locations.data || !rules.data)
    return <SourceStatus state={state} />
  const options = transferOptions(request, {
    warehouses: warehouses.data.rows,
    locations: locations.data.rows,
    rules: rules.data.rows,
  })
  const qty = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
  return (
    <div className="space-y-1">
      <h4 className="font-semibold">
        {t("operationalWorkspaces.supply.transfer", { defaultValue: "Internal transfer" })}
      </h4>
      {options.length === 0 && (
        <p className="text-muted-foreground">
          {t("operationalWorkspaces.supply.noTransfer", {
            defaultValue: "No verified surplus on a configured route.",
          })}
        </p>
      )}
      {options.map((option) => (
        <details className="rounded-(--panel-radius) border px-3" key={option.locationId}>
          <summary className="cursor-pointer py-2">
            <span className="font-medium">
              {option.name} · {qty.format(option.quantity)}
            </span>
            {" · "}
            <Arrival day={option.arrival} due={input.dueDate} />
          </summary>
          <div className="space-y-1 pb-2">
            <p>
              {t("operationalWorkspaces.supply.reserves", {
                defaultValue: "Eligible {{available}} · Committed {{committed}} · Keep {{minimum}}",
                available: qty.format(option.available),
                committed: qty.format(option.committed),
                minimum: qty.format(option.minimum),
              })}
            </p>
            {option.remaining > 0 && (
              <p>
                {t("operationalWorkspaces.supply.remaining", {
                  defaultValue: "Still needed after transfer · {{quantity}}",
                  quantity: qty.format(option.remaining),
                })}
              </p>
            )}
            <NewTabLink
              href={
                moduleTabHref("warehouse", "stock", {
                  warehouseLocationId: option.locationId,
                  productId: input.productId,
                }) +
                "&companyId=" +
                input.companyId
              }
            >
              {t("operationalWorkspaces.supply.inspect", { defaultValue: "Review source stock" })}
            </NewTabLink>
            <StockDraftReview scenario={request} option={option} />
          </div>
        </details>
      ))}
    </div>
  )
}

function VendorSources(request: SupplyScenario) {
  const { input } = request
  const { t } = useTranslation()
  const { money, locale } = useCurrencyFormat()
  const products = useAvailabilitySource("products", input)
  const contacts = useAvailabilitySource("contacts", input)
  const suppliers = useAvailabilitySource("product-supplier-infos", input)
  const currencies = useCurrencies()
  const state = mergeModuleStates([
    availabilitySourceState([products, contacts, suppliers]),
    moduleQueryState(currencies),
  ])
  if (state.status !== "ready" || !products.data || !contacts.data || !suppliers.data)
    return <SourceStatus state={state} />
  const options = supplierOptions(request, {
    products: products.data.rows,
    contacts: contacts.data.rows,
    suppliers: suppliers.data.rows,
    currencies: currencies.data ?? [],
  })
  const qty = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
  return (
    <div className="space-y-1">
      <h4 className="font-semibold">
        {t("operationalWorkspaces.supply.vendor", { defaultValue: "Supplier offers" })}
      </h4>
      {options.length === 0 && (
        <p className="text-muted-foreground">
          {t("operationalWorkspaces.supply.noVendor", {
            defaultValue: "No verified offer in the stock unit for this order date.",
          })}
        </p>
      )}
      {options.map((option) => (
        <details key={option.offerId} className="rounded-(--panel-radius) border px-3">
          <summary className="cursor-pointer py-2">
            <span className="font-medium">
              {option.vendor} · {money(option.total, option.currency)}
            </span>
            {" · "}
            <Arrival day={option.arrival} due={input.dueDate} />
          </summary>
          <div className="space-y-1 pb-2">
            <p>
              {qty.format(option.quantity)} × {money(option.price, option.currency)} ·{" "}
              {t("operationalWorkspaces.supply.minimum", {
                defaultValue: "Minimum {{quantity}}",
                quantity: qty.format(option.minimum),
              })}
            </p>
            <p className="text-muted-foreground">
              {t("operationalWorkspaces.supply.offer", {
                defaultValue: "Offer #{{id}} · Freight excluded",
                id: option.offerId,
              })}{" "}
              {option.from || option.until
                ? "(" + (option.from ?? "…") + " – " + (option.until ?? "…") + ")"
                : null}
            </p>
            <NewTabLink
              href={
                moduleTabHref("purchasing", "vendors", { id: option.vendorId }) +
                "&companyId=" +
                input.companyId
              }
            >
              {t("operationalWorkspaces.supply.reviewVendor", { defaultValue: "Review vendor" })}
            </NewTabLink>
            <StockDraftReview scenario={request} option={option} />
          </div>
        </details>
      ))}
    </div>
  )
}

/** Comparing or changing dates never invokes replenishment. Only a reviewed option can be saved. */
export function SupplyOptions(request: SupplyScenario) {
  const [expanded, setExpanded] = useState(false)
  const { t } = useTranslation()
  const { permissionsReady, checkPermission } = useRBAC()
  const canRead = (resource: string) => permissionsReady && checkPermission(resource, "read").allowed
  const transfer = canRead("replenishment_rule") && canRead("warehouse") && canRead("stock_location")
  const buy = canRead("module:purchasing") && canRead("product_supplier_info") && canRead("contact")
  if (!(request.shortfall > 0) || (!buy && !transfer)) return null
  return (
    <div className="min-w-0 space-y-2 break-words text-sm" data-testid="supply-options">
      <Button
        size="sm"
        type="button"
        variant="outline"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {t("operationalWorkspaces.supply.compare", { defaultValue: "Compare sources" })}
      </Button>
      {expanded && (
        <>
          <p className="text-muted-foreground">{t("operationalWorkspaces.reviewDraft.estimate")}</p>
          {transfer && <TransferSources {...request} />}
          {buy && <VendorSources {...request} />}
        </>
      )}
    </div>
  )
}
