import {
  accountMoveDetailHref,
  accountPaymentHref,
  invoiceRecordPageHref,
  returnOrderHref,
  saleOrderRecordPageHref,
  stockTransferRecordPageHref,
} from '@lumiere/erp-shared/record-links';
import {
  kpiMoneySummary,
  type KpiMoneyRow,
} from '../../../lib/kpi-money-summary';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import {
  orderHandoffs,
  reconciledPaymentHandoffs,
  stateName,
  type OrderToCashProjection,
  type OrderToCashScope,
  type OrderHandoffs,
} from '@lumiere/query-hooks/hooks/order-to-cash';

type RelatedRecordKind =
  | 'order'
  | 'delivery'
  | 'return'
  | 'return-picking'
  | 'invoice'
  | 'credit-note'
  | 'payment';
type Relation =
  | 'delivery'
  | 'backorder'
  | 'return'
  | 'return-picking'
  | 'invoice'
  | 'credit-note'
  | 'payment';

type Picking = OrderToCashProjection & {
  backorderId?: unknown;
  backorder_id?: unknown;
};
type ReturnOrder = OrderToCashProjection & {
  pickingId?: unknown;
  picking_id?: unknown;
  creditMoveId?: unknown;
  credit_move_id?: unknown;
};
type AccountMove = OrderToCashProjection & {
  currencyId?: unknown;
  currency_id?: unknown;
};

interface RelatedRecord {
  id: string;
  recordId: bigint;
  kind: RelatedRecordKind;
  title: string;
  state: string;
  column: number;
  href: string;
  openBalance?: { value: string | number; currencyId: bigint };
}

interface RelatedEdge {
  id: string;
  source: string;
  target: string;
  relation: Relation;
}

interface RelatedRecords {
  records: RelatedRecord[];
  edges: RelatedEdge[];
  handoffs: OrderHandoffs;
  incompleteInvoices?: boolean;
}

interface RelatedSourceRows {
  pickings: readonly Picking[];
  returns: readonly ReturnOrder[];
  moves: readonly AccountMove[];
  payments: readonly OrderToCashProjection[];
}

const recordHref = {
  order: saleOrderRecordPageHref,
  delivery: stockTransferRecordPageHref,
  return: returnOrderHref,
  'return-picking': stockTransferRecordPageHref,
  invoice: invoiceRecordPageHref,
  'credit-note': accountMoveDetailHref,
  payment: accountPaymentHref,
} satisfies Record<RelatedRecordKind, (id: bigint) => string>;

const nodeId = (kind: RelatedRecordKind, id: bigint) => `${kind}:${id}`;

function inScope(row: OrderToCashProjection, scope: OrderToCashScope) {
  return (
    parseStrictU64(row.organizationId ?? row.organization_id) ===
      scope.organizationId &&
    parseStrictU64(row.companyId ?? row.company_id) === scope.companyId
  );
}

function scopedRecords<T extends OrderToCashProjection>(
  rows: readonly T[],
  scope: OrderToCashScope,
) {
  const found = new Map<bigint, T>();
  const ambiguous = new Set<bigint>();
  for (const row of rows) {
    const id = parseStrictU64(row.id);
    if (!id || !inScope(row, scope) || ambiguous.has(id)) continue;
    if (found.has(id)) {
      found.delete(id);
      ambiguous.add(id);
    } else {
      found.set(id, row);
    }
  }
  return found;
}

function activeRecord(row: OrderToCashProjection) {
  return !['cancel', 'cancelled'].includes(stateName(row.state));
}

function balanceOf(row: AccountMove) {
  const currencyId = parseStrictU64(row.currencyId ?? row.currency_id);
  const value = row.amountResidual ?? row.amount_residual;
  if (
    !currencyId ||
    (typeof value !== 'number' &&
      (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) ||
    !Number.isFinite(Number(value)) ||
    Number(value) < 0
  )
    return undefined;
  return { currencyId, value };
}

/** Project only recorded links whose source and target both appear in the scoped reads. */
export function projectSaleOrderRelatedRecords(
  order: OrderToCashProjection,
  scope: OrderToCashScope,
  sources: RelatedSourceRows,
): RelatedRecords {
  const orderId = parseStrictU64(order.id);
  if (
    !orderId ||
    !scope.organizationId ||
    !scope.companyId ||
    !inScope(order, scope)
  ) {
    return { records: [], edges: [], handoffs: { pickings: [], invoices: [] } };
  }

  const pickings = scopedRecords(sources.pickings, scope);
  const returns = scopedRecords(sources.returns, scope);
  const moves = scopedRecords(sources.moves, scope);
  const payments = scopedRecords(sources.payments, scope);
  // A dropped invoice must never turn a verified subset into an order-wide balance.
  const incompleteInvoices = sources.moves.some((row) => {
    if (
      parseStrictU64(row.saleOrderId ?? row.sale_order_id) !== orderId ||
      !inScope(row, scope) ||
      !activeRecord(row)
    )
      return false;
    const type = stateName(row.moveType ?? row.move_type);
    const id = parseStrictU64(row.id);
    return !type || (type === 'outinvoice' && (!id || !moves.has(id)));
  });
  const handoffs = orderHandoffs(
    orderId,
    scope,
    [...pickings.values()],
    [...moves.values()],
    [...returns.values()],
  );
  const paymentHandoffs = reconciledPaymentHandoffs(
    new Set(handoffs.invoices.map(({ id }) => id)),
    scope,
    [...payments.values()],
  );
  const records = new Map<string, RelatedRecord>();
  const edges: RelatedEdge[] = [];

  function addRecord(
    kind: RelatedRecordKind,
    recordId: bigint,
    row: OrderToCashProjection,
    column: number,
  ) {
    const id = nodeId(kind, recordId);
    if (!records.has(id)) {
      const title = row.name ?? row.reference;
      records.set(id, {
        id,
        recordId,
        kind,
        title: typeof title === 'string' ? title.trim() : '',
        state: stateName(row.state),
        column,
        href: recordHref[kind](recordId),
        ...(kind === 'invoice' ? { openBalance: balanceOf(row) } : {}),
      });
    }
    return id;
  }

  function addEdge(source: string, target: string, relation: Relation) {
    edges.push({ id: `${source}->${target}`, source, target, relation });
  }

  const root = addRecord('order', orderId, order, 0);
  const deliveryIds = new Set(handoffs.pickings.map(({ id }) => id));
  for (const { id } of handoffs.pickings) {
    const picking = pickings.get(id);
    if (!picking) continue;
    const predecessor = parseStrictU64(
      picking.backorderId ?? picking.backorder_id,
    );
    const isBackorder =
      predecessor != null && predecessor !== id && deliveryIds.has(predecessor);
    const target = addRecord('delivery', id, picking, isBackorder ? 2 : 1);
    if (isBackorder)
      addEdge(nodeId('delivery', predecessor), target, 'backorder');
    else addEdge(root, target, 'delivery');
  }

  for (const { id } of handoffs.returns ?? []) {
    const returned = returns.get(id);
    if (!returned) continue;
    const target = addRecord('return', id, returned, 1);
    addEdge(root, target, 'return');

    const pickingId = parseStrictU64(returned.pickingId ?? returned.picking_id);
    const picking = pickingId ? pickings.get(pickingId) : undefined;
    if (
      pickingId &&
      picking &&
      (picking.isReturn ?? picking.is_return) === true &&
      activeRecord(picking)
    ) {
      addEdge(
        target,
        addRecord('return-picking', pickingId, picking, 2),
        'return-picking',
      );
    }

    const creditId = parseStrictU64(
      returned.creditMoveId ?? returned.credit_move_id,
    );
    const credit = creditId ? moves.get(creditId) : undefined;
    if (
      creditId &&
      credit &&
      stateName(credit.moveType ?? credit.move_type) === 'outrefund' &&
      activeRecord(credit)
    ) {
      addEdge(
        target,
        addRecord('credit-note', creditId, credit, 2),
        'credit-note',
      );
    }
  }

  for (const { id } of handoffs.invoices) {
    const invoice = moves.get(id);
    if (invoice) addEdge(root, addRecord('invoice', id, invoice, 1), 'invoice');
  }
  for (const { id, invoiceIds } of paymentHandoffs.payments) {
    const payment = payments.get(id);
    if (!payment) continue;
    const target = addRecord('payment', id, payment, 2);
    for (const invoiceId of invoiceIds) {
      addEdge(nodeId('invoice', invoiceId), target, 'payment');
    }
  }
  return {
    records: [...records.values()],
    edges,
    handoffs: { ...handoffs, ...paymentHandoffs },
    incompleteInvoices,
  };
}

/** Prefer a verified exception over a raw count. Never choose between multiple possible targets. */
export function saleOrderFlowSummary(
  graph: RelatedRecords,
  currencies: readonly KpiMoneyRow[],
  locale?: string,
) {
  const { pickings, invoices } = graph.handoffs;
  const backorderIds = new Set(
    graph.edges
      .filter((edge) => edge.relation === 'backorder')
      .map((edge) => edge.target),
  );
  const pending = pickings.filter(({ state }) =>
    ['waiting', 'confirmed', 'assigned'].includes(state),
  );
  const backorders = pending.filter(({ id }) =>
    backorderIds.has(nodeId('delivery', id)),
  );
  const deliveries = backorders.length
    ? backorders
    : pending.length
      ? pending
      : pickings;
  const deliveryKind = backorders.length
    ? 'backorder'
    : pending.length
      ? 'pending'
      : pickings.every(({ state }) => state === 'done')
        ? 'delivered'
        : 'delivery';

  const linked = graph.records.filter(({ kind }) => kind === 'invoice');
  const verified =
    !graph.incompleteInvoices &&
    linked.length > 0 &&
    !invoices.some(
      ({ paymentState, residual }) =>
        residual > 0 && ['paid', 'reversed'].includes(paymentState),
    ) &&
    linked.every(
      ({ state, openBalance }) =>
        state === 'posted' &&
        openBalance != null &&
        openBalance.currencyId === linked[0]?.openBalance?.currencyId,
    );
  const due = verified
    ? linked.filter((row) => Number(row.openBalance?.value) > 0)
    : [];
  const amount = due.length
    ? kpiMoneySummary({
        rows: due.map(({ openBalance }) => ({
          value: openBalance?.value,
          currencyId: openBalance?.currencyId,
        })),
        rowsState: { status: 'ready' },
        currenciesState: { status: 'ready' },
        currencies,
        amount: (row) => row.value,
        currencyId: (row) => row.currencyId,
        locale,
      }).value
    : null;
  const paid =
    verified &&
    !due.length &&
    invoices.every(({ paymentState }) => paymentState === 'paid');
  const targets = graph.incompleteInvoices ? [] : amount ? due : linked;
  return {
    deliveryKind,
    deliveryCount: deliveries.length,
    deliveryId:
      deliveries.length === 1 ? nodeId('delivery', deliveries[0]!.id) : null,
    invoiceId: targets.length === 1 ? targets[0]!.id : null,
    invoiceCount: graph.incompleteInvoices ? 0 : linked.length,
    outstanding: amount,
    paid,
  } as const;
}
