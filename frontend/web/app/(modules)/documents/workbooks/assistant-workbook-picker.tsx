"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { ErpModal } from "@lumiere/ui/components/erp-modal"
import { prepareWorkbookReview } from "@/lib/assistant-workbook-review"
import { workbookImportHref } from "@/lib/sales-workbook-activity"
import { WorkbookDirectory, type DirectoryScope, type WorkbookSelection } from "./workbook-directory"

type Review = Awaited<ReturnType<typeof prepareWorkbookReview>>
type Selection = { book: WorkbookSelection; result?: Review; failed?: boolean }

// This picker is keyed by actor, organization, company and chat. No selection
// is carried over to a different account, company or conversation.
export function AssistantWorkbookPicker({ context }: { context: DirectoryScope }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  function dismiss() {
    pending.current?.abort()
    pending.current = null
    setSelection(undefined)
    setOpen(false)
  }

  async function prepare(book: WorkbookSelection) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setSelection({ book })
    try {
      const result = await prepareWorkbookReview(context.companyId, book.id, controller.signal, book.revision)
      if (!controller.signal.aborted) setSelection({ book, result })
    } catch {
      if (!controller.signal.aborted) setSelection({ book, failed: true })
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }

  return (
    <>
      <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(true)}>
        {t("workbookActivity.chooseForReview")}
      </Button>
      {open && (
        <ErpModal
          open
          size="form"
          onOpenChange={(value) => {
            if (!value) dismiss()
          }}
          title={t("workbookActivity.title")}
          description={t("workbookActivity.reviewOnly")}
        >
          {!selection ? (
            <WorkbookDirectory context={context} onPrepare={prepare} />
          ) : (
            <section className="space-y-3">
              <h3 className="break-all font-semibold">{selection.book.name}</h3>
              {selection.failed ? (
                <p role="alert">{t("workbookActivity.reviewFailed")}</p>
              ) : !selection.result ? (
                <p role="status">{t("workbookActivity.preparing")}</p>
              ) : selection.result.status === "unchanged" ? (
                <p role="status">{t("workbookActivity.unchanged")}</p>
              ) : (
                <Link
                  className="text-primary underline"
                  onClick={dismiss}
                  href={workbookImportHref(
                    context.companyId,
                    selection.book.id,
                    selection.result.proposal.proposalId,
                  )}
                >
                  {t("workbookActivity.reviewProposal")}
                </Link>
              )}
              {(selection.failed || selection.result) && (
                <div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setSelection(undefined)}>
                    {t("workbookActivity.backToFiles")}
                  </Button>
                </div>
              )}
            </section>
          )}
        </ErpModal>
      )}
    </>
  )
}
