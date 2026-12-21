"use client"

import { useId } from "react"
import { Button } from "../../components/button"
import type { WidgetAccentKey } from "../../lib/theme-colors"
import { cn } from "../../lib/utils"
import { workspaceStyles } from "../../lib/workspace-styles"
import {
  Plus,
  FileText,
  Users,
  Package,
  TrendingUp,
  Settings,
  Download,
  Upload,
  RefreshCw,
  Bell,
  Calendar,
  LayoutTemplate,
  LayoutDashboard,
  PanelsTopLeft,
  Eye,
  Activity,
  type LucideIcon,
} from "lucide-react"

export interface QuickActionsData {
  actions: QuickAction[]
  columns?: 2 | 3 | 4 | 6
}

export interface QuickAction {
  id: string
  label: string
  icon: string
  color?: WidgetAccentKey
  onClick?: () => void
}

const iconMap: Record<string, LucideIcon> = {
  plus: Plus,
  file: FileText,
  users: Users,
  package: Package,
  trending: TrendingUp,
  settings: Settings,
  download: Download,
  upload: Upload,
  refresh: RefreshCw,
  bell: Bell,
  calendar: Calendar,
  template: LayoutTemplate,
  layout: LayoutDashboard,
  widget: PanelsTopLeft,
  eye: Eye,
  gauge: Activity,
}

export function QuickActionsWidget({ data, title }: { data: QuickActionsData; title?: string }) {
  const titleId = useId()
  if (!data.actions.length) return null

  return (
    <div className="@container/quick-actions min-w-0">
      <div
        role="group"
        aria-labelledby={title ? titleId : undefined}
        className="flex min-w-0 flex-col gap-2 @min-[43rem]/quick-actions:flex-row @min-[43rem]/quick-actions:gap-4"
      >
        {title && (
          <h3
            id={titleId}
            className="flex items-center text-[13px] font-semibold text-muted-foreground [overflow-wrap:anywhere] @min-[43rem]/quick-actions:min-h-(--control-height) @min-[43rem]/quick-actions:max-w-1/3 @min-[43rem]/quick-actions:self-start @min-[43rem]/quick-actions:pointer-coarse:min-h-11"
          >
            {title}
          </h3>
        )}
        <div
          className={cn(
            workspaceStyles.actions,
            "grid items-stretch @min-[32rem]/quick-actions:flex @min-[43rem]/quick-actions:flex-1",
            data.actions.length > 1 && "@min-[17rem]/quick-actions:grid-cols-2"
          )}
        >
          {data.actions.map((action) => {
            const Icon = iconMap[action.icon] ?? Plus
            return (
              <Button
                key={action.id}
                type="button"
                variant="outline"
                onClick={action.onClick}
                data-testid={`quick-action-${action.id}`}
                className="min-h-(--control-height) min-w-0 justify-start gap-2 px-2.5 text-start text-[13px] leading-[1.125rem]"
              >
                <Icon aria-hidden="true" className="size-4 text-primary" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{action.label}</span>
              </Button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
