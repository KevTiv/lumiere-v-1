"use client"

import { manufacturingOrderState, manufacturingWorkorderState } from "@lumiere/erp-shared/state-registry"
import { useEffect, useMemo, useState } from "react"
import type { TFunction } from "i18next"
import {
  FormModal,
  manufacturingOrderRowActionForm,
  manufacturingBomRowActionForm,
  manufacturingWorkorderRowActionForm,
  manufacturingWorkcenterRowActionForm,
} from "@lumiere/ui"
import type { ManufacturingMutations } from "@lumiere/query-hooks/hooks/manufacturing"
import type { ResolvedOperationEffectOutcome } from "@lumiere/query-hooks/hooks/operation-effect"
import type { QualityCheck } from "@lumiere/stdb/types"
import type { ResourceQueryRowMap } from "@lumiere/stdb/resource-reads"
import { withLinkedPickers } from "@/lib/linked-options"
import type { QueryRows } from "@/lib/query-fetch"
import { bomQuantityPreview, type BomPreviewSource } from "./bom-quantity-preview"
import { submitManufacturingRowAction } from "@/lib/manufacturing-row-action-submit"

type TabEntity = "orders" | "boms" | "workorders" | "workcenters"

export interface ManufacturingRowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onActionResult?: (outcome: ResolvedOperationEffectOutcome) => void;
  tabId: string | null;
  row: Record<string, unknown> | null;
  bomPreviewSource?: BomPreviewSource;
  workcenters: QueryRows;
  workcenterCostRates?: ResourceQueryRowMap["mrp-workcenter-cost-rates"][];
  iotDevices: QueryRows;
  iotReferenceStatus?: string;
  qualityChecks: QualityCheck[];
  productOptions: Array<{ value: string; label: string; disabled?: boolean }>;
  /** Routing operations of the active company, for the steps that must finish first. */
  routingOperationOptions?: Array<{ value: string; label: string }>;
  /** Records to choose from for the fields that store an ID, keyed by field name. */
  linkedOptions?: Parameters<typeof withLinkedPickers>[1];
  mutations: ManufacturingMutations;
  t: TFunction;
}

function rowId(row: Record<string, unknown>): string {
  const v = row.id
  return v != null ? String(v) : ""
}

function workcenterIdOnDevice(d: Record<string, unknown>): string {
  const w = d.workcenterId ?? d.workcenter_id
  return w != null && String(w) !== "" ? String(w) : ""
}

export function ManufacturingRowDialog({
  open,
  onOpenChange,
  onActionResult,
  tabId,
  row,
  bomPreviewSource,
  workcenters,
  workcenterCostRates,
  iotDevices,
  iotReferenceStatus,
  qualityChecks,
  productOptions,
  routingOperationOptions,
  linkedOptions,
  mutations,
  t,
}: ManufacturingRowDialogProps) {
  const [submitError, setSubmitError] = useState<string | null>(null)
  const entity = tabId as TabEntity | null
  const id = row ? rowId(row) : ""
  const state = entity === "orders" ? manufacturingOrderState.id(row?.state)
    : entity === "workorders" ? manufacturingWorkorderState.id(row?.state) : undefined

  useEffect(() => {
    if (open) setSubmitError(null)
  }, [open, tabId, id])

  const workcenterOptions = useMemo(
    () =>
      workcenters
        .map((w) => ({
          value: String(w.id ?? ""),
          label: String(w.name ?? w.code ?? `WC ${w.id}`),
        }))
        .filter((o) => o.value !== ""),
    [workcenters],
  )

  const iotDeviceOptions = useMemo(() => {
    if (iotReferenceStatus) {
      return [{ value: "", label: `IoT devices: ${iotReferenceStatus}`, disabled: true as const }]
    }
    const sorted = [...iotDevices].sort((a, b) =>
      String(a.name ?? "").localeCompare(String(b.name ?? "")),
    )
    const opts = sorted
      .map((d) => {
        const id = d.id != null ? String(d.id) : ""
        const ident = String(d.identifier ?? id)
        const name = String(d.name ?? t("manufacturing.rowActions.iotDeviceUntitled"))
        return { value: id, label: ident ? `${name} (${ident})` : name }
      })
      .filter((o) => o.value !== "")
    if (opts.length > 0) return opts
    return [{ value: "", label: t("manufacturing.rowActions.noIotDevices"), disabled: true as const }]
  }, [iotDevices, iotReferenceStatus, t])

  const linkedDeviceIdForWc = useMemo(() => {
    if (!row || entity !== "workcenters") return ""
    const wid = rowId(row)
    const linked = iotDevices.find((d) => workcenterIdOnDevice(d as Record<string, unknown>) === wid)
    const lid = linked?.id
    return lid != null ? String(lid) : ""
  }, [row, entity, iotDevices])

  const formConfig = useMemo(() => {
    if (!row || !entity) return null
    if (entity === "orders") {
      if (!manufacturingOrderState.isId(state)) return null
      const pq = row.productQty
      const qp = row.qtyProduced
      const defaultProduceQty =
        pq != null && qp != null
          ? Math.max(0.0001, Number(pq) - Number(qp) || 1)
          : 1
      return manufacturingOrderRowActionForm(t, {
        recordId: id,
        state,
        defaultProduceQty,
        workcenterOptions,
      });
    }
    if (entity === "boms") {
      return manufacturingBomRowActionForm(t, {
        recordId: id,
        defaultProductQty: Number(row.productQty ?? 1) || 1,
        productOptions,
      });
    }
    if (entity === 'workorders') {
      if (state !== "Ready" && state !== "Pending" && state !== "Progress") return null
      const workcenterId = String(row.workcenterId ?? row.workcenter_id ?? '');
      const qualityCheck = qualityChecks.find(
        (check) => String(check.workorderId ?? '') === id,
      );
      return manufacturingWorkorderRowActionForm(t, {
        recordId: id,
        state,
        workcenterId,
        qualityCheckId:
          qualityCheck?.id != null ? String(qualityCheck.id) : undefined,
        qualityState: String(
          qualityCheck?.qualityState ?? 'none',
        ),
      });
    }
    if (entity === "workcenters") {
      return manufacturingWorkcenterRowActionForm(t, {
        recordId: id,
        defaultName: String(row.name ?? ""),
        iotDeviceOptions,
        routingOperationOptions,
        linkedDeviceId: linkedDeviceIdForWc || undefined,
        defaultHourlyRate: workcenterCostRates?.find(rate => String(rate.workcenterId) === id)?.hourlyRate,
      })
    }
    return null;
  }, [
    row,
    entity,
    id,
    state,
    t,
    workcenterOptions,
    workcenterCostRates,
    iotDeviceOptions,
    linkedDeviceIdForWc,
    qualityChecks,
    productOptions,
    routingOperationOptions,
  ]);

  if (!formConfig || !tabId) return null

  return (
    <div data-testid="manufacturing-row-dialog">
      <FormModal
        key={`${tabId}-${id}-${state}-${open}`}
        open={open}
        onOpenChange={onOpenChange}
        config={linkedOptions ? withLinkedPickers(formConfig, linkedOptions) : formConfig}
        closeOnSubmit={false}
        submitError={submitError}
        renderPreview={entity === "boms" && row && bomPreviewSource
          ? (values) => bomQuantityPreview(t, bomPreviewSource, row, values)
          : undefined}
        onSubmit={async (data) => {
          setSubmitError(null)
          try {
            const outcome = await submitManufacturingRowAction(tabId, data, mutations)
            if (outcome) onActionResult?.(outcome)
            onOpenChange(false)
          } catch (e) {
            setSubmitError(e instanceof Error ? e.message : String(e))
          }
        }}
      />
    </div>
  )
}
