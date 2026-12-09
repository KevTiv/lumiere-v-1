import { entityColumnLayouts } from "./entity-column-layouts"
import type { TFunction } from "i18next"
import { withReadOnlyStateBoard } from "./entity-state-board"
import Link from "next/link"
import { createElement } from "react"
import type { EntityDetailConfig, EntityViewConfig, EntityTableConfig } from "./entity-view-types"
import { transfersTableConfig } from "./inventory-entity-configs"

/** Legacy create-form names mapped to this list's canonical read projection. */
export const saleOrderListFieldAliases = {
  ordernumber: "reference",
  customer: "partnerName",
  orderdate: "dateOrder",
  deliverydate: "expectedDate",
  status: "state",
  // Sale orders have no tag relation in the released model.
  tags: null,
} as const

// ── Badge maps ────────────────────────────────────────────────────────────────
const saleStateBadges = (t: TFunction) => ({
  badgeVariants: {
    Draft: "secondary",
    Sent: "outline",
    ToApprove: "outline",
    Sale: "default",
    Done: "default",
    Cancel: "destructive",
  },
  badgeLabels: {
    Draft: t("sales.salesOrders.states.Draft"),
    Sent: t("sales.salesOrders.states.Sent"),
    ToApprove: t("sales.salesOrders.states.ToApprove"),
    Sale: t("sales.salesOrders.states.Sale"),
    Done: t("sales.salesOrders.states.Done"),
    Cancel: t("sales.salesOrders.states.Cancel"),
  },
}) as const

const invoiceStatusBadges = (t: TFunction) => ({
  badgeVariants: { Nothing: "secondary", ToInvoice: "outline", InvoicedPartially: "outline", Invoiced: "default" },
  badgeLabels: {
    Nothing: t("sales.salesOrders.invoiceStates.Nothing"),
    ToInvoice: t("sales.salesOrders.invoiceStates.ToInvoice"),
    InvoicedPartially: t("sales.salesOrders.invoiceStates.InvoicedPartially"),
    Invoiced: t("sales.salesOrders.invoiceStates.Invoiced"),
  },
}) as const

/** Badge maps for the derived order-to-cash summary (`@lumiere/erp-workflows` order-summary). */
const cashSummaryBadges = (
  t: TFunction,
  group: "delivery" | "invoice" | "payment",
  variants: Record<string, "default" | "secondary" | "outline" | "destructive">,
) => ({
  badgeVariants: { ...variants, unavailable: "outline" as const },
  badgeLabels: {
    ...Object.fromEntries(
      Object.keys(variants).map((value) => [value, t(`sales.salesOrders.cashSummary.${group}.${value}`)]),
    ),
    unavailable: t("sales.workspace.amountUnavailable", { defaultValue: "Unavailable" }),
  },
})

const deliverySummaryBadges = (t: TFunction) =>
  cashSummaryBadges(t, "delivery", {
    none: "secondary",
    pending: "outline",
    partial: "outline",
    short: "secondary",
    complete: "default",
  })
const invoiceSummaryBadges = (t: TFunction) =>
  cashSummaryBadges(t, "invoice", { none: "secondary", draft: "outline", posted: "default", credited: "secondary" })
const paymentSummaryBadges = (t: TFunction) =>
  cashSummaryBadges(t, "payment", { none: "secondary", unpaid: "outline", partial: "outline", paid: "default" })

const batchStateBadges = (t: TFunction) => ({
  badgeVariants: { Draft: "secondary", InProgress: "outline", Done: "default", Cancel: "destructive" },
  badgeLabels: {
    Draft: t("sales.deliveries.states.Draft"),
    InProgress: t("sales.deliveries.states.InProgress"),
    Done: t("sales.deliveries.states.Done"),
    Cancel: t("sales.deliveries.states.Cancel"),
  },
}) as const

const discountPolicyBadges = (t: TFunction) => ({
  badgeVariants: { WithoutDiscount: "secondary", WithDiscount: "default" },
  badgeLabels: {
    WithoutDiscount: t("sales.pricelists.states.WithoutDiscount"),
    WithDiscount: t("sales.pricelists.states.WithDiscount"),
  },
}) as const

export const saleOrderStatusBadges = saleStateBadges

// ── Sale Orders ───────────────────────────────────────────────────────────────

export type SaleOrdersTableConfigOptions = {
  /** Primary label for the reference column (e.g. partner / client ref fallbacks). */
  formatSaleOrderDisplayName?: (row: Record<string, unknown>) => string
  /** Empty-state CTA — wired by the module client (opens create form). */
  onEmptyAction?: () => void
  /** Where an order has a page of its own: the reference then links to it. */
  recordHref?: (row: Record<string, unknown>) => string | undefined
}

export const saleOrderDetailConfig = (t: TFunction): EntityDetailConfig => ({
  mode: "detail",
  sections: [
    {
      id: "customer",
      fields: [
        { key: "partnerName", label: "Customer" },
        { key: "clientOrderRef", label: t("sales.salesOrders.columns.clientOrderRef") },
      ],
    },
    {
      id: "dates",
      fields: [
        { key: "dateOrder", label: t("sales.salesOrders.columns.dateOrder"), type: "relative-date" },
      ],
    },
    {
      id: "totals",
      fields: [
        { key: "amountTotal", label: t("sales.salesOrders.columns.amountTotal"), type: "currency" },
        { key: "amountResidual", label: t("sales.salesOrders.columns.amountResidual"), type: "currency" },
        {
          key: "invoiceStatus",
          label: t("sales.salesOrders.columns.invoiceStatus"),
          type: "badge",
          ...invoiceStatusBadges(t),
        },
      ],
    },
    {
      id: "order-to-cash",
      fields: [
        { key: "deliverySummary", label: t("sales.salesOrders.columns.deliverySummary"), type: "badge", ...deliverySummaryBadges(t) },
        { key: "invoiceSummary", label: t("sales.salesOrders.columns.invoiceSummary"), type: "badge", ...invoiceSummaryBadges(t) },
        { key: "paymentSummary", label: t("sales.salesOrders.columns.paymentSummary"), type: "badge", ...paymentSummaryBadges(t) },
        { key: "outstandingAmount", label: t("sales.salesOrders.columns.outstandingAmount"), type: "currency" },
      ],
    },
  ],
})

export const saleOrdersTableConfig = (
  t: TFunction,
  options?: SaleOrdersTableConfigOptions,
): EntityViewConfig => {
  const formatName = options?.formatSaleOrderDisplayName
  const recordHref = options?.recordHref

  const referenceColumn = {
    key: "reference",
    label: t("sales.salesOrders.columns.reference"),
    layout: entityColumnLayouts.reference,
    sortable: true,
    ...(formatName || recordHref
      ? {
          render: (_value: unknown, row: Record<string, unknown>) => {
            const formatted = formatName ? formatName(row).trim() : ""
            const fallback = String(row.reference ?? "").trim()
            const shown = formatted || fallback
            if (!shown)
              return createElement(
                "span",
                { className: "text-muted-foreground" },
                "—",
              )
            const href = recordHref?.(row)
            if (!href) return shown
            // The row itself opens a preview; the reference opens the page.
            const linkProps = {
              href,
              className: "font-medium text-primary hover:underline",
              onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
              "data-testid": `sale-order-link-${String(row.id)}`,
            }
            return createElement(Link, linkProps, shown)
          },
        }
      : {}),
  }

  return {
    id: "sale-orders-table",
    entityType: "sale_order",
    title: t("sales.salesOrders.title"),
    description: t("sales.salesOrders.description"),
    view: {
      mode: "table",
      rowKey: "id",
      searchable: true,
      searchPlaceholder: t("sales.salesOrders.searchPlaceholder"),
      searchKeys: [
        "reference",
        "clientOrderRef",
        "client_order_ref",
        "name",
        "partnerName",
        "partner_name",
      ],
      filters: [
        {
          key: "state",
          label: t("sales.salesOrders.filters.state.label"),
          type: "select",
          options: [
            { value: "Draft", label: t("sales.salesOrders.filters.state.options.Draft") },
            { value: "Sent", label: t("sales.salesOrders.filters.state.options.Sent") },
            { value: "ToApprove", label: t("sales.salesOrders.filters.state.options.ToApprove") },
            { value: "Sale", label: t("sales.salesOrders.filters.state.options.Sale") },
            { value: "Done", label: t("sales.salesOrders.filters.state.options.Done") },
            { value: "Cancel", label: t("sales.salesOrders.filters.state.options.Cancel") },
          ],
        },
      ],
      columns: [
        referenceColumn,
        {
          key: "partnerName",
          label: t("sales.salesOrders.columns.partnerName"),
          layout: entityColumnLayouts.identity,
          sortable: true,
        },
        {
          key: "clientOrderRef",
          defaultHidden: true,
          label: t("sales.salesOrders.columns.clientOrderRef"),
          layout: entityColumnLayouts.reference,
        },
        {
          key: "state",
          label: t("sales.salesOrders.columns.state"),
          type: "status",
          sortable: true,
          ...saleStateBadges(t),
        },
        {
          key: "amountTotal",
          label: t("sales.salesOrders.columns.amountTotal"),
          type: "currency",
          align: "right",
          sortable: true,
        },
        {
          key: "amountResidual",
          label: t("sales.salesOrders.columns.amountResidual"),
          type: "currency",
          align: "right",
        },
        {
          key: "deliverySummary",
          label: t("sales.salesOrders.columns.deliverySummary"),
          type: "badge",
          ...deliverySummaryBadges(t),
        },
        {
          key: "invoiceSummary",
          label: t("sales.salesOrders.columns.invoiceSummary"),
          type: "badge",
          ...invoiceSummaryBadges(t),
        },
        {
          key: "paymentSummary",
          label: t("sales.salesOrders.columns.paymentSummary"),
          type: "badge",
          ...paymentSummaryBadges(t),
        },
        {
          key: "dateOrder",
          label: t("sales.salesOrders.columns.dateOrder"),
          type: "relative-date",
          sortable: true,
        },
        {
          key: "deliveryCount",
          defaultHidden: true,
          label: t("sales.salesOrders.columns.deliveryCount"),
          type: "number",
          align: "right",
        },
        {
          key: "expectedDate",
          label: t("sales.forms.newSaleOrder.fields.commitmentDate"),
          type: "date",
          sortable: true,
        },
      ],
      emptyMessage: t("sales.salesOrders.emptyMessage"),
      emptyState: {
        title: t("sales.salesOrders.emptyState.title"),
        description: t("sales.salesOrders.emptyState.description"),
        actionLabel: t("sales.salesOrders.emptyState.actionLabel"),
        onAction: options?.onEmptyAction,
        permission: { resource: "sale_order", action: "create" },
        secondaryActionId: "csv-sale-orders",
        learnHint: t("sales.salesOrders.emptyState.hint", { defaultValue: "Start with a quotation: confirming it turns it into a sales order, deliveries and an invoice." }),
      },
    },
  }
}

// ── Sale Order Lines ──────────────────────────────────────────────────────────
export const saleOrderLinesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "sale-order-lines-table",
  title: t("sales.orderLines.title"),
  description: t("sales.orderLines.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.orderLines.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "orderId", label: t("sales.orderLines.columns.orderId"), layout: entityColumnLayouts.reference },
      { key: "name", label: t("sales.orderLines.columns.name"), layout: entityColumnLayouts.identity },
      { key: "productUomQty", label: t("sales.orderLines.columns.productUomQty"), type: "number", align: "right" },
      { key: "qtyDelivered", label: t("sales.orderLines.columns.qtyDelivered"), type: "number", align: "right" },
      { key: "qtyInvoiced", label: t("sales.orderLines.columns.qtyInvoiced"), type: "number", align: "right" },
      { key: "priceUnit", label: t("sales.orderLines.columns.priceUnit"), type: "currency", align: "right" },
      { key: "priceSubtotal", label: t("sales.orderLines.columns.priceSubtotal"), type: "currency", align: "right" },
      { key: "discount", label: t("sales.orderLines.columns.discount"), type: "percent", align: "right" },
    ],
    emptyMessage: t("sales.orderLines.emptyMessage"),
  },
})

// ── Pricelists ────────────────────────────────────────────────────────────────
export const pricelistsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "pricelists-table",
  title: t("sales.pricelists.title"),
  description: t("sales.pricelists.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.pricelists.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "name", label: t("sales.pricelists.columns.name"), layout: entityColumnLayouts.identity },
      { key: "currencyId", label: t("sales.pricelists.columns.currencyId"), layout: entityColumnLayouts.reference },
      { key: "discountPolicy", label: t("sales.pricelists.columns.discountPolicy"), type: "badge", ...discountPolicyBadges(t) },
      { key: "active", label: t("sales.pricelists.columns.active"), type: "boolean" },
    ],
    emptyMessage: t("sales.pricelists.emptyMessage"),
  },
})

// ── Pricelist items (pricing rules) ───────────────────────────────────────────
export const pricelistItemsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "pricelist-items-table",
  title: t("sales.pricelistItems.title"),
  description: t("sales.pricelistItems.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.pricelistItems.searchPlaceholder"),
    searchKeys: ["pricelistId", "productId"],
    columns: [
      { key: "id", label: t("sales.pricelistItems.columns.id"), width: "min-w-16" },
      { key: "pricelistId", label: t("sales.pricelistItems.columns.pricelistId"), layout: entityColumnLayouts.reference },
      { key: "sequence", label: t("sales.pricelistItems.columns.sequence"), type: "number", align: "right" },
      { key: "appliedOn", label: t("sales.pricelistItems.columns.appliedOn"), type: "text" },
      { key: "computePrice", label: t("sales.pricelistItems.columns.computePrice"), type: "text" },
      { key: "productId", label: t("sales.pricelistItems.columns.productId"), layout: entityColumnLayouts.identity },
      { key: "minQuantity", label: t("sales.pricelistItems.columns.minQuantity"), type: "number", align: "right" },
      { key: "fixedPrice", label: t("sales.pricelistItems.columns.fixedPrice"), type: "currency", align: "right" },
      { key: "percentPrice", label: t("sales.pricelistItems.columns.percentPrice"), type: "percent", align: "right" },
    ],
    emptyMessage: t("sales.pricelistItems.emptyMessage"),
  },
})

// ── Deliveries (picking batches) ──────────────────────────────────────────────
export const deliveriesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "deliveries-table",
  title: t("sales.deliveries.title"),
  description: t("sales.deliveries.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.deliveries.searchPlaceholder"),
    searchKeys: ["name"],
    filters: [
      {
        key: "state",
        label: t("sales.deliveries.filters.state.label"),
        type: "select",
        options: [
          { value: "Draft", label: t("sales.deliveries.filters.state.options.Draft") },
          { value: "InProgress", label: t("sales.deliveries.filters.state.options.InProgress") },
          { value: "Done", label: t("sales.deliveries.filters.state.options.Done") },
          { value: "Cancel", label: t("sales.deliveries.filters.state.options.Cancel") },
        ],
      },
    ],
    columns: [
      { key: "name", label: t("sales.deliveries.columns.name"), layout: entityColumnLayouts.reference },
      { key: "state", label: t("sales.deliveries.columns.state"), type: "badge", ...batchStateBadges(t) },
      { key: "scheduledDate", label: t("sales.deliveries.columns.scheduledDate"), type: "date" },
      { key: "pickingType", label: t("sales.deliveries.columns.pickingType"), type: "text" },
    ],
    emptyMessage: t("sales.deliveries.emptyMessage"),
  },
})

// ── Delivery & POS masters ────────────────────────────────────────────────────
export const deliveryPriceRulesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "delivery-price-rules-table",
  title: t("sales.deliveryPriceRules.title"),
  description: t("sales.deliveryPriceRules.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.deliveryPriceRules.searchPlaceholder"),
    searchKeys: ["variable", "operator"],
    columns: [
      { key: "id", label: t("sales.deliveryPriceRules.columns.id"), width: "min-w-16" },
      { key: "carrierId", label: t("sales.deliveryPriceRules.columns.carrierId"), layout: entityColumnLayouts.reference },
      { key: "variable", label: t("sales.deliveryPriceRules.columns.variable"), layout: entityColumnLayouts.reference },
      { key: "operator", label: t("sales.deliveryPriceRules.columns.operator"), width: "min-w-16" },
      { key: "maxValue", label: t("sales.deliveryPriceRules.columns.maxValue"), type: "number", align: "right" },
      { key: "listPrice", label: t("sales.deliveryPriceRules.columns.listPrice"), type: "currency", align: "right" },
    ],
    emptyMessage: t("sales.deliveryPriceRules.emptyMessage"),
  },
})

export const deliveryCarriersTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "delivery-carriers-table",
  title: t("sales.deliveryCarriers.title"),
  description: t("sales.deliveryCarriers.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.deliveryCarriers.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "name", label: t("sales.deliveryCarriers.columns.name"), layout: entityColumnLayouts.identity },
      { key: "deliveryType", label: t("sales.deliveryCarriers.columns.deliveryType"), layout: entityColumnLayouts.status },
      { key: "active", label: t("sales.deliveryCarriers.columns.active"), type: "boolean" },
      { key: "currencyId", label: t("sales.deliveryCarriers.columns.currencyId"), layout: entityColumnLayouts.reference },
      { key: "productId", label: t("sales.deliveryCarriers.columns.productId"), layout: entityColumnLayouts.identity },
    ],
    emptyMessage: t("sales.deliveryCarriers.emptyMessage"),
  },
})

export const shippingMethodsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "shipping-methods-table",
  title: t("sales.shippingMethods.title"),
  description: t("sales.shippingMethods.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.shippingMethods.searchPlaceholder"),
    searchKeys: ["name", "provider"],
    columns: [
      { key: "name", label: t("sales.shippingMethods.columns.name"), layout: entityColumnLayouts.identity },
      { key: "provider", label: t("sales.shippingMethods.columns.provider"), layout: entityColumnLayouts.reference },
      { key: "deliveryType", label: t("sales.shippingMethods.columns.deliveryType"), layout: entityColumnLayouts.status },
      { key: "active", label: t("sales.shippingMethods.columns.active"), type: "boolean" },
      { key: "fixedPrice", label: t("sales.shippingMethods.columns.fixedPrice"), type: "currency", align: "right" },
    ],
    emptyMessage: t("sales.shippingMethods.emptyMessage"),
  },
})

export const posPaymentMethodsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "pos-payment-methods-table",
  title: t("sales.posPaymentMethods.title"),
  description: t("sales.posPaymentMethods.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.posPaymentMethods.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "name", label: t("sales.posPaymentMethods.columns.name"), layout: entityColumnLayouts.identity },
      { key: "sequence", label: t("sales.posPaymentMethods.columns.sequence"), type: "number", align: "right" },
      { key: "active", label: t("sales.posPaymentMethods.columns.active"), type: "boolean" },
    ],
    emptyMessage: t("sales.posPaymentMethods.emptyMessage"),
  },
})

export const posLoyaltyProgramsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "pos-loyalty-programs-table",
  title: t("sales.loyaltyPrograms.title"),
  description: t("sales.loyaltyPrograms.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.loyaltyPrograms.searchPlaceholder"),
    searchKeys: ["name"],
    columns: [
      { key: "name", label: t("sales.loyaltyPrograms.columns.name"), layout: entityColumnLayouts.identity },
      { key: "currencyId", label: t("sales.loyaltyPrograms.columns.currencyId"), layout: entityColumnLayouts.reference },
      { key: "programType", label: t("sales.loyaltyPrograms.columns.programType"), layout: entityColumnLayouts.status },
      { key: "isActive", label: t("sales.loyaltyPrograms.columns.isActive"), type: "boolean" },
    ],
    emptyMessage: t("sales.loyaltyPrograms.emptyMessage"),
  },
})

export const posLoyaltyCardsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "pos-loyalty-cards-table",
  title: t("sales.loyaltyCards.title"),
  description: t("sales.loyaltyCards.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("sales.loyaltyCards.searchPlaceholder"),
    searchKeys: ["code"],
    columns: [
      { key: "code", label: t("sales.loyaltyCards.columns.code"), layout: entityColumnLayouts.reference },
      { key: "points", label: t("sales.loyaltyCards.columns.points"), type: "number", align: "right" },
      { key: "partnerId", label: t("sales.loyaltyCards.columns.partnerId"), layout: entityColumnLayouts.identity },
      { key: "currencyId", label: t("sales.loyaltyCards.columns.currencyId"), layout: entityColumnLayouts.reference },
      { key: "isActive", label: t("sales.loyaltyCards.columns.isActive"), type: "boolean" },
    ],
    emptyMessage: t("sales.loyaltyCards.emptyMessage"),
  },
})

// ── Order fulfillment (stock pickings) & returns ───────────────────────────────
export const salesFulfillmentTableConfig = (t: TFunction): EntityViewConfig => {
  const base = transfersTableConfig(t)
  const view = base.view as EntityTableConfig
  return {
    ...base,
    id: "sales-fulfillment-table",
    title: t("sales.fulfillment.title"),
    description: t("sales.fulfillment.description"),
    view: {
      ...view,
      searchPlaceholder: t("sales.fulfillment.searchPlaceholder"),
      emptyMessage: t("sales.fulfillment.emptyMessage"),
      columns: [
        ...(view.columns ?? []),
        {
          key: "backorderId",
          label: t("sales.fulfillment.columns.backorder"),
          layout: entityColumnLayouts.reference,
        },
      ],
    },
  }
}

export const salesReturnsTableConfig = (t: TFunction): EntityViewConfig => {
  const returnStateBadges = {
    badgeVariants: {
      draft: "secondary",
      confirmed: "outline",
      received: "default",
      refunded: "default",
      cancelled: "destructive",
    },
    badgeLabels: {
      draft: t("sales.returnOrders.states.draft"),
      confirmed: t("sales.returnOrders.states.confirmed"),
      received: t("sales.returnOrders.states.received"),
      refunded: t("sales.returnOrders.states.refunded"),
      cancelled: t("sales.returnOrders.states.cancelled"),
    },
  } as const

  return {
    id: "sales-returns-table",
    entityType: "return_order",
    title: t("sales.returnOrders.title"),
    description: t("sales.returnOrders.description"),
    view: {
      mode: "table",
      rowKey: "id",
      searchable: true,
      searchPlaceholder: t("sales.returnOrders.searchPlaceholder"),
      searchKeys: ["name", "state", "returnReason", "return_reason"],
      emptyMessage: t("sales.returnOrders.emptyMessage"),
      columns: [
        { key: "name", label: t("sales.returnOrders.columns.name"), layout: entityColumnLayouts.reference },
        {
          key: "state",
          label: t("sales.returnOrders.columns.state"),
          type: "badge",
          layout: entityColumnLayouts.status,
          ...returnStateBadges,
        },
        {
          key: "partnerId",
          label: t("sales.returnOrders.columns.partnerId"),
          layout: entityColumnLayouts.identity,
        },
        {
          key: "saleOrderId",
          label: t("sales.returnOrders.columns.saleOrderId"),
          layout: entityColumnLayouts.reference,
        },
        {
          key: "pickingId",
          label: t("sales.returnOrders.columns.pickingId"),
          layout: entityColumnLayouts.reference,
        },
        {
          key: "creditMoveId",
          label: t("sales.returnOrders.columns.creditMoveId"),
          layout: entityColumnLayouts.reference,
        },
        {
          key: "returnReason",
          label: t("sales.returnOrders.columns.returnReason"),
          layout: entityColumnLayouts.description,
        },
      ],
    },
  }
}

export const returnOrderLinesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "return-order-lines-table",
  entityType: "return_order_line",
  title: t("sales.returnOrderLines.title"),
  description: t("sales.returnOrderLines.description"),
  view: {
    mode: "table",
    rowKey: "id",
    searchable: false,
    emptyMessage: t("sales.returnOrderLines.emptyMessage"),
    columns: [
      { key: "productId", label: t("sales.returnOrderLines.columns.productId"), layout: entityColumnLayouts.identity },
      {
        key: "productUomQty",
        label: t("sales.returnOrderLines.columns.quantity"),
        type: "number",
        layout: entityColumnLayouts.quantity,
      },
      {
        key: "priceUnit",
        label: t("sales.returnOrderLines.columns.priceUnit"),
        type: "currency",
        layout: entityColumnLayouts.amount,
      },
      {
        key: "toRefund",
        label: t("sales.returnOrderLines.columns.toRefund"),
        type: "boolean",
        layout: entityColumnLayouts.flag,
      },
      {
        key: "saleOrderLineId",
        label: t("sales.returnOrderLines.columns.saleOrderLineId"),
        layout: entityColumnLayouts.reference,
      },
    ],
  },
})

// ── Registry ──────────────────────────────────────────────────────────────────
export const salesEntityConfigs = (t: TFunction): Record<string, EntityViewConfig> => ({
  "sale-orders-table": saleOrdersTableConfig(t),
  "sale-order-lines-table": saleOrderLinesTableConfig(t),
  "pricelists-table": pricelistsTableConfig(t),
  "pricelist-items-table": pricelistItemsTableConfig(t),
  "deliveries-table": deliveriesTableConfig(t),
  "sales-fulfillment-table": salesFulfillmentTableConfig(t),
  "sales-returns-table": salesReturnsTableConfig(t),
  "return-order-lines-table": returnOrderLinesTableConfig(t),
  "delivery-price-rules-table": deliveryPriceRulesTableConfig(t),
  "delivery-carriers-table": deliveryCarriersTableConfig(t),
  "shipping-methods-table": shippingMethodsTableConfig(t),
  "pos-payment-methods-table": posPaymentMethodsTableConfig(t),
  "pos-loyalty-programs-table": posLoyaltyProgramsTableConfig(t),
  "pos-loyalty-cards-table": posLoyaltyCardsTableConfig(t),
})

/** Read-only board of sale orders by state; state changes stay workflow actions. */
export const saleOrdersWithBoard = (
  t: TFunction,
  config: EntityViewConfig,
  /** Same display name the table's reference column shows. */
  formatSaleOrderDisplayName?: (row: Record<string, unknown>) => string,
  customGroupKeys: readonly string[] = [],
): EntityViewConfig =>
  withReadOnlyStateBoard(t, config, {
    groupKey: "state",
    pivot: {
      groupKeys: ["state", "invoiceSummary", "deliverySummary", "paymentSummary", ...customGroupKeys],
      measureKeys: ["amountTotal", "amountResidual"],
      currencyKey: "currencyId",
    },
    card: {
      titleKey: "reference",
      title: formatSaleOrderDisplayName,
      fields: [{ key: "partnerName", label: t("sales.salesOrders.columns.partnerName", { defaultValue: "Customer" }) }],
      footerFields: [
        { key: "amountTotal", label: t("sales.salesOrders.columns.amountTotal"), type: "currency" },
        { key: "dateOrder", label: t("sales.salesOrders.columns.dateOrder"), type: "relative-date" },
      ],
    },
  })
