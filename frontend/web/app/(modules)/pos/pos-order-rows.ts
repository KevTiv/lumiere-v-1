import { ticketState } from './pos-order-state';
import { posOrderDate } from './pos-hourly-sales';

type Row = Record<string, unknown>;

/** Flatten one `/api/query/pos-orders` row (hot or cold) for the orders table. */
export function posOrderDisplayRow(order: Row): Row {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '');
  const reference =
    text(order.ticketNumber ?? order.ticket_number) ||
    text(order.posReference ?? order.pos_reference) ||
    text(order.uid) ||
    (order.id == null ? '' : `#${String(order.id)}`);
  const partnerId = order.partnerId ?? order.partner_id;
  const partner = partnerId == null || typeof partnerId === 'object' ? '' : `#${String(partnerId)}`;
  const rawDate = order.dateOrder ?? order.date_order;
  return {
    id: order.id,
    reference,
    state: ticketState(order.state).id ?? '',
    amountTotal: order.amountTotal ?? order.amount_total ?? null,
    amountPaid: order.amountPaid ?? order.amount_paid ?? null,
    amountReturn: order.amountReturn ?? order.amount_return ?? null,
    partner,
    dateOrder: posOrderDate(rawDate)?.toISOString() ?? null,
  };
}
