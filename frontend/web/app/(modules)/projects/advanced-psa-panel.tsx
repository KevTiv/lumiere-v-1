"use client"
import { useTranslation } from "@lumiere/i18n"
import type { DeliveryScope } from "@lumiere/query-hooks/hooks/project-delivery"
import { Button } from "@lumiere/ui/components/button"
import { Table, TableBody } from "@lumiere/ui/components/table"

import { capacityPeriod } from "./capacity-view"
import { projectIntegrationRow } from "./project-integration-intent"

type Row = Record<string, unknown>

function MetricTable({
  title,
  description,
  testId,
  columns,
  rows,
}: {
  title: string
  description?: string
  testId: string
  columns: { key: string; label: string }[]
  rows: Row[]
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2" data-testid={testId}>
      <h3 className="text-sm font-medium">{title}</h3>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("projects.advancedPsaPanel.noRowsYet")}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table className="w-full text-left text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                {columns.map((c) => (
                  <th key={c.key} className="px-3 py-2 font-medium">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <TableBody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b last:border-0">
                  {columns.map((c) => (
                    <td key={c.key} className="px-3 py-2">
                      {String(row[c.key] ?? "—")}
                    </td>
                  ))}
                </tr>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}

/** Wave E surfaces: forecast, change orders, EVM, integration intents. */
export function AdvancedPsaPanel({
  forecast,
  changeOrders,
  earnedValue,
  intents,
  onNewChangeOrder,
  onLinkSubcontractor,
  onNewIntent,
  onQueueDelivery,
  deliveryScope,
  onRefreshForecast,
  refreshing,
  onRefreshEvm,
}: {
  forecast: Row[]
  changeOrders: Row[]
  earnedValue: Row[]
  intents: Row[]
  onNewChangeOrder: () => void
  onLinkSubcontractor: () => void
  onNewIntent: () => void
  onQueueDelivery?: () => void
  deliveryScope?: DeliveryScope
  onRefreshForecast?: () => void
  refreshing?: boolean
  onRefreshEvm: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-8 p-1" data-testid="advanced-psa-panel">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onNewChangeOrder}>
          {t("projects.advancedPsaPanel.newChangeOrder")}{" "}</Button>
        <Button type="button" size="sm" variant="outline" onClick={onLinkSubcontractor}>
          {t("projects.advancedPsaPanel.linkSubcontractorCost")}{" "}</Button>
        <Button type="button" size="sm" variant="outline" onClick={onNewIntent}>
          Save integration request
        </Button>
        {onQueueDelivery && (
          <Button type="button" size="sm" variant="outline" onClick={onQueueDelivery}>
            {t("projects.delivery.action", { defaultValue: "Queue delivery" })}
          </Button>
        )}
        {onRefreshForecast && (
          <Button type="button" size="sm" variant="ghost" disabled={refreshing} onClick={onRefreshForecast}>
            {refreshing ? "Refreshing…" : t("projects.advancedPsaPanel.refreshForecast")}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onRefreshEvm}>
          {t("projects.advancedPsaPanel.refreshEVM")}{" "}</Button>
      </div>

      <MetricTable
        title={t("projects.advancedPsaPanel.capacityForecast")}
        description="Available hours exclude holidays, approved leave and work already logged. Remaining hours also exclude outstanding bookings and pipeline work."
        testId="psa-forecast-table"
        columns={[
          { key: "employeeId", label: t("projects.resourceAllocation.columns.employee") },
          { key: "period", label: "Dates (UTC)" },
          { key: "availableHours", label: t("inventory.stockOnHand.columns.availableQuantity") },
          { key: "allocatedHours", label: "Still booked" },
          { key: "pipelineHours", label: t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmPipeline.title") },
          { key: "forecastRemainingHours", label: t("accounting.amortization.colRemaining") },
        ]}
        rows={forecast.map((row) => ({ ...row, period: capacityPeriod(row) }))}
      />

      <MetricTable
        title={t("projects.advancedPsaPanel.changeOrders")}
        testId="psa-change-orders-table"
        columns={[
          { key: "name", label: t("demo.tables.customers.columns.name") },
          { key: "projectId", label: t("projects.projects.columns.name") },
          { key: "state", label: t("moduleInsights.state") },
          { key: "budgetDelta", label: t("projects.advancedPsaPanel.budget") },
          { key: "revisedBudget", label: t("projects.advancedPsaPanel.revisedBudget") },
        ]}
        rows={changeOrders}
      />

      <MetricTable
        title={t("projects.advancedPsaPanel.earnedValuePVEVACSPICPI")}
        testId="psa-evm-table"
        columns={[
          { key: "projectId", label: t("projects.projects.columns.name") },
          { key: "plannedValue", label: t("projects.advancedPsaPanel.pV") },
          { key: "earnedValue", label: t("projects.advancedPsaPanel.eV") },
          { key: "actualCost", label: t("projects.advancedPsaPanel.aC") },
          { key: "schedulePerformanceIndex", label: t("projects.advancedPsaPanel.sPI") },
          { key: "costPerformanceIndex", label: t("projects.advancedPsaPanel.cPI") },
          { key: "percentComplete", label: t("projects.advancedPsaPanel.complete") },
        ]}
        rows={earnedValue}
      />

      <MetricTable
        title="Integration requests"
        description={t("projects.delivery.overview", {
          defaultValue: "Saving a request does not send data. Queue a new delivery to authorize sending. Check earlier requests with the provider before resubmitting.",
        })}
        testId="psa-intents-table"
        columns={[
          { key: "intentType", label: t("accounting.accounts.type") },
          { key: "status", label: t("projects.projects.columns.lastUpdateStatus") },
          { key: "projectId", label: t("projects.projects.columns.name") },
          { key: "idempotencyKey", label: t("workflows.workflows.columns.key") },
          { key: "result", label: "Delivery" },
        ]}
        rows={intents.map((row) => projectIntegrationRow(row, deliveryScope, t))}
      />
    </div>
  )
}
