import { z } from "zod"
import { apiFetch } from "@lumiere/query-hooks/http"

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const resultSchema = z.object({
  sourceSha256: digest,
  updatedSha256: digest,
  contentBase64: z.string().min(1).max(6_666_668),
  changes: z.array(z.object({
    coordinate: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/),
    key: z.string(),
    previous: z.string(),
    value: z.string(),
  })).max(1_000),
})

export type WorkbookWritebackDelimiter = "comma" | "semicolon" | "tab" | "pipe"
export type WorkbookWritebackPatch = {
  file: File
  expectedSourceSha256: string
  sheetName?: string
  delimiter?: WorkbookWritebackDelimiter
  matchHeader: string
  valueHeader: string
  updates: readonly { key: string; value: string }[]
}

export type WorkbookWritebackResult = Omit<z.infer<typeof resultSchema>, "contentBase64"> & {
  bytes: Uint8Array<ArrayBuffer>
}

export async function spreadsheetDigest(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function encodeBytes(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return btoa(chunks.join(""))
}

export async function prepareSpreadsheetWriteback(
  companyId: string,
  patch: WorkbookWritebackPatch,
  signal?: AbortSignal,
): Promise<WorkbookWritebackResult> {
  const { file, expectedSourceSha256, sheetName, delimiter, matchHeader, valueHeader, updates } = patch
  if (!/\.(csv|xlsx)$/i.test(file.name) || !file.size || file.size > 5_000_000) {
    throw new Error("Choose a CSV or XLSX file up to 5 MB.")
  }
  const original = await file.arrayBuffer()
  const sha256 = await spreadsheetDigest(original)
  if (sha256 !== expectedSourceSha256) {
    throw new Error("This file is a different revision. Choose the exact copy used for the import.")
  }
  signal?.throwIfAborted()
  const response = await apiFetch(`/api/sales/spreadsheet-writeback?companyId=${encodeURIComponent(companyId)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      source: { name: file.name, sha256, contentBase64: encodeBytes(new Uint8Array(original)) },
      sheetName, delimiter, matchHeader, valueHeader, updates,
    }),
    signal,
    cache: "no-store",
  })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const message = body !== null && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : ""
    const reason = message.match(/\bwriteback_[a-z_]+\b/)?.[0]
    const messages: Record<string, string> = {
      writeback_headers: "The first row must contain one match heading and one different output heading.",
      writeback_missing_key: "One or more saved order references are missing from the source sheet.",
      writeback_duplicate_key: "A saved order reference appears more than once. Resolve the duplicate before writing to the workbook.",
      writeback_occupied_cell: "An output cell already contains another value. Choose a reserved blank column.",
      writeback_merged_or_formula_cell: "The proposed write touches a merged cell or a formula. Choose a plain output column.",
      writeback_protected_sheet: "This worksheet is protected.",
      writeback_protected_workbook: "This workbook is protected or its structure cannot be read.",
      writeback_worksheet: "The linked worksheet could not be found in this file.",
      writeback_csv_format: "Use the original UTF-8 CSV with its saved delimiter and a cell for each output value.",
    }
    throw new Error(reason && messages[reason] ? messages[reason] : "Lumiere could not prepare an updated spreadsheet for this source.")
  }
  const decoded = resultSchema.safeParse(await response.json())
  if (!decoded.success || decoded.data.sourceSha256 !== sha256) {
    throw new Error("The spreadsheet preview returned an invalid source receipt.")
  }
  const { contentBase64, ...review } = decoded.data
  const bytes = Uint8Array.from(atob(contentBase64), (char) => char.charCodeAt(0))
  const expected = new Map(updates.map(({ key, value }) => [key, value]))
  const applied = new Map(review.changes.map(({ key, value }) => [key, value]))
  if (await spreadsheetDigest(bytes.buffer) !== review.updatedSha256 ||
    expected.size !== review.changes.length || applied.size !== expected.size ||
    [...expected].some(([key, value]) => applied.get(key) !== value)) {
    throw new Error("The spreadsheet preview returned unexpected updates.")
  }
  return { ...review, bytes }
}
