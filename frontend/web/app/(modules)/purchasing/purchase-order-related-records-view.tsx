'use client';

import type { ReactNode } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { useOrderDocumentHref, useOrderSelection } from '../../../components/order-flow-actions';
import { RecordGraphInspector } from '@/lib/record-graph/record-graph-inspector';
import type { projectPurchaseOrderRelatedRecords } from './purchase-order-related-records';

interface Props {
  graph: ReturnType<typeof projectPurchaseOrderRelatedRecords>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  orderDetails?: ReactNode;
  extraSourcesUnavailable?: boolean;
  loading?: boolean;
}

export function PurchaseOrderRelatedRecords({
  graph,
  selectedId,
  onSelect,
  orderDetails,
  extraSourcesUnavailable,
  loading,
}: Props) {
  const { t } = useTranslation();
  const title = t('purchasing.relatedRecords.title', {
    defaultValue: 'Related records',
  });
  const labels = {
    order: t('purchasing.purchaseOrders.title'),
    requisition: t('purchasing.relatedRecords.requisition', {
      defaultValue: 'Purchase agreement',
    }),
    receipt: t('purchasing.handoffs.receipt'),
    bill: t('purchasing.handoffs.bill'),
    payment: t('purchasing.relatedRecords.payment', {
      defaultValue: 'Payment',
    }),
  };
  const documentHref = useOrderDocumentHref();
  const selected = useOrderSelection(
    graph.records,
    selectedId,
    !loading,
    onSelect,
  );
  return (
    <section className="space-y-3" data-testid="purchase-order-related-records">
      {extraSourcesUnavailable ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('purchasing.relatedRecords.partial', {
            defaultValue: 'Some agreements or payments are unavailable.',
          })}
        </p>
      ) : graph.paymentNotice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('purchasing.relatedRecords.paymentUnavailable', {
            defaultValue: 'Some payment links could not be verified.',
          })}
        </p>
      ) : null}
      <RecordGraphInspector
        ariaLabel={title}
        nodes={graph.records.map(({ kind, ...record }) => ({
          ...record,
          href: documentHref(record.href),
          title: record.title || labels[kind],
          subtitle: labels[kind],
        }))}
        edges={graph.edges.map(({ kind, ...edge }) => ({
          ...edge,
          label: labels[kind],
        }))}
        selectedNodeId={selected?.id}
        onSelectNode={onSelect}
        details={selected?.kind === 'order' ? orderDetails : null}
        inspectorTestId="purchase-order-related-record-inspector"
      />
    </section>
  );
}
