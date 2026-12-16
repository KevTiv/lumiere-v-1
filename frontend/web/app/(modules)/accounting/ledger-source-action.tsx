"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { apiFetch } from "@lumiere/query-hooks/http"
import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { DocumentViewerDialog } from "../../../components/document-viewer-dialog"
import { LedgerSourceAttach } from "./ledger-source-attach"
import {
  ledgerSourcePath,
  parseLedgerSourceLinks,
  sameLedgerSource,
  type LedgerSourceLink,
  type LedgerSourceScope,
} from "./ledger-source-links"

async function readSourceLinks(scope: LedgerSourceScope, signal: AbortSignal) {
  const response = await apiFetch(
    `${ledgerSourcePath(scope)}?companyId=${scope.companyId}`,
    { signal, cache: "no-store" },
  )
  if ([401, 403, 404].includes(response.status))
    return { data: [], canAttach: false }
  if (!response.ok) throw new Error("Could not load ledger source documents")
  return parseLedgerSourceLinks(await response.json(), scope)
}

function LedgerSourceLinks({
  scope,
  organizationId,
  authorization,
}: {
  scope: LedgerSourceScope
  organizationId: bigint
  authorization: string
}) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<LedgerSourceLink | null>(null)
  const [attaching, setAttaching] = useState(false)
  const sources = useQuery({
    queryKey: [
      "ledger-source-links",
      String(organizationId),
      authorization,
      scope,
    ],
    queryFn: ({ signal }) => readSourceLinks(scope, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })
  const links = sources.isError ? [] : (sources.data?.data ?? [])
  const preview =
    selected && links.find((link) => sameLedgerSource(link, selected))
  const open = async (link: LedgerSourceLink) => {
    setSelected(null)
    const refreshed = await sources.refetch()
    if (refreshed.isSuccess) {
      setSelected(
        refreshed.data.data.find((current) =>
          sameLedgerSource(current, link),
        ) ?? null,
      )
    }
  }
  return (
    <>
      {sources.isFetching ? (
        <p role="status">{t("businessHistory.sourcesLoading")}</p>
      ) : null}
      {sources.isError ? (
        <p role="alert">{t("businessHistory.sourcesError")}</p>
      ) : !sources.isFetching && links.length === 0 ? (
        <p role="status">
          {t("accounting.ledger.noViewableSources", {
            defaultValue: "No viewable source documents.",
          })}
        </p>
      ) : null}
      {links.length > 0 ? (
        <ul className="space-y-2">
          {links.map((link) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2"
              key={link.id}
            >
              <span className="break-words text-sm">
                {link.firstRow === link.lastRow
                  ? t("accounting.ledger.sourceRow", {
                      defaultValue: "{{sheet}} · row {{row}}",
                      sheet: link.sheet,
                      row: link.firstRow,
                    })
                  : t("accounting.ledger.sourceRows", {
                      defaultValue: "{{sheet}} · rows {{first}}–{{last}}",
                      sheet: link.sheet,
                      first: link.firstRow,
                      last: link.lastRow,
                    })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={sources.isFetching}
                onClick={() => void open(link)}
              >
                {t("accounting.ledger.viewSource", {
                  defaultValue: "View source",
                })}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {sources.isSuccess && sources.data.canAttach ? (
        attaching ? (
          <LedgerSourceAttach
            scope={scope}
            organizationId={organizationId}
            authorization={authorization}
            onCancel={() => setAttaching(false)}
            readBack={async (saved) => {
              const refreshed = await sources.refetch()
              const found =
                refreshed.isSuccess &&
                refreshed.data.data.some((item) =>
                  sameLedgerSource(item, saved),
                )
              if (found) setAttaching(false)
              return found
            }}
          />
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={sources.isFetching}
            onClick={() => setAttaching(true)}
          >
            {t("accounting.ledger.attachSource", {
              defaultValue: "Attach spreadsheet source",
            })}
          </Button>
        )
      ) : null}
      {preview ? (
        <DocumentViewerDialog
          organizationId={organizationId}
          documentId={preview.documentId}
          documentCompanyId={
            preview.documentCompanyId === null
              ? null
              : BigInt(preview.documentCompanyId)
          }
          versionId={preview.versionId}
          onOpenChange={(open) => {
            if (!open) setSelected(null)
          }}
        />
      ) : null}
    </>
  )
}

/** Resolve document links only when a user opens sources for an exact ledger record. */
export function LedgerSourceAction({
  resource,
  recordId,
  companyId,
  organizationId,
}: LedgerSourceScope & {
  organizationId: bigint
}) {
  const { t } = useTranslation()
  const session = useErpSession()
  const { currentUser, checkPermission, permissionsReady, policies, roles } =
    useRBAC()
  const [openedScope, setOpenedScope] = useState<string | null>(null)
  const authorization = JSON.stringify({ currentUser, policies, roles })
  const scopeKey = JSON.stringify([
    organizationId.toString(),
    companyId,
    recordId,
    resource,
    session.identity,
    authorization,
  ])
  const open = openedScope === scopeKey
  if (
    !validHistoryId(recordId) ||
    !validHistoryId(companyId) ||
    session.organizationId?.toString() !== organizationId.toString() ||
    session.activeCompanyReady !== true ||
    session.activeCompanyId?.toString() !== companyId ||
    !permissionsReady ||
    !session.identity ||
    currentUser?.id !== session.identity ||
    !checkPermission(resource, "read").allowed ||
    !checkPermission("document", "read").allowed ||
    !checkPermission("document_version", "read").allowed
  )
    return null
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpenedScope(next ? scopeKey : null)}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        {t("businessHistory.sources")}
      </DialogTrigger>
      <ErpModalContent onClick={(event) => event.stopPropagation()}>
        <ErpModalHeader>
          <DialogTitle>{t("businessHistory.sources")}</DialogTitle>
          <DialogDescription>
            {t("accounting.ledger.sourcesDescription", {
              defaultValue:
                "Document versions and rows linked to this ledger record by a reviewer.",
            })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {open ? (
            <LedgerSourceLinks
              key={scopeKey}
              organizationId={organizationId}
              authorization={authorization}
              scope={{ resource, companyId, recordId }}
            />
          ) : null}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}
