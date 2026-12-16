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
  return (
    <div className="space-y-2" data-testid={testId}>
      <h3 className="text-sm font-medium">{title}</h3>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rows yet.</p>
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
          New change order
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onLinkSubcontractor}>
          Link subcontractor cost
        </Button>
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
            {refreshing ? "Refreshing…" : "Refresh forecast"}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onRefreshEvm}>
          Refresh EVM
        </Button>
      </div>

      <MetricTable
        title="Capacity forecast"
        description="Available hours exclude holidays, approved leave and work already logged. Remaining hours also exclude outstanding bookings and pipeline work."
        testId="psa-forecast-table"
        columns={[
          { key: "employeeId", label: "Employee" },
          { key: "period", label: "Dates (UTC)" },
          { key: "availableHours", label: "Available" },
          { key: "allocatedHours", label: "Still booked" },
          { key: "pipelineHours", label: "Pipeline" },
          { key: "forecastRemainingHours", label: "Remaining" },
        ]}
        rows={forecast.map((row) => ({ ...row, period: capacityPeriod(row) }))}
      />

      <MetricTable
        title="Change orders"
        testId="psa-change-orders-table"
        columns={[
          { key: "name", label: "Name" },
          { key: "projectId", label: "Project" },
          { key: "state", label: "State" },
          { key: "budgetDelta", label: "Budget Δ" },
          { key: "revisedBudget", label: "Revised budget" },
        ]}
        rows={changeOrders}
      />

      <MetricTable
        title="Earned value (PV / EV / AC / SPI / CPI)"
        testId="psa-evm-table"
        columns={[
          { key: "projectId", label: "Project" },
          { key: "plannedValue", label: "PV" },
          { key: "earnedValue", label: "EV" },
          { key: "actualCost", label: "AC" },
          { key: "schedulePerformanceIndex", label: "SPI" },
          { key: "costPerformanceIndex", label: "CPI" },
          { key: "percentComplete", label: "% complete" },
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
          { key: "intentType", label: "Type" },
          { key: "status", label: "Status" },
          { key: "projectId", label: "Project" },
          { key: "idempotencyKey", label: "Key" },
          { key: "result", label: "Delivery" },
        ]}
        rows={intents.map((row) => projectIntegrationRow(row, deliveryScope, t))}
      />
    </div>
  )
}
