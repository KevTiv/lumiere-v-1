"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { deriveRouteContext, type AiUiContext } from "@lumiere/query-hooks/ai-ui-context"
import type { AiChatHistoryReference } from "@lumiere/query-hooks/hooks/ai-memory"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { assistantHistoryScope } from "./assistant-history"
import { assistantErrorQuestion, type AssistantErrorHelp } from "./assistant-error-help"
import {
  ErpAiSelectionStateProvider,
  useErpAiSelectionReporter,
  useErpAiSelectionState,
  type AiEntitySelection,
} from "@lumiere/query-hooks/erp-ai-selection-context"

export type ErpAiRouteContext = {
  route: string
  module: string | null
  activeTab: string | null
  selection: AiEntitySelection | null
}

const ErpAiRouteContextValue = createContext<ErpAiRouteContext>({
  route: "/",
  module: null,
  activeTab: null,
  selection: null,
})

export type OpenErpAiChatOptions = {
  selection?: AiEntitySelection | null
}

type HistoryReferenceRequest = { scope: string; id: string; reference: AiChatHistoryReference }
type DiscountComparisonRequest = { scope: string; id: string; productIds: readonly string[] }

type ErpAiChatController = {
  open: () => void
  explainError: (error: AssistantErrorHelp) => void
  errorQuestion: { id: string; text: string } | null
  requestHistoryReference: (reference: AiChatHistoryReference, companyId: number) => void
  historyReferenceRequest: HistoryReferenceRequest | null
  requestDiscountComparison: (productIds: readonly string[], companyId: string) => void
  discountComparison: DiscountComparisonRequest | null
  clearDiscountComparison: (id: string) => void
}

const ErpAiChatControllerContext = createContext<ErpAiChatController | null>(null)

function ErpAiRouteContextBridge({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const urlActiveTab = searchParams.get("tab")
  const settingsSection = pathname === "/settings" ? searchParams.get("section") : null
  const selectionState = useErpAiSelectionState()
  const activeTab = selectionState.activeTab ?? urlActiveTab ?? settingsSection

  const value = useMemo(
    () => ({
      ...deriveRouteContext(pathname ?? "/"),
      activeTab,
      selection: selectionState.selection,
    }),
    [activeTab, pathname, selectionState.selection],
  )

  return <ErpAiRouteContextValue.Provider value={value}>{children}</ErpAiRouteContextValue.Provider>
}

export function ErpAiRouteContextProvider({ children }: { children: ReactNode }) {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const pathname = usePathname()
  const scopeKey = JSON.stringify([assistantHistoryScope(identity, organizationId, companyId), pathname])
  return (
    <ErpAiSelectionStateProvider scopeKey={scopeKey}>
      <ErpAiRouteContextBridge>{children}</ErpAiRouteContextBridge>
    </ErpAiSelectionStateProvider>
  )
}

/** Shell-owned chat open control; modules call `useOpenErpAiChat` instead. */
export function ErpAiChatControllerProvider({
  open,
  children,
}: {
  open: () => void
  children: ReactNode
}) {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const scope = assistantHistoryScope(identity, organizationId, companyId)
  const currentScope = useRef(scope)
  currentScope.current = scope
  const [request, setRequest] = useState<{ scope: string; id: string; text: string } | null>(null)
  useEffect(() => { setRequest((current) => current?.scope === scope ? current : null) }, [scope])
  const explainError = useCallback((error: AssistantErrorHelp) => {
    if (!scope || currentScope.current !== scope) return
    setRequest({ scope, id: crypto.randomUUID(), text: assistantErrorQuestion(error) })
    open()
  }, [open, scope])
  const errorQuestion = request?.scope === scope ? request : null
  const [historyRequest, setHistoryRequest] = useState<HistoryReferenceRequest | null>(null)
  useEffect(() => {
    setHistoryRequest(current => current?.scope === scope ? current : null)
  }, [scope])
  const requestHistoryReference = useCallback((reference: AiChatHistoryReference, requestedCompany: number) => {
    if (!scope || currentScope.current !== scope || requestedCompany !== companyId) return
    setHistoryRequest({ scope, id: crypto.randomUUID(), reference })
    open()
  }, [companyId, open, scope])
  const historyReferenceRequest = historyRequest?.scope === scope ? historyRequest : null
  const [comparison, setComparison] = useState<DiscountComparisonRequest | null>(null)
  useEffect(() => setComparison(current => current?.scope === scope ? current : null), [scope])
  const requestDiscountComparison = useCallback((productIds: readonly string[], requestedCompany: string) => {
    if (!scope || currentScope.current !== scope || requestedCompany !== String(companyId)) return
    setComparison({ scope, id: crypto.randomUUID(), productIds: [...productIds] })
    open()
  }, [companyId, open, scope])
  const clearDiscountComparison = useCallback((id: string) => {
    setComparison(current => current?.id === id ? null : current)
  }, [])
  const discountComparison = comparison?.scope === scope ? comparison : null
  const value = useMemo(
    () => ({ open, explainError, errorQuestion, requestHistoryReference, historyReferenceRequest,
      requestDiscountComparison, discountComparison, clearDiscountComparison }),
    [open, explainError, errorQuestion, requestHistoryReference, historyReferenceRequest,
      requestDiscountComparison, discountComparison, clearDiscountComparison],
  )
  return (
    <ErpAiChatControllerContext.Provider value={value}>
      {children}
    </ErpAiChatControllerContext.Provider>
  )
}

/** Prepare an editable question in the current scoped conversation; no request is sent. */
export function useExplainErpError(): (message: string, code?: string) => void {
  const controller = useContext(ErpAiChatControllerContext)
  return useCallback((message: string, code?: string) => controller?.explainError({ message, code }), [controller])
}

export function useErpAiErrorQuestion() {
  return useContext(ErpAiChatControllerContext)?.errorQuestion ?? null
}

export function useErpAiHistoryReferenceRequest() {
  return useContext(ErpAiChatControllerContext)?.historyReferenceRequest ?? null
}

export function useReferenceInNewErpAiChat() {
  const controller = useContext(ErpAiChatControllerContext)
  return controller?.requestHistoryReference
}

export function useRequestAssistantDiscountComparison() {
  return useContext(ErpAiChatControllerContext)?.requestDiscountComparison
}

export function useAssistantDiscountComparison() {
  const controller = useContext(ErpAiChatControllerContext)
  return { request: controller?.discountComparison, clear: controller?.clearDiscountComparison }
}

export function useErpAiRouteContext(): ErpAiRouteContext {
  return useContext(ErpAiRouteContextValue)
}

/**
 * Open the ERP Assistant chat. Optionally pin a module-row selection so the
 * agent receives entity context without the user picking a skill key.
 */
export function useOpenErpAiChat(): (options?: OpenErpAiChatOptions) => void {
  const controller = useContext(ErpAiChatControllerContext)
  const reporter = useErpAiSelectionReporter()

  return useCallback(
    (options?: OpenErpAiChatOptions) => {
      if (options?.selection != null) reporter?.setSelection({ ...options.selection, explicit: true })
      controller?.open()
    },
    [controller, reporter],
  )
}

export type { AiUiContext, AiEntitySelection }
