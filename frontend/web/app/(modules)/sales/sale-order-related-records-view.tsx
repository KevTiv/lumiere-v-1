'use client';

import { useTranslation } from '@lumiere/i18n';
import { useOrderDocumentHref, useOrderSelection } from '../../../components/order-flow-actions';
import type { RecordGraphNode } from '@/lib/record-graph/record-graph';
import { RecordGraphInspector } from '@/lib/record-graph/record-graph-inspector';
import type { projectSaleOrderRelatedRecords } from './sale-order-related-records';

type RelatedRecords = ReturnType<typeof projectSaleOrderRelatedRecords>;

interface Props {
  graph: RelatedRecords;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  formatBalance: (balance: string | number, currencyId: bigint) => string;
  status: 'ready' | 'loading' | 'partial';
}

function stateTone(state: string): RecordGraphNode['tone'] {
  if (['done', 'posted', 'paid', 'received', 'refunded'].includes(state))
    return 'positive';
  if (['assigned', 'waiting', 'pending', 'confirmed'].includes(state))
    return 'warning';
  if (['cancel', 'cancelled'].includes(state)) return 'muted';
  return 'neutral';
}

export function SaleOrderRelatedRecords({
  graph,
  selectedId,
  onSelect,
  formatBalance,
  status,
}: Props) {
  const { t } = useTranslation();
  const title = t('sales.relatedRecords.title', {
    defaultValue: 'Related records',
  });
  const documentHref = useOrderDocumentHref();
  const selected = useOrderSelection(
    graph.records,
    selectedId,
    status !== 'loading',
    onSelect,
  );
  if (graph.records.length === 0) return null;

  const kindLabels = {
    order: t('sales.relatedRecords.order', { defaultValue: 'Sales order' }),
    delivery: t('sales.relatedRecords.delivery', { defaultValue: 'Delivery' }),
    backorder: t('sales.relatedRecords.backorder', {
      defaultValue: 'Backorder',
    }),
    return: t('sales.relatedRecords.return', { defaultValue: 'Return' }),
    'return-picking': t('sales.relatedRecords.returnPicking', {
      defaultValue: 'Return transfer',
    }),
    invoice: t('sales.relatedRecords.invoice', { defaultValue: 'Invoice' }),
    'credit-note': t('sales.relatedRecords.creditNote', {
      defaultValue: 'Credit note',
    }),
    payment: t('sales.relatedRecords.payment', { defaultValue: 'Payment' }),
  };
  const recordTitle = (record: RelatedRecords['records'][number]) =>
    record.title || `${kindLabels[record.kind]} #${record.recordId}`;
  const recordSubtitle = (record: RelatedRecords['records'][number]) =>
    [kindLabels[record.kind], record.state].filter(Boolean).join(' · ');

  return (
    <section className="space-y-3" data-testid="sale-order-related-records">
      {status === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('sales.relatedRecords.loading', {
            defaultValue: 'Loading linked records…',
          })}
        </p>
      ) : status === 'partial' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('sales.relatedRecords.partial', {
            defaultValue: 'Some linked records are unavailable.',
          })}
        </p>
      ) : null}
      {graph.handoffs.paymentNotice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('sales.relatedRecords.paymentUnavailable', {
            defaultValue: 'Some payment links could not be verified.',
          })}
        </p>
      ) : null}
      <RecordGraphInspector
        ariaLabel={title}
        nodes={graph.records.map((record) => ({
          id: record.id,
          title: recordTitle(record),
          subtitle: recordSubtitle(record),
          column: record.column,
          tone: stateTone(record.state),
          href: documentHref(record.href),
        }))}
        edges={graph.edges.map(({ relation, ...edge }) => ({
          ...edge,
          label: kindLabels[relation],
        }))}
        selectedNodeId={selected?.id}
        onSelectNode={onSelect}
        inspectorTestId="sale-order-related-record-inspector"
        details={
          selected?.openBalance ? (
            <dl className="space-y-1">
              <dt className="text-sm text-muted-foreground">
                {t('sales.relatedRecords.openBalance', {
                  defaultValue: 'Open balance',
                })}
              </dt>
              <dd className="font-medium tabular-nums">
                {formatBalance(
                  selected.openBalance.value,
                  selected.openBalance.currencyId,
                )}
              </dd>
            </dl>
          ) : null
        }
      />
    </section>
  );
}
