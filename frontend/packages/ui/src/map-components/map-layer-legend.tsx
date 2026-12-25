"use client"

import { Button } from "../components/button"
import { cn } from "@lumiere/ui/lib/utils"
import type { MapLayerConfig } from "@/lib/map-types"

interface MapLayerLegendProps {
  layers: MapLayerConfig[]
  visibleLayers: Set<string>
  onToggle: (layerId: string) => void
  className?: string
}

export function MapLayerLegend({ layers, visibleLayers, onToggle, className }: MapLayerLegendProps) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {layers.map((layer) => {
        const active = visibleLayers.has(layer.id)
        return (
          <Button
            key={layer.id}
            type="button"
            variant="outline"
            size="xs"
            aria-pressed={active}
            data-testid={`map-layer-${layer.id}`}
            onClick={() => onToggle(layer.id)}
            className={cn(
              "h-7 gap-1.5 rounded-full px-2.5 text-xs font-medium",
              active
                ? "text-foreground shadow-xs"
                : "border-border bg-card text-muted-foreground opacity-65 hover:opacity-90"
            )}
            style={
              active
                ? {
                    borderColor: layer.color,
                    backgroundColor: `color-mix(in srgb, ${layer.color} 14%, transparent)`,
                  }
                : undefined
            }
          >
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: layer.color, opacity: active ? 1 : 0.7 }}
            />
            {layer.label}
          </Button>
        )
      })}
    </div>
  )
}
