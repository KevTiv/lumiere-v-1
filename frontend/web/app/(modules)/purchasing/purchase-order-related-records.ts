import {
  accountPaymentHref,
  invoiceRecordPageHref,
  moduleTabHref,
  purchaseOrderRecordPageHref,
} from '@lumiere/erp-shared/record-links';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import type { CrossRecordLinks } from '@lumiere/query-hooks/hooks/cross-record-links';
import {
  reconciledPaymentHandoffs,
  type OrderToCashProjection,
  type OrderToCashScope,
} from '@lumiere/query-hooks/hooks/order-to-cash';

type Kind = 'order' | 'requisition' | 'receipt' | 'bill' | 'payment';
type Requisition = OrderToCashProjection & {
  purchaseIds?: unknown;
  purchase_ids?: unknown;
  description?: unknown;
};
type RelatedRecord = {
  id: string;
  kind: Kind;
  title: string;
  href: string;
  column: number;
};
type RelatedEdge = { id: string; source: string; target: string; kind: Kind };
type Sources = {
  receipts?: CrossRecordLinks;
  bills?: CrossRecordLinks;
  requisitions: readonly Requisition[];
  payments: readonly OrderToCashProjection[];
};

function isScoped(row: OrderToCashProjection, scope: OrderToCashScope) {
  return (
    parseStrictU64(row.organizationId ?? row.organization_id) ===
      scope.organizationId &&
    parseStrictU64(row.companyId ?? row.company_id) === scope.companyId
  );
}

export function projectPurchaseOrderRelatedRecords(
  order: OrderToCashProjection,
  scope: OrderToCashScope,
  sources: Sources,
) {
  const records = new Map<string, RelatedRecord>();
  const edges: RelatedEdge[] = [];
  const orderId = parseStrictU64(order.id);
  if (
    !orderId ||
    !scope.organizationId ||
    !scope.companyId ||
    !isScoped(order, scope)
  ) {
    return { records: [...records.values()], edges, paymentNotice: undefined };
  }

  function addRecord(
    kind: Kind,
    recordId: bigint,
    title: string,
    href: string,
    column: number,
  ) {
    const id = `${kind}:${recordId}`;
    records.set(id, { id, kind, title, href, column });
    return id;
  }

  function addEdge(source: string, target: string, kind: Kind) {
    edges.push({ id: `${source}->${target}`, source, target, kind });
  }

  const root = addRecord(
    'order',
    orderId,
    String(order.name ?? ''),
    purchaseOrderRecordPageHref(orderId),
    1,
  );
  const requisitionsById = new Map<bigint, Requisition | null>();
  for (const requisition of sources.requisitions) {
    const id = parseStrictU64(requisition.id);
    if (!id || !isScoped(requisition, scope)) continue;
    requisitionsById.set(id, requisitionsById.has(id) ? null : requisition);
  }
  for (const [id, requisition] of requisitionsById) {
    const purchaseIds = requisition?.purchaseIds ?? requisition?.purchase_ids;
    if (
      !requisition ||
      !Array.isArray(purchaseIds) ||
      !purchaseIds.some((value) => parseStrictU64(value) === orderId)
    )
      continue;
    const href = moduleTabHref('purchasing', 'requisitions', {
      id: String(id),
    });
    const source = addRecord(
      'requisition',
      id,
      String(requisition.description ?? ''),
      href,
      0,
    );
    addEdge(source, root, 'order');
  }

  const billsById = new Map<bigint, string>();
  for (const [kind, result] of [
    ['receipt', sources.receipts],
    ['bill', sources.bills],
  ] as const) {
    if (result?.status !== 'ready') continue;
    for (const link of result.links) {
      const id = parseStrictU64(link.id);
      if (!id || link.kind !== kind) continue;
      const target = addRecord(kind, id, link.label, kind === 'bill' ? invoiceRecordPageHref(id) : link.href, 2);
      addEdge(root, target, kind);
      if (kind === 'bill') billsById.set(id, target);
    }
  }

  const paymentHandoffs = reconciledPaymentHandoffs(
    new Set(billsById.keys()),
    scope,
    sources.payments,
  );
  for (const payment of paymentHandoffs.payments) {
    const target = addRecord(
      'payment',
      payment.id,
      payment.name,
      accountPaymentHref(payment.id),
      3,
    );
    for (const invoiceId of payment.invoiceIds) {
      const source = billsById.get(invoiceId);
      if (source) addEdge(source, target, 'payment');
    }
  }

  return {
    records: [...records.values()],
    edges,
    paymentNotice: paymentHandoffs.paymentNotice,
  };
}

/** Multiple choices stay visible together. A unique source can open its inspector directly. */
export function purchaseFlowTarget(result?: CrossRecordLinks): string | null {
  if (result?.status !== 'ready' || result.links.length !== 1) return null;
  const [link] = result.links;
  if (!link || (link.kind !== 'receipt' && link.kind !== 'bill')) return null;
  const id = parseStrictU64(link.id);
  return id ? `${link.kind}:${id}` : null;
}
