'use client'

import { useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useErpSession } from '@lumiere/erp-session'
import {
  historyPeriodDates,
  type HistoryPeriod,
} from '@lumiere/erp-shared/history-period'
import { formattingLocale, useTranslation } from '@lumiere/i18n'
import { sourceReviewHistoryHref } from '@lumiere/query-hooks/hooks/source-review-navigation'
import { Button } from '@lumiere/ui/components/button'
import { HistoryPeriodSelect } from '@lumiere/ui/components/history-period-select'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@lumiere/ui/components/sheet'
import { HistoryFieldDiff } from '@lumiere/ui/entity-views/history-field-diff'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumiere/ui/components/table'
import { useRBAC } from '@lumiere/ui/lib/rbac-context'
import { apiFetch } from '@/lib/api-fetch'
import {
  isModuleBackfillRecordId,
  moduleBackfillRecordHref,
  moduleBackfillReadScope,
  type BackfillModule,
} from '@/lib/module-backfill-navigation'
import {
  moduleBackfillProductLabel,
  moduleBackfillSavedFields,
  moduleBackfillRecordKind,
  moduleBackfillSourceName,
  type ModuleBackfillRecord,
} from '@/lib/module-backfill-record'
import { ModuleBackfillEvidence, type BackfillWarehouseContext } from './module-backfill-evidence'

type Page = {
  data: ModuleBackfillRecord[]
  nextBeforeId: string | null
}

async function loadRecords(
  module: BackfillModule,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<Page> {
  const response = await apiFetch(
    `/api/module-backfill/${module}?${params}`,
    { signal, cache: 'no-store' },
  )
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

function useModuleBackfillReadScope(organizationId: number) {
  const session = useErpSession()
  const { isAdmin, permissionsReady } = useRBAC()
  return moduleBackfillReadScope(session, organizationId, permissionsReady === true && isAdmin())
}

export function useCanReadModuleBackfill(organizationId: number) {
  return useModuleBackfillReadScope(organizationId) !== null
}

export function ModuleBackfillRecords({
  organizationId,
  module,
  warehouseContext,
}: {
  organizationId: number
  module: BackfillModule
  warehouseContext?: BackfillWarehouseContext
}) {
  const scope = useModuleBackfillReadScope(organizationId)
  if (!scope) return null
  const { companyId, identity } = scope

  return (
    <Records
      key={`${identity}:${organizationId}:${companyId}:${module}`}
      organizationId={organizationId}
      companyId={companyId}
      identity={identity}
      module={module}
      warehouseContext={warehouseContext}
    />
  )
}

function Records({
  organizationId,
  companyId,
  identity,
  module,
  warehouseContext,
}: {
  organizationId: number
  companyId: number
  identity: string
  module: BackfillModule
  warehouseContext?: BackfillWarehouseContext
}) {
  const { t, i18n } = useTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams()
  const taskId = search.get('backfillTask')
  const recordId = search.get('backfillRecord')
  const historyTrigger = useRef<HTMLAnchorElement | null>(null)
  const validRecordId = isModuleBackfillRecordId(recordId) ? recordId : null
  const otherCompany =
    (!!taskId || recordId !== null) &&
    search.get('backfillCompany') !== String(companyId)
  const [period, setPeriod] = useState<HistoryPeriod>('all')
  const { from, through } = historyPeriodDates(period)
  const records = useInfiniteQuery({
    queryKey: [
      'module-backfill',
      organizationId,
      companyId,
      identity,
      module,
      taskId,
      from,
      through,
    ],
    enabled: !otherCompany,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ companyId: String(companyId) })
      if (taskId) params.set('taskId', taskId)
      if (from) params.set('from', from)
      if (through) params.set('through', through)
      if (pageParam) params.set('beforeId', pageParam)
      return loadRecords(module, params, signal)
    },
    getNextPageParam: (last) => last.nextBeforeId ?? undefined,
    retry: false,
    refetchOnMount: 'always',
  })
  const selected = useQuery({
    queryKey: [
      'module-backfill',
      organizationId,
      companyId,
      identity,
      module,
      'record',
      validRecordId,
      taskId,
    ],
    enabled: !otherCompany && validRecordId !== null,
    queryFn: async ({ signal }) => {
      if (!validRecordId) return null
      const params = new URLSearchParams({
        companyId: String(companyId),
        recordId: validRecordId,
      })
      if (taskId) params.set('taskId', taskId)
      const { data } = await loadRecords(module, params, signal)
      return data.length === 1 &&
        data[0]?.id === validRecordId &&
        data[0].facts.kind === moduleBackfillRecordKind[module]
        ? data[0]
        : null
    },
    retry: false,
    refetchOnMount: 'always',
  })
  const title = t({
    sales: 'moduleRecords.sales',
    shop_sales: 'moduleRecords.shopSales',
    warehouse: 'moduleRecords.warehouse',
  }[module])
  const rows = records.data?.pages.flatMap((page) => page.data) ?? []
  const dateFormatter = new Intl.DateTimeFormat(
    formattingLocale(i18n.language),
    {
      dateStyle: 'medium',
      timeZone: 'UTC',
    },
  )
  const formatDate = (day: string) =>
    dateFormatter.format(new Date(`${day}T00:00:00Z`))
  const clearSelection = (showAll = false) => {
    const params = new URLSearchParams(search.toString())
    params.delete('backfillRecord')
    if (showAll) params.delete('backfillTask')
    if (!params.has('backfillTask')) params.delete('backfillCompany')
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }

  if (otherCompany) {
    return (
      <div className="space-y-3">
        <p role="status" className="text-sm">
          {t('moduleRecords.otherCompany')}
        </p>
        <Button type="button" variant="outline" onClick={() => clearSelection(true)}>
          {t('moduleRecords.showAll')}
        </Button>
      </div>
    )
  }

  return (
    <div className="min-w-0 space-y-3" aria-busy={records.isPending}>
      <div className="flex flex-wrap items-end gap-2">
        <HistoryPeriodSelect value={period} onChange={setPeriod} />
        {taskId && (
          <Button type="button" variant="outline" onClick={() => clearSelection(true)}>
            {t('moduleRecords.showAll')}
          </Button>
        )}
      </div>
      {records.isPending && <p role="status">{t('common.loading')}</p>}
      {records.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <p>{t('moduleRecords.loadError')}</p>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              void (records.isFetchNextPageError
                ? records.fetchNextPage()
                : records.refetch())
            }
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {records.isSuccess && rows.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            period === 'all' && !taskId
              ? ({
                  sales: 'moduleRecords.emptySales',
                  shop_sales: 'moduleRecords.emptyShopSales',
                  warehouse: 'moduleRecords.emptyCounts',
                } as const)[module]
              : 'moduleRecords.emptyFiltered',
          )}
        </p>
      )}
      {rows.length > 0 &&
        (!records.isError || records.isFetchNextPageError) && (
          <Table viewportLabel={title} pagination={false}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t(
                    {
                      sales: 'moduleRecords.period',
                      shop_sales: 'moduleRecords.saleDate',
                      warehouse: 'moduleRecords.countDate',
                    }[module],
                  )}
                </TableHead>
                {module !== 'warehouse' && (
                  <TableHead scope="col">
                    {t(module === 'sales' ? 'moduleRecords.customer' : 'moduleRecords.shop')}
                  </TableHead>
                )}
                <TableHead scope="col">{t('moduleRecords.product')}</TableHead>
                {module !== 'warehouse' ? (
                  <>
                    <TableHead scope="col" className="text-right">
                      {t('moduleRecords.quantity')}
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      {t('moduleRecords.unitPrice')}
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      {t('moduleRecords.reportedTotal')}
                    </TableHead>
                    {module === 'sales' && (
                      <TableHead scope="col">
                        {t('moduleRecords.paymentComment')}
                      </TableHead>
                    )}
                  </>
                ) : (
                  <>
                    <TableHead scope="col" className="text-right">
                      {t('moduleRecords.pieces')}
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      {t('moduleRecords.kilograms')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('moduleRecords.location')}
                    </TableHead>
                  </>
                )}
                <TableHead scope="col">{t('moduleRecords.source')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ id, periodStart, periodEnd, facts, ...source }) => (
                <TableRow key={id}>
                  <TableCell>
                    <time dateTime={periodStart}>
                      {formatDate(periodStart)}
                    </time>
                    {periodStart !== periodEnd && (
                      <>
                        {' '}
                        –{' '}
                        <time dateTime={periodEnd}>
                          {formatDate(periodEnd)}
                        </time>
                      </>
                    )}
                  </TableCell>
                  {facts.kind !== 'warehouse' ? (
                    <>
                      <TableCell>{facts.kind === 'sales' ? facts.customer : facts.shop}</TableCell>
                      <TableCell>
                        {moduleBackfillProductLabel(facts)}
                        {facts.kind === 'shop_sale' && facts.sku && (
                          <span className="block text-xs text-muted-foreground">
                            {t('moduleRecords.sku')} {facts.sku}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {[facts.quantity, facts.unit].filter(Boolean).join(' ')}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {facts.unitPrice} {facts.currency}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {facts.amount} {facts.currency}
                      </TableCell>
                      {facts.kind === 'sales' && (
                        <TableCell>{facts.reportedPayment ?? '—'}</TableCell>
                      )}
                    </>
                  ) : (
                    <>
                      <TableCell>{facts.product}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {facts.pieces}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {facts.kilograms}
                      </TableCell>
                      <TableCell>{facts.location ?? '—'}</TableCell>
                    </>
                  )}
                  <TableCell className="max-w-[16rem] whitespace-normal [overflow-wrap:anywhere]">
                    <a
                      className="underline underline-offset-4"
                      href={sourceReviewHistoryHref(String(companyId), {
                        batchId: source.batchId,
                        itemId: source.itemId,
                        revision: source.sourceRevision,
                      })}
                    >
                      {t('moduleRecords.sourceRow', {
                        file: moduleBackfillSourceName(source),
                        row: source.sourceRow,
                      })}
                    </a>
                    <div className="mt-1">
                      <Link
                        className="underline underline-offset-4"
                        href={moduleBackfillRecordHref(
                          module,
                          { companyId, recordId: id, taskId: taskId ?? undefined },
                          search.toString(),
                        )}
                        scroll={false}
                        prefetch={false}
                        onClick={(event) => {
                          historyTrigger.current = event.currentTarget
                        }}
                        aria-label={t('moduleRecords.recordHistoryLabel', {
                          file: moduleBackfillSourceName(source),
                          row: source.sourceRow,
                        })}
                      >
                        {t('moduleRecords.recordHistory')}
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      {records.hasNextPage && !records.isError && (
        <Button
          type="button"
          variant="outline"
          disabled={records.isFetchingNextPage}
          onClick={() => void records.fetchNextPage()}
        >
          {records.isFetchingNextPage
            ? t('common.loading')
            : t('moduleRecords.loadMore')}
        </Button>
      )}
      <Sheet
        open={recordId !== null}
        onOpenChange={(open) => {
          if (!open) clearSelection()
        }}
      >
        <SheetContent
          size="review"
          layout="bounded"
          finalFocus={() => historyTrigger.current?.isConnected ? historyTrigger.current : true}
        >
          <SheetHeader>
            <SheetTitle>
              {t({
                sales: 'moduleRecords.savedSale',
                shop_sales: 'moduleRecords.savedShopSale',
                warehouse: 'moduleRecords.savedCount',
              }[module])}
            </SheetTitle>
            <SheetDescription>{title}</SheetDescription>
          </SheetHeader>
          <SheetBody>
            {validRecordId && (selected.isPending || selected.isFetching) ? (
              <p role="status">{t('common.loading')}</p>
            ) : selected.isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-2">
                <p>{t('moduleRecords.loadError')}</p>
                <Button variant="outline" onClick={() => void selected.refetch()}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : selected.data ? (
              <div className="space-y-4">
                <ModuleBackfillEvidence
                  key={selected.data.id}
                  record={selected.data}
                  module={module}
                  companyId={companyId}
                  organizationId={organizationId}
                  identity={identity}
                  taskId={taskId ?? undefined}
                  warehouseContext={warehouseContext}
                />
                <HistoryFieldDiff fields={moduleBackfillSavedFields(selected.data.facts, (key) => t(key))} />
                <SavedDuplicateApprovals record={selected.data} companyId={companyId} />
              </div>
            ) : (
              <p role="status">
                {t('moduleRecords.recordUnavailable')}
              </p>
            )}
          </SheetBody>
        </SheetContent>
      </Sheet>
    </div>
  )
}

function SavedDuplicateApprovals({
  record,
  companyId,
}: {
  record: ModuleBackfillRecord
  companyId: number
}) {
  const { t } = useTranslation()
  if (record.facts.kind !== 'shop_sale' || !record.facts.duplicateApprovals?.length) return null
  return (
    <section className="space-y-2 rounded-md border p-3">
      <h3 className="text-sm font-medium">{t('moduleRecords.savedDuplicateApprovals')}</h3>
      <ul className="space-y-2">
        {record.facts.duplicateApprovals.map(({ approvedAt, note, recordIds }) => (
          <li key={approvedAt} className="space-y-1 text-sm">
            <p className="whitespace-pre-wrap break-words">{note}</p>
            <ul className="flex flex-wrap gap-x-3">
              {recordIds.filter(isModuleBackfillRecordId).map((id) => (
                <li key={id}>
                  <a
                    className="underline underline-offset-4"
                    href={moduleBackfillRecordHref('shop_sales', { companyId, recordId: id })}
                  >
                    {t('moduleRecords.compareSavedSale', { id })}
                  </a>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  )
}
