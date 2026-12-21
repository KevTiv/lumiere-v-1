"use client"

import { useId, type ReactElement } from "react"
import { useOptionalTheme } from "../../components/theme-provider"
import type { ChartConfig } from "../../components/chart"
import { chartColor } from "../../lib/chart-format"

const dashes = [undefined, "8 4", "2 4", "8 3 2 3", "12 4 4 4"] as const
const angles = [0, 45, 90, -45, 0] as const

/** Give the marks and their legend/tooltip keys the same non-color cue. */
export function useSeriesMarks(
  series: readonly { name: string; color?: string; id?: string }[],
  kind: "line" | "fill",
) {
  const enabled = useOptionalTheme()?.colorVisionSupport && series.length > 1
  const prefix = "stripe-" + useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const config: ChartConfig = {}
  const patterns: ReactElement[] = []
  const marks = series.map((item, index) => {
    const { name, color = chartColor(index), id } = item
    const position = index % dashes.length
    const dash = enabled && kind === "line" ? dashes[position] : undefined
    let fill = color
    if (enabled && kind === "fill" && position !== 0) {
      // Names can be translated, duplicated or contain punctuation.
      const patternId = prefix + "-" + index
      fill = "url(#" + patternId + ")"
      patterns.push(
        <pattern key={patternId} id={patternId} patternUnits="userSpaceOnUse" width="6" height="6"
          patternTransform={"rotate(" + angles[position] + ")"}>
          <rect width="6" height="6" fill={color} />
          <rect width="1.5" height="6" fill="hsl(var(--card))" />
        </pattern>,
      )
    }
    function Marker() {
      return (
        <span aria-hidden="true" className="shrink-0">
          {kind === "line" ? (
            <svg width="26" height="12">
              <path d="M0 6h26" stroke={color} strokeWidth="2.5" strokeDasharray={dash} />
            </svg>
          ) : (
            <svg width="14" height="12">
              <rect width="14" height="12" rx="2" fill={fill} />
            </svg>
          )}
        </span>
      )
    }
    config[id ?? name] = { label: name, icon: enabled ? Marker : undefined }
    return { fill, dash, Marker }
  })
  return { config, marks, patterns }
}
