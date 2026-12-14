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

export const DashboardGrid = forwardRef<HTMLDivElement, DashboardGridProps>(
  function DashboardGrid({ sections, testId, widgetTestIdPrefix, isLoading, exportProvenanceByWidget }, ref) {
    return (
      <div ref={ref} className="@container/dashboard min-w-0 space-y-(--group-gap)" data-testid={testId}>
        {sections.map((section) => (
          <section key={section.id} className="space-y-(--section-gap)">
            {section.title && (
              <h2 className="text-sm font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                {section.title}
              </h2>
            )}
            <div className="grid grid-cols-12 gap-(--section-gap)">
              {section.widgets.map((widget) => (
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
        ))}
      </div>
    )
  },
)
