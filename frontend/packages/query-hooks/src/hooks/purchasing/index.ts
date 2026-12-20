export * from "./queries"
export * from "./orders"
export * from "./requisitions-rfq-returns"
export * from "./landed-costs-suppliers"
export * from "./agreements-and-integration"
export type {
  CreateBillFromPurchaseOrderInput,
  CreateConsignmentAgreementParams,
  CreatePurchaseBlanketOrderParams,
  CreatePurchaseContractParams,
  CreatePurchasingIntegrationIntentParams,
  RecordPurchasingIntegrationResultParams,
  ReleaseBlanketToPoParams,
  SetCommodityPriceIndexParams,
  SetPurchaseApprovalDelegateParams,
  SetVendorRiskFlagParams,
  UpsertVendorScorecardParams,
  VendorCreditFromReturnParams,
} from "./shared"

// Re-export cross-domain dependency so callers import from one place
export { useContacts } from "../crm"

// ── Types (re-exported so client components import from one place) ────────────
export type {
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseRequisition,
  StockLandedCost,
  StockLandedCostLines,
  ResPartnerBank,
  SupplierIntakeRequest,
} from "@lumiere/stdb/types"
