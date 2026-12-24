"use client"

import { Suspense, useRef, useCallback, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { Loader } from '@react-three/drei'
import type { OrbitControls as OrbitControlsType } from 'three-stdlib'
import { useTranslation } from '@lumiere/i18n'
import { CanvasWorkspace } from '../composed/canvas-workspace'
import { Button } from '../components/button'
import { Warehouse3DProvider } from './warehouse-3d-context'
import { WarehouseScene } from './warehouse-scene'
import { WarehouseFloorPlan } from './warehouse-floor-plan'
import { StockSidebar } from './stock-sidebar'
import { StockSearchBar } from './stock-search-bar'
import { ItemDetailsPanel } from './item-details-panel'
import type { Zone, StorageSlot, StockItem } from './types'

interface WarehouseViewerProps {
  className?: string
  zones: Zone[]
  slots: StorageSlot[]
  items: StockItem[]
  warehouseName?: string
  /** Start on the plan when navigating from a known stock location. */
  initialFloorLocationId?: string
  warehouseDimensions?: { width: number; height: number; depth: number }
  lowStockLocationIds?: ReadonlySet<string>
  getLotAction?: (itemId: string) => (() => void) | undefined
  onMoveItem?: (itemId: string) => void
  onUpdateQuantity?: (itemId: string, quantity: number) => void
  onRemoveItem?: (itemId: string) => void
}

export function WarehouseViewer({
  className,
  zones,
  slots,
  items,
  warehouseName,
  initialFloorLocationId,
  warehouseDimensions,
  lowStockLocationIds,
  getLotAction,
  onMoveItem,
  onUpdateQuantity,
  onRemoveItem,
}: WarehouseViewerProps) {
  const { t } = useTranslation()
  const [view, setView] = useState<'3d' | 'floor'>(initialFloorLocationId ? 'floor' : '3d')
  const controlsRef = useRef<OrbitControlsType | null>(null)

  const flyToItem = useCallback(
    (itemId: string) => {
      if (!controlsRef.current) return

      const item = items.find((i) => i.id === itemId)
      if (!item) return

      const slot = slots.find((s) => s.id === item.slotId)
      if (!slot) return

      const controls = controlsRef.current
      const startPos = controls.object.position.clone()
      const startTarget = controls.target.clone()
      const duration = 1000
      const startTime = performance.now()

      const targetX = slot.position.x
      const targetY = slot.position.y + 2
      const targetZ = slot.position.z + 8

      const animate = () => {
        const elapsed = performance.now() - startTime
        const progress = Math.min(elapsed / duration, 1)
        const eased = 1 - Math.pow(1 - progress, 3)

        controls.object.position.set(
          startPos.x + (targetX + 5 - startPos.x) * eased,
          startPos.y + (targetY + 5 - startPos.y) * eased,
          startPos.z + (targetZ - startPos.z) * eased,
        )

        controls.target.set(
          startTarget.x + (slot.position.x - startTarget.x) * eased,
          startTarget.y + (slot.position.y - startTarget.y) * eased,
          startTarget.z + (slot.position.z - startTarget.z) * eased,
        )

        controls.update()

        if (progress < 1) requestAnimationFrame(animate)
      }

      animate()
    },
    [items, slots],
  )

  const handleCameraRef = useCallback((controls: OrbitControlsType | null) => {
    controlsRef.current = controls
  }, [])

  return (
    <Warehouse3DProvider
      zones={zones}
      slots={slots}
      items={items}
      initialSlotId={initialFloorLocationId ? slots.find(slot => slot.locationId === initialFloorLocationId)?.id : undefined}
      onMoveItem={onMoveItem}
      onUpdateQuantity={onUpdateQuantity}
      onRemoveItem={onRemoveItem}
    >
      <CanvasWorkspace
        className={className}
        side="left"
        controlsLabel={t('ui.stock3d.sidebar.controls', { defaultValue: 'Stock controls' })}
        controlsTitle={t('ui.stock3d.sidebar.title')}
        controlsDescription={t('ui.stock3d.sidebar.subtitle')}
        controls={<StockSidebar />}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1" role="group" aria-label={t('ui.stock3d.floorPlan.view')}>
              <Button
                type="button"
                variant={view === '3d' ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={view === '3d'}
                onClick={() => setView('3d')}
              >
                {t('ui.stock3d.floorPlan.threeDimensional')}
              </Button>
              <Button
                type="button"
                variant={view === 'floor' ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={view === 'floor'}
                onClick={() => setView('floor')}
              >
                {t('ui.stock3d.floorPlan.title')}
              </Button>
            </div>
            <StockSearchBar className="min-w-40 max-w-md flex-1" onNavigateToItem={flyToItem} />
          </div>
        }
      >
        {view === 'floor' ? (
          <WarehouseFloorPlan lowStockLocationIds={lowStockLocationIds} />
        ) : (
          <div className="relative min-h-0 flex-1 bg-muted/60 dark:bg-background" data-testid="warehouse-3d-canvas">
            <Canvas
              shadows
              gl={{ antialias: true, alpha: true }}
              dpr={[1, 2]}
              className="bg-transparent"
            >
              <Suspense fallback={null}>
                <WarehouseScene
                  onCameraRef={handleCameraRef}
                  warehouseName={warehouseName}
                  warehouseDimensions={warehouseDimensions}
                />
              </Suspense>
            </Canvas>
            <Loader />
          </div>
        )}

        <ItemDetailsPanel
          className="max-h-[45%] min-w-0 shrink-0 overflow-y-auto overscroll-contain"
          getLotAction={getLotAction}
        />
      </CanvasWorkspace>
    </Warehouse3DProvider>
  )
}

export default WarehouseViewer
