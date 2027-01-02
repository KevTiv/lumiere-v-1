import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"

import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { stockPickingsQueryOptions } from "./inventory/stock-operations"

const realFetch = globalThis.fetch

beforeEach(() => {
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
})

afterEach(() => {
  globalThis.fetch = realFetch
  registerLumiereApiClient(null)
})

describe("company scoping readiness guards", () => {
  it("stockPickingsQueryOptions scopes query key and request URL by companyId", async () => {
    const requests: string[] = []
    globalThis.fetch = async (input) => {
      requests.push(String(input))
      return new Response(JSON.stringify({ data: [] }), { status: 200 })
    }

    const opts = stockPickingsQueryOptions(4097n, 4098n)
    assert.ok(opts.queryKey.includes("4098"), `expected company 4098 in key: ${JSON.stringify(opts.queryKey)}`)
    await opts.queryFn()
    assert.deepEqual(requests, ["http://api.test/api/query/stock-pickings?companyId=4098"])
  })

  it("useOperatingCompanyId returns null until activeCompanyReady is true", () => {
    const src = readFileSync(resolve(import.meta.dirname, "./use-operating-company.ts"), "utf8")
    assert.match(src, /if \(!activeCompanyReady\) return null/)
  })

  it("useAccountFiscalYears and useAccountPeriods use company-scoped queries with ?companyId= and ignore unscoped initialData", () => {
    const src = readFileSync(resolve(import.meta.dirname, "./accounting/fiscal-periods.ts"), "utf8")
    assert.doesNotMatch(src, /useTypedStdbQuery\("fiscal-years"/)
    assert.doesNotMatch(src, /useTypedStdbQuery\("account-periods"/)
    assert.match(src, /useCompanyScopedTypedQuery<AccountFiscalYear>\(\s*"fiscal-years"/)
    assert.match(src, /useCompanyScopedTypedQuery<AccountPeriod>\(\s*"account-periods"/)
    assert.match(src, /\/api\/query\/fiscal-years\?companyId=/)
    assert.match(src, /\/api\/query\/account-periods\?companyId=/)
    assert.doesNotMatch(src, /initialData:\s*options\?\.initialData/)
  })

  it("useStockPickings gates on activeCompanyReady/companyId and ignores unscoped initialData", () => {
    const src = readFileSync(resolve(import.meta.dirname, "./inventory/stock-operations.ts"), "utf8")
    const start = src.indexOf("export function useStockPickings(")
    const end = src.indexOf("export function useStockLocations(")
    assert.ok(start !== -1 && end > start)
    const fnBody = src.slice(start, end)
    assert.match(fnBody, /useErpSession\(\)/)
    assert.match(fnBody, /activeCompanyReady && activeCompanyId != null \? BigInt\(activeCompanyId\) : undefined/)
    assert.match(fnBody, /enabled: enabled && organizationId > 0n && companyId != null && companyId > 0n/)
    assert.doesNotMatch(fnBody, /inventoryInitialData\(/)
  })
})
