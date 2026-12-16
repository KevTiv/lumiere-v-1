import type { TFunction } from "i18next"
import type { FormConfig } from "./form-types"

const emptySelect: Array<{ value: string; label: string; disabled?: boolean }> = []

export const newSaleOrderForm = (t: TFunction): FormConfig => ({
  id: "new-sale-order",
  customFieldCreateCapability: "atomic-configured-v1",
  title: t("sales.forms.newSaleOrder.title"),
  description: t("sales.forms.refinement.newOrderHelp", { defaultValue: "Save a draft quotation, then add products, quantities and prices before confirming the order." }),
  submitLabel: t("sales.forms.refinement.saveQuotation", { defaultValue: "Save draft quotation" }),
  sections: [
    {
      id: "so-customer",
      title: t("sales.forms.refinement.customer", { defaultValue: "Customer and reference" }),
      fields: [
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          label: t("sales.forms.newSaleOrder.fields.partnerId"),
          placeholder: t("sales.forms.newSaleOrder.fields.partnerPlaceholder"),
          required: true,
          description: t("sales.forms.refinement.customerHelp", { defaultValue: "Choose the customer for this quotation. Invoice and delivery contacts initially use this customer." }),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "clientOrderRef",
          name: "clientOrderRef",
          type: "text",
          label: t("sales.forms.newSaleOrder.fields.clientOrderRef"),
          placeholder: t("sales.forms.newSaleOrder.fields.clientOrderRefPlaceholder"),
          width: "1/2",
        },
        {
          id: "validityDate",
          name: "validityDate",
          type: "date",
          label: t("sales.forms.newSaleOrder.fields.validityDate"),
          description: t("sales.forms.refinement.validityHelp", { defaultValue: "Last date the quotation remains valid." }),
          width: "1/2",
        },
      ],
    },
    {
      id: "so-order",
      title: t("sales.forms.refinement.pricing", { defaultValue: "Pricing and invoicing" }),
      description: t("sales.forms.refinement.pricingHelp", { defaultValue: "The price list supplies the currency. Review payment terms and the quantities used for invoicing." }),
      fields: [
        {
          id: "pricelistId",
          name: "pricelistId",
          type: "select",
          label: t("sales.forms.refinement.pricelist", { defaultValue: "Price list and currency" }),
          placeholder: t("sales.forms.newSaleOrder.fields.pricelistPlaceholder"),
          required: true,
          description: t("sales.forms.refinement.pricelistHelp", { defaultValue: "Required. Prices and document currency use the selected price list." }),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "paymentTermId",
          name: "paymentTermId",
          type: "select",
          label: t("sales.forms.newSaleOrder.fields.paymentTermId"),
          width: "1/2",
          options: [{ value: "", label: "—" }],
        },
        {
          id: "invoicePolicy",
          name: "invoicePolicy",
          type: "select",
          label: t("sales.forms.refinement.invoicePolicy", { defaultValue: "Invoice based on" }),
          width: "1/2",
          options: [
            { value: "order", label: t("sales.forms.refinement.invoiceOrdered", { defaultValue: "Ordered quantities" }) },
            { value: "delivery", label: t("sales.forms.refinement.invoiceDelivered", { defaultValue: "Delivered quantities" }) },
          ],
        },
      ],
    },
    {
      id: "so-delivery",
      title: t("sales.forms.refinement.delivery", { defaultValue: "Delivery" }),
      description: t("sales.forms.refinement.deliveryHelp", { defaultValue: "Choose the warehouse and the delivery commitment for this order." }),
      fields: [
        {
          id: "warehouseId",
          name: "warehouseId",
          type: "select",
          label: t("sales.forms.newSaleOrder.fields.warehouseId"),
          placeholder: t("sales.forms.newSaleOrder.fields.warehousePlaceholder"),
          required: true,
          description: t("sales.forms.refinement.warehouseHelp", { defaultValue: "Required. Select the warehouse used by the order fulfillment workflow." }),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "commitmentDate",
          name: "commitmentDate",
          type: "date",
          label: t("sales.forms.newSaleOrder.fields.commitmentDate"),
          description: t("sales.forms.refinement.commitmentHelp", { defaultValue: "Delivery date promised to the customer." }),
          width: "1/2",
        },
        {
          id: "isDropship",
          name: "isDropship",
          type: "checkbox",
          label: t("sales.forms.newSaleOrder.fields.isDropship", {
            defaultValue: "Dropship (vendor ships to customer)",
          }),
          width: "1/2",
        },
      ],
    },
    {
      id: "so-notes",
      title: t("sales.forms.refinement.notes", { defaultValue: "Order notes" }),
      fields: [
        {
          id: "note",
          name: "note",
          type: "textarea",
          label: t("sales.forms.newSaleOrder.fields.note"),
          placeholder: t("sales.forms.newSaleOrder.fields.notePlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
    {
      id: "so-commission",
      title: t("sales.forms.refinement.commission", { defaultValue: "Commission" }),
      description: t("sales.forms.refinement.commissionHelp", { defaultValue: "Optional commission settings for this order. Processing follows the configured commission workflow." }),
      fields: [
        {
          id: "commissionRatePercent",
          name: "commissionRatePercent",
          type: "percent",
          label: t("sales.forms.newSaleOrder.fields.commissionRatePercent", {
            defaultValue: "Commission rate %",
          }),
          description: t(
            "sales.forms.newSaleOrder.fields.commissionRatePercentHelp",
            {
              defaultValue:
                "Accrues when the customer invoice is posted (or via Accrue commission).",
            },
          ),
          width: "1/2",
        },
      ],
    },
  ],
})

export const newPricelistForm = (t: TFunction): FormConfig => ({
  id: "new-pricelist",
  submitLabel: t("sales.forms.actions.newPricelist", { defaultValue: "Create price list" }),
  title: t("sales.forms.newPricelist.title"),
  description: t("sales.forms.newPricelist.description"),
  sections: [
    {
      id: "pl-info",
      title: t("sales.forms.newPricelist.sections.pricelistDetails"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newPricelist.fields.name"),
          placeholder: t("sales.forms.newPricelist.fields.namePlaceholder"),
          required: true,
          width: "1/2",
        },
        {
          id: "currencyId",
          name: "currencyId",
          type: "select",
          label: t("sales.forms.newPricelist.fields.currencyId"),
          placeholder: t("sales.forms.newPricelist.fields.currencyPlaceholder"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "discountPolicy",
          name: "discountPolicy",
          type: "select",
          label: t("sales.forms.newPricelist.fields.discountPolicy"),
          width: "1/2",
          options: [
            { value: "WithoutDiscount", label: t("sales.forms.newPricelist.fields.options.WithoutDiscount") },
            { value: "WithDiscount", label: t("sales.forms.newPricelist.fields.options.WithDiscount") },
          ],
        },
      ],
    },
  ],
})

export const newPricelistItemForm = (t: TFunction): FormConfig => ({
  id: "new-pricelist-item",
  submitLabel: t("sales.forms.actions.newPricelistItem", { defaultValue: "Add price rule" }),
  title: t("sales.forms.newPricelistItem.title"),
  description: t("sales.forms.newPricelistItem.description"),
  sections: [
    {
      id: "pli-scope",
      title: t("sales.forms.newPricelistItem.sections.scope"),
      fields: [
        {
          id: "pricelistId",
          name: "pricelistId",
          type: "select",
          label: t("sales.forms.newPricelistItem.fields.pricelistId"),
          required: true,
          width: "full",
          searchable: true,
          options: [],
        },
        {
          id: "appliedOn",
          name: "appliedOn",
          type: "select",
          label: t("sales.forms.newPricelistItem.fields.appliedOn"),
          required: true,
          width: "1/2",
          defaultValue: "AllProducts",
          options: [
            { value: "AllProducts", label: t("sales.forms.newPricelistItem.fields.appliedOnAll") },
            { value: "Category", label: t("sales.forms.newPricelistItem.fields.appliedOnCategory") },
            { value: "Product", label: t("sales.forms.newPricelistItem.fields.appliedOnProduct") },
          ],
        },
        {
          id: "computePrice",
          name: "computePrice",
          type: "select",
          label: t("sales.forms.newPricelistItem.fields.computePrice"),
          required: true,
          width: "1/2",
          defaultValue: "Fixed",
          options: [
            { value: "Fixed", label: t("sales.forms.newPricelistItem.fields.computeFixed") },
            { value: "Percentage", label: t("sales.forms.newPricelistItem.fields.computePercentage") },
            { value: "Formula", label: t("sales.forms.newPricelistItem.fields.computeFormula") },
          ],
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("sales.forms.newPricelistItem.fields.productId"),
          width: "1/3",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "categId",
          name: "categId",
          type: "select",
          label: t("sales.forms.newPricelistItem.fields.categId"),
          width: "1/3",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "minQuantity",
          name: "minQuantity",
          type: "quantity",
          label: t("sales.forms.newPricelistItem.fields.minQuantity"),
          width: "1/3",
          defaultValue: 1,
        },
      ],
    },
    {
      id: "pli-pricing",
      title: t("sales.forms.newPricelistItem.sections.pricing"),
      fields: [
        {
          id: "fixedPrice",
          name: "fixedPrice",
          type: "money",
          label: t("sales.forms.newPricelistItem.fields.fixedPrice"),
          width: "1/2",
          defaultValue: 0,
        },
        {
          id: "percentPrice",
          name: "percentPrice",
          type: "number",
          label: t("sales.forms.newPricelistItem.fields.percentPrice"),
          width: "1/2",
          defaultValue: 0,
        },
        {
          id: "priceDiscount",
          name: "priceDiscount",
          type: "number",
          label: t("sales.forms.newPricelistItem.fields.priceDiscount"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("sales.forms.newPricelistItem.fields.sequence"),
          width: "1/3",
          defaultValue: 10,
        },
      ],
    },
  ],
})

export const newPickingBatchForm = (t: TFunction): FormConfig => ({
  id: "new-picking-batch",
  submitLabel: t("sales.forms.actions.newPickingBatch", { defaultValue: "Create delivery batch" }),
  title: t("sales.forms.newPickingBatch.title"),
  description: t("sales.forms.newPickingBatch.description"),
  sections: [
    {
      id: "batch-details",
      title: t("sales.forms.newPickingBatch.sections.details"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newPickingBatch.fields.name"),
          placeholder: t("sales.forms.newPickingBatch.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "pickingIds",
          name: "pickingIds",
          type: "multiselect",
          label: t("sales.forms.newPickingBatch.fields.pickingIds"),
          placeholder: t("sales.forms.newPickingBatch.fields.pickingIdsPlaceholder"),
          description: t("sales.forms.newPickingBatch.fields.pickingIdsHint"),
          width: "full",
          options: [],
        },
        {
          id: "isWave",
          name: "isWave",
          type: "checkbox",
          label: t("sales.forms.newPickingBatch.fields.isWave"),
          description: t("sales.forms.newPickingBatch.fields.isWaveHint"),
          width: "full",
        },
      ],
    },
  ],
})

export const newDeliveryPriceRuleForm = (t: TFunction): FormConfig => ({
  id: "new-delivery-price-rule",
  submitLabel: t("sales.forms.actions.newDeliveryPriceRule", { defaultValue: "Create delivery price rule" }),
  title: t("sales.forms.newDeliveryPriceRule.title"),
  description: t("sales.forms.newDeliveryPriceRule.description"),
  sections: [
    {
      id: "dpr-main",
      title: t("sales.forms.newDeliveryPriceRule.sections.main"),
      fields: [
        {
          id: "variable",
          name: "variable",
          type: "text",
          label: t("sales.forms.newDeliveryPriceRule.fields.variable"),
          placeholder: t("sales.forms.newDeliveryPriceRule.fields.variablePlaceholder"),
          required: true,
          width: "1/2",
        },
        {
          id: "operator",
          name: "operator",
          type: "select",
          label: t("sales.forms.newDeliveryPriceRule.fields.operator"),
          width: "1/2",
          options: [
            { value: "<=", label: "<=" },
            { value: "<", label: "<" },
            { value: ">=", label: ">=" },
            { value: ">", label: ">" },
            { value: "=", label: "=" },
          ],
        },
        {
          id: "maxValue",
          name: "maxValue",
          type: "number",
          label: t("sales.forms.newDeliveryPriceRule.fields.maxValue"),
          width: "1/2",
        },
        {
          id: "listBasePrice",
          name: "listBasePrice",
          type: "money",
          label: t("sales.forms.newDeliveryPriceRule.fields.listBasePrice"),
          width: "1/2",
        },
        {
          id: "listPrice",
          name: "listPrice",
          type: "money",
          label: t("sales.forms.newDeliveryPriceRule.fields.listPrice"),
          width: "1/2",
        },
        {
          id: "standardPrice",
          name: "standardPrice",
          type: "money",
          label: t("sales.forms.newDeliveryPriceRule.fields.standardPrice"),
          width: "1/2",
        },
      ],
    },
  ],
})

export const newDeliveryCarrierForm = (t: TFunction): FormConfig => ({
  id: "new-delivery-carrier",
  submitLabel: t("sales.forms.actions.newDeliveryCarrier", { defaultValue: "Create delivery carrier" }),
  title: t("sales.forms.newDeliveryCarrier.title"),
  description: t("sales.forms.newDeliveryCarrier.description"),
  sections: [
    {
      id: "dc-main",
      title: t("sales.forms.newDeliveryCarrier.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newDeliveryCarrier.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("sales.forms.newDeliveryCarrier.fields.productId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "currencyId",
          name: "currencyId",
          type: "select",
          label: t("sales.forms.newDeliveryCarrier.fields.currencyId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "deliveryType",
          name: "deliveryType",
          type: "text",
          label: t("sales.forms.newDeliveryCarrier.fields.deliveryType"),
          width: "1/2",
        },
        {
          id: "integrationLevel",
          name: "integrationLevel",
          type: "text",
          label: t("sales.forms.newDeliveryCarrier.fields.integrationLevel"),
          width: "1/2",
        },
        {
          id: "invoicePolicy",
          name: "invoicePolicy",
          type: "text",
          label: t("sales.forms.newDeliveryCarrier.fields.invoicePolicy"),
          width: "1/2",
        },
        {
          id: "priceRuleIds",
          name: "priceRuleIds",
          type: "multiselect",
          label: t("sales.forms.newDeliveryCarrier.fields.priceRuleIds"),
          description: t("sales.forms.newDeliveryCarrier.fields.priceRuleIdsHint"),
          width: "full",
          options: [],
        },
        {
          id: "margin",
          name: "margin",
          type: "number",
          label: t("sales.forms.newDeliveryCarrier.fields.margin"),
          width: "1/3",
        },
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("sales.forms.newDeliveryCarrier.fields.amount"),
          width: "1/3",
        },
        {
          id: "fixedCharge",
          name: "fixedCharge",
          type: "money",
          label: t("sales.forms.newDeliveryCarrier.fields.fixedCharge"),
          width: "1/3",
        },
        {
          id: "fixedWeight",
          name: "fixedWeight",
          type: "number",
          label: t("sales.forms.newDeliveryCarrier.fields.fixedWeight"),
          width: "1/3",
        },
        {
          id: "shippingInsurance",
          name: "shippingInsurance",
          type: "money",
          label: t("sales.forms.newDeliveryCarrier.fields.shippingInsurance"),
          width: "1/3",
        },
        {
          id: "freeOver",
          name: "freeOver",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.freeOver"),
          width: "1/3",
        },
        {
          id: "shippingInsuranceIsPercentage",
          name: "shippingInsuranceIsPercentage",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.shippingInsuranceIsPercentage"),
          width: "1/3",
        },
        {
          id: "canGenerateReturn",
          name: "canGenerateReturn",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.canGenerateReturn"),
          width: "1/3",
        },
        {
          id: "returnLabelOnDelivery",
          name: "returnLabelOnDelivery",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.returnLabelOnDelivery"),
          width: "1/3",
        },
        {
          id: "getReturnLabelFromPortal",
          name: "getReturnLabelFromPortal",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.getReturnLabelFromPortal"),
          width: "1/3",
        },
        {
          id: "useDetailedDeliveryDescription",
          name: "useDetailedDeliveryDescription",
          type: "checkbox",
          label: t("sales.forms.newDeliveryCarrier.fields.useDetailedDeliveryDescription"),
          width: "full",
        },
        {
          id: "countryIds",
          name: "countryIds",
          type: "textarea",
          label: t("sales.forms.newDeliveryCarrier.fields.countryIds"),
          description: t("sales.forms.newDeliveryCarrier.fields.countryIdsHint"),
          width: "full",
          rows: 2,
        },
        {
          id: "stateIds",
          name: "stateIds",
          type: "textarea",
          label: t("sales.forms.newDeliveryCarrier.fields.stateIds"),
          description: t("sales.forms.newDeliveryCarrier.fields.stateIdsHint"),
          width: "full",
          rows: 2,
        },
        {
          id: "zipPrefixIds",
          name: "zipPrefixIds",
          type: "textarea",
          label: t("sales.forms.newDeliveryCarrier.fields.zipPrefixIds"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

export const newShippingMethodForm = (t: TFunction): FormConfig => ({
  id: "new-shipping-method",
  submitLabel: t("sales.forms.actions.newShippingMethod", { defaultValue: "Create shipping method" }),
  title: t("sales.forms.newShippingMethod.title"),
  description: t("sales.forms.newShippingMethod.description"),
  sections: [
    {
      id: "sm-main",
      title: t("sales.forms.newShippingMethod.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newShippingMethod.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "provider",
          name: "provider",
          type: "text",
          label: t("sales.forms.newShippingMethod.fields.provider"),
          width: "1/2",
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("sales.forms.newShippingMethod.fields.productId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "deliveryType",
          name: "deliveryType",
          type: "text",
          label: t("sales.forms.newShippingMethod.fields.deliveryType"),
          width: "1/2",
        },
        {
          id: "integrationLevel",
          name: "integrationLevel",
          type: "text",
          label: t("sales.forms.newShippingMethod.fields.integrationLevel"),
          width: "1/2",
        },
        {
          id: "invoicePolicy",
          name: "invoicePolicy",
          type: "text",
          label: t("sales.forms.newShippingMethod.fields.invoicePolicy"),
          width: "1/2",
        },
        {
          id: "fixedPrice",
          name: "fixedPrice",
          type: "money",
          label: t("sales.forms.newShippingMethod.fields.fixedPrice"),
          width: "1/3",
        },
        {
          id: "margin",
          name: "margin",
          type: "number",
          label: t("sales.forms.newShippingMethod.fields.margin"),
          width: "1/3",
        },
        {
          id: "amount",
          name: "amount",
          type: "money",
          label: t("sales.forms.newShippingMethod.fields.amount"),
          width: "1/3",
        },
        {
          id: "freeOver",
          name: "freeOver",
          type: "checkbox",
          label: t("sales.forms.newShippingMethod.fields.freeOver"),
          width: "full",
        },
      ],
    },
  ],
})

export const newPosPaymentMethodForm = (t: TFunction): FormConfig => ({
  id: "new-pos-payment-method",
  submitLabel: t("sales.forms.actions.newPosPaymentMethod", { defaultValue: "Create payment method" }),
  title: t("sales.forms.newPosPaymentMethod.title"),
  description: t("sales.forms.newPosPaymentMethod.description"),
  sections: [
    {
      id: "pm-main",
      title: t("sales.forms.newPosPaymentMethod.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newPosPaymentMethod.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "paymentMethodType",
          name: "paymentMethodType",
          type: "select",
          label: t("sales.forms.newPosPaymentMethod.fields.paymentMethodType"),
          width: "1/2",
          options: [
            { value: "Cash", label: t("sales.builtIn.salesFormConfigs.newPosPaymentMethodForm.paymentMethodType.label") },
            { value: "Bank", label: t("sales.builtIn.salesFormConfigs.newPosPaymentMethodForm.paymentMethodType.labelbank") },
            { value: "Card", label: t("sales.forms.newLoyaltyCard.sections.main") },
            { value: "DigitalWallet", label: t("sales.builtIn.salesFormConfigs.newPosPaymentMethodForm.paymentMethodType.labeldigitalWallet") },
            { value: "LoyaltyPoints", label: t("sales.builtIn.salesFormConfigs.newPosPaymentMethodForm.paymentMethodType.labelloyaltyPoints") },
          ],
        },
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("sales.forms.newPosPaymentMethod.fields.sequence"),
          width: "1/2",
        },
        {
          id: "isCashCount",
          name: "isCashCount",
          type: "checkbox",
          label: t("sales.forms.newPosPaymentMethod.fields.isCashCount"),
          width: "1/3",
        },
        {
          id: "isCardPayment",
          name: "isCardPayment",
          type: "checkbox",
          label: t("sales.forms.newPosPaymentMethod.fields.isCardPayment"),
          width: "1/3",
        },
        {
          id: "splitTransactions",
          name: "splitTransactions",
          type: "checkbox",
          label: t("sales.forms.newPosPaymentMethod.fields.splitTransactions"),
          width: "1/3",
        },
        {
          id: "openCashbox",
          name: "openCashbox",
          type: "checkbox",
          label: t("sales.forms.newPosPaymentMethod.fields.openCashbox"),
          width: "1/3",
        },
        {
          id: "receivableAccountId",
          name: "receivableAccountId",
          type: "select",
          label: t("sales.forms.newPosPaymentMethod.fields.receivableAccountId"),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "outstandingAccountId",
          name: "outstandingAccountId",
          type: "select",
          label: t("sales.forms.newPosPaymentMethod.fields.outstandingAccountId"),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "journalId",
          name: "journalId",
          type: "select",
          label: t("sales.forms.newPosPaymentMethod.fields.journalId"),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "cashJournalId",
          name: "cashJournalId",
          type: "select",
          label: t("sales.forms.newPosPaymentMethod.fields.cashJournalId"),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "usePaymentTerminal",
          name: "usePaymentTerminal",
          type: "text",
          label: t("sales.forms.newPosPaymentMethod.fields.usePaymentTerminal"),
          width: "full",
        },
      ],
    },
  ],
})

export const newLoyaltyProgramForm = (t: TFunction): FormConfig => ({
  id: "new-loyalty-program",
  submitLabel: t("sales.forms.actions.newLoyaltyProgram", { defaultValue: "Create loyalty program" }),
  title: t("sales.forms.newLoyaltyProgram.title"),
  description: t("sales.forms.newLoyaltyProgram.description"),
  sections: [
    {
      id: "lp-main",
      title: t("sales.forms.newLoyaltyProgram.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.newLoyaltyProgram.fields.name"),
          required: true,
          width: "1/2",
        },
        {
          id: "currencyId",
          name: "currencyId",
          type: "select",
          label: t("sales.forms.newLoyaltyProgram.fields.currencyId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "programType",
          name: "programType",
          type: "text",
          label: t("sales.forms.newLoyaltyProgram.fields.programType"),
          width: "1/2",
        },
        {
          id: "limitUsage",
          name: "limitUsage",
          type: "number",
          label: t("sales.forms.newLoyaltyProgram.fields.limitUsage"),
          width: "1/2",
        },
        {
          id: "validityDuration",
          name: "validityDuration",
          type: "number",
          label: t("sales.forms.newLoyaltyProgram.fields.validityDuration"),
          width: "1/2",
        },
        {
          id: "validityDurationType",
          name: "validityDurationType",
          type: "select",
          label: t("sales.forms.newLoyaltyProgram.fields.validityDurationType"),
          width: "1/2",
          options: [
            { value: "days", label: t("sales.forms.newLoyaltyProgram.fields.durationDays") },
            { value: "weeks", label: t("sales.forms.newLoyaltyProgram.fields.durationWeeks") },
            { value: "months", label: t("sales.forms.newLoyaltyProgram.fields.durationMonths") },
          ],
        },
        {
          id: "dateTo",
          name: "dateTo",
          type: "date",
          label: t("sales.forms.newLoyaltyProgram.fields.dateTo"),
          width: "1/2",
        },
        {
          id: "isNominative",
          name: "isNominative",
          type: "checkbox",
          label: t("sales.forms.newLoyaltyProgram.fields.isNominative"),
          width: "full",
        },
        {
          id: "triggerProductIds",
          name: "triggerProductIds",
          type: "multiselect",
          label: t("sales.forms.newLoyaltyProgram.fields.triggerProductIds"),
          description: t("sales.forms.newLoyaltyProgram.fields.triggerProductIdsHint"),
          width: "full",
          options: [],
        },
      ],
    },
  ],
})

export const newLoyaltyCardForm = (t: TFunction): FormConfig => ({
  id: "new-loyalty-card",
  submitLabel: t("sales.forms.actions.newLoyaltyCard", { defaultValue: "Create loyalty card" }),
  title: t("sales.forms.newLoyaltyCard.title"),
  description: t("sales.forms.newLoyaltyCard.description"),
  sections: [
    {
      id: "lc-main",
      title: t("sales.forms.newLoyaltyCard.sections.main"),
      fields: [
        {
          id: "programId",
          name: "programId",
          type: "select",
          label: t("sales.forms.newLoyaltyCard.fields.programId"),
          placeholder: t("sales.forms.newLoyaltyCard.fields.programPlaceholder"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "code",
          name: "code",
          type: "text",
          label: t("sales.forms.newLoyaltyCard.fields.code"),
          required: true,
          width: "1/2",
        },
        {
          id: "points",
          name: "points",
          type: "number",
          label: t("sales.forms.newLoyaltyCard.fields.points"),
          required: true,
          width: "1/2",
        },
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          label: t("sales.forms.newLoyaltyCard.fields.partnerId"),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
      ],
    },
  ],
})

export const addSaleOrderLineForm = (t: TFunction): FormConfig => ({
  id: "add-sale-order-line",
  title: t("sales.forms.addSaleOrderLine.title"),
  description: t("sales.forms.addSaleOrderLine.description"),
  submitLabel: t("sales.forms.refinement.addLine", { defaultValue: "Add item" }),
  sections: [
    {
      id: "sol-order",
      title: t("sales.forms.refinement.order", { defaultValue: "Quotation or order" }),
      fields: [
        {
          id: "orderId",
          name: "orderId",
          type: "select",
          label: t("sales.forms.addSaleOrderLine.fields.orderId"),
          placeholder: t("sales.forms.addSaleOrderLine.fields.orderPlaceholder"),
          required: true,
          width: "full",
          searchable: true,
          options: emptySelect,
        },
      ],
    },
    {
      id: "sol-product",
      title: t("sales.forms.refinement.item", { defaultValue: "Item and quantity" }),
      fields: [
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("sales.forms.addSaleOrderLine.fields.productId"),
          placeholder: t("sales.forms.addSaleOrderLine.fields.productPlaceholder"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("sales.forms.addSaleOrderLine.fields.name"),
          placeholder: t("sales.forms.addSaleOrderLine.fields.namePlaceholder"),
          description: t("sales.forms.refinement.lineNameHelp", { defaultValue: "Optional description shown on the order line." }),
          width: "full",
        },
        {
          id: "uomId",
          name: "uomId",
          type: "select",
          label: t("sales.forms.refinement.uom", { defaultValue: "Unit of measure" }),
          placeholder: t("sales.forms.addSaleOrderLine.fields.uomPlaceholder"),
          required: true,
          description: t("sales.forms.refinement.uomHelp", { defaultValue: "Choose the unit used for the quantity, such as units, hours or boxes." }),
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "quantity",
          name: "quantity",
          type: "quantity",
          label: t("sales.forms.addSaleOrderLine.fields.quantity"),
          required: true,
          width: "1/2",
        },
        {
          id: "priceUnit",
          name: "priceUnit",
          type: "money",
          label: t("sales.forms.addSaleOrderLine.fields.priceUnit"),
          required: true,
          width: "1/2",
        },
      ],
    },
    {
      id: "sol-pricing",
      title: t("sales.forms.refinement.linePricing", { defaultValue: "Discount and taxes" }),
      description: t("sales.forms.refinement.linePricingHelp", { defaultValue: "Prices use the currency of the selected order." }),
      fields: [
        {
          id: "discount",
          name: "discount",
          type: "percent",
          label: t("sales.forms.addSaleOrderLine.fields.discount"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "taxIds",
          name: "taxIds",
          type: "multiselect",
          label: t("sales.forms.addSaleOrderLine.fields.taxIds"),
          placeholder: t("sales.forms.addSaleOrderLine.fields.taxIdsPlaceholder"),
          description: t("sales.forms.addSaleOrderLine.fields.taxIdsHint"),
          width: "full",
          options: [],
        },
      ],
    },
    {
      id: "sol-details",
      title: t("sales.forms.refinement.lineDisplay", { defaultValue: "Document line order" }),
      fields: [
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("sales.forms.refinement.sequence", { defaultValue: "Line order" }),
          description: t("sales.forms.refinement.sequenceHelp", { defaultValue: "Controls where the line appears in the document." }),
          width: "1/3",
          defaultValue: 10,
        },
      ],
    },
  ],
})

/** Draft line edits — quantity/price/discount (mirrors purchasing edit-line form). */
export const editSaleOrderLineForm = (t: TFunction): FormConfig => ({
  id: "edit-sale-order-line",
  submitLabel: t("sales.forms.actions.editSaleOrderLine", { defaultValue: "Save order line" }),
  title: t("sales.forms.editSaleOrderLine.title", {
    defaultValue: "Edit sale order line",
  }),
  description: t("sales.forms.editSaleOrderLine.description", {
    defaultValue: "Update quantity or price on a draft line.",
  }),
  sections: [
    {
      id: "esol-line",
      title: t("sales.forms.editSaleOrderLine.sections.line", {
        defaultValue: "Line",
      }),
      fields: [
        {
          id: "lineId",
          name: "lineId",
          type: "select",
          label: t("sales.forms.editSaleOrderLine.fields.lineId", {
            defaultValue: "Line",
          }),
          placeholder: t("sales.forms.editSaleOrderLine.fields.linePlaceholder", {
            defaultValue: "Select a line",
          }),
          required: true,
          width: "full",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "quantity",
          name: "quantity",
          type: "quantity",
          label: t("sales.forms.addSaleOrderLine.fields.quantity"),
          required: true,
          width: "1/2",
        },
        {
          id: "priceUnit",
          name: "priceUnit",
          type: "money",
          label: t("sales.forms.addSaleOrderLine.fields.priceUnit"),
          width: "1/2",
        },
        {
          id: "discount",
          name: "discount",
          type: "percent",
          label: t("sales.forms.addSaleOrderLine.fields.discount"),
          width: "1/2",
        },
      ],
    },
  ],
})

export const createInvoiceFromSaleOrderForm = (t: TFunction): FormConfig => ({
  id: "create-invoice-from-sale-order",
  title: t("sales.forms.createInvoiceFromOrder.title"),
  description: t("sales.forms.createInvoiceFromOrder.description"),
  submitLabel: t("sales.forms.refinement.createDraftInvoice", { defaultValue: "Create draft invoice" }),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "accounting",
      title: t("sales.forms.refinement.invoiceAccounts", { defaultValue: "Invoice journal and accounts" }),
      description: t("sales.forms.refinement.invoiceAccountsHelp", { defaultValue: "Review the journal, sales account and customer receivable account before creating the draft invoice." }),
      fields: [
        {
          id: "journalId",
          name: "journalId",
          type: "select",
          label: t("sales.forms.createInvoiceFromOrder.fields.journalId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: [],
        },
        {
          id: "defaultIncomeAccountId",
          name: "defaultIncomeAccountId",
          type: "select",
          label: t("sales.forms.createInvoiceFromOrder.fields.defaultIncomeAccountId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: [],
        },
        {
          id: "receivableAccountId",
          name: "receivableAccountId",
          type: "select",
          label: t("sales.forms.createInvoiceFromOrder.fields.receivableAccountId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: [],
        },
      ],
    },
    {
      id: "document",
      title: t("sales.forms.refinement.invoiceDetails", { defaultValue: "Invoice notes and ledger description" }),
      fields: [
        {
          id: "narration",
          name: "narration",
          type: "textarea",
          label: t("sales.forms.createInvoiceFromOrder.fields.narration"),
          placeholder: t("sales.forms.createInvoiceFromOrder.fields.narrationPlaceholder"),
          width: "full",
          rows: 3,
        },
        {
          id: "receivableLineName",
          name: "receivableLineName",
          type: "text",
          label: t("sales.forms.createInvoiceFromOrder.fields.receivableLineName"),
          width: "full",
        },
      ],
    },
    {
      id: "ledger-options",
      title: t("sales.forms.refinement.ledgerOptions", { defaultValue: "Specialist ledger line options" }),
      description: t("sales.forms.refinement.ledgerOptionsHelp", { defaultValue: "These settings affect invoice line visibility and reconciliation. Keep the existing values unless your accountant requests a change." }),
      fields: [
        {
          id: "incomeExcludeFromInvoiceTab",
          name: "incomeExcludeFromInvoiceTab",
          type: "checkbox",
          label: t("sales.forms.createInvoiceFromOrder.fields.incomeExcludeFromInvoiceTab"),
          defaultValue: false,
        },
        {
          id: "incomeBlocked",
          name: "incomeBlocked",
          type: "checkbox",
          label: t("sales.forms.createInvoiceFromOrder.fields.incomeBlocked"),
          defaultValue: false,
        },
        {
          id: "receivableExcludeFromInvoiceTab",
          name: "receivableExcludeFromInvoiceTab",
          type: "checkbox",
          label: t("sales.forms.createInvoiceFromOrder.fields.receivableExcludeFromInvoiceTab"),
          defaultValue: true,
        },
        {
          id: "receivableBlocked",
          name: "receivableBlocked",
          type: "checkbox",
          label: t("sales.forms.createInvoiceFromOrder.fields.receivableBlocked"),
          defaultValue: false,
        },
      ],
    },
  ],
})

export const addReturnOrderLineForm = (t: TFunction): FormConfig => ({
  id: "add-return-order-line",
  submitLabel: t("sales.forms.actions.addReturnOrderLine", { defaultValue: "Add return line" }),
  title: t("sales.forms.addReturnOrderLine.title"),
  description: t("sales.forms.addReturnOrderLine.description"),
  sections: [
    {
      id: "rol-product",
      title: t("sales.forms.addReturnOrderLine.sections.product"),
      fields: [
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("sales.forms.addReturnOrderLine.fields.productId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "uomId",
          name: "uomId",
          type: "select",
          label: t("sales.forms.addReturnOrderLine.fields.uomId"),
          required: true,
          width: "1/2",
          searchable: true,
          options: emptySelect,
        },
        {
          id: "productUomQty",
          name: "productUomQty",
          type: "quantity",
          label: t("sales.forms.addReturnOrderLine.fields.quantity"),
          required: true,
          width: "1/3",
          defaultValue: 1,
        },
        {
          id: "priceUnit",
          name: "priceUnit",
          type: "money",
          label: t("sales.forms.addReturnOrderLine.fields.priceUnit"),
          required: true,
          width: "1/3",
        },
        {
          id: "toRefund",
          name: "toRefund",
          type: "checkbox",
          label: t("sales.forms.addReturnOrderLine.fields.toRefund"),
          defaultValue: true,
          width: "1/3",
        },
      ],
    },
  ],
})

export const newReturnOrderForm = (t: TFunction): FormConfig => {
  const lineFields = addReturnOrderLineForm(t).sections.flatMap((s) => s.fields)
  return {
    id: "new-return-order",
    submitLabel: t("sales.forms.actions.newReturnOrder", { defaultValue: "Create return order" }),
    title: t("sales.forms.newReturnOrder.title"),
    description: t("sales.forms.newReturnOrder.description"),
    sections: [
      {
        id: "ro-header",
        title: t("sales.forms.newReturnOrder.sections.header"),
        fields: [
          {
            id: "partnerId",
            name: "partnerId",
            type: "select",
            label: t("sales.forms.newReturnOrder.fields.partnerId"),
            required: true,
            width: "1/2",
            searchable: true,
          options: emptySelect,
          },
          {
            id: "saleOrderId",
            name: "saleOrderId",
            type: "select",
            label: t("sales.forms.newReturnOrder.fields.saleOrderId"),
            width: "1/2",
            searchable: true,
          options: emptySelect,
          },
          {
            id: "returnReason",
            name: "returnReason",
            type: "textarea",
            label: t("sales.forms.newReturnOrder.fields.returnReason"),
            width: "full",
            rows: 2,
          },
        ],
      },
      {
        id: "ro-line",
        title: t("sales.forms.newReturnOrder.sections.line"),
        fields: lineFields,
      },
    ],
  }
}

export interface PartialDeliveryMoveLine {
  moveId: string
  productLabel: string
  orderedQty: number
}

/** Per-move qty fields for partial delivery validate on an assigned picking. */
export function buildPartialDeliveryForm(
  t: TFunction,
  pickingName: string,
  moves: PartialDeliveryMoveLine[],
): FormConfig {
  return {
    id: "partial-delivery-validate",
    title: t("sales.forms.partialDelivery.title"),
    description: t("sales.forms.partialDelivery.description", { picking: pickingName }),
    submitLabel: t("sales.forms.partialDelivery.submitLabel"),
    cancelLabel: t("common.cancel"),
    sections: [
      {
        id: "move-lines",
        title: t("sales.forms.partialDelivery.sections.moveLines"),
        fields: moves.map((line) => ({
          id: `qty_${line.moveId}`,
          name: `qty_${line.moveId}`,
          type: "number" as const,
          label: line.productLabel,
          description: t("sales.forms.partialDelivery.fields.orderedQty", {
            qty: line.orderedQty,
          }),
          required: true,
          width: "1/2" as const,
          defaultValue: line.orderedQty,
        })),
      },
      {
        id: "backorder-hint",
        title: t("sales.forms.partialDelivery.sections.backorder"),
        fields: [
          {
            id: "createBackorder",
            name: "createBackorder",
            type: "checkbox",
            label: t("sales.forms.partialDelivery.fields.createBackorder"),
            description: t("sales.forms.partialDelivery.fields.createBackorderHint"),
            defaultValue: true,
            width: "full",
          },
        ],
      },
    ],
  }
}

export const cancelPickingConfirmForm = (t: TFunction): FormConfig => ({
  id: "cancel-picking-confirm",
  title: t("sales.forms.cancelPicking.title"),
  description: t("sales.forms.cancelPicking.description"),
  submitLabel: t("sales.forms.cancelPicking.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "confirm",
      fields: [
        {
          id: "pickingReference",
          name: "pickingReference",
          type: "text",
          label: t("sales.forms.cancelPicking.fields.pickingReference"),
          disabled: true,
          width: "full",
        },
        {
          id: "confirmCancel",
          name: "confirmCancel",
          type: "checkbox",
          label: t("sales.forms.cancelPicking.fields.confirmCancel"),
          required: true,
          width: "full",
        },
      ],
    },
  ],
})

export const editSaleOrderForm = (t: TFunction): FormConfig => ({
  id: "edit-sale-order",
  title: t("sales.forms.editSaleOrder.title"),
  description: t("sales.forms.editSaleOrder.description"),
  submitLabel: t("sales.forms.editSaleOrder.submitLabel"),
  cancelLabel: t("common.cancel"),
  sections: [
    {
      id: "header",
      title: t("sales.forms.refinement.reference", { defaultValue: "Customer reference" }),
      fields: [
        {
          id: "clientOrderRef",
          name: "clientOrderRef",
          type: "text",
          label: t("sales.forms.newSaleOrder.fields.clientOrderRef"),
          width: "1/2",
        },
      ],
    },
    {
      id: "delivery",
      title: t("sales.forms.refinement.deliveryTerms", { defaultValue: "Delivery terms" }),
      fields: [
        {
          id: "incoterm",
          name: "incoterm",
          type: "text",
          label: t("sales.forms.editSaleOrder.fields.incoterm"),
          width: "1/2",
        },
        {
          id: "incotermLocation",
          name: "incotermLocation",
          type: "text",
          label: t("sales.forms.editSaleOrder.fields.incotermLocation"),
          width: "1/2",
        },
      ],
    },
    {
      id: "notes",
      title: t("sales.forms.refinement.notes", { defaultValue: "Order notes" }),
      fields: [
        {
          id: "note",
          name: "note",
          type: "textarea",
          label: t("sales.forms.editSaleOrder.fields.note"),
          width: "full",
        },
      ],
    },
    {
      id: "commission",
      title: t("sales.forms.refinement.commission", { defaultValue: "Commission" }),
      description: t("sales.forms.refinement.commissionHelp", { defaultValue: "Optional commission settings for this order. Processing follows the configured commission workflow." }),
      fields: [
        {
          id: "commissionRatePercent",
          name: "commissionRatePercent",
          type: "percent",
          label: t("sales.forms.editSaleOrder.fields.commissionRatePercent", {
            defaultValue: "Commission rate %",
          }),
          width: "1/2",
        },
      ],
    },
  ],
})

export const salesFormConfigs = (t: TFunction): Record<string, FormConfig> => ({
  "new-sale-order": newSaleOrderForm(t),
  "new-pricelist": newPricelistForm(t),
  "new-pricelist-item": newPricelistItemForm(t),
  "new-picking-batch": newPickingBatchForm(t),
  "add-sale-order-line": addSaleOrderLineForm(t),
  "edit-sale-order-line": editSaleOrderLineForm(t),
  "create-invoice-from-sale-order": createInvoiceFromSaleOrderForm(t),
  "new-return-order": newReturnOrderForm(t),
  "add-return-order-line": addReturnOrderLineForm(t),
  "cancel-picking-confirm": cancelPickingConfirmForm(t),
  "edit-sale-order": editSaleOrderForm(t),
  "new-delivery-price-rule": newDeliveryPriceRuleForm(t),
  "new-delivery-carrier": newDeliveryCarrierForm(t),
  "new-shipping-method": newShippingMethodForm(t),
  "new-pos-payment-method": newPosPaymentMethodForm(t),
  "new-loyalty-program": newLoyaltyProgramForm(t),
  "new-loyalty-card": newLoyaltyCardForm(t),
})
