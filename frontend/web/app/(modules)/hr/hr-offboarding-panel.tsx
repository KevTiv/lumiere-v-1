"use client"

import { useMemo } from "react"
import { FileCheck, KeyRound, Laptop } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import type { QueryResourceState } from "@lumiere/api-client"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "@lumiere/ui/components/process-tree"
import {
  offboardingForEmployee,
  type OffboardingItemKey,
} from "@lumiere/query-hooks/hooks/hr-allocations"

type Row = Record<string, unknown>

const ITEM_LABELS: Record<OffboardingItemKey, { key: string; defaultValue: string }> = {
  assetsReturned: { key: "hr.offboarding.items.assetsReturned", defaultValue: "Assets returned" },
  accessRevoked: { key: "hr.offboarding.items.accessRevoked", defaultValue: "Access revoked" },
  docsCollected: { key: "hr.offboarding.items.docsCollected", defaultValue: "Documents collected" },
}

function itemIcon(key: OffboardingItemKey) {
  switch (key) {
    case "assetsReturned":
      return <Laptop />
    case "accessRevoked":
      return <KeyRound />
    case "docsCollected":
      return <FileCheck />
  }
}

interface HrOffboardingPanelProps {
  state: QueryResourceState<Row> | undefined
  isLoading: boolean
  isError: boolean
  employeeId: number
}

/** Employee record sheet tab — read-only offboarding checklist items and completion state. */
export function HrOffboardingPanel({ state, isLoading, isError, employeeId }: HrOffboardingPanelProps) {
  const { t } = useTranslation()
  const view = useMemo(
    () => (state && state.status === "ready" ? offboardingForEmployee(state.rows, employeeId) : undefined),
    [state, employeeId],
  )

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t("common.loading", { defaultValue: "Loading…" })}</p>
  }
  if (isError || state?.status === "unavailable") {
    return (
      <p className="text-sm text-destructive" role="alert">
        {t("hr.offboarding.loadError", { defaultValue: "Could not load the offboarding checklist." })}
      </p>
    )
  }
  if (!view) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("hr.offboarding.empty", { defaultValue: "No offboarding checklist for this employee." })}
      </p>
    )
  }

  const progressText = view.complete
    ? t("hr.offboarding.complete", { defaultValue: "Offboarding complete" })
    : t("hr.offboarding.progress", {
        defaultValue: "{{done}} of {{total}} steps done",
        done: view.doneCount,
        total: view.total,
      })

  return (
    <div data-testid="hr-offboarding-panel">
      <ProcessCard>
        <ProcessGroup
          monogram="HR"
          tone={view.complete ? "success" : "warning"}
          title={progressText}
          status={view.complete ? "done" : "attention"}
          statusLabel={
            view.complete
              ? t("hr.offboarding.done", { defaultValue: "Done" })
              : t("hr.offboarding.pending", { defaultValue: "Pending" })
          }
          defaultOpen
        >
          <ProcessBranch title={progressText}>
            {view.items.map((item) => (
              <ProcessStep
                key={item.key}
                icon={itemIcon(item.key)}
                iconTone={item.done ? "success" : "warning"}
                title={t(ITEM_LABELS[item.key].key, { defaultValue: ITEM_LABELS[item.key].defaultValue })}
                detail={item.notes || undefined}
                status={item.done ? "done" : "attention"}
                statusLabel={
                  item.done
                    ? t("hr.offboarding.done", { defaultValue: "Done" })
                    : t("hr.offboarding.pending", { defaultValue: "Pending" })
                }
              />
            ))}
          </ProcessBranch>
        </ProcessGroup>
      </ProcessCard>
    </div>
  )
}
