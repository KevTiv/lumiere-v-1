"use client"

import { forwardRef } from "react"
import type { DashboardSection } from "../lib/dashboard-types"
import { gridWidthClasses } from "../lib/dashboard-types"
import { DashboardWidgetRenderer } from "./dashboard-widget-renderer"
import type { ReportExportSourceProvenance } from "../lib/report-export-provenance"

interface DashboardGridProps {
  sections: DashboardSection[]
  testId?: string
  widgetTestIdPrefix?: string
  isLoading?: boolean
  exportProvenanceByWidget?: Record<string, ReportExportSourceProvenance>
}

function normalizeHeading(title?: string): string {
  return (title ?? "").trim().toLowerCase()
}

function isEmptyQuickActionsWidget(widget: DashboardSection["widgets"][number]): boolean {
  return widget.type === "quick-actions" && widget.data.actions.length === 0
}

export const DashboardGrid = forwardRef<HTMLDivElement, DashboardGridProps>(
  function DashboardGrid({ sections, testId, widgetTestIdPrefix, isLoading, exportProvenanceByWidget }, ref) {
    return (
      <div ref={ref} className="@container/dashboard min-w-0 space-y-(--group-gap)" data-testid={testId}>
        {sections.map((section) => {
          const visibleWidgets = section.widgets.filter((widget) => !isEmptyQuickActionsWidget(widget))
          if (visibleWidgets.length === 0) return null

          const normalizedSectionTitle = normalizeHeading(section.title)
          const singleWidgetRepeatsTitle =
            visibleWidgets.length === 1 &&
            normalizedSectionTitle !== "" &&
            normalizeHeading(visibleWidgets[0]?.title) === normalizedSectionTitle

          const showSectionTitle = Boolean(section.title) && !section.hideTitle && !singleWidgetRepeatsTitle

          return (
            <section key={section.id} className="space-y-(--section-gap)">
              {showSectionTitle && (
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  {section.title}
                </h2>
              )}
              <div className="grid grid-cols-12 gap-(--section-gap)">
                {visibleWidgets.map((widget) => (
                  <DashboardWidgetRenderer
                    key={widget.id}
                    widget={widget}
                    widthClass={gridWidthClasses[widget.width]}
                    isLoading={isLoading}
                    testId={widgetTestIdPrefix ? `${widgetTestIdPrefix}-${widget.id}` : undefined}
                    exportProvenance={exportProvenanceByWidget?.[widget.id]}
                  />
                ))}
              </div>
            </section>
          )
        })}
      </div>
    )
  },
)
