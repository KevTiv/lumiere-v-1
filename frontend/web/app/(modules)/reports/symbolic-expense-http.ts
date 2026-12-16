import { apiFetch } from "@lumiere/query-hooks/http"
import type { ReviewScope } from "./symbolic-expense-model"

type Endpoint =
  | "preview"
  | "pdf"
  | "proposals/list"
  | "proposals/prepare"
  | "proposals/decline"
  | "proposals/confirm"
  | "consent/list"
  | "consent/endpoint"
  | "consent/activation"
  | "consent/grant"

export function postPrivateExpense(scope: ReviewScope, endpoint: Endpoint, body: object, signal: AbortSignal) {
  return apiFetch("/api/reports/expense_posting_review_v1/symbolic/" + endpoint, {
    method: "POST", cache: "no-store", redirect: "error", referrerPolicy: "origin",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-lumiere-organization-id": String(scope.organizationId),
      "x-lumiere-expected-actor": scope.actor,
    },
    body: JSON.stringify(body),
  })
}
