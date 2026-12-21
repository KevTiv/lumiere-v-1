"use client"

import type { QueryClient } from "@tanstack/react-query"
import type { ScalarId } from "@lumiere/erp-shared/u64"
import { rqBigIntKey, type QueryRow } from "../../http"

export const CREATE_PURCHASE_REQUISITION_DEFAULTS: QueryRow = {
  multipleProduct: false,
  lineIds: [],
  lines: [],
  purchaseIds: [],
  activityIds: [],
  messageFollowerIds: [],
  messageIds: [],
}

export const ADD_PURCHASE_ORDER_LINE_DEFAULTS: QueryRow = {
  discount: 0,
  taxIds: [],
}

export function invalidateLandedAndPo(qc: QueryClient, organizationId: bigint) {
  const k = rqBigIntKey(organizationId)
  void qc.invalidateQueries({ queryKey: ["landed-costs", k] })
  void qc.invalidateQueries({ queryKey: ["landed-cost-lines", k] })
  void qc.invalidateQueries({ queryKey: ["purchase-orders", k] })
}

export function invalidateSupplierIntakes(qc: QueryClient, organizationId: bigint) {
  const k = rqBigIntKey(organizationId)
  void qc.invalidateQueries({ queryKey: ["supplier-intakes", k] })
  void qc.invalidateQueries({ queryKey: ["contacts", k] })
}

export function optTs(v: unknown | null | undefined): { none: [] } | { some: unknown } {
  if (v == null || v === "") return { none: [] }
  return { some: v }
}

export type VendorCreditFromReturnParams = {
  journalId: ScalarId
  expenseAccountId: ScalarId
  payableAccountId: ScalarId
  metadata?: string | null
}

export type CreateBillFromPurchaseOrderInput = {
  orderId: ScalarId
  params: import("@lumiere/stdb/types").CreateBillFromPurchaseOrderParams
}

export type CreatePurchaseBlanketOrderParams = {
  name: string
  partnerId: bigint
  currencyId: bigint
  dateStart?: unknown | null
  dateEnd?: unknown | null
  lines: Array<{
    productId: bigint
    productUom: bigint
    committedQuantity: number
    priceUnit: number
    metadata?: string | null
  }>
  metadata?: string | null
}

export type ReleaseBlanketToPoParams = {
  idempotencyKey: string
  lines: Array<{ blanketLineId: bigint; quantity: number }>
  notes?: string | null
  datePlanned?: unknown | null
  metadata?: string | null
}

export type CreatePurchaseContractParams = {
  name: string
  partnerId: bigint
  dateStart?: unknown | null
  dateEnd?: unknown | null
  metadata?: string | null
}

export type UpsertVendorScorecardParams = {
  partnerId: bigint
  otifScore: number
  qualityScore: number
  metadata?: string | null
}

export type SetVendorRiskFlagParams = {
  partnerId: bigint
  isFlagged: boolean
  riskLevel: string
  reason?: string | null
  metadata?: string | null
}

export type CreateConsignmentAgreementParams = {
  name: string
  partnerId: bigint
  productId: bigint
  warehouseId: bigint
  metadata?: string | null
}

export type SetPurchaseApprovalDelegateParams = {
  principalIdentity: string
  delegateIdentity: string
  isActive: boolean
  metadata?: string | null
}

export type SetCommodityPriceIndexParams = {
  code: string
  rate: number
  asOf: Date | string
  metadata?: string | null
}

export type CreatePurchasingIntegrationIntentParams = {
  provider: string
  intentType: string
  purchaseOrderId?: bigint | null
  idempotencyKey: string
  requestPayload?: string | null
  metadata?: string | null
}

export type RecordPurchasingIntegrationResultParams = {
  status: string
  externalReference?: string | null
  lastError?: string | null
  metadata?: string | null
}
