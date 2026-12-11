import { z } from "zod"
import { HttpResponseError } from "@lumiere/api-client/response-error"
import { apiFetch } from "@lumiere/query-hooks/http"

const resource = "sales/order-custom-fields"
const orderId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const fieldKey = z.string().startsWith("custom:").min("custom:".length + 1)
const fieldSchema = z.object({
  key: fieldKey,
  label: z.string(),
  type: z.enum(["Text", "Textarea", "Number", "Date", "DateTime", "Time", "Select", "Radio", "Checkbox", "Switch"]),
  showInList: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
})
const responseSchema = z.object({
  fields: z.array(fieldSchema),
  values: z.array(z.object({
    recordId: orderId,
    key: fieldKey,
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  })),
})

export type SaleOrderCustomField = z.infer<typeof fieldSchema>
export type SaleOrderCustomFields = z.infer<typeof responseSchema>

const ORDERS_PER_REQUEST = 200

export function usesSalesCustomDimension(widget: unknown): boolean {
  if (!widget || typeof widget !== "object") return false
  const field = ("groupBy" in widget ? widget.groupBy : undefined)
    ?? ("group_by" in widget ? widget.group_by : undefined)
  return typeof field === "string" && field.startsWith("custom:")
}

export function exactSaleOrderId(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null
  const parsed = orderId.safeParse(String(value))
  return parsed.success && BigInt(parsed.data) <= 18446744073709551615n
    ? parsed.data
    : null
}

function unexpectedResponse(): HttpResponseError {
  return new HttpResponseError(502, "Sales custom fields returned inconsistent data.")
}

async function fetchBatch(
  companyId: string,
  ids: string[],
  signal?: AbortSignal,
): Promise<SaleOrderCustomFields> {
  const response = await apiFetch(`/api/${resource}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyId, orderIds: ids }),
    signal,
    cache: "no-store",
  })
  if (!response.ok) {
    throw new HttpResponseError(response.status, "Sales custom fields are unavailable.")
  }
  const payload = responseSchema.safeParse(await response.json())
  if (!payload.success) throw unexpectedResponse()
  const allowedOrders = new Set(ids)
  const allowedFields = new Set(payload.data.fields.map((field) => field.key))
  const valueKeys = new Set<string>()
  if (allowedFields.size !== payload.data.fields.length) throw unexpectedResponse()
  for (const { recordId, key } of payload.data.values) {
    const valueKey = JSON.stringify([recordId, key])
    if (!allowedOrders.has(recordId) || !allowedFields.has(key) || valueKeys.has(valueKey)) {
      throw unexpectedResponse()
    }
    valueKeys.add(valueKey)
  }
  return payload.data
}

export async function fetchSaleOrderCustomFields(
  companyId: string,
  orderIds: readonly string[],
  signal?: AbortSignal,
): Promise<SaleOrderCustomFields> {
  const ids = [...new Set(orderIds)]
  if (ids.length <= ORDERS_PER_REQUEST) return fetchBatch(companyId, ids, signal)

  const batches: string[][] = []
  for (let i = 0; i < ids.length; i += ORDERS_PER_REQUEST) {
    batches.push(ids.slice(i, i + ORDERS_PER_REQUEST))
  }
  let result: SaleOrderCustomFields | undefined
  for (let i = 0; i < batches.length; i += 4) {
    signal?.throwIfAborted()
    const pages = await Promise.all(batches.slice(i, i + 4).map((batch) => fetchBatch(companyId, batch, signal)))
    for (const page of pages) {
      if (!result) {
        result = page
      } else {
        if (JSON.stringify(page.fields) !== JSON.stringify(result.fields)) throw unexpectedResponse()
        result.values.push(...page.values)
      }
    }
  }
  if (!result) throw unexpectedResponse()
  return result
}
