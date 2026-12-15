type CompanyFile = {
  id?: unknown
  organizationId?: unknown
  companyId?: unknown
  isDeleted?: unknown
  isLocked?: unknown
  resModel?: unknown
  resId?: unknown
  fiscalKind?: unknown
  currentVersionId?: unknown
  fileName?: unknown
  versionCount?: unknown
  url?: unknown
}

function id(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null
  const raw = String(value)
  return /^[1-9]\d{0,19}$/.test(raw) && BigInt(raw) <= 18446744073709551615n ? raw : null
}

/** Rows come from the owner-only list. The native submission also checks full ancestry and classification. */
export function paymentFileChoices(rows: readonly unknown[], organization: number, company: bigint) {
  return rows.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return []
    const row = raw as CompanyFile
    const value = id(row.id)
    const version = id(row.versionCount)
    if (!value || id(row.organizationId) !== String(organization) || id(row.companyId) !== String(company)
      || row.isDeleted !== false || row.isLocked !== false || !id(row.currentVersionId)
      || row.resModel != null || row.resId != null || row.fiscalKind != null
      || typeof row.fileName !== "string" || !row.fileName.trim() || !version
      || typeof row.url !== "string" || !row.url.startsWith(`/api/documents/blobs/object/${organization}/`)) return []
    return [{ value, label: `${row.fileName} · v${version}` }]
  })
}

export interface ReviewFile {
  documentId: string
  versionId: string
  versionNumber: number
  fileName: string
  checksum: string
}

export interface PaymentReview {
  payment: {
    paymentId: string
    revisionHash: string
    reference: string | null
    settlement: number | null
    currencyId: string | null
    partnerId: string | null
  }
  files: ReviewFile[]
}

export function checkedPaymentReview(raw: unknown, paymentId: string, hash: string): PaymentReview {
  const fail = () => { throw new Error("Payment review changed") }
  if (!raw || typeof raw !== "object") return fail()
  const { payment, files } = raw as PaymentReview
  if (!payment || !id(paymentId) || payment.paymentId !== paymentId || !/^sha256:[0-9a-f]{64}$/.test(hash)
    || payment.revisionHash !== hash || !Array.isArray(files) || files.length > 10
    || (payment.reference !== null && typeof payment.reference !== "string")
    || (payment.settlement !== null && !Number.isFinite(payment.settlement))
    || (payment.currencyId !== null && !id(payment.currencyId))
    || (payment.partnerId !== null && !id(payment.partnerId))) return fail()
  const documents = new Set<string>()
  const versions = new Set<string>()
  for (const file of files) {
    if (!file || !id(file.documentId) || !id(file.versionId) || id(file.documentId) !== file.documentId || id(file.versionId) !== file.versionId
      || !Number.isSafeInteger(file.versionNumber) || file.versionNumber < 1
      || typeof file.fileName !== "string" || !file.fileName || typeof file.checksum !== "string"
      || !/^[a-f0-9]{64}$/.test(file.checksum) || documents.has(file.documentId) || versions.has(file.versionId)) return fail()
    documents.add(file.documentId)
    versions.add(file.versionId)
  }
  return { payment, files }
}
