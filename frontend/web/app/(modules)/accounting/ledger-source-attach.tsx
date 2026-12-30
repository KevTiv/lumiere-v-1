"use client"

import { useId, useState, type FormEvent } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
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
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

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
  const fieldId = useId()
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
    manifest?.versions.filter(
      (version): version is typeof version & { versionId: string } =>
        validHistoryId(version.versionId) && sheetFile(version.mimeType),
    ) ?? []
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
    <ValidatedForm className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" onSubmit={submit}>
      {candidates.isError || workbook.isError ? (
        <p role="alert">{t("businessHistory.sourcesError")}</p>
      ) : null}
      <div className="space-y-1 text-sm">
        <label htmlFor={`${fieldId}-document`}>
          {t("accounting.ledger.sourceDocument", {
            defaultValue: "Spreadsheet",
          })}
        </label>
        <Select
          value={documentId}
          disabled={
            !candidates.isSuccess || candidates.isFetching || attach.isPending
          }
          onValueChange={(value) => {
            setDocumentId(value)
            setVersionId("")
            resetRows()
          }}
        >
          <SelectTrigger id={`${fieldId}-document`}>
            <SelectValue
              placeholder={t("accounting.ledger.selectDocument", {
                defaultValue: "Select a saved spreadsheet",
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {documents.map((document) => (
              <SelectItem key={String(document.id)} value={String(document.id)}>
                {document.name ?? document.fileName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {versions.length > 0 ? (
        <div className="space-y-1 text-sm">
          <label htmlFor={`${fieldId}-version`}>
            {t("documents.viewer.version", { defaultValue: "File version" })}
          </label>
          <Select
            value={versionId}
            disabled={attach.isPending}
            onValueChange={(value) => {
              setVersionId(value)
              resetRows()
            }}
          >
            <SelectTrigger id={`${fieldId}-version`}>
              <SelectValue
                placeholder={t("accounting.ledger.selectVersion", {
                  defaultValue: "Select a file version",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {versions.map((item) => (
                <SelectItem key={item.versionId} value={item.versionId}>
                  {t("accounting.ledger.versionName", {
                    defaultValue: "Version {{version}}",
                    version: item.versionNumber,
                  })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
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
        <div className="space-y-1 text-sm">
          <label htmlFor={`${fieldId}-sheet`}>
            {t("accounting.ledger.sheet", { defaultValue: "Sheet" })}
          </label>
          <Select
            value={sheetId}
            disabled={attach.isPending}
            onValueChange={(value) => {
              setSheetId(value)
              setStartInput("")
              setEndInput("")
            }}
          >
            <SelectTrigger id={`${fieldId}-sheet`}>
              <SelectValue
                placeholder={t("accounting.ledger.selectSheet", {
                  defaultValue: "Select a sheet",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {sheets.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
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
    </ValidatedForm>
  )
}
