"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import {
  Dialog,
  DialogDescription,
  DialogSkeleton,
  DialogTitle,
} from "@lumiere/ui/components/dialog"
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalHeader,
} from "@lumiere/ui/components/erp-modal"
import {
  HistoryFieldDiff,
  type HistoryDiffValue,
} from "@lumiere/ui/entity-views/history-field-diff"
import { cellLabel } from "@lumiere/ui/documents/spreadsheet-grid-model"
import { FileIdentity } from "@lumiere/ui/components/file-identity"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { apiFetch } from "../lib/api-fetch"
import {
  changedCells,
  changedLines,
  changedPassages,
  readDocumentVersionComparison,
  type ComparisonSide,
  type LineChange,
  type VersionChoice,
  type VersionComparison,
  type VersionPair,
} from "../lib/document-version-comparison"
import {
  DocumentViewerError,
  documentPreviewKind,
  type DocumentViewerScope,
} from "../lib/document-viewer"
import { FilePreview, useDocumentViewerAccess } from "./document-viewer-dialog"

export type DocumentVersionComparisonProps = VersionPair & {
  organizationId: bigint
  documentId: string | null
  documentCompanyId?: bigint | null
  onOpenChange(open: boolean): void
}

/** Read-only comparison shared by the version list and linked history entries. */
export function DocumentVersionComparison({
  organizationId,
  documentId,
  documentCompanyId,
  beforeVersionId,
  afterVersionId,
  onOpenChange,
}: DocumentVersionComparisonProps) {
  const { t } = useTranslation()
  const access = useDocumentViewerAccess(
    organizationId,
    documentId,
    JSON.stringify([documentId, beforeVersionId, afterVersionId]),
    documentCompanyId,
  )
  return (
    <Dialog open={documentId !== null} onOpenChange={onOpenChange}>
      <ErpModalContent size="document" finalFocus={access.finalFocus}>
        <ErpModalHeader>
          <DialogTitle>
            {t("documents.compare.title", { defaultValue: "Compare versions" })}
          </DialogTitle>
          <DialogDescription>
            {t("documents.compare.description", {
              defaultValue: "Choose two saved versions to see what changed.",
            })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {!documentId ? null : !access.currentScope ? (
            <p role="alert">
              {t("documents.compare.scopeChanged", {
                defaultValue:
                  "Your workspace changed. Close this comparison and reopen the file.",
              })}
            </p>
          ) : !access.ready ? (
            <DialogSkeleton variant="document" />
          ) : !access.canRead || !access.includeVersions ? (
            <p role="alert">
              {t("documents.compare.denied", {
                defaultValue: "You do not have access to these versions.",
              })}
            </p>
          ) : (
            <ComparisonBody
              key={access.viewerKey}
              scope={access.scope}
              documentId={documentId}
              initial={{ beforeVersionId, afterVersionId }}
            />
          )}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}

type ReadResult = { request: VersionPair } & (
  | { status: "ready"; comparison: VersionComparison }
  | { status: "error"; error: unknown }
)

function ComparisonBody({
  scope,
  documentId,
  initial,
}: {
  scope: DocumentViewerScope
  documentId: string
  initial: VersionPair
}) {
  const { t } = useTranslation()
  const [request, setRequest] = useState(initial)
  const [result, setResult] = useState<ReadResult | null>(null)
  const { organizationId, companyId } = scope
  const pinned = useRef(initial)
  const select = (pair: VersionPair) => {
    pinned.current = pair
    setRequest(pair)
  }

  useEffect(() => {
    const controller = new AbortController()
    void readDocumentVersionComparison({
      scope: { organizationId, companyId },
      documentId,
      ...request,
      fetcher: apiFetch,
      signal: controller.signal,
    })
      .then((comparison) => {
        if (controller.signal.aborted) return
        // Returning to this tab must never silently replace the reviewed pair with newer files.
        pinned.current = {
          beforeVersionId: comparison.before.source.versionId,
          afterVersionId: comparison.after.source.versionId,
        }
        setResult({ status: "ready", request, comparison })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        controller.abort()
        setResult({ status: "error", request, error })
      })
    return () => controller.abort()
  }, [organizationId, companyId, documentId, request])

  useEffect(() => {
    const reload = () => setRequest({ ...pinned.current })
    const visible = () => {
      if (document.visibilityState === "visible") reload()
    }
    window.addEventListener("focus", reload)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.removeEventListener("focus", reload)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [])

  if (result?.request !== request) return <DialogSkeleton variant="document" />
  if (result.status === "error") {
    const code = result.error instanceof DocumentViewerError ? result.error.code : "request"
    return (
      <div className="space-y-3">
        <p role="alert">
          {code === "denied" || code === "unavailable"
            ? t("documents.compare.unavailable", {
                defaultValue: "Both versions must be available to you in this workspace.",
              })
            : t("documents.compare.failed", {
                defaultValue: "The two versions could not be loaded and verified.",
              })}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => select({ ...pinned.current })}
        >
          {t("common.retry", { defaultValue: "Try again" })}
        </Button>
      </div>
    )
  }
  const { comparison } = result
  const { before, after, versions } = comparison
  return (
    <div className="min-w-0 space-y-4">
      <h3 className="break-words font-semibold">{comparison.name}</h3>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <VersionDetails
          label={t("documents.compare.before", { defaultValue: "Earlier version" })}
          source={before.source}
          choices={versions.filter((v) => v.versionNumber < after.source.versionNumber)}
          onSelect={(beforeVersionId) =>
            select({ beforeVersionId, afterVersionId: after.source.versionId })
          }
        />
        <VersionDetails
          label={t("documents.compare.after", { defaultValue: "Later version" })}
          source={after.source}
          choices={versions.filter((v) => v.versionNumber > before.source.versionNumber)}
          onSelect={(afterVersionId) =>
            select({ beforeVersionId: before.source.versionId, afterVersionId })
          }
        />
      </div>
      <ComparisonContent comparison={comparison} />
    </div>
  )
}

function VersionDetails({
  label,
  source,
  choices,
  onSelect,
}: {
  label: string
  source: VersionChoice
  choices: VersionChoice[]
  onSelect(id: string): void
}) {
  const { t, i18n } = useTranslation()
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <Select value={source.versionId} onValueChange={onSelect}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.versionId} value={choice.versionId}>
              {t("documents.viewer.versionNumber", {
                defaultValue: "Version {{number}}",
                number: choice.versionNumber,
              })}
              {choice.isCurrent
                ? ` (${t("documents.viewer.current", { defaultValue: "current" })})`
                : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FileIdentity
        fileName={source.fileName}
        mimetype={source.mimeType}
        size={source.size}
      />
      {source.createdAt && (
        <time dateTime={source.createdAt} className="block text-xs text-muted-foreground">
          {new Date(source.createdAt).toLocaleString(i18n?.resolvedLanguage, {
            timeZoneName: "short",
          })}
        </time>
      )}
      {source.changesDescription && (
        <p className="whitespace-pre-wrap break-words">{source.changesDescription}</p>
      )}
      <details className="break-all text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer underline underline-offset-2">
          {t("documents.compare.details", { defaultValue: "File details" })}
        </summary>
        {source.createdBy && (
          <p className="mt-1">
            {t("documents.compare.uploader", {
              defaultValue: "Uploaded by {{identity}}",
              identity: source.createdBy,
            })}
          </p>
        )}
        <p>{source.mimeType}</p>
        <p>
          SHA-256 <code>{source.checksum}</code>
        </p>
      </details>
    </div>
  )
}

function ComparisonContent({ comparison }: { comparison: VersionComparison }) {
  const { t } = useTranslation()
  const { before, after } = comparison
  const identical = before.source.checksum === after.source.checksum
  const changes = useMemo(
    () =>
      !identical && before.preview.kind === "text" && after.preview.kind === "text"
        ? changedLines(before.preview.text, after.preview.text)
        : null,
    [before, after, identical],
  )
  const sameFormat = before.preview.kind === after.preview.kind
  const passagePair =
    sameFormat && (before.preview.kind === "docx" || before.preview.kind === "pdf")
  const passages = useMemo(
    () => (!identical && passagePair ? changedPassages(before, after) : null),
    [before, after, identical, passagePair],
  )
  const cells = useMemo(
    () => (!identical ? changedCells(before, after) : null),
    [before, after, identical],
  )
  const textPair = before.preview.kind === "text" && after.preview.kind === "text"
  const hasCsv = [before, after].some(
    (side) => documentPreviewKind(side.source.mimeType) === "csv",
  )
  return (
    <section className="space-y-3 border-t pt-3">
      <p role="status" className="font-medium">
        {identical
          ? t("documents.compare.identical", {
              defaultValue: "File contents are identical.",
            })
          : t("documents.compare.changed", { defaultValue: "File contents changed." })}
      </p>
      {cells && <CellChanges result={cells} />}
      {!identical && sameFormat && before.preview.kind === "xlsx" && !cells && (
        <p>
          {t("documents.compare.sheetsUnavailable", {
            defaultValue:
              "The worksheets could not be matched by name. Check both previews.",
          })}
        </p>
      )}
      {!identical && passagePair && <PassageChanges passages={passages} />}
      {!identical && textPair && !changes && !cells && (
        <p className="text-muted-foreground">
          {t("documents.compare.large", {
            defaultValue:
              "These files exceed the line comparison limit. Review both previews below.",
          })}
        </p>
      )}
      {changes && changes.length === 0 && !cells && (
        <p>
          {t("documents.compare.sameText", {
            defaultValue:
              "The visible text is unchanged. The files may use different line breaks or text encoding.",
          })}
        </p>
      )}
      {changes && changes.length > 0 && (
        <>
          {hasCsv && !cells && (
            <p className="text-xs text-muted-foreground">
              {t("documents.compare.csv", {
                defaultValue:
                  "CSV changes are shown by text line. A record can span several lines.",
              })}
            </p>
          )}
          {cells ? (
            <details>
              <summary className="w-fit cursor-pointer underline underline-offset-2">
                {t("documents.compare.sourceLines", {
                  defaultValue: "Show changed CSV lines",
                })}
              </summary>
              <TextChanges changes={changes} />
            </details>
          ) : (
            <TextChanges changes={changes} />
          )}
        </>
      )}
      {textPair && (identical || changes) ? (
        <details>
          <summary className="w-fit cursor-pointer underline underline-offset-2">
            {t("documents.compare.preview", { defaultValue: "Read both versions" })}
          </summary>
          <PreviewPair comparison={comparison} />
        </details>
      ) : (
        <PreviewPair comparison={comparison} />
      )}
    </section>
  )
}

function diffValue(value: string | undefined): HistoryDiffValue {
  return value === undefined ? { kind: "absent" } : { kind: "value", value }
}

function PassageChanges({ passages }: { passages: ReturnType<typeof changedPassages> }) {
  const { t } = useTranslation()
  if (!passages) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("documents.compare.textUnavailable", {
          defaultValue:
            "Text comparison is unavailable for scans, incomplete previews or long documents. Check both versions below.",
        })}
      </p>
    )
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {t("documents.compare.textScope", {
          defaultValue:
            "Only extracted text is compared. Check the originals for images, formatting and page layout.",
        })}
      </p>
      {passages.length === 0 && (
        <p>
          {t("documents.compare.sameExtract", {
            defaultValue: "No changes found in the extracted text.",
          })}
        </p>
      )}
      <HistoryFieldDiff
        beforeLabel={t("documents.compare.before", { defaultValue: "Earlier version" })}
        afterLabel={t("documents.compare.after", { defaultValue: "Later version" })}
        fields={passages.map(({ earlierLine, laterLine, before, after }) => ({
          id: JSON.stringify([earlierLine, laterLine]),
          label:
            earlierLine && laterLine && earlierLine !== laterLine
              ? t("documents.compare.shiftedLine", {
                  defaultValue: "Line {{from}} → {{to}}",
                  from: earlierLine,
                  to: laterLine,
                })
              : t("documents.compare.line", {
                  defaultValue: "Line {{line}}",
                  line: earlierLine ?? laterLine,
                }),
          before: diffValue(before),
          after: diffValue(after),
        }))}
      />
    </div>
  )
}

function CellChanges({ result }: { result: NonNullable<ReturnType<typeof changedCells>> }) {
  const { t } = useTranslation()
  const { changes, count, addedSheets, removedSheets, skippedSheets } = result
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {t("documents.compare.cellScope", {
          defaultValue:
            "Saved values are compared by cell position. Moving rows or columns can also change the results.",
        })}
      </p>
      {addedSheets.map((sheet) => (
        <p key={sheet} className="break-words">
          {t("documents.compare.sheetAdded", {
            defaultValue: "Added worksheet · {{sheet}}",
            sheet,
          })}
        </p>
      ))}
      {removedSheets.map((sheet) => (
        <p key={sheet} className="break-words">
          {t("documents.compare.sheetRemoved", {
            defaultValue: "Removed worksheet · {{sheet}}",
            sheet,
          })}
        </p>
      ))}
      {skippedSheets.length > 0 && (
        <p className="break-words text-sm">
          {t("documents.compare.skippedSheets", {
            defaultValue:
              "Incomplete previews prevented comparison of these worksheets — {{sheets}}.",
            sheets: skippedSheets.join(", "),
          })}
        </p>
      )}
      {count === 0 &&
        !skippedSheets.length &&
        !addedSheets.length &&
        !removedSheets.length && (
          <p>
            {t("documents.compare.sameCells", {
              defaultValue: "No changes found in the displayed cell values.",
            })}
          </p>
        )}
      {count > changes.length && (
        <p>
          {t("documents.compare.cellLimit", {
            defaultValue: "Showing the first {{shown}} of {{total}} changed cells.",
            shown: changes.length,
            total: count,
          })}
        </p>
      )}
      <HistoryFieldDiff
        beforeLabel={t("documents.compare.before", { defaultValue: "Earlier version" })}
        afterLabel={t("documents.compare.after", { defaultValue: "Later version" })}
        fields={changes.map((change) => {
          const address = cellLabel(change)
          return {
            id: JSON.stringify([change.sheet, address]),
            label: change.sheet ? `${change.sheet} · ${address}` : address,
            before: diffValue(change.before),
            after: diffValue(change.after),
          }
        })}
      />
    </div>
  )
}

function TextChanges({ changes }: { changes: LineChange[] }) {
  const { t } = useTranslation()
  return (
    <ol className="min-w-0 divide-y overflow-hidden rounded-(--panel-radius) border">
      {changes.map(({ kind, line, text }) => (
        <li
          key={`${kind}-${line}`}
          className={kind === "added" ? "bg-success/10" : "bg-destructive/10"}
        >
          <div className="grid gap-1 px-3 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <span className="text-xs font-medium tabular-nums">
              {kind === "added"
                ? t("documents.compare.added", {
                    defaultValue: "Added · line {{line}}",
                    line,
                  })
                : t("documents.compare.removed", {
                    defaultValue: "Removed · line {{line}}",
                    line,
                  })}
            </span>
            <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {text || (
                <em>{t("documents.compare.emptyLine", { defaultValue: "Blank line" })}</em>
              )}
            </span>
          </div>
        </li>
      ))}
    </ol>
  )
}

function PreviewPair({ comparison }: { comparison: VersionComparison }) {
  const { t } = useTranslation()
  return (
    <div className="mt-2 grid min-w-0 gap-4 sm:grid-cols-2">
      {[comparison.before, comparison.after].map((side) => (
        <div
          key={side.source.versionId}
          className="flex h-[min(60dvh,36rem)] min-h-80 min-w-0 flex-col gap-2"
        >
          <h4 className="font-semibold">
            {t("documents.viewer.versionNumber", {
              defaultValue: "Version {{number}}",
              number: side.source.versionNumber,
            })}
          </h4>
          <VerifiedPreview side={side} />
        </div>
      ))}
    </div>
  )
}

function VerifiedPreview({ side }: { side: ComparisonSide }) {
  const [objectUrl, setObjectUrl] = useState<string>()
  useEffect(() => {
    if (!side.blob) return
    const url = URL.createObjectURL(side.blob)
    setObjectUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [side.blob])
  if (side.blob && !objectUrl) return null
  return (
    <FilePreview
      preview={side.preview}
      objectUrl={objectUrl}
      fileName={side.source.fileName}
    />
  )
}
