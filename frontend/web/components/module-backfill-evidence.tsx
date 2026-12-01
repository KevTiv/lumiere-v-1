'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { formattingLocale, useTranslation } from '@lumiere/i18n'
import { Button } from '@lumiere/ui/components/button'
import { apiFetch } from '@/lib/api-fetch'
import {
  loadAlphaObservationSource,
  type AlphaObservationSource,
} from '@/lib/alpha-observation-source'
import {
  inspectAlphaSalesEvidence,
  type AlphaSalesBlocker,
} from '@/lib/alpha-sales-evidence'
import {
  inspectAlphaWarehouseEvidence,
  type AlphaWarehouseEvidenceOptions,
  type WarehouseEvidenceBlocker,
} from '@/lib/alpha-warehouse-evidence'
import { importTaskHref } from '@/lib/import-task-navigation'
import type { BackfillModule } from '@/lib/module-backfill-navigation'
import {
  moduleBackfillSourceName,
  type ModuleBackfillRecord,
} from '@/lib/module-backfill-record'
import {
  AlphaEvidenceInspection,
  type AlphaEvidenceInspectionModel,
} from './alpha-evidence-inspection'
import { DocumentViewerDialog } from './document-viewer-dialog'

type PinnedSource = NonNullable<AlphaObservationSource['sourceEvidence']>
export type BackfillWarehouseContext = Pick<
  AlphaWarehouseEvidenceOptions,
  'setupStatus' | 'canReadCounts' | 'canReadLocations' | 'canReadWarehouses'
>

const salesBlockerKeys = {
  invalid_scope: 'moduleRecords.recordUnavailable',
  record_unavailable: 'moduleRecords.recordUnavailable',
  record_mismatch: 'moduleRecords.recordUnavailable',
  invalid_saved_facts: 'alphaEvidence.amountsNeedReview',
  source_review_unavailable: 'alphaEvidence.sourceUnverified',
  unit_unconfirmed: 'alphaEvidence.unitUnconfirmed',
  catalog_product_unconfirmed: 'alphaEvidence.productUnconfirmed',
  product_sku_unconfirmed: 'alphaEvidence.skuUnconfirmed',
  summary_only: 'alphaEvidence.summaryOnly',
} as const satisfies Record<AlphaSalesBlocker, string>

const warehouseBlockerKeys = {
  'source-version-unverified': 'alphaEvidence.sourceUnverified',
  'location-not-recorded': 'alphaEvidence.locationMissing',
  'references-unverified': 'alphaEvidence.countReferences',
  'count-access-required': 'alphaEvidence.countUnavailable',
  'setup-company-required': 'alphaEvidence.setupUnavailable',
  'setup-loading': 'common.loading',
  'setup-denied': 'alphaEvidence.setupUnavailable',
  'setup-unavailable': 'alphaEvidence.setupUnavailable',
  'setup-unverified': 'alphaEvidence.setupUnavailable',
  'setup-locations-required': 'alphaEvidence.locationRequired',
  'setup-first-warehouse': 'alphaEvidence.warehouseRequired',
  'setup-assisted-setup': 'alphaEvidence.warehouseRequired',
} as const satisfies Record<WarehouseEvidenceBlocker, string>

const warehouseStepKeys = {
  'stock-locations': 'alphaEvidence.openLocations',
  'warehouse-setup': 'alphaEvidence.openWarehouseSetup',
  'count-wizard': 'alphaEvidence.openCountWizard',
} as const

export function ModuleBackfillEvidence({
  record,
  module,
  companyId,
  organizationId,
  identity,
  taskId,
  warehouseContext,
}: {
  record: ModuleBackfillRecord
  module: BackfillModule
  companyId: number
  organizationId: number
  identity: string
  taskId?: string
  warehouseContext?: BackfillWarehouseContext
}) {
  const { t, i18n } = useTranslation()
  const [preview, setPreview] = useState<PinnedSource | null>(null)
  const [opening, setOpening] = useState(false)
  const [openFailed, setOpenFailed] = useState(false)
  const warehouse =
    module === 'warehouse'
      ? inspectAlphaWarehouseEvidence(record, {
          ...warehouseContext,
          companyId,
        })
      : null
  const sales =
    module === 'warehouse'
      ? null
      : inspectAlphaSalesEvidence({
          companyId,
          module,
          recordId: record.id,
          record,
          taskId,
        })
  const reviewHref = warehouse?.source.reviewHref ?? sales?.source?.href
  const origin = useQuery({
    queryKey: [
      'alpha-observation-source',
      organizationId,
      companyId,
      identity,
      module,
      record.id,
      record.sourceRevision,
      taskId,
    ],
    queryFn: ({ signal }) =>
      loadAlphaObservationSource(
        apiFetch,
        { companyId, module, taskId },
        record,
        signal,
      ),
    enabled: Boolean(reviewHref),
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
  })
  const pinned = origin.isSuccess ? origin.data.sourceEvidence : null
  const blockers = [
    ...(warehouse?.blockers
      .filter((blocker) => blocker !== 'source-version-unverified')
      .map((blocker) => t(warehouseBlockerKeys[blocker])) ?? []),
    ...(sales?.blockers
      .filter((blocker) => blocker !== 'source_review_unavailable')
      .map((blocker) => t(salesBlockerKeys[blocker])) ?? []),
    ...(!pinned && (!origin.isPending || !reviewHref)
      ? [t('alphaEvidence.sourceUnverified')]
      : []),
    ...(openFailed ? [t('alphaEvidence.sourceOpenFailed')] : []),
  ]
  if (!warehouse && !sales?.facts)
    blockers.push(t('moduleRecords.recordUnavailable'))

  const originatingTask =
    (origin.isSuccess ? origin.data.sourceTaskId : null) ?? taskId
  const next = warehouse?.next
    ? {
        href: warehouse.next.href,
        label: t(warehouseStepKeys[warehouse.next.kind]),
      }
    : originatingTask && /^[a-f0-9]{32}$/.test(originatingTask)
      ? {
          href: importTaskHref({
            companyId,
            taskId: originatingTask,
            view: 'results',
          }),
          label: t('settings.importOperator.openResults'),
        }
      : undefined

  const locale = formattingLocale(i18n.language)
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const formatDay = (day: string) => {
    const value = new Date(`${day}T00:00:00Z`)
    return Number.isFinite(value.getTime()) ? date.format(value) : '—'
  }
  const period =
    record.periodStart === record.periodEnd
      ? formatDay(record.periodStart)
      : `${formatDay(record.periodStart)} – ${formatDay(record.periodEnd)}`
  const saved = record.savedAt ? new Date(record.savedAt) : null
  const facts = [
    {
      label: t(
        module === 'warehouse'
          ? 'moduleRecords.countDate'
          : module === 'shop_sales'
            ? 'moduleRecords.saleDate'
            : 'moduleRecords.period',
      ),
      value: period,
    },
  ]
  if (saved && Number.isFinite(saved.getTime())) {
    facts.push({
      label: t('moduleRecords.savedAt'),
      value: new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(saved),
    })
  }
  if (warehouse) {
    facts.push({
      label: t('alphaEvidence.currentStock'),
      value: t('alphaEvidence.currentStockUnverified'),
    })
  }

  const evidence: AlphaEvidenceInspectionModel = {
    state: blockers.length ? 'blocked' : 'observed',
    facts,
    blockers: [...new Set(blockers)],
    next,
    source: reviewHref
      ? {
          href: reviewHref,
          label: `${t('moduleRecords.sourceRow', {
            file: moduleBackfillSourceName(record),
            row: record.sourceRow,
          })} · ${t('moduleRecords.sourceRevision', { revision: record.sourceRevision })}`,
          action: pinned ? (
            <Button
              variant="outline"
              size="sm"
              disabled={opening}
              onClick={async () => {
                setOpening(true)
                setOpenFailed(false)
                try {
                  const result = await origin.refetch()
                  if (result.isSuccess && result.data.sourceEvidence) {
                    setPreview(result.data.sourceEvidence)
                  } else {
                    setOpenFailed(true)
                  }
                } finally {
                  setOpening(false)
                }
              }}
            >
              {opening
                ? t('common.loading')
                : t('alphaEvidence.openPinnedDocument')}
            </Button>
          ) : undefined,
        }
      : undefined,
  }

  return (
    <>
      <AlphaEvidenceInspection evidence={evidence} />
      {preview && (
        <DocumentViewerDialog
          organizationId={BigInt(organizationId)}
          documentCompanyId={
            preview.documentCompanyId === null
              ? null
              : BigInt(preview.documentCompanyId)
          }
          documentId={preview.documentId}
          versionId={preview.versionId}
          onOpenChange={(open) => {
            if (!open) setPreview(null)
          }}
        />
      )}
    </>
  )
}
