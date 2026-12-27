"use client"

import { useState, type Key, type ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ChevronDown, ChevronUp } from "lucide-react"
import { Button } from "./button"
import { cn } from "../lib/utils"

export interface ShowMoreListProps<T> {
  items: readonly T[]
  renderItem: (item: T, index: number) => ReactNode
  itemKey?: (item: T, index: number) => Key
  /** Number of items shown initially before capping with "Show more". Defaults to 5. */
  initialCount?: number
  /** Number of additional items revealed per click. Defaults to 10. */
  step?: number
  /** Optional custom label for the expand button. */
  moreLabel?: (remaining: number) => string
  /** Optional custom label for collapsing back to initialCount. */
  lessLabel?: string
  /** Show a "Show less" button once expanded past initialCount. Defaults to false. */
  allowCollapse?: boolean
  /** List container tag. Defaults to "ul". */
  as?: "ul" | "ol" | "div"
  className?: string
  listClassName?: string
  "aria-label"?: string
  "data-testid"?: string
}

/**
 * Summary-first list wrapper that caps long inline lists with a "Show more" control.
 */
export function ShowMoreList<T>({
  items,
  renderItem,
  itemKey,
  initialCount = 5,
  step = 10,
  moreLabel,
  lessLabel,
  allowCollapse = false,
  as = "ul",
  className,
  listClassName,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: ShowMoreListProps<T>) {
  const { t } = useTranslation()
  const safeInitial = Math.max(1, initialCount)
  const safeStep = Math.max(1, step)
  const [visibleCount, setVisibleCount] = useState(safeInitial)

  if (items.length === 0) return null

  const effectiveVisible = Math.min(items.length, Math.max(safeInitial, visibleCount))
  const remaining = items.length - effectiveVisible
  const isExpanded = effectiveVisible > safeInitial
  const ListTag = as

  return (
    <div className={cn("min-w-0 space-y-2", className)} data-testid={testId}>
      <ListTag className={cn("min-w-0", listClassName)} aria-label={ariaLabel}>
        {items.slice(0, effectiveVisible).map((item, index) => {
          const content = renderItem(item, index)
          if (as === "div") {
            return (
              <div key={itemKey ? itemKey(item, index) : index} className="min-w-0">
                {content}
              </div>
            )
          }
          return (
            <li key={itemKey ? itemKey(item, index) : index} className="min-w-0">
              {content}
            </li>
          )
        })}
      </ListTag>
      {remaining > 0 || (allowCollapse && isExpanded) ? (
        <div className="flex items-center gap-2">
          {remaining > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setVisibleCount((count) => Math.min(items.length, Math.max(safeInitial, count) + safeStep))}
              data-testid={testId ? `${testId}-show-more` : "show-more-button"}
              className="text-muted-foreground hover:text-foreground"
            >
              <ChevronDown className="size-3.5" aria-hidden="true" />
              {moreLabel
                ? moreLabel(remaining)
                : t("common.showMoreRemaining", {
                    count: remaining,
                    defaultValue: `Show more (${remaining} remaining)`,
                  })}
            </Button>
          ) : null}
          {allowCollapse && isExpanded ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setVisibleCount(safeInitial)}
              data-testid={testId ? `${testId}-show-less` : "show-less-button"}
              className="text-muted-foreground hover:text-foreground"
            >
              <ChevronUp className="size-3.5" aria-hidden="true" />
              {lessLabel ?? t("common.showLess", { defaultValue: "Show less" })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
