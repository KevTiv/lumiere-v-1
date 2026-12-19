import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"

const UTF8_BOM = /^\uFEFF/

function normalizeCsvSource(csvData: string): string {
  return csvData.replace(UTF8_BOM, "")
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const values: string[] = []
  let value = ""
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (character === '"' && line[index + 1] === '"' && quoted) {
      value += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === delimiter && !quoted) {
      values.push(value.trim())
      value = ""
    } else {
      value += character
    }
  }
  values.push(value.trim())
  return values
}

export type StatementCsvPreset = "generic" | "mtn_momo_rw"

export interface StatementImportOptions {
  preset?: StatementCsvPreset
}

function parseDmyDate(value: string): Date | undefined {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    value.trim(),
  )
  if (!match) return undefined
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const hour = match[4] ? Number(match[4]) : 0
  const minute = match[5] ? Number(match[5]) : 0
  const second = match[6] ? Number(match[6]) : 0
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return undefined
  }
  return date
}

function parseStatementDate(value: string, allowDmy: boolean): Date | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2])
    const day = Number(iso[3])
    const date = new Date(Date.UTC(year, month - 1, day))
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return undefined
    }
    return date
  }

  if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(value.trim())) {
    return allowDmy ? parseDmyDate(value) : undefined
  }

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function parseStatementAmount(value: string): number | undefined {
  const compact = value.replaceAll(/\s/g, "")
  if (compact === "") return undefined
  const europeanGroupedDecimal = /^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(compact)
  const usGroupedInteger = /^[+-]?\d{1,3}(?:,\d{3})+$/.test(compact)
  const normalized = europeanGroupedDecimal
    ? compact.replaceAll(".", "").replace(",", ".")
    : usGroupedInteger
      ? compact.replaceAll(",", "")
      : compact.includes(",") && !compact.includes(".")
        ? compact.replace(",", ".")
        : compact.replaceAll(",", "")
  const amount = Number(normalized)
  return Number.isFinite(amount) ? amount : undefined
}

export function statementImportRows(csvData: string, options?: StatementImportOptions) {
  const preset: StatementCsvPreset = options?.preset ?? "generic"
  const isMomo = preset === "mtn_momo_rw"
  const lines = normalizeCsvSource(csvData).split(/\r?\n/).filter((line) => line.trim())
  if (lines.length < 2) throw new Error("Add a header and at least one statement row")
  const delimiter = lines[0].includes(";") && !lines[0].includes(",") ? ";" : ","
  const headers = parseCsvLine(lines[0], delimiter).map((header) =>
    header.toLowerCase().replaceAll(/[^a-z0-9]/g, ""),
  )
  const dateIndex = headers.findIndex((header) =>
    isMomo
      ? ["date", "transactiondate", "datetime", "completiontime", "timestamp"].includes(header)
      : header === "date" || header === "transactiondate",
  )
  const amountIndex = headers.findIndex((header) => header === "amount" || header === "transactionamount")
  const creditIndex = isMomo
    ? headers.findIndex((header) => ["credit", "paidin", "in", "amountin", "deposit"].includes(header))
    : -1
  const debitIndex = isMomo
    ? headers.findIndex((header) => ["debit", "withdrawn", "out", "amountout", "withdrawal"].includes(header))
    : -1
  const hasSplitAmount = isMomo && (creditIndex >= 0 || debitIndex >= 0)

  if (dateIndex < 0 || (amountIndex < 0 && !hasSplitAmount)) {
    throw new Error(
      isMomo
        ? "MTN MoMo CSV needs a date column and either amount or credit/debit columns"
        : "CSV needs date and amount columns",
    )
  }
  const referenceIndex = headers.findIndex((header) =>
    isMomo
      ? ["reference", "ref", "transactionid", "financialtransactionid", "externalid", "receiptno"].includes(header)
      : ["reference", "ref", "transactionid"].includes(header),
  )
  const descriptionIndex = headers.findIndex((header) =>
    isMomo
      ? ["description", "memo", "narration", "details", "type", "message", "payermessage"].includes(header)
      : ["description", "memo", "narration"].includes(header),
  )
  const feeIndex = isMomo
    ? headers.findIndex((header) => ["fee", "fees", "charge", "charges", "commission"].includes(header))
    : -1
  const statusIndex = isMomo ? headers.findIndex((header) => header === "status") : -1

  return lines.slice(1).map((line, index) => {
    const values = parseCsvLine(line, delimiter)
    const date = parseStatementDate(values[dateIndex] ?? "", isMomo)
    const rawStatus = statusIndex >= 0 ? (values[statusIndex] ?? "").trim() : ""
    const statusOk =
      !isMomo ||
      rawStatus === "" ||
      ["SUCCESSFUL", "SUCCESS", "COMPLETED", "APPROVED"].includes(rawStatus.toUpperCase())

    let amount: number | undefined
    if (statusOk) {
      if (amountIndex >= 0) {
        amount = parseStatementAmount(values[amountIndex] ?? "")
      } else if (hasSplitAmount) {
        const credit = creditIndex >= 0 ? parseStatementAmount(values[creditIndex] ?? "") : undefined
        const debit = debitIndex >= 0 ? parseStatementAmount(values[debitIndex] ?? "") : undefined
        if (credit != null && debit != null && credit !== 0 && debit !== 0) {
          amount = undefined
        } else if (credit != null && credit !== 0) {
          amount = Math.abs(credit)
        } else if (debit != null && debit !== 0) {
          amount = -Math.abs(debit)
        }
      }
    }

    const baseDesc = descriptionIndex >= 0 ? (values[descriptionIndex] ?? "").trim() : ""
    const rawFee = feeIndex >= 0 ? parseStatementAmount(values[feeIndex] ?? "") : undefined
    const parts = [baseDesc].filter(Boolean)
    if (rawFee != null && rawFee !== 0) parts.push(`Fee: ${rawFee}`)
    if (!statusOk && rawStatus) parts.push(`Status: ${rawStatus}`)

    return {
      rowNumber: index + 2,
      date: date ? stbTimestampFromDate(date) : undefined,
      amount,
      reference: referenceIndex >= 0 ? values[referenceIndex] || undefined : undefined,
      description: parts.length > 0 ? parts.join(" · ") : undefined,
    }
  })
}

export async function statementImportIdempotencyKey(
  companyId: bigint,
  journalId: bigint,
  currencyId: bigint,
  csvData: string,
): Promise<string> {
  const normalizedCsv = normalizeCsvSource(csvData).replace(/\r\n/g, "\n").trim()
  const source = `${companyId}:${journalId}:${currencyId}:${normalizedCsv}`
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  )
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
  return `statement-csv-sha256-${hex}`
}
