"use client"

import { useState, type FormEvent } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { DocumentViewerDialog } from "../../../components/document-viewer-dialog"
import {
  documentPreviewKind,
  documentViewerCompanyId,
  resolveDocumentViewerManifest,
} from "../../../lib/document-viewer"
import { readDocumentWorkbook } from "../../../lib/document-workbook"
import {
  ledgerSourcePath,
  parseLedgerSourceLinks,
  type LedgerSourceLink,
  type LedgerSourceScope,
} from "./ledger-source-links"

const selectClass = "h-9 min-w-0 w-full rounded-md border bg-background px-2"

function sheetFile(mime: unknown): boolean {
  if (typeof mime !== "string") return false
  const format = documentPreviewKind(mime)
  return format === "csv" || format === "xlsx"
}

function rowNumber(value: string): number | undefined {
  return /^[1-9]\d{0,6}$/.test(value) ? Number(value) : undefined
}

export function LedgerSourceAttach({
  scope,
  organizationId,
  authorization,
  onCancel,
  readBack,
}: {
  scope: LedgerSourceScope
  organizationId: bigint
  authorization: string
  onCancel(): void
  readBack(link: LedgerSourceLink): Promise<boolean>
}) {
  const { t } = useTranslation()
  const [documentId, setDocumentId] = useState("")
  const [versionId, setVersionId] = useState("")
  const [sheetId, setSheetId] = useState("")
  const [startInput, setStartInput] = useState("")
  const [endInput, setEndInput] = useState("")
  const [reason, setReason] = useState("")
  const [showPreview, setShowPreview] = useState(false)
  const companyId = BigInt(scope.companyId)
  const queryScope = [String(organizationId), scope.companyId, authorization]
  const candidates = useQuery({
    queryKey: ["ledger-source-candidates", ...queryScope],
    queryFn: async () => {
      const [documents, versions] = await Promise.all([
        fetchQueryList(
          "/api/query/documents",
          "Could not load source documents",
        ),
        fetchQueryList(
          "/api/query/document-versions",
          "Could not load source versions",
        ),
      ])
      return { documents, versions }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })
  const documents = candidates.isSuccess
    ? candidates.data.documents.filter((document) => {
        const id = String(document.id ?? "")
        const owner = documentViewerCompanyId(document)
        return (
          validHistoryId(id) &&
          String(document.organizationId) === String(organizationId) &&
          (owner === companyId || owner === null) &&
          document.isDeleted === false &&
          sheetFile(document.mimetype)
        )
      })
    : []
  const selectedDocument = documents.find(
    (document) => String(document.id) === documentId,
  )
  const documentScope = {
    organizationId,
    companyId: documentViewerCompanyId(selectedDocument) ?? null,
  }
  const manifest = (() => {
    if (!selectedDocument || !candidates.isSuccess) return undefined
    try {
      return resolveDocumentViewerManifest({
        documents: candidates.data.documents,
        versions: candidates.data.versions,
        scope: documentScope,
        documentId,
      })
    } catch {
      return undefined
    }
  })()
  const versions =
    manifest?.versions.filter((version) => sheetFile(version.mimeType)) ?? []
  const version = versions.find((item) => item.versionId === versionId)
  const workbook = useQuery({
    queryKey: [
      "ledger-source-workbook",
      ...queryScope,
      documentId,
      versionId,
      version?.checksum,
    ],
    queryFn: ({ signal }) => {
      if (!version) throw new Error("Select an exact source version")
      return readDocumentWorkbook(
        version,
        documentScope,
        apiFetch,
        signal,
        false,
      )
    },
    enabled: version !== undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: "always",
  })
  const sheets = workbook.isSuccess
    ? workbook.data.sheets.filter((sheet) => sheet.visibility === "visible")
    : []
  const sheet = sheets.find((candidate) => candidate.id === sheetId)
  const firstRow = rowNumber(startInput)
  const lastRow = rowNumber(endInput)
  const trimmedReason = reason.trim()
  const validReason =
    new TextEncoder().encode(trimmedReason).length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(trimmedReason)
  const selection =
    !candidates.isFetching &&
    !workbook.isFetching &&
    version?.versionId &&
    sheet &&
    firstRow !== undefined &&
    lastRow !== undefined &&
    lastRow >= firstRow &&
    lastRow <= sheet.rowCount &&
    trimmedReason &&
    validReason
      ? {
          documentId,
          versionId: version.versionId,
          checksum: version.checksum,
          sheet: sheet.name,
          firstRow,
          lastRow,
          reason: trimmedReason,
        }
      : null
  const attach = useMutation({
    mutationFn: async (approved: NonNullable<typeof selection>) => {
      const response = await apiFetch(ledgerSourcePath(scope), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ ...approved, companyId: scope.companyId }),
      })
      if (!response.ok) throw new Error("Could not save the reviewed source")
      const { data } = parseLedgerSourceLinks(await response.json(), scope)
      const saved = data.find(
        (link) =>
          link.documentId === approved.documentId &&
          link.versionId === approved.versionId &&
          link.sheet === approved.sheet &&
          link.firstRow === approved.firstRow &&
          link.lastRow === approved.lastRow,
      )
      if (!saved || !(await readBack(saved)))
        throw new Error("Could not verify the saved source")
    },
  })
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (selection && !attach.isPending) attach.mutate(selection)
  }
  const resetRows = () => {
    setSheetId("")
    setStartInput("")
    setEndInput("")
  }

  return (
    <form className="min-w-0 space-y-3 rounded-md border p-3" onSubmit={submit}>
      {candidates.isError || workbook.isError ? (
        <p role="alert">{t("businessHistory.sourcesError")}</p>
      ) : null}
      <label className="block space-y-1 text-sm">
        <span>
          {t("accounting.ledger.sourceDocument", {
            defaultValue: "Spreadsheet",
          })}
        </span>
        <select
          className={selectClass}
          value={documentId}
          disabled={
            !candidates.isSuccess || candidates.isFetching || attach.isPending
          }
          onChange={(event) => {
            setDocumentId(event.target.value)
            setVersionId("")
            resetRows()
          }}
        >
          <option value="">
            {t("accounting.ledger.selectDocument", {
              defaultValue: "Select a saved spreadsheet",
            })}
          </option>
          {documents.map((document) => (
            <option key={String(document.id)} value={String(document.id)}>
              {document.name ?? document.fileName}
            </option>
          ))}
        </select>
      </label>
      {versions.length > 0 ? (
        <label className="block space-y-1 text-sm">
          <span>
            {t("documents.viewer.version", { defaultValue: "File version" })}
          </span>
          <select
            className={selectClass}
            value={versionId}
            disabled={attach.isPending}
            onChange={(event) => {
              setVersionId(event.target.value)
              resetRows()
            }}
          >
            <option value="">
              {t("accounting.ledger.selectVersion", {
                defaultValue: "Select a file version",
              })}
            </option>
            {versions.map((item) => (
              <option key={item.versionId} value={item.versionId}>
                {t("accounting.ledger.versionName", {
                  defaultValue: "Version {{version}}",
                  version: item.versionNumber,
                })}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {version ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setShowPreview(true)}
        >
          {t("documents.viewer.openSourceVersion", {
            defaultValue: "Open source version",
          })}
        </Button>
      ) : null}
      {workbook.isFetching ? <p role="status">{t("common.loading")}</p> : null}
      {sheets.length > 0 ? (
        <label className="block space-y-1 text-sm">
          <span>{t("accounting.ledger.sheet", { defaultValue: "Sheet" })}</span>
          <select
            className={selectClass}
            value={sheetId}
            disabled={attach.isPending}
            onChange={(event) => {
              setSheetId(event.target.value)
              setStartInput("")
              setEndInput("")
            }}
          >
            <option value="">
              {t("accounting.ledger.selectSheet", {
                defaultValue: "Select a sheet",
              })}
            </option>
            {sheets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {sheet ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-sm">
            <span>
              {t("accounting.ledger.firstRow", { defaultValue: "First row" })}
            </span>
            <Input
              type="number"
              min={1}
              max={sheet.rowCount}
              required
              value={startInput}
              onChange={(event) => setStartInput(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>
              {t("accounting.ledger.lastRow", { defaultValue: "Last row" })}
            </span>
            <Input
              type="number"
              min={1}
              max={sheet.rowCount}
              required
              value={endInput}
              onChange={(event) => setEndInput(event.target.value)}
            />
          </label>
        </div>
      ) : null}
      <label className="block space-y-1 text-sm">
        <span>
          {t("accounting.ledger.reviewReason", {
            defaultValue: "Why does this source match the entry?",
          })}
        </span>
        <Input
          value={reason}
          maxLength={512}
          required
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      {attach.isError ? (
        <p role="alert">
          {t("accounting.ledger.attachError", {
            defaultValue:
              "The source link could not be verified. Check the selection and try again.",
          })}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!selection || attach.isPending}
        >
          {t("accounting.ledger.saveSource", {
            defaultValue: "Save source link",
          })}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={attach.isPending}
          onClick={onCancel}
        >
          {t("common.cancel")}
        </Button>
      </div>
      {showPreview && version?.versionId ? (
        <DocumentViewerDialog
          organizationId={organizationId}
          documentId={documentId}
          documentCompanyId={documentScope.companyId}
          versionId={version.versionId}
          onOpenChange={setShowPreview}
        />
      ) : null}
    </form>
  )
}
