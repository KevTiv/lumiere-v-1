import type { ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Badge } from "../components/badge"
import { Avatar, AvatarFallback, AvatarImage } from "../components/avatar"
import { Progress } from "../components/progress"
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip"
import { cn } from "./utils"
import { markdownToPlainText } from "./markdown"
import { entryTableStatusDotClass } from "./theme-colors"
import type { BadgeVariant, EntityViewConfig } from "./entity-view-types"
import {
  getRowField,
  formatTimestampLike,
  unwrapEntityValue,
  humanizeEnumValue,
  displayEntityValue,
  statusTone,
} from "./entity-row-values"
export { getRowField, formatTimestampLike } from "./entity-row-values"

export function getEntityRowKey(config: EntityViewConfig): string | undefined {
  const view = config.view
  if (view.mode === "table") return view.rowKey
  if (view.mode === "table-or-board") return view.table.rowKey ?? view.board.rowKey
  if (view.mode === "board") return view.rowKey
  return undefined
}

function formatRelativeTime(date: Date): string {
  const diffSec = Math.round((date.getTime() - Date.now()) / 1000)
  const absSec = Math.abs(diffSec)
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" })

  if (absSec < 60) return rtf.format(Math.round(diffSec), "second")
  if (absSec < 3600) return rtf.format(Math.round(diffSec / 60), "minute")
  if (absSec < 86400) return rtf.format(Math.round(diffSec / 3600), "hour")
  if (absSec < 2592000) return rtf.format(Math.round(diffSec / 86400), "day")
  if (absSec < 31536000) return rtf.format(Math.round(diffSec / 2592000), "month")
  return rtf.format(Math.round(diffSec / 31536000), "year")
}

function statusDotClass(variantKey: string): string {
  return (
    entryTableStatusDotClass[variantKey] ??
    {
      default: "bg-primary",
      secondary: "bg-muted-foreground",
      destructive: "bg-destructive",
      outline: "bg-muted-foreground",
      success: "bg-success",
      warning: "bg-warning",
      info: "bg-info",
    }[variantKey] ??
    "bg-muted-foreground"
  )
}

function avatarInitials(value: string): string {
  return value
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .toUpperCase()
    .slice(0, 2)
}

function isLikelyImageSrc(value: string): boolean {
  return (
    value.startsWith("http://") ||
    value.startsWith("https://") ||
    value.startsWith("/") ||
    value.startsWith("data:")
  )
}

/**
 * The ISO 4217 code in a row's currency field, upper-cased; undefined for anything else (missing,
 * numeric ids, unknown codes) so callers do not fabricate a currency symbol.
 */
export function resolveCurrencyCode(raw: unknown): string | undefined {
  const value = unwrapEntityValue(raw)
  if (typeof value !== "string" || !/^[A-Za-z]{3}$/.test(value.trim())) return undefined
  const code = value.trim().toUpperCase()
  try {
    new Intl.NumberFormat("en-US", { style: "currency", currency: code })
    return code
  } catch {
    return undefined
  }
}

/** Locale used when none is supplied (see `CurrencyFormatProvider`). */
export const DEFAULT_FORMAT_LOCALE = "en-US"

/** An `Intl.NumberFormat` that falls back to the default locale when the tag is not valid. */
function numberFormat(locale: string | undefined, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale ?? DEFAULT_FORMAT_LOCALE, options)
  } catch {
    return new Intl.NumberFormat(DEFAULT_FORMAT_LOCALE, options)
  }
}

let warnedMissingCurrency = false

export const CURRENCY_UNAVAILABLE_LABEL = "currency unavailable"

/**
 * An amount in a currency, grouped and placed the way `locale` writes it, with the currency's own
 * number of decimals (e.g. none for RWF) and the accountant convention for negatives, "(1,200.00)".
 * When `currencyCode` is absent or not a valid ISO 4217 code, renders a plain formatted number
 * with a "currency unavailable" indicator instead of assuming USD.
 */
export function formatCurrencyAmount(
  value: number,
  currencyCode?: string,
  options?: {
    locale?: string
    /** Short form for tiles and axes: "$1.2M". */
    compact?: boolean
    /** Fraction digits used when currency is unavailable (defaults to 2 unless compact). */
    fractionDigits?: number
  },
): string {
  const resolved = resolveCurrencyCode(currencyCode)
  if (!resolved) {
    if (!warnedMissingCurrency && process.env.NODE_ENV === "development") {
      // A missing currency code must never be relabeled as USD; warn once in dev.
      warnedMissingCurrency = true
      console.warn(
        "formatCurrencyAmount: no valid currency code; showing plain number with currency unavailable. Pass the row or company currency.",
      )
    }
    const digits = options?.fractionDigits ?? 2
    const formatted = numberFormat(
      options?.locale,
      options?.compact
        ? { notation: "compact" as const }
        : { minimumFractionDigits: digits, maximumFractionDigits: digits },
    ).format(value)
    return `${formatted} (${CURRENCY_UNAVAILABLE_LABEL})`
  }
  return numberFormat(options?.locale, {
    style: "currency",
    currency: resolved,
    currencySign: "accounting",
    ...(options?.compact ? { notation: "compact" as const } : {}),
  }).format(value)
}

function YesNoBadge({ value }: { value: boolean }) {
  const { t } = useTranslation()
  return (
    <Badge
      variant={value ? "secondary" : "outline"}
      className={value ? "font-normal text-foreground" : "font-normal text-muted-foreground"}
    >
      {value ? t("common.yes", { defaultValue: "Yes" }) : t("common.no", { defaultValue: "No" })}
    </Badge>
  )
}

export function formatEntityFieldValue(
  rawValue: unknown,
  type: string | undefined,
  badgeVariants?: Record<string, string>,
  badgeLabels?: Record<string, string>,
  /** ISO code for `type: "currency"`; renders plain number + "currency unavailable" when absent or invalid. */
  currencyCode?: string,
  /** BCP 47 tag for numbers and amounts (default en-US); dates keep following the browser. */
  locale?: string,
): ReactNode {
  const value = unwrapEntityValue(rawValue)
  if (value === null || value === undefined || value === "") {
    return <span className="text-muted-foreground">—</span>
  }

  switch (type) {
    case "currency":
      return typeof value === "number" ? formatCurrencyAmount(value, currencyCode, { locale }) : String(value)

    case "number":
      return typeof value === "number"
        ? numberFormat(locale).format(value)
        : String(value)

    case "percent":
      return typeof value === "number" ? `${value.toFixed(1)}%` : String(value)

    case "markdown": {
      const text = markdownToPlainText(String(value))
      return <span className="line-clamp-2" title={text}>{text}</span>
    }

    case "date": {
      const d = formatTimestampLike(value)
      return d ? d.toLocaleDateString() : String(value)
    }

    case "datetime": {
      const d = formatTimestampLike(value)
      return d ? d.toLocaleString() : String(value)
    }

    case "relative-date": {
      const d = formatTimestampLike(value)
      if (!d) return String(value)
      const relative = formatRelativeTime(d)
      const full = d.toLocaleString()
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="cursor-default">{relative}</span>
          </TooltipTrigger>
          <TooltipContent>{full}</TooltipContent>
        </Tooltip>
      )
    }

    case "boolean":
      return <YesNoBadge value={Boolean(value)} />

    case "badge": {
      const raw = String(value)
      const variant = (statusTone(raw) ?? badgeVariants?.[raw] ?? "secondary") as BadgeVariant
      const label = badgeLabels?.[raw] ?? humanizeEnumValue(raw)
      return <Badge variant={variant}>{label}</Badge>
    }

    case "status": {
      const raw = String(value)
      const variantKey = statusTone(raw) ?? badgeVariants?.[raw] ?? "secondary"
      const label = badgeLabels?.[raw] ?? humanizeEnumValue(raw)
      return (
        <div className="flex items-center gap-2">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", statusDotClass(variantKey))} />
          <span className="text-sm font-medium">{label}</span>
        </div>
      )
    }

    case "avatar": {
      const raw = String(value)
      const src = isLikelyImageSrc(raw) ? raw : ""
      const name = badgeLabels?.[raw] ?? (src ? "" : raw)
      const initials = name ? avatarInitials(name) : avatarInitials(raw)
      return (
        <Avatar size="sm">
          {src ? <AvatarImage src={src} alt={name || raw} /> : null}
          <AvatarFallback className="bg-primary/20 text-primary">
            {initials || "?"}
          </AvatarFallback>
        </Avatar>
      )
    }

    case "progress": {
      const num = typeof value === "number" ? value : Number(value)
      const percent = Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : 0
      return (
        <div className="flex min-w-24 items-center gap-2">
          <Progress value={percent} className="h-2 min-w-0 flex-1 gap-0" />
          <span className="w-10 text-xs tabular-nums text-muted-foreground">
            {Math.round(percent)}%
          </span>
        </div>
      )
    }

    default:
      return displayEntityValue(value)
  }
}
