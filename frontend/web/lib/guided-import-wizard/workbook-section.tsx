"use client"

import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import type { CsvSourceDelimiter } from "@/lib/import-spreadsheet-file"
import { GuidedWorkbookConnection, GuidedWorkbookKey, GuidedWorkbookRevision } from "../guided-import-workbook-panel"
import { WorkbookWritebackPanel } from "../workbook-writeback-panel"
import { WorkbookRemoteSource } from "../../components/workbook-remote-source"
import type { useGuidedWorkbook } from "./use-guided-workbook"

export interface GuidedImportWorkbookSectionProps {
  connectedWorkbooks?: boolean
  companyId: number
  sourceScopeKey: string
  sourceFileName: string
  sourceSha256: string | undefined
  sourceDelimiter: CsvSourceDelimiter | undefined
  headers: string[]
  hasImportRequest: boolean
  operationBusy: boolean
  workbook: ReturnType<typeof useGuidedWorkbook>
  onPullFile: (file: File) => void
  onChoiceResetFeedback: () => void
}

export function GuidedImportWorkbookSection({
  connectedWorkbooks,
  companyId,
  sourceScopeKey,
  sourceFileName,
  sourceSha256,
  sourceDelimiter,
  headers,
  hasImportRequest,
  operationBusy,
  workbook,
  onPullFile,
  onChoiceResetFeedback,
}: GuidedImportWorkbookSectionProps) {
  const { t } = useTranslation()

  return (
    <>
      {connectedWorkbooks && workbook.workbookRecovery === "unavailable" ? (
        <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
          <p role="status">{t("settings.import.workbook.recoveryUnavailable")}</p>
          <Button type="button" size="sm" variant="outline" disabled={operationBusy} onClick={workbook.discardWorkbookProposal}>
            {t("settings.import.workbook.reviewAgain")}
          </Button>
        </div>
      ) : null}
      {workbook.workbookEnabled && !hasImportRequest ? (
        <div className="space-y-3">
          <GuidedWorkbookConnection
            workbooks={workbook.exactSelection ? [workbook.exactSelection, ...workbook.listedWorkbooks] : workbook.listedWorkbooks}
            choice={workbook.workbookChoice}
            setChoice={(choice) => {
              workbook.setWorkbookChoice(choice)
              workbook.setWorkbookReceipt(null)
              onChoiceResetFeedback()
            }}
            loading={workbook.workbooks.isFetching || (workbook.readExactWorkbook && workbook.exactWorkbook.isFetching)}
            unavailable={workbook.workbooks.isError || (workbook.readExactWorkbook && workbook.exactWorkbook.isError)}
            disabled={operationBusy || !!workbook.workbookProposal}
            refresh={() => {
              void workbook.workbooks.refetch()
              if (workbook.readExactWorkbook) void workbook.exactWorkbook.refetch()
            }}
          />
          {workbook.workbookChoice === "new" && headers.length > 0 && !workbook.workbookProposal ? (
            <GuidedWorkbookKey
              name={workbook.workbookName ?? sourceFileName}
              setName={workbook.setWorkbookName}
              rowKey={workbook.workbookKeyColumn}
              setRowKey={workbook.setWorkbookKeyColumn}
              headers={headers}
              disabled={operationBusy}
              issues={workbook.workbookIssues}
            />
          ) : null}
          {workbook.linkedWorkbook && !workbook.workbookProposal ? (
            <section className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm" aria-label={t("settings.import.workbook.connection")}>
              <p>{t("settings.import.workbook.usingKey", { column: workbook.linkedWorkbook.rowKeyColumn })}</p>
              {workbook.workbookIssues.length ? (
                <ul className="list-disc space-y-1 pl-4 text-destructive">{workbook.workbookIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
              ) : null}
              {!operationBusy ? <WorkbookRemoteSource companyId={String(companyId)} workbookId={workbook.linkedWorkbook.id} onPulled={onPullFile} /> : null}
            </section>
          ) : null}
          {workbook.workbookProposal ? (
            <GuidedWorkbookRevision
              key={workbook.workbookProposal.proposalId}
              scope={sourceScopeKey}
              preview={workbook.workbookProposal}
              consent={workbook.workbookConsent}
              setConsent={workbook.setWorkbookConsent}
              apply={(digest) => void workbook.submitWorkbook(digest)}
              reset={workbook.discardWorkbookProposal}
              busy={operationBusy}
            />
          ) : null}
          {workbook.savedWorkbook?.fileName && workbook.workbookRowKey && !workbook.workbookProposal ? (
            <section className="space-y-2">
              <a className="text-sm text-primary underline-offset-4 hover:underline" href={workbook.approvedWorkbookSource}>
                {t("settings.import.workbook.downloadSource")}
              </a>
              {workbook.workbookReceipt?.jobId ? (
                <Link className="ml-3 text-sm text-primary underline-offset-4 hover:underline" href={`/settings/import-jobs/${workbook.workbookReceipt.jobId}?companyId=${companyId}`}>
                  {t("settings.import.workbook.openReceipt")}
                </Link>
              ) : null}
              <WorkbookWritebackPanel
                key={workbook.savedWorkbook.sourceSha256}
                companyId={String(companyId)}
                approvedSourcePath={workbook.approvedWorkbookSource}
                sourceFileName={workbook.savedWorkbook.fileName}
                expectedSourceSha256={workbook.savedWorkbook.sourceSha256}
                sheetName={workbook.savedWorkbook.sheetName ?? undefined}
                delimiter={workbook.savedWorkbook.sourceSha256 === sourceSha256 ? sourceDelimiter : undefined}
                matchHeader={workbook.workbookRowKey}
                records={workbook.savedWorkbook.rows.filter(({ status }) => status !== "missing").map(({ rowKey, orderId }) => ({ key: rowKey, recordId: orderId }))}
              />
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
