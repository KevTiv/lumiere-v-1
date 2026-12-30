import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Input } from "@lumiere/ui/components/input"
import { Button } from "@lumiere/ui/components/button"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import type { FarmMetrics } from "./farm-batch-model"
import { farmMarginEstimate } from "./farm-age-comparison"

export function FarmScenario({ locale, metrics }: { locale: string; metrics: FarmMetrics }) {
  const { t } = useTranslation()
  const output = metrics.processingSellableOutputKg
  const cost = metrics.costPerSellableKg
  const currency = cost.status === "available" ? cost.value.currency : undefined
  const defaults = {
    kg: output.status === "available" ? String(output.value) : "",
    price: "",
    cost:
      cost.status === "available"
        ? String(cost.value.amountMinorPerKg / 10 ** cost.value.minorUnitDigits)
        : "",
  }
  const [values, setValues] = useState(defaults)
  const estimate = farmMarginEstimate(values.kg, values.price, values.cost)
  const format = new Intl.NumberFormat(
    locale,
    currency ? { style: "currency", currency } : { maximumFractionDigits: 3 },
  )
  const fields = [
    ["kg", t("operationalWorkspaces.p1.output", { defaultValue: "Sellable output (kg)" })],
    ["price", t("operationalWorkspaces.p1.pricePerKg", { defaultValue: "Price per kg" })],
    ["cost", t("operationalWorkspaces.p1.costPerKg", { defaultValue: "Cost per kg" })],
  ] as const
  return (
    <details className={`${workspaceStyles.surface} space-y-3 p-(--panel-padding) text-sm`}>
      <summary className="cursor-pointer font-medium pointer-coarse:min-h-11">
        {t("operationalWorkspaces.p1.scenario", {
          defaultValue: "Estimate margin at a different price or output",
        })}
      </summary>
      <p className={workspaceStyles.sectionDescription}>
        {t("operationalWorkspaces.p1.scenarioBasis", {
          defaultValue:
            "Preview only. Use one currency for both prices. Unit cost stays constant as output changes.",
        })}{" "}
        {currency}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {fields.map(([name, label]) => (
          <label key={name} className="min-w-0 space-y-1">
            {label}
            <Input
              type="number"
              step="any"
              min={0}
              inputMode="decimal"
              value={values[name]}
              onChange={(event) => setValues({ ...values, [name]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <output className="tabular-nums" aria-live="polite">
          {estimate
            ? t("operationalWorkspaces.p1.estimatedMargin", {
                defaultValue: "Projected revenue {{revenue}} · Projected margin {{margin}}",
                revenue: format.format(estimate.revenue),
                margin: format.format(estimate.margin),
              })
            : t("operationalWorkspaces.p1.enterScenario", {
                defaultValue: "Enter positive output, price and cost to compare.",
              })}
        </output>
        <Button type="button" size="sm" variant="outline" onClick={() => setValues(defaults)}>
          {t("operationalWorkspaces.p1.reset", { defaultValue: "Reset" })}
        </Button>
      </div>
    </details>
  )
}
