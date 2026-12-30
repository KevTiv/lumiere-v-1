"use client"

import { createContext, useContext, useMemo, type ReactNode } from "react"

import { formatCurrencyAmount, resolveCurrencyCode } from "./entity-row-utils"
import { unwrapEntityValue } from "./entity-row-values"

interface CurrencyFormatContextValue {
  locale?: string
  defaultCode?: string
  codesById?: ReadonlyMap<string, string>
  rowCurrencyKey?: string
}

const CurrencyFormatContext = createContext<CurrencyFormatContextValue>({})

interface CurrencyFormatProviderProps {
  /** BCP 47 tag the user reads numbers and amounts in (usually the UI language). */
  locale?: string
  /** ISO 4217 code for amounts that name no currency, e.g. the operating company's. */
  defaultCode?: string
  /** Currency records, so rows that carry a currency id can show that currency. */
  currencies?: ReadonlyArray<{ id?: unknown; code?: unknown }>
  /** Row field naming the currency for currency columns that give no `currencyKey` of their own. */
  rowCurrencyKey?: string
  children: ReactNode
}

/**
 * Tells the shared money formatting which locale and currencies apply below it. Providers nest:
 * anything left out is inherited from the one above.
 */
export function CurrencyFormatProvider({ locale, defaultCode, currencies, rowCurrencyKey, children }: CurrencyFormatProviderProps) {
  const parent = useContext(CurrencyFormatContext)
  const value = useMemo<CurrencyFormatContextValue>(() => {
    let codesById = parent.codesById
    if (currencies) {
      const map = new Map<string, string>()
      for (const currency of currencies) {
        const code = resolveCurrencyCode(currency.code)
        if (code && currency.id != null) map.set(String(unwrapEntityValue(currency.id)), code)
      }
      codesById = map
    }
    return {
      locale: locale ?? parent.locale,
      defaultCode: resolveCurrencyCode(defaultCode) ?? parent.defaultCode,
      codesById,
      rowCurrencyKey: rowCurrencyKey ?? parent.rowCurrencyKey,
    }
  }, [locale, defaultCode, currencies, rowCurrencyKey, parent])
  return <CurrencyFormatContext.Provider value={value}>{children}</CurrencyFormatContext.Provider>
}

export interface CurrencyFormat {
  locale?: string
  defaultCode?: string
  rowCurrencyKey?: string
  /** ISO code for a row's currency value (an ISO code or a currency record id); undefined if unknown. */
  codeFor: (raw: unknown) => string | undefined
  /** An amount in `currency` (a code or record id), else in the default currency. */
  money: (value: number, currency?: unknown, options?: { compact?: boolean }) => string
  /** A calendar date, in the order the browser's own settings use. */
  date: (millis: number) => string
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }

export function useCurrencyFormat(): CurrencyFormat {
  const { locale, defaultCode, codesById, rowCurrencyKey } = useContext(CurrencyFormatContext)
  return useMemo(() => {
    const codeFor = (raw: unknown): string | undefined =>
      resolveCurrencyCode(raw) ?? codesById?.get(String(unwrapEntityValue(raw)))
    return {
      locale,
      defaultCode,
      rowCurrencyKey,
      codeFor,
      money: (value, currency, options) =>
        formatCurrencyAmount(value, codeFor(currency) ?? defaultCode, { locale, compact: options?.compact }),
      date: (millis) => new Date(millis).toLocaleDateString(undefined, DATE_OPTIONS),
    }
  }, [locale, defaultCode, codesById, rowCurrencyKey])
}

/**
 * An amount with a currency label, written the same way as in lists. A label that is not an ISO code,
 * such as a company's own name for a currency, stays visible after the number.
 */
export function useCurrencyText(): (value: number, label: string, decimals?: number) => string {
  const { locale } = useCurrencyFormat()
  return (value, label, decimals = 2) =>
    resolveCurrencyCode(label)
      ? formatCurrencyAmount(value, label, { locale })
      : `${new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value)} ${label}`.trim()
}
