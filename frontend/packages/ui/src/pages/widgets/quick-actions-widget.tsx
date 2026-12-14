"use client"

import { cn } from "@/lib/utils"
import { widgetAccentTileClass, type WidgetAccentKey } from "@/lib/theme-colors"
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
  Activity,
  type LucideIcon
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
  gauge: Activity,
}

export function QuickActionsWidget({ data }: { data: QuickActionsData }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {data.actions.map((action) => {
        const IconComponent = iconMap[action.icon] || Plus
        const accentKey: WidgetAccentKey =
          action.color && action.color in widgetAccentTileClass ? action.color : "blue"
        const colors = widgetAccentTileClass[accentKey]

        return (
          <button
            type="button"
            key={action.id}
            onClick={action.onClick}
            data-testid={`quick-action-${action.id}`}
            className={cn(
              "ui-surface group inline-flex h-9 pointer-coarse:min-h-11 items-center gap-2 rounded-md border border-ctl-border bg-card px-3 text-[13px] font-medium text-foreground",
              "transition-[background-color,border-color] duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            <IconComponent className={cn("size-4 shrink-0", colors.icon)} aria-hidden="true" />
            <span className="whitespace-nowrap">{action.label}</span>
          </button>
        )
      })}
    </div>
  )
}
