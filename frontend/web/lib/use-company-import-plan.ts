"use client"

import { useMemo, useSyncExternalStore } from "react"
import {
  companySetupStorageKey,
  decodeCompanySetupDraft,
  type CompanySetupDraft,
} from "./company-setup-model"

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh)
  window.addEventListener("focus", refresh)
  return () => {
    window.removeEventListener("storage", refresh)
    window.removeEventListener("focus", refresh)
  }
}

/** Existing company updates save only country and tax ID. Never use a
 * browser plan as company metadata, an import default or an approval. */
export function useCompanyImportPlan(
  actor: string,
  organizationId: number,
  company: CompanySetupDraft | undefined,
) {
  const companyId = company?.companyId
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      if (!companyId) return null
      try {
        return window.localStorage.getItem(companySetupStorageKey(actor, organizationId, companyId))
      } catch {
        return null
      }
    },
    () => null,
  )
  const plan = useMemo(
    () => (companyId ? decodeCompanySetupDraft(raw, companyId) : null),
    [companyId, raw],
  )
  if (
    !company ||
    plan?.stage !== "saved" ||
    plan.currencyId !== company.currencyId ||
    plan.countryCode !== company.countryCode ||
    plan.taxId.trim() !== company.taxId.trim()
  )
    return null
  return plan
}
