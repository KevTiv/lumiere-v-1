"use client"

import {
  contactRowLabel,
  detectContactDuplicatePairs,
  type ContactDuplicatePair,
} from "./contact-duplicate-detection"
import { useTranslation } from "@lumiere/i18n"
import { contactPrimaryLabel } from "@lumiere/stdb/read-models"
import {
  useFindDuplicateContacts,
  useMergeContacts,
} from "@lumiere/query-hooks/hooks/crm"
import { Button } from "@lumiere/ui/components/button"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { FormModal } from "@lumiere/ui/forms/form-modal"
import { mergeContactsForm } from "@lumiere/ui/lib/crm-form-configs"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useCallback, useMemo, useState } from "react"

type Props = {
  organizationId: number
  companyId: bigint
  contacts: Record<string, unknown>[]
  state: ModuleDataState
}

function pairKey(pair: ContactDuplicatePair): string {
  return `${pair.contactIdA}:${pair.contactIdB}`
}

function selectionKey(pair: ContactDuplicatePair) {
  return JSON.stringify([pairKey(pair), pair.matchReason, contactRowLabel(pair.contactA), contactRowLabel(pair.contactB)])
}

export function CrmDuplicateContacts(props: Props) {
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  const { t } = useTranslation()
  if (permissionsReady === false || props.state.status === "loading") return <p role="status">{t("common.loading")}</p>
  if (!checkPermission("contact", "read").allowed) return <p role="status">{t("common.recordsDenied")}</p>
  if (props.state.status !== "ready") return <ModuleDataNotice state={props.state} />
  return <DuplicatePairs key={`${currentUser?.id}:${props.organizationId}:${props.companyId}`} {...props} />
}

function DuplicatePairs({ organizationId, companyId, contacts }: Props) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const canMerge = checkPermission("contact", "write").allowed
  const orgId = BigInt(organizationId)
  const findDuplicates = useFindDuplicateContacts(orgId)
  const mergeContacts = useMergeContacts(orgId, { companyId })

  const pairs = useMemo(
    () => detectContactDuplicatePairs(contacts, { companyId, organizationId: orgId }),
    [contacts, companyId, orgId],
  )

  // Keep the selection tied to the exact pair the operator opened. A refresh
  // must never leave a stale or newly restricted contact in the merge dialog.
  const [selected, setSelected] = useState<string | null>(null)
  const mergePair = canMerge && selected && pairs.find(pair => selectionKey(pair) === selected)
  if (selected && !mergePair) setSelected(null)

  const survivorOptions = useMemo(() => {
    if (!mergePair) return []
    return [
      {
        value: mergePair.contactIdA,
        label: `#${mergePair.contactIdA} · ${contactRowLabel(mergePair.contactA)}`,
      },
      {
        value: mergePair.contactIdB,
        label: `#${mergePair.contactIdB} · ${contactRowLabel(mergePair.contactB)}`,
      },
    ]
  }, [mergePair])

  const mergeForm = useMemo(
    () => mergeContactsForm(t, survivorOptions),
    [t, survivorOptions],
  )

  const handleScan = useCallback(() => {
    if (companyId > 0n) findDuplicates.mutate(companyId)
  }, [findDuplicates, companyId])

  const handleMergeSubmit = useCallback(
    async (data: Record<string, unknown>) => {
      if (!mergePair || !canMerge) return
      const targetId = String(data.targetContactId ?? "")
      if (targetId !== mergePair.contactIdA && targetId !== mergePair.contactIdB) {
        throw new Error(t("crm.forms.mergeContacts.chooseContact", { defaultValue: "Choose a contact from this pair to keep." }))
      }
      const sourceId =
        targetId === mergePair.contactIdA
          ? mergePair.contactIdB
          : mergePair.contactIdA
      await mergeContacts.mutateAsync({
        sourceContactId: BigInt(sourceId),
        targetContactId: BigInt(targetId),
      })
      setSelected(null)
    },
    [mergeContacts, mergePair, canMerge, t],
  )

  return (
    <div className="space-y-4" data-testid="crm-duplicate-contacts">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("crm.duplicates.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("crm.duplicates.description")}</p>
        </div>
        <Button
          variant="outline"
          onClick={handleScan}
          disabled={findDuplicates.isPending || companyId === 0n}
          data-testid="crm-duplicates-scan"
        >
          {findDuplicates.isPending
            ? t("crm.duplicates.scanning")
            : t("crm.duplicates.scan")}
        </Button>
      </div>

      {pairs.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="crm-duplicates-empty">
          {t("crm.duplicates.empty")}
        </p>
      ) : (
        <ul className="divide-y rounded-(--panel-radius) border" data-testid="crm-duplicates-list">
          {pairs.map((pair) => (
            <li
              key={pairKey(pair)}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              data-testid={`crm-duplicate-pair-${pair.contactIdA}-${pair.contactIdB}`}
            >
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">
                  #{pair.contactIdA} · {contactPrimaryLabel(pair.contactA)} ↔ #{pair.contactIdB} · {contactPrimaryLabel(pair.contactB)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("crm.duplicates.matchReason", { reason: pair.matchReason })}
                </p>
              </div>
              <Button
                size="sm"
                disabled={!canMerge}
                onClick={() => setSelected(selectionKey(pair))}
                data-testid={`crm-duplicate-merge-${pair.contactIdA}-${pair.contactIdB}`}
              >
                {t("crm.duplicates.merge")}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {mergePair && <FormModal
        key={pairKey(mergePair)}
        draft={false}
        open
        onOpenChange={(open) => !open && setSelected(null)}
        config={mergeForm}
        isPending={mergeContacts.isPending}
        renderPreview={({ targetContactId }) => {
          const keep = survivorOptions.find(option => option.value === targetContactId)
          const archive = survivorOptions.find(option => option !== keep)
          if (!keep || !archive) return <p className="text-sm text-muted-foreground">{t("crm.forms.mergeContacts.chooseContact")}</p>
          return <HistoryFieldDiff
            beforeLabel={t("crm.forms.mergeContacts.archive")}
            afterLabel={t("crm.forms.mergeContacts.keep")}
            fields={[{
              id: "contacts",
              label: t("crm.forms.mergeContacts.title"),
              before: { kind: "value", value: archive.label },
              after: { kind: "value", value: keep.label },
            }]}
          />
        }}
        onSubmit={handleMergeSubmit}
      />}
    </div>
  )
}
