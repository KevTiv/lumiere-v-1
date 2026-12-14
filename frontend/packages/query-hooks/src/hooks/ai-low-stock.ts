"use client"

import { useMutation } from "@tanstack/react-query"

import type {
  LowStockInput,
  LowStockScanResult,
} from "@lumiere/erp-shared/ai-low-stock-schemas"

import { apiFetch } from "../http"
import { parseLowStockScanResult } from "./ai-green-skill-results"

export type { LowStockInput, LowStockScanResult }

import { responseErrorMessage as parseAiError } from "@lumiere/api-client/response-error"

type ScanInput = LowStockInput & { companyId: number }

export async function scanLowStock(input: ScanInput, signal?: AbortSignal) {
  const r = await apiFetch("/api/ai/inventory/low-stock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  })
  if (!r.ok) throw new Error(await parseAiError(r))
  return parseLowStockScanResult(await r.json())
}

export function useAiLowStockScan() {
  return useMutation({ mutationFn: (input: ScanInput) => scanLowStock(input) })
}
