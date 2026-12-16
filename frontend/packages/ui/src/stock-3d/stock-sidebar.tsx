"use client"

import { useTranslation } from '@lumiere/i18n'
import { cn } from '../lib/utils'
import { Badge } from '../components/badge'
import { Button } from '../components/button'
import { Separator } from '../components/separator'
import { Package, AlertTriangle, Grid3X3, ChevronRight } from 'lucide-react'
import { useWarehouse3DContext } from './warehouse-3d-context'
import { stockCategoryColor, isLowStockItem, type StockCategory, type ZoneType } from './types'

export function StockSidebar() {
  const { t } = useTranslation()
  const { items, slots, viewMode, filterCategory, setViewMode, setFilterCategory, zoneStats } =
    useWarehouse3DContext()
  const categoryLabels: Record<StockCategory, string> = {
    electronics: t('ui.stock3d.categories.electronics'),
    clothing: t('ui.stock3d.categories.clothing'),
    food: t('ui.stock3d.categories.food'),
    furniture: t('ui.stock3d.categories.furniture'),
    tools: t('ui.stock3d.categories.tools'),
    packaging: t('ui.stock3d.categories.packaging'),
    'raw-materials': t('ui.stock3d.categories.rawMaterials'),
    'finished-goods': t('ui.stock3d.categories.finishedGoods'),
  }
  const zoneTypeLabels: Record<ZoneType, string> = {
    rack: t('ui.stock3d.zoneTypes.rack'),
    shelf: t('ui.stock3d.zoneTypes.shelf'),
    floor: t('ui.stock3d.zoneTypes.floor'),
    'cold-storage': t('ui.stock3d.zoneTypes.coldStorage'),
    bin: t('ui.stock3d.zoneTypes.bin'),
  }

  const totalItems = items.length
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0)
  const lowStockItems = items.filter(isLowStockItem)
  const emptySlots = slots.filter((s) => !s.occupied)
  const utilizationPercent =
    slots.length > 0 ? Math.round(((slots.length - emptySlots.length) / slots.length) * 100) : 0

  const categories = new Map<string, number>()
  for (const { category } of items) categories.set(category, (categories.get(category) ?? 0) + 1)
  const categoryStats = [...categories].sort((a, b) => b[1] - a[1])
  const categoryLabel = (category: string) =>
    (Object.hasOwn(categoryLabels, category) ? categoryLabels[category] : category)
    || t('ui.stock3d.categories.unavailable', { defaultValue: 'Category unavailable' })

  return (
    <div className="space-y-6">
      {/* Stats */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="mb-1 flex items-center gap-2 text-muted-foreground">
            <Package className="h-4 w-4" />
            <span className="text-xs">{t('ui.stock3d.sidebar.totalItems')}</span>
          </div>
          <p className="text-2xl font-bold tabular-nums text-foreground">{totalItems}</p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {t('ui.stock3d.sidebar.units', { count: totalQuantity })}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <div className="mb-1 flex items-center gap-2 text-muted-foreground">
            <Grid3X3 className="h-4 w-4" />
            <span className="text-xs">{t('ui.stock3d.sidebar.utilization')}</span>
          </div>
          <p className="text-2xl font-bold tabular-nums text-foreground">{utilizationPercent}%</p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {t('ui.stock3d.sidebar.emptySlots', { count: emptySlots.length })}
          </p>
        </div>
      </div>

      {/* Low stock alert */}
      {lowStockItems.length > 0 && (
        <div className="rounded-lg border border-destructive/25 bg-destructive/10 p-3">
          <div className="mb-2 flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4" />
            <span className="text-sm font-medium">{t('ui.stock3d.sidebar.lowStockAlert')}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('ui.stock3d.sidebar.belowMinimum', { count: lowStockItems.length })}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="mt-2 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setViewMode('low-stock')}
          >
            {t('ui.stock3d.sidebar.viewLowStock')} <ChevronRight className="ml-1 h-3 w-3" />
          </Button>
        </div>
      )}

      <Separator className="bg-divider" />

      {/* View mode */}
      <div>
        <h3 className="text-sm font-medium text-foreground mb-3">{t('ui.stock3d.sidebar.viewMode')}</h3>
        <div className="space-y-1">
          {(
            [
              { mode: 'all', label: t('ui.stock3d.sidebar.viewModes.all'), icon: Package },
              { mode: 'low-stock', label: t('ui.stock3d.sidebar.viewModes.lowStock'), icon: AlertTriangle },
              { mode: 'empty-slots', label: t('ui.stock3d.sidebar.viewModes.emptySlots'), icon: Grid3X3 },
            ] as const
          ).map(({ mode, label, icon: Icon }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={viewMode === mode}
              onClick={() => {
                setViewMode(mode)
                setFilterCategory(null)
              }}
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-md px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                viewMode === mode
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <Separator className="bg-divider" />

      {/* Categories */}
      <div>
        <h3 className="text-sm font-medium text-foreground mb-3">{t('ui.stock3d.sidebar.categories')}</h3>
        <div className="space-y-1">
          {categoryStats.map(([category, count]) => (
            <button
              key={category}
              type="button"
              aria-pressed={viewMode === 'category' && filterCategory === category}
              onClick={() => {
                setViewMode('category')
                setFilterCategory(
                  filterCategory === category ? null : category,
                )
              }}
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-md px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                viewMode === 'category' && filterCategory === category
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <div
                className="h-3 w-3 shrink-0 rounded-sm"
                style={{ backgroundColor: stockCategoryColor(category as StockCategory) }}
              />
              <span className="flex-1 truncate text-left">
                {categoryLabel(category)}
              </span>
              <Badge variant="secondary" className="h-5 tabular-nums text-[11px]">
                {count}
              </Badge>
            </button>
          ))}
        </div>
      </div>

      <Separator className="bg-divider" />

      {/* Zones */}
      <div>
        <h3 className="text-sm font-medium text-foreground mb-3">{t('ui.stock3d.sidebar.zones')}</h3>
        <div className="space-y-2">
          {zoneStats.map(({ zone, totalSlots, occupiedSlots, utilizationPercent: pct }) => (
            <div key={zone.id} className="rounded-lg border border-border bg-card p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 text-sm font-medium text-foreground">{zone.name}</span>
                <Badge variant="outline" className="text-[11px]">
                  {zoneTypeLabels[zone.type]}
                </Badge>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">
                  {occupiedSlots}/{totalSlots}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <Separator className="bg-divider" />

      {/* Color legend */}
      <div>
        <h3 className="text-sm font-medium text-foreground mb-3">{t('ui.stock3d.sidebar.colorLegend')}</h3>
        <div className="grid grid-cols-2 gap-2">
          {categoryStats.map(([category]) => (
            <div key={category} className="flex items-center gap-2">
              <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: stockCategoryColor(category) }} />
              <span className="text-xs text-muted-foreground truncate">
                {categoryLabel(category)}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <div className="w-3 h-3 rounded-sm bg-destructive" />
          <span className="text-xs text-muted-foreground">{t('ui.stock3d.lowStock')}</span>
        </div>
      </div>
    </div>
  )
}
