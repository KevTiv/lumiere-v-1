import {
  fleetVehicleHref,
  invoiceRecordPageHref,
  manufacturingOrderRecordPageHref,
  posSessionRecordPageHref,
  projectRecordPageHref,
  proposalRecordPageHref,
  purchaseOrderRecordPageHref,
  saleOrderRecordPageHref,
  stockTransferRecordPageHref,
} from "@lumiere/erp-shared/record-links"

/** The page of a record, by the model name notes and attachments are filed under. */
const RECORD_PAGE: Record<string, (id: string) => string> = {
  sale_order: saleOrderRecordPageHref,
  purchase_order: purchaseOrderRecordPageHref,
  account_move: invoiceRecordPageHref,
  stock_picking: stockTransferRecordPageHref,
  subscription: (id) => `/subscriptions/${id}`,
  document: (id) => `/documents/${id}`,
  fleet_vehicle: fleetVehicleHref,
  calendar_event: (id) => `/calendar/events/${id}`,
  pos_session: posSessionRecordPageHref,
  mrp_production: manufacturingOrderRecordPageHref,
  hr_expense_sheet: (id) => `/expenses/reports/${id}`,
  project_project: projectRecordPageHref,
  proposal: proposalRecordPageHref,
};

/** Where a record of `model` has a page of its own, or undefined when it has none. */
export function recordPageHref(model: unknown, id: unknown): string | undefined {
  const key = String(model ?? '');
  if (!key || id == null || String(id) === '') return undefined;
  return RECORD_PAGE[key]?.(String(id));
}
