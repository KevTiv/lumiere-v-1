"use client"

import { useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { Button } from "@lumiere/ui/components/button"
import { buildCsvTemplate } from "@lumiere/ui/lib/csv-import-preview"
import { downloadCsv } from "@lumiere/ui/lib/export-csv"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { alphaImportCoverage } from "./alpha-import-discovery"
import type { DestinationGuideProps } from "./import-destination-guide"
import {
  destinationActions,
  destinationLabel,
  matchingDestinations,
  taskPreviewCapability,
} from "./import-destinations"

const modules = [...new Set(alphaImportCoverage.map((entry) => entry.module))].sort()

export default function ImportDestinationPicker(props: DestinationGuideProps) {
  const session = useErpSession()
  const profile = useWorkspaceProfile()
  const { currentUser, permissionsReady, isAdmin, checkPermission } = useRBAC()
  const [choice, setChoice] = useState("")
  const companyId = session.activeCompanyId
  if (
    !companyId ||
    !session.companyIds?.includes(companyId) ||
    !session.activeCompanyReady ||
    !session.identity ||
    !permissionsReady ||
    currentUser?.id !== session.identity ||
    (props.kind === "saved" &&
      (props.scope.identity !== session.identity ||
        props.scope.companyId !== companyId ||
        props.scope.organizationId !== session.organizationId))
  )
    return <p role="status">Check the operating company and current access before continuing.</p>

  const target = props.kind === "guided" ? props.target : props.review.targetEntity
  const capabilities = props.kind === "saved" ? props.capabilities : undefined
  const matches = matchingDestinations(target, capabilities)
  const entry =
    alphaImportCoverage.find((item) => item.id === choice) ??
    (matches.length === 1 ? matches[0] : undefined)
  const actions =
    entry &&
    destinationActions(entry, {
      companyId,
      profile,
      isAdmin: isAdmin(),
      allowed: (resource, action) => checkPermission(resource, action).allowed,
    })
  const preview = entry && taskPreviewCapability(entry, target, capabilities)
  const saved = entry?.savedTask
  const wizard = actions?.wizard
  const columns = actions?.columns

  return (
    <div className="mt-3 space-y-3">
      <label className="grid gap-1">
        <span>Destination</span>
        <select
          className="w-full rounded-md border bg-background p-2"
          value={entry?.id ?? ""}
          onChange={(event) => setChoice(event.currentTarget.value)}
        >
          <option value="" disabled>
            Choose an import destination
          </option>
          {matches.length > 0 && (
            <optgroup label="Related to this source">
              {matches.map((item) => (
                <option key={item.id} value={item.id}>
                  {destinationLabel(item)}
                </option>
              ))}
            </optgroup>
          )}
          {modules.map((module) => {
            const options = alphaImportCoverage.filter(
              (item) => item.module === module && !matches.includes(item),
            )
            return (
              options.length > 0 && (
                <optgroup key={module} label={module}>
                  {options.map((item) => (
                    <option key={item.id} value={item.id}>
                      {destinationLabel(item)}
                    </option>
                  ))}
                </optgroup>
              )
            )
          })}
        </select>
      </label>
      {entry && saved && (
        <div className="space-y-2" aria-live="polite">
          {"reason" in saved ? (
            <p>
              {saved.reason} {"recovery" in saved && saved.recovery}
            </p>
          ) : props.kind === "saved" && preview ? (
            <>
              <p>
                {preview.label} · Check {preview.requiredFacts.join(", ")}.
              </p>
              {!props.review.confirmed ? (
                <p>Review and confirm source rows before continuing.</p>
              ) : preview.readiness === "native_preview" ? (
                <p>Continue from the confirmed source rows below to prepare a native preview.</p>
              ) : (
                <Button type="button" variant="outline" size="sm" onClick={props.onPreview}>
                  Check eligible rows in task preview
                </Button>
              )}
            </>
          ) : (
            <p>Check this destination in a saved task with a matching source group.</p>
          )}
          {(actions?.owner || wizard) && entry.native.kind !== "none" && (
            <p className="text-muted-foreground">
              {entry.native.scope === "company"
                ? `Operating company · ${companyId}`
                : entry.native.scope === "organization_currency"
                  ? "Organization-wide data. Confirm the currency before importing."
                  : "This import affects records shared across the organization."}
            </p>
          )}
          {columns && (
            <div className="flex flex-wrap items-center gap-2">
              <p>Required CSV columns · {columns.required.join(", ")}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => downloadCsv(entry.id, buildCsvTemplate(columns))}
              >
                Download CSV template
              </Button>
            </div>
          )}
          {actions?.owner && (
            <a
              className="block text-primary underline"
              href={actions.owner.href}
              target="_blank"
              rel="noreferrer"
            >
              Review in {actions.owner.name}
            </a>
          )}
          {wizard &&
            (props.kind === "guided" ? (
              props.target === wizard.tableName ? (
                <p>{wizard.label} selected. Choose a file below.</p>
              ) : (
                <Button type="button" size="sm" onClick={() => props.onChoose(wizard.wizardKey)}>
                  Select {wizard.label} in guided import
                </Button>
              )
            ) : (
              !preview && (
                <a
                  className="block text-primary underline"
                  href={`/settings?section=imports&companyId=${companyId}#guided-import`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open a separate guided import and select {wizard.label}
                </a>
              )
            ))}
          {!actions?.owner && !actions?.wizard && !preview && (
            <p>No separate import is available here with the current access and profile.</p>
          )}
          {props.kind === "saved" && (actions?.owner || actions?.wizard) && (
            <p className="text-muted-foreground">
              Separate imports require their own source and permission checks. They do not transfer
              these decisions or complete this task. Check existing results before resubmitting any
              rows.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
