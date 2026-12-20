"use client"

import { useEffect, useMemo, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import type { CsvImportRequest } from "@lumiere/query-hooks/hooks/csv-import-request"
import type { ReviewedImportSource } from "../import-review-model"
import {
  applySaleOrderWorkbook,
  clearWorkbookProposalPointer,
  listSaleOrderWorkbooks,
  previewSaleOrderWorkbook,
  readSaleOrderWorkbook,
  readSaleOrderWorkbookProposal,
  readWorkbookProposalPointer,
  retainWorkbookProposalPointer,
  salesWorkbookQueryKey,
  workbookKeyIssues,
  workbookSourceHref,
  type WorkbookRevisionProposal,
  type WorkbookRevisionReceipt,
} from "../guided-import-workbook"
import { clearWorkbookProposalLocation } from "./helpers"

export interface UseGuidedWorkbookParams {
  organizationId: number
  companyId: number
  actor: string
  sourceScopeKey: string
  targetEntity: string
  connectedWorkbooks?: boolean
  initialSource?: ReviewedImportSource
  initialWorkbookId?: string
  initialWorkbookProposalId?: string
  recoveryReady: boolean
  importRequest: CsvImportRequest | null
  importRequestRef: MutableRefObject<CsvImportRequest | null>
  sourceAdmissionId: string | undefined
  sourceSha256: string | undefined
  sourceFileName: string
  headers: string[]
  rows: string[][]
  mapping: Record<string, string>
  needsChoice: boolean
  currentWork: MutableRefObject<{ busy: boolean; dirty: boolean; importedJobId: string | null }>
  submitting: MutableRefObject<boolean>
  mounted: MutableRefObject<boolean>
  setWizardKey: Dispatch<SetStateAction<string>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string | null>>
  setStatus: Dispatch<SetStateAction<string | null>>
  validateCustomMapping: () => Promise<void>
}

export function useGuidedWorkbook(params: UseGuidedWorkbookParams) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const {
    organizationId, companyId, actor, sourceScopeKey, targetEntity, connectedWorkbooks,
    initialSource, initialWorkbookId, initialWorkbookProposalId, recoveryReady, importRequest,
    importRequestRef, sourceAdmissionId, sourceSha256, sourceFileName, headers, rows, mapping,
    needsChoice, currentWork, submitting, mounted, setWizardKey, setBusy, setError, setStatus,
    validateCustomMapping,
  } = params

  const [workbookChoice, setWorkbookChoice] = useState(initialWorkbookId ?? "")
  const [workbookName, setWorkbookName] = useState<string>()
  const [workbookKeyColumn, setWorkbookKeyColumn] = useState("")
  const [workbookProposal, setWorkbookProposal] = useState<WorkbookRevisionProposal | null>(null)
  const [workbookReceipt, setWorkbookReceipt] = useState<WorkbookRevisionReceipt | null>(null)
  const [workbookConsent, setWorkbookConsent] = useState(false)
  const [workbookRecovery, setWorkbookRecovery] = useState<"idle" | "loading" | "unavailable">("idle")

  const workbookEnabled = connectedWorkbooks === true && targetEntity === "sale_order" && !initialSource
  const isWorkbookMode = workbookEnabled && !importRequest && !!workbookChoice
  const workbookListKey = useMemo(() => [salesWorkbookQueryKey, organizationId, companyId, actor] as const, [organizationId, companyId, actor])
  const workbooks = useQuery({
    queryKey: workbookListKey,
    queryFn: ({ signal }) => listSaleOrderWorkbooks(companyId, signal),
    enabled: workbookEnabled && recoveryReady,
    refetchOnWindowFocus: "always",
    retry: false,
  })
  const listedWorkbooks = workbookEnabled && workbooks.isSuccess ? workbooks.data : []
  const listedWorkbook = listedWorkbooks.find(({ id }) => id === workbookChoice)
  const readExactWorkbook = workbookEnabled && recoveryReady && /^[a-f0-9]{32}$/.test(workbookChoice) &&
    !listedWorkbook && (workbooks.isSuccess || workbooks.isError)
  const exactWorkbook = useQuery({
    queryKey: [...workbookListKey, "exact", workbookChoice],
    queryFn: ({ signal }) => readSaleOrderWorkbook(companyId, workbookChoice, signal),
    enabled: readExactWorkbook,
    refetchOnWindowFocus: "always",
    retry: false,
  })
  const exactSelection = readExactWorkbook && exactWorkbook.isSuccess ? exactWorkbook.data : undefined
  const linkedWorkbook = listedWorkbook ?? exactSelection
  const workbookRowKey = linkedWorkbook?.rowKeyColumn ?? workbookProposal?.rowKeyColumn ?? workbookKeyColumn

  const workbookIssues = useMemo(() => {
    if (!isWorkbookMode || !workbookRowKey || !sourceAdmissionId) return []
    const invalid = workbookKeyIssues(headers, rows, workbookRowKey)
    if (invalid.invalidColumn) return [t("settings.import.workbook.missingKey", { column: workbookRowKey })]
    return [
      [invalid.blank, "blankKeys"] as const,
      [invalid.duplicate, "duplicateKeys"] as const,
      [invalid.tooLong, "longKeys"] as const,
    ].flatMap(([positions, code]) => positions.length ? [t(`settings.import.workbook.${code}`, {
      count: positions.length,
      rows: positions.slice(0, 10).join(", "),
    })] : [])
  }, [headers, rows, isWorkbookMode, workbookRowKey, sourceAdmissionId, t])

  useEffect(() => {
    if (!connectedWorkbooks || initialSource || !recoveryReady || importRequestRef.current) return
    let pointer
    try {
      pointer = initialWorkbookId && initialWorkbookProposalId
        ? { workbookId: initialWorkbookId, proposalId: initialWorkbookProposalId }
        : readWorkbookProposalPointer(window.localStorage, sourceScopeKey)
    } catch {
      setWorkbookRecovery("unavailable")
      return
    }
    if (!pointer || (initialWorkbookId && pointer.workbookId !== initialWorkbookId)) return
    const controller = new AbortController()
    setWorkbookProposal(null)
    setWorkbookConsent(false)
    setWorkbookRecovery("loading")
    void readSaleOrderWorkbookProposal(companyId, pointer, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setWizardKey("sale_order")
      setWorkbookChoice(result.expectedRevision === 0 ? "new" : result.workbookId)
      setWorkbookProposal(result)
      setWorkbookRecovery("idle")
    }).catch(() => { if (!controller.signal.aborted) setWorkbookRecovery("unavailable") })
    return () => controller.abort()
  }, [companyId, connectedWorkbooks, importRequestRef, initialSource, initialWorkbookId, initialWorkbookProposalId, recoveryReady, setWizardKey, sourceScopeKey])

  const reviewWorkbook = async () => {
    if (!isWorkbookMode || (workbookChoice === "new" && needsChoice) || (workbookChoice !== "new" && !linkedWorkbook) ||
        !sourceAdmissionId || !sourceSha256 || !workbookRowKey || workbookIssues.length > 0 ||
        workbookProposal || currentWork.current.busy || submitting.current) return
    const name = (workbookName?.trim() || sourceFileName).slice(0, 120)
    const workbookMapping = linkedWorkbook?.mapping ?? Object.fromEntries(
      Object.entries(mapping).filter(([, key]) => key !== "__skip__" && key !== "metadata" && !key.startsWith("metadata.extra.")),
    )
    if (!Object.values(workbookMapping).includes("partner_id")) {
      setError(t("settings.import.workbook.partnerRequired"))
      return
    }
    submitting.current = true
    setBusy(true); setError(null); setStatus(null); setWorkbookConsent(false)
    try {
      if (readWorkbookProposalPointer(window.localStorage, sourceScopeKey)) {
        throw new Error(t("settings.import.workbook.pendingProposal"))
      }
      if (!linkedWorkbook) await validateCustomMapping()
      const proposal = await previewSaleOrderWorkbook({
        companyId, sourceAdmissionId, fileName: sourceFileName, rowKeyColumn: workbookRowKey, mapping: workbookMapping,
        ...(linkedWorkbook
          ? { workbookId: linkedWorkbook.id, expectedRevision: linkedWorkbook.revision }
          : { name, expectedRevision: 0 }),
      })
      if (!mounted.current) return
      if (proposal.sourceSha256 !== sourceSha256)
        throw new Error(t("settings.import.workbook.sourceChanged"))
      retainWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      setWorkbookProposal(proposal)
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const submitWorkbook = async (reviewedWorkbookSha256?: string) => {
    if (!workbookProposal || !workbookConsent || workbookProposal.rows.some(({ state }) => state === "conflict") ||
        currentWork.current.busy || submitting.current) return
    const proposal = workbookProposal
    submitting.current = true
    setBusy(true); setError(null)
    try {
      // A linked proposal already has a durable recovery URL and may be open beside a different local draft.
      if (initialWorkbookId !== proposal.workbookId || initialWorkbookProposalId !== proposal.proposalId) {
        retainWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      }
      const result = await applySaleOrderWorkbook(companyId, proposal, reviewedWorkbookSha256)
      if (!mounted.current) return
      clearWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      setWorkbookReceipt(result)
      setWorkbookChoice(result.workbookId)
      setWorkbookKeyColumn(proposal.rowKeyColumn ?? workbookRowKey)
      setWorkbookProposal(null)
      setWorkbookConsent(false)
      clearWorkbookProposalLocation()
      setStatus(t("settings.import.workbook.applied", { revision: result.revision, count: result.rows.length }))
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          (queryKey[0] === salesWorkbookQueryKey || queryKey[0] === "sale-orders" || queryKey[0] === "sale-order-custom-fields" || queryKey[0] === "import-jobs") &&
          String(queryKey[1]) === String(organizationId),
      })
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const discardWorkbookProposal = () => {
    if (currentWork.current.busy || submitting.current) return
    try {
      clearWorkbookProposalPointer(window.localStorage, sourceScopeKey, workbookProposal ?? undefined)
      clearWorkbookProposalLocation()
      setWorkbookProposal(null); setWorkbookConsent(false); setWorkbookRecovery("idle"); setError(null)
      void workbooks.refetch()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const savedWorkbook = workbookReceipt ?? linkedWorkbook
  const approvedWorkbookSource = savedWorkbook
    ? workbookSourceHref(
        companyId,
        "workbookId" in savedWorkbook ? savedWorkbook.workbookId : savedWorkbook.id,
        savedWorkbook.revision,
        savedWorkbook.sourceSha256,
      )
    : undefined

  return {
    workbookChoice,
    setWorkbookChoice,
    workbookName,
    setWorkbookName,
    workbookKeyColumn,
    setWorkbookKeyColumn,
    workbookProposal,
    workbookReceipt,
    setWorkbookReceipt,
    workbookConsent,
    setWorkbookConsent,
    workbookRecovery,
    workbookEnabled,
    isWorkbookMode,
    workbooks,
    listedWorkbooks,
    readExactWorkbook,
    exactWorkbook,
    exactSelection,
    linkedWorkbook,
    workbookRowKey,
    workbookIssues,
    savedWorkbook,
    approvedWorkbookSource,
    reviewWorkbook,
    submitWorkbook,
    discardWorkbookProposal,
  }
}
